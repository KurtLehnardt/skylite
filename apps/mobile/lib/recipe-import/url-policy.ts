/**
 * Which web addresses the recipe import will fetch. Pure: no network, no URL
 * class (React Native's is partial), so Node tests and Hermes behave the same.
 *
 * The policy is deliberately simple and strict, even though the request comes
 * from the user's own device:
 * - https only (no http, file, data, ftp, javascript...);
 * - no user name or password in the address;
 * - port 443 only;
 * - no IP address at all (IPv4 in any spelling, IPv6), because a private or
 *   loopback address cannot be told apart from a public one by text alone once
 *   decimal, octal and hex spellings are counted;
 * - no `localhost`, `.local`, `.localhost`, `.internal`, `.lan`, `.home.arpa`,
 *   `.corp` or single-label host names;
 * - no Pinterest host at all (pinterest.com, regional domains, pin.it): never requested.
 *
 * Limit: the name is checked, not what it resolves to. A public name that points
 * at a private address (DNS rebinding) is not caught here.
 */

import { isPinterestHost } from '@skylite/shared'
import { pinterestIpadGuidance } from './sources'

export { isPinterestHost }

export type UrlRejection = 'bad_url' | 'pinterest'

export type UrlCheck =
  | { ok: true; url: string; host: string }
  | { ok: false; reason: UrlRejection; message: string }

export const MAX_URL_CHARS = 2048

/**
 * Pinterest hosts are refused outright, at every hop: Pinterest's terms forbid
 * reading its pages by automated means, and pin.it redirects to api.pinterest.com.
 * Nothing is requested; the message says how to share the original recipe link.
 */
export const PINTEREST_MESSAGE = pinterestIpadGuidance().message

const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home.arpa', '.corp', '.intranet', '.private']

/** Dot look-alikes that browsers and IDNA treat as a dot: U+3002, U+FF0E, U+FF61 (and U+2024, one dot leader). */
const DOT_VARIANTS = /[\u3002\uFF0E\uFF61\u2024]/g
/** Characters URL parsers drop from a host: soft hyphen, zero width characters, word joiner, BOM. */
const IGNORED_IN_HOST = /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g

function isAscii(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0x7f) return false
  return true
}

function nfkc(s: string): string {
  try {
    return typeof s.normalize === 'function' ? s.normalize('NFKC') : s
  } catch {
    return s
  }
}

/** Without String.prototype.normalize, at least map the full-width ASCII block (U+FF01 to U+FF5E). */
function foldFullWidth(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    out += c >= 0xff01 && c <= 0xff5e ? String.fromCharCode(c - 0xfee0) : s.charAt(i)
  }
  return out
}

const PUNY_BASE = 36
const PUNY_TMIN = 1
const PUNY_TMAX = 26
const PUNY_SKEW = 38
const PUNY_DAMP = 700

function punyAdapt(delta: number, numPoints: number, first: boolean): number {
  let d = first ? Math.floor(delta / PUNY_DAMP) : delta >> 1
  d += Math.floor(d / numPoints)
  let k = 0
  while (d > ((PUNY_BASE - PUNY_TMIN) * PUNY_TMAX) >> 1) {
    d = Math.floor(d / (PUNY_BASE - PUNY_TMIN))
    k += PUNY_BASE
  }
  return k + Math.floor(((PUNY_BASE - PUNY_TMIN + 1) * d) / (d + PUNY_SKEW))
}

function punyDigit(d: number): string {
  return String.fromCharCode(d < 26 ? d + 97 : d + 22)
}

