/**
 * The pet's snapshot source (ARCHITECTURE "Snapshot and cursor"): one adapter fork per live non-ephemeral main and
 * side handle, fed the projected stream from its process's first event. `SessionManager` opens and closes them; the
 * relay exports from here at the `seq` it pins.
 */
import { PetActivityAdapter, type ExportedState } from '../../pet/lib/activity.mjs'
import { apply, project, type PetBrowserEvent } from '../../shared/pet'
import { tap } from '../stream'

type Shadow = { generation: number; a: PetActivityAdapter }
type Gate = { seq: number; event: PetBrowserEvent }

const live = new Map<string, Shadow>()
let gates: (handle: string) => Gate[] = () => []

/** Where a fresh shadow finds the handle's browser Gates, which outlive the process. */
export function seedGates(from: (handle: string) => Gate[]): void {
  gates = from
}

function fresh(handle: string, generation: number): Shadow {
  const a = new PetActivityAdapter()
  a.openSession(handle, { generation })
  for (const g of gates(handle)) a.browserEvent({ handleId: handle, generation, eventId: g.seq, event: g.event })
  const s = { generation, a }
  live.set(handle, s)
  return s
}

/** Opened before the spawn, at generation 1 (the first child's), so a spawn that fails at once is still seen. */
export function openShadow(handle: string): void {
  fresh(handle, 1)
}

export function closeShadow(handle: string): void {
  live.delete(handle)
}

export const has = (handle: string): boolean => live.has(handle)

/** The handle's state for a pet restore, or null when it has no live shadow. */
export function exportState(handle: string): ExportedState | null {
  return live.get(handle)?.a.exportState(handle) ?? null
}

tap((e) => {
  const at = e.source !== 'host' ? { handle: e.handleId, generation: e.generation } : 'handle' in e.fact ? e.fact : null
  const s = at && live.get(at.handle)
  // Late output from a retired process, or anything after the handle closed, has no shadow.
  if (!s || at.generation < s.generation) return
  // The raw entry decides, because `process-replaced`, a new process's first event, doesn't reach the pet.
  const { a, generation } = at.generation > s.generation ? fresh(at.handle, at.generation) : s
  const p = project(e)
  if (p) apply(a, at.handle, generation, p)
})
