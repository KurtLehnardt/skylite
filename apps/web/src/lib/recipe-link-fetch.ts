/**
 * Server-side download of the recipe page a user pasted (issue 154).
 *
 * This is a fetch of a user-supplied address from our servers, so it is built
 * against server-side request forgery (SSRF). For the pasted address AND for
 * every redirect target (followed by hand, at most MAX_REDIRECTS):
 *
 * 1. checkRecipeLinkForFetch (recipe-link-guard.ts): https only, port 443 only,
 *    no user name or password, no IP-literal host, no local or internal name,
 *    and never a Pinterest host (the guidance is shown instead).
 * 2. The name is resolved here, once, with c-ares (dns.promises.Resolver, A and
 *    AAAA, CNAME chains followed), not getaddrinfo. If ANY resolved address is not public
 *    (ip-address-policy.ts: private, loopback, link-local, CGNAT, metadata,
 *    multicast, unspecified, ULA, IPv4-mapped private, ...) the link is refused.
 * 3. The connection goes to the vetted addresses and nowhere else: the request's
 *    `lookup` is replaced by one that returns only the vetted addresses, so there
 *    is no second DNS lookup that a rebinding name could answer differently.
 *    TLS still uses the host name for SNI and certificate verification.
 *
 * Also: a connect timeout and a total timeout (DNS, redirects and body
 * included); the body is read as a stream and stops at MAX_PAGE_BYTES
 * (after decompression); only text/html and application/xhtml+xml are read; no
 * cookies, no credentials, nothing from the household is sent, only a plain
 * User-Agent naming the app. Failures come back as fixed messages; nothing from
 * the remote site or the network stack is echoed to the client.
 */
import 'server-only'
import https from 'node:https'
import dns from 'node:dns'
import zlib from 'node:zlib'
import { pipeline, type Readable } from 'node:stream'
import type { ClientRequest, IncomingMessage } from 'node:http'
import type { LookupAddress, LookupOptions } from 'node:dns'
import { checkRecipeLinkForFetch, PINTEREST_GUIDANCE_WEB } from './recipe-link-guard'
import { isPublicIpAddress } from './ip-address-policy'

export const MAX_REDIRECTS = 5
export const MAX_PAGE_BYTES = 2 * 1024 * 1024
export const CONNECT_TIMEOUT_MS = 5_000
export const TOTAL_TIMEOUT_MS = 15_000
export const MAX_URL_CHARS = 2048
export const RECIPE_IMPORT_USER_AGENT = 'OpenSlate/1.0 (recipe import; +https://github.com/KurtLehnardt/OpenSlate)'

export type LinkFetchErrorCode =
  | 'invalid'
  | 'pinterest'
  | 'blocked_address'
  | 'dns'
  | 'timeout'
  | 'too_large'
  | 'not_html'
  | 'too_many_redirects'
  | 'needs_login'
  | 'paywall'
  | 'refused'
  | 'unavailable'
  | 'network'

export const LINK_FETCH_MESSAGES: Record<Exclude<LinkFetchErrorCode, 'invalid' | 'pinterest'>, string> = {
  blocked_address: 'That address points at a private network, so it cannot be imported.',
  dns: 'Could not find that website. Check the web address and try again.',
  timeout: 'That site took too long to answer. Try again later.',
  too_large: 'That page is too large to read (over 2 MB).',
  not_html: 'That link is not a web page, so no recipe could be read.',
  too_many_redirects: 'That link redirected too many times.',
  needs_login: 'That page needs you to sign in, so the recipe could not be read. Copy the recipe text and use Paste Text.',
  paywall: 'That page is behind a paywall, so the recipe could not be read. Copy the recipe text and use Paste Text.',
  refused: 'That site refused the request. Try again later, or copy the recipe text and use Paste Text.',
  unavailable: 'That page could not be loaded (the site reported an error or the page is gone).',
  network: 'Could not reach that site. Check the web address and try again.',
}

export type LinkFetchResult =
  | { ok: true; html: string; finalUrl: string; redirects: number }
  | { ok: false; error: LinkFetchErrorCode; message: string }

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

/**
 * Resolves a host name to every address it has. `signal` aborts at the
 * deadline; a resolver should stop its queries then.
 */
export type Resolver = (hostname: string, signal?: AbortSignal) => Promise<ResolvedAddress[]>

