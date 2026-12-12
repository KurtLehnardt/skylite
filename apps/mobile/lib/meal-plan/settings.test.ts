import { describe, expect, it } from 'vitest'
import { ALLERGEN_ALIASES, DEFAULT_NO_REPEAT_DAYS, PLAN_SLOTS } from '@skylite/shared'
import { DEFAULT_MEAL_TIMES, MEAL_SLOTS, mealSlotTime } from '../meal-event-time'
import { DEFAULT_SLOTS } from './review'
import {
  ALLERGEN_CHOICES,
  ALLERGY_DISCLAIMER,
  DEFAULT_MEAL_PLAN_SETTINGS,
  MAX_ITEM_LENGTH,
  MAX_LIST_ITEMS,
  MAX_NO_REPEAT_DAYS,
  MealPlanSettingsError,
  applyMealPlanPatch,
  effectiveStaples,
  resolveMealPlanSettings,
  saveMealPlanSettings,
  toStoredPatch,
  validateMealPlanPatch,
} from './settings'

const errorsOf = (input: unknown): string[] => {
  const r = validateMealPlanPatch(input)
  if (r.ok) throw new Error('expected a validation error')
  return r.errors
}
const patchOf = (input: unknown) => {
  const r = validateMealPlanPatch(input)
  if (!r.ok) throw new Error(r.errors.join('; '))
  return r.patch
}

describe('defaults', () => {
  it('match the planner and the event time defaults', () => {
    expect(DEFAULT_MEAL_PLAN_SETTINGS.slots).toEqual([...DEFAULT_SLOTS])
    expect(DEFAULT_MEAL_PLAN_SETTINGS.mealTimes).toEqual(DEFAULT_MEAL_TIMES)
    expect(DEFAULT_MEAL_PLAN_SETTINGS.noRepeatDays).toBe(DEFAULT_NO_REPEAT_DAYS)
    expect(MEAL_SLOTS).toEqual(PLAN_SLOTS)
  })

  it('offer only allergen groups the planner knows', () => {
    for (const choice of ALLERGEN_CHOICES) expect(ALLERGEN_ALIASES).toHaveProperty(choice.toLowerCase())
  })

  it('carry the planner README wording on allergies', () => {
    expect(ALLERGY_DISCLAIMER).toMatch(/convenience filter, not an allergy guarantee/)
  })
})

describe('resolveMealPlanSettings (lenient read)', () => {
  it('gives the defaults to a household that never saved anything', () => {
    for (const settings of [null, undefined, {}, { week_start: 1 }, { meal_plan: null }, { meal_plan: [] }, { meal_plan: 'x' }, 'oops', []]) {
      expect(resolveMealPlanSettings(settings)).toEqual(DEFAULT_MEAL_PLAN_SETTINGS)
    }
  })

  it('returns a copy, never the shared defaults object', () => {
    const a = resolveMealPlanSettings({})
    a.slots.push('lunch')
    a.mealTimes.dinner = '23:00'
    expect(DEFAULT_MEAL_PLAN_SETTINGS.slots).toEqual(['dinner'])
    expect(resolveMealPlanSettings({}).mealTimes.dinner).toBe('18:00')
  })

  it('keeps an old household that only has meal_times, filling the rest', () => {
    const s = resolveMealPlanSettings({ default_event_duration: 30, meal_plan: { meal_times: { dinner: '19:15' } } })
    expect(s.mealTimes).toEqual({ ...DEFAULT_MEAL_TIMES, dinner: '19:15' })
    expect({ ...s, mealTimes: DEFAULT_MEAL_TIMES }).toEqual(DEFAULT_MEAL_PLAN_SETTINGS)
  })

  it('reads every saved field', () => {
    const s = resolveMealPlanSettings({
      meal_plan: {
        meal_times: { breakfast: '07:30', lunch: '12:30', dinner: '18:30', snack: '16:00' },
        slots: ['dinner', 'breakfast'],
        no_repeat_days: 10,
        diet: ['Gluten free'],
        exclude_ingredients: ['  Peanut ', 'tree nut'],
        exclude_tags: ['Dessert'],
        staples: ['Olive  Oil'],
        add_to_calendar: false,
        list_id: 'abc',
      },
    })
    expect(s).toEqual({
      slots: ['breakfast', 'dinner'],
      mealTimes: { breakfast: '07:30', lunch: '12:30', dinner: '18:30', snack: '16:00' },
      noRepeatDays: 10,
      diet: ['gluten-free'],
      excludeIngredients: ['peanut', 'tree nut'],
      excludeTags: ['dessert'],
      staples: ['olive oil'],
      addToCalendar: false,
      listId: 'abc',
    })
  })

  it('recovers field by field from malformed storage', () => {
    const s = resolveMealPlanSettings({
      meal_plan: {
        meal_times: { breakfast: '7:30', lunch: 1200, dinner: '25:00', snack: '16:00' },
        slots: ['brunch'],
        no_repeat_days: 2.5,
        diet: 'vegan',
        exclude_ingredients: ['peanut', 7, '', null, 'peanut', 'x'.repeat(MAX_ITEM_LENGTH + 1)],
        exclude_tags: {},
        staples: [['salt']],
        add_to_calendar: 'yes',
        list_id: 42,
      },
    })
    expect(s.mealTimes).toEqual({ ...DEFAULT_MEAL_TIMES, snack: '16:00' })
    expect(s.slots).toEqual(['dinner'])
    expect(s.noRepeatDays).toBe(DEFAULT_NO_REPEAT_DAYS)
    expect(s.diet).toEqual([])
    expect(s.excludeIngredients).toEqual(['peanut'])
    expect(s.excludeTags).toEqual([])
    expect(s.staples).toEqual([])
    expect(s.addToCalendar).toBe(true)
    expect(s.listId).toBeNull()
  })

  it('drops unknown slots but keeps the valid ones', () => {
    expect(resolveMealPlanSettings({ meal_plan: { slots: ['lunch', 'brunch'] } }).slots).toEqual(['lunch'])
  })

  it('agrees with mealSlotTime, the reader used for calendar events', () => {
    const settings = { meal_plan: { meal_times: { lunch: '11:45', snack: 'soon' } } }
    const s = resolveMealPlanSettings(settings)
    for (const slot of MEAL_SLOTS) expect(s.mealTimes[slot]).toBe(mealSlotTime(settings, slot))
  })
})

