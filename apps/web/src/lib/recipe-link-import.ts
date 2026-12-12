/**
 * Recipe import from a pasted link (issue 154): download the page safely
 * (recipe-link-fetch.ts), read it with the shared parser the iPad uses
 * (JSON-LD, then microdata, then the page text through parseRecipeText), and
 * map the result to the web recipe form. Nothing is saved here; the form is the
 * review screen and the user saves from it.
 */
import 'server-only'
import {
  extractRecipeFromHtml,
  isDietaryTag,
  isWebExtractError,
  splitIngredientLine,
  suggestTags,
  type WebRecipeDraft,
} from '@skylite/shared'
import type { RecipeIngredient } from '@/types/database'
import { fetchRecipePage, type LinkFetchErrorCode, type LinkFetchOptions } from './recipe-link-fetch'
import { PINTEREST_GUIDANCE_WEB, recipeLinkNotice, recipeLinkOutcome } from './recipe-link-guard'
import { isStorableSourceUrl } from './recipe-source-url'
import { createRateLimiter } from './rate-limit'

/**
 * Per user: at most 5 link imports a minute and 30 an hour. Each import makes
 * the server download a page, so this stops one account from using the server
 * as a crawler. In-memory per server instance; see rate-limit.ts.
 */
export const linkImportLimiter = createRateLimiter([
  { limit: 5, windowMs: 60_000 },
  { limit: 30, windowMs: 60 * 60_000 },
])

/** The units the web recipe form's unit list offers (components/meals/recipe-form.tsx). */
export const FORM_UNITS = ['cups', 'tbsp', 'tsp', 'oz', 'lbs', 'pieces', 'whole', 'cloves', 'cans', 'ml', 'liters', 'grams', 'kg', 'slices', 'pinch']

export interface LinkImportedRecipe {
  title: string
  description: string
  ingredients: RecipeIngredient[]
  instructions: string[]
  tags: string[]
  /** The page that was actually read (after redirects); stored as recipes.source_url. */
  sourceUrl: string | null
}

export type LinkImportErrorCode =
  | LinkFetchErrorCode
  | 'not_authenticated'
  | 'not_member'
  | 'rate_limited'
  | 'home_page'
  | 'not_a_recipe'

export type LinkImportResult =
  | { ok: true; recipe: LinkImportedRecipe; notice: string | null; warnings: string[] }
  | {
      ok: false
      error: LinkImportErrorCode
      message: string
      /** home_page: the host the link led to. */
      destination?: string
      /** pinterest: the label of the alternative the app offers (Import from a photo). */
      alternativeLabel?: string
    }

/** "75" -> "1 hr 15 min". */
export function formatMinutes(total: number): string {
  const m = Math.round(total)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r === 0 ? `${h} hr` : `${h} hr ${r} min`
}

/** One page ingredient line to the form's quantity / unit / item; a unit the form does not list stays in the item. */
export function toFormIngredient(line: string): RecipeIngredient {
  const s = splitIngredientLine(line)
  if (s.unit && !FORM_UNITS.includes(s.unit)) return { quantity: s.quantity, unit: '', item: `${s.unit} ${s.item}`.trim() }
  return { quantity: s.quantity, unit: s.unit, item: s.item }
}

/** Maps the shared parser's draft to what the web recipe form shows for review. */
export function draftToFormRecipe(web: WebRecipeDraft): LinkImportedRecipe {
  const facts: string[] = []
  if (web.servings) facts.push(`Servings: ${web.servings}`)
  if (web.prepMinutes) facts.push(`Prep: ${formatMinutes(web.prepMinutes)}`)
  if (web.cookMinutes) facts.push(`Cook: ${formatMinutes(web.cookMinutes)}`)
  if (web.totalMinutes) facts.push(`Total: ${formatMinutes(web.totalMinutes)}`)
  const description = [web.description.trim(), facts.join(' · ')].filter(Boolean).join('\n')
  const tags = suggestTags({
    title: web.title,
    ingredients: web.ingredients,
    steps: web.steps,
    prepTime: web.prepMinutes,
    cookTime: web.cookMinutes,
    totalTime: web.totalMinutes,
    keywords: [...web.keywords, ...web.category, ...web.cuisine],
    truncated: web.truncated,
  })
  return {
    title: web.title,
    description,
    ingredients: web.ingredients.map(toFormIngredient).filter((i) => i.item !== '' || i.quantity !== ''),
    instructions: web.steps,
    // Dietary tags are a claim the user must make; they are never pre-selected.
    tags: tags.filter((t) => !isDietaryTag(t)),
    sourceUrl: isStorableSourceUrl(web.sourceUrl) ? web.sourceUrl : null,
  }
}

/** Reads a recipe from a downloaded page. Split out so the parser path is tested without any network. */
export function recipeFromPage(html: string, finalUrl: string): LinkImportResult {
  const extracted = extractRecipeFromHtml(html, finalUrl)
  // A site's front page with no recipe: say so, and show where the link led.
  const outcome = recipeLinkOutcome(finalUrl, extracted)
  if (outcome) return { ok: false, error: 'home_page', message: outcome.message, destination: outcome.destination }
  if (isWebExtractError(extracted)) {
    const code: LinkImportErrorCode = extracted.error === 'too_large' ? 'too_large' : extracted.error === 'needs_login' ? 'needs_login' : extracted.error === 'paywall' ? 'paywall' : 'not_a_recipe'
    return { ok: false, error: code, message: extracted.message }
  }
  if (extracted.ingredients.length === 0 && extracted.steps.length === 0) {
    return { ok: false, error: 'not_a_recipe', message: 'Could not find a recipe on that page.' }
  }
  return {
    ok: true,
    recipe: draftToFormRecipe(extracted),
    notice: recipeLinkNotice(finalUrl, extracted),
    warnings: extracted.warnings,
  }
}

/** Downloads the page and reads the recipe. Never throws. */
export async function importRecipeFromUrl(rawUrl: string, options?: LinkFetchOptions): Promise<LinkImportResult> {
  const page = await fetchRecipePage(rawUrl, options)
  if (!page.ok) {
    if (page.error === 'pinterest') {
      return { ok: false, error: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message, alternativeLabel: PINTEREST_GUIDANCE_WEB.alternativeLabel }
    }
    return { ok: false, error: page.error, message: page.message }
  }
  try {
    return recipeFromPage(page.html, page.finalUrl)
  } catch {
    return { ok: false, error: 'not_a_recipe', message: 'Could not find a recipe on that page.' }
  }
}
