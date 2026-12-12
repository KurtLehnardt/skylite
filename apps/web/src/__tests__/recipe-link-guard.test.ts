import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractRecipeFromHtml } from '@skylite/shared'
import { checkRecipeLinkForFetch, PINTEREST_GUIDANCE_WEB, recipeLinkNotice, recipeLinkOutcome } from '@/lib/recipe-link-guard'

const FIXTURES = join(__dirname, '..', '..', '..', '..', 'packages', 'shared', 'src', '__tests__', 'fixtures', 'web')
const load = (name: string) => readFileSync(join(FIXTURES, name), 'utf8')

describe('checkRecipeLinkForFetch: Pinterest is refused before any fetch', () => {
  it.each([
    'https://www.pinterest.com/pin/123/',
    'https://pinterest.com/pin/123',
    'http://www.pinterest.com/pin/123',
    'https://www.pinterest.co.uk/pin/123/',
    'https://www.pinterest.ca/pin/1',
    'https://www.pinterest.com.au/pin/1',
    'https://www.pinterest.de/pin/1',
    'https://www.pinterest.fr/pin/1',
    'https://es.pinterest.com/pin/1',
    'https://pin.it/4abCdEf',
    'http://pin.it/4abCdEf',
    'https://api.pinterest.com/url_shortener/abc/redirect/',
    'https://www.pinterest.com:8443/pin/1',
    'https://www.pinterest.com./pin/1',
    'https://WWW.PINTEREST.COM/pin/1',
    'https://ｐｉｎ.it/abc',
    'https://www。pinterest。com/pin/1',
    'Check this out https://pin.it/4abCdEf',
  ])('%s', (url) => {
    const r = checkRecipeLinkForFetch(url)
    expect(r).toEqual({ ok: false, reason: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message })
  })

  it('the guidance names the original recipe site and offers a photo import', () => {
    expect(PINTEREST_GUIDANCE_WEB.message).toMatch(/click through to the original recipe website/)
    expect(PINTEREST_GUIDANCE_WEB.alternative).toBe('photo')
  })

  it('accepts an ordinary recipe link and keeps the existing private address rules', () => {
    expect(checkRecipeLinkForFetch('https://example.com/banana-bread/')).toEqual({ ok: true, url: 'https://example.com/banana-bread/' })
    expect(checkRecipeLinkForFetch('https://notpinterest.com/a')).toMatchObject({ ok: true })
    expect(checkRecipeLinkForFetch('http://example.com/a')).toMatchObject({ ok: false, reason: 'invalid' })
    expect(checkRecipeLinkForFetch('not a url')).toMatchObject({ ok: false, reason: 'invalid' })
    expect(checkRecipeLinkForFetch('')).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it.each([
    'https://127.0.0.1/a',
    'https://127.0.0.2/a',
    'https://0.0.0.0/a',
    'https://0/a',
    'https://[::]/a',
    'https://[::1]/a',
    'https://[::ffff:127.0.0.1]/a',
    'https://[::ffff:7f00:1]/a',
    'https://[2001:db8::1]/a',
    'https://[fe80::1]/a',
    'https://169.254.169.254/latest/meta-data',
    'https://169.254.1.1/a',
    'https://100.64.0.1/a',
    'https://10.0.0.1/a',
    'https://172.16.0.1/a',
    'https://192.168.1.1/a',
    'https://8.8.8.8/a',
    'https://2130706433/a',
    'https://0x7f000001/a',
    'https://0x7f.1/a',
    'https://017700000001/a',
    'https://0177.0.0.1/a',
    'https://127.1/a',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://localhost/a',
    'https://localhost./a',
    'https://app.localhost/a',
    'https://printer.local/a',
    'https://db.internal/a',
    'https://router.home.arpa/a',
    'https://nas.lan/a',
    'https://files.corp/a',
    'https://wiki.intranet/a',
    'https://box.private/a',
    'https://intranet/a',
    'https://user:pass@example.com/a',
  ])('refuses a private, local or IP-literal address: %s', (url) => {
    expect(checkRecipeLinkForFetch(url), url).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it.each([
    'https://example.com:8443/a',
    'https://example.com:80/a',
    'https://example.com:22/a',
    'https://example.com:0/a',
    'https://localhost.localdomain/a',
    'https://db.localdomain/a',
  ])('refuses a non-default port and localdomain names: %s', (url) => {
    expect(checkRecipeLinkForFetch(url), url).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('accepts the default port written out', () => {
    expect(checkRecipeLinkForFetch('https://example.com:443/a')).toMatchObject({ ok: true })
  })

  it('does not refuse real names that merely look similar', () => {
    for (const url of ['https://www.localhost.example.com/a', 'https://example.com.au/a', 'https://internal-recipes.example.com/a', 'https://localdomain.example/a']) {
      expect(checkRecipeLinkForFetch(url), url).toMatchObject({ ok: true })
    }
  })

  it('also refuses the same hosts as a redirect target', () => {
    for (const url of ['https://169.254.169.254/', 'https://[::ffff:127.0.0.1]/', 'https://metadata.google.internal/']) {
      expect(checkRecipeLinkForFetch(url)).toMatchObject({ ok: false })
    }
  })

  it('uses the same check for a redirect target', () => {
    // The route calls checkRecipeLinkForFetch on every Location it is sent to.
    expect(checkRecipeLinkForFetch('https://pin.it/abc')).toMatchObject({ ok: false, reason: 'pinterest' })
  })
})

describe('recipeLinkOutcome: a front page is not a recipe', () => {
  const MESSAGE = "This looks like the site's home page, not a recipe. Paste the link to the recipe page itself."

  it('flags a blog front page with no Recipe data and names the host', () => {
    const url = 'https://example-kitchen.test/'
    const out = recipeLinkOutcome(url, extractRecipeFromHtml(load('blog-homepage.html'), url))
    expect(out).toEqual({ error: 'home_page', message: MESSAGE, destination: 'example-kitchen.test' })
  })

  it('keeps a front page that is really one recipe, with a notice', () => {
    for (const name of ['blog-text.html', 'blog-text-plain.html']) {
      for (const url of ['https://one-recipe.example/', 'https://one-recipe.example/#recipe', 'https://one-recipe.example/?name=banana-bread']) {
        const r = extractRecipeFromHtml(load(name), url)
        expect(recipeLinkOutcome(url, r), `${name} ${url}`).toBeNull()
        expect(recipeLinkNotice(url, r), `${name} ${url}`).toMatch(/home page of one-recipe\.example/)
      }
    }
  })

  it('does not flag the same markup at a recipe path, or a front page with a Recipe', () => {
    const deep = 'https://example-kitchen.test/recipes/'
    expect(recipeLinkOutcome(deep, extractRecipeFromHtml(load('blog-homepage.html'), deep))).toBeNull()
    const root = 'https://example-kitchen.test/'
    expect(recipeLinkOutcome(root, extractRecipeFromHtml(load('wprm.html'), root))).toBeNull()
  })
})