/** The slice of https.request this file uses; tests pass a fake. */
export type RequestFn = (options: https.RequestOptions) => ClientRequest

export interface LinkFetchOptions {
  resolve?: Resolver
  request?: RequestFn
  connectTimeoutMs?: number
  totalTimeoutMs?: number
  maxBytes?: number
}

class LinkFetchFailure extends Error {
  constructor(readonly code: LinkFetchErrorCode) {
    super(code)
  }
}

function fail(code: LinkFetchErrorCode, message?: string): LinkFetchResult {
  const text = message ?? (code === 'invalid' || code === 'pinterest' ? 'That web address cannot be imported.' : LINK_FETCH_MESSAGES[code])
  return { ok: false, error: code, message: text }
}

/** Per-query DNS timeout and attempts (c-ares). The total timeout still bounds the whole lookup. */
export const DNS_TIMEOUT_MS = 2_000
export const DNS_TRIES = 2

/** The slice of dns.promises.Resolver used here; tests pass a fake. */
export interface DnsQueryClient {
  resolve4(hostname: string): Promise<string[]>
  resolve6(hostname: string): Promise<string[]>
  cancel(): void
}

/**
 * A Resolver built on dns.promises.Resolver (c-ares): resolve4 and resolve6 in
 * parallel, each with its own timeout and retry count. Unlike dns.lookup
 * (getaddrinfo), these queries do not occupy a libuv threadpool thread, so a
 * slow DNS server cannot tie the pool up; at the deadline the queries are
 * cancelled. c-ares follows a CNAME chain and returns the final A and AAAA
 * records, which are what gets vetted. /etc/hosts is not consulted.
 *
 * A family with no records (ENODATA, ENOTFOUND) is simply empty. If one family
 * fails some other way (a timeout) the other family's addresses are still
 * used: only vetted addresses are ever connected to, so a missing answer can
 * only narrow the choice. If neither family answers, the lookup fails.
 */
