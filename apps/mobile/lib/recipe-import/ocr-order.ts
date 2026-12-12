/**
 * Reading order for text recognised in a photo (issue #153). Pure: no native
 * or React Native imports.
 *
 * Apple Vision returns one block per line it found, with a box, in no
 * promised order. This puts the lines in the order a person reads them: top to
 * bottom, fragments on the same line left to right, and for a two column
 * cookbook page the whole left column before the right one.
 *
 * All boxes are fractions of the image (0 to 1) with the origin at the top
 * left, x to the right and y downwards. The native module converts from
 * Vision's bottom-left origin before it returns.
 */

/** One recognised line of text and where it sits in the image. */
export interface OcrBlock {
  text: string
  x: number
  y: number
  width: number
  height: number
  /** 0 to 1 as reported by the recogniser; not used for ordering. */
  confidence?: number
}

/** A vertical strip with no text between two columns, as fractions of the image width. */
export interface ColumnGap {
  start: number
  end: number
}

/** Fewest recognised lines before a column split is considered at all. */
export const MIN_LINES_FOR_COLUMNS = 6
/** Fewest lines each side of a gap for it to count as a column. */
export const MIN_LINES_PER_COLUMN = 3
/** Narrowest gap that counts, as a fraction of the image width. */
export const MIN_GAP_WIDTH = 0.02
/** The gap's centre must sit in the middle part of the text, as fractions of its width. */
const GAP_ZONE = { from: 0.25, to: 0.75 }
/** A line wider than this fraction of the text width crosses the page, so it is not part of a column. */
const SPANNING_FRACTION = 0.55
/** Columns of a book hold full lines; a narrow left side is a table of amounts, which reads by row. */
const MIN_MEDIAN_COLUMN_WIDTH = 0.2
/** Two boxes are on one line when they overlap vertically by at least this share of the shorter one. */
const SAME_LINE_OVERLAP = 0.5
/** A blank line is added when the space between two lines is at least this many line heights. */
const PARAGRAPH_GAP = 0.9
const BINS = 200

function valid(b: OcrBlock): boolean {
  return (
    typeof b.text === 'string' &&
    b.text.trim() !== '' &&
    Number.isFinite(b.x) &&
    Number.isFinite(b.y) &&
    Number.isFinite(b.width) &&
    Number.isFinite(b.height) &&
    b.width >= 0 &&
    b.height >= 0
  )
}

const centreY = (b: OcrBlock) => b.y + b.height / 2

