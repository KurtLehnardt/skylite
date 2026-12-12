import { describe, expect, it } from 'vitest'
import { blocksToText, detectColumnGap, orderBlocks, type OcrBlock } from './ocr-order'

const H = 0.02
const line = (text: string, x: number, y: number, width = 0.4): OcrBlock => ({ text, x, y, width, height: H })

/** A column of lines at a steady pitch (tight, no paragraph gaps). */
function column(texts: string[], x: number, top: number, width = 0.4, pitch = 0.024): OcrBlock[] {
  return texts.map((t, i) => line(t, x, top + i * pitch, width))
}

describe('orderBlocks: single column', () => {
  it('sorts lines top to bottom whatever order they arrive in', () => {
    const blocks = [line('third', 0.1, 0.3, 0.7), line('first', 0.1, 0.1, 0.7), line('second', 0.1, 0.2, 0.7)]
    expect(orderBlocks(blocks).filter(Boolean)).toEqual(['first', 'second', 'third'])
  })

  it('joins fragments on one line, left to right', () => {
    const blocks = [line('flour', 0.3, 0.5, 0.1), line('2 cups', 0.1, 0.5, 0.15), line('Next line', 0.1, 0.52, 0.5)]
    expect(orderBlocks(blocks)).toEqual(['2 cups flour', 'Next line'])
  })

  it('adds a blank line at a paragraph sized gap, not between tight lines', () => {
    const blocks = [line('a', 0.1, 0.1, 0.7), line('b', 0.1, 0.124, 0.7), line('c', 0.1, 0.3, 0.7)]
    expect(orderBlocks(blocks)).toEqual(['a', 'b', '', 'c'])
  })

  it('skips empty text and bad boxes, and never throws on junk', () => {
    const blocks = [
      line('ok', 0.1, 0.1, 0.5),
      line('   ', 0.1, 0.2, 0.5),
      { text: 'nan', x: Number.NaN, y: 0, width: 0.1, height: 0.1 },
      { text: 'negative', x: 0, y: 0, width: -1, height: 0.1 },
    ]
    expect(orderBlocks(blocks)).toEqual(['ok'])
    expect(orderBlocks([])).toEqual([])
    expect(orderBlocks(null as unknown as OcrBlock[])).toEqual([])
    expect(orderBlocks(undefined as unknown as OcrBlock[])).toEqual([])
  })

  it('keeps a short left aligned list in one column (no false gap)', () => {
    const blocks = [
      ...column(['Ingredients'], 0.1, 0.1, 0.5),
      ...column(['2 eggs', '1 cup milk', '1 tsp salt', '3 tbsp oil', '2 cups flour', '1 pinch sugar'], 0.1, 0.15, 0.25),
    ]
    expect(detectColumnGap(blocks)).toBeNull()
    expect(orderBlocks(blocks)[0]).toBe('Ingredients')
  })

  it('does not split centred lines of different lengths', () => {
    const widths = [0.5, 0.3, 0.6, 0.2, 0.45, 0.35, 0.5, 0.25]
    const blocks = widths.map((w, i) => line(`line ${i}`, 0.5 - w / 2, 0.1 + i * 0.03, w))
    expect(detectColumnGap(blocks)).toBeNull()
    expect(orderBlocks(blocks).filter(Boolean)).toEqual(widths.map((_, i) => `line ${i}`))
  })
})

