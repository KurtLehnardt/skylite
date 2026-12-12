import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FETCH_TIMEOUT_MS,
  MAX_PAGE_BYTES,
  MAX_REDIRECTS,
  decodePage,
  decodeUtf8,
  fetchRecipePage,
  importRecipeFromUrl,
  looksLikeLoginUrl,
  type PageFetch,
  type PageResponse,
} from './fetch-page'

const UA = 'OpenSlate/1.0.0 (recipe import; +https://github.com/KurtLehnardt/OpenSlate)'

const RECIPE_HTML = `<html><head><title>Soup</title><script type="application/ld+json">{"@type":"Recipe","name":"Tomato Soup","recipeIngredient":["4 tomatoes","1 cup water"],"recipeInstructions":["Boil.","Blend."],"recipeYield":"2"}</script></head><body></body></html>`

function enc(s: string): Uint8Array {
  return new TextEncoder().encode(s)
}

function stream(chunks: Uint8Array[], onCancel?: () => void) {
  let i = 0
  return {
    getReader: () => ({
      read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }),
      cancel: async () => {
        onCancel?.()
      },
    }),
  }
}

function resp(status: number, headers: Record<string, string>, body?: string | Uint8Array[], onCancel?: () => void): PageResponse {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    status,
    headers: { get: (n) => h.get(n.toLowerCase()) ?? null },
    body: body === undefined ? null : stream(typeof body === 'string' ? [enc(body)] : body, onCancel),
    text: async () => (typeof body === 'string' ? body : ''),
  }
}

const html200 = (body = RECIPE_HTML, type = 'text/html; charset=utf-8') => resp(200, { 'content-type': type }, body)

function opts(fetchImpl: PageFetch, extra: Partial<Parameters<typeof fetchRecipePage>[1]> = {}) {
  return { fetchImpl, userAgent: UA, ...extra }
}

