import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type https from 'node:https'
import type { ClientRequest } from 'node:http'
import { HOME_PAGE_MESSAGE } from '@skylite/shared'
import { draftToFormRecipe, importRecipeFromUrl, recipeFromPage, toFormIngredient } from '@/lib/recipe-link-import'
import { PINTEREST_GUIDANCE_WEB } from '@/lib/recipe-link-guard'
import { isStorableSourceUrl, sourceUrlHost } from '@/lib/recipe-source-url'
import type { RequestFn, Resolver } from '@/lib/recipe-link-fetch'

/** The same page fixtures the shared parser (and so the iPad) is tested with. */
const FIXTURES = join(__dirname, '..', '..', '..', '..', 'packages', 'shared', 'src', '__tests__', 'fixtures', 'web')
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8')

describe('recipeFromPage: parser fixtures', () => {
  it('reads a JSON-LD recipe page with every field the form has', () => {
    const r = recipeFromPage(fixture('allrecipes.html'), 'https://allrecipes-like.test/recipe/1/cookies/')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.recipe.title).toBe('Easy Chocolate Chip Cookies')
    expect(r.recipe.description).toContain('crisp at the edges & chewy')
    expect(r.recipe.description).toContain('Servings: 24')
    expect(r.recipe.description).toContain('Prep: 15 min')
    expect(r.recipe.description).toContain('Cook: 10 min')
    expect(r.recipe.ingredients).toHaveLength(10)
    expect(r.recipe.ingredients[0]).toEqual({ quantity: '1', unit: 'cups', item: 'butter, softened' })
    expect(r.recipe.instructions).toHaveLength(4)
    expect(r.recipe.instructions[0]).toMatch(/^Preheat the oven/)
    expect(r.recipe.tags).toContain('Dessert')
    expect(r.recipe.sourceUrl).toBe('https://allrecipes-like.test/recipe/1/cookies/')
    expect(r.notice).toBeNull()
  })

  it.each(['bbc.html', 'nyt.html', 'tasty.html', 'wprm.html', 'yoast-graph.html', 'microdata.html', 'jsonld-messy.html'])(
    'reads %s with a title, ingredients and steps',
    (name) => {
      const r = recipeFromPage(fixture(name), `https://site.test/recipes/${name}`)
      expect(r.ok, name).toBe(true)
      if (!r.ok) return
      expect(r.recipe.title.length).toBeGreaterThan(0)
      expect(r.recipe.ingredients.length).toBeGreaterThan(0)
      expect(r.recipe.instructions.length).toBeGreaterThan(0)
      for (const i of r.recipe.ingredients) expect(typeof i.item).toBe('string')
    },
  )

  it('falls back to the page text when there is no structured data', () => {
    const r = recipeFromPage(fixture('blog-text.html'), 'https://blog.test/2024/soup/')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.recipe.ingredients.length).toBeGreaterThan(0)
    expect(r.warnings.join(' ')).toMatch(/page text/)
  })

  it('a site front page with no recipe returns the home page message and the host', () => {
    const r = recipeFromPage(fixture('blog-homepage.html'), 'https://example-kitchen.test/')
    expect(r).toEqual({ ok: false, error: 'home_page', message: HOME_PAGE_MESSAGE, destination: 'example-kitchen.test' })
  })

  it('a front page that really holds one recipe is kept with the home page note', () => {
    const r = recipeFromPage(fixture('allrecipes.html'), 'https://allrecipes-like.test/')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.notice).toMatch(/home page of allrecipes-like\.test/)
  })

  it('a page with no recipe says so', () => {
    expect(recipeFromPage(fixture('not-recipe.html'), 'https://site.test/about-us')).toMatchObject({ ok: false })
  })
})

describe('mapping to the web form', () => {
  it('keeps a unit the form does not list inside the item', () => {
    expect(toFormIngredient('1 bunch cilantro')).toEqual({ quantity: '1', unit: '', item: 'bunch cilantro' })
    expect(toFormIngredient('2 tablespoons olive oil')).toEqual({ quantity: '2', unit: 'tbsp', item: 'olive oil' })
    expect(toFormIngredient('salt to taste')).toEqual({ quantity: '', unit: '', item: 'salt to taste' })
  })

  it('never pre-selects a dietary tag and drops a source link that is not http(s)', () => {
    const r = draftToFormRecipe({
      title: 'Salad',
      description: '',
      ingredients: ['1 cup lettuce'],
      steps: ['Toss.'],
      keywords: ['vegan', 'vegetarian'],
      category: [],
      cuisine: [],
      sourceUrl: 'javascript:alert(1)',
      source: 'json-ld',
      warnings: [],
      truncated: false,
    })
    expect(r.tags).not.toContain('Vegan')
    expect(r.tags).not.toContain('Vegetarian')
    expect(r.sourceUrl).toBeNull()
  })

  it('source link rule', () => {
    expect(isStorableSourceUrl('https://example.com/a?b=1')).toBe(true)
    expect(isStorableSourceUrl('javascript:alert(1)')).toBe(false)
    expect(isStorableSourceUrl('https://user@example.com/')).toBe(false)
    expect(isStorableSourceUrl('https://example.com/a b')).toBe(false)
    expect(isStorableSourceUrl(`https://example.com/${'a'.repeat(2100)}`)).toBe(false)
    expect(sourceUrlHost('https://www.example.com/x')).toBe('www.example.com')
    expect(sourceUrlHost('data:text/html,hi')).toBeNull()
  })
})

describe('importRecipeFromUrl end to end (fake DNS and request)', () => {
  const resolve: Resolver = async () => [{ address: '93.184.215.14', family: 4 }]
  const request = ((opts: https.RequestOptions) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => unknown }
    req.destroy = () => req
    req.end = () =>
      setImmediate(() => {
        const res = new PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> }
        res.statusCode = 200
        res.headers = { 'content-type': 'text/html; charset=utf-8' }
        req.emit('response', res)
        res.end(opts.path === '/' ? fixture('blog-homepage.html') : fixture('allrecipes.html'))
      })
    return req as unknown as ClientRequest
  }) as RequestFn

  it('imports a recipe page', async () => {
    const r = await importRecipeFromUrl('https://allrecipes-like.test/recipe/1/', { resolve, request })
    expect(r).toMatchObject({ ok: true, recipe: { title: 'Easy Chocolate Chip Cookies', sourceUrl: 'https://allrecipes-like.test/recipe/1/' } })
  })

  it('returns the home page outcome for a front page', async () => {
    expect(await importRecipeFromUrl('https://example-kitchen.test/', { resolve, request })).toMatchObject({ ok: false, error: 'home_page' })
  })

  it('returns the Pinterest guidance with the photo alternative', async () => {
    expect(await importRecipeFromUrl('https://www.pinterest.com/pin/123/', { resolve, request })).toEqual({
      ok: false,
      error: 'pinterest',
      message: PINTEREST_GUIDANCE_WEB.message,
      alternativeLabel: 'Import from a photo',
    })
  })
})
