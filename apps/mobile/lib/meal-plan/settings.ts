/**
 * Meal planning settings (meal planning P9, issue #82): what the household
 * wants by default when it plans meals.
 *
 * PURE: plain data in, plain data out. No React, no database, no clock.
 *
 * Where it lives: households.settings.meal_plan (a JSON object inside the
 * household row, so it syncs with the household and goes into a backup with it,
 * see lib/db/backup.ts). Keys are snake_case in storage and camelCase here:
 *
 *   meal_times           { breakfast, lunch, dinner, snack }  'HH:mm'
 *                        (also read by lib/meal-event-time.ts for event times)
 *   slots                meals to plan by default, e.g. ['dinner']
 *   no_repeat_days       the same recipe may not repeat closer than N days (0 = off)
 *   diet                 tags every recipe must carry (includeTags)
 *   exclude_ingredients  ingredients to leave out (a convenience filter, see below)
 *   exclude_tags         tags to leave out
 *   staples              names the household always has (see staples below)
 *   add_to_calendar      "Add to calendar" starts on
 *   list_id              the shopping list groceries go to, or absent for the default one
 *
 * Reading is LENIENT (resolveMealPlanSettings): a household that never saved
 * any of this, or whose JSON was edited by hand or by an older build, gets the
 * defaults for every missing or malformed field, one field at a time. Writing is
 * STRICT (validateMealPlanPatch): a bad time, an unknown slot, an out-of-range
 * number or an unknown key is refused with a message, and nothing is written.
 * Writes go through households.patchSettings, which merges with json_patch
 * (RFC 7396) inside one UPDATE, so saving one field never touches the others,
 * the sync trigger logs the change and updated_at moves.
 *
 * Staples and the pantry. The pantry's `is_staple` flag and `staples` here are
 * the SAME concept (things the household always has, so they never go on a
 * grocery list), kept in two places for two reasons: a pantry row is an item the
 * household tracks (expiry, storage), while a staple here is just a name, like
 * "salt" or "olive oil", that needs no pantry row. They are not copied into each
 * other. Planning uses the UNION (effectiveStaples), so neither place can
 * disagree with the other and removing a name in one place never silently
 * un-stocks the other.
 *
 * Excluded ingredients are a convenience filter, not an allergy guarantee. See
 * ALLERGY_DISCLAIMER, which every screen that shows them uses.
 *
 * Planner weights (the scoring terms in packages/shared meal-planner) are NOT
 * settings: the issue does not ask for them, and a stored weight would change
 * every plan without a way to see why.
 */
import { PLAN_SLOTS, DEFAULT_NO_REPEAT_DAYS, normalizeTag, type PlanSlot } from '@skylite/shared'
import type { HouseholdSettingsPatch } from '../db/repos/types'
import { DEFAULT_MEAL_TIMES, MEAL_SLOTS, mealSlotTime, type MealSlot } from '../meal-event-time'

export interface MealPlanSettings {
  /** Meals planned by default, in meal order, at least one. */
  slots: PlanSlot[]
  /** 'HH:mm' per slot. */
  mealTimes: Record<MealSlot, string>
  /** Whole days, 0 to MAX_NO_REPEAT_DAYS. 0 turns the rule off. */
  noRepeatDays: number
  /** Normalized tags ('gluten-free'). */
  diet: string[]
  /** Lower case, single spaces. */
  excludeIngredients: string[]
  /** Normalized tags. */
  excludeTags: string[]
  /** Lower case, single spaces. Pantry staples are added at planning time. */
  staples: string[]
  addToCalendar: boolean
  /** A shopping list id, or null for "the default shopping list". */
  listId: string | null
}

/** A change to some settings. Absent keys are left as stored; `listId: null` clears the choice. */
export type MealPlanSettingsPatch = Partial<Omit<MealPlanSettings, 'mealTimes'>> & {
  mealTimes?: Partial<Record<MealSlot, string>>
}

export const MAX_NO_REPEAT_DAYS = 30
export const MAX_LIST_ITEMS = 100
/** Longest ingredient, tag or staple name. */
export const MAX_ITEM_LENGTH = 60
const MAX_LIST_ID_LENGTH = 64

