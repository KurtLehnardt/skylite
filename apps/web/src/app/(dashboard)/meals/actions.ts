'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { generateRecipe, generateMealPlan, parseRecipeFromText, extractRecipeFromImage } from '@/lib/ai'
import { meteredAiCall } from '@/lib/usage'
import { isStorableSourceUrl } from '@/lib/recipe-source-url'
import type {
  RecipeIngredient,
  GeneratedRecipe,
  GeneratedMealPlan,
  GeneratedMealSlot,
  MealPreferences,
  ExtractedRecipe,
  Json,
} from '@/types/database'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * True when an insert failed only because recipes.source_url does not exist yet
 * (migration 00045 not applied): PostgREST reports PGRST204, Postgres 42703.
 */
function isMissingSourceUrlColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return (error.code === 'PGRST204' || error.code === '42703') && (error.message ?? '').includes('source_url')
}

async function getAuthUser() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user
}

function validateIngredients(raw: unknown): { valid: true; data: RecipeIngredient[] } | { valid: false; error: string } {
  if (!Array.isArray(raw)) {
    return { valid: false, error: 'Ingredients must be an array' }
  }
  for (const item of raw) {
    if (
      typeof item !== 'object' ||
      item === null ||
      typeof item.item !== 'string' ||
      typeof item.quantity !== 'string' ||
      typeof item.unit !== 'string'
    ) {
      return { valid: false, error: 'Each ingredient must have item, quantity, and unit as strings' }
    }
  }
  return { valid: true, data: raw as RecipeIngredient[] }
}

function validateInstructions(raw: unknown): { valid: true; data: string[] } | { valid: false; error: string } {
  if (!Array.isArray(raw)) {
    return { valid: false, error: 'Instructions must be an array' }
  }
  for (const step of raw) {
    if (typeof step !== 'string') {
      return { valid: false, error: 'Each instruction step must be a string' }
    }
  }
  return { valid: true, data: raw as string[] }
}

async function findOrCreateGroceryList(admin: ReturnType<typeof createAdminClient>, householdId: string) {
  // Look for existing default / grocery list
  const { data: existing } = await admin
    .from('lists')
    .select('id')
    .eq('household_id', householdId)
    .eq('is_default', true)
    .limit(1)

  if (existing && existing.length > 0) {
    return existing[0].id as string
  }

  // Fallback: any list named "Grocery List"
  const { data: namedList } = await admin
    .from('lists')
    .select('id')
    .eq('household_id', householdId)
    .ilike('name', 'grocery list')
    .limit(1)

  if (namedList && namedList.length > 0) {
    return namedList[0].id as string
  }

  // Create one
  const { data: newList, error } = await admin
    .from('lists')
    .insert({
      household_id: householdId,
      name: 'Grocery List',
      is_default: true,
      sort_order: 0,
    })
    .select('id')
    .single()

  if (error || !newList) {
    throw new Error(error?.message ?? 'Failed to create grocery list')
  }

  return newList.id as string
}

// ---------------------------------------------------------------------------
// Recipe CRUD
// ---------------------------------------------------------------------------

export async function getRecipes(householdId: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated', recipes: [] }

  const admin = createAdminClient()

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household', recipes: [] }

  const { data: recipes, error } = await admin
    .from('recipes')
    .select('*')
    .eq('household_id', householdId)
    .order('created_at', { ascending: false })

  if (error) return { error: error.message, recipes: [] }

  return { recipes: recipes ?? [] }
}

export async function getRecipe(recipeId: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: recipe, error } = await admin
    .from('recipes')
    .select('*')
    .eq('id', recipeId)
    .single()

  if (error || !recipe) return { error: 'Recipe not found' }

  // Verify caller belongs to same household
  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', recipe.household_id)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  return { recipe }
}

