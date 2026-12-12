/**
 * A small in-memory sliding-window rate limiter, keyed by user id.
 *
 * LIMITATION: the counts live in this server instance's memory. On Vercel each
 * warm function instance keeps its own counts and a cold start resets them, so
 * this bounds bursts from one user rather than giving an exact global quota. It
 * is used for the recipe link import, where its job is to stop one account
 * from turning the server into a crawler; a durable limiter would need a table.
 */

export interface RateWindow {
  /** Most attempts allowed inside the window. */
  limit: number
  windowMs: number
}

export interface RateLimiter {
  /** Records an attempt for `key` and says whether it is allowed. A refused attempt is not counted. */
  take(key: string, now?: number): { ok: true } | { ok: false; retryAfterMs: number }
  reset(): void
}

/** Most keys kept; the oldest are dropped first so memory stays bounded. */
const MAX_KEYS = 10_000

export function createRateLimiter(windows: RateWindow[]): RateLimiter {
  const longest = Math.max(...windows.map((w) => w.windowMs))
  const hits = new Map<string, number[]>()

  return {
    take(key, now = Date.now()) {
      const kept = (hits.get(key) ?? []).filter((t) => now - t < longest)
      for (const w of windows) {
        const inWindow = kept.filter((t) => now - t < w.windowMs)
        if (inWindow.length >= w.limit) {
          hits.set(key, kept)
          return { ok: false, retryAfterMs: Math.max(1, w.windowMs - (now - inWindow[0])) }
        }
      }
      kept.push(now)
      hits.delete(key)
      hits.set(key, kept)
      if (hits.size > MAX_KEYS) {
        const oldest = hits.keys().next().value
        if (oldest !== undefined) hits.delete(oldest)
      }
      return { ok: true }
    },
    reset() {
      hits.clear()
    },
  }
}
