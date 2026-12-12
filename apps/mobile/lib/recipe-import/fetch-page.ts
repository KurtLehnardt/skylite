/**
 * Fetches the web page the user chose and reads a recipe from it. The network
 * call is injected (`fetchImpl`), so this file has no React Native imports and
 * is tested on Node; components/recipes/importWeb.ts binds `expo/fetch`.
 *
 * Rules (the address policy itself is in url-policy.ts):
 * - https only, checked again for every redirect (at most 5, followed by hand);
 * - 15 seconds in total, redirects and body included; the user can cancel;
 * - the body is read as a stream and stops at 2 MB;
 * - only text/html and application/xhtml+xml;
 * - no cookies or credentials are sent, and nothing else is sent: a GET with
 *   the User-Agent, an Accept header and nothing from the household.
 */
import {
  MAX_HTML_CHARS,
  extractRecipeFromHtml,
  HOME_PAGE_MESSAGE,
  detectPinterestLink,
  homePageNotice,
  isHomePageWithoutRecipe,
  isWebExtractError,
  resolveWebUrl,
  type WebRecipeDraft,
} from '@skylite/shared'
import { PINTEREST_MESSAGE, checkWebUrl, normalizeWebUrlInput } from './url-policy'

export const FETCH_TIMEOUT_MS = 15_000
export const MAX_REDIRECTS = 5
export const MAX_PAGE_BYTES = 2 * 1024 * 1024

export type FetchPageErrorCode =
  | 'bad_url'
  | 'pinterest'
  | 'not_a_recipe'
  | 'home_page'
  | 'blocked'
  | 'needs_login'
  | 'paywall'
  | 'offline'
  | 'too_large'
  | 'timeout'
  | 'unavailable'
  | 'cancelled'

export interface FetchPageError {
  ok: false
  error: FetchPageErrorCode
  message: string
  /** For `home_page`: the host of the page that was read, so the screen can show where the link led. */
  destination?: string
}

export const FETCH_ERROR_MESSAGES: Record<Exclude<FetchPageErrorCode, 'bad_url' | 'pinterest'>, string> = {
  not_a_recipe: 'Could not find a recipe on that page.',
  home_page: HOME_PAGE_MESSAGE,
  blocked: 'That site refused the request (it may block apps, or you have made too many requests). Try again later, or copy the recipe text and use Paste text.',
  needs_login: 'That page needs you to sign in, so the recipe could not be read. Copy the recipe text and use Paste text.',
  paywall: 'That page is behind a paywall, so the recipe could not be read. Copy the recipe text and use Paste text.',
  offline: 'Could not reach that site. Check your internet connection and the web address, then try again.',
  too_large: 'That page is too large to read (over 2 MB).',
  timeout: 'That site took too long to answer (over 15 seconds). Try again later.',
  unavailable: 'That page could not be loaded (the site reported an error or the page is gone).',
  cancelled: 'Import cancelled.',
}

function fail(error: FetchPageErrorCode, message?: string): FetchPageError {
  const text = message ?? (error === 'bad_url' || error === 'pinterest' ? 'That web address cannot be imported.' : FETCH_ERROR_MESSAGES[error])
  return { ok: false, error, message: text }
}

/** The slice of a fetch Response this file uses (expo/fetch and the web Response both fit). */
export interface PageResponse {
  status: number
  headers: { get(name: string): string | null }
  body?: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>
      cancel(reason?: unknown): Promise<void> | void
    }
  } | null
  text?(): Promise<string>
}

export interface PageRequestInit {
  method: 'GET'
  headers: Record<string, string>
  redirect: 'manual'
  credentials: 'omit'
  signal: AbortSignal
}

export type PageFetch = (url: string, init: PageRequestInit) => Promise<PageResponse>

export interface FetchPageOptions {
  fetchImpl: PageFetch
  userAgent: string
  /** The user's Cancel. */
  signal?: AbortSignal
  timeoutMs?: number
}

