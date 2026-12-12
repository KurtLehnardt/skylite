import { describe, expect, it, vi } from 'vitest'
import {
  CAMERA_DENIED_MESSAGE,
  NO_TEXT_MESSAGE,
  OCR_MAX_DIMENSION,
  PHOTO_UNAVAILABLE_MESSAGE,
  RECOGNISE_FAILED_MESSAGE,
  importTextFromPhoto,
  type PhotoImportDeps,
  type PhotoSource,
  type PickOutcome,
} from './photo-flow'
import { draftFromText } from './review'
import type { OcrBlock } from './ocr-order'
import { tilt } from './ocr-fixtures'

const block = (text: string, x: number, y: number, width = 0.7): OcrBlock => ({ text, x, y, width, height: 0.02 })

function makeDeps(input: { blocks?: OcrBlock[]; picked?: PickOutcome } = {}) {
  const recognizeAsync = vi.fn(async (_uri: string, _max: number) => ({ blocks: input.blocks ?? [] }))
  const picked: PickOutcome = input.picked ?? { kind: 'picked', uri: 'file:///cache/ImagePicker/p.jpg' }
  const deps: PhotoImportDeps = {
    recogniser: { recognizeAsync },
    pick: vi.fn(async (_source: PhotoSource) => picked),
    discard: vi.fn(),
  }
  return { deps, recognizeAsync }
}