describe('validateMealPlanPatch (strict write)', () => {
  it('accepts a valid change and normalizes it', () => {
    expect(
      patchOf({
        slots: ['dinner', 'breakfast', 'dinner'],
        mealTimes: { snack: '15:05' },
        noRepeatDays: 0,
        diet: [' Vegan ', 'vegan'],
        excludeIngredients: ['Peanut', ' peanut  '],
        excludeTags: ['Side Dish'],
        staples: ['Salt', 'SALT', 'olive oil'],
        addToCalendar: false,
        listId: null,
      })
    ).toEqual({
      slots: ['breakfast', 'dinner'],
      mealTimes: { snack: '15:05' },
      noRepeatDays: 0,
      diet: ['vegan'],
      excludeIngredients: ['peanut'],
      excludeTags: ['side-dish'],
      staples: ['salt', 'olive oil'],
      addToCalendar: false,
      listId: null,
    })
  })

  it('accepts an empty change', () => {
    expect(patchOf({})).toEqual({})
  })

  it.each([
    ['8:00', true],
    ['08:00', false],
    ['23:59', false],
    ['00:00', false],
    ['24:00', true],
    ['12:60', true],
    ['12:5', true],
    ['12:00:00', true],
    [' 12:00', true],
    ['noon', true],
    [1200, true],
    [null, true],
  ])('time %j (rejected: %s)', (time, rejected) => {
    const r = validateMealPlanPatch({ mealTimes: { dinner: time } })
    expect(r.ok).toBe(!rejected)
    if (!r.ok) expect(r.errors[0]).toMatch(/mealTimes\.dinner/)
  })

  it('refuses unknown slots, meals and keys', () => {
    expect(errorsOf({ slots: ['brunch'] })[0]).toMatch(/unknown meal "brunch"/)
    expect(errorsOf({ slots: [] })[0]).toMatch(/at least one meal/)
    expect(errorsOf({ slots: 'dinner' })[0]).toMatch(/list of meals/)
    expect(errorsOf({ mealTimes: { brunch: '10:00' } })[0]).toMatch(/unknown meal "brunch"/)
    expect(errorsOf({ mealTimes: [] })[0]).toMatch(/must be an object/)
    expect(errorsOf({ meal_times: {} })[0]).toMatch(/unknown setting "meal_times"/)
    expect(errorsOf(null)[0]).toMatch(/must be an object/)
    expect(errorsOf([])[0]).toMatch(/must be an object/)
  })

  it.each([
    [0, true],
    [7, true],
    [MAX_NO_REPEAT_DAYS, true],
    [-1, false],
    [MAX_NO_REPEAT_DAYS + 1, false],
    [3.5, false],
    [NaN, false],
    [Infinity, false],
    ['7', false],
    [null, false],
  ])('no-repeat days %j (valid: %s)', (days, valid) => {
    expect(validateMealPlanPatch({ noRepeatDays: days }).ok).toBe(valid)
  })

  it('refuses bad lists, names and flags', () => {
    expect(errorsOf({ diet: 'vegan' })[0]).toMatch(/diet must be a list/)
    expect(errorsOf({ staples: ['salt', ''] })[0]).toMatch(/empty or non-text/)
    expect(errorsOf({ staples: ['salt', 3] })[0]).toMatch(/empty or non-text/)
    expect(errorsOf({ excludeIngredients: ['x'.repeat(MAX_ITEM_LENGTH + 1)] })[0]).toMatch(/longer than/)
    expect(errorsOf({ staples: Array.from({ length: MAX_LIST_ITEMS + 1 }, (_, i) => `item ${i}`) })[0]).toMatch(/at most/)
    expect(errorsOf({ addToCalendar: 'yes' })[0]).toMatch(/true or false/)
    expect(errorsOf({ listId: '' })[0]).toMatch(/list id or null/)
    expect(errorsOf({ listId: 5 })[0]).toMatch(/list id or null/)
  })

  it('reports every problem at once', () => {
    expect(errorsOf({ noRepeatDays: -1, slots: [], mealTimes: { lunch: 'x' }, extra: 1 })).toHaveLength(4)
  })
})

