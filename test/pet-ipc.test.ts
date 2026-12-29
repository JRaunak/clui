// Boundary: per-window IPC trust (E5). The app's bridge answers only the main window's top frame, the pet's channels
// only the live pet window's, each with a validated payload. Then the pet page's side of the same channels.
import type { IpcMainEvent, WebContents } from 'electron'
import { petIpc } from '../src/main/pet/ipc.ts'
import { petContents, setPetContents } from '../src/main/pet/window.ts'
import { fromContents } from '../src/main/trust.ts'
import { relay } from '../src/renderer/pet/relay.ts'
import { PetChannels, type PetApi } from '../src/shared/pet-ipc.ts'
import type { RelayMessage } from '../src/shared/pet.ts'
import { PetActivityAdapter } from '../src/pet/lib/activity.mjs'
import { equal, ok } from './support/harness.mjs'

type Fake = WebContents & { destroy: () => void }
function contents(): Fake {
  let dead = false
  return { mainFrame: {}, isDestroyed: () => dead, destroy: () => void (dead = true) } as unknown as Fake
}
const from = (wc: WebContents, senderFrame: unknown = wc.mainFrame): IpcMainEvent => ({ sender: wc, senderFrame }) as unknown as IpcMainEvent

const main = contents()
let pet = contents()
setPetContents(pet)

const handlers = new Map<string, (e: IpcMainEvent, ...args: unknown[]) => void>()
const got: string[] = []
petIpc({ on: (ch: string, fn: (e: IpcMainEvent, ...args: unknown[]) => void) => handlers.set(ch, fn) } as never, (e) => fromContents(e, petContents()), {
  ready: (id) => got.push(`ready ${id}`),
  ack: (id, seq) => got.push(`ack ${id} ${seq}`),
  dismissed: (id) => got.push(`dismissed ${id}`),
  announce: (phrase, attention) => got.push(`announce ${phrase} ${attention}`)
})
const send = (ch: string, e: IpcMainEvent, ...args: unknown[]): string[] => {
  got.length = 0
  handlers.get(ch)!(e, ...args)
  return [...got]
}
const PIN = '0b7f6c1e-3d2a-4c5b-9e8f-1a2b3c4d5e6f'

ok(fromContents(from(main), main), 'trust: the main window top frame reaches the app bridge')
ok(!fromContents(from(pet), main), 'trust: an app channel from the pet is rejected')
ok(!fromContents(from(main, {}), main), 'trust: a main-window subframe is rejected')
ok(!fromContents(from(main, null), main), 'trust: a null senderFrame is rejected')
ok(!fromContents(from(main), null), 'trust: with no window, nothing passes')
{
  const gone = contents()
  gone.destroy()
  ok(!fromContents(from(gone), gone), "trust: a destroyed window's stale sender is rejected")
}

equal(send(PetChannels.ready, from(pet), PIN).join(), `ready ${PIN}`, 'pet: ready from the pet reaches the relay')
equal(send(PetChannels.ack, from(pet), PIN, 0).join(), `ack ${PIN} 0`, 'pet: an ack at seq 0 reaches the relay')
equal(send(PetChannels.ready, from(main), PIN).length, 0, 'pet: a pet channel from the main window is rejected')
equal(send(PetChannels.dismissed, from(pet), PIN).join(), `dismissed ${PIN}`, 'pet: dismissed from the pet reaches the relay')
equal(send(PetChannels.dismissed, from(main), PIN).length, 0, 'pet: dismissed from the main window is rejected')
equal(send(PetChannels.announce, from(pet), 'Needs approval (2)', true).join(), 'announce Needs approval (2) true', 'pet: a phrase from the pet reaches main')
equal(send(PetChannels.announce, from(main), 'Done', false).length, 0, 'pet: an announce from the main window is rejected')
equal(send(PetChannels.ack, from(pet, {}), PIN, 3).length, 0, 'pet: a pet subframe is rejected')
equal(send(PetChannels.ack, from(pet, null), PIN, 3).length, 0, 'pet: a pet event with no senderFrame is rejected')
for (const [what, args] of [
  ['ready, a non-uuid pin', [PetChannels.ready, 'pin']],
  ['ready, a number', [PetChannels.ready, 7]],
  ['ack, a non-uuid pin', [PetChannels.ack, 'pin', 3]],
  ['ack, a negative seq', [PetChannels.ack, PIN, -1]],
  ['ack, a fractional seq', [PetChannels.ack, PIN, 1.5]],
  ['ack, a string seq', [PetChannels.ack, PIN, '3']],
  ['ack, no seq', [PetChannels.ack, PIN]],
  ['dismissed, a non-uuid pin', [PetChannels.dismissed, 'pin']],
  ['dismissed, no pin', [PetChannels.dismissed]],
  ['announce, session text', [PetChannels.announce, 'cat ~/.ssh/id_rsa', false]],
  ['announce, a phrase with a path', [PetChannels.announce, 'Added: notes.txt', false]],
  ['announce, a count on a notice', [PetChannels.announce, 'Done (2)', false]],
  ['announce, a number', [PetChannels.announce, 7, false]],
  ['announce, no attention flag', [PetChannels.announce, 'Done']],
  ['announce, a string flag', [PetChannels.announce, 'Done', 'true']]
] as const) {
  const [ch, ...rest] = args
  equal(send(ch, from(pet), ...rest).length, 0, `pet: malformed payload rejected (${what})`)
}

