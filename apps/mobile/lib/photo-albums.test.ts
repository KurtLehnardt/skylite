import { describe, expect, it } from 'vitest'
import {
  MAX_ALBUM_TITLE_CHARS,
  PHOTOS_BACKUP_NOTE,
  PHOTOS_STAY_NOTE,
  albumGridLayout,
  GRID_BATCH_ROWS,
  GRID_INITIAL_ROWS,
  clampIndex,
  gridRowCount,
  gridRowLayout,
  indexAfterRemoval,
  photoAccessibilityLabel,
  photoCountLabel,
  photoDeleteMessage,
  photoGridLayout,
  planAlbumDelete,
  validateAlbumTitle,
  validateCaption,
} from './photo-albums'
import { MAX_CAPTION_CHARS } from './media'

describe('validateCaption', () => {
  it('trims, and blank clears', () => {
    expect(validateCaption('  Beach day  ')).toEqual({ ok: true, caption: 'Beach day' })
    expect(validateCaption('   ')).toEqual({ ok: true, caption: null })
  })
  it('allows exactly 500 characters and refuses 501', () => {
    expect(validateCaption('a'.repeat(MAX_CAPTION_CHARS)).ok).toBe(true)
    const r = validateCaption('a'.repeat(MAX_CAPTION_CHARS + 1))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('500')
  })
})

describe('validateAlbumTitle', () => {
  it('trims and collapses spaces', () => {
    expect(validateAlbumTitle('  Summer   2026 ')).toEqual({ ok: true, title: 'Summer 2026' })
  })
  it('refuses blank, too long and control characters', () => {
    expect(validateAlbumTitle('   ').ok).toBe(false)
    expect(validateAlbumTitle('x'.repeat(MAX_ALBUM_TITLE_CHARS + 1)).ok).toBe(false)
    expect(validateAlbumTitle('x'.repeat(MAX_ALBUM_TITLE_CHARS)).ok).toBe(true)
    expect(validateAlbumTitle('a\u0000b').ok).toBe(false)
  })
  it('refuses a duplicate name but lets an album keep its own', () => {
    expect(validateAlbumTitle('summer', ['Summer', 'Winter']).ok).toBe(false)
    expect(validateAlbumTitle('SUMMER', ['Summer', 'Winter'], 'Summer')).toEqual({ ok: true, title: 'SUMMER' })
  })
})

describe('planAlbumDelete', () => {
  it('asks only for a confirm when the album is empty', () => {
    const p = planAlbumDelete('Old', 0)
    expect(p.choices.map((c) => c.key)).toEqual(['cancel', 'confirm'])
  })
  it('offers keep or delete with the album photos, and says deleted photos are unrecoverable from a backup', () => {
    const p = planAlbumDelete('Trip', 12)
    expect(p.choices.map((c) => c.key)).toEqual(['cancel', 'keep', 'delete'])
    expect(p.choices.find((c) => c.key === 'delete')).toMatchObject({ destructive: true, label: expect.stringContaining('12 photos') })
    expect(p.choices.find((c) => c.key === 'keep')?.destructive).toBeFalsy()
    expect(p.message).toContain('All photos')
    expect(p.message).toContain('cannot be recovered from a backup')
  })
  it('says 1 photo in the singular', () => {
    expect(planAlbumDelete('A', 1).message).toContain('1 photo.')
  })
})

describe('copy and counts', () => {
  it('states the #175 requirements', () => {
    expect(PHOTOS_STAY_NOTE).toContain('stay on this iPad')
    expect(PHOTOS_BACKUP_NOTE).toContain('not include the photos')
    expect(PHOTOS_BACKUP_NOTE).toContain('Include photos')
    expect(PHOTOS_BACKUP_NOTE).toContain('30 days')
    expect(photoDeleteMessage(1).message).toContain('cannot be recovered from a backup')
    expect(photoDeleteMessage(3).title).toBe('Delete 3 photos?')
  })
  it('labels counts', () => {
    expect(photoCountLabel(0)).toBe('0 photos')
    expect(photoCountLabel(1)).toBe('1 photo')
    expect(photoCountLabel(2000)).toBe('2,000 photos')
  })
})

