/**
 * Pinterest links, recognised from text only. Nothing in this file touches the
 * network, and nothing in the recipe import may request a Pinterest host: not a
 * pin page, not the API, not a pin.it short link (which redirects to
 * api.pinterest.com). Pinterest's Terms of Service forbid reading its pages by
 * automated means, so the import shows guidance and asks for the link to the
 * original recipe instead (issue 151).
 *
 * Linear time: one pass over the text splits it into tokens, and each token is
 * read with indexOf and charCodeAt only. There is no regular expression over the
 * input, so no input can make it backtrack. Only the first MAX_SCAN_CHARS of the
 * text are read, and only the first MAX_HOST_CHARS of a token are looked at.
 */

export type PinterestLinkKind = 'pin' | 'short_link' | 'other'

export interface PinterestLink {
  /** What kind of link it is: a pin page, a pin.it short link, or any other Pinterest page. */
  kind: PinterestLinkKind
  /** Lower case host, for example "www.pinterest.co.uk" or "pin.it". */
  host: string
}

/** Most characters of the text that are read. A share message is far shorter. */
export const MAX_SCAN_CHARS = 100_000
/** Most characters of one token read when looking for the host. */
const MAX_HOST_CHARS = 300

/** Characters that end a link inside running text. */
function isSeparator(c: number): boolean {
  return (
    c <= 32 || // control characters and space
    c === 0x7f ||
    c === 0xa0 || // no-break space
    c === 0x22 || // "
    c === 0x27 || // '
    c === 0x28 || // (
    c === 0x29 || // )
    c === 0x2c || // ,
    c === 0x3c || // <
    c === 0x3e || // >
    c === 0x5b || // [
    c === 0x5d || // ]
    c === 0x7b || // {
    c === 0x7d || // }
    c === 0x7c || // |
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x3000 // ideographic space
  )
}

/** Dot look-alikes browsers treat as a dot, and characters a URL parser drops from a host. */
function isIgnoredInHost(c: number): boolean {
  return c === 0xad || c === 0x200b || c === 0x200c || c === 0x200d || c === 0x2060 || c === 0xfeff
}

function isDotVariant(c: number): boolean {
  return c === 0x3002 || c === 0xff0e || c === 0xff61 || c === 0x2024
}

/** Lower case ASCII host from raw characters: full-width letters folded, ignorable characters dropped. */
function cleanHost(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    let c = raw.charCodeAt(i)
    if (isIgnoredInHost(c)) continue
    if (isDotVariant(c)) c = 0x2e
    else if (c >= 0xff01 && c <= 0xff5e) c -= 0xfee0
    if (c >= 0x41 && c <= 0x5a) c += 0x20
    out += String.fromCharCode(c)
  }
  while (out.endsWith('.')) out = out.slice(0, -1)
  return out
}

/**
 * True for pinterest.com, regional hosts (pinterest.co.uk, pinterest.com.au,
 * pinterest.de, es.pinterest.com, ...), any subdomain of them, pin.it short
 * links, and pinimg.com (Pinterest's image host).
 *
 * Fail-safe by design: any host with a `pinterest` label that is not the last
 * label counts, wherever it sits. So an unlisted regional domain is still
 * refused, and so is a look-alike such as pinterest.example.com or
 * pinterest.com.evil.example. Refusing a rare unrelated host that merely has a
 * `pinterest` label is the safe side of the trade: the only cost is a clearer
 * message, while a miss would send a request to Pinterest.
 * Expects a host as the platform will resolve it (see normalizeHost on the iPad).
 */
export function isPinterestHost(host: string): boolean {
  const h = cleanHost(host)
  if (h === 'pin.it' || h.endsWith('.pin.it')) return true
  if (h === 'pinimg.com' || h.endsWith('.pinimg.com')) return true
  const labels = h.split('.')
  for (let i = 0; i < labels.length - 1; i++) if (labels[i] === 'pinterest') return true
  return false
}

/** Index of the first of the characters / ? # \ at or after `from`, or -1. */
function authorityEnd(s: string, from: number): number {
  for (let i = from; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 0x2f || c === 0x3f || c === 0x23 || c === 0x5c) return i
  }
  return -1
}

