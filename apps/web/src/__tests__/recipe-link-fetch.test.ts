import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import http from 'node:http'
import { afterEach } from 'vitest'
import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import type https from 'node:https'
import type { ClientRequest } from 'node:http'
import {
  createDnsResolver,
  fetchRecipePage,
  pinnedLookup,
  resolveVettedAddresses,
  type DnsQueryClient,
  RECIPE_IMPORT_USER_AGENT,
  type RequestFn,
  type ResolvedAddress,
  type Resolver,
} from '@/lib/recipe-link-fetch'
import { PINTEREST_GUIDANCE_WEB } from '@/lib/recipe-link-guard'

/**
 * No real network here: DNS is a fake Resolver and the HTTPS request is a fake
 * RequestFn. The fake looks replies up by "host/path" and answers through a
 * PassThrough stream, so the real body reading, caps and timeouts run.
 */

interface Reply {
  status: number
  headers?: Record<string, string>
  body?: Buffer | string | Array<Buffer | string>
  /** Send headers, then never finish the body. */
  stallBody?: boolean
  /** Never answer at all (connect never completes). */
  never?: boolean
  /** Fail the request with this error. */
  error?: Error
}

const PUBLIC: ResolvedAddress = { address: '93.184.215.14', family: 4 }

function resolverFrom(map: Record<string, ResolvedAddress[]>): Resolver & { calls: string[] } {
  const calls: string[] = []
  const fn = (async (host: string) => {
    calls.push(host)
    const r = map[host]
    if (!r) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
    return r
  }) as Resolver & { calls: string[] }
  fn.calls = calls
  return fn
}

function fakeRequest(replies: Record<string, Reply>): RequestFn & { calls: https.RequestOptions[] } {
  const calls: https.RequestOptions[] = []
  const fn = ((opts: https.RequestOptions) => {
    calls.push(opts)
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: (e?: Error) => unknown }
    let destroyed = false
    req.destroy = (err?: Error) => {
      if (destroyed) return req
      destroyed = true
      if (err) setImmediate(() => req.emit('error', err))
      return req
    }
    req.end = () => {
      const reply = replies[`${opts.hostname}${opts.path}`]
      if (!reply || reply.never) return
      setImmediate(() => {
        if (destroyed) return
        if (reply.error) {
          req.emit('error', reply.error)
          return
        }
        const res = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> }
        res.statusCode = reply.status
        res.headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
        req.emit('response', res)
        const parts = reply.body === undefined ? [] : Array.isArray(reply.body) ? reply.body : [reply.body]
        for (const p of parts) res.write(p)
        if (!reply.stallBody) res.end()
      })
    }
    return req as unknown as ClientRequest
  }) as RequestFn & { calls: https.RequestOptions[] }
  fn.calls = calls
  return fn
}

const HTML = { 'content-type': 'text/html; charset=utf-8' }
const PAGE = '<html><head><title>Bread</title></head><body>hi</body></html>'

describe('resolveVettedAddress (mock DNS)', () => {
  it('returns the address of a public name', async () => {
    expect(await resolveVettedAddresses('example.com', resolverFrom({ 'example.com': [PUBLIC] }))).toEqual([PUBLIC])
  })

  it.each([
    [[{ address: '10.0.0.5', family: 4 }]],
    [[{ address: '127.0.0.1', family: 4 }]],
    [[{ address: '169.254.169.254', family: 4 }]],
    [[{ address: '100.64.1.1', family: 4 }]],
    [[{ address: '::1', family: 6 }]],
    [[{ address: 'fd00:ec2::254', family: 6 }]],
    [[{ address: '::ffff:192.168.0.1', family: 6 }]],
  ] as Array<[ResolvedAddress[]]>)('refuses a name that resolves to a private address: %j', async (addrs) => {
    expect(await resolveVettedAddresses('evil.example', resolverFrom({ 'evil.example': addrs }))).toBe('blocked_address')
  })

  it('refuses a name with a mix of public and private addresses, whatever the order', async () => {
    const mixed1 = resolverFrom({ 'mixed.example': [PUBLIC, { address: '10.0.0.1', family: 4 }] })
    const mixed2 = resolverFrom({ 'mixed.example': [{ address: '::1', family: 6 }, PUBLIC] })
    expect(await resolveVettedAddresses('mixed.example', mixed1)).toBe('blocked_address')
    expect(await resolveVettedAddresses('mixed.example', mixed2)).toBe('blocked_address')
  })

  it('treats no address or a lookup failure as a DNS error', async () => {
    expect(await resolveVettedAddresses('none.example', resolverFrom({ 'none.example': [] }))).toBe('dns')
    expect(await resolveVettedAddresses('gone.example', resolverFrom({}))).toBe('dns')
  })
})