describe('detectColumnGap and two column pages', () => {
  const leftTexts = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']
  const rightTexts = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6']
  const twoColumns = [...column(leftTexts, 0.06, 0.2), ...column(rightTexts, 0.54, 0.2)]

  it('finds the gap between two columns', () => {
    const gap = detectColumnGap(twoColumns)
    expect(gap).not.toBeNull()
    expect(gap!.start).toBeGreaterThanOrEqual(0.46 - 0.01)
    expect(gap!.start).toBeLessThanOrEqual(0.54)
    expect(gap!.end).toBeGreaterThan(gap!.start)
    expect(gap!.end).toBeLessThanOrEqual(0.54 + 0.01)
  })

  it('reads the whole left column, then the right, even when blocks arrive interleaved', () => {
    const interleaved: OcrBlock[] = []
    for (let i = 0; i < 6; i++) interleaved.push(twoColumns[6 + i], twoColumns[i])
    expect(orderBlocks(interleaved)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', '', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6'])
  })

  it('a plain row sort would have mixed the columns (what the heuristic avoids)', () => {
    const rowSorted = [...twoColumns].sort((a, b) => a.y - b.y || a.x - b.x).map((b) => b.text)
    expect(rowSorted.slice(0, 4)).toEqual(['L1', 'R1', 'L2', 'R2'])
    expect(orderBlocks(twoColumns).slice(0, 4)).toEqual(['L1', 'L2', 'L3', 'L4'])
  })

  it('keeps a full width title on top and reads the columns below it', () => {
    const title: OcrBlock = { text: 'Pancakes', x: 0.06, y: 0.1, width: 0.88, height: 0.04 }
    const out = orderBlocks([...twoColumns, title])
    expect(out[0]).toBe('Pancakes')
    expect(out.filter(Boolean)).toEqual(['Pancakes', ...leftTexts, ...rightTexts])
  })

  it('a full width heading in the middle splits the page into bands', () => {
    const top = [...column(['A1', 'A2', 'A3'], 0.06, 0.1), ...column(['B1', 'B2', 'B3'], 0.54, 0.1)]
    const heading: OcrBlock = { text: 'METHOD', x: 0.06, y: 0.3, width: 0.88, height: 0.03 }
    const bottom = [...column(['C1', 'C2', 'C3'], 0.06, 0.4), ...column(['D1', 'D2', 'D3'], 0.54, 0.4)]
    expect(orderBlocks([...bottom, heading, ...top]).filter(Boolean)).toEqual([
      'A1', 'A2', 'A3', 'B1', 'B2', 'B3', 'METHOD', 'C1', 'C2', 'C3', 'D1', 'D2', 'D3',
    ])
  })

  it('needs enough lines on both sides', () => {
    const lopsided = [...column(['L1', 'L2', 'L3', 'L4', 'L5'], 0.06, 0.2), ...column(['R1', 'R2'], 0.54, 0.2)]
    expect(detectColumnGap(lopsided)).toBeNull()
    expect(detectColumnGap(column(['a', 'b'], 0.06, 0.2))).toBeNull()
  })

  it('treats amounts beside names (a table) as rows, not columns', () => {
    const amounts = column(['2 cups', '1 tsp', '3 tbsp', '1 cup', '2 tsp', '4 oz'], 0.1, 0.2, 0.1)
    const names = column(['flour', 'salt', 'butter', 'milk', 'vanilla', 'chocolate'], 0.55, 0.2, 0.15)
    expect(detectColumnGap([...amounts, ...names])).toBeNull()
    expect(orderBlocks([...names, ...amounts]).slice(0, 2)).toEqual(['2 cups flour', '1 tsp salt'])
  })

  it('ignores a gap that is too narrow', () => {
    const blocks = [...column(leftTexts, 0.06, 0.2, 0.44), ...column(rightTexts, 0.51, 0.2, 0.43)]
    expect(detectColumnGap(blocks)).toBeNull()
  })

  it('does not take a lopsided page edge for a gap (gap must sit in the middle)', () => {
    const blocks = [...column(leftTexts, 0.05, 0.2, 0.15), ...column(rightTexts, 0.8, 0.2, 0.15)]
    // Two thin strips far apart: widths are below the column minimum, so this is not a book layout.
    expect(detectColumnGap(blocks)).toBeNull()
  })
})

describe('blocksToText', () => {
  it('joins the ordered lines with newlines', () => {
    expect(blocksToText([line('b', 0.1, 0.2, 0.6), line('a', 0.1, 0.1, 0.6)])).toBe('a\n\nb')
  })
})