/** Reads one token as a link. Returns null when it is not a Pinterest link. */
function readToken(token: string): PinterestLink | null {
  let s = token.length > MAX_HOST_CHARS ? token.slice(0, MAX_HOST_CHARS) : token
  // Drop a scheme ("https://", "http://", "//").
  const scheme = s.indexOf('://')
  if (scheme >= 0 && scheme <= 12) s = s.slice(scheme + 3)
  else if (s.charCodeAt(0) === 0x2f && s.charCodeAt(1) === 0x2f) s = s.slice(2)
  const end = authorityEnd(s, 0)
  let authority = end < 0 ? s : s.slice(0, end)
  const path = end < 0 ? '' : s.slice(end)
  // User information ("name@host"): the host is what follows the last @.
  const at = authority.lastIndexOf('@')
  if (at >= 0) authority = authority.slice(at + 1)
  // A port.
  const colon = authority.lastIndexOf(':')
  if (colon >= 0) authority = authority.slice(0, colon)
  const host = cleanHost(authority)
  if (host.length < 6 || !isPinterestHost(host)) return null
  if (host === 'pin.it' || host.endsWith('.pin.it')) return { kind: 'short_link', host }
  // The pin path: /pin/123, /pin/slug--123, and the language prefixed /uk/pin/123.
  const lower = path.toLowerCase()
  const isPin = lower.startsWith('/pin/') || lower === '/pin' || (lower.charCodeAt(3) === 0x2f && lower.startsWith('pin/', 4) && lower.charCodeAt(0) === 0x2f)
  return { kind: isPin ? 'pin' : 'other', host }
}

/**
 * Finds the first Pinterest link in `text`, or null. Recognises
 * pinterest.com/pin/..., the regional Pinterest domains, any other page on a
 * Pinterest host, and pin.it short links, with or without a scheme and inside a
 * longer share message.
 */
export function detectPinterestLink(text: string): PinterestLink | null {
  if (typeof text !== 'string' || text === '') return null
  const limit = text.length > MAX_SCAN_CHARS ? MAX_SCAN_CHARS : text.length
  let start = -1
  for (let i = 0; i <= limit; i++) {
    const sep = i === limit || isSeparator(text.charCodeAt(i))
    if (sep) {
      if (start >= 0) {
        const found = readToken(text.slice(start, i))
        if (found) return found
        start = -1
      }
    } else if (start < 0) start = i
  }
  return null
}

export type PinterestAlternative = 'photo' | 'paste'

export interface PinterestGuidance {
  /** Shown in place of an error. */
  message: string
  /** What the app offers for a pin with no outbound link. */
  alternative: PinterestAlternative
  /** Label of the button or line that offers it. */
  alternativeLabel: string
}

const GUIDANCE_REASON = 'OpenSlate does not open Pinterest pins, because Pinterest does not allow apps to read its pages.'

/**
 * The guidance for a Pinterest link. `photoImport` says whether "Import from a
 * photo" exists in this app today; when it does not, Paste text is offered.
 */
export function pinterestGuidance(options: { platform: 'ipad' | 'web'; photoImport: boolean }): PinterestGuidance {
  const open =
    options.platform === 'ipad'
      ? 'Open the pin in the Pinterest app or in Safari, tap through to the original recipe website, then share or copy that link here.'
      : 'Open the pin on Pinterest, click through to the original recipe website, then copy that link and paste it here.'
  const photo = options.photoImport
  const fallback = photo
    ? 'If the pin has no link to a recipe website, use Import from a photo instead.'
    : 'If the pin has no link to a recipe website, copy the recipe text and use Paste text instead.'
  return {
    message: `${GUIDANCE_REASON} ${open} ${fallback}`,
    alternative: photo ? 'photo' : 'paste',
    alternativeLabel: photo ? 'Import from a photo' : 'Paste text',
  }
}

/**
 * True when the whole text, trimmed, is one Pinterest link and nothing else
 * (what the Pinterest share sheet copies). A recipe or a message that merely
 * contains a Pinterest link is not "only a link".
 */
export function isPinterestLinkOnly(text: string): boolean {
  if (typeof text !== 'string') return false
  const t = text.trim()
  if (t === '' || t.length > 2048) return false
  for (let i = 0; i < t.length; i++) if (isSeparator(t.charCodeAt(i))) return false
  return detectPinterestLink(t) !== null
}

/**
 * Wording for the Paste text screen, which is about text, not links: so it does
 * not say "use Paste text". `onlyLink` is true when the whole text is one
 * Pinterest link (nothing can be imported from it); false when a Pinterest link
 * sits inside other text (a notice only, the text is still imported).
 */
export function pinterestPasteNotice(onlyLink: boolean): string {
  return onlyLink
    ? `${GUIDANCE_REASON} Open the pin in the Pinterest app or in Safari, tap through to the original recipe website, then copy the recipe text and paste it here. To import from a link, go back and choose From a web page.`
    : 'This text has a Pinterest link in it. OpenSlate does not open Pinterest links, so only the text you pasted is read.'
}
