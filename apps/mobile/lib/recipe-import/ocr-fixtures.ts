/** Test helper: builds what Vision reports for a photo taken at an angle. Not used by the app. */
import type { OcrBlock, OcrPoint } from './ocr-order'

/**
 * Turns a level page into what Vision reports for a photo taken at an angle:
 * every line's corners are rotated about the page centre, and the upright box
 * is the box around those corners.
 */
export function tilt(blocks: OcrBlock[], degrees: number, aspect: number): OcrBlock[] {
  const a = (degrees * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const rot = (p: OcrPoint): OcrPoint => {
    const dx = (p.x - 0.5) * aspect
    const dy = p.y - 0.5
    return { x: 0.5 + (dx * cos - dy * sin) / aspect, y: 0.5 + dx * sin + dy * cos }
  }
  return blocks.map((b) => {
    const corners = {
      topLeft: rot({ x: b.x, y: b.y }),
      topRight: rot({ x: b.x + b.width, y: b.y }),
      bottomLeft: rot({ x: b.x, y: b.y + b.height }),
      bottomRight: rot({ x: b.x + b.width, y: b.y + b.height }),
    }
    const pts = Object.values(corners)
    const x = Math.min(...pts.map((p) => p.x))
    const y = Math.min(...pts.map((p) => p.y))
    return {
      text: b.text,
      x,
      y,
      width: Math.max(...pts.map((p) => p.x)) - x,
      height: Math.max(...pts.map((p) => p.y)) - y,
      corners,
    }
  })
}