describe('createDnsResolver (c-ares A and AAAA)', () => {
  function client(v4: string[] | Error, v6: string[] | Error, cancel = vi.fn()): DnsQueryClient & { cancel: typeof cancel } {
    return {
      resolve4: vi.fn(async () => {
        if (v4 instanceof Error) throw v4
        return v4
      }),
      resolve6: vi.fn(async () => {
        if (v6 instanceof Error) throw v6
        return v6
      }),
      cancel,
    }
  }
  const noData = () => Object.assign(new Error('queryAaaa ENODATA'), { code: 'ENODATA' })

  it('returns the A and AAAA records together', async () => {
    const r = createDnsResolver(() => client(['93.184.215.14'], ['2606:2800:21f:cb07:6820:80da:af6b:8b2c']))
    expect(await r('example.com')).toEqual([
      { address: '93.184.215.14', family: 4 },
      { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 },
    ])
  })

  it('a family with no records is empty; the other is kept', async () => {
    const r = createDnsResolver(() => client(['93.184.215.14'], noData()))
    expect(await r('v4only.example')).toEqual([{ address: '93.184.215.14', family: 4 }])
  })

  it('fails when neither family answers', async () => {
    const r = createDnsResolver(() => client(noData(), noData()))
    await expect(r('gone.example')).rejects.toThrow()
    expect(await resolveVettedAddresses('gone.example', r)).toBe('dns')
  })

  it('a CNAME chain that ends at a private address is refused (resolve4 returns the final A records)', async () => {
    // www.example.com CNAME -> internal.corp.example -> 10.0.0.7: c-ares follows the chain and answers 10.0.0.7.
    const r = createDnsResolver(() => client(['10.0.0.7'], noData()))
    expect(await resolveVettedAddresses('www.example.com', r)).toBe('blocked_address')
  })

  it('a private AAAA record alongside a public A record is refused', async () => {
    const r = createDnsResolver(() => client(['93.184.215.14'], ['fd00::1']))
    expect(await resolveVettedAddresses('mixed.example', r)).toBe('blocked_address')
  })

  it('cancels the queries at the deadline, so a slow DNS server cannot hold the fetch', async () => {
    const cancel = vi.fn()
    const hanging: DnsQueryClient = { resolve4: () => new Promise(() => undefined), resolve6: () => new Promise(() => undefined), cancel }
    const resolve = createDnsResolver(() => hanging)
    const request = fakeRequest({})
    const r = await fetchRecipePage('https://example.com/', { resolve, request, totalTimeoutMs: 40 })
    expect(r).toMatchObject({ ok: false, error: 'timeout' })
    expect(cancel).toHaveBeenCalled()
    expect(request.calls).toHaveLength(0)
  })

  it('the default resolver is c-ares, not getaddrinfo', async () => {
    const dns = await import('node:dns')
    const lookup = vi.spyOn(dns.promises, 'lookup')
    const resolve4 = vi.spyOn(dns.promises.Resolver.prototype, 'resolve4').mockResolvedValue(['93.184.215.14'])
    const resolve6 = vi.spyOn(dns.promises.Resolver.prototype, 'resolve6').mockRejectedValue(noData())
    try {
      expect(await createDnsResolver()('example.com')).toEqual([{ address: '93.184.215.14', family: 4 }])
      expect(lookup).not.toHaveBeenCalled()
    } finally {
      lookup.mockRestore()
      resolve4.mockRestore()
      resolve6.mockRestore()
    }
  })
})

