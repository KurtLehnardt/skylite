/**
 * Rules for a recipe page link on the server, before any fetch (issue 151).
 *
 * - A Pinterest address is never requested: not a pin page, not the API, not a
 *   pin.it short link (which redirects to api.pinterest.com). Pinterest's Terms
 *   of Service forbid reading its pages by automated means. The caller shows the
 *   guidance instead: open the pin, click through to the original recipe
 *   website, and paste that link.
 * - Every redirect target goes through the same check, so a site cannot send the
 *   server to Pinterest.
 * - https only, on the default port (443) only, no user name or password, and NO IP-literal host at all: IPv4 in
 *   any spelling (dotted, decimal, octal, hex; the URL parser has already turned
 *   these into dotted decimal), IPv6, and IPv4-mapped IPv6 such as
 *   [::ffff:127.0.0.1]. Names ending in localhost, .local, .internal (this
 *   includes metadata.google.internal), .localdomain, .home.arpa, .lan, .corp,
 *   .intranet or .private, and single-label names, are refused too.
 *
 * NOT covered here: these checks read the NAME. A public name can resolve to a
 * private address, so recipe-link-fetch.ts also resolves the name, rejects
 * loopback, private, link-local, CGNAT and metadata ranges (v4 and v6), and
 * connects to that exact resolved address (the IP is pinned) so a second lookup
 * cannot return something else.
 *
 * Pure: no network. The link import route (issue 154) calls checkRecipeLinkForFetch
 * for the pasted address and for each redirect hop, and recipeLinkOutcome on the page.
 */
import {
  HOME_PAGE_MESSAGE,
  detectPinterestLink,
  homePageNotice,
  isHomePageWithoutRecipe,
  isPinterestHost,
  pinterestGuidance,
  type WebExtractResult,
} from '@skylite/shared'
import { validateUrl } from './url-validation'

/** Photo import (local OCR) exists on the web app, so the guidance can offer it. */
export const PINTEREST_GUIDANCE_WEB = pinterestGuidance({ platform: 'web', photoImport: true })

export type RecipeLinkCheck =
  | { ok: true; url: string }
  | { ok: false; reason: 'pinterest' | 'invalid'; message: string }

const BLOCKED_SUFFIXES = ['.localhost', '.localdomain', '.local', '.internal', '.home.arpa', '.lan', '.corp', '.intranet', '.private']

/** True for a host the server must never connect to by name or number. `hostname` is URL.hostname (lower case, IPv6 in brackets). */
export function isBlockedRecipeHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, '')
  if (h === '') return true
  // Any IPv6 literal (also IPv4-mapped): URL.hostname keeps the brackets.
  if (h.indexOf(':') >= 0 || h.charAt(0) === '[') return true
  const last = h.slice(h.lastIndexOf('.') + 1)
  // A numeric last label is an IPv4 address in some spelling (dotted, decimal, octal, hex).
  if (last !== '' && /^(?:\d+|0x[0-9a-f]*)$/.test(last)) return true
  if (h === 'localhost' || h.indexOf('.') < 0) return true
  for (const suffix of BLOCKED_SUFFIXES) if (h.endsWith(suffix)) return true
  return false
}

/** Checks one address (the pasted one, or a redirect target) before the server requests it. */
export function checkRecipeLinkForFetch(input: string): RecipeLinkCheck {
  if (typeof input !== 'string' || input.trim() === '') return { ok: false, reason: 'invalid', message: 'Enter a web address.' }
  const raw = input.trim()
  // Text only, so it also catches http:, odd ports and a link inside a share message.
  if (detectPinterestLink(raw)) return { ok: false, reason: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message }
  let host = ''
  let userInfo = false
  let port = ''
  try {
    const u = new URL(raw)
    host = u.hostname
    userInfo = u.username !== '' || u.password !== ''
    // The URL parser drops the default port, so "https://x:443/" has port ''.
    port = u.port
  } catch {
    return { ok: false, reason: 'invalid', message: 'That does not look like a web address.' }
  }
  // The URL parser has folded full-width letters, dot look-alikes and punycode by now.
  if (isPinterestHost(host)) return { ok: false, reason: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message }
  if (userInfo) return { ok: false, reason: 'invalid', message: 'Web addresses with a user name or password are not supported.' }
  if (port !== '') return { ok: false, reason: 'invalid', message: 'Only web addresses on the standard secure port can be imported.' }
  if (isBlockedRecipeHost(host)) {
    return { ok: false, reason: 'invalid', message: 'That address points at this device or a private network, so it cannot be imported.' }
  }
  const v = validateUrl(raw)
  if (!v.valid) return { ok: false, reason: 'invalid', message: v.error ?? 'That web address cannot be imported.' }
  return { ok: true, url: raw }
}

export type RecipeLinkOutcome = { error: 'home_page'; message: string; destination: string }

/**
 * After a page is fetched and read: a site's front page with no Recipe data is
 * not a recipe. Returns the message and the host that was read, so the page can
 * show where the link led and ask for the recipe address. Null otherwise.
 */
export function recipeLinkOutcome(finalUrl: string, result: WebExtractResult): RecipeLinkOutcome | null {
  if (!isHomePageWithoutRecipe(finalUrl, result)) return null
  let destination = ''
  try {
    destination = new URL(finalUrl).hostname
  } catch {
    // keep empty
  }
  return { error: 'home_page', message: HOME_PAGE_MESSAGE, destination }
}

/** A non-blocking note to show with a recipe that was read from a site's front page. Null otherwise. */
export function recipeLinkNotice(finalUrl: string, result: WebExtractResult): string | null {
  return homePageNotice(finalUrl, result)
}
