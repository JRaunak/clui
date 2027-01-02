/**
 * The pin and its transport to the pet (ARCHITECTURE "Snapshot and cursor", "Transport"): membership from the side
 * facts, snapshot-then-forward in one synchronous step, presence coalescing, the queue bound with resync, the ack
 * watchdog, and the pin model (D4, D8): a pet that's up dismisses before anything else pins, except at a drag-out's
 * drop, which cuts it. The pet window's controller (controller.ts) is the transport.
 */
import { randomUUID } from 'node:crypto'
import { project, type PetEvent, type RelayMessage, type UnpinReason } from '../../shared/pet'
import { tap } from '../stream'
// Evaluated first, so the shadow's tap is registered before this module's and an export taken in it at `seq` S holds S.
import { exportState, has } from './shadow'

/** Where the pet's feet go, in screen points. */
export type Ground = { centerX: number; floorY: number }

export type Transport = {
  send: (m: RelayMessage) => void
  /** A window for `pinId` with its feet at `ground`, or where it stands: a new one, or this one hidden and moved for
   *  the next hatch. Its page answers `ready`. */
  open: (pinId: string, ground: Ground | null) => void
  /** Nothing will feed the window: a dismiss ended with no pin next, or the transport is lost (E7). Destroy it. */
  close: () => void
  /** A monotonic one-shot timer, returning its cancel. */
  timer?: (ms: number, fn: () => void) => () => void
}

type Pin = {
  id: string
  parent: string
  /** The `seq` the members were last exported at; null until the pet is ready. */
  cursor: number | null
  /** The `seq` of each message the pet hasn't acked. */
  pending: number[]
  /** Presence held back inside the coalescing window, the latest per handle, in `seq` order. */
  held: Map<string, PetEvent>
  window: (() => void) | null
  watchdog: (() => void) | null
}

const PRESENCE = new Set(['text-delta', 'thinking-delta', 'tool-use-input-delta'])
const COALESCE_MS = 100
const QUEUE = 1024
const ACK_MS = 10_000
/**
 * The longest dismiss on the roster is 4.96 s (the browser exit cleanup of axolot, cinder and kleaf, 3.02 s, then
 * their dismiss, 1.94 s).
 * Past this the page is taken as hung and the window goes with no animation, like a lost ack.
 */
const DISMISS_MS = 10_000

const timeout = (ms: number, fn: () => void): (() => void) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

/** Live side to its parent, from every side fact since boot, so a pin knows the sides that already exist. */
const sides = new Map<string, string>()
/** What the pet holds: each restored member at the generation it was restored with. */
const gens = new Map<string, number>()
let last = 0
let transport: Transport | null = null
let p: Pin | null = null
/** The pin the pet is dismissing, and the cancel of the bound on hearing it has. */
let leaving: { id: string; cancel: () => void } | null = null
/** What pins once the dismiss ends. */
let next: { handle: string; ground: Ground | null } | null = null

export function connect(t: Transport): void {
  transport = t
}

const timer = (ms: number, fn: () => void): (() => void) => (transport?.timer ?? timeout)(ms, fn)

function send(pin: Pin, m: RelayMessage, seq: number): void {
  transport?.send(m)
  pin.pending.push(seq)
  pin.watchdog ??= timer(ACK_MS, close)
}

function flush(pin: Pin): void {
  const held = [...pin.held.values()]
  pin.held.clear()
  for (const event of held) entry(pin, event)
}

function sync(pin: Pin, mode: 'init' | 'resync', handles: string[], close: string[]): void {
  flush(pin)
  for (const h of close) gens.delete(h)
  const restore = handles.flatMap((handle) => {
    const state = exportState(handle)
    if (!state) return []
    gens.set(handle, state.generation)
    return [{ handle, state }]
  })
  pin.cursor = last
  const related = [...gens.keys()].filter((h) => h !== pin.parent)
  send(pin, { type: 'sync', pinId: pin.id, seq: last, mode, close, restore, parent: pin.parent, sides: related }, last)
}

/** A new `pinId` and a fresh export of the same members; the pet keeps its tombstones, drawn episode and notices. */
function resync(pin: Pin): void {
  pin.id = randomUUID()
  pin.pending = []
  pin.watchdog?.()
  pin.watchdog = null
  pin.held.clear()
  sync(pin, 'resync', [...gens.keys()], [])
}

function entry(pin: Pin, event: PetEvent): void {
  // Already in the export.
  if (pin.cursor === null || event.seq <= pin.cursor) return
  if (pin.pending.length >= QUEUE) return resync(pin)
  send(pin, { type: 'entry', pinId: pin.id, event }, event.seq)
}

function forward(pin: Pin, event: PetEvent): void {
  if (event.source !== 'session' || !PRESENCE.has(event.event.type)) {
    flush(pin)
    return entry(pin, event)
  }
  if (!pin.window) {
    pin.window = timer(COALESCE_MS, () => {
      pin.window = null
      flush(pin)
    })
    return entry(pin, event)
  }
  pin.held.delete(event.handleId)
  pin.held.set(event.handleId, event)
}

