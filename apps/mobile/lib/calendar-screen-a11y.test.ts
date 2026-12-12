import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// There is no React renderer in this repo, so this reads the screen source.
const src = readFileSync(join(import.meta.dirname, '..', 'app', '(tabs)', 'calendar', 'index.tsx'), 'utf8')

describe('Calendar screen accessibility', () => {
  it('the root View is not one accessibility element', () => {
    // An `accessible` root groups the whole screen into a single VoiceOver
    // element, so the chips, view tabs and buttons could not be reached.
    const root = src.match(/<View style=\{styles\.container\}[^>]*>/)
    expect(root, 'root View not found').not.toBeNull()
    expect(root![0]).not.toMatch(/\baccessible\b/)
    expect(root![0]).not.toMatch(/accessibilityLabel/)
  })

  it('keeps the member filter in memory only', () => {
    expect(src).not.toMatch(/lib\/db\/kv|calendar-filter-state|KV_KEYS/)
  })
})
