import type { PetApi } from '../../shared/pet-ipc'

/** The page's side of the relay. It answers `ready` for a pin only once `drawn` holds, so the window never shows empty. */
export function relay(api: PetApi, drawn: Promise<boolean>): void {
  let pin: string | null = null

  api.onPin((id) => {
    pin = id
    void drawn.then((ok) => ok && api.ready(id))
  })

  // ponytail: acks on receipt; once M9 restores and applies, ack only what has been applied.
  api.onActivity((m) => {
    // A sync starts its pin: a resync or a re-pin while up names a pinId that onPin hasn't delivered yet.
    if (m.type === 'sync') {
      pin = m.pinId
      return api.ack(m.pinId, m.seq)
    }
    if (m.pinId !== pin) return
    switch (m.type) {
      case 'entry':
        return api.ack(m.pinId, m.event.seq)
      case 'unpin':
        pin = null
    }
  })
}
