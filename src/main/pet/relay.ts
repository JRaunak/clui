/**
 * The pin and its transport to the pet (ARCHITECTURE "Snapshot and cursor", "Transport"): membership from the side
 * facts, snapshot-then-forward in one synchronous step, presence coalescing, the queue bound with resync, and the ack
 * watchdog. The pet window is M7's; until then nothing connects a transport.
 */
import { randomUUID } from 'node:crypto'
import type { ExportedState } from '../../pet/lib/activity.mjs'
import { project, type PetEvent } from '../../shared/pet'
import { tap } from '../stream'
// Evaluated first, so the shadow's tap is registered before this module's and an export taken in it at `seq` S holds S.
import { exportState, has } from './shadow'

export type Restore = { handle: string; state: ExportedState }

/**
 * `sync`: close each of `close`, restore each of `restore` in order (the parent first) with `mode`, then
 * `select(parent, sides)`. Entries follow with a higher `seq`. The pet acks a sync or entry by `seq` under its `pinId`.
 */
export type RelayMessage =
  | { type: 'sync'; pinId: string; seq: number; mode: 'init' | 'resync'; close: string[]; restore: Restore[]; parent: string; sides: string[] }
  | { type: 'entry'; pinId: string; event: PetEvent }
  | { type: 'unpin'; pinId: string }

export type Transport = {
  send: (m: RelayMessage) => void
  /** No ack came for 10 s while messages were pending, and the relay has unpinned: destroy the window. */
  lost: () => void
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
let up = false
let p: Pin | null = null

export function connect(t: Transport): void {
  transport = t
}

const timer = (ms: number, fn: () => void): (() => void) => (transport?.timer ?? timeout)(ms, fn)

function send(pin: Pin, m: RelayMessage, seq: number): void {
  transport?.send(m)
  pin.pending.push(seq)
  pin.watchdog ??= timer(ACK_MS, lost)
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

function release(): Pin | null {
  const pin = p
  pin?.window?.()
  pin?.watchdog?.()
  p = null
  up = false
  gens.clear()
  return pin
}

function lost(): void {
  release()
  transport?.lost()
}

function seed(pin: Pin): void {
  if (!exportState(pin.parent)) return unpin()
  const members = [...sides].flatMap(([side, parent]) => (parent === pin.parent ? [side] : []))
  sync(pin, 'init', [pin.parent, ...members], [...gens.keys()])
}

/**
 * Pins `handle`, returning its `pinId`. With the pet already up, the old members close and the new ones restore now;
 * else at `ready`. Null for a handle with no shadow (Quick, or closed), and the current pin stays.
 */
export function pin(handle: string): string | null {
  if (!has(handle)) return null
  p?.window?.()
  p?.watchdog?.()
  const pin: Pin = { id: randomUUID(), parent: handle, cursor: null, pending: [], held: new Map(), window: null, watchdog: null }
  p = pin
  if (up) seed(pin)
  return pin.id
}

/** The pet is dismissed: it closes what it holds, and the next pin waits for its `ready`. */
export function unpin(): void {
  // Once the pet is up it holds the pin or waits on it, even when the seed found the parent already gone.
  const wasUp = up
  const pin = release()
  if (pin && wasUp) transport?.send({ type: 'unpin', pinId: pin.id })
}

/** The pet is up for `pinId`: export its members at this moment and forward from here. */
export function ready(pinId: string): void {
  if (!transport || !p || p.id !== pinId || p.cursor !== null) return
  up = true
  seed(p)
}

/** The pet applied everything through `seq`. */
export function ack(pinId: string, seq: number): void {
  if (!p || p.id !== pinId) return
  const pin = p
  while (pin.pending.length && pin.pending[0] <= seq) pin.pending.shift()
  pin.watchdog?.()
  pin.watchdog = pin.pending.length ? timer(ACK_MS, lost) : null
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
    if (f.handle === pin.parent) unpin()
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