export function createDnsResolver(makeClient: () => DnsQueryClient = () => new dns.promises.Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES })): Resolver {
  return async (hostname, signal) => {
    const client = makeClient()
    const onAbort = () => client.cancel()
    if (signal?.aborted) {
      client.cancel()
      throw new Error('aborted')
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const [v4, v6] = await Promise.allSettled([client.resolve4(hostname), client.resolve6(hostname)])
      const out: ResolvedAddress[] = []
      if (v4.status === 'fulfilled') for (const a of v4.value) out.push({ address: a, family: 4 })
      if (v6.status === 'fulfilled') for (const a of v6.value) out.push({ address: a, family: 6 })
      if (out.length === 0 && v4.status === 'rejected' && v6.status === 'rejected') throw new Error('dns')
      return out
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

export const systemResolver: Resolver = createDnsResolver()

/**
 * Resolves the name and returns every address to connect to, or a failure
 * code. Refuses the name when it has no address or when ANY address is not
 * public: a name that mixes a public and a private address must not get a
 * second chance.
 */
export async function resolveVettedAddresses(hostname: string, resolve: Resolver, signal?: AbortSignal): Promise<ResolvedAddress[] | LinkFetchErrorCode> {
  let addresses: ResolvedAddress[]
  try {
    addresses = await resolve(hostname, signal)
  } catch {
    return 'dns'
  }
  if (!Array.isArray(addresses) || addresses.length === 0) return 'dns'
  for (const a of addresses) if (!a || !isPublicIpAddress(a.address)) return 'blocked_address'
  return addresses.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }))
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/**
 * A `lookup` for net/tls connect that always answers with the vetted addresses
 * and never consults DNS. `all: true` (Node's happy-eyeballs connect) gets
 * every vetted address, so IPv4 is still tried when IPv6 is unreachable. The
 * plain form gets the first vetted address of the asked family, or the first.
 */
export function pinnedLookup(pins: ResolvedAddress[]) {
  const list = pins.map((p) => ({ address: p.address, family: p.family }))
  return (_hostname: string, options: LookupOptions | number | LookupCallback, callback?: LookupCallback): void => {
    const cb = (typeof options === 'function' ? options : callback) as LookupCallback
    const opts = typeof options === 'object' && options !== null ? options : {}
    if (list.length === 0) {
      cb(Object.assign(new Error('no vetted address'), { code: 'ENOTFOUND' }), '', 0)
      return
    }
    if (opts.all === true) {
      cb(null, list.map((a) => ({ ...a })))
      return
    }
    const family = typeof options === 'number' ? options : opts.family
    const pick = (family === 4 || family === 6 ? list.find((a) => a.family === family) : undefined) ?? list[0]
    cb(null, pick.address, pick.family)
  }
}

/** The request options for one hop: the host name for TLS, the pinned address for the socket. */
export function buildRequestOptions(url: URL, pins: ResolvedAddress[]): https.RequestOptions {
  return {
    protocol: 'https:',
    hostname: url.hostname,
    port: 443,
    path: `${url.pathname}${url.search}`,
    method: 'GET',
    // SNI and certificate verification are for the host name, not the IP.
    servername: url.hostname,
    rejectUnauthorized: true,
    lookup: pinnedLookup(pins) as unknown as https.RequestOptions['lookup'],
    // Node 20+ connects with autoSelectFamily on by default, which asks the
    // lookup for all addresses and tries every vetted one (IPv6 and IPv4).
    // A fresh connection every time: no pooled socket to some other address.
    agent: false,
    headers: {
      'User-Agent': RECIPE_IMPORT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml;q=0.9',
      'Accept-Encoding': 'gzip, deflate, br',
      'Accept-Language': 'en',
    },
  }
}

function sendRequest(url: URL, pins: ResolvedAddress[], request: RequestFn, connectTimeoutMs: number, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    let req: ClientRequest
    try {
      req = request(buildRequestOptions(url, pins))
    } catch {
      reject(new LinkFetchFailure('network'))
      return
    }
    let settled = false
    const connectTimer = setTimeout(() => req.destroy(new LinkFetchFailure('timeout')), connectTimeoutMs)
    const onAbort = () => req.destroy(new LinkFetchFailure('timeout'))
    signal.addEventListener('abort', onAbort, { once: true })
    const done = () => {
      settled = true
      clearTimeout(connectTimer)
      signal.removeEventListener('abort', onAbort)
    }
    // Every emitter keeps an 'error' listener for its whole life, also after the
    // promise settled or the stream was destroyed: a connection reset that
    // arrives late (Linux reports ECONNRESET on read) must never become an
    // uncaught exception that takes the server process down.
    req.on('error', (err) => {
      if (settled) return
      done()
      reject(err instanceof LinkFetchFailure ? err : new LinkFetchFailure(isDnsError(err) ? 'dns' : 'network'))
    })
    req.on('socket', (socket) => {
      socket.on('error', ignoreError)
      socket.once('secureConnect', () => clearTimeout(connectTimer))
    })
    req.once('response', (res: IncomingMessage) => {
      res.on('error', ignoreError)
      if (settled) {
        res.destroy()
        return
      }
      done()
      resolve(res)
    })
    req.end()
  })
}

/** Keeps a stream's late error from becoming uncaught; the caller already reports the failure. */
function ignoreError(): void {
  // nothing to do
}

function isDnsError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code
  return code === 'ENOTFOUND' || code === 'EAI_AGAIN'
}

function header(res: IncomingMessage, name: string): string {
  const v = res.headers[name]
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '')
}

export function isHtmlContentType(contentType: string): boolean {
  const t = contentType.split(';')[0].trim().toLowerCase()
  return t === 'text/html' || t === 'application/xhtml+xml'
}

