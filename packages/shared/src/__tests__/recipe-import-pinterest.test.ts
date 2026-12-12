import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  detectPinterestLink,
  isPinterestHost,
  pinterestGuidance,
  isPinterestLinkOnly,
  pinterestPasteNotice,
  extractRecipeFromHtml,
  isSiteRootUrl,
  isHomePageWithoutRecipe,
  homePageNotice,
  HOME_PAGE_MESSAGE,
} from '../recipe-import'

const load = (name: string) => readFileSync(join(__dirname, 'fixtures', 'web', name), 'utf8')

describe('detectPinterestLink: pins', () => {
  it.each([
    'https://www.pinterest.com/pin/1234567890/',
    'https://pinterest.com/pin/1234567890',
    'http://www.pinterest.com/pin/slug-of-a-pin--1234567890/',
    'www.pinterest.com/pin/123/',
    'pinterest.com/pin/123',
    'https://www.pinterest.co.uk/pin/123/',
    'https://www.pinterest.ca/pin/123/',
    'https://www.pinterest.com.au/pin/123/',
    'https://www.pinterest.de/pin/123/',
    'https://www.pinterest.fr/pin/123/',
    'https://es.pinterest.com/pin/123/',
    'https://uk.pinterest.com/pin/123/',
    'https://in.pinterest.com/pin/123/?utm_source=share#frag',
    'https://www.pinterest.com:443/pin/123/',
    'HTTPS://WWW.PINTEREST.COM/PIN/123/',
    'https://www.pinterest.com/uk/pin/123/',
    '//www.pinterest.com/pin/123',
  ])('%s', (url) => {
    const r = detectPinterestLink(url)
    expect(r).not.toBeNull()
    expect(r!.kind).toBe('pin')
    expect(r!.host).toMatch(/pinterest\./)
  })

  it('recognises pin.it short links', () => {
    for (const url of ['https://pin.it/4abCdEf', 'http://pin.it/4abCdEf', 'pin.it/4abCdEf', 'https://www.pin.it/x']) {
      expect(detectPinterestLink(url)).toMatchObject({ kind: 'short_link' })
    }
  })

  it('finds a link inside a share message and trims punctuation', () => {
    expect(detectPinterestLink('Check out this pin! https://pin.it/4abCdEf')).toEqual({ kind: 'short_link', host: 'pin.it' })
    expect(detectPinterestLink('Look (https://www.pinterest.com/pin/99/).')).toEqual({ kind: 'pin', host: 'www.pinterest.com' })
    expect(detectPinterestLink('a\nhttps://www.pinterest.com/pin/99/\nb')).toMatchObject({ kind: 'pin' })
    expect(detectPinterestLink('<https://www.pinterest.de/pin/1>')).toMatchObject({ kind: 'pin' })
  })

  it('flags other pages on a Pinterest host as other', () => {
    expect(detectPinterestLink('https://www.pinterest.com/someone/dinner-ideas/')).toEqual({ kind: 'other', host: 'www.pinterest.com' })
    expect(detectPinterestLink('https://api.pinterest.com/url_shortener/abc/redirect/')).toMatchObject({ kind: 'other' })
  })

  it('sees through full-width and look-alike dot spellings', () => {
    expect(detectPinterestLink('https://ｐｉｎｔｅｒｅｓｔ.com/pin/1')).toMatchObject({ kind: 'pin' })
    expect(detectPinterestLink('https://www。pinterest。com/pin/1')).toMatchObject({ kind: 'pin' })
    expect(detectPinterestLink('https://pin­.it/abc')).toMatchObject({ kind: 'short_link' })
  })

  it('does not match other sites', () => {
    for (const text of [
      '',
      'Banana bread with 3 ripe bananas',
      'https://example.com/recipe',
      'https://notpinterest.com/pin/1',
      'https://pinterest.com@evil.example/pin/1',
      'https://example.com/pinterest.com/pin/1',
      'https://example.com/?u=https://pin.it/x',
      'https://spin.it/abc',
      'https://pin.item.com/a',
      'https://pinterestlike.com/pin/1',
      'https://pinterest/pin/1',
      'Pinterest is a site for ideas',
    ]) {
      expect(detectPinterestLink(text), text).toBeNull()
    }
  })

  it('handles non-string input', () => {
    expect(detectPinterestLink(undefined as unknown as string)).toBeNull()
    expect(detectPinterestLink(null as unknown as string)).toBeNull()
  })
})