describe('pinnedLookup', () => {
  const V4: ResolvedAddress = { address: '93.184.215.14', family: 4 }
  const V6: ResolvedAddress = { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 }

  it('answers with every vetted address for all:true and never asks DNS', () => {
    const lookup = pinnedLookup([V6, V4])
    const all = vi.fn()
    lookup('anything.example', { all: true }, all)
    expect(all).toHaveBeenCalledWith(null, [V6, V4])
  })

  it('the plain form answers with the first address of the asked family, or the first', () => {
    const lookup = pinnedLookup([V6, V4])
    const plain = vi.fn()
    lookup('anything.example', {}, plain)
    expect(plain).toHaveBeenCalledWith(null, V6.address, 6)
    const four = vi.fn()
    lookup('anything.example', { family: 4 }, four)
    expect(four).toHaveBeenCalledWith(null, V4.address, 4)
  })

  it('falls back to IPv4 when the IPv6 address is unreachable (real sockets, happy eyeballs)', async () => {
    // A server on 127.0.0.1 only. The pinned list puts ::1 first; nothing listens there.
    const server = net.createServer((s) => {
      // The client closes as soon as it connects; on Linux the server then reads ECONNRESET.
      s.on('error', () => undefined)
      s.end('hi')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as net.AddressInfo
    try {
      const lookup = pinnedLookup([
        { address: '::1', family: 6 },
        { address: '127.0.0.1', family: 4 },
      ])
      const remote = await new Promise<string>((resolve, reject) => {
        const sock = net.connect({ host: 'pinned.test', port, lookup: lookup as unknown as net.LookupFunction, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 100 } as net.NetConnectOpts)
        sock.on('error', () => undefined)
        sock.once('connect', () => {
          resolve(sock.remoteAddress ?? '')
          sock.end()
        })
        sock.once('close', () => reject(new Error('closed before connect')))
      })
      expect(remote).toBe('127.0.0.1')
    } finally {
      server.close()
    }
  })
})

describe('fetchRecipePage: connection', () => {
  it('connects to the vetted address only, with SNI and certificate checks for the host name', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const request = fakeRequest({ 'example.com/r/bread?x=1': { status: 200, headers: HTML, body: PAGE } })
    const r = await fetchRecipePage('https://example.com/r/bread?x=1#top', { resolve, request })
    expect(r).toMatchObject({ ok: true, finalUrl: 'https://example.com/r/bread?x=1', redirects: 0 })
    expect(r.ok && r.html).toBe(PAGE)
    const opts = request.calls[0]
    expect(opts).toMatchObject({
      protocol: 'https:',
      hostname: 'example.com',
      servername: 'example.com',
      port: 443,
      method: 'GET',
      agent: false,
      rejectUnauthorized: true,
      path: '/r/bread?x=1',
    })
    const headers = Object.fromEntries(Object.entries(opts.headers as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    expect(headers['user-agent']).toBe(RECIPE_IMPORT_USER_AGENT)
    expect(headers.cookie).toBeUndefined()
    expect(headers.authorization).toBeUndefined()
    const cb = vi.fn()
    ;(opts.lookup as unknown as (h: string, o: object, c: typeof cb) => void)('example.com', { all: true }, cb)
    expect(cb).toHaveBeenCalledWith(null, [PUBLIC])
  })

  it('pins every vetted address of a name, not only the first', async () => {
    const V6: ResolvedAddress = { address: '2606:4700::6810:84e5', family: 6 }
    const resolve = resolverFrom({ 'example.com': [V6, PUBLIC] })
    const request = fakeRequest({ 'example.com/': { status: 200, headers: HTML, body: PAGE } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request })).toMatchObject({ ok: true })
    const cb = vi.fn()
    ;(request.calls[0].lookup as unknown as (h: string, o: object, c: typeof cb) => void)('example.com', { all: true }, cb)
    expect(cb).toHaveBeenCalledWith(null, [V6, PUBLIC])
  })

  it('DNS rebinding: the name is resolved once and the connection uses that first answer', async () => {
    let n = 0
    const rebinding: Resolver = async () => {
      n++
      return n === 1 ? [PUBLIC] : [{ address: '127.0.0.1', family: 4 }]
    }
    const request = fakeRequest({ 'rebind.example/': { status: 200, headers: HTML, body: PAGE } })
    const r = await fetchRecipePage('https://rebind.example/', { resolve: rebinding, request })
    expect(r.ok).toBe(true)
    expect(n).toBe(1)
    // Whatever the socket layer asks later, it gets the vetted address, not a fresh lookup.
    const lookup = request.calls[0].lookup as unknown as (h: string, o: object, c: (...a: unknown[]) => void) => void
    const cb = vi.fn()
    lookup('rebind.example', {}, cb)
    expect(cb).toHaveBeenCalledWith(null, PUBLIC.address, 4)
    expect(n).toBe(1)
  })

  it('a name that resolves to a private address is refused before any request', async () => {
    const resolve = resolverFrom({ 'internal.example.com': [{ address: '10.1.2.3', family: 4 }] })
    const request = fakeRequest({})
    const r = await fetchRecipePage('https://internal.example.com/', { resolve, request })
    expect(r).toMatchObject({ ok: false, error: 'blocked_address' })
    expect(request.calls).toHaveLength(0)
  })

  it('refuses IP literals, http, odd ports and local names before DNS', async () => {
    const resolve = resolverFrom({})
    const request = fakeRequest({})
    for (const url of ['https://127.0.0.1/', 'http://example.com/', 'https://example.com:8443/', 'https://localhost.localdomain/', 'https://[::1]/']) {
      expect(await fetchRecipePage(url, { resolve, request }), url).toMatchObject({ ok: false, error: 'invalid' })
    }
    expect(resolve.calls).toHaveLength(0)
    expect(request.calls).toHaveLength(0)
  })

  it('a Pinterest link shows the guidance and is never resolved or requested', async () => {
    const resolve = resolverFrom({})
    const request = fakeRequest({})
    const r = await fetchRecipePage('https://pin.it/abc123', { resolve, request })
    expect(r).toEqual({ ok: false, error: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message })
    expect(resolve.calls).toHaveLength(0)
    expect(request.calls).toHaveLength(0)
  })

  it('does not echo network error details to the caller', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const request = fakeRequest({ 'example.com/': { status: 0, error: new Error('connect ECONNREFUSED 10.9.8.7:443 secret-host') } })
    const r = await fetchRecipePage('https://example.com/', { resolve, request })
    expect(r).toMatchObject({ ok: false, error: 'network' })
    expect(JSON.stringify(r)).not.toMatch(/ECONNREFUSED|10\.9\.8\.7|secret/)
  })

  it('maps status codes to fixed messages', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const request = fakeRequest({
      'example.com/401': { status: 401, headers: HTML },
      'example.com/403': { status: 403, headers: HTML },
      'example.com/404': { status: 404, headers: HTML, body: 'Not found: /var/www/secret' },
      'example.com/500': { status: 500, headers: HTML },
    })
    expect(await fetchRecipePage('https://example.com/401', { resolve, request })).toMatchObject({ error: 'needs_login' })
    expect(await fetchRecipePage('https://example.com/403', { resolve, request })).toMatchObject({ error: 'refused' })
    const notFound = await fetchRecipePage('https://example.com/404', { resolve, request })
    expect(notFound).toMatchObject({ error: 'unavailable' })
    expect(JSON.stringify(notFound)).not.toContain('/var/www')
    expect(await fetchRecipePage('https://example.com/500', { resolve, request })).toMatchObject({ error: 'unavailable' })
  })
})