/** Forgets the pin, the dismiss and what was next: the window is gone. */
export function reset(): void {
  p?.window?.()
  p?.watchdog?.()
  leaving?.cancel()
  p = leaving = next = null
  gens.clear()
}

function close(): void {
  reset()
  transport?.close()
}

function seed(pin: Pin): void {
  if (!exportState(pin.parent)) return close()
  const members = [...sides].flatMap(([side, parent]) => (parent === pin.parent ? [side] : []))
  sync(pin, 'init', [pin.parent, ...members], [])
}

/** A fresh pin, exported and forwarded from the page's `ready`. */
function open(handle: string, ground: Ground | null): void {
  p?.window?.()
  p?.watchdog?.()
  p = { id: randomUUID(), parent: handle, cursor: null, pending: [], held: new Map(), window: null, watchdog: null }
  transport?.open(p.id, ground)
}

/** The pet up drops its members and plays `dismiss` where it stands; `dismissed` or the bound ends that. */
function dismiss(pin: Pin, reason: UnpinReason): void {
  pin.window?.()
  pin.watchdog?.()
  p = null
  gens.clear()
  // Set before the send: a transport may answer inside it.
  leaving = { id: pin.id, cancel: timer(DISMISS_MS, close) }
  transport?.send({ type: 'unpin', pinId: pin.id, reason })
}

/**
 * Pins `handle` with its feet at `ground`, or where the pet stands. A pet that's up dismisses first and this pin waits
 * for it (D4), the latest pin winning; one still being created is retargeted. False for a handle with no shadow
 * (Quick, or closed), and the pet stays as it is.
 */
export function pin(handle: string, ground: Ground | null = null): boolean {
  if (!has(handle)) return false
  if (p && p.cursor !== null) {
    next = { handle, ground }
    // Nothing ended, so there's no outcome to hold.
    dismiss(p, 'close')
  } else if (leaving) next = { handle, ground }
  else open(handle, ground)
  return true
}

/**
 * A drag-out's drop (specs/M11-drag.md §5): the pet up, or its dismiss under way, goes in this tick with no animation
 * and nothing held or said, and `handle` hatches at `ground` in the same window. False as for `pin`.
 */
export function cut(handle: string, ground: Ground): boolean {
  if (!has(handle)) return false
  leaving?.cancel()
  leaving = next = null
  gens.clear()
  open(handle, ground)
  return true
}

/** The current `pinId`, which a resync replaces; null while the pet dismisses. */
export const pinned = (): string | null => p?.id ?? null

/** The session the pet is pinned to. */
export const pinnedHandle = (): string | null => p?.parent ?? null

/** Terminal exit, session close, Hide, companion off: the pet dismisses, then closes. One not up yet closes now. */
export function unpin(reason: UnpinReason): void {
  next = null
  if (leaving) return
  if (p && p.cursor !== null) return dismiss(p, reason)
  close()
}

/** The page finished the dismiss for `pinId`. */
export function dismissed(pinId: string): void {
  if (leaving?.id !== pinId) return
  const to = next
  leaving.cancel()
  leaving = next = null
  if (!to || !has(to.handle)) return close()
  open(to.handle, to.ground)
}

/** The pet is up for `pinId`: export its members at this moment and forward from here. */
export function ready(pinId: string): void {
  if (!transport || !p || p.id !== pinId || p.cursor !== null) return
  seed(p)
}

/** The pet applied everything through `seq`. */
export function ack(pinId: string, seq: number): void {
  if (!p || p.id !== pinId) return
  const pin = p
  while (pin.pending.length && pin.pending[0] <= seq) pin.pending.shift()
  pin.watchdog?.()
  pin.watchdog = pin.pending.length ? timer(ACK_MS, close) : null
}

tap((e) => {
  last = e.seq
  const f = e.source === 'host' ? e.fact : null
  if (f?.type === 'side-added') sides.set(f.side, f.parent)
  if (f?.type === 'side-removed') sides.delete(f.side)
  if (f?.type === 'handle-closed') sides.delete(f.handle)
  const pin = p
  if (!pin || pin.cursor === null) return
  if (f?.type === 'side-added') {
    if (f.parent === pin.parent) sync(pin, 'init', [f.side], [])
    return
  }
  if (f?.type === 'side-removed') {
    if (gens.has(f.side)) sync(pin, 'init', [], [f.side])
    return
  }
  if (f?.type === 'handle-closed') {
    if (f.handle === pin.parent) unpin(f.exit ? 'exit' : 'close')
    else if (gens.has(f.handle)) sync(pin, 'init', [], [f.handle])
    return
  }
  const at = e.source !== 'host' ? { handle: e.handleId, generation: e.generation } : f && 'handle' in f ? f : null
  if (at) {
    const g = gens.get(at.handle)
    // Not a member, or late output from a process the member already replaced.
    if (g === undefined || at.generation < g) return
    // The raw entry decides, as in the shadow: `process-replaced` doesn't project. The export already holds this entry.
    if (at.generation > g) return sync(pin, 'init', [at.handle], [])
  }
  const event = project(e)
  if (event) forward(pin, event)
})