/** Reads the body up to `maxBytes` (counted after decompression). */
async function readBody(res: IncomingMessage, maxBytes: number, signal: AbortSignal): Promise<Buffer | 'too_large'> {
  const declared = Number(header(res, 'content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.destroy()
    return 'too_large'
  }
  const encoding = header(res, 'content-encoding').trim().toLowerCase()
  res.on('error', ignoreError)
  let stream: Readable = res
  let decoder: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null
  if (encoding === 'gzip' || encoding === 'x-gzip') decoder = zlib.createGunzip()
  else if (encoding === 'deflate') decoder = zlib.createInflate()
  else if (encoding === 'br') decoder = zlib.createBrotliDecompress()
  else if (encoding !== '' && encoding !== 'identity') {
    res.destroy()
    throw new LinkFetchFailure('unavailable')
  }
  if (decoder) {
    // A reset or a corrupt body errors the decoder; the read loop below reports it.
    decoder.on('error', ignoreError)
    stream = pipeline(res, decoder, ignoreError)
  }
  const onAbort = () => {
    stream.destroy(new LinkFetchFailure('timeout'))
    res.destroy()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  const parts: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      total += buf.length
      if (total > maxBytes) {
        stream.destroy()
        res.destroy()
        return 'too_large'
      }
      parts.push(buf)
    }
  } catch (err) {
    if (err instanceof LinkFetchFailure) throw err
    throw new LinkFetchFailure(signal.aborted ? 'timeout' : 'network')
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
  if (signal.aborted) throw new LinkFetchFailure('timeout')
  return Buffer.concat(parts, total)
}

function charsetOf(contentType: string, bytes: Buffer): string {
  const m = /charset\s*=\s*"?([A-Za-z0-9_.:-]{1,40})/i.exec(contentType)
  if (m) return m[1].toLowerCase()
  const head = bytes.subarray(0, 2048).toString('latin1').toLowerCase()
  const meta = /charset\s*=\s*["']?([a-z0-9_.:-]{1,40})/.exec(head)
  return meta ? meta[1] : 'utf-8'
}

/** Bytes to text by the declared charset; UTF-8 when the label is unknown. */
export function decodePage(bytes: Buffer, contentType: string): string {
  const label = charsetOf(contentType, bytes)
  try {
    return new TextDecoder(label).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

const LOGIN_PATH = /(?:^|[/_-])(?:log[-_]?in|sign[-_]?in|sso|auth(?:enticate)?|register|sign[-_]?up)(?:[/._]|$)/i

/**
 * Downloads one page, following redirects by hand. Every hop is re-checked
 * (name rules, Pinterest, DNS vetting, pinning). Never throws.
 */
export async function fetchRecipePage(rawUrl: string, options: LinkFetchOptions = {}): Promise<LinkFetchResult> {
  const resolve = options.resolve ?? systemResolver
  const request = options.request ?? https.request
  const connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_PAGE_BYTES
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_URL_CHARS) return fail('invalid', 'That web address is too long.')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS)
  // Rejects at the deadline, so no stalled step (DNS included) can outlive it.
  const deadline = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new LinkFetchFailure('timeout')), { once: true })
  })
  deadline.catch(() => undefined)

  try {
    let current = rawUrl.trim()
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = checkRecipeLinkForFetch(current)
      if (!check.ok) {
        if (check.reason === 'pinterest') return fail('pinterest', PINTEREST_GUIDANCE_WEB.message)
        if (hop > 0) return fail('invalid', 'That site redirected to an address that cannot be imported.')
        return fail('invalid', check.message)
      }
      const url = new URL(check.url)
      // The fragment is never sent and is not part of the page address.
      url.hash = ''
      if (hop > 0 && LOGIN_PATH.test(url.pathname)) return fail('needs_login')

      const pins = await Promise.race([resolveVettedAddresses(url.hostname, resolve, controller.signal), deadline])
      if (typeof pins === 'string') return fail(pins)

      const res = await Promise.race([sendRequest(url, pins, request, connectTimeoutMs, controller.signal), deadline])
      const status = res.statusCode ?? 0

      if (status >= 300 && status < 400 && status !== 304) {
        const location = header(res, 'location')
        res.destroy()
        if (!location) return fail('unavailable')
        let next: URL
        try {
          next = new URL(location, url)
        } catch {
          return fail('invalid', 'That site redirected to an address that cannot be imported.')
        }
        next.hash = ''
        current = next.href
        continue
      }
      if (status < 200 || status >= 300 || status === 204) {
        res.destroy()
        if (status === 401) return fail('needs_login')
        if (status === 402) return fail('paywall')
        if (status === 403 || status === 429) return fail('refused')
        return fail('unavailable')
      }

      const type = header(res, 'content-type')
      if (!isHtmlContentType(type)) {
        res.destroy()
        return fail('not_html')
      }
      const body = await Promise.race([readBody(res, maxBytes, controller.signal), deadline])
      if (body === 'too_large') return fail('too_large')
      return { ok: true, html: decodePage(body, type), finalUrl: url.href, redirects: hop }
    }
    return fail('too_many_redirects')
  } catch (err) {
    if (err instanceof LinkFetchFailure) return fail(err.code)
    return fail(controller.signal.aborted ? 'timeout' : 'network')
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