describe('grid layout', () => {
  it('fits square thumbnails without overflow', () => {
    for (const w of [320, 600, 744, 1024, 1366]) {
      const { columns, size } = photoGridLayout(w)
      expect((size + 4) * columns).toBeLessThanOrEqual(w)
      expect(size).toBeGreaterThanOrEqual(100)
    }
    expect(photoGridLayout(0).columns).toBe(1)
    expect(albumGridLayout(1000).columns).toBeGreaterThan(albumGridLayout(400).columns)
  })
  it('clamps swipe indexes', () => {
    expect(clampIndex(-3, 5)).toBe(0)
    expect(clampIndex(9, 5)).toBe(4)
    expect(clampIndex(2, 0)).toBe(0)
    expect(indexAfterRemoval(4, 5)).toBe(3)
    expect(indexAfterRemoval(1, 5)).toBe(1)
    expect(indexAfterRemoval(0, 1)).toBe(0)
  })
})

describe('grid row layout (getItemLayout counts rows)', () => {
  it('lays out 2,000 photos at 5 columns as 400 rows, offsets by row', () => {
    const { columns, size } = { columns: 5, size: 150 }
    const rowHeight = size + 4
    const rows = gridRowCount(2000, columns)
    expect(rows).toBe(400)
    expect(gridRowLayout(rowHeight, 0)).toEqual({ length: rowHeight, offset: 0, index: 0 })
    expect(gridRowLayout(rowHeight, 399)).toEqual({ length: rowHeight, offset: rowHeight * 399, index: 399 })
    // The last row ends exactly at the content height, and rows do not overlap.
    const last = gridRowLayout(rowHeight, rows - 1)
    expect(last.offset + last.length).toBe(rowHeight * rows)
    for (const r of [1, 7, 123, 398]) {
      expect(gridRowLayout(rowHeight, r).offset).toBe(gridRowLayout(rowHeight, r - 1).offset + rowHeight)
    }
  })
  it('counts partial rows and empty lists', () => {
    expect(gridRowCount(2001, 5)).toBe(401)
    expect(gridRowCount(0, 5)).toBe(0)
    expect(gridRowCount(3, 0)).toBe(3)
  })
  it('draws a few rows first and a few per batch', () => {
    expect(GRID_INITIAL_ROWS).toBe(5)
    expect(GRID_BATCH_ROWS).toBe(3)
  })
})

describe('photoDeleteMessage for a video (#179)', () => {
  it('names the video', () => {
    expect(photoDeleteMessage(1, 'video').title).toBe('Delete this video?')
    expect(photoDeleteMessage(1, 'video').message).toContain('Deleting this video')
    expect(photoDeleteMessage(1).title).toBe('Delete this photo?')
  })
})

describe('photoAccessibilityLabel', () => {
  const base = { taken_at: '2025-03-12T12:00:00.000Z', created_at: '2026-12-01T12:00:00.000Z', caption: null }
  it('says the position and the taken date', () => {
    expect(photoAccessibilityLabel(base, 2, 40, 'en-GB', 'UTC')).toBe('Photo 3 of 40, taken 12 March 2025')
  })
  it('adds the caption, and says added when only the import date is known', () => {
    expect(photoAccessibilityLabel({ ...base, caption: ' Beach day ' }, 0, 1, 'en-GB', 'UTC')).toBe('Photo 1 of 1, taken 12 March 2025, Beach day')
    expect(photoAccessibilityLabel({ ...base, taken_at: null }, 0, 5, 'en-GB', 'UTC')).toBe('Photo 1 of 5, added 1 December 2026')
  })
  it('says Video and the length for a video (#179)', () => {
    expect(photoAccessibilityLabel({ ...base, type: 'video', duration_seconds: 65 }, 1, 9, 'en-GB', 'UTC')).toBe(
      'Video 2 of 9, 1 minute 5 seconds, taken 12 March 2025'
    )
    expect(photoAccessibilityLabel({ ...base, type: 'video', duration_seconds: null }, 0, 1, 'en-GB', 'UTC')).toBe('Video 1 of 1, taken 12 March 2025')
    expect(photoAccessibilityLabel({ ...base, type: 'photo' }, 0, 1, 'en-GB', 'UTC')).toBe('Photo 1 of 1, taken 12 March 2025')
  })
  it('leaves the date out when it cannot be read', () => {
    expect(photoAccessibilityLabel({ taken_at: null, created_at: 'nope', caption: null }, 1, 2)).toBe('Photo 2 of 2')
  })
})
