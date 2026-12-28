/**
 * The one owner of time in the pet renderer. Every `player.update` and every draw happens in a wake, and a wake comes
 * from the timer or from `poke()`. What the drawing step can rely on:
 * - `draw(frame, label)` runs at start and then only when the presented frame or the label changed, always after the
 *   update that produced it. Nothing else draws.
 * - Call `poke()` after applying a relay entry, requesting a host action, or a decode completing; never from `draw`.
 * - `now` is the adapter's own clock: `nextDeadline` and leases are in its time.
 * - The source behind the player re-evaluates its host candidate in `snapshot()`. When an update drops the player to
 *   idle under a non-idle primary (a finite sample ended), the clock updates once more with 0 before drawing, so no
 *   idle frame shows between a host action and the work under it.
 * - `suspend()` and `resume()` are main's facts, applied in stream order with the entries around them. While
 *   suspended, frame and deadline wakes stop and only phase ends wake. `resume()` ends the notices showing at suspend,
 *   gives those cued since a whole lease, and updates before it draws, so nothing that expired while asleep shows.
 *   A clock started while the page is suspended starts with `asleep`: its adapter is asleep already, and leases
 *   that ran out before the suspend would otherwise wake it every 0 ms until resume.
 * - `reduce(stills)` switches reduced motion live; `reduce(null)` restores motion. Reduced motion draws one still per
 *   action and stops frame wakes, while phase ends and deadlines still wake so finite actions complete.
 * - `dismissed()` runs once in the wake where the player finishes a dismiss, under reduced motion too.
 * - `stop()` cancels the pending wake; the clock does nothing after it.
 */
import type { PetActivityAdapter, PetActivityPlayer } from '../../pet/lib/activity.mjs'
import { samplePhase } from '../../pet/vendor/upstream/frame-playback.mjs'
import { reducedMotionFrame, type StillEntry } from '../../pet/vendor/upstream/roster-renderer-v1.mjs'
import type { Frame, Phase } from '../../pet/vendor/upstream/transition-player-v2.mjs'

type Presented = ReturnType<PetActivityPlayer['update']>
export type Stills = Pick<StillEntry, 'actions'>

export type Timer = (fn: () => void, ms: number) => () => void

export type Clock = { poke(): void; suspend(): void; resume(): void; reduce(stills: Stills | null): void; stop(): void }

const timeout: Timer = (fn, ms) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

const total = (p: Phase): number => p.durationsMs.reduce((a, b) => a + b, 0)

export function startClock(o: {
  player: Pick<PetActivityPlayer, 'player' | 'update'>
  adapter: Pick<PetActivityAdapter, 'suspend' | 'resume'>
  now: () => number
  label: (s: Presented) => string
  draw: (frame: Frame, label: string) => void
  dismissed?: () => void
  stills?: Stills | null
  asleep?: boolean
  timer?: Timer
}): Clock {
  const timer = o.timer ?? timeout
  let stills = o.stills ?? null
  let last = o.now()
  let cancel: (() => void) | null = null
  let asleep = !!o.asleep
  let dead = false
  let frame: Frame | null = null
  let label: string | null = null
  let gone = false

  function wake(): void {
    if (dead) return
    cancel?.()
    cancel = null
    const at = o.now()
    const p = o.player.player
    const before = p.episode
    let s = o.player.update(at - last, at)
    last = at
    if (p.episode !== before && p.id === 'idle' && s.primary.action !== 'idle') s = o.player.update(0, at)
    if (s.dismissed && !gone) o.dismissed?.()
    gone = s.dismissed

    const f = stills ? reducedMotionFrame(p, stills) : s.frame
    const l = o.label(s)
    if (f.source !== frame?.source || f.index !== frame.index || l !== label) {
      frame = f
      label = l
      o.draw(f, l)
    }

    const ph = p.phase()
    const end = ph.playback === 'once' ? total(ph) - p.elapsed : Infinity
    // Leases don't run while asleep, so a deadline then would wake to nothing, over and over.
    const ms = Math.min(asleep ? Infinity : s.nextDeadline - at, end, stills || asleep ? Infinity : (samplePhase(ph, p.elapsed).nextChangeMs ?? Infinity))
    if (ms < Infinity) cancel = timer(wake, Math.max(0, Math.ceil(ms)))
  }

  wake()
  return {
    poke: wake,
    suspend() {
      asleep = true
      o.adapter.suspend()
      wake()
    },
    resume() {
      asleep = false
      o.adapter.resume(o.now())
      wake()
    },
    reduce(next) {
      stills = next
      wake()
    },
    stop() {
      dead = true
      cancel?.()
      cancel = null
    }
  }
}