describe('storage shape', () => {
  it('maps a patch to snake_case keys under meal_plan', () => {
    expect(
      toStoredPatch({
        slots: ['lunch'],
        mealTimes: { dinner: '19:00' },
        noRepeatDays: 5,
        diet: ['vegan'],
        excludeIngredients: ['egg'],
        excludeTags: ['dessert'],
        staples: ['salt'],
        addToCalendar: true,
        listId: null,
      })
    ).toEqual({
      meal_plan: {
        slots: ['lunch'],
        meal_times: { dinner: '19:00' },
        no_repeat_days: 5,
        diet: ['vegan'],
        exclude_ingredients: ['egg'],
        exclude_tags: ['dessert'],
        staples: ['salt'],
        add_to_calendar: true,
        list_id: null,
      },
    })
  })

  it('writes only what changed', () => {
    expect(toStoredPatch({ noRepeatDays: 3 })).toEqual({ meal_plan: { no_repeat_days: 3 } })
  })

  it('applyMealPlanPatch merges meal times slot by slot', () => {
    const base = resolveMealPlanSettings({})
    const next = applyMealPlanPatch(base, { mealTimes: { dinner: '19:00' }, noRepeatDays: 2 })
    expect(next.mealTimes).toEqual({ ...DEFAULT_MEAL_TIMES, dinner: '19:00' })
    expect(next.noRepeatDays).toBe(2)
    expect(base.mealTimes.dinner).toBe('18:00')
  })
})

describe('saveMealPlanSettings', () => {
  it('refuses an invalid change before writing anything', async () => {
    const calls: unknown[] = []
    const repo = { patchSettings: async (p: unknown) => (calls.push(p), { settings: {} }) }
    await expect(saveMealPlanSettings(repo, { mealTimes: { dinner: '7pm' } })).rejects.toBeInstanceOf(MealPlanSettingsError)
    await expect(saveMealPlanSettings(repo, { slots: [] })).rejects.toThrow(/at least one meal/)
    expect(calls).toEqual([])
  })

  it('writes nothing for an empty change', async () => {
    const calls: unknown[] = []
    await saveMealPlanSettings({ patchSettings: async (p) => (calls.push(p), { settings: {} }) }, {})
    expect(calls).toEqual([])
  })

  it('sends the stored patch and resolves the settings now in effect', async () => {
    const calls: unknown[] = []
    const result = await saveMealPlanSettings(
      { patchSettings: async (p) => (calls.push(p), { settings: { meal_plan: { no_repeat_days: 4 } } }) },
      { noRepeatDays: 4 }
    )
    expect(calls).toEqual([{ meal_plan: { no_repeat_days: 4 } }])
    expect(result?.noRepeatDays).toBe(4)
  })

  it('resolves null when there is no household', async () => {
    expect(await saveMealPlanSettings({ patchSettings: async () => null }, { noRepeatDays: 4 })).toBeNull()
  })
})

describe('staples and the pantry', () => {
  it('uses the union of saved staples and pantry staples, ignoring case and spacing', () => {
    expect(effectiveStaples(['salt', 'Olive Oil'], ['olive  oil', 'Flour', 'SALT'])).toEqual(['salt', 'Olive Oil', 'Flour'])
  })

  it('is empty when both are', () => {
    expect(effectiveStaples([], [])).toEqual([])
  })

  it('ignores blanks', () => {
    expect(effectiveStaples(['', '  '], ['pepper'])).toEqual(['pepper'])
  })
})