describe('isPinterestHost', () => {
  it('is fail-safe: any pinterest label that is not last counts, wherever it sits', () => {
    for (const h of ['pinterest.example.com', 'pinterest.com.evil.example', 'a.b.pinterest.xyz.example']) {
      expect(isPinterestHost(h), h).toBe(true)
    }
    expect(detectPinterestLink('https://pinterest.example.com/x')).toMatchObject({ host: 'pinterest.example.com' })
    for (const h of ['pinterest', 'example.pinterest', 'xpinimg.com', 'pinimg.com.example', 'notpinimg.com']) {
      expect(isPinterestHost(h), h).toBe(false)
    }
  })

  it('matches Pinterest hosts and pin.it', () => {
    for (const h of ['pinterest.com', 'www.pinterest.com', 'pinterest.co.uk', 'pinterest.com.au', 'es.pinterest.com', 'pin.it', 'api.pinterest.com', 'PINTEREST.DE', 'pinterest.com.', 'pinimg.com', 'i.pinimg.com', 's.pinimg.com.']) {
      expect(isPinterestHost(h), h).toBe(true)
    }
    for (const h of ['example.com', 'notpinterest.com', 'pinterest', 'spin.it', 'pin.item.com', '']) {
      expect(isPinterestHost(h), h).toBe(false)
    }
  })
})

describe('detectPinterestLink: linear time', () => {
  /** Times one call in milliseconds. */
  function time(text: string): number {
    const t0 = performance.now()
    detectPinterestLink(text)
    return performance.now() - t0
  }

  it('does not blow up on adversarial input', () => {
    const cases: string[] = [
      'a'.repeat(1_000_000),
      'https://'.repeat(100_000),
      'pinterest.'.repeat(100_000),
      'pin.it'.repeat(100_000),
      '.'.repeat(1_000_000),
      '@'.repeat(1_000_000),
      ':'.repeat(1_000_000),
      '/'.repeat(1_000_000),
      'https://www.pinterest' + '.pinterest'.repeat(50_000),
      'https://' + 'a.'.repeat(500_000) + 'pinterest/pin/1',
      ('x@'.repeat(1000) + ' ').repeat(500),
      'https://pinterest.com@'.repeat(50_000),
      '­'.repeat(1_000_000),
      '．'.repeat(1_000_000),
      ' '.repeat(1_000_000) + 'z',
      'ht'.repeat(500_000) + 'tps://pin.it/' + 'b'.repeat(500_000),
    ]
    for (const c of cases) {
      const ms = time(c)
      expect(ms, `${c.slice(0, 20)} (${c.length} chars) took ${ms}ms`).toBeLessThan(1500)
    }
  })

  it('scales linearly, not quadratically', () => {
    const unit = 'x@pinterest.'.repeat(5000)
    const small = unit
    const big = unit.repeat(8)
    // warm up
    detectPinterestLink(small)
    const t1 = Math.max(time(small), 1)
    const t8 = time(big)
    // 8x the input must not cost anywhere near 64x (quadratic). Generous bound for noisy CI.
    expect(t8 / t1).toBeLessThan(40)
  })

  it('reads only the start of a very long text, but still finds a link there', () => {
    expect(detectPinterestLink('https://pin.it/abc ' + 'z'.repeat(2_000_000))).toMatchObject({ kind: 'short_link' })
    // A link beyond the scan limit is not read; the fetch guard still refuses it.
    expect(detectPinterestLink('z'.repeat(150_000) + ' https://pin.it/abc')).toBeNull()
  })
})

describe('pinterestGuidance', () => {
  it('tells the iPad user to open the pin and share the original recipe link', () => {
    const g = pinterestGuidance({ platform: 'ipad', photoImport: false })
    expect(g.message).toMatch(/Pinterest app or in Safari/)
    expect(g.message).toMatch(/original recipe website/)
    expect(g.message).toMatch(/share or copy that link/)
  })

  it('offers Import from a photo only when it exists, else Paste text', () => {
    const none = pinterestGuidance({ platform: 'ipad', photoImport: false })
    expect(none.alternative).toBe('paste')
    expect(none.alternativeLabel).toBe('Paste text')
    expect(none.message).toMatch(/Paste text/)
    expect(none.message).not.toMatch(/photo/i)
    const photo = pinterestGuidance({ platform: 'web', photoImport: true })
    expect(photo.alternative).toBe('photo')
    expect(photo.alternativeLabel).toBe('Import from a photo')
    expect(photo.message).toMatch(/Import from a photo/)
  })

  it('has a web wording', () => {
    expect(pinterestGuidance({ platform: 'web', photoImport: true }).message).toMatch(/click through to the original recipe website/)
  })
})

