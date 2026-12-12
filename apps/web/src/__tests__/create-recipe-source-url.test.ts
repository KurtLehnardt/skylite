import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * createRecipe and recipes.source_url (migration 00045). Until that migration
 * is applied, PostgREST rejects the column with PGRST204 naming source_url; the
 * action must then save the recipe without the link, and must NOT retry for
 * any other error.
 */

const mockGetUser = vi.fn()
const memberSingle = vi.fn()
const recipeSingle = vi.fn()
const insert = vi.fn()

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(() => Promise.resolve({ auth: { getUser: mockGetUser } })),
}))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn((table: string) => {
      if (table === 'members') {
        const chain: Record<string, unknown> = {}
        chain.select = vi.fn(() => chain)
        chain.eq = vi.fn(() => chain)
        chain.single = memberSingle
        return chain
      }
      const chain: Record<string, unknown> = {}
      chain.insert = vi.fn((row: unknown) => {
        insert(row)
        return chain
      })
      chain.select = vi.fn(() => chain)
      chain.single = recipeSingle
      return chain
    }),
  })),
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/ai', () => ({}))
vi.mock('@/lib/usage', () => ({ meteredAiCall: vi.fn() }))

import { createRecipe } from '@/app/(dashboard)/meals/actions'

function form(sourceUrl?: string) {
  const fd = new FormData()
  fd.set('householdId', 'h1')
  fd.set('title', 'Bread')
  fd.set('ingredients', JSON.stringify([{ item: 'flour', quantity: '1', unit: 'cups' }]))
  fd.set('instructions', JSON.stringify(['Bake.']))
  fd.set('source', 'imported')
  if (sourceUrl !== undefined) fd.set('source_url', sourceUrl)
  return fd
}

const MISSING_COLUMN = { code: 'PGRST204', message: "Could not find the 'source_url' column of 'recipes' in the schema cache" }

beforeEach(() => {
  mockGetUser.mockReset().mockResolvedValue({ data: { user: { id: 'u1' } } })
  memberSingle.mockReset().mockResolvedValue({ data: { id: 'm1' } })
  recipeSingle.mockReset()
  insert.mockReset()
})

describe('createRecipe with a source link', () => {
  it('stores source_url when the column exists', async () => {
    recipeSingle.mockResolvedValueOnce({ data: { id: 'r1' }, error: null })
    expect(await createRecipe(form('https://example.com/bread'))).toMatchObject({ success: true, recipe: { id: 'r1' } })
    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert.mock.calls[0][0]).toMatchObject({ source_url: 'https://example.com/bread', source: 'imported' })
  })

  it('retries once without source_url when the column is missing (PGRST204 naming source_url)', async () => {
    recipeSingle.mockResolvedValueOnce({ data: null, error: MISSING_COLUMN }).mockResolvedValueOnce({ data: { id: 'r2' }, error: null })
    expect(await createRecipe(form('https://example.com/bread'))).toMatchObject({ success: true, recipe: { id: 'r2' } })
    expect(insert).toHaveBeenCalledTimes(2)
    expect(insert.mock.calls[0][0]).toHaveProperty('source_url', 'https://example.com/bread')
    expect(insert.mock.calls[1][0]).not.toHaveProperty('source_url')
    expect(insert.mock.calls[1][0]).toMatchObject({ title: 'Bread', source: 'imported' })
  })

  it('also retries on Postgres 42703 naming source_url', async () => {
    recipeSingle
      .mockResolvedValueOnce({ data: null, error: { code: '42703', message: 'column "source_url" of relation "recipes" does not exist' } })
      .mockResolvedValueOnce({ data: { id: 'r3' }, error: null })
    expect(await createRecipe(form('https://example.com/bread'))).toMatchObject({ success: true })
    expect(insert).toHaveBeenCalledTimes(2)
  })

  it('does not retry for any other error, and returns it', async () => {
    recipeSingle.mockResolvedValueOnce({ data: null, error: { code: 'PGRST204', message: "Could not find the 'other' column" } })
    expect(await createRecipe(form('https://example.com/bread'))).toEqual({ error: "Could not find the 'other' column" })
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it('does not retry when no source link was sent', async () => {
    recipeSingle.mockResolvedValueOnce({ data: null, error: MISSING_COLUMN })
    expect(await createRecipe(form())).toMatchObject({ error: MISSING_COLUMN.message })
    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert.mock.calls[0][0]).not.toHaveProperty('source_url')
  })

  it('refuses a source link that is not an http(s) address, before inserting', async () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'https://user@example.com/']) {
      expect(await createRecipe(form(bad))).toEqual({ error: 'The source link is not a valid web address' })
    }
    expect(insert).not.toHaveBeenCalled()
  })
})