/** RFC 3492 encoder. Returns null for input it cannot encode. */
function punycodeEncode(label: string): string | null {
  const cps: number[] = []
  for (const ch of label) cps.push(ch.codePointAt(0) as number)
  let out = ''
  for (const c of cps) if (c < 0x80) out += String.fromCharCode(c)
  const basic = out.length
  let handled = basic
  if (basic > 0) out += '-'
  let n = 128
  let delta = 0
  let bias = 72
  while (handled < cps.length) {
    let m = 0x7fffffff
    for (const c of cps) if (c >= n && c < m) m = c
    if (m === 0x7fffffff) return null
    delta += (m - n) * (handled + 1)
    if (delta > 0x7fffffff) return null
    n = m
    for (const c of cps) {
      if (c < n) delta++
      if (c === n) {
        let q = delta
        for (let k = PUNY_BASE; ; k += PUNY_BASE) {
          const t = k <= bias ? PUNY_TMIN : k >= bias + PUNY_TMAX ? PUNY_TMAX : k - bias
          if (q < t) break
          out += punyDigit(t + ((q - t) % (PUNY_BASE - t)))
          q = Math.floor((q - t) / (PUNY_BASE - t))
        }
        out += punyDigit(q)
        bias = punyAdapt(delta, handled + 1, handled === basic)
        delta = 0
        handled++
      }
    }
    delta++
    n++
  }
  return out
}

/** RFC 3492 decoder. Returns null when the input is not valid punycode. */
function punycodeDecode(input: string): string | null {
  const out: number[] = []
  const delim = input.lastIndexOf('-')
  let b = delim < 0 ? 0 : delim
  for (let j = 0; j < b; j++) {
    const c = input.charCodeAt(j)
    if (c >= 0x80) return null
    out.push(c)
  }
  let n = 128
  let i = 0
  let bias = 72
  let idx = delim > 0 ? delim + 1 : 0
  while (idx < input.length) {
    const oldi = i
    let w = 1
    for (let k = PUNY_BASE; ; k += PUNY_BASE) {
      if (idx >= input.length) return null
      const c = input.charCodeAt(idx++)
      const digit = c >= 48 && c <= 57 ? c - 22 : c >= 97 && c <= 122 ? c - 97 : c >= 65 && c <= 90 ? c - 65 : -1
      if (digit < 0 || digit >= PUNY_BASE) return null
      i += digit * w
      if (i > 0x7fffffff) return null
      const t = k <= bias ? PUNY_TMIN : k >= bias + PUNY_TMAX ? PUNY_TMAX : k - bias
      if (digit < t) break
      w *= PUNY_BASE - t
      if (w > 0x7fffffff) return null
    }
    const len = out.length + 1
    bias = punyAdapt(i - oldi, len, oldi === 0)
    n += Math.floor(i / len)
    i %= len
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null
    out.splice(i, 0, n)
    i++
  }
  b = out.length
  return b === 0 ? null : String.fromCodePoint(...out)
}

/** True when an `xn--` label is real punycode: it decodes, to something with a non-ASCII character, and encodes back to itself. */
function isValidPunycodeLabel(label: string): boolean {
  const payload = label.slice(4)
  if (payload === '') return false
  const decoded = punycodeDecode(payload)
  if (decoded === null || isAscii(decoded)) return false
  return punycodeEncode(decoded) === payload.toLowerCase()
}

/** DNS label rules: 1 to 63 characters, no leading or trailing hyphen, and a real `xn--` label if it starts that way. */
function isValidLabel(label: string): boolean {
  if (label.length < 1 || label.length > 63) return false
  if (label.charAt(0) === '-' || label.charAt(label.length - 1) === '-') return false
  if (label.startsWith('xn--')) return isValidPunycodeLabel(label)
  return true
}

/**
 * Host as the platform will resolve it: NFKC, dot look-alikes folded to '.', ignorable
 * characters dropped, lower case, non-ASCII labels in punycode (`xn--`). Returns null
 * when a label cannot be made ASCII, so the caller rejects the address.
 */
export function normalizeHost(host: string): string | null {
  let h = host.replace(IGNORED_IN_HOST, '').replace(DOT_VARIANTS, '.')
  h = foldFullWidth(nfkc(h)).replace(DOT_VARIANTS, '.').toLowerCase()
  h = foldFullWidth(nfkc(h)).replace(DOT_VARIANTS, '.').replace(IGNORED_IN_HOST, '').toLowerCase()
  const labels = h.split('.')
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]
    if (isAscii(label)) continue
    const enc = punycodeEncode(label)
    if (enc === null) return null
    labels[i] = `xn--${enc}`
  }
  const joined = labels.join('.')
  return isAscii(joined) ? joined : null
}