const stale = pet
pet = contents()
setPetContents(pet)
equal(send(PetChannels.ready, from(stale), PIN).length, 0, "pet: a replaced pet window's sender is rejected")
pet.destroy()
equal(send(PetChannels.ready, from(pet), PIN).length, 0, "pet: a destroyed pet's stale sender is rejected")
ok(petContents() === null, 'pet: a destroyed pet has no contents')
setPetContents(null)

// The page's side: a sync carries its own pinId, which a resync or a re-pin while up changes before any onPin.
{
  const on: Partial<{ pin: (id: string) => void; activity: (m: RelayMessage) => void }> = {}
  const out: string[] = []
  const api: PetApi = {
    onPin: (cb) => ((on.pin = cb), () => {}),
    onActivity: (cb) => ((on.activity = cb), () => {}),
    ready: (id) => void out.push(`ready ${id}`),
    ack: (id, seq) => void out.push(`ack ${id} ${seq}`),
    dismissed: (id) => void out.push(`dismissed ${id}`),
    announce: () => {}
  }
  const adapter = new PetActivityAdapter()
  adapter.openSession('p')
  const reasons: string[] = []
  const page = { adapter, repinned() {}, suspend() {}, resume() {}, applied() {}, dismiss: (reason: string, done: () => void) => (reasons.push(reason), done()) }
  relay(api, Promise.resolve(true), page)
  const OTHER = '1c8e7d2f-4e3b-4d6c-8f9a-2b3c4d5e6f70'
  const sync = (pinId: string, seq: number): RelayMessage => ({ type: 'sync', pinId, seq, mode: 'resync', close: [], restore: [], parent: 'p', sides: [] })
  const entry = (pinId: string, seq: number): RelayMessage => ({ type: 'entry', pinId, event: { source: 'host', seq, fact: { type: 'resume' } } })
  on.pin!(PIN)
  await Promise.resolve()
  on.activity!(sync(PIN, 1))
  on.activity!(sync(OTHER, 5))
  on.activity!(entry(OTHER, 6))
  on.activity!(entry(PIN, 7))
  equal(out.join(), [`ready ${PIN}`, `ack ${PIN} 1`, `ack ${OTHER} 5`, `ack ${OTHER} 6`].join(), 'page: a sync under a new pinId is adopted and acked, and entries for the old pin are dropped')
  out.length = 0
  on.activity!({ type: 'unpin', pinId: PIN, reason: 'close' })
  on.activity!(entry(OTHER, 8))
  on.activity!({ type: 'unpin', pinId: OTHER, reason: 'exit' })
  on.activity!(entry(OTHER, 9))
  equal(out.join(), [`ack ${OTHER} 8`, `dismissed ${OTHER}`].join(), "page: an unpin for another pin is ignored; its own is answered with dismissed under that pin, and nothing's acked after")
  equal(reasons.join(), 'exit', 'page: the dismiss gets its unpin reason')

  out.length = 0
  relay(api, Promise.resolve(false), page)
  on.pin!(PIN)
  await Promise.resolve()
  equal(out.join(), '', 'page: no ready for a pin while nothing is drawn')
}