describe('fetchRecipePage', () => {
  it('requests with the user agent, no cookies, manual redirects, and returns the html', async () => {
    const f = vi.fn<PageFetch>(async () => html200())
    const r = await fetchRecipePage('example.com/soup#x', opts(f))
    expect(r).toMatchObject({ ok: true, finalUrl: 'https://example.com/soup', redirects: 0 })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('https://example.com/soup')
    expect(init.method).toBe('GET')
    expect(init.redirect).toBe('manual')
    expect(init.credentials).toBe('omit')
    expect(init.headers['User-Agent']).toBe(UA)
    expect(init.headers.Accept).toMatch(/text\/html/)
    expect(Object.keys(init.headers).sort()).toEqual(['Accept', 'User-Agent'])
  })

  it.each(['http://example.com/a', 'file:///etc/hosts', 'https://localhost/a', 'https://192.168.0.2/a', 'https://nas.local/a', 'data:text/html,hi'])(
    'never calls fetch for %s',
    async (u) => {
      const f = vi.fn<PageFetch>()
      const r = await fetchRecipePage(u, opts(f))
      expect(r).toMatchObject({ ok: false, error: 'bad_url' })
      expect(f).not.toHaveBeenCalled()
    },
  )

  it('gives Pinterest guidance and never fetches', async () => {
    const f = vi.fn<PageFetch>()
    const r = await fetchRecipePage('https://www.pinterest.com/pin/1/', opts(f))
    expect(r).toMatchObject({ ok: false, error: 'pinterest' })
    expect(!r.ok && r.message).toMatch(/Pinterest app or in Safari/)
    expect(!r.ok && r.message).toMatch(/original recipe website/)
    expect(f).not.toHaveBeenCalled()
  })

  it.each([
    'https://www.pinterest.com/pin/1/',
    'http://www.pinterest.com/pin/1/',
    'pinterest.com/pin/1',
    'https://pinterest.co.uk/pin/1',
    'https://www.pinterest.com.au/pin/1',
    'https://es.pinterest.com/pin/1',
    'https://pin.it/4abCdEf',
    'http://pin.it/4abCdEf',
    'https://api.pinterest.com/url_shortener/abc/redirect/',
    'https://www.pinterest.com:8443/pin/1',
    'Look at this https://pin.it/4abCdEf',
    'https://\uFF50\uFF49\uFF4E.it/abc',
  ])('never requests a Pinterest address: %s', async (u) => {
    const f = vi.fn<PageFetch>()
    expect(await fetchRecipePage(u, opts(f))).toMatchObject({ ok: false, error: 'pinterest' })
    expect(await importRecipeFromUrl(u, opts(f))).toMatchObject({ ok: false, error: 'pinterest' })
    expect(f).not.toHaveBeenCalled()
  })

  it('refuses a redirect into pin.it without requesting it', async () => {
    const f = vi.fn<PageFetch>(async () => resp(302, { location: 'https://pin.it/abc' }))
    expect(await fetchRecipePage('https://example.com/a', opts(f))).toMatchObject({ ok: false, error: 'pinterest' })
    expect(f).toHaveBeenCalledTimes(1)
    expect(f.mock.calls.map((c) => c[0])).toEqual(['https://example.com/a'])
  })

  it('follows redirects by hand and checks every hop', async () => {
    const f = vi.fn<PageFetch>(async (url) => {
      if (url === 'https://a.example.com/x') return resp(301, { location: '/y' })
      if (url === 'https://a.example.com/y') return resp(302, { location: 'https://b.example.com/z' })
      return html200()
    })
    const r = await fetchRecipePage('https://a.example.com/x', opts(f))
    expect(r).toMatchObject({ ok: true, finalUrl: 'https://b.example.com/z', redirects: 2 })
    expect(f).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['http://example.com/a', 'bad_url'],
    ['https://127.0.0.1/a', 'bad_url'],
    ['https://localhost/a', 'bad_url'],
    ['https://printer.local/a', 'bad_url'],
    ['file:///etc/passwd', 'bad_url'],
    ['https://www.pinterest.com/pin/1', 'pinterest'],
    ['//169.254.169.254/latest', 'bad_url'],
  ])('rejects a redirect to %s', async (target, code) => {
    const f = vi.fn<PageFetch>(async (url) => (url === 'https://example.com/a' ? resp(302, { location: target }) : html200()))
    const r = await fetchRecipePage('https://example.com/a', opts(f))
    expect(r).toMatchObject({ ok: false, error: code })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('stops after 5 redirects', async () => {
    const f = vi.fn<PageFetch>(async (url) => resp(302, { location: `${url}x` }))
    const r = await fetchRecipePage('https://example.com/a', opts(f))
    expect(r).toMatchObject({ ok: false, error: 'unavailable' })
    expect(f).toHaveBeenCalledTimes(MAX_REDIRECTS + 1)
  })

  it('allows exactly 5 redirects', async () => {
    let n = 0
    const f = vi.fn<PageFetch>(async () => (n++ < MAX_REDIRECTS ? resp(302, { location: `/r${n}` }) : html200()))
    const r = await fetchRecipePage('https://example.com/a', opts(f))
    expect(r).toMatchObject({ ok: true, redirects: 5 })
  })

  it('a redirect without Location is unavailable', async () => {
    const r = await fetchRecipePage('https://example.com/a', opts(async () => resp(302, {})))
    expect(r).toMatchObject({ ok: false, error: 'unavailable' })
  })

  it('a redirect to a sign-in page needs a login', async () => {
    const f = vi.fn<PageFetch>(async () => resp(302, { location: 'https://example.com/account/login?next=/soup' }))
    const r = await fetchRecipePage('https://example.com/soup', opts(f))
    expect(r).toMatchObject({ ok: false, error: 'needs_login' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('login url heuristic', () => {
    expect(looksLikeLoginUrl('https://x.test/login')).toBe(true)
    expect(looksLikeLoginUrl('https://x.test/users/sign_in')).toBe(true)
    expect(looksLikeLoginUrl('https://x.test/sign-in?a=1')).toBe(true)
    expect(looksLikeLoginUrl('https://x.test/auth/start')).toBe(true)
    expect(looksLikeLoginUrl('https://x.test/authentic-pasta')).toBe(false)
    expect(looksLikeLoginUrl('https://x.test/recipes/login-free-pie')).toBe(false)
  })

  it.each([
    [401, 'needs_login'],
    [402, 'paywall'],
    [403, 'blocked'],
    [429, 'blocked'],
    [404, 'unavailable'],
    [410, 'unavailable'],
    [500, 'unavailable'],
    [503, 'unavailable'],
    [304, 'unavailable'],
    [204, 'unavailable'],
  ])('status %i is %s', async (status, code) => {
    const r = await fetchRecipePage('https://example.com/a', opts(async () => resp(status, { 'content-type': 'text/html' }, 'x')))
    expect(r).toMatchObject({ ok: false, error: code })
  })

  it('accepts html and xhtml only', async () => {
    for (const t of ['text/html', 'TEXT/HTML; charset=UTF-8', 'application/xhtml+xml']) {
      expect((await fetchRecipePage('https://example.com/a', opts(async () => html200(RECIPE_HTML, t)))).ok).toBe(true)
    }
    for (const t of ['application/pdf', 'image/jpeg', 'application/json', 'text/plain', 'application/octet-stream']) {
      let cancelled = false
      const r = await fetchRecipePage(
        'https://example.com/a',
        opts(async () => resp(200, t ? { 'content-type': t } : {}, [enc('x')], () => (cancelled = true))),
      )
      expect(r, t).toMatchObject({ ok: false, error: 'not_a_recipe' })
      expect(cancelled, t).toBe(true)
    }
  })

  it('stops reading past 2 MB and cancels the stream', async () => {
    let cancelled = false
    let read = 0
    const chunk = new Uint8Array(512 * 1024).fill(97)
    const body = {
      getReader: () => ({
        read: async () => {
          read++
          return { done: false, value: chunk }
        },
        cancel: async () => {
          cancelled = true
        },
      }),
    }
    const r = await fetchRecipePage('https://example.com/a', opts(async () => ({ status: 200, headers: { get: (n) => (n === 'content-type' ? 'text/html' : null) }, body })))
    expect(r).toMatchObject({ ok: false, error: 'too_large' })
    expect(cancelled).toBe(true)
    expect(read).toBeLessThanOrEqual(MAX_PAGE_BYTES / chunk.length + 1)
  })

  it('refuses a declared length over 2 MB without reading', async () => {
    const r = await fetchRecipePage(
      'https://example.com/a',
      opts(async () => resp(200, { 'content-type': 'text/html', 'content-length': String(MAX_PAGE_BYTES + 1) }, [enc('x')])),
    )
    expect(r).toMatchObject({ ok: false, error: 'too_large' })
  })

  it('accepts a page of exactly 2 MB', async () => {
    const exact = new Uint8Array(MAX_PAGE_BYTES).fill(97)
    const r = await fetchRecipePage('https://example.com/a', opts(async () => resp(200, { 'content-type': 'text/html' }, [exact])))
    expect(r.ok).toBe(true)
  })

  it('a network failure is offline', async () => {
    const r = await fetchRecipePage('https://example.com/a', opts(async () => Promise.reject(new TypeError('Network request failed'))))
    expect(r).toMatchObject({ ok: false, error: 'offline' })
  })

  it('a body that fails mid-read is offline', async () => {
    const body = { getReader: () => ({ read: async () => Promise.reject(new Error('connection lost')), cancel: async () => undefined }) }
    const r = await fetchRecipePage('https://example.com/a', opts(async () => ({ status: 200, headers: { get: () => 'text/html' }, body })))
    expect(r).toMatchObject({ ok: false, error: 'offline' })
  })

  it('times out after 15 seconds, also while the body stalls', async () => {
    vi.useFakeTimers()
    try {
      expect(FETCH_TIMEOUT_MS).toBe(15_000)
      const never = new Promise<PageResponse>(() => undefined)
      const p1 = fetchRecipePage('https://example.com/a', opts(() => never))
      await vi.advanceTimersByTimeAsync(14_999)
      let settled = false
      void p1.then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(await p1).toMatchObject({ ok: false, error: 'timeout' })

      const stall = { getReader: () => ({ read: () => new Promise<{ done: boolean }>(() => undefined), cancel: async () => undefined }) }
      const p2 = fetchRecipePage('https://example.com/a', opts(async () => ({ status: 200, headers: { get: () => 'text/html' }, body: stall })))
      await vi.advanceTimersByTimeAsync(15_001)
      expect(await p2).toMatchObject({ ok: false, error: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('the time limit covers the whole redirect chain', async () => {
    vi.useFakeTimers()
    try {
      const f = vi.fn<PageFetch>(
        (url) =>
          new Promise<PageResponse>((resolve) => {
            setTimeout(() => resolve(resp(302, { location: `${url}x` })), 6_000)
          }),
      )
      const p = fetchRecipePage('https://example.com/a', opts(f))
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await p).toMatchObject({ ok: false, error: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('Cancel aborts the request and reports cancelled', async () => {
    const ac = new AbortController()
    let seen: AbortSignal | undefined
    const f: PageFetch = (_u, init) => {
      seen = init.signal
      return new Promise<PageResponse>(() => undefined)
    }
    const p = fetchRecipePage('https://example.com/a', opts(f, { signal: ac.signal }))
    await Promise.resolve()
    ac.abort()
    expect(await p).toMatchObject({ ok: false, error: 'cancelled' })
    expect(seen?.aborted).toBe(true)
  })

  it('an already cancelled signal never fetches', async () => {
    const ac = new AbortController()
    ac.abort()
    const f = vi.fn<PageFetch>()
    expect(await fetchRecipePage('https://example.com/a', opts(f, { signal: ac.signal }))).toMatchObject({ error: 'cancelled' })
    expect(f).not.toHaveBeenCalled()
  })

  it('decodes utf-8, latin-1 and falls back without TextDecoder', () => {
    expect(decodePage(enc('Crème brûlée \u{1F370}'), 'text/html; charset=utf-8')).toBe('Crème brûlée \u{1F370}')
    expect(decodePage(new Uint8Array([0x43, 0x72, 0xe8, 0x6d, 0x65]), 'text/html; charset=ISO-8859-1')).toBe('Crème')
    expect(decodePage(new Uint8Array([0x43, 0x72, 0xe8, 0x6d, 0x65]), null)).toContain('Cr')
    const meta = Uint8Array.from([...enc('<meta charset="windows-1252">'), 0xe9])
    expect(decodePage(meta, 'text/html').endsWith('é')).toBe(true)
    const sample = 'Crème € \u{1F370} ü'
    expect(decodeUtf8(enc(sample))).toBe(sample)
    expect(decodeUtf8(new Uint8Array([0xff, 0x41, 0xc3]))).toBe('�A�')
    expect(decodeUtf8(new Uint8Array([0xed, 0xa0, 0x80]))).toContain('�')
    expect(decodeUtf8(new Uint8Array(0))).toBe('')
  })

  it('a missing content type is decided by looking for html', async () => {
    const page = (body: string) => async () => resp(200, {}, body)
    expect((await fetchRecipePage('https://example.com/a', opts(page(RECIPE_HTML)))).ok).toBe(true)
    expect((await fetchRecipePage('https://example.com/a', opts(page('<!DOCTYPE HTML><p>hi</p>')))).ok).toBe(true)
    expect(await fetchRecipePage('https://example.com/a', opts(page('%PDF-1.7 binary')))).toMatchObject({ ok: false, error: 'not_a_recipe' })
    expect(await fetchRecipePage('https://example.com/a', opts(page('{"a":1}')))).toMatchObject({ ok: false, error: 'not_a_recipe' })
  })

  it('says so when a redirect goes to http or another refused address', async () => {
    const to = (loc: string) => async () => resp(302, { location: loc })
    const http = await fetchRecipePage('https://example.com/a', opts(to('http://example.com/b')))
    expect(http).toMatchObject({ ok: false, error: 'bad_url' })
    expect(!http.ok && http.message).toMatch(/redirected to an insecure \(http\) address/)
    const local = await fetchRecipePage('https://example.com/a', opts(to('https://intranet.local/b')))
    expect(!local.ok && local.message).toMatch(/redirected to an address that cannot be imported/)
    const direct = await fetchRecipePage('http://example.com/a', opts(to('/b')))
    expect(!direct.ok && direct.message).toBe('Only secure (https) links can be imported.')
  })

  it('a query-only redirect keeps the path', async () => {
    const f = vi.fn<PageFetch>(async (url) => (url === 'https://example.com/p/q' ? resp(302, { location: '?page=2' }) : html200()))
    const r = await fetchRecipePage('https://example.com/p/q', opts(f))
    expect(r).toMatchObject({ ok: true, finalUrl: 'https://example.com/p/q?page=2' })
  })

  it('never throws on odd responses', async () => {
    const r = await fetchRecipePage('https://example.com/a', opts(async () => ({ status: 200, headers: { get: () => 'text/html' } })))
    expect(r.ok).toBe(true)
  })
})

// Hand-written front page of a made-up food blog: no Recipe data, only links to posts.
const HOMEPAGE_HTML = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'packages', 'shared', 'src', '__tests__', 'fixtures', 'web', 'blog-homepage.html'),
  'utf8',
)
const HOME_MESSAGE = "This looks like the site's home page, not a recipe. Paste the link to the recipe page itself."

describe('importRecipeFromUrl: home page', () => {
  it.each(['https://example-kitchen.test/', 'https://example-kitchen.test', 'https://example-kitchen.test/?utm_source=pinterest'])(
    'says a front page is not a recipe (%s)',
    async (u) => {
      const r = await importRecipeFromUrl(u, opts(async () => html200(HOMEPAGE_HTML)))
      expect(r).toEqual({ ok: false, error: 'home_page', message: HOME_MESSAGE, destination: 'example-kitchen.test' })
    },
  )

  it('uses the page that was read after redirects', async () => {
    const f = vi.fn<PageFetch>(async (url) =>
      url === 'https://example-kitchen.test/old-post' ? resp(301, { location: '/' }) : html200(HOMEPAGE_HTML),
    )
    expect(await importRecipeFromUrl('https://example-kitchen.test/old-post', opts(f))).toMatchObject({ ok: false, error: 'home_page' })
  })

  it('does not call a deeper page a home page', async () => {
    const r = await importRecipeFromUrl('https://example-kitchen.test/recipes/', opts(async () => html200(HOMEPAGE_HTML)))
    expect(r).not.toMatchObject({ error: 'home_page' })
  })

  it.each(['https://one-recipe.example/', 'https://one-recipe.example/#recipe', 'https://one-recipe.example/?name=banana-bread'])(
    'keeps a front page whose text is one real recipe and adds a note (%s)',
    async (u) => {
      for (const name of ['blog-text.html', 'blog-text-plain.html']) {
        const page = readFileSync(join(__dirname, '..', '..', '..', '..', 'packages', 'shared', 'src', '__tests__', 'fixtures', 'web', name), 'utf8')
        const r = await importRecipeFromUrl(u, opts(async () => html200(page)))
        expect(r.ok, name).toBe(true)
        if (r.ok) expect(r.recipe.warnings.join(' '), name).toMatch(/home page of one-recipe\.example/)
      }
    },
  )

  it('keeps a front page that has Recipe data', async () => {
    const r = await importRecipeFromUrl('https://example.com/', opts(async () => html200(RECIPE_HTML)))
    expect(r).toMatchObject({ ok: true })
  })
})

describe('importRecipeFromUrl', () => {
  it('fetches and reads a recipe, keeping the final address as the source', async () => {
    const f: PageFetch = async (url) => (url === 'https://example.com/a' ? resp(301, { location: 'https://www.example.com/soup' }) : html200())
    const r = await importRecipeFromUrl('https://example.com/a', opts(f))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.recipe.title).toBe('Tomato Soup')
      expect(r.recipe.sourceUrl).toBe('https://www.example.com/soup')
      expect(r.recipe.ingredients).toHaveLength(2)
    }
  })

  it('maps reader errors: not a recipe, login form, paywall', async () => {
    const news = '<html><body><article><h1>News</h1><p>City council voted tonight on the new budget for the coming year after a long debate. Speakers raised concerns about roads and parks and the library, and the mayor said taxes stay flat. It was a long evening.</p></article></body></html>'
    const login = '<html><body><form><input type="password" name="p"></form></body></html>'
    const wall = '<html><body><article><h1>Risotto</h1><p>Intro text about rice.</p><h2>Subscribe to continue reading</h2></article></body></html>'
    expect(await importRecipeFromUrl('https://example.com/a', opts(async () => html200(news)))).toMatchObject({ ok: false, error: 'not_a_recipe' })
    expect(await importRecipeFromUrl('https://example.com/a', opts(async () => html200(login)))).toMatchObject({ ok: false, error: 'needs_login' })
    expect(await importRecipeFromUrl('https://example.com/a', opts(async () => html200(wall)))).toMatchObject({ ok: false, error: 'paywall' })
  })

  it('passes fetch errors through with a message', async () => {
    const r = await importRecipeFromUrl('https://example.com/a', opts(async () => resp(403, {})))
    expect(r).toMatchObject({ ok: false, error: 'blocked' })
    expect(!r.ok && r.message.length).toBeGreaterThan(10)
  })
})