export type FetchPageResult = { ok: true; html: string; finalUrl: string; redirects: number } | FetchPageError

const LOGIN_PATH = /(?:^|[/_-])(?:log[-_]?in|sign[-_]?in|sso|auth(?:enticate)?|register|sign[-_]?up)(?:[/._]|$)/i

/** True when a redirect lands on a sign-in page. */
export function looksLikeLoginUrl(url: string): boolean {
  const m = /^https:\/\/[^/?#]+([^?#]*)/i.exec(url)
  const path = m ? m[1] : ''
  return LOGIN_PATH.test(path)
}

/** For a response with no Content-Type: does the start of the body look like an HTML page? */
export function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = latin1(bytes.subarray(0, 1024)).toLowerCase()
  return head.indexOf('<html') >= 0 || head.indexOf('<!doctype html') >= 0 || head.indexOf('<head') >= 0 || head.indexOf('<body') >= 0
}

function isHtmlType(contentType: string | null): boolean {
  if (!contentType) return false
  const t = contentType.split(';')[0].trim().toLowerCase()
  return t === 'text/html' || t === 'application/xhtml+xml'
}

function charsetOf(contentType: string | null): string {
  const m = contentType ? /charset\s*=\s*"?([A-Za-z0-9_.:-]{1,40})/i.exec(contentType) : null
  return m ? m[1].toLowerCase() : ''
}

/** UTF-8 decoder for engines without TextDecoder. Invalid bytes become U+FFFD. */
export function decodeUtf8(bytes: Uint8Array): string {
  const out: string[] = []
  let chunk: number[] = []
  const flush = () => {
    out.push(String.fromCharCode.apply(null, chunk))
    chunk = []
  }
  const n = bytes.length
  let i = 0
  while (i < n) {
    const b = bytes[i]
    let cp = 0xfffd
    let len = 1
    if (b < 0x80) cp = b
    else if (b >= 0xc2 && b <= 0xdf && i + 1 < n && (bytes[i + 1] & 0xc0) === 0x80) {
      cp = ((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)
      len = 2
    } else if (b >= 0xe0 && b <= 0xef && i + 2 < n && (bytes[i + 1] & 0xc0) === 0x80 && (bytes[i + 2] & 0xc0) === 0x80) {
      cp = ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
      len = 3
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) cp = 0xfffd
    } else if (b >= 0xf0 && b <= 0xf4 && i + 3 < n && (bytes[i + 1] & 0xc0) === 0x80 && (bytes[i + 2] & 0xc0) === 0x80 && (bytes[i + 3] & 0xc0) === 0x80) {
      cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f)
      len = 4
      if (cp < 0x10000 || cp > 0x10ffff) cp = 0xfffd
    }
    if (cp > 0xffff) {
      cp -= 0x10000
      chunk.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
    } else chunk.push(cp)
    i += len
    if (chunk.length >= 4000) flush()
  }
  flush()
  return out.join('')
}

function latin1(bytes: Uint8Array): string {
  const out: string[] = []
  for (let i = 0; i < bytes.length; i += 4000) {
    out.push(String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, i, i + 4000) as number[]))
  }
  return out.join('')
}

/** Windows-1252 characters for bytes 0x80 to 0x9F (the rest of the range is C1 controls in Latin-1). U+FFFD where undefined. */
const CP1252_HIGH = [
  0x20ac, 0xfffd, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0xfffd, 0x017d, 0xfffd,
  0xfffd, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0xfffd, 0x017e, 0x0178,
]
/** ISO 8859-15 differs from Latin-1 at eight positions. */
const LATIN9: Record<number, number> = { 0xa4: 0x20ac, 0xa6: 0x0160, 0xa8: 0x0161, 0xb4: 0x017d, 0xb8: 0x017e, 0xbc: 0x0152, 0xbd: 0x0153, 0xbe: 0x0178 }