describe('fetchRecipePage: redirects are followed by hand and re-checked', () => {
  it('follows a relative redirect and reports the page actually read', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC], 'www.example.com': [PUBLIC] })
    const request = fakeRequest({
      'example.com/a': { status: 301, headers: { location: 'https://www.example.com/a' } },
      'www.example.com/a': { status: 302, headers: { location: '/b?c=1' } },
      'www.example.com/b?c=1': { status: 200, headers: HTML, body: PAGE },
    })
    const r = await fetchRecipePage('https://example.com/a', { resolve, request })
    expect(r).toMatchObject({ ok: true, finalUrl: 'https://www.example.com/b?c=1', redirects: 2 })
    expect(resolve.calls).toEqual(['example.com', 'www.example.com', 'www.example.com'])
  })

  it('re-resolves and refuses a redirect to a name with a private address', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC], 'evil.example.net': [{ address: '169.254.169.254', family: 4 }] })
    const request = fakeRequest({ 'example.com/': { status: 302, headers: { location: 'https://evil.example.net/latest/meta-data' } } })
    const r = await fetchRecipePage('https://example.com/', { resolve, request })
    expect(r).toMatchObject({ ok: false, error: 'blocked_address' })
    expect(request.calls).toHaveLength(1)
  })

  it.each([
    'http://example.com/insecure',
    'https://127.0.0.1/',
    'https://[::ffff:127.0.0.1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://example.com:8080/',
    'https://metadata.google.internal/',
    'https://user:pw@example.com/',
  ])('refuses a redirect to %s without requesting it', async (location) => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const request = fakeRequest({ 'example.com/': { status: 307, headers: { location } } })
    const r = await fetchRecipePage('https://example.com/', { resolve, request })
    expect(r).toMatchObject({ ok: false, error: 'invalid' })
    expect(request.calls).toHaveLength(1)
  })

  it('refuses a redirect to Pinterest with the guidance', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const request = fakeRequest({ 'example.com/': { status: 302, headers: { location: 'https://www.pinterest.com/pin/123/' } } })
    const r = await fetchRecipePage('https://example.com/', { resolve, request })
    expect(r).toEqual({ ok: false, error: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message })
    expect(request.calls).toHaveLength(1)
  })

  it('allows 5 redirects and refuses the 6th', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const chain = (n: number) => {
      const replies: Record<string, Reply> = {}
      for (let i = 0; i < n; i++) replies[`example.com/${i}`] = { status: 302, headers: { location: `/${i + 1}` } }
      replies[`example.com/${n}`] = { status: 200, headers: HTML, body: PAGE }
      return fakeRequest(replies)
    }
    expect(await fetchRecipePage('https://example.com/0', { resolve, request: chain(5) })).toMatchObject({ ok: true, redirects: 5 })
    const six = chain(6)
    expect(await fetchRecipePage('https://example.com/0', { resolve, request: six })).toMatchObject({ ok: false, error: 'too_many_redirects' })
    expect(six.calls).toHaveLength(6)
  })

  it('a redirect to a sign-in page is reported as needing a login', async () => {
    const resolve = resolverFrom({ 'example.com': [PUBLIC] })
    const request = fakeRequest({ 'example.com/r': { status: 302, headers: { location: '/login?next=/r' } } })
    expect(await fetchRecipePage('https://example.com/r', { resolve, request })).toMatchObject({ ok: false, error: 'needs_login' })
  })
})

