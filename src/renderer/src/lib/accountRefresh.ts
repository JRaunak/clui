/** When the open Settings Account section reads the account again. Times are epoch ms. */

const FLOOR = 60_000
const EVERY = 5 * 60_000
const RETRY = 15 * 60_000
const AFTER_RESET = 5_000

/** The last read's outcome. `resets` is null when the section shows no plan limits, else each shown window's reset. */
export interface LastRead {
  at: number
  failed: boolean
  resets: number[] | null
}

/** Whether opening the section, or refocusing the window over it, reads now. Refocus reads only for plan limits.
 *  Opening is someone asking, so a failure holds only refocus to the retry interval. */
export function readDue(last: LastRead | null, now: number, on: 'open' | 'focus'): boolean {
  if (!last) return on === 'open'
  if (last.failed && on === 'focus') return now >= last.at + RETRY
  if (on === 'focus' && !last.resets) return false
  return now >= last.at + FLOOR
}

/** The next timed read while the section stays visible, or null for none until it opens again. The read after a
 *  reset is the one allowed under the 60s floor. A read landing 5s or more after a reset already reflects it. */
export function nextReadAt(last: LastRead | null): number | null {
  if (!last) return null
  if (last.failed) return last.at + RETRY
  if (!last.resets) return null
  const next = last.resets.map((r) => r + AFTER_RESET).filter((t) => t > last.at)
  return Math.min(last.at + EVERY, ...next)
}