function median(values: number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/**
 * Finds the empty vertical strip between two columns, or null for a single
 * column page. Lines that cross the page (titles) are ignored while looking, so
 * a full width heading does not hide the gap. A gap needs enough lines on both
 * sides, and lines that are wide enough to be book columns rather than the
 * amounts and names of a table.
 */
export function detectColumnGap(blocks: readonly OcrBlock[]): ColumnGap | null {
  const all = blocks.filter(valid)
  if (all.length < MIN_LINES_FOR_COLUMNS) return null
  const minX = Math.min(...all.map((b) => b.x))
  const maxX = Math.max(...all.map((b) => b.x + b.width))
  const span = maxX - minX
  if (!(span > 0)) return null

  const candidates = all.filter((b) => b.width <= SPANNING_FRACTION * span)
  if (candidates.length < MIN_LINES_FOR_COLUMNS - 1) return null

  const covered = new Array<boolean>(BINS).fill(false)
  for (const b of candidates) {
    const from = Math.max(0, Math.floor(((b.x - minX) / span) * BINS))
    const to = Math.min(BINS - 1, Math.ceil(((b.x + b.width - minX) / span) * BINS) - 1)
    for (let i = from; i <= to; i++) covered[i] = true
  }

  // The widest uncovered run whose centre is in the middle zone.
  let best: { from: number; to: number } | null = null
  let i = 0
  while (i < BINS) {
    if (covered[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < BINS && !covered[j + 1]) j++
    const centre = (i + j + 1) / 2 / BINS
    if (centre >= GAP_ZONE.from && centre <= GAP_ZONE.to && (!best || j - i > best.to - best.from)) {
      best = { from: i, to: j }
    }
    i = j + 1
  }
  if (!best) return null

  const start = minX + (best.from / BINS) * span
  const end = minX + ((best.to + 1) / BINS) * span
  if (end - start < MIN_GAP_WIDTH) return null

  const left = candidates.filter((b) => b.x + b.width <= start + 1e-9)
  const right = candidates.filter((b) => b.x >= end - 1e-9)
  const smaller = Math.min(left.length, right.length)
  if (smaller < MIN_LINES_PER_COLUMN || smaller < 0.2 * candidates.length) return null
  if (median(left.map((b) => b.width)) < MIN_MEDIAN_COLUMN_WIDTH) return null
  if (median(right.map((b) => b.width)) < MIN_MEDIAN_COLUMN_WIDTH) return null
  return { start, end }
}

interface Row {
  top: number
  bottom: number
  blocks: OcrBlock[]
}

/** Groups blocks into text lines (same vertical position), top to bottom, each left to right. */
function toRows(blocks: readonly OcrBlock[]): Row[] {
  const sorted = [...blocks].sort((a, b) => centreY(a) - centreY(b) || a.x - b.x)
  const rows: Row[] = []
  for (const b of sorted) {
    const row = rows[rows.length - 1]
    const bottom = b.y + b.height
    if (row) {
      const overlap = Math.min(row.bottom, bottom) - Math.max(row.top, b.y)
      const shorter = Math.min(row.bottom - row.top, b.height)
      if (overlap > 0 && (shorter === 0 || overlap >= SAME_LINE_OVERLAP * shorter)) {
        row.blocks.push(b)
        row.top = Math.min(row.top, b.y)
        row.bottom = Math.max(row.bottom, bottom)
        continue
      }
    }
    rows.push({ top: b.y, bottom, blocks: [b] })
  }
  for (const r of rows) r.blocks.sort((a, b) => a.x - b.x)
  return rows
}

const rowText = (r: Row) => r.blocks.map((b) => b.text.trim()).join(' ')

/** Lines of one stream of blocks (a column, or the whole page), with a blank line at larger gaps. */
function streamLines(blocks: readonly OcrBlock[]): string[] {
  const rows = toRows(blocks)
  const out: string[] = []
  rows.forEach((r, idx) => {
    if (idx > 0) {
      const prev = rows[idx - 1]
      const height = Math.max(r.bottom - r.top, prev.bottom - prev.top)
      if (height > 0 && r.top - prev.bottom >= PARAGRAPH_GAP * height) out.push('')
    }
    out.push(rowText(r))
  })
  return out
}

/** Joins streams, putting one blank line between two non-empty streams. */
function joinStreams(parts: string[][]): string[] {
  const out: string[] = []
  for (const p of parts) {
    if (p.length === 0) continue
    if (out.length > 0 && out[out.length - 1] !== '') out.push('')
    out.push(...p)
  }
  return out
}

/**
 * The recognised lines in reading order. A blank string marks a paragraph
 * break. Never throws; blocks with no text or a bad box are skipped.
 */
export function orderBlocks(blocks: readonly OcrBlock[]): string[] {
  const all = (Array.isArray(blocks) ? blocks : []).filter(valid)
  if (all.length === 0) return []
  const gap = detectColumnGap(all)
  if (!gap) return trimBlank(streamLines(all))

  const left: OcrBlock[] = []
  const right: OcrBlock[] = []
  const spanning: OcrBlock[] = []
  for (const b of all) {
    if (b.x + b.width <= gap.start + 1e-9) left.push(b)
    else if (b.x >= gap.end - 1e-9) right.push(b)
    else spanning.push(b)
  }
  spanning.sort((a, b) => centreY(a) - centreY(b))

  // A line that crosses both columns (a title, a heading) splits the page into
  // bands: everything above it is read first, column by column, then the line,
  // then the bands below.
  const bandOf = (b: OcrBlock) => spanning.filter((s) => centreY(s) < centreY(b)).length
  const parts: string[][] = []
  for (let band = 0; band <= spanning.length; band++) {
    parts.push(streamLines(left.filter((b) => bandOf(b) === band)))
    parts.push(streamLines(right.filter((b) => bandOf(b) === band)))
    if (band < spanning.length) parts.push(streamLines([spanning[band]]))
  }
  return trimBlank(joinStreams(parts))
}

function trimBlank(lines: string[]): string[] {
  let from = 0
  let to = lines.length
  while (from < to && lines[from] === '') from++
  while (to > from && lines[to - 1] === '') to--
  return lines.slice(from, to)
}

/** The recognised text in reading order, one line per row, blank lines between paragraphs. */
export function blocksToText(blocks: readonly OcrBlock[]): string {
  return orderBlocks(blocks).join('\n')
}