describe('home page without a recipe', () => {
  it('has the exact message', () => {
    expect(HOME_PAGE_MESSAGE).toBe(
      "This looks like the site's home page, not a recipe. Paste the link to the recipe page itself."
    )
  })

  it.each([
    ['https://example-kitchen.test', true],
    ['https://example-kitchen.test/', true],
    ['https://example-kitchen.test/?utm_source=pinterest&utm_medium=social', true],
    ['https://example-kitchen.test/#top', true],
    ['https://example-kitchen.test/banana-bread/', false],
    ['https://example-kitchen.test/recipes/', false],
    ['https://example-kitchen.test/?p=123', false],
    ['https://example-kitchen.test/?utm=1&page_id=9', false],
    ['https://example-kitchen.test//', false],
    ['not a url', false],
    ['https://', false],
  ])('isSiteRootUrl(%s) is %s', (url, expected) => {
    expect(isSiteRootUrl(url)).toBe(expected)
  })

  it('a blog front page with no Recipe data is flagged', () => {
    const url = 'https://example-kitchen.test/'
    const result = extractRecipeFromHtml(load('blog-homepage.html'), url)
    expect(isHomePageWithoutRecipe(url, result)).toBe(true)
  })

  it('the same page at a recipe path is not flagged as a home page', () => {
    const url = 'https://example-kitchen.test/banana-bread/'
    expect(isHomePageWithoutRecipe(url, extractRecipeFromHtml(load('blog-homepage.html'), url))).toBe(false)
  })

  it('a front page that carries real Recipe data is kept', () => {
    const url = 'https://example-kitchen.test/'
    const r = extractRecipeFromHtml(load('wprm.html'), url)
    expect('error' in r).toBe(false)
    expect(isHomePageWithoutRecipe(url, r)).toBe(false)
  })

  it.each(['https://one-recipe.example/', 'https://one-recipe.example/#recipe', 'https://one-recipe.example/?name=banana-bread'])(
    'a front page whose text is one real recipe is kept, with a notice (%s)',
    (url) => {
      for (const name of ['blog-text.html', 'blog-text-plain.html']) {
        const r = extractRecipeFromHtml(load(name), url)
        expect('error' in r, name).toBe(false)
        expect(isHomePageWithoutRecipe(url, r), name).toBe(false)
        expect(homePageNotice(url, r), name).toMatch(/home page of one-recipe\.example/)
      }
    },
  )

  it('no notice for a recipe page, an error, or a page with Recipe data at a deep path', () => {
    const deep = 'https://one-recipe.example/stew/'
    expect(homePageNotice(deep, extractRecipeFromHtml(load('blog-text.html'), deep))).toBeNull()
    expect(homePageNotice('https://one-recipe.example/', extractRecipeFromHtml(load('not-recipe.html'), 'https://one-recipe.example/'))).toBeNull()
  })

  it('a login or paywall page at the root is not called a home page', () => {
    const url = 'https://example-kitchen.test/'
    expect(isHomePageWithoutRecipe(url, extractRecipeFromHtml(load('login.html'), url))).toBe(false)
    expect(isHomePageWithoutRecipe(url, extractRecipeFromHtml(load('paywall.html'), url))).toBe(false)
  })
})

describe('isPinterestLinkOnly and the paste notice', () => {
  it('is true only when the whole trimmed text is one Pinterest link', () => {
    for (const t of ['https://pin.it/4abCdEf', '  https://www.pinterest.com/pin/123/\n', 'pin.it/abc', 'https://pinterest.co.uk/pin/9']) {
      expect(isPinterestLinkOnly(t), t).toBe(true)
    }
    for (const t of [
      '',
      'Check this out https://pin.it/4abCdEf',
      'https://pin.it/abc\nhttps://example.com/x',
      'Banana bread\n3 bananas\nMix.\nSaved from https://www.pinterest.com/pin/1/',
      'https://example.com/recipe',
    ]) {
      expect(isPinterestLinkOnly(t), t).toBe(false)
    }
    expect(isPinterestLinkOnly('https://pin.it/' + 'a'.repeat(3000))).toBe(false)
  })

  it('the paste wording never says "use Paste text"', () => {
    for (const only of [true, false]) {
      const m = pinterestPasteNotice(only)
      expect(m).toMatch(/Pinterest/)
      expect(m).not.toMatch(/use Paste text/i)
    }
    expect(pinterestPasteNotice(true)).toMatch(/From a web page/)
  })
})