export const DEFAULT_MEAL_PLAN_SETTINGS: Readonly<MealPlanSettings> = Object.freeze({
  slots: ['dinner'] as PlanSlot[],
  mealTimes: { ...DEFAULT_MEAL_TIMES },
  noRepeatDays: DEFAULT_NO_REPEAT_DAYS,
  diet: [],
  excludeIngredients: [],
  excludeTags: [],
  staples: [],
  addToCalendar: true,
  listId: null,
})

/** Chips offered for diet and tags. Others can be added by typing. */
export const DIET_CHOICES: readonly string[] = ['Vegetarian', 'Vegan', 'Gluten-free', 'Dairy-free']
/** Chips offered for excluded ingredients: the planner's allergen groups (ALLERGEN_ALIASES keys), widest net first. */
export const ALLERGEN_CHOICES: readonly string[] = ['Peanut', 'Tree nut', 'Shellfish', 'Fish', 'Egg', 'Dairy', 'Gluten', 'Soy', 'Sesame']

/** The line every screen with excluded ingredients shows. Same meaning as the planner README. */
export const ALLERGY_DISCLAIMER =
  'A convenience filter, not an allergy guarantee. It cannot see hidden ingredients in a sauce, spice blend or store-bought item, so never rely on it alone.'

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/
const PATCH_KEYS = ['mealTimes', 'slots', 'noRepeatDays', 'diet', 'excludeIngredients', 'excludeTags', 'staples', 'addToCalendar', 'listId'] as const

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isSlot = (v: unknown): v is PlanSlot => (PLAN_SLOTS as readonly unknown[]).includes(v)

/** Trim, lower-case and collapse inner whitespace. '' when it is not a string. */
export function normalizeName(v: unknown): string {
  return typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toLowerCase() : ''
}

// --- Field rules (one place, used by both the strict and the lenient path) -------------------------

type Rule<T> = (value: unknown) => { ok: true; value: T } | { ok: false; error: string }

const ok = <T>(value: T) => ({ ok: true as const, value })
const bad = (error: string) => ({ ok: false as const, error })

const slotsRule: Rule<PlanSlot[]> = (v) => {
  if (!Array.isArray(v)) return bad('slots must be a list of meals')
  const unknown = v.filter((s) => !isSlot(s))
  if (unknown.length > 0) return bad(`unknown meal ${JSON.stringify(unknown[0])}; use ${PLAN_SLOTS.join(', ')}`)
  const slots = PLAN_SLOTS.filter((s) => v.includes(s))
  return slots.length > 0 ? ok(slots) : bad('plan at least one meal')
}

const timeRule: Rule<string> = (v) =>
  typeof v === 'string' && HH_MM.test(v) ? ok(v) : bad(`time must look like 08:30 (24 hour, HH:mm); got ${JSON.stringify(v)}`)

const noRepeatRule: Rule<number> = (v) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_NO_REPEAT_DAYS
    ? ok(v)
    : bad(`no-repeat days must be a whole number from 0 to ${MAX_NO_REPEAT_DAYS}; got ${JSON.stringify(v)}`)

const boolRule: Rule<boolean> = (v) => (typeof v === 'boolean' ? ok(v) : bad('must be true or false'))

const listIdRule: Rule<string | null> = (v) => {
  if (v === null) return ok(null)
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_LIST_ID_LENGTH ? ok(v) : bad('list must be a list id or null')
}

function namesRule(normalize: (v: unknown) => string, what: string): Rule<string[]> {
  return (v) => {
    if (!Array.isArray(v)) return bad(`${what} must be a list`)
    if (v.length > MAX_LIST_ITEMS) return bad(`${what} can hold at most ${MAX_LIST_ITEMS} entries`)
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of v) {
      const name = normalize(raw)
      if (name === '') return bad(`${what} cannot hold an empty or non-text entry`)
      if (name.length > MAX_ITEM_LENGTH) return bad(`"${name.slice(0, 20)}..." in ${what} is longer than ${MAX_ITEM_LENGTH} characters`)
      if (!seen.has(name)) {
        seen.add(name)
        out.push(name)
      }
    }
    return ok(out)
  }
}

