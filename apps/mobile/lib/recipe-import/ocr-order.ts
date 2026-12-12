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

/** A point in the image, as fractions of its width and height, origin top left. */
export interface OcrPoint {
  x: number
  y: number
}

/** The corners of a line's box along the text direction (so a tilted line has tilted corners). */
export interface OcrCorners {
  topLeft: OcrPoint
  topRight: OcrPoint
  bottomLeft: OcrPoint
  bottomRight: OcrPoint
}

/** One recognised line of text and where it sits in the image. */
export interface OcrBlock {
  text: string
  /** The upright bounding box of the line (what Vision calls boundingBox). */
  x: number
  y: number
  width: number
  height: number
  /** The line's own corners. When present they let a photo taken at an angle be straightened. */
  corners?: OcrCorners
  /** 0 to 1 as reported by the recogniser; not used for ordering. */
  confidence?: number
}

export interface OrderOptions {
  /** Image width divided by image height. Needed to measure angles on a non square image. Default 1. */
  aspect?: number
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
/** The gap's centre must sit in this part of the text, as fractions of its width (a narrow ingredients column is allowed). */
const GAP_ZONE = { from: 0.15, to: 0.85 }
/**
 * Lines that may cross the gap: titles, "Serves 4", section headings. At most
 * this many, or this share of all lines, whichever is more.
 */
const MAX_CROSSERS = 2
const MAX_CROSSER_SHARE = 0.25
/**
 * A table of amounts beside names (2 cups | flour) sits on exactly the same
 * rows on both sides, and both sides are short. Prose columns are either not on
 * the same rows or have a long side. Rows count as the same when their centres
 * are within this share of a line height.
 */
const ROW_MATCH_TOLERANCE = 0.3
const TABLE_ALIGNED_SHARE = 0.8
const TABLE_NARROW_SIDE = 0.2
const TABLE_OTHER_SIDE = 0.4
/** Page tilt below this (radians, about half a degree) is ignored. */
const MIN_SKEW = 0.01
/** Page tilt above this (about 45 degrees) is not a tilted page, so it is not corrected. */
const MAX_SKEW = Math.PI / 4
/** Only lines at least this many times longer than tall are used to measure the tilt. */
const SKEW_MIN_ASPECT = 2.5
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

/** Share of lines on one side that have a line on the other side on the same row. */
function alignedShare(from: readonly OcrBlock[], to: readonly OcrBlock[]): number {
  if (from.length === 0) return 0
  let hits = 0
  for (const a of from) {
    const tolerance = ROW_MATCH_TOLERANCE * Math.max(a.height, 1e-9)
    if (to.some((b) => Math.abs(centreY(a) - centreY(b)) <= tolerance)) hits++
  }
  return hits / from.length
}

/**
 * Finds the empty vertical strip between two columns, or null for a single
 * column page (or a table read by rows).
 *
 * A few lines may cross the strip (a title, "Serves 4", a section heading):
 * they are returned as headings by orderBlocks. Everything else must lie wholly
 * on one side, with at least three lines per side. A table of short cells that
 * line up row for row (amounts beside names) is not columns. A narrow column
 * beside a long one is, so the width of a column is not what decides.
 */
export function detectColumnGap(blocks: readonly OcrBlock[]): ColumnGap | null {
  const all = blocks.filter(valid)
  if (all.length < MIN_LINES_FOR_COLUMNS) return null
  const minX = Math.min(...all.map((b) => b.x))
  const maxX = Math.max(...all.map((b) => b.x + b.width))
  const span = maxX - minX
  if (!(span > 0)) return null

  const maxCrossers = Math.max(MAX_CROSSERS, Math.floor(MAX_CROSSER_SHARE * all.length))
  const count = new Array<number>(BINS).fill(0)
  for (const b of all) {
    const from = Math.max(0, Math.floor(((b.x - minX) / span) * BINS))
    const to = Math.min(BINS - 1, Math.ceil(((b.x + b.width - minX) / span) * BINS) - 1)
    for (let i = from; i <= to; i++) count[i]++
  }

  // The widest run of bins crossed by at most maxCrossers lines, centred in the zone.
  let best: { from: number; to: number } | null = null
  let i = 0
  while (i < BINS) {
    if (count[i] > maxCrossers) {
      i++
      continue
    }
    let j = i
    while (j + 1 < BINS && count[j + 1] <= maxCrossers) j++
    const centre = (i + j + 1) / 2 / BINS
    if (centre >= GAP_ZONE.from && centre <= GAP_ZONE.to && (!best || j - i > best.to - best.from)) {
      best = { from: i, to: j }
    }
    i = j + 1
  }
  if (!best) return null

  const runStart = minX + (best.from / BINS) * span
  const runEnd = minX + ((best.to + 1) / BINS) * span
  const runCentre = (runStart + runEnd) / 2
  const eps = 1e-9
  // Lines that cover the whole run are headings. The others tell where the strip really is
  // (ragged line ends reach into the run, so it is narrowed to what they leave free).
  const crossers = all.filter((b) => b.x <= runStart + eps && b.x + b.width >= runEnd - eps)
  if (crossers.length > maxCrossers) return null
  const rest = all.filter((b) => !crossers.includes(b))
  const leftRest = rest.filter((b) => b.x + b.width / 2 < runCentre)
  const rightRest = rest.filter((b) => b.x + b.width / 2 >= runCentre)
  const start = Math.max(runStart, ...leftRest.map((b) => b.x + b.width))
  const end = Math.min(runEnd, ...rightRest.map((b) => b.x))
  if (!(end - start >= MIN_GAP_WIDTH)) return null

  const left = rest.filter((b) => b.x + b.width <= start + eps)
  const right = rest.filter((b) => b.x >= end - eps)
  if (left.length + right.length !== rest.length) return null
  const smaller = Math.min(left.length, right.length)
  if (smaller < MIN_LINES_PER_COLUMN || smaller < 0.2 * rest.length) return null

  // A table of short cells on the same rows is read by row, not by column.
  const widthL = median(left.map((b) => b.width)) / span
  const widthR = median(right.map((b) => b.width)) / span
  const narrow = Math.min(widthL, widthR)
  const other = Math.max(widthL, widthR)
  if (
    narrow < TABLE_NARROW_SIDE &&
    other < TABLE_OTHER_SIDE &&
    alignedShare(left, right) >= TABLE_ALIGNED_SHARE &&
    alignedShare(right, left) >= TABLE_ALIGNED_SHARE
  ) {
    return null
  }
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

function cornersOf(b: OcrBlock): OcrCorners {
  const c = b.corners
  const ok = (p: OcrPoint | undefined): p is OcrPoint => !!p && Number.isFinite(p.x) && Number.isFinite(p.y)
  if (c && ok(c.topLeft) && ok(c.topRight) && ok(c.bottomLeft) && ok(c.bottomRight)) return c
  return {
    topLeft: { x: b.x, y: b.y },
    topRight: { x: b.x + b.width, y: b.y },
    bottomLeft: { x: b.x, y: b.y + b.height },
    bottomRight: { x: b.x + b.width, y: b.y + b.height },
  }
}

/**
 * The tilt of the page in radians (positive when the lines run down to the
 * right), from the median angle of the long lines. 0 when there are no corners
 * or the page is level. `aspect` is image width over height.
 */
export function estimateSkew(blocks: readonly OcrBlock[], aspect = 1): number {
  const angles: number[] = []
  for (const b of blocks) {
    if (!b.corners) continue
    const c = cornersOf(b)
    const dx = (c.topRight.x - c.topLeft.x) * aspect
    const dy = c.topRight.y - c.topLeft.y
    const bx = (c.bottomRight.x - c.bottomLeft.x) * aspect
    const by = c.bottomRight.y - c.bottomLeft.y
    const length = Math.hypot(dx, dy)
    const height = Math.hypot((c.bottomLeft.x - c.topLeft.x) * aspect, c.bottomLeft.y - c.topLeft.y)
    if (!(length >= SKEW_MIN_ASPECT * height) || length === 0) continue
    // The top and the bottom edge of the line, averaged.
    angles.push((Math.atan2(dy, dx) + Math.atan2(by, bx)) / 2)
  }
  if (angles.length < 3) return 0
  const skew = median(angles)
  return Math.abs(skew) < MIN_SKEW || Math.abs(skew) > MAX_SKEW ? 0 : skew
}

/**
 * Rotates every line back by the page tilt, so lines that run across a tilted
 * photo are level again. Each result is the upright box of the straightened
 * corners, in the same fractions of the image. Order and length are kept.
 */
function straighten(blocks: readonly OcrBlock[], aspect: number): OcrBlock[] {
  const skew = estimateSkew(blocks, aspect)
  if (skew === 0) return [...blocks]
  const cos = Math.cos(skew)
  const sin = Math.sin(skew)
  return blocks.map((b) => {
    const c = cornersOf(b)
    const pts = [c.topLeft, c.topRight, c.bottomLeft, c.bottomRight].map((p) => {
      const x = p.x * aspect
      return { x: (x * cos + p.y * sin) / aspect, y: -x * sin + p.y * cos }
    })
    const xs = pts.map((p) => p.x)
    const ys = pts.map((p) => p.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    return { ...b, x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
  })
}

/**
 * The recognised lines in reading order. A blank string marks a paragraph
 * break. Never throws; blocks with no text or a bad box are skipped. When the
 * blocks carry corners, a photo taken at an angle is straightened first.
 */
export function orderBlocks(blocks: readonly OcrBlock[], options: OrderOptions = {}): string[] {
  const valid0 = (Array.isArray(blocks) ? blocks : []).filter(valid)
  if (valid0.length === 0) return []
  const aspect = options.aspect !== undefined && Number.isFinite(options.aspect) && options.aspect > 0 ? options.aspect : 1
  const all = straighten(valid0, aspect)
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
export function blocksToText(blocks: readonly OcrBlock[], options: OrderOptions = {}): string {
  return orderBlocks(blocks, options).join('\n')
}
