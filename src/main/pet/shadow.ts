/**
 * The pet's snapshot source (ARCHITECTURE "Snapshot and cursor"): one adapter fork per live non-ephemeral main and
 * side handle, fed the projected stream from its process's first event. `SessionManager` opens and closes them; the
 * relay exports from here at the `seq` it pins.
 */
import { PetActivityAdapter, type ExportedState } from '../../pet/lib/activity.mjs'
import { project, type PetBrowserEvent, type PetEvent } from '../../shared/pet'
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

export function apply(a: PetActivityAdapter, handle: string, generation: number, p: PetEvent): void {
  if (p.source === 'session') {
    a.ingest({ handleId: handle, generation, turnId: a.sessions.get(handle)?.turnId ?? null, eventId: p.seq, event: p.event })
    return
  }
  if (p.source === 'browser') {
    a.browserEvent({ handleId: handle, generation, eventId: p.seq, event: p.event })
    return
  }
  const f = p.fact
  switch (f.type) {
    case 'dispatch-accepted':
      // The mapper accepts a uuid again when the CLI puts it back in its queue after it retired.
      if (!a.reopenTurn(handle, f.uuid)) a.beginTurn(handle, f.uuid)
      return
    case 'dispatch-retired':
      for (const u of f.uuids) a.retireTurn(handle, u)
      return
    case 'attention-outcome':
      // A failed answer leaves the ask up for another try.
      if (f.outcome !== 'failed') a.resolveAttention(handle, f.requestId, { generation, cancelled: f.outcome === 'gone' })
      return
    case 'stop-intent':
      a.monitorStoppedByUser(handle, f.taskId, { generation })
      return
    case 'stop-revoked':
      a.revokeMonitorStop(handle, f.taskId, { generation })
      return
    case 'surface-reply':
      // ponytail: the reply is credited to the session's current turn, since the fact names no dispatch. Capture it at
      // the request (M14.3) if a reply ever lands for a turn that's already been replaced.
      a.surfaceReply({
        handleId: handle,
        generation,
        turnId: a.sessions.get(handle)?.turnId ?? null,
        requestId: f.requestId,
        reply: { outcome: f.outcome },
        kind: f.kind,
        artifact: f.artifact
      })
      return
  }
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
