/**
 * The one main-wide sequence. Session events, browser events and host facts each take the next `seq` where main sends
 * or decides them, so any two entries are ordered whichever handle or channel they came from. Host facts reach taps
 * only, never the main renderer.
 */
import type { BrowserEvent } from '../shared/browser'
import type { DomainEvent } from '../shared/events'
import type { AttentionOutcome } from '../shared/ipc'

/** A process generation's dispatches, as its mapper sees them. A re-`queued` uuid is accepted again. */
export type DispatchFact = { type: 'dispatch-accepted'; uuid: string } | { type: 'dispatch-retired'; uuids: string[] }

type Scoped = { handle: string; generation: number }

export type HostFact =
  | (DispatchFact & Scoped)
  | ({ type: 'attention-outcome' } & AttentionOutcome & Scoped)
  | ({ type: 'handle-closed' } & Scoped)
  | ({ type: 'stop-intent' | 'stop-revoked'; taskId: string } & Scoped)
  | ({ type: 'surface-reply'; requestId: string } & Scoped)
  | { type: 'side-added' | 'side-removed'; parent: string; side: string }
  | { type: 'suspend' | 'resume' }

export type Source =
  | { source: 'session'; handleId: string; generation: number; event: DomainEvent }
  | { source: 'browser'; handleId: string; generation: number; event: BrowserEvent }
  | { source: 'host'; fact: HostFact }

export type Entry = Source & { seq: number }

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
