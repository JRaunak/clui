import type { PetActivityAdapter } from '../../pet/lib/activity.mjs'
import { apply, type UnpinReason } from '../../shared/pet'
import type { PetApi } from '../../shared/pet-ipc'

export type Page = {
  adapter: PetActivityAdapter
  /** A new pin replaced the one the page was showing; a resync or a member restore isn't one. */
  repinned(): void
  /** Main's sleep facts, which go through the clock. */
  suspend(): void
  resume(): void
  /** Main unpinned: play the dismiss, then call `done`. */
  dismiss(reason: UnpinReason, done: () => void): void
  /** After each message is applied, before it's acked. */
  applied(): void
}

/**
 * The page's side of the relay (ARCHITECTURE "Snapshot and cursor"). It answers `ready` for a pin only once `drawn`
 * holds, so the window never shows empty. A sync closes, restores in order (the parent first) and selects; entries
 * follow in `seq` order, as main sends them. An ack names only what has been applied: a message that throws is never
 * acked, and main's watchdog tears the pet down. An unpin closes everything and answers `dismissed` once the dismiss
 * has played; the next pin's sync then hatches.
 */
export function relay(api: PetApi, drawn: Promise<boolean>, page: Page): void {
  const a = page.adapter
  let pin: string | null = null
  let shown: string | null = null

  api.onPin((id) => {
    pin = id
    void drawn.then((ok) => ok && api.ready(id))
  })

  api.onActivity((m) => {
    // A sync starts its pin: a resync or a re-pin while up names a pinId that onPin hasn't delivered yet.
    if (m.type === 'sync') {
      pin = m.pinId
      for (const h of m.close) a.closeSession(h)
      for (const r of m.restore) a.restore(r.handle, r.state, { mode: m.mode })
      a.select(m.parent, m.sides)
      const repin = !!shown && shown !== m.pinId && m.mode === 'init'
      shown = m.pinId
      if (repin) page.repinned()
      page.applied()
      return api.ack(m.pinId, m.seq)
    }
    if (m.pinId !== pin) return
    if (m.type === 'unpin') {
      for (const h of [...a.sessions.keys()]) a.closeSession(h)
      pin = null
      page.dismiss(m.reason, () => api.dismissed(m.pinId))
      return page.applied()
    }
    const e = m.event
    if (e.source !== 'host') apply(a, e.handleId, e.generation, e)
    else if (e.fact.type === 'suspend') page.suspend()
    else if (e.fact.type === 'resume') page.resume()
    else if ('handle' in e.fact) apply(a, e.fact.handle, e.fact.generation, e)
    page.applied()
    api.ack(m.pinId, e.seq)
  })
}
