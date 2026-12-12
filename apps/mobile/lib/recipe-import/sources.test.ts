import { describe, expect, it } from 'vitest'
import { IMPORT_FEATURES, IMPORT_SOURCES, pinterestIpadGuidance, visibleImportSources, withPhotoAvailability } from './sources'

describe('import sources', () => {
  it('shows paste, file, web and photo today', () => {
    expect(visibleImportSources().map((s) => s.id)).toEqual(['paste', 'file', 'web', 'photo'])
  })

  it('has every import source switched on', () => {
    expect(IMPORT_FEATURES.web).toBe(true)
    expect(IMPORT_FEATURES.photo).toBe(true)
  })

  it('keeps Pinterest out of the web entry label (pins get guidance, not a source)', () => {
    const web = IMPORT_SOURCES.find((s) => s.id === 'web')!
    expect(web.label).toBe('From a web page')
    expect(`${web.label} ${web.hint}`).not.toMatch(/pinterest/i)
  })

  it('shows an entry only while its flag is on, in menu order', () => {
    expect(visibleImportSources({ ...IMPORT_FEATURES, photo: false }).map((s) => s.id)).toEqual(['paste', 'file', 'web'])
    expect(visibleImportSources({ ...IMPORT_FEATURES, paste: false }).map((s) => s.id)).toEqual([
      'file',
      'web',
      'photo',
    ])
  })

  it('has a flag and a label for every entry', () => {
    for (const s of IMPORT_SOURCES) {
      expect(typeof IMPORT_FEATURES[s.id]).toBe('boolean')
      expect(s.label.length).toBeGreaterThan(0)
    }
  })

  it('offers Import from a photo for a Pinterest pin now that photo import is on', () => {
    const g = pinterestIpadGuidance()
    expect(g.alternative).toBe('photo')
    expect(g.alternativeLabel).toBe('Import from a photo')
  })

  it('offers Paste text for a Pinterest pin if photo import is switched off', () => {
    const g = pinterestIpadGuidance({ ...IMPORT_FEATURES, photo: false })
    expect(g.alternative).toBe('paste')
    expect(g.alternativeLabel).toBe('Paste text')
  })

  it('hides the photo entry and offers Paste text when the build cannot read a photo', () => {
    const features = withPhotoAvailability(false)
    expect(visibleImportSources(features).map((s) => s.id)).toEqual(['paste', 'file', 'web'])
    const g = pinterestIpadGuidance(features)
    expect(g.alternative).toBe('paste')
    expect(g.alternativeLabel).toBe('Paste text')
    expect(g.message).not.toMatch(/photo/i)
  })

  it('keeps the photo entry when the build can read a photo', () => {
    expect(withPhotoAvailability(true)).toEqual(IMPORT_FEATURES)
    expect(visibleImportSources(withPhotoAvailability(true)).map((s) => s.id)).toContain('photo')
  })

  it('never switches photo on when its own flag is off', () => {
    expect(withPhotoAvailability(true, { ...IMPORT_FEATURES, photo: false }).photo).toBe(false)
  })
})