describe('importTextFromPhoto', () => {
  it('returns the recognised lines in reading order', async () => {
    const { deps, recognizeAsync } = makeDeps({
      blocks: [block('2 cups flour', 0.1, 0.3), block('Pancakes', 0.1, 0.1), block('1 egg', 0.1, 0.324)],
    })
    const result = await importTextFromPhoto('library', deps)
    expect(result).toEqual({ kind: 'text', text: 'Pancakes\n\n2 cups flour\n1 egg' })
    expect(recognizeAsync).toHaveBeenCalledWith('file:///cache/ImagePicker/p.jpg', OCR_MAX_DIMENSION)
  })

  it('asks for a downscaled image, not the full photo', () => {
    expect(OCR_MAX_DIMENSION).toBeGreaterThanOrEqual(2048)
    expect(OCR_MAX_DIMENSION).toBeLessThanOrEqual(4096)
  })

  it('passes the chosen source to the picker', async () => {
    const { deps } = makeDeps({ blocks: [block('x', 0.1, 0.1)] })
    await importTextFromPhoto('camera', deps)
    expect(deps.pick).toHaveBeenCalledWith('camera')
  })

  it('removes the photo copy after a read', async () => {
    const { deps } = makeDeps({ blocks: [block('x', 0.1, 0.1)] })
    await importTextFromPhoto('library', deps)
    expect(deps.discard).toHaveBeenCalledWith('file:///cache/ImagePicker/p.jpg')
  })

  it('cancelling the picker does nothing and has no photo to remove', async () => {
    const { deps, recognizeAsync } = makeDeps({ picked: { kind: 'cancelled' } })
    expect(await importTextFromPhoto('library', deps)).toEqual({ kind: 'cancelled' })
    expect(recognizeAsync).not.toHaveBeenCalled()
    expect(deps.discard).not.toHaveBeenCalled()
  })

  it('reports a refused camera permission', async () => {
    const { deps, recognizeAsync } = makeDeps({ picked: { kind: 'denied' } })
    expect(await importTextFromPhoto('camera', deps)).toEqual({ kind: 'denied', message: CAMERA_DENIED_MESSAGE })
    expect(recognizeAsync).not.toHaveBeenCalled()
  })

  it('says so when no text was found, and still removes the photo', async () => {
    const { deps } = makeDeps({ blocks: [block('   ', 0.1, 0.1)] })
    expect(await importTextFromPhoto('library', deps)).toEqual({ kind: 'empty', message: NO_TEXT_MESSAGE })
    expect(deps.discard).toHaveBeenCalledTimes(1)
  })

  it('turns a recogniser failure into an error and removes the photo', async () => {
    const { deps } = makeDeps()
    deps.recogniser = { recognizeAsync: vi.fn().mockRejectedValue(new Error('vision failed')) }
    expect(await importTextFromPhoto('library', deps)).toEqual({ kind: 'error', message: RECOGNISE_FAILED_MESSAGE })
    expect(deps.discard).toHaveBeenCalledTimes(1)
  })

  it('turns a picker failure into an error', async () => {
    const { deps } = makeDeps()
    deps.pick = vi.fn().mockRejectedValue(new Error('picker busy'))
    expect(await importTextFromPhoto('library', deps)).toEqual({ kind: 'error', message: RECOGNISE_FAILED_MESSAGE })
    expect(deps.discard).not.toHaveBeenCalled()
  })

  it('survives a malformed native result', async () => {
    const { deps } = makeDeps()
    deps.recogniser = { recognizeAsync: vi.fn().mockResolvedValue({ blocks: 'nope' }) }
    expect((await importTextFromPhoto('library', deps)).kind).toBe('empty')
    deps.recogniser = { recognizeAsync: vi.fn().mockResolvedValue(undefined) }
    expect((await importTextFromPhoto('library', deps)).kind).toBe('empty')
  })

  describe('when the native module is unavailable (Expo Go, tests)', () => {
    it('answers unavailable without opening the picker', async () => {
      const { deps } = makeDeps()
      deps.recogniser = null
      expect(await importTextFromPhoto('library', deps)).toEqual({ kind: 'unavailable', message: PHOTO_UNAVAILABLE_MESSAGE })
      expect(deps.pick).not.toHaveBeenCalled()
      expect(deps.discard).not.toHaveBeenCalled()
    })

    it('points the user at typing or pasting', () => {
      expect(PHOTO_UNAVAILABLE_MESSAGE).toMatch(/type or paste/i)
    })
  })

  it('makes no network request', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const { deps } = makeDeps({ blocks: [block('x', 0.1, 0.1)] })
      await importTextFromPhoto('library', deps)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('tilted photo through the flow', () => {
  it('straightens a photo taken at an angle using the image size the recogniser reports', async () => {
    const texts = Array.from({ length: 24 }, (_, i) => `line ${i + 1}`)
    const level = texts.map((t, i) => block(t, 0.08, 0.1 + i * 0.03, 0.84))
    const { deps } = makeDeps()
    deps.recogniser = {
      recognizeAsync: vi.fn().mockResolvedValue({ width: 3072, height: 2304, blocks: tilt(level, 6, 3072 / 2304).reverse() }),
    }
    const result = await importTextFromPhoto('library', deps)
    expect(result.kind).toBe('text')
    if (result.kind === 'text') expect(result.text.split('\n').filter(Boolean)).toEqual(texts)
  })
})

describe('photo to recipe draft (the flow the screen runs)', () => {
  it('a two column cookbook page becomes a recipe with its ingredients and steps in order', async () => {
    const pitch = 0.024
    const left = ['Ingredients', '2 cups flour', '1 cup milk', '2 eggs', '1 tsp salt', '2 tbsp sugar'].map((t, i) =>
      block(t, 0.06, 0.2 + i * pitch, 0.4)
    )
    const right = [
      'Directions',
      '1. Whisk the flour, salt and sugar.',
      '2. Beat in the milk and eggs.',
      '3. Fry in a hot pan until golden.',
      '4. Serve warm.',
      '5. Enjoy with syrup.',
    ].map((t, i) => block(t, 0.54, 0.2 + i * pitch, 0.4))
    const title = { text: 'Pancakes', x: 0.06, y: 0.1, width: 0.88, height: 0.04 }
    const { deps } = makeDeps({ blocks: [...right, title, ...left] })
    const result = await importTextFromPhoto('library', deps)
    expect(result.kind).toBe('text')
    if (result.kind !== 'text') return
    const draft = draftFromText(result.text, { ocr: true })
    expect(draft.empty).toBe(false)
    expect(draft.title).toBe('Pancakes')
    expect(draft.ingredients.split('\n')).toEqual(['2 cups flour', '1 cup milk', '2 eggs', '1 tsp salt', '2 tbsp sugar'])
    expect(draft.instructions.split('\n')[0]).toMatch(/whisk the flour/i)
    expect(draft.instructions.split('\n')).toHaveLength(5)
  })
})