describe('fetchRecipePage: size cap, timeouts and content type', () => {
  const resolve = resolverFrom({ 'example.com': [PUBLIC] })

  it('refuses a declared Content-Length over the cap', async () => {
    const request = fakeRequest({ 'example.com/': { status: 200, headers: { ...HTML, 'content-length': String(3 * 1024 * 1024) }, body: PAGE } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request })).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('stops a body that grows past the cap while streaming (no Content-Length)', async () => {
    const chunk = Buffer.alloc(600, 0x61)
    const request = fakeRequest({ 'example.com/': { status: 200, headers: HTML, body: [chunk, chunk, chunk], stallBody: true } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request, maxBytes: 1000 })).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('counts the cap after decompression (a gzip bomb is stopped)', async () => {
    const bomb = gzipSync(Buffer.alloc(200_000, 0x61))
    expect(bomb.length).toBeLessThan(1000)
    const request = fakeRequest({ 'example.com/': { status: 200, headers: { ...HTML, 'content-encoding': 'gzip' }, body: bomb } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request, maxBytes: 10_000 })).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('reads a gzip page under the cap', async () => {
    const request = fakeRequest({ 'example.com/': { status: 200, headers: { ...HTML, 'content-encoding': 'gzip' }, body: gzipSync(PAGE) } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request })).toMatchObject({ ok: true, html: PAGE })
  })

  it('times out when the connection never completes', async () => {
    const request = fakeRequest({ 'example.com/': { status: 0, never: true } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request, connectTimeoutMs: 30 })).toMatchObject({ ok: false, error: 'timeout' })
  })

  it('times out on a body that stalls (total timeout)', async () => {
    const request = fakeRequest({ 'example.com/': { status: 200, headers: HTML, body: '<html>', stallBody: true } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request, totalTimeoutMs: 50 })).toMatchObject({ ok: false, error: 'timeout' })
  })

  it('times out on DNS that never answers', async () => {
    const hang: Resolver = () => new Promise(() => undefined)
    const request = fakeRequest({})
    expect(await fetchRecipePage('https://example.com/', { resolve: hang, request, totalTimeoutMs: 50 })).toMatchObject({ ok: false, error: 'timeout' })
    expect(request.calls).toHaveLength(0)
  })

  it.each(['application/json', 'image/png', 'text/plain', 'application/pdf', ''])('refuses content type %j', async (type) => {
    const request = fakeRequest({ 'example.com/': { status: 200, headers: type ? { 'content-type': type } : {}, body: PAGE } })
    expect(await fetchRecipePage('https://example.com/', { resolve, request })).toMatchObject({ ok: false, error: 'not_html' })
  })

  it('accepts text/html and application/xhtml+xml, and decodes the declared charset', async () => {
    const request = fakeRequest({
      'example.com/x': { status: 200, headers: { 'content-type': 'application/xhtml+xml' }, body: PAGE },
      'example.com/w': { status: 200, headers: { 'content-type': 'text/html; charset=windows-1252' }, body: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x96]) },
    })
    expect(await fetchRecipePage('https://example.com/x', { resolve, request })).toMatchObject({ ok: true })
    expect(await fetchRecipePage('https://example.com/w', { resolve, request })).toMatchObject({ ok: true, html: 'café –' })
  })

  it('refuses an over-long address', async () => {
    expect(await fetchRecipePage(`https://example.com/${'a'.repeat(3000)}`, { resolve, request: fakeRequest({}) })).toMatchObject({ ok: false, error: 'invalid' })
  })
})

