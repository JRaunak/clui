// Boundary: the pet page's side of the relay (src/renderer/pet/relay.ts) fed by main's real relay and shadows, through
// a stand-in for the preload bridge. The page restores and applies into its own adapter and acks only what it applied.
import { closeShadow, openShadow } from '../src/main/pet/shadow.ts'
import { ack, connect, cut, dismissed, pin, pinned, ready, reset, unpin } from '../src/main/pet/relay.ts'
import { fact, stamp, tap } from '../src/main/stream.ts'
import { apply, project, type Entry, type HostFact, type RelayMessage } from '../src/shared/pet.ts'
import type { PetApi } from '../src/shared/pet-ipc.ts'
import { PetActivityAdapter } from '../src/pet/lib/activity.mjs'
import { relay, type Page } from '../src/renderer/pet/relay.ts'
import { teller } from '../src/shared/pet-label.ts'
import { equal, ok } from './support/harness.mjs'

let now = 0
const s = (handleId: string, event: any, generation = 1): number => stamp({ source: 'session', handleId, generation, event })
const f = (x: HostFact): number => fact(x)
const norm = (x: unknown): string => JSON.stringify(x).replace(/\/background\/([^/"]+)\/\d+/g, '/background/$1')
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

/** Main's side and the page's, in the order they happened, for the re-pin order. */
const order: string[] = []

/** The preload bridge: main's messages in, `ready` and `ack` out to main's relay, each ack with what the page held then. */
function bridge(page: Page) {
  let pinCb: (id: string) => void = () => {}
  let activityCb: (m: RelayMessage) => void = () => {}
  const acks: { pinId: string; seq: number; primary: string }[] = []
  const api: PetApi = {
    onPin: (cb) => ((pinCb = cb), () => {}),
    onActivity: (cb) => ((activityCb = cb), () => {}),
    ready: (id) => {
      order.push('ready')
      ready(id)
    },
    ack: (pinId, seq) => {
      acks.push({ pinId, seq, primary: page.adapter.snapshot(now).primary.action })
      ack(pinId, seq)
    },
    dismissed: (id) => {
      order.push('dismissed')
      dismissed(id)
    },
    announce: () => {}
  }
  relay(api, Promise.resolve(true), page)
  return {
    acks,
    pin: (id: string) => pinCb(id),
    send: (m: RelayMessage) => {
      order.push(m.type)
      activityCb(m)
    }
  }
}

/** `held` keeps the dismiss playing until the test calls `finish`. */
function page() {
  const calls: string[] = []
  const reasons: string[] = []
  let held: (() => void) | null = null
  const p: Page = {
    adapter: new PetActivityAdapter({ now: () => now }),
    repinned: () => {
      calls.push('repinned')
      order.push('hatch')
    },
    dismiss: (reason, done) => {
      calls.push('dismiss')
      reasons.push(reason)
      held = done
    },
    cut: () => {
      calls.push('cut')
      order.push('hatch')
      return Promise.resolve(true)
    },
    suspend: () => void calls.push('suspend'),
    resume: () => void calls.push('resume'),
    applied: () => void calls.push('applied')
  }
  return { p, calls, reasons, finish: () => held?.() }
}

reset()
let to: ReturnType<typeof bridge> | null = null
let closes = 0
connect({
  send: (m) => to?.send(m),
  open: (id) => {
    order.push('open')
    to?.pin(id)
  },
  close: () => void closes++,
  timer: () => () => {}
})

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

  const { p, calls, reasons, finish } = page()
  to = bridge(p)
  pin(P)
  const id = pinned()!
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

  // Re-pin while up (D4): dismiss where it stands, dismissed, the window opens under a new pinId, its ready restores,
  // then the hatch, once.
  const Q = 'pg-q'
  openShadow(Q)
  order.length = 0
  pin(Q)
  equal(p.adapter.sessions.size, 0, 'page: the unpin closes the old members')
  ok(calls.slice(-2).join() === 'dismiss,applied' && pinned() === null, 'page: and plays the dismiss, with nothing pinned meanwhile')
  finish()
  await tick()
  const next = pinned()!
  equal(order.join(' > '), 'unpin > dismissed > open > ready > sync > hatch', 'page: re-pin order')
  ok(!!next && next !== id, 'page: under a new pinId')
  equal(calls.filter((c) => c === 'repinned').length, 1, 'page: one hatch')
  equal([...p.adapter.sessions.keys()].join(), Q, 'page: holding only the new pin')
  equal(to.acks.at(-1)?.pinId, next, 'page: acked under the new pin')
  unpin('off')
  finish()
  ok(p.adapter.sessions.size === 0 && closes === 1, 'page: unpin closes the members, and the window once the dismiss ends')
  equal(reasons.join(), 'close,off', 'page: a re-pin dismisses as a close, and the unpin keeps its reason')
  for (const h of [P, S, Q]) {
    f({ type: 'handle-closed', handle: h, generation: 1, exit: false })
    closeShadow(h)
  }
}

// A drag-out's drop cuts: the page gets a new pin with no unpin, drops the old members, hatches, and only then answers
// ready; the sync after isn't a second hatch. A cut during a dismiss drops the dismiss's answer.
{
  const A = 'pc-a'
  const B = 'pc-b'
  const { p, calls, finish } = page()
  to = bridge(p)
  for (const h of [A, B]) openShadow(h)
  pin(A)
  await tick()
  equal([...p.adapter.sessions.keys()].join(), A, 'cut: the pet holds the pin up')
  order.length = 0
  calls.length = 0
  cut(B, { centerX: 400, floorY: 600 })
  await tick()
  equal(order.join(' > '), 'open > hatch > ready > sync', 'cut: order, with no unpin or dismiss')
  equal([...p.adapter.sessions.keys()].join(), B, 'cut: holding only the new pin')
  ok(calls.filter((c) => c === 'cut').length === 1 && !calls.includes('repinned') && !calls.includes('dismiss'), 'cut: one hatch, the cut')

  unpin('exit')
  ok(calls.at(-2) === 'dismiss' && p.adapter.sessions.size === 0, 'cut: an unpin dismisses')
  order.length = 0
  closes = 0
  cut(A, { centerX: 500, floorY: 600 })
  await tick()
  equal(order.join(' > '), 'open > hatch > ready > sync', 'cut: mid-dismiss, the page hatches at once')
  finish()
  ok(!order.includes('dismissed') && closes === 0 && [...p.adapter.sessions.keys()].join() === A, "cut: the cut dismiss's late end answers nothing")
  unpin('off')
  finish()
  closes = 0
  for (const h of [A, B]) {
    f({ type: 'handle-closed', handle: h, generation: 1, exit: false })
    closeShadow(h)
  }
}

// The pill through a dismiss, with the page's clock as a poke after each message: a dead CLI's outcome, spoken once
// when its exit lands, stays up until the dismiss ends; a user close or the companion off clears it at the start and
// says nothing.
{
  const run = (reason: 'exit' | 'close' | 'off') => {
    const H = `pg-${reason}`
    const said: string[] = []
    const drawn: string[] = []
    const tell = teller((u) => void said.push(u.phrase))
    const draw = (): void => void drawn.push(tell.words(p.p.adapter.snapshot(now), 1))
    const p = page()
    p.p.applied = draw
    p.p.dismiss = (r, done) => {
      tell.hold(r === 'exit')
      p.reasons.push(r)
      p.finish = done
    }
    to = bridge(p.p)
    openShadow(H)
    pin(H)
    ready(pinned()!)
    f({ type: 'dispatch-accepted', handle: H, generation: 1, uuid: 'u1' })
    s(H, { type: 'message-start' })
    closes = 0
    if (reason === 'exit') {
      s(H, { type: 'process-exit', code: 0 })
      f({ type: 'handle-closed', handle: H, generation: 1, exit: true })
    } else if (reason === 'close') f({ type: 'handle-closed', handle: H, generation: 1, exit: false })
    else unpin('off')
    const at = drawn.length
    now += 5000
    draw()
    p.finish()
    closeShadow(H)
    return { said, drawn, at, reasons: p.reasons, tell }
  }

  const exit = run('exit')
  equal(exit.reasons.join(), 'exit', 'pill: a dead CLI unpins with exit')
  equal(exit.drawn.at(exit.at - 2), 'Session ended', 'pill: the exit shows its outcome')
  equal(exit.drawn.slice(exit.at - 1).join(' | '), 'Session ended | Session ended', 'pill: and holds it from the unpin through the dismiss, past its lease')
  equal(exit.said.join(), 'Session ended', 'pill: spoken once, when the exit lands')

  for (const r of ['close', 'off'] as const) {
    const x = run(r)
    equal(x.reasons.join(), r, `pill: ${r} unpins with ${r}`)
    ok(!!x.drawn.at(x.at - 2), `pill: ${r} had a label up`)
    equal(x.drawn.slice(x.at - 1).join(' | '), ' | ', `pill: ${r} clears at the start of the dismiss`)
    equal(x.said.length, 0, `pill: ${r} says nothing`)
  }
  closes = 0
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
