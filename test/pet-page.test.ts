// Boundary: the pet page's side of the relay (src/renderer/pet/relay.ts) fed by main's real relay and shadows, through
// a stand-in for the preload bridge. The page restores and applies into its own adapter and acks only what it applied.
import { closeShadow, openShadow } from '../src/main/pet/shadow.ts'
import { ack, connect, pin, ready, unpin } from '../src/main/pet/relay.ts'
import { fact, stamp, tap } from '../src/main/stream.ts'
import { apply, project, type Entry, type HostFact, type RelayMessage } from '../src/shared/pet.ts'
import type { PetApi } from '../src/shared/pet-ipc.ts'
import { PetActivityAdapter } from '../src/pet/lib/activity.mjs'
import { relay, type Page } from '../src/renderer/pet/relay.ts'
import { equal, ok } from './support/harness.mjs'

let now = 0
const s = (handleId: string, event: any, generation = 1): number => stamp({ source: 'session', handleId, generation, event })
const f = (x: HostFact): number => fact(x)
const norm = (x: unknown): string => JSON.stringify(x).replace(/\/background\/([^/"]+)\/\d+/g, '/background/$1')
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** The preload bridge: main's messages in, `ready` and `ack` out to main's relay, each ack with what the page held then. */
function bridge(page: Page) {
  let pinCb: (id: string) => void = () => {}
  let activityCb: (m: RelayMessage) => void = () => {}
  const acks: { pinId: string; seq: number; primary: string }[] = []
  const api: PetApi = {
    onPin: (cb) => ((pinCb = cb), () => {}),
    onActivity: (cb) => ((activityCb = cb), () => {}),
    ready,
    ack: (pinId, seq) => {
      acks.push({ pinId, seq, primary: page.adapter.snapshot(now).primary.action })
      ack(pinId, seq)
    }
  }
  relay(api, Promise.resolve(true), page)
  return { acks, pin: (id: string) => pinCb(id), send: (m: RelayMessage) => activityCb(m) }
}

function page() {
  const calls: string[] = []
  const p: Page = {
    adapter: new PetActivityAdapter({ now: () => now }),
    repinned: () => void calls.push('repinned'),
    suspend: () => void calls.push('suspend'),
    resume: () => void calls.push('resume'),
    applied: () => void calls.push('applied')
  }
  return { p, calls }
}

unpin()
let to: ReturnType<typeof bridge> | null = null
connect({ send: (m) => to?.send(m), lost: () => {}, timer: () => () => {} })

// Restore then apply equals live: a pet pinned mid-turn, through the real shadow export, matches an adapter fed every
// entry from the first, after each later step.
{
  const P = 'pg-p'
  const S = 'pg-s'
  const live = new PetActivityAdapter({ now: () => now })
  live.openSession(P, { generation: 1 })
  const feed = (e: Entry): void => {
    if (e.source === 'host' && e.fact.type === 'side-added') {
      live.openSession(e.fact.side, { generation: 1 })
      live.select(P, [e.fact.side])
      return
    }
    const p = project(e)
    if (!p) return
    if (p.source !== 'host') apply(live, p.handleId, p.generation, p)
    else if ('handle' in p.fact) apply(live, p.fact.handle, p.fact.generation, p)
  }
  const untap = tap(feed)
  openShadow(P)
  f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' })
  s(P, { type: 'message-start' })
  s(P, { type: 'thinking-delta', text: 'x' })
  s(P, { type: 'tool-use-start', id: 't1', name: 'Bash' })
  s(P, { type: 'tool-use-stop', id: 't1', input: { run_in_background: true } })
  s(P, { type: 'bg-task-started', taskId: 'b1', toolUseId: 't1', description: 'x', taskType: 'local_bash', runId: 'r1' })
  s(P, { type: 'tool-use-start', id: 't2', name: 'Bash' })
  s(P, { type: 'permission-request', requestId: 'p1', toolName: 'Bash', input: {}, toolUseId: 't2' })

  const { p, calls } = page()
  to = bridge(p)
  const id = pin(P)!
  to.pin(id)
  await tick()
  equal(p.adapter.snapshot(now).primary.owner, 'attention', 'page: the restore shows the pending permission')
  equal(to.acks.at(-1)?.pinId, id, 'page: the sync is acked under its pin')

  const splits: string[] = []
  const steps: (() => void)[] = [
    () => f({ type: 'attention-outcome', handle: P, generation: 1, requestId: 'p1', outcome: 'accepted' }),
    () => s(P, { type: 'tool-result', toolUseId: 't2', content: 'x', isError: false }),
    () => {
      openShadow(S)
      f({ type: 'side-added', parent: P, side: S })
    },
    () => f({ type: 'dispatch-accepted', handle: S, generation: 1, uuid: 's1' }),
    () => s(S, { type: 'permission-request', requestId: 'sp1', toolName: 'Read', input: {} }),
    () => s(P, { type: 'text-delta', text: 'x' }),
    () => s(P, { type: 'bg-task-notification', taskId: 'b1', status: 'completed', runId: 'r1' }),
    () => {
      s(P, { type: 'result', sessionId: 's', isError: false, result: 'ok', userMessageUuids: ['u1'] })
      f({ type: 'dispatch-retired', handle: P, generation: 1, uuids: ['u1'] })
    },
    () => f({ type: 'attention-outcome', handle: S, generation: 1, requestId: 'sp1', outcome: 'gone' }),
    () => f({ type: 'suspend' }),
    () => f({ type: 'resume' })
  ]
  steps.forEach((run, i) => {
    run()
    now += 250
    if (norm(p.adapter.snapshot(now)) !== norm(live.snapshot(now))) splits.push(`step ${i}`)
  })
  untap()
  equal(splits.join('; '), '', 'page: restore then apply matches live after every step')
  now += 1500
  equal(norm(p.adapter.snapshot(now)), norm(live.snapshot(now)), 'page: and past the last notice')
  equal(p.adapter.snapshot(now).primary.owner, 'idle', 'page: ending idle')
  ok(!calls.includes('repinned'), 'page: a member restored mid-pin is not a re-pin')
  equal(calls.filter((c) => c === 'suspend' || c === 'resume').join(), 'suspend,resume', 'page: sleep facts reach the clock, in order')

  // A re-pin while up closes the old members and asks for a hatch, once.
  const Q = 'pg-q'
  openShadow(Q)
  const next = pin(Q)!
  equal(calls.filter((c) => c === 'repinned').length, 1, 'page: a re-pin asks for a hatch')
  equal([...p.adapter.sessions.keys()].join(), Q, 'page: holding only the new pin')
  equal(to.acks.at(-1)?.pinId, next, 'page: acked under the new pin')
  unpin()
  equal(p.adapter.sessions.size, 0, 'page: unpin closes the members')
  for (const h of [P, S, Q]) {
    f({ type: 'handle-closed', handle: h, generation: 1 })
    closeShadow(h)
  }
}

// Ack only after apply: an entry's ack already sees it applied, a message that throws is never acked, and a stale
// pin's entry is neither applied nor acked.
{
  const { p, calls } = page()
  const b = bridge(p)
  const id = '00000000-0000-4000-8000-000000000001'
  b.pin(id)
  p.adapter.openSession('ak', { generation: 1 })
  const state = p.adapter.exportState('ak')
  p.adapter.closeSession('ak')
  b.send({ type: 'sync', pinId: id, seq: 1, mode: 'init', close: [], restore: [{ handle: 'ak', state }], parent: 'ak', sides: [] })
  b.send({ type: 'entry', pinId: id, event: { source: 'host', seq: 2, fact: { type: 'dispatch-accepted', handle: 'ak', generation: 1, uuid: 'u1' } } })
  b.send({ type: 'entry', pinId: id, event: { source: 'session', seq: 3, handleId: 'ak', generation: 1, event: { type: 'tool-use-start', id: 't1', name: 'Bash' } } })
  equal(b.acks.map((x) => x.seq).join(), '1,2,3', 'ack: the sync and each entry, by seq')
  equal(b.acks.at(-1)?.primary, 'bash', 'ack: sent once the entry it names is applied')
  equal(calls.join(), 'applied,applied,applied', 'ack: each after its apply')

  b.send({ type: 'entry', pinId: '00000000-0000-4000-8000-000000000002', event: { source: 'session', seq: 4, handleId: 'ak', generation: 1, event: { type: 'tool-result', toolUseId: 't1', isError: false } } })
  equal(b.acks.length, 3, 'ack: a stale pin is not acked')
  equal(p.adapter.snapshot(now).primary.action, 'bash', 'ack: nor applied')

  let threw = false
  try {
    b.send({ type: 'sync', pinId: id, seq: 5, mode: 'resync', close: [], restore: [{ handle: 'nope', state }], parent: 'nope', sides: [] })
  } catch {
    threw = true
  }
  ok(threw && b.acks.length === 3, 'ack: a sync that fails to restore is never acked')
}
