/**
 * The one main-wide sequence. Session events, browser events and host facts each take the next `seq` where main sends
 * or decides them, so any two entries are ordered whichever handle or channel they came from. Host facts reach taps
 * only, never the main renderer.
 */
import type { Entry, HostFact, Source } from '../shared/pet'

let last = 0
const taps = new Set<(e: Entry) => void>()

export function stamp(s: Source): number {
  const seq = ++last
  if (taps.size) {
    const e = { ...s, seq }
    for (const t of taps) t(e)
  }
  return seq
}

export const fact = (f: HostFact): number => stamp({ source: 'host', fact: f })

/** Every entry from now on, in `seq` order, synchronously as it's stamped. */
export function tap(fn: (e: Entry) => void): () => void {
  taps.add(fn)
  return () => void taps.delete(fn)
}