function bad(message: string): UrlCheck {
  return { ok: false, reason: 'bad_url', message }
}

function looksLikeIpv4OrNumber(host: string): boolean {
  // Any host whose last label is numeric or hex ("127.1", "2130706433", "0x7f.1", "010.1.1.1") is an IP in some spelling.
  const last = host.slice(host.lastIndexOf('.') + 1)
  if (last === '') return false
  if (/^\d+$/.test(last)) return true
  return /^0x[0-9a-f]*$/i.test(last)
}

/**
 * Turns what the user typed into an address to check. A missing scheme gets
 * `https://`. `http://` and every other scheme stay as typed so the check
 * rejects them with a clear message.
 */
export function normalizeWebUrlInput(input: string): string {
  const t = (input ?? '').trim()
  if (t === '') return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(t)) return t
  if (t.startsWith('//')) return `https:${t}`
  return `https://${t}`
}

/** Checks one address. On success `url` is the address to request (fragment removed). */
export function checkWebUrl(input: string): UrlCheck {
  if (typeof input !== 'string') return bad('Enter a web address.')
  const raw = input.trim()
  if (raw === '') return bad('Enter a web address.')
  if (raw.length > MAX_URL_CHARS) return bad('That web address is too long.')
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i)
    if (c <= 32 || c === 127) return bad('That web address has a space or a hidden character in it.')
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)
  if (!scheme) return bad('That does not look like a web address.')
  if (scheme[1].toLowerCase() !== 'https') {
    return bad(scheme[1].toLowerCase() === 'http' ? 'Only secure (https) links can be imported.' : 'Only https web addresses can be imported.')
  }
  if (!raw.slice(6, 8).startsWith('//')) return bad('That does not look like a web address.')
  const rest = raw.slice(8)
  const end = rest.search(/[/?#]/)
  const authority = end < 0 ? rest : rest.slice(0, end)
  const tail = end < 0 ? '' : rest.slice(end)
  if (authority === '') return bad('That web address has no site name.')
  // Full-width and other look-alike characters can hide an IP address, a user name or a path
  // separator. Fold the authority the way the platform will, then look at it again.
  const folded = foldFullWidth(nfkc(authority))
  if (/[/?#\\@]/.test(folded) && !/[/?#\\@]/.test(authority)) return bad('That web address has a character that looks like a separator. Retype it with plain letters and digits.')
  if (authority.indexOf('@') >= 0) return bad('Web addresses with a user name or password are not supported.')
  if (authority.charAt(0) === '[') return bad('Addresses made of numbers are not supported. Use the site name.')
  let host = authority
  const colon = authority.lastIndexOf(':')
  if (colon >= 0) {
    const port = authority.slice(colon + 1)
    host = authority.slice(0, colon)
    if (port !== '' && port !== '443') return bad('Only the standard secure port is supported.')
  }
  const ascii = normalizeHost(host)
  if (ascii === null) return bad('That web address has no valid site name.')
  host = ascii
  while (host.endsWith('.')) host = host.slice(0, -1)
  if (host !== '' && !host.split('.').every(isValidLabel)) return bad('That web address has no valid site name.')
  if (host === '' || host.indexOf('..') >= 0 || host.charAt(0) === '.') return bad('That web address has no valid site name.')
  // Letters, digits, dots and hyphens (internationalised names are punycode by now).
  if (/[^a-z0-9.-]/.test(host) || host.length > 253) return bad('That web address has no valid site name.')
  if (looksLikeIpv4OrNumber(host)) return bad('Addresses made of numbers are not supported. Use the site name.')
  if (host === 'localhost' || host.indexOf('.') < 0) return bad('That address points at this device or a private network, so it cannot be imported.')
  for (const suffix of BLOCKED_SUFFIXES) {
    if (host.endsWith(suffix)) return bad('That address points at this device or a private network, so it cannot be imported.')
  }
  if (isPinterestHost(host)) return { ok: false, reason: 'pinterest', message: PINTEREST_MESSAGE }
  const hashAt = tail.indexOf('#')
  const clean = hashAt >= 0 ? tail.slice(0, hashAt) : tail
  return { ok: true, url: `https://${host}${clean}`, host }
}