export async function createRecipe(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const title = formData.get('title') as string
  const description = formData.get('description') as string | null
  const ingredientsRaw = formData.get('ingredients') as string | null
  const instructionsRaw = formData.get('instructions') as string | null
  const imageUrl = formData.get('image_url') as string | null
  const source = (formData.get('source') as string) || 'manual'
  const tagsRaw = formData.get('tags') as string | null
  const sourceUrlRaw = formData.get('source_url')

  if (!title?.trim()) return { error: 'Title is required' }

  // The page a recipe was imported from (link import). Only an http(s) link is
  // stored, because the recipe page offers it as a link to open.
  let sourceUrl: string | null = null
  if (typeof sourceUrlRaw === 'string' && sourceUrlRaw.trim() !== '') {
    if (!isStorableSourceUrl(sourceUrlRaw.trim())) return { error: 'The source link is not a valid web address' }
    sourceUrl = sourceUrlRaw.trim()
  }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  // Validate ingredients JSON
  let ingredients: RecipeIngredient[] = []
  if (ingredientsRaw) {
    let parsed: unknown
    try { parsed = JSON.parse(ingredientsRaw) } catch { return { error: 'Ingredients is not valid JSON' } }
    const result = validateIngredients(parsed)
    if (!result.valid) return { error: result.error }
    ingredients = result.data
  }

  // Validate instructions JSON
  let instructions: string[] = []
  if (instructionsRaw) {
    let parsed: unknown
    try { parsed = JSON.parse(instructionsRaw) } catch { return { error: 'Instructions is not valid JSON' } }
    const result = validateInstructions(parsed)
    if (!result.valid) return { error: result.error }
    instructions = result.data
  }

  // Parse tags
  const tags = tagsRaw
    ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean)
    : []

  const row = {
    household_id: householdId,
    title: title.trim(),
    description: description?.trim() || null,
    ingredients: ingredients as unknown as import('@/types/database').Json,
    instructions: instructions as unknown as import('@/types/database').Json,
    image_url: imageUrl?.trim() || null,
    source,
    tags,
  }

  let { data: recipe, error } = await admin
    .from('recipes')
    .insert(sourceUrl ? { ...row, source_url: sourceUrl } : row)
    .select()
    .single()

  // Until migration 00045 is applied the column is missing: save the recipe
  // without its source link rather than failing the import.
  if (sourceUrl && isMissingSourceUrlColumn(error)) {
    ;({ data: recipe, error } = await admin.from('recipes').insert(row).select().single())
  }

  if (error) return { error: error.message }

  revalidatePath('/meals')
  return { success: true, recipe }
}

export async function updateRecipe(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const recipeId = formData.get('recipeId') as string
  const title = formData.get('title') as string
  const description = formData.get('description') as string | null
  const ingredientsRaw = formData.get('ingredients') as string | null
  const instructionsRaw = formData.get('instructions') as string | null
  const imageUrl = formData.get('image_url') as string | null
  const source = formData.get('source') as string | null
  const tagsRaw = formData.get('tags') as string | null

  if (!title?.trim()) return { error: 'Title is required' }

  const { data: existingRecipe } = await admin
    .from('recipes')
    .select('household_id')
    .eq('id', recipeId)
    .single()

  if (!existingRecipe) return { error: 'Recipe not found' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', existingRecipe.household_id)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  // Validate ingredients JSON
  let ingredients: RecipeIngredient[] = []
  if (ingredientsRaw) {
    let parsed: unknown
    try { parsed = JSON.parse(ingredientsRaw) } catch { return { error: 'Ingredients is not valid JSON' } }
    const result = validateIngredients(parsed)
    if (!result.valid) return { error: result.error }
    ingredients = result.data
  }

  // Validate instructions JSON
  let instructions: string[] = []
  if (instructionsRaw) {
    let parsed: unknown
    try { parsed = JSON.parse(instructionsRaw) } catch { return { error: 'Instructions is not valid JSON' } }
    const result = validateInstructions(parsed)
    if (!result.valid) return { error: result.error }
    instructions = result.data
  }

  const tags = tagsRaw
    ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean)
    : []

  const { data: recipe, error } = await admin
    .from('recipes')
    .update({
      title: title.trim(),
      description: description?.trim() || null,
      ingredients: ingredients as unknown as import('@/types/database').Json,
      instructions: instructions as unknown as import('@/types/database').Json,
      image_url: imageUrl?.trim() || null,
      ...(source ? { source } : {}),
      tags,
    })
    .eq('id', recipeId)
    .select()
    .single()

  if (error) return { error: error.message }

  revalidatePath('/meals')
  return { success: true, recipe }
}