describe('fetchRecipePage: a connection reset never escapes as an uncaught error', () => {
  /**
   * Real sockets: a local plain-HTTP server stands in for the site. The fake
   * request maps the https options onto http.request to that server (the pinned
   * lookup is replaced by 127.0.0.1); everything else, including the body
   * reading and the error handling, is the production code.
   */
  const uncaught: unknown[] = []
  const onUncaught = (e: unknown) => uncaught.push(e)
  const servers: http.Server[] = []

  afterEach(async () => {
    for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()))
  })

  async function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<RequestFn> {
    const server = http.createServer(handler)
    server.on('clientError', () => undefined)
    servers.push(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as net.AddressInfo
    return ((opts: https.RequestOptions) =>
      http.request({
        ...opts,
        protocol: 'http:',
        port,
        agent: undefined,
        lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as unknown as net.LookupFunction,
      })) as RequestFn
  }

  /** Lets late socket events (the RST, close) arrive before checking. */
  const settle = () => new Promise((r) => setTimeout(r, 100))

  async function expectNoUncaught(run: () => Promise<unknown>) {
    uncaught.length = 0
    process.on('uncaughtException', onUncaught)
    process.on('unhandledRejection', onUncaught)
    try {
      const result = await run()
      await settle()
      expect(uncaught).toEqual([])
      return result
    } finally {
      process.off('uncaughtException', onUncaught)
      process.off('unhandledRejection', onUncaught)
    }
  }

  const resolve: Resolver = async () => [PUBLIC]

  it('late errors on the request, the socket and the response after the fetch settled are absorbed (deterministic)', async () => {
    const reset = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -104, syscall: 'read' })
    const emitters: { req?: EventEmitter; res?: PassThrough; socket?: EventEmitter } = {}
    const request = ((opts: https.RequestOptions) => {
      void opts
      const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => unknown }
      emitters.req = req
      req.destroy = () => req
      req.end = () =>
        setImmediate(() => {
          const socket = new EventEmitter()
          emitters.socket = socket
          req.emit('socket', socket)
          const res = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> }
          emitters.res = res
          res.statusCode = 200
          res.headers = { 'content-type': 'text/html' }
          req.emit('response', res)
          res.end(PAGE)
        })
      return req as unknown as ClientRequest
    }) as RequestFn
    const r = await expectNoUncaught(async () => {
      const out = await fetchRecipePage('https://example.com/', { resolve, request })
      // Linux can deliver a reset after the body was read and the promise settled.
      emitters.socket!.emit('error', reset())
      emitters.req!.emit('error', reset())
      emitters.req!.emit('error', reset())
      emitters.res!.emit('error', reset())
      return out
    })
    expect(r).toMatchObject({ ok: true, html: PAGE })
  })

  it('the server resets the connection in the middle of the body', async () => {
    const request = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': '100000' })
      res.write('<html><body>' + 'a'.repeat(5000))
      setTimeout(() => res.socket?.resetAndDestroy(), 20)
    })
    const r = await expectNoUncaught(() => fetchRecipePage('https://example.com/', { resolve, request }))
    expect(r).toMatchObject({ ok: false, error: 'network' })
  })

  it('the server resets the connection in the middle of a gzip body', async () => {
    const { gzipSync } = await import('node:zlib')
    const body = gzipSync(Buffer.from('<html><body>' + 'b'.repeat(200_000)))
    const request = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
      res.write(body.subarray(0, Math.floor(body.length / 2)))
      setTimeout(() => res.socket?.resetAndDestroy(), 20)
    })
    const r = await expectNoUncaught(() => fetchRecipePage('https://example.com/', { resolve, request }))
    expect(r).toMatchObject({ ok: false, error: 'network' })
  })

  it('the server resets the connection before sending headers', async () => {
    const request = await serve((req) => {
      req.socket.resetAndDestroy()
    })
    const r = await expectNoUncaught(() => fetchRecipePage('https://example.com/', { resolve, request }))
    expect(r).toMatchObject({ ok: false, error: 'network' })
  })

  it('a reset that arrives after the size cap stopped reading is ignored', async () => {
    const request = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.write('x'.repeat(4000))
      setTimeout(() => res.socket?.resetAndDestroy(), 30)
    })
    const r = await expectNoUncaught(() => fetchRecipePage('https://example.com/', { resolve, request, maxBytes: 1000 }))
    expect(r).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('a reset that arrives after the total timeout is ignored', async () => {
    const request = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.write('<html>')
      setTimeout(() => res.socket?.resetAndDestroy(), 80)
    })
    const r = await expectNoUncaught(() => fetchRecipePage('https://example.com/', { resolve, request, totalTimeoutMs: 40 }))
    expect(r).toMatchObject({ ok: false, error: 'timeout' })
  })

  it('a reset after a redirect response was dropped is ignored', async () => {
    let n = 0
    const request = await serve((_req, res) => {
      n++
      if (n === 1) {
        res.writeHead(302, { location: '/next', 'content-length': '50000' })
        res.write('z'.repeat(1000))
        setTimeout(() => res.socket?.resetAndDestroy(), 20)
        return
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<html>ok</html>')
    })
    const r = await expectNoUncaught(() => fetchRecipePage('https://example.com/', { resolve, request }))
    expect(r).toMatchObject({ ok: true, html: '<html>ok</html>', redirects: 1 })
  })
})