/** Windows-1252 (what browsers use for the "iso-8859-1" and "latin1" labels), or ISO 8859-15. */
function decodeSingleByte(bytes: Uint8Array, latin9: boolean): string {
  const out: string[] = []
  for (let i = 0; i < bytes.length; i += 4000) {
    const codes: number[] = []
    const end = Math.min(bytes.length, i + 4000)
    for (let k = i; k < end; k++) {
      const b = bytes[k]
      if (latin9) codes.push(LATIN9[b] ?? b)
      else codes.push(b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80] : b)
    }
    out.push(String.fromCharCode.apply(null, codes))
  }
  return out.join('')
}

/** Bytes to text by the declared charset: UTF-8 (default), or Windows-1252 and ISO 8859-15 as a byte per character. */
export function decodePage(bytes: Uint8Array, contentType: string | null): string {
  let cs = charsetOf(contentType)
  if (!cs) {
    // A meta tag near the top may declare it.
    const head = latin1(bytes.subarray(0, 2048)).toLowerCase()
    const m = /charset\s*=\s*["']?([a-z0-9_.:-]{1,40})/.exec(head)
    cs = m ? m[1] : ''
  }
  if (cs === 'iso-8859-15' || cs === 'latin9') return decodeSingleByte(bytes, true)
  if (cs === 'iso-8859-1' || cs === 'latin1' || cs === 'windows-1252' || cs === 'cp1252' || cs === 'us-ascii') return decodeSingleByte(bytes, false)
  const TD = (globalThis as { TextDecoder?: new (label?: string) => { decode(b: Uint8Array): string } }).TextDecoder
  if (TD) {
    try {
      return new TD('utf-8').decode(bytes)
    } catch {
      // fall through
    }
  }
  return decodeUtf8(bytes)
}

async function readBody(resp: PageResponse): Promise<Uint8Array | 'too_large'> {
  const declared = Number(resp.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_PAGE_BYTES) {
    try {
      await resp.body?.getReader().cancel('too large')
    } catch {
      // ignore
    }
    return 'too_large'
  }
  if (!resp.body) {
    const text = resp.text ? await resp.text() : ''
    if (text.length > MAX_HTML_CHARS) return 'too_large'
    const bytes = new Uint8Array(text.length * 3)
    // Rare path (no stream): re-encode so the rest of the code sees bytes.
    let o = 0
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (c < 0x80) bytes[o++] = c
      else if (c < 0x800) {
        bytes[o++] = 0xc0 | (c >> 6)
        bytes[o++] = 0x80 | (c & 0x3f)
      } else {
        bytes[o++] = 0xe0 | (c >> 12)
        bytes[o++] = 0x80 | ((c >> 6) & 0x3f)
        bytes[o++] = 0x80 | (c & 0x3f)
      }
    }
    return bytes.subarray(0, o)
  }
  const reader = resp.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.length
    if (total > MAX_PAGE_BYTES) {
      try {
        await reader.cancel('too large')
      } catch {
        // ignore
      }
      return 'too_large'
    }
    parts.push(value)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return all
}