export async function deleteRecipe(recipeId: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: existingRecipe } = await admin
    .from('recipes')
    .select('household_id')
    .eq('id', recipeId)
    .single()

  if (!existingRecipe) return { error: 'Recipe not found' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id, role')
    .eq('household_id', existingRecipe.household_id)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  if (callerMember.role !== 'admin') {
    return { error: 'Only admins can delete recipes' }
  }

  const { error } = await admin.from('recipes').delete().eq('id', recipeId)

  if (error) return { error: error.message }

  revalidatePath('/meals')
  return { success: true }
}

// ---------------------------------------------------------------------------
// Meal CRUD
// ---------------------------------------------------------------------------

export async function getMeals(householdId: string, startDate: string, endDate: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated', meals: [] }

  const admin = createAdminClient()

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household', meals: [] }

  const { data: meals, error } = await admin
    .from('meals')
    .select('*, recipe:recipes(id, title)')
    .eq('household_id', householdId)
    .gte('date', startDate)
    .lte('date', endDate)
    .order('date', { ascending: true })

  if (error) return { error: error.message, meals: [] }

  return { meals: meals ?? [] }
}

export async function upsertMeal(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const date = formData.get('date') as string
  const mealType = formData.get('mealType') as string
  const title = formData.get('title') as string
  const recipeId = formData.get('recipeId') as string | null

  if (!title?.trim()) return { error: 'Title is required' }
  if (!date) return { error: 'Date is required' }
  if (!mealType) return { error: 'Meal type is required' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  const { data: meal, error } = await admin
    .from('meals')
    .upsert(
      {
        household_id: householdId,
        date,
        meal_type: mealType,
        title: title.trim(),
        recipe_id: recipeId || null,
      },
      { onConflict: 'household_id,date,meal_type' }
    )
    .select()
    .single()

  if (error) return { error: error.message }

  revalidatePath('/meals')
  return { success: true, meal }
}

export async function deleteMeal(mealId: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: existingMeal } = await admin
    .from('meals')
    .select('household_id')
    .eq('id', mealId)
    .single()

  if (!existingMeal) return { error: 'Meal not found' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', existingMeal.household_id)
    .eq('user_id', user.id)
    .single()

  // Intentional: any household member can delete a meal slot (not just admins).
  // We use the admin client which bypasses RLS. The RLS DELETE policy is
  // admin-only, but meals are simple slot assignments — any member should be
  // able to clear their own meal slot. The membership check above is sufficient.
  if (!callerMember) return { error: 'You are not a member of this household' }

  const { error } = await admin.from('meals').delete().eq('id', mealId)

  if (error) return { error: error.message }

  revalidatePath('/meals')
  return { success: true }
}

// ---------------------------------------------------------------------------
// Grocery List Integration
// ---------------------------------------------------------------------------

export async function addRecipeToGroceryList(recipeId: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  // Fetch recipe
  const { data: recipe } = await admin
    .from('recipes')
    .select('*')
    .eq('id', recipeId)
    .single()

  if (!recipe) return { error: 'Recipe not found' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', recipe.household_id)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  const ingredients = recipe.ingredients as unknown as RecipeIngredient[]
  if (!Array.isArray(ingredients) || ingredients.length === 0) {
    return { success: true, itemsAdded: 0 }
  }

  const listId = await findOrCreateGroceryList(admin, recipe.household_id)

  // Fetch existing items
  const { data: existingItems } = await admin
    .from('list_items')
    .select('text')
    .eq('list_id', listId)

  const existingNormalized = new Set(
    (existingItems ?? []).map((i) => i.text.trim().toLowerCase())
  )

  // Get max sort_order
  const { data: sortData } = await admin
    .from('list_items')
    .select('sort_order')
    .eq('list_id', listId)
    .order('sort_order', { ascending: false })
    .limit(1)

  let nextOrder = sortData && sortData.length > 0 ? sortData[0].sort_order + 1 : 0

  const toInsert: { list_id: string; text: string; sort_order: number }[] = []

  for (const ing of ingredients) {
    const normalized = ing.item.trim().toLowerCase()
    const displayText = [ing.quantity, ing.unit, ing.item].filter(Boolean).join(' ').trim()

    if (existingNormalized.has(normalized) || existingNormalized.has(displayText.toLowerCase())) {
      continue
    }

    toInsert.push({ list_id: listId, text: displayText, sort_order: nextOrder })
    existingNormalized.add(normalized)
    nextOrder++
  }

  if (toInsert.length > 0) {
    const { error } = await admin.from('list_items').insert(toInsert)
    if (error) return { error: error.message }
  }

  revalidatePath('/lists')
  revalidatePath('/meals')
  return { success: true, itemsAdded: toInsert.length }
}

export async function addWeekToGroceryList(householdId: string, startDate: string, endDate: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  // Fetch meals with recipe_id in range
  const { data: meals } = await admin
    .from('meals')
    .select('recipe_id')
    .eq('household_id', householdId)
    .gte('date', startDate)
    .lte('date', endDate)
    .not('recipe_id', 'is', null)

  if (!meals || meals.length === 0) {
    return { success: true, itemsAdded: 0 }
  }

  // Count how many times each recipe appears in the week's meals so we can
  // multiply ingredient quantities by frequency (e.g. Pasta x3 → triple flour).
  const recipeFrequency = new Map<string, number>()
  for (const m of meals) {
    if (m.recipe_id) {
      recipeFrequency.set(m.recipe_id, (recipeFrequency.get(m.recipe_id) ?? 0) + 1)
    }
  }

  const recipeIds = [...recipeFrequency.keys()]

  // Fetch all referenced recipes
  const { data: recipes } = await admin
    .from('recipes')
    .select('id, ingredients')
    .in('id', recipeIds)

  if (!recipes || recipes.length === 0) {
    return { success: true, itemsAdded: 0 }
  }

  // Collect all ingredients from all recipes in the week
  // Group by normalized name + unit, summing quantities where possible
  // Key: "normalizedName|normalizedUnit"
  const groupMap = new Map<string, { quantity: string; unit: string; item: string }>()

  for (const recipe of recipes) {
    const ingredients = recipe.ingredients as unknown as RecipeIngredient[]
    if (!Array.isArray(ingredients)) continue
    const freq = recipeFrequency.get(recipe.id) ?? 1
    for (const ing of ingredients) {
      const normalizedName = ing.item.trim().toLowerCase()
      const normalizedUnit = ing.unit.trim().toLowerCase()
      const key = `${normalizedName}|${normalizedUnit}`
      const scaledQty = parseFloat(ing.quantity)
      const multipliedQty = !isNaN(scaledQty) ? scaledQty * freq : NaN
      const existing = groupMap.get(key)
      if (existing) {
        // Try to sum quantities
        const existingNum = parseFloat(existing.quantity)
        if (!isNaN(existingNum) && !isNaN(multipliedQty)) {
          existing.quantity = String(existingNum + multipliedQty)
        }
        // If parsing fails, keep existing quantity (don't aggregate)
      } else {
        groupMap.set(key, {
          quantity: !isNaN(multipliedQty) ? String(multipliedQty) : ing.quantity,
          unit: ing.unit,
          item: ing.item,
        })
      }
    }
  }

  // Flatten to the dedup map keyed by display text for insertion
  const aggregated = new Map<string, { quantity: string; unit: string; item: string }>()
  for (const entry of groupMap.values()) {
    const displayKey = [entry.quantity, entry.unit, entry.item].filter(Boolean).join(' ').trim().toLowerCase()
    if (!aggregated.has(displayKey)) {
      aggregated.set(displayKey, entry)
    }
  }

  if (aggregated.size === 0) {
    return { success: true, itemsAdded: 0 }
  }

  const listId = await findOrCreateGroceryList(admin, householdId)

  // Fetch existing items
  const { data: existingItems } = await admin
    .from('list_items')
    .select('text')
    .eq('list_id', listId)

  const existingNormalized = new Set(
    (existingItems ?? []).map((i) => i.text.trim().toLowerCase())
  )

  // Get max sort_order
  const { data: sortData } = await admin
    .from('list_items')
    .select('sort_order')
    .eq('list_id', listId)
    .order('sort_order', { ascending: false })
    .limit(1)

  let nextOrder = sortData && sortData.length > 0 ? sortData[0].sort_order + 1 : 0

  const toInsert: { list_id: string; text: string; sort_order: number }[] = []

  for (const [normalized, ing] of aggregated) {
    const displayText = [ing.quantity, ing.unit, ing.item].filter(Boolean).join(' ').trim()

    if (existingNormalized.has(normalized) || existingNormalized.has(displayText.toLowerCase())) {
      continue
    }

    toInsert.push({ list_id: listId, text: displayText, sort_order: nextOrder })
    existingNormalized.add(normalized)
    nextOrder++
  }

  if (toInsert.length > 0) {
    const { error } = await admin.from('list_items').insert(toInsert)
    if (error) return { error: error.message }
  }

  revalidatePath('/lists')
  revalidatePath('/meals')
  return { success: true, itemsAdded: toInsert.length }
}

// ---------------------------------------------------------------------------
// AI Rate Limiting
// ---------------------------------------------------------------------------
//
// The household-scoped daily counter that used to live here (20 AI calls/day,
// compare-and-swapped into households.settings) has moved to lib/usage.ts and
// become tier-aware. The compare-and-swap is the same idea — read, then UPDATE
// with a guard on what was read, retry on a zero-row result — generalised to
// per-category monthly windows and given an explicit `version` column, because
// matching on the counted value breaks once a row carries more than one counter.
//
// Two things changed in substance, both deliberate:
//   * The window is a calendar month per limit category, not one shared day.
//   * The binding limit is a DOLLAR BUDGET, not a call count. A 16k-token meal
//     plan bills up to ~$0.25, so 20 calls/day was worth up to ~$150/month of
//     provider spend against a $7.99 plan. See lib/billing/tiers.ts.

// ---------------------------------------------------------------------------
// Recipe Photo Extraction
// ---------------------------------------------------------------------------

export async function extractRecipeFromPhoto(
  base64: string,
  mimeType: string,
  householdId: string
): Promise<{ recipe?: ExtractedRecipe; error?: string }> {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  try {
    const metered = await meteredAiCall(
      householdId,
      'ai_recipe_image',
      callerMember.id,
      () => extractRecipeFromImage(base64, mimeType)
    )
    if ('error' in metered) return { error: metered.error.message }

    const recipe = metered.value
    if (recipe.error) return { error: recipe.error }
    return { recipe }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

// ---------------------------------------------------------------------------
// Recipe Image Upload
// ---------------------------------------------------------------------------

export async function uploadRecipeImage(
  householdId: string,
  recipeId: string,
  base64: string,
  mimeType: string
): Promise<{ imageUrl?: string; error?: string }> {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  // Determine file extension from mime type
  const extMap: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
  }
  const ext = extMap[mimeType] || 'jpg'
  const filePath = `recipes/${householdId}/${recipeId}.${ext}`

  // Decode base64 to buffer
  const buffer = Buffer.from(base64, 'base64')

  // Upload to Supabase Storage
  const { error: uploadError } = await admin.storage
    .from('media')
    .upload(filePath, buffer, {
      contentType: mimeType,
      upsert: true,
    })

  if (uploadError) return { error: uploadError.message }

  // Get public URL
  const { data: urlData } = admin.storage
    .from('media')
    .getPublicUrl(filePath)

  const imageUrl = urlData.publicUrl

  // Update recipe record
  const { error: updateError } = await admin
    .from('recipes')
    .update({ image_url: imageUrl })
    .eq('id', recipeId)

  if (updateError) return { error: updateError.message }

  revalidatePath('/meals')
  return { imageUrl }
}

// ---------------------------------------------------------------------------
// AI Recipe Parsing (Paste Recipe)
// ---------------------------------------------------------------------------

export async function parseRecipeText(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const text = formData.get('text') as string

  if (!text?.trim()) return { error: 'Recipe text is required' }
  if (text.length > 50000) return { error: 'Recipe text is too long. Please paste a shorter excerpt (max 50,000 characters).' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  try {
    const metered = await meteredAiCall(householdId, 'ai_recipe', callerMember.id, () =>
      parseRecipeFromText(text.trim())
    )
    if ('error' in metered) return { error: metered.error.message }
    const recipe = metered.value
    return { recipe, remaining: metered.remaining }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

// ---------------------------------------------------------------------------
// AI Recipe Generation
// ---------------------------------------------------------------------------

export async function generateAIRecipe(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const prompt = formData.get('prompt') as string
  const cuisine = formData.get('cuisine') as string | null
  const dietaryRestrictionsRaw = formData.get('dietaryRestrictions') as string | null

  if (!prompt?.trim()) return { error: 'Prompt is required' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  try {
    const dietaryRestrictions = dietaryRestrictionsRaw
      ? dietaryRestrictionsRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined

    const metered = await meteredAiCall(householdId, 'ai_recipe', callerMember.id, () =>
      generateRecipe(prompt.trim(), {
        cuisine: cuisine?.trim() || undefined,
        dietaryRestrictions,
      })
    )
    if ('error' in metered) return { error: metered.error.message }

    return { recipe: metered.value, remaining: metered.remaining }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

export async function saveAIRecipe(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const recipeJson = formData.get('recipeJson') as string

  if (!recipeJson) return { error: 'Recipe data is required' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  let parsed: GeneratedRecipe
  try {
    parsed = JSON.parse(recipeJson) as GeneratedRecipe
  } catch {
    return { error: 'Invalid recipe JSON' }
  }

  // Validate ingredients and instructions using existing helpers
  const ingResult = validateIngredients(parsed.ingredients)
  if (!ingResult.valid) return { error: ingResult.error }

  const insResult = validateInstructions(parsed.instructions)
  if (!insResult.valid) return { error: insResult.error }

  const { data: recipe, error } = await admin
    .from('recipes')
    .insert({
      household_id: householdId,
      title: parsed.title.trim(),
      description: parsed.description?.trim() || null,
      ingredients: ingResult.data as unknown as Json,
      instructions: insResult.data as unknown as Json,
      source: 'ai_generated',
      tags: parsed.tags ?? [],
    })
    .select()
    .single()

  if (error) return { error: error.message }

  revalidatePath('/meals')
  return { recipe }
}

// ---------------------------------------------------------------------------
// AI Meal Plan Generation
// ---------------------------------------------------------------------------

export async function generateAIMealPlan(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const weekStart = formData.get('weekStart') as string

  if (!weekStart) return { error: 'Week start date is required' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  // Fetch household settings for meal preferences
  const { data: household } = await admin
    .from('households')
    .select('settings')
    .eq('id', householdId)
    .single()

  const settings = (household?.settings ?? {}) as Record<string, unknown>
  const preferences: MealPreferences = (settings.meal_preferences as MealPreferences) ?? {
    dietary_restrictions: [],
    cuisine_preferences: [],
    family_size: 4,
    budget: 'moderate',
  }

  // Fetch existing recipes (title + tags only, for context)
  const { data: existingRecipes } = await admin
    .from('recipes')
    .select('id, title, tags')
    .eq('household_id', householdId)

  const recipesForContext = (existingRecipes ?? []).map((r) => ({
    title: r.title,
    tags: r.tags ?? [],
  }))

  try {
    const metered = await meteredAiCall(householdId, 'ai_meal_plan', callerMember.id, () =>
      generateMealPlan(preferences, recipesForContext, weekStart)
    )
    if ('error' in metered) return { error: metered.error.message }
    const plan = metered.value

    // Match generated meals against existing recipes by title
    const recipeTitleMap = new Map<string, string>(
      (existingRecipes ?? []).map((r) => [r.title.toLowerCase(), r.id as string])
    )

    for (const day of plan.days) {
      for (const meal of day.meals) {
        if (meal.isExisting) {
          const matchedId = recipeTitleMap.get(meal.title.toLowerCase())
          if (matchedId) {
            meal.recipeId = matchedId
          }
        }
      }
    }

    return { plan, remaining: metered.remaining }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

export async function acceptMealPlan(planJson: string, householdId: string) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  let plan: GeneratedMealPlan
  try {
    plan = JSON.parse(planJson) as GeneratedMealPlan
  } catch {
    return { error: 'Invalid plan JSON' }
  }

  let mealsCreated = 0
  let recipesCreated = 0

  // `meal.recipeId` arrives inside the client-supplied plan JSON. Writing it
  // into meals.recipe_id unchecked lets a caller point at another household's
  // recipe and read its contents back through the meals -> recipes join.
  // Resolve the referenced ids against this household's recipes up front.
  const referencedRecipeIds = Array.from(
    new Set(
      (plan.days ?? []).flatMap((day) =>
        (day.meals ?? [])
          .filter((m) => m.isExisting && m.recipeId)
          .map((m) => m.recipeId as string)
      )
    )
  )

  const allowedRecipeIds = new Set<string>()
  if (referencedRecipeIds.length > 0) {
    const { data: ownRecipes } = await admin
      .from('recipes')
      .select('id')
      .eq('household_id', householdId)
      .in('id', referencedRecipeIds)
    for (const r of ownRecipes ?? []) allowedRecipeIds.add(r.id as string)
  }

  for (const day of plan.days) {
    for (const meal of day.meals) {
      let recipeId: string | null = null

      if (meal.isExisting && meal.recipeId) {
        // Foreign or stale id: keep the meal (it still has a title) but drop
        // the link rather than persisting a cross-household reference.
        recipeId = allowedRecipeIds.has(meal.recipeId) ? meal.recipeId : null
      } else if (!meal.isExisting && meal.recipe) {
        // Insert new recipe
        const { data: newRecipe, error: recipeError } = await admin
          .from('recipes')
          .insert({
            household_id: householdId,
            title: meal.recipe.title.trim(),
            description: meal.recipe.description?.trim() || null,
            ingredients: meal.recipe.ingredients as unknown as Json,
            instructions: meal.recipe.instructions as unknown as Json,
            source: 'ai_generated',
            tags: meal.recipe.tags ?? [],
          })
          .select('id')
          .single()

        if (recipeError || !newRecipe) continue
        recipeId = newRecipe.id
        recipesCreated++
      }

      // Upsert meal
      const { error: mealError } = await admin
        .from('meals')
        .upsert(
          {
            household_id: householdId,
            date: day.date,
            meal_type: meal.mealType,
            title: meal.title,
            recipe_id: recipeId,
          },
          { onConflict: 'household_id,date,meal_type' }
        )

      if (!mealError) mealsCreated++
    }
  }

  revalidatePath('/meals')
  return { success: true, mealsCreated, recipesCreated }
}

export async function regenerateMealSlot(formData: FormData) {
  const user = await getAuthUser()
  if (!user) return { error: 'Not authenticated' }

  const admin = createAdminClient()

  const householdId = formData.get('householdId') as string
  const mealType = formData.get('mealType') as string
  const date = formData.get('date') as string
  const context = formData.get('context') as string | null

  if (!mealType || !date) return { error: 'Meal type and date are required' }

  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()

  if (!callerMember) return { error: 'You are not a member of this household' }

  try {
    const prompt = `Generate a ${mealType} recipe for ${date}.${context ? ` Context: ${context}` : ''}`
    const metered = await meteredAiCall(householdId, 'ai_recipe', callerMember.id, () =>
      generateRecipe(prompt)
    )
    if ('error' in metered) return { error: metered.error.message }
    const recipe = metered.value

    const slot: GeneratedMealSlot = {
      mealType: mealType as GeneratedMealSlot['mealType'],
      title: recipe.title,
      isExisting: false,
      recipe,
    }

    return { slot, remaining: metered.remaining }
  } catch (e) {
    return { error: (e as Error).message }
  }
}
