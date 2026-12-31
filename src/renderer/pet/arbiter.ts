/**
 * The host arbiter (ARCHITECTURE "Host arbiter"), the source the player reads. `underlying` is the adapter's snapshot,
 * untouched; the player is given it with `primary` replaced by the one host candidate while that wins. The pose reads
 * what's presented. Every word the pet shows or speaks reads `underlying`.
 */
import type { PetActivityAdapter, Snapshot } from '../../pet/lib/activity.mjs'
import type { Episode, TransitionPlayer } from '../../pet/vendor/upstream/transition-player-v2.mjs'

/**
 * Host actions share one candidate slot, ranked dismiss > pickup/held/landing > swap > hatch > drop > petting >
 * ambient. Each row is a finite action over everything the adapter shows, attention included.
 */
const ROWS = {
  hatch: { rank: 1, action: 'hatch' },
  // The page replaces the player for a swap, and the new one hatches over the same session state.
  swap: { rank: 2, action: 'hatch' },
  // Never cancelled and never done: the player holds its terminal frame until the next pin's hatch.
  dismiss: { rank: 4, action: 'dismiss' }
} as const

export type Host = keyof typeof ROWS

export type Arbiter = Pick<PetActivityAdapter, 'now' | 'endings'> & {
  snapshot(at?: number): Snapshot
  request(kind: Host): void
  /** Forgets the host action and the snapshot, for a cut: the next player starts from nothing. */
  clear(): void
  /** The adapter's snapshot from the latest update; null before the first. */
  readonly underlying: Snapshot | null
}

export function arbiter(a: PetActivityAdapter, player: () => TransitionPlayer | null): Arbiter {
  let want: { kind: Host; action: string; episode: string } | null = null
  let seen = false
  let n = 0
  let underlying: Snapshot | null = null
  const on = (p: TransitionPlayer, e: Episode): boolean => p.episode === e || p.pending?.episode === e

  return {
    now: a.now,
    endings: a.endings,
    get underlying() {
      return underlying
    },
    request(kind) {
      if (want && ROWS[want.kind].rank > ROWS[kind].rank && !(kind === 'hatch' && player()?.dismissed)) return
      want = { kind, action: ROWS[kind].action, episode: `host/${kind}/${++n}` }
      seen = false
    },
    clear() {
      want = underlying = null
      seen = false
    },
    snapshot(at) {
      const u = (underlying = a.snapshot(at))
      const p = player()
      // Done once the player has been on it and moved off. Its sample can start late behind a cleanup, so no duration
      // says when (M1.6).
      if (want && p && want.kind !== 'dismiss') {
        if (on(p, want.episode)) seen = true
        else if (seen) want = null
      }
      if (!want) return u
      // `notice`, never `operation`: the player's generic-tool fallback would replace a host action.
      return { ...u, primary: { ...u.primary, action: want.action, episode: want.episode, owner: 'notice' } }
    }
  }
}
