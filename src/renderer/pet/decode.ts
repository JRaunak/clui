/**
 * Decoded strips under one cap. What the drawing step can rely on:
 * - `want(strips)` names everything the pet needs now: the displayed action's `reach`, what plays next, and during a
 *   swap both avatars' sets. It reserves whatever isn't resident or decoding. It's all-or-nothing: false changes
 *   nothing, so the old avatar stays.
 * - Wanted strips are pinned. A later `want` without them closes them; nothing unwanted is cached.
 * - Bytes are the caller's decoded bytes (`decodedSourceBytes` of what it keeps). Resident and reserved (queued or
 *   decoding) count against one cap.
 * - At most 2 decodes run at once. `done(url, ok)` fires when a wanted decode settles; poke the clock from it.
 * - A decode that lands unwanted releases its reservation and closes its bitmap. A dropped strip and `close()` close too.
 *   After `close()` nothing fires, and decodes still running close their bitmaps when they land.
 */
import type { Frame, Manifest, TransitionPlayer } from '../../pet/vendor/upstream/transition-player-v2.mjs'

export const CAP = 96 * 2 ** 20
const RUNNING = 2

export type Strip = { url: string; bytes: number }
export type Bitmap = { close(): void }
export type Strips<B extends Bitmap, S extends Strip = Strip> = {
  want(strips: S[]): boolean
  get(url: string): B | undefined
  usage(): { resident: number; reserved: number }
  close(): void
}

/** Sources an action can show, its cleanup paths included; a cleanup never borrows another action's (M1.8). */
export function reach(m: Manifest, action: string): string[] {
  const paths = (m.reviewTransitionPolicy[action] as { interruptionPaths?: Record<string, Frame[][]> } | undefined)?.interruptionPaths
  const frames = [...Object.values(m.actions[action].phases).flatMap((p) => p.frames), ...Object.values(paths ?? {}).flat(2)]
  if (action === 'dismiss') frames.push(m.reviewTransitionPolicy.dismiss.terminalFrame)
  return [...new Set(frames.map((f) => f.source))]
}

type Reacher = Pick<TransitionPlayer, 'manifest' | 'id' | 'pending' | 'dismissed'>

/** What the player can reach from here: its action and cancel target, what's pending, idle, and dismiss's terminal frame. */
export function reachable(p: Reacher): string[] {
  return [...new Set([p.id, p.manifest.actions[p.id].onCancel, ...(p.pending ? [p.pending.id] : []), ...(p.dismissed ? ['dismiss'] : []), 'idle'])]
}

/**
 * Follows the player into `pin`, which pins a set of actions all-or-nothing. Each change keeps what the one before it
 * reached, so an action, idle and the action again closes nothing the next round decodes: closing it on idle
 * re-decoded the action every round (M8.5 state C, +437 MB). When the two don't fit together, only what's reachable now.
 */
export function follower(pin: (actions: string[]) => boolean) {
  let key = ''
  let held: string[] = []
  return {
    /** What a show of the same player keeps. */
    live: (p: Reacher): string[] => [...new Set([...reachable(p), ...held])],
    follow(p: Reacher, force = false): void {
      const k = `${p.id}|${p.pending?.id}|${p.dismissed}`
      if (k === key && !force) return
      const now = reachable(p)
      if (!pin([...new Set([...now, ...held])]) && !pin(now)) return
      key = k
      held = now
    },
    /** A new player, held to the actions its show admitted, so a hatch keeps what it hands to. */
    reset(actions: string[]): void {
      key = ''
      held = actions
    }
  }
}

export function strips<B extends Bitmap, S extends Strip = Strip>(o: {
  decode: (strip: S) => Promise<B>
  done: (url: string, ok: boolean) => void
  cap?: number
}): Strips<B, S> {
  const cap = o.cap ?? CAP
  // Insertion order is decode order.
  const slots = new Map<string, { strip: S; bytes: number; bitmap: B | null; started: boolean }>()
  let wanted = new Set<string>()
  let running = 0
  let dead = false

  const used = (): number => [...slots.values()].reduce((n, s) => n + s.bytes, 0)

  function pump(): void {
    for (const [url, s] of slots) {
      if (running >= RUNNING) return
      if (s.started || !wanted.has(url)) continue
      s.started = true
      running++
      o.decode(s.strip).then(
        (b) => land(url, s, b),
        () => land(url, s, null)
      )
    }
  }

  function land(url: string, s: { bitmap: B | null }, b: B | null): void {
    running--
    if (dead) return b?.close()
    if (!wanted.has(url) || !b) {
      b?.close()
      slots.delete(url)
      if (b === null && wanted.has(url)) o.done(url, false)
    } else {
      s.bitmap = b
      o.done(url, true)
    }
    pump()
  }

  return {
    want(list) {
      if (dead) return false
      const next = new Map(list.map((s) => [s.url, s]))
      let need = 0
      for (const [url, s] of next) if (!slots.has(url)) need += s.bytes
      // A running decode can't be freed; everything else unwanted goes.
      const drop = [...slots].filter(([url, s]) => !next.has(url) && (!s.started || !!s.bitmap))
      if (drop.reduce((n, [, s]) => n + s.bytes, cap - used()) < need) return false
      for (const [url, s] of drop) {
        s.bitmap?.close()
        slots.delete(url)
      }
      wanted = new Set(next.keys())
      for (const [url, strip] of next) if (!slots.has(url)) slots.set(url, { strip, bytes: strip.bytes, bitmap: null, started: false })
      pump()
      return true
    },
    get: (url) => slots.get(url)?.bitmap ?? undefined,
    usage() {
      let resident = 0
      let reserved = 0
      for (const s of slots.values()) {
        if (s.bitmap) resident += s.bytes
        else reserved += s.bytes
      }
      return { resident, reserved }
    },
    close() {
      dead = true
      for (const s of slots.values()) s.bitmap?.close()
      slots.clear()
    }
  }
}