const dietRule = namesRule((v) => normalizeTag(v), 'diet')
const excludeTagsRule = namesRule((v) => normalizeTag(v), 'excluded tags')
const excludeIngredientsRule = namesRule(normalizeName, 'excluded ingredients')
const staplesRule = namesRule(normalizeName, 'staples')

// --- Reading (lenient) ------------------------------------------------------------------------------------

/** The stored meal_plan object of a households.settings value, or {} when absent or not an object. */
function storedPlan(settings: unknown): Record<string, unknown> {
  if (!isObject(settings)) return {}
  return isObject(settings.meal_plan) ? settings.meal_plan : {}
}

/** Keep the entries of a list that pass `normalize`; the rest of a damaged list is not thrown away with them. */
function lenientNames(raw: unknown, normalize: (v: unknown) => string): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    const name = normalize(entry)
    if (name === '' || name.length > MAX_ITEM_LENGTH || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= MAX_LIST_ITEMS) break
  }
  return out
}

/**
 * The settings in effect for a households.settings value (or null/undefined
 * before there is a household). Every missing or malformed field is its
 * default, independently of the others.
 */
export function resolveMealPlanSettings(settings: unknown): MealPlanSettings {
  const plan = storedPlan(settings)
  const d = DEFAULT_MEAL_PLAN_SETTINGS

  let slots = d.slots
  if (Array.isArray(plan.slots)) {
    const valid = PLAN_SLOTS.filter((s) => (plan.slots as unknown[]).includes(s))
    if (valid.length > 0) slots = valid
  }
  const mealTimes = {} as Record<MealSlot, string>
  for (const slot of MEAL_SLOTS) mealTimes[slot] = mealSlotTime(settings, slot)
  const noRepeat = noRepeatRule(plan.no_repeat_days)
  const listId = listIdRule(plan.list_id)

  return {
    slots: [...slots],
    mealTimes,
    noRepeatDays: noRepeat.ok ? noRepeat.value : d.noRepeatDays,
    diet: lenientNames(plan.diet, (v) => normalizeTag(v)),
    excludeIngredients: lenientNames(plan.exclude_ingredients, normalizeName),
    excludeTags: lenientNames(plan.exclude_tags, (v) => normalizeTag(v)),
    staples: lenientNames(plan.staples, normalizeName),
    addToCalendar: typeof plan.add_to_calendar === 'boolean' ? plan.add_to_calendar : d.addToCalendar,
    listId: listId.ok ? listId.value : d.listId,
  }
}

// --- Writing (strict) ----------------------------------------------------------------------------------------

export type ValidationResult = { ok: true; patch: MealPlanSettingsPatch } | { ok: false; errors: string[] }

/**
 * Check a change before it is stored. Strict: an unknown key, a time that is not
 * HH:mm, an unknown slot or meal, a number outside its range, a list that is too
 * long, or the wrong type is an error, and the whole change is refused. Names
 * are normalized (trimmed, lower case, duplicates removed) and slots put in meal
 * order; the returned patch holds the normalized values.
 */
