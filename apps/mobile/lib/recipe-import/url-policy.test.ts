import { describe, expect, it } from 'vitest'
import { checkWebUrl, isPinterestHost, normalizeHost, normalizeWebUrlInput, PINTEREST_MESSAGE } from './url-policy'
import { buildUserAgent } from './user-agent'

const okUrl = (u: string) => {
  const r = checkWebUrl(u)
  if (!r.ok) throw new Error(`${u}: ${r.message}`)
  return r
}

describe('web address policy', () => {
  it('accepts ordinary https recipe links and removes the fragment', () => {
    expect(okUrl('https://www.example.com/recipes/banana-bread/').url).toBe('https://www.example.com/recipes/banana-bread/')
    expect(okUrl('HTTPS://Cooking.Example.COM/a?b=1#comments').url).toBe('https://cooking.example.com/a?b=1')
    expect(okUrl('https://example.com:443/x').url).toBe('https://example.com/x')
    expect(okUrl('https://example.com').url).toBe('https://example.com')
    expect(okUrl(`https://${'a'.repeat(63)}.example.com/`).ok).toBe(true)
    expect(okUrl('https://xn--bcher-kva.example/').host).toBe('xn--bcher-kva.example')
    expect(okUrl('https://xn--r8jz45g.xn--zckzah/').ok).toBe(true)
    expect(okUrl('https://XN--BCHER-KVA.example/').host).toBe('xn--bcher-kva.example')
    expect(okUrl('https://my-site.example.com/').ok).toBe(true)
    expect(okUrl('https://m\u00FCnchen-kochen.de/rezept')).toMatchObject({ host: 'xn--mnchen-kochen-wob.de', url: 'https://xn--mnchen-kochen-wob.de/rezept' })
    expect(okUrl('https://\uFF45\uFF58\uFF41\uFF4D\uFF50\uFF4C\uFF45\uFF0Ecom/a').host).toBe('example.com')
    expect(okUrl('https://example\u3002com/a').host).toBe('example.com')
  })

  it.each([
    'http://example.com/a',
    'file:///etc/passwd',
    'data:text/html,<b>x</b>',
    'javascript:alert(1)',
    'ftp://example.com/a',
    'about:blank',
    'https:example.com',
    'https:///a',
    'https://',
    'https://user:pass@example.com/',
    'https://example.com@evil.test/',
    'https://example.com:8443/',
    'https://example.com:80/',
    'https://localhost/x',
    'https://LOCALHOST./x',
    'https://printer.local/x',
    'https://app.localhost/x',
    'https://git.internal/x',
    'https://nas.lan/x',
    'https://router.home.arpa/x',
    'https://intranet/x',
    'https://127.0.0.1/x',
    'https://10.0.0.5/x',
    'https://192.168.1.1/x',
    'https://172.16.0.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://8.8.8.8/x',
    'https://2130706433/x',
    'https://0x7f000001/x',
    'https://0177.0.0.1/x',
    'https://127.1/x',
    'https://[::1]/x',
    'https://[fe80::1]/x',
    'https://[::ffff:127.0.0.1]/x',
    'https://exa mple.com/',
    'https://example.com/a b',
    'https://example.com/\u0000',
    'https://exa%6Dple.com/',
    'https://example.com\\@evil.test/',
    'https://..example.com/',
    'https://.example.com/',
    // Full-width, ideographic and look-alike spellings of blocked hosts.
    'https://\uFF11\uFF12\uFF17.\uFF10.\uFF10.\uFF11/',
    'https://\uFF11\uFF12\uFF17\uFF0E\uFF10\uFF0E\uFF10\uFF0E\uFF11/',
    'https://127.0.0.1\u3002/',
    'https://127\u3002\u0030\u3002\u0030\u3002\u0031/',
    'https://127\uFF61\u0030\uFF61\u0030\uFF61\u0031/',
    'https://foo.\uFF4C\uFF4F\uFF43\uFF41\uFF4C/',
    'https://foo.local\u3002/',
    'https://metadata.google\uFF0Einternal/',
    'https://metadata.google\u3002internal/computeMetadata',
    'https://\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF48\uFF4F\uFF53\uFF54/',
    'https://local\u00ADhost/',
    'https://127.0.0.\u200B1/',
    'https://\uFF3B\uFF1A\uFF1A1\uFF3D/',
    'https://example.com\uFF1A8443/',
    'https://example.com\uFF20evil.test/',
    'https://example.com\uFF0F@127.0.0.1/',
    'https://example.com\uFF03@127.0.0.1/',
    'https://\u2460\u2461\u2467.0.0.1/',
    // Label rules: length, hyphens, and xn-- labels that are not real punycode.
    `https://${'a'.repeat(64)}.example.com/`,
    `https://example.${'b'.repeat(64)}/`,
    'https://-bad.example.com/',
    'https://bad-.example.com/',
    'https://example.com-/',
    'https://xn--.example.com/',
    'https://xn--zz.example.com/',
    'https://xn--ls8h.example.com\u0000/',
    'https://xn--a-.example.com/',
    '',
    '   ',
    'not a url',
  ])('rejects %j', (u) => {
    const r = checkWebUrl(u)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('bad_url')
      expect(r.message.length).toBeGreaterThan(5)
    }
  })

  it('rejects an address over 2048 characters and non-strings', () => {
    expect(checkWebUrl(`https://example.com/${'a'.repeat(2100)}`).ok).toBe(false)
    expect(checkWebUrl(undefined as unknown as string).ok).toBe(false)
  })

  it('refuses every Pinterest host outright with guidance', () => {
    for (const u of ['https://www.pinterest.com/pin/123/', 'https://pinterest.co.uk/pin/1', 'https://pin.it/abc123', 'https://uk.pinterest.com/x', 'https://www.pinterest.com.au/pin/1']) {
      const r = checkWebUrl(u)
      expect(r).toEqual({ ok: false, reason: 'pinterest', message: PINTEREST_MESSAGE })
    }
    for (const u of ['https://PINTEREST.COM/pin/1', 'https://www.pinterest.com./pin/1', 'https://api.pinterest.com/url_shortener/x/redirect/', 'https://www.pin.it/x', 'https://i.pinimg.com/originals/a.jpg', 'https://pinterest.example.com/x', 'https://www.pinterest.de:443/pin/1', 'https://www\u3002pinterest\u3002com/pin/1']) {
      expect(checkWebUrl(u), u).toMatchObject({ ok: false, reason: 'pinterest' })
    }
    expect(PINTEREST_MESSAGE).toMatch(/Pinterest app or in Safari/)
    expect(PINTEREST_MESSAGE).toMatch(/share or copy that link/)
    // Photo import is on (#153), so Import from a photo is offered, not Paste text.
    expect(PINTEREST_MESSAGE).toMatch(/Import from a photo/)
    expect(PINTEREST_MESSAGE).not.toMatch(/Paste text/)
    expect(checkWebUrl('https://\uFF50\uFF49\uFF4E\uFF54\uFF45\uFF52\uFF45\uFF53\uFF54.com/pin/1')).toMatchObject({ ok: false, reason: 'pinterest' })
    expect(isPinterestHost('notpinterest.com')).toBe(false)
    expect(isPinterestHost('example.com')).toBe(false)
  })

  it('adds https to an address typed without a scheme, and leaves other schemes for the check', () => {
    expect(normalizeWebUrlInput('  example.com/pie ')).toBe('https://example.com/pie')
    expect(normalizeWebUrlInput('example.com:443/pie')).toBe('https://example.com:443/pie')
    expect(normalizeWebUrlInput('//example.com/pie')).toBe('https://example.com/pie')
    expect(normalizeWebUrlInput('http://example.com')).toBe('http://example.com')
    expect(normalizeWebUrlInput('file:///x')).toBe('file:///x')
    expect(normalizeWebUrlInput('')).toBe('')
    expect(checkWebUrl(normalizeWebUrlInput('http://example.com')).ok).toBe(false)
  })

  it('normalises hosts to lower-case ASCII (punycode for other scripts)', () => {
    expect(normalizeHost('\uFF21\uFF42.\uFF23om')).toBe('ab.com')
    expect(normalizeHost('b\u00FCcher.example')).toBe('xn--bcher-kva.example')
    expect(normalizeHost('\u4F8B\u3048.\u30C6\u30B9\u30C8')).toBe('xn--r8jz45g.xn--zckzah')
    expect(normalizeHost('plain.example')).toBe('plain.example')
  })

  it('builds the user agent', () => {
    expect(buildUserAgent('1.2.3')).toBe('OpenSlate/1.2.3 (recipe import; +https://github.com/KurtLehnardt/OpenSlate)')
    expect(buildUserAgent('bad version\r\nX: y')).toBe('OpenSlate/0 (recipe import; +https://github.com/KurtLehnardt/OpenSlate)')
  })
})
