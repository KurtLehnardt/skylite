import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Regression: the AI photo scan used to store source 'photo_scan', which the
 * recipes.source check constraint rejects, so saving a scanned recipe failed.
 * Every source the recipe form or review screen can store must be allowed there.
 */
const migration = readFileSync(
  join(__dirname, '..', '..', '..', '..', 'supabase', 'migrations', '00006_meals_recipes.sql'),
  'utf8'
)
const allowed = (() => {
  const m = migration.match(/source text not null default 'manual' check \(source in \(([^)]*)\)\)/)
  expect(m).not.toBeNull()
  return Array.from(m![1].matchAll(/'([^']+)'/g)).map((x) => x[1])
})()

const form = readFileSync(join(__dirname, '..', 'components', 'meals', 'recipe-form.tsx'), 'utf8')
const review = readFileSync(join(__dirname, '..', 'components', 'meals', 'recipe-ocr-review.tsx'), 'utf8')

describe('recipe source values', () => {
  it('the constraint allows manual, ai_generated and imported only', () => {
    expect(allowed).toEqual(['manual', 'ai_generated', 'imported'])
  })

  it('no later migration changes the recipes.source constraint', () => {
    // If this fails, update the allowed list above and the sources the code stores.
    const dir = join(__dirname, '..', '..', '..', '..', 'supabase', 'migrations')
    for (const f of readdirSync(dir).filter((n: string) => n.endsWith('.sql') && n > '00006')) {
      const sql = readFileSync(join(dir, f), 'utf8')
      // source(?!_url): the recipes.source column, not source_url (00045 adds that one with its own CHECK).
      expect(/recipes[\s\S]{0,200}source(?!_url)[\s\S]{0,60}check/i.test(sql)).toBe(false)
    }
  })

  it('recipe-form stores only allowed sources and never photo_scan', () => {
    const literals = Array.from(form.matchAll(/setSource\('([^']+)'\)|useState<string>\([^)]*'([a-z_]+)'/g))
      .flatMap((m) => [m[1], m[2]])
      .filter(Boolean)
    expect(literals.length).toBeGreaterThan(0)
    for (const l of literals) expect(allowed).toContain(l)
    expect(form).not.toContain('photo_scan')
    // The AI photo scan result is saved as imported.
    expect(form).toMatch(/setScanKind\('ai'\)\s*\n\s*setSource\('imported'\)/)
  })

  it('the OCR review saves through buildCreateRecipeFormData (source imported)', () => {
    expect(review).toContain('buildCreateRecipeFormData')
    expect(review).not.toMatch(/fd\.set\('source'/)
    expect(review).not.toContain('photo_scan')
  })
})
