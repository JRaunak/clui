import type { PetApi } from '../../shared/pet-ipc'

declare global {
  interface Window {
    pet: PetApi
  }
}

let pin: string | null = null

window.pet.onPin((id) => {
  pin = id
  window.pet.ready(id)
})

// ponytail: acks on receipt; once M8/M9 restore and apply, ack only what has been applied.
window.pet.onActivity((m) => {
  // A sync starts its pin: a resync or a re-pin while up names a pinId that onPin hasn't delivered yet.
  if (m.type === 'sync') {
    pin = m.pinId
    return window.pet.ack(m.pinId, m.seq)
  }
  if (m.pinId !== pin) return
  switch (m.type) {
    case 'entry':
      return window.pet.ack(m.pinId, m.event.seq)
    case 'unpin':
      pin = null
  }
})