/** Downloads one page by hand-followed redirects. Never throws. */
export async function fetchRecipePage(rawUrl: string, options: FetchPageOptions): Promise<FetchPageResult> {
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onUserAbort = () => controller.abort()
  // Rejects when the request is aborted, so a stalled read cannot outlive the timeout.
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
  aborted.catch(() => undefined)
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer)
      return fail('cancelled')
    }
    options.signal.addEventListener('abort', onUserAbort)
  }
  try {
    // A Pinterest link is refused before anything else, whatever its scheme or port.
    if (detectPinterestLink(rawUrl)) return fail('pinterest', PINTEREST_MESSAGE)
    let current = normalizeWebUrlInput(rawUrl)
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = checkWebUrl(current)
      if (!check.ok) {
        if (hop > 0 && check.reason === 'bad_url') {
          const insecure = /^http:/i.test(current)
          return fail('bad_url', insecure ? 'That site redirected to an insecure (http) address. Only secure (https) links can be imported.' : `That site redirected to an address that cannot be imported. ${check.message}`)
        }
        return fail(check.reason, check.message)
      }
      if (hop > 0 && looksLikeLoginUrl(check.url)) return fail('needs_login')
      let resp: PageResponse
      try {
        resp = await Promise.race([
          options.fetchImpl(check.url, {
            method: 'GET',
            headers: { 'User-Agent': options.userAgent, Accept: 'text/html,application/xhtml+xml;q=0.9' },
            redirect: 'manual',
            credentials: 'omit',
            signal: controller.signal,
          }),
          aborted,
        ])
      } catch {
        return controller.signal.aborted ? fail(timedOut ? 'timeout' : 'cancelled') : fail('offline')
      }
      const status = resp.status
      if (status >= 300 && status < 400 && status !== 304) {
        const location = resp.headers.get('location')
        try {
          await resp.body?.getReader().cancel('redirect')
        } catch {
          // ignore
        }
        if (!location) return fail('unavailable')
        const next = resolveWebUrl(location, check.url)
        if (!next) return fail('bad_url', 'That site sent you to an address that cannot be imported.')
        current = next
        continue
      }
      if (status === 401) return fail('needs_login')
      if (status === 402) return fail('paywall')
      if (status === 403 || status === 429) return fail('blocked')
      if (status < 200 || status >= 300 || status === 204) return fail('unavailable')
      const type = resp.headers.get('content-type')
      // No content type at all: decide from the first bytes below. Any other non-HTML type is refused now.
      const noType = !type || type.trim() === ''
      if (!noType && !isHtmlType(type)) {
        try {
          await resp.body?.getReader().cancel('not html')
        } catch {
          // ignore
        }
        return fail('not_a_recipe', 'That link is not a web page, so no recipe could be read.')
      }
      let bytes: Uint8Array | 'too_large'
      try {
        bytes = await Promise.race([readBody(resp), aborted])
      } catch {
        return controller.signal.aborted ? fail(timedOut ? 'timeout' : 'cancelled') : fail('offline')
      }
      if (bytes === 'too_large') return fail('too_large')
      if (noType && !looksLikeHtml(bytes)) return fail('not_a_recipe', 'That link is not a web page, so no recipe could be read.')
      if (controller.signal.aborted) return fail(timedOut ? 'timeout' : 'cancelled')
      return { ok: true, html: decodePage(bytes, type), finalUrl: check.url, redirects: hop }
    }
    return fail('unavailable', 'That link redirected too many times.')
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onUserAbort)
  }
}

function hostOf(url: string): string {
  const m = /^https:\/\/([^/?#:]+)/i.exec(url)
  return m ? m[1].toLowerCase() : ''
}

export type ImportFromUrlResult = { ok: true; recipe: WebRecipeDraft } | FetchPageError

/** Fetches the page and reads the recipe. `recipe.sourceUrl` is the address that was actually read. */
export async function importRecipeFromUrl(rawUrl: string, options: FetchPageOptions): Promise<ImportFromUrlResult> {
  const page = await fetchRecipePage(rawUrl, options)
  if (!page.ok) return page
  const extracted = extractRecipeFromHtml(page.html, page.finalUrl)
  // A site's front page has no recipe on it. Say so, and show where the link led.
  if (isHomePageWithoutRecipe(page.finalUrl, extracted)) {
    return { ok: false, error: 'home_page', message: HOME_PAGE_MESSAGE, destination: hostOf(page.finalUrl) }
  }
  if (isWebExtractError(extracted)) {
    return { ok: false, error: extracted.error === 'too_large' ? 'too_large' : extracted.error, message: extracted.message }
  }
  // A front page that really holds one recipe is kept; the review screen shows a note to check it.
  const notice = homePageNotice(page.finalUrl, extracted)
  if (notice) return { ok: true, recipe: { ...extracted, warnings: [...extracted.warnings, notice] } }
  return { ok: true, recipe: extracted }
}