export function validateMealPlanPatch(input: unknown): ValidationResult {
  if (!isObject(input)) return { ok: false, errors: ['settings must be an object'] }
  const errors: string[] = []
  const patch: MealPlanSettingsPatch = {}

  for (const key of Object.keys(input)) {
    if (!(PATCH_KEYS as readonly string[]).includes(key)) errors.push(`unknown setting "${key}"`)
  }

  const take = <K extends Exclude<keyof MealPlanSettingsPatch, 'mealTimes'>>(
    key: K,
    rule: Rule<NonNullable<MealPlanSettingsPatch[K]> | null>
  ) => {
    if (!(key in input) || input[key] === undefined) return
    const r = rule(input[key])
    if (r.ok) (patch as Record<string, unknown>)[key] = r.value
    else errors.push(`${key}: ${r.error}`)
  }
  take('slots', slotsRule)
  take('noRepeatDays', noRepeatRule)
  take('diet', dietRule)
  take('excludeIngredients', excludeIngredientsRule)
  take('excludeTags', excludeTagsRule)
  take('staples', staplesRule)
  take('addToCalendar', boolRule)
  take('listId', listIdRule)

  if ('mealTimes' in input && input.mealTimes !== undefined) {
    const times = input.mealTimes
    if (!isObject(times)) {
      errors.push('mealTimes: must be an object with a time per meal')
    } else {
      const out: Partial<Record<MealSlot, string>> = {}
      for (const [slot, value] of Object.entries(times)) {
        if (!(MEAL_SLOTS as readonly string[]).includes(slot)) {
          errors.push(`mealTimes: unknown meal "${slot}"; use ${MEAL_SLOTS.join(', ')}`)
          continue
        }
        const r = timeRule(value)
        if (r.ok) out[slot as MealSlot] = r.value
        else errors.push(`mealTimes.${slot}: ${r.error}`)
      }
      if (Object.keys(out).length > 0) patch.mealTimes = out
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, patch }
}

/**
 * The households.settings patch for a validated change: { meal_plan: {...} },
 * to be merged with json_patch. `listId: null` becomes null, which json_patch
 * turns into "remove the key", i.e. back to the default list.
 */
export function toStoredPatch(patch: MealPlanSettingsPatch): HouseholdSettingsPatch {
  const plan: Record<string, unknown> = {}
  if (patch.mealTimes !== undefined) plan.meal_times = { ...patch.mealTimes }
  if (patch.slots !== undefined) plan.slots = patch.slots
  if (patch.noRepeatDays !== undefined) plan.no_repeat_days = patch.noRepeatDays
  if (patch.diet !== undefined) plan.diet = patch.diet
  if (patch.excludeIngredients !== undefined) plan.exclude_ingredients = patch.excludeIngredients
  if (patch.excludeTags !== undefined) plan.exclude_tags = patch.excludeTags
  if (patch.staples !== undefined) plan.staples = patch.staples
  if (patch.addToCalendar !== undefined) plan.add_to_calendar = patch.addToCalendar
  if (patch.listId !== undefined) plan.list_id = patch.listId
  return { meal_plan: plan as HouseholdSettingsPatch }
}

export class MealPlanSettingsError extends Error {
  readonly errors: string[]
  constructor(errors: string[]) {
    super(`Meal planning settings not saved: ${errors.join('; ')}`)
    this.name = 'MealPlanSettingsError'
    this.errors = errors
  }
}

/**
 * Validate a change and store it through the household repo (one json_patch
 * UPDATE: the sync trigger logs it, updated_at moves, the db bus emits
 * 'households'). Throws MealPlanSettingsError, writing nothing, when the change
 * is invalid. Resolves the settings now in effect, or null when there is no
 * household.
 */
export async function saveMealPlanSettings(
  repo: { patchSettings(partial: HouseholdSettingsPatch): Promise<{ settings: unknown } | null> },
  change: unknown
): Promise<MealPlanSettings | null> {
  const checked = validateMealPlanPatch(change)
  if (!checked.ok) throw new MealPlanSettingsError(checked.errors)
  if (Object.keys(checked.patch).length === 0) return null
  const updated = await repo.patchSettings(toStoredPatch(checked.patch))
  return updated ? resolveMealPlanSettings(updated.settings) : null
}

/** Applying a patch to settings, as the stored result would read back. */
export function applyMealPlanPatch(base: MealPlanSettings, patch: MealPlanSettingsPatch): MealPlanSettings {
  return { ...base, ...patch, mealTimes: { ...base.mealTimes, ...patch.mealTimes } } as MealPlanSettings
}

// --- Planning ------------------------------------------------------------------------------------------------------

/**
 * Every staple the planner and the grocery list should skip: the names saved
 * here plus the pantry items flagged is_staple. Case and spacing are ignored; the
 * first spelling wins (settings first).
 */
export function effectiveStaples(settingsStaples: readonly string[], pantryStaples: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of [...settingsStaples, ...pantryStaples]) {
    const key = normalizeName(name)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

/** Display name of a stored tag or name: 'gluten-free' -> 'Gluten-free'. */
export const titleCase = (s: string): string => (s === '' ? s : s.charAt(0).toUpperCase() + s.slice(1))
