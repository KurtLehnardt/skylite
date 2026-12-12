/**
 * The "this is a home page, not a recipe" case (issue 151). A pin, a search
 * result or a mistyped link can land on a food blog's front page. Such a page has
 * no schema.org Recipe, so the import must say so and ask for the recipe page
 * itself, before anything is saved. Pure: no network.
 */

import type { WebExtractResult } from './web'

export const HOME_PAGE_MESSAGE =
  "This looks like the site's home page, not a recipe. Paste the link to the recipe page itself."

/** Query keys that make "/" a real page on WordPress-style sites ("/?p=123"). */
const PAGE_KEYS = ['p', 'page_id', 'post', 'recipe', 'id']

/**
 * True when the address is a site's front page: the path is empty or "/".
 * A query that names a page ("/?p=123") and a fragment-only difference are
 * handled: "/?utm_source=pinterest" is still a front page, "/?p=123" is not.
 */
export function isSiteRootUrl(url: string): boolean {
  if (typeof url !== 'string') return false
  const scheme = url.indexOf('://')
  if (scheme < 1 || scheme > 10) return false
  const rest = url.slice(scheme + 3)
  let i = 0
  while (i < rest.length) {
    const c = rest.charCodeAt(i)
    if (c === 0x2f || c === 0x3f || c === 0x23) break
    i++
  }
  if (i === 0) return false
  const tail = rest.slice(i)
  const hash = tail.indexOf('#')
  const noFragment = hash >= 0 ? tail.slice(0, hash) : tail
  const q = noFragment.indexOf('?')
  const path = q >= 0 ? noFragment.slice(0, q) : noFragment
  if (path !== '' && path !== '/') return false
  if (q < 0) return true
  const query = noFragment.slice(q + 1)
  let from = 0
  while (from <= query.length) {
    let amp = query.indexOf('&', from)
    if (amp < 0) amp = query.length
    const pair = query.slice(from, amp)
    const eq = pair.indexOf('=')
    const key = (eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase()
    if (PAGE_KEYS.indexOf(key) >= 0) return false
    from = amp + 1
  }
  return true
}

/**
 * True when a page was read from a site's front page and has no recipe to
 * review: the extraction failed with not_a_recipe, or it fell back to the page
 * text and found no ingredients or no steps. A front page whose text really is
 * one recipe (some single-recipe blogs) is kept; see homePageNotice. `finalUrl`
 * is the address that was actually read, after redirects.
 */
export function isHomePageWithoutRecipe(finalUrl: string, result: WebExtractResult): boolean {
  if (!isSiteRootUrl(finalUrl)) return false
  if ('error' in result) return result.error === 'not_a_recipe'
  if (result.source !== 'text') return false
  return result.ingredients.length === 0 || result.steps.length === 0
}

/**
 * A non-blocking note for a recipe that was read from a site's front page (and
 * kept): the user should check it is the recipe they meant. Null otherwise.
 */
export function homePageNotice(finalUrl: string, result: WebExtractResult): string | null {
  if (!isSiteRootUrl(finalUrl) || 'error' in result) return null
  const m = /^https?:\/\/([^/?#:]+)/i.exec(finalUrl)
  const host = m ? m[1].toLowerCase() : 'the site'
  return `This link led to the home page of ${host}. Check that this is the recipe you wanted.`
}
