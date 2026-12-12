/**
 * The source link of a recipe (recipes.source_url, migration 00045): the web
 * page a recipe was imported from. The same rule as the iPad
 * (apps/mobile/lib/recipe-source-url.ts), because the link is opened in the
 * browser from the recipe page:
 * - http:// or https:// only (any case), followed by a host;
 * - no user name or password, no backslash in the host;
 * - no whitespace or control characters anywhere;
 * - at most MAX_SOURCE_URL_CHARS characters (the column's CHECK repeats the
 *   scheme and length part).
 * Pure; safe on the client and the server.
 */

export const MAX_SOURCE_URL_CHARS = 2048

const URL_SHAPE = /^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/i
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** True when `v` is a source link this app stores and offers to open. */
export function isStorableSourceUrl(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_SOURCE_URL_CHARS && !CONTROL.test(v) && URL_SHAPE.test(v)
}

/** The host to show for a source link ("www.example.com"), or null when it is not a valid link. */
export function sourceUrlHost(v: unknown): string | null {
  if (!isStorableSourceUrl(v)) return null
  try {
    return new URL(v).hostname
  } catch {
    return null
  }
}
