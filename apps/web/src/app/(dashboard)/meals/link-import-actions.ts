'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { importRecipeFromUrl, linkImportLimiter, type LinkImportResult } from '@/lib/recipe-link-import'
import { MAX_URL_CHARS } from '@/lib/recipe-link-fetch'
import { checkRecipeLinkForFetch, PINTEREST_GUIDANCE_WEB } from '@/lib/recipe-link-guard'

/**
 * Imports a recipe from a pasted web page link. The server downloads the page
 * the user chose (SSRF-safe, see lib/recipe-link-fetch.ts) and returns the
 * recipe for review; nothing is saved here.
 */
export async function importRecipeFromLink(formData: FormData): Promise<LinkImportResult> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: 'not_authenticated', message: 'Not authenticated' }

  const householdId = formData.get('householdId')
  const url = formData.get('url')
  if (typeof householdId !== 'string' || householdId === '') {
    return { ok: false, error: 'not_member', message: 'You are not a member of this household' }
  }

  const admin = createAdminClient()
  const { data: callerMember } = await admin
    .from('members')
    .select('id')
    .eq('household_id', householdId)
    .eq('user_id', user.id)
    .single()
  if (!callerMember) return { ok: false, error: 'not_member', message: 'You are not a member of this household' }

  if (typeof url !== 'string' || url.trim() === '') return { ok: false, error: 'invalid', message: 'Enter a web address.' }
  if (url.length > MAX_URL_CHARS) return { ok: false, error: 'invalid', message: 'That web address is too long.' }

  // "www.example.com/bread" with no scheme is read as https; any other scheme is checked (and refused) by the guard.
  const trimmed = url.trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`

  // A link the guard refuses (Pinterest, http, an IP address, a local name, an
  // odd port) is answered without any network use, so it does not use up a
  // rate-limit slot. The fetch runs the same check again on every hop.
  const check = checkRecipeLinkForFetch(withScheme)
  if (!check.ok) {
    if (check.reason === 'pinterest') {
      return { ok: false, error: 'pinterest', message: PINTEREST_GUIDANCE_WEB.message, alternativeLabel: PINTEREST_GUIDANCE_WEB.alternativeLabel }
    }
    return { ok: false, error: 'invalid', message: check.message }
  }

  const allowed = linkImportLimiter.take(user.id)
  if (!allowed.ok) {
    const minutes = Math.ceil(allowed.retryAfterMs / 60_000)
    return {
      ok: false,
      error: 'rate_limited',
      message: `Too many link imports. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    }
  }

  try {
    return await importRecipeFromUrl(withScheme)
  } catch {
    // importRecipeFromUrl never throws; this keeps any surprise out of the response.
    return { ok: false, error: 'unavailable', message: 'That page could not be loaded.' }
  }
}
