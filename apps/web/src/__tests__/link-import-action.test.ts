import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * The link import server action: auth is required, the caller must belong to
 * the household, and each user is rate limited. The page download itself is
 * mocked here (it has its own tests in recipe-link-fetch.test.ts).
 */

const mockGetUser = vi.fn()
const mockSingle = vi.fn()
const mockImport = vi.fn()

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(() => Promise.resolve({ auth: { getUser: mockGetUser } })),
}))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => {
    const chain: Record<string, unknown> = {}
    chain.select = vi.fn(() => chain)
    chain.eq = vi.fn(() => chain)
    chain.single = mockSingle
    return { from: vi.fn(() => chain) }
  }),
}))

vi.mock('@/lib/recipe-link-import', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/recipe-link-import')>()
  return { ...actual, importRecipeFromUrl: (...args: unknown[]) => mockImport(...args) }
})

import { importRecipeFromLink } from '@/app/(dashboard)/meals/link-import-actions'
import { linkImportLimiter } from '@/lib/recipe-link-import'

function form(url = 'https://example.com/bread', householdId = 'h1') {
  const fd = new FormData()
  fd.set('householdId', householdId)
  fd.set('url', url)
  return fd
}

const OK = { ok: true, recipe: { title: 'Bread', description: '', ingredients: [], instructions: [], tags: [], sourceUrl: 'https://example.com/bread' }, notice: null, warnings: [] }

beforeEach(() => {
  linkImportLimiter.reset()
  mockGetUser.mockReset()
  mockSingle.mockReset()
  mockImport.mockReset()
  mockImport.mockResolvedValue(OK)
})

describe('importRecipeFromLink server action', () => {
  it('requires a signed-in user and fetches nothing otherwise', async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } })
    expect(await importRecipeFromLink(form())).toMatchObject({ ok: false, error: 'not_authenticated' })
    expect(mockImport).not.toHaveBeenCalled()
  })

  it('requires household membership and fetches nothing otherwise', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    mockSingle.mockResolvedValue({ data: null })
    expect(await importRecipeFromLink(form())).toMatchObject({ ok: false, error: 'not_member' })
    expect(await importRecipeFromLink(form('https://example.com/', ''))).toMatchObject({ ok: false, error: 'not_member' })
    expect(mockImport).not.toHaveBeenCalled()
  })

  it('imports for a member and passes the trimmed link on', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    mockSingle.mockResolvedValue({ data: { id: 'm1' } })
    expect(await importRecipeFromLink(form('  https://example.com/bread  '))).toEqual(OK)
    expect(mockImport).toHaveBeenCalledWith('https://example.com/bread')
  })

  it('reads a link without a scheme as https and leaves other schemes to the guard', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u4' } } })
    mockSingle.mockResolvedValue({ data: { id: 'm1' } })
    await importRecipeFromLink(form('www.example.com/bread'))
    expect(mockImport).toHaveBeenLastCalledWith('https://www.example.com/bread')
    expect(await importRecipeFromLink(form('http://example.com/bread'))).toMatchObject({ ok: false, error: 'invalid' })
    expect(mockImport).toHaveBeenCalledTimes(1)
  })

  it('answers a link the guard refuses without fetching and without using a rate-limit slot', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u5' } } })
    mockSingle.mockResolvedValue({ data: { id: 'm1' } })
    for (let i = 0; i < 10; i++) {
      expect(await importRecipeFromLink(form('https://127.0.0.1/a'))).toMatchObject({ ok: false, error: 'invalid' })
      expect(await importRecipeFromLink(form('https://example.com:8443/a'))).toMatchObject({ ok: false, error: 'invalid' })
    }
    expect(await importRecipeFromLink(form('https://pin.it/abc'))).toMatchObject({ ok: false, error: 'pinterest', alternativeLabel: 'Import from a photo' })
    expect(mockImport).not.toHaveBeenCalled()
    for (let i = 0; i < 5; i++) expect(await importRecipeFromLink(form()), `call ${i}`).toMatchObject({ ok: true })
    expect(await importRecipeFromLink(form())).toMatchObject({ ok: false, error: 'rate_limited' })
  })

  it('refuses an empty or over-long link before fetching', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    mockSingle.mockResolvedValue({ data: { id: 'm1' } })
    expect(await importRecipeFromLink(form(''))).toMatchObject({ ok: false, error: 'invalid' })
    expect(await importRecipeFromLink(form(`https://example.com/${'a'.repeat(3000)}`))).toMatchObject({ ok: false, error: 'invalid' })
    expect(mockImport).not.toHaveBeenCalled()
  })

  it('rate limits each user: 5 a minute, then refused without fetching; other users are unaffected', async () => {
    mockSingle.mockResolvedValue({ data: { id: 'm1' } })
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } })
    for (let i = 0; i < 5; i++) expect(await importRecipeFromLink(form()), `call ${i}`).toMatchObject({ ok: true })
    const sixth = await importRecipeFromLink(form())
    expect(sixth).toMatchObject({ ok: false, error: 'rate_limited' })
    expect(sixth.ok === false && sixth.message).toMatch(/Too many link imports/)
    expect(mockImport).toHaveBeenCalledTimes(5)

    mockGetUser.mockResolvedValue({ data: { user: { id: 'u2' } } })
    expect(await importRecipeFromLink(form())).toMatchObject({ ok: true })
  })

  it('does not leak an unexpected error', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u3' } } })
    mockSingle.mockResolvedValue({ data: { id: 'm1' } })
    mockImport.mockRejectedValue(new Error('ECONNREFUSED 10.0.0.1:443 /etc/secret'))
    const r = await importRecipeFromLink(form())
    expect(r).toMatchObject({ ok: false, error: 'unavailable' })
    expect(JSON.stringify(r)).not.toMatch(/ECONNREFUSED|10\.0\.0\.1|secret/)
  })
})

describe('rate limiter windows', () => {
  it('opens again after the window passes', async () => {
    const { createRateLimiter } = await import('@/lib/rate-limit')
    const l = createRateLimiter([{ limit: 2, windowMs: 1000 }])
    expect(l.take('a', 0).ok).toBe(true)
    expect(l.take('a', 10).ok).toBe(true)
    const refused = l.take('a', 20)
    expect(refused).toMatchObject({ ok: false })
    expect(refused.ok === false && refused.retryAfterMs).toBe(980)
    expect(l.take('a', 1001).ok).toBe(true)
  })

  it('applies the longer window too', async () => {
    const { createRateLimiter } = await import('@/lib/rate-limit')
    const l = createRateLimiter([{ limit: 5, windowMs: 60_000 }, { limit: 6, windowMs: 3_600_000 }])
    for (let i = 0; i < 5; i++) expect(l.take('a', i).ok).toBe(true)
    expect(l.take('a', 70_000).ok).toBe(true)
    expect(l.take('a', 140_000).ok).toBe(false)
  })
})
