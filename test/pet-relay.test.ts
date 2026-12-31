// Boundary: main's pet relay. A fork instance stands in for the pet: it applies the relay's messages as the pet will
// (close, restore in order, select, then entries) and acks by seq. The transport stands in for the window, logging
// what it's asked to open and close. Clock and timers are fake, so the 100 ms coalescing window, the 10 s ack
// watchdog and the 10 s dismiss bound run on `now`.
import { SessionManager } from '../src/main/sessions/manager.ts'
import { closeShadow, exportState, openShadow } from '../src/main/pet/shadow.ts'
import { ack, connect, cut, dismissed, pin, pinned, ready, reset, unpin, type Ground } from '../src/main/pet/relay.ts'
import { fact, stamp, tap } from '../src/main/stream.ts'
import { apply, project, type Entry, type HostFact, type PetEvent, type RelayMessage } from '../src/shared/pet.ts'
import { PetActivityAdapter } from '../src/pet/lib/activity.mjs'
import { equal, ok } from './support/harness.mjs'

let now = 0
let timers: { at: number; fn: () => void }[] = []
function advance(ms: number): void {
  const end = now + ms
  for (;;) {
    const t = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
    if (!t) break
    timers = timers.filter((x) => x !== t)
    now = t.at
    t.fn()
  }
  now = end
}

const log: Entry[] = []
tap((e) => log.push(e))
const at = (seq: number): Entry | undefined => log.find((e) => e.seq === seq)

const s = (handleId: string, event: any, generation = 1): number => stamp({ source: 'session', handleId, generation, event })
const f = (x: HostFact): number => fact(x)

function feed(a: PetActivityAdapter, p: PetEvent): void {
  if (p.source !== 'host') apply(a, p.handleId, p.generation, p)
  else if ('handle' in p.fact) apply(a, p.fact.handle, p.fact.generation, p)
}

/** The pet, as far as the relay can tell: one adapter, restored and fed only from messages. */
class Pet {
  a = new PetActivityAdapter({ now: () => now })
  pinId: string | null = null
  seq = 0
  got: RelayMessage[] = []
  receive(m: RelayMessage): void {
    this.got.push(m)
    if (m.type === 'sync') {
      this.pinId = m.pinId
      for (const h of m.close) this.a.closeSession(h)
      for (const r of m.restore) this.a.restore(r.handle, r.state, { mode: m.mode })
      this.a.select(m.parent, m.sides)
      this.seq = m.seq
      return
    }
    if (m.pinId !== this.pinId) return
    if (m.type === 'unpin') {
      for (const h of [...this.a.sessions.keys()]) this.a.closeSession(h)
      this.pinId = null
      return
    }
    feed(this.a, m.event)
    this.seq = m.event.seq
  }
  ack(): void {
    if (this.pinId) ack(this.pinId, this.seq)
  }
  entries(): PetEvent[] {
    return this.got.flatMap((m) => (m.type === 'entry' ? [m.event] : []))
  }
  syncs() {
    return this.got.flatMap((m) => (m.type === 'sync' ? [m] : []))
  }
}

const all: RelayMessage[] = []
let pet = new Pet()
let closes = 0
/** Each window the relay opened, by pinId and ground. */
const opened: { pinId: string; ground: Ground | null }[] = []
connect({
  send: (m) => {
    all.push(m)
    pet.receive(m)
  },
  open: (pinId, ground) => void opened.push({ pinId, ground }),
  close: () => void closes++,
  timer: (ms, fn) => {
    const t = { at: now + ms, fn }
    timers.push(t)
    return () => void (timers = timers.filter((x) => x !== t))
  }
})

/** Pins `h` with no pet up, returning the pinId its window opened for. */
function pinNow(h: string): string {
  ok(pin(h), `pin ${h}`)
  return pinned()!
}

/** A pin on a fresh pet; `up` reports ready at once. */
function start(parent: string, up = true): string {
  pet = new Pet()
  openShadow(parent)
  const id = pinNow(parent)
  if (up) ready(id)
  return id
}

function close(...hs: string[]): void {
  reset()
  for (const h of hs) {
    f({ type: 'handle-closed', handle: h, generation: 1, exit: false })
    closeShadow(h)
  }
  timers = []
}

const norm = (x: unknown): string => JSON.stringify(x).replace(/\/background\/([^/"]+)\/\d+/g, '/background/$1')
const result = (uuids: string[], isError = false) => ({ type: 'result', sessionId: 's', isError, result: 'ok', userMessageUuids: uuids })

// Continuation equivalence: at every cut, a pet restored there and fed onward matches a reference fed from the start.
// Compared once the 1.4 s notice lease has passed, since a notice already showing at the cut isn't exported. Background
// episodes are compared without the serial a restore renumbers them by.
{
  const STEP = 250
  const LEASE = 1400
  const script = (P: string, S: string): (() => void)[] => [
    () => f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' }),
    () => s(P, { type: 'message-start' }),
    () => {
      s(P, { type: 'thinking-delta', text: 'x' })
      s(P, { type: 'text-delta', text: 'x' })
      s(P, { type: 'text-delta', text: 'y' })
    },
    () => s(P, { type: 'tool-use-start', id: 't1', name: 'Bash' }),
    () => {
      s(P, { type: 'tool-use-input-delta', id: 't1', partialJson: '{' })
      s(P, { type: 'tool-use-input-delta', id: 't1', partialJson: '}' })
    },
    () => s(P, { type: 'tool-use-stop', id: 't1', input: { run_in_background: true } }),
    () => s(P, { type: 'bg-task-started', taskId: 'b1', toolUseId: 't1', description: 'x', taskType: 'local_bash', runId: 'r1' }),
    () => s(P, { type: 'permission-request', requestId: 'p1', toolName: 'Bash', input: {}, toolUseId: 't2' }),
    () => f({ type: 'attention-outcome', handle: P, generation: 1, requestId: 'p1', outcome: 'accepted' }),
    () => {
      openShadow(S)
      f({ type: 'side-added', parent: P, side: S })
    },
    () => f({ type: 'dispatch-accepted', handle: S, generation: 1, uuid: 's1' }),
    () => s(S, { type: 'tool-use-start', id: 'st1', name: 'Read' }),
    () => s(S, { type: 'permission-request', requestId: 'sp1', toolName: 'Read', input: {}, toolUseId: 'st1' }),
    () => s(P, { type: 'bg-task-notification', taskId: 'b1', status: 'completed', runId: 'r1' }),
    () => {
      s(P, result(['u1']))
      f({ type: 'dispatch-retired', handle: P, generation: 1, uuids: ['u1'] })
    },
    () => s(P, { type: 'bg-task-started', taskId: 'b1', description: 'x', runId: 'r1' }),
    () => {
      s(S, { type: 'text-delta', text: 'x' })
      s(P, { type: 'thinking-delta', text: 'x' })
      s(S, { type: 'thinking-delta', text: 'x' })
    },
    () => f({ type: 'attention-outcome', handle: S, generation: 1, requestId: 'sp1', outcome: 'accepted' }),
    () => s(S, { type: 'tool-result', toolUseId: 'st1', content: 'x', isError: true }),
    () => {
      s(S, result(['s1']))
      f({ type: 'dispatch-retired', handle: S, generation: 1, uuids: ['s1'] })
    },
    () => f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u2' }),
    () => s(P, { type: 'process-replaced', midTurn: true }, 2),
    () => s(P, { type: 'permission-request', requestId: 'p2', toolName: 'Bash', input: {} }, 2),
    () => {
      f({ type: 'side-removed', parent: P, side: S })
      f({ type: 'handle-closed', handle: S, generation: 1, exit: false })
      closeShadow(S)
    },
    () => f({ type: 'side-removed', parent: P, side: S }),
    () => f({ type: 'attention-outcome', handle: P, generation: 2, requestId: 'p2', outcome: 'gone' })
  ]

  /** Fed from the first entry, with membership and generations applied as they happen. */
  function reference(parent: string) {
    const a = new PetActivityAdapter({ now: () => now })
    const gens = new Map([[parent, 1]])
    a.openSession(parent, { generation: 1 })
    const select = (): void => a.select(parent, [...gens.keys()].filter((h) => h !== parent))
    const take = (e: Entry): void => {
      if (e.source === 'host' && (e.fact.type === 'side-added' || e.fact.type === 'side-removed' || e.fact.type === 'handle-closed')) {
        const x = e.fact
        if (x.type === 'side-added') {
          if (x.parent !== parent) return
          gens.set(x.side, 1)
          a.openSession(x.side, { generation: 1 })
        } else if (!gens.delete(x.type === 'side-removed' ? x.side : x.handle)) return
        else a.closeSession(x.type === 'side-removed' ? x.side : x.handle)
        return select()
      }
      const to = e.source !== 'host' ? { handle: e.handleId, generation: e.generation } : 'handle' in e.fact ? e.fact : null
      if (to) {
        const g = gens.get(to.handle)
        if (g === undefined || to.generation < g) return
        if (to.generation > g) {
          gens.set(to.handle, to.generation)
          a.openSession(to.handle, { generation: to.generation })
          select()
        }
      }
      const p = project(e)
      if (p) feed(a, p)
    }
    return { a, take }
  }

  const steps = script('x', 'y').length
  let cuts = 0
  let compares = 0
  const splits: string[] = []
  for (let cut = 0; cut <= steps; cut++) {
    const P = `rc${cut}p`
    const S = `rc${cut}s`
    const from = log.length
    const id = start(P, false)
    const ref = reference(P)
    let cutAt = Infinity
    const step = (run: () => void, label: string): void => {
      const before = log.length
      run()
      for (const e of log.slice(before)) ref.take(e)
      advance(STEP)
      pet.ack()
      if (now - cutAt < LEASE) return
      compares++
      if (norm(pet.a.snapshot()) !== norm(ref.a.snapshot())) splits.push(`cut ${cut} at ${label}`)
    }
    for (const e of log.slice(from)) ref.take(e)
    script(P, S).forEach((run, i) => {
      if (i === cut) {
        ready(id)
        cutAt = now
      }
      step(run, `step ${i}`)
    })
    if (cut === steps) {
      ready(id)
      cutAt = now
    }
    for (let i = 0; i < 8; i++) step(() => {}, `settle ${i}`)
    cuts++
    close(P)
  }
  equal(splits.join('; '), '', `continuation: pet matches the reference after the lease at every cut (${cuts} cuts, ${compares} compares)`)
  ok(compares > cuts * 10, 'continuation: enough compares to mean something')
  equal(closes, 0, 'continuation: an acking pet never loses its transport')
}

// The shadow's tap runs before the relay's: a member's new generation is exported at the entry that raised it, and
// that entry isn't forwarded again.
{
  const P = 'rg'
  start(P)
  f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' })
  const raised = s(P, { type: 'permission-request', requestId: 'g2', toolName: 'Bash', input: {} }, 2)
  const sync = pet.syncs().at(-1)!
  equal(sync.seq, raised, 'generation: the member is re-exported at the entry that raised it')
  equal(sync.restore.map((r) => `${r.handle}@${r.state.generation}`).join(), `${P}@2`, 'generation: only that member, at its new generation')
  equal(sync.restore[0]?.state.requests.map((r) => r.requestId).join(), 'g2', 'generation: the export already holds that entry')
  ok(!pet.entries().some((e) => e.seq === raised), 'generation: and it is not forwarded on top')
  s(P, { type: 'message-start' }, 1)
  ok(!pet.entries().some((e) => e.seq > raised), "generation: the old process's late output stays out")
  equal(pet.a.snapshot().attentionCount, 1, 'generation: the pet shows the ask once')
  ok(sync.pinId === pet.pinId && pinned() === sync.pinId && sync.mode === 'init', 'generation: an internal respawn keeps the pin, restoring that member with init')
  ok(!pet.got.some((m) => m.type === 'unpin') && closes === 0, 'generation: and nothing dismisses')
  close(P)
}

// An explicitly stopped pinned session dismisses the pet and frees its shadow and the pin.
{
  const spawns = (): any[] => (globalThis as any).__spawns__ || []
  ;(globalThis as any).__spawns__ = []
  const m = new SessionManager((h, e, g) => void stamp({ source: 'session', handleId: h, generation: g, event: e }), () => {})
  const h = 'rstop'
  m.start(h, { cliPath: 'claude', cwd: '/tmp', gated: true } as any)
  const c = spawns()[0]
  const init = c.stdin.writes.map((w: string) => JSON.parse(w)).find((o: any) => o.request?.subtype === 'initialize')?.request_id
  c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: init, response: {} } }) + '\n')
  pet = new Pet()
  const id = pinNow(h)
  ready(id)
  await m.send(h, false, async () => ({ ok: true as const, content: 'x', text: 'x' }))
  equal(pet.a.snapshot().primary.owner, 'turn', 'stop: the pinned session is busy on the pet')
  m.stop(h)
  const asked = pet.got.at(-1)
  ok(asked?.type === 'unpin' && asked.reason === 'close', 'stop: the pet is told to dismiss, as a close')
  ok(!pet.entries().some((e) => e.source === 'session' && e.event.type === 'process-exit'), 'stop: with no exit for the page to speak')
  equal(pet.a.sessions.size, 0, 'stop: and holds nothing')
  equal(exportState(h), null, 'stop: the shadow is freed')
  equal(closes, 0, 'stop: the window stays while the dismiss plays')
  const sent = all.length
  ready(id)
  s(h, { type: 'message-start' })
  equal(all.length, sent, 'stop: the old pin answers nothing and forwards nothing')
  dismissed(id)
  equal(closes, 1, 'stop: dismissed with nothing next, the window closes')
  advance(20_000)
  equal(closes, 1, 'stop: no watchdog outlives the pin')
  closes = 0
  m.stopAll()
}

// Terminal exit (D8): the CLI process dies, the pet dismisses and unpins. The handle a Resume brings is never pinned.
{
  ;(globalThis as any).__spawns__ = []
  const m = new SessionManager((h, e, g) => void stamp({ source: 'session', handleId: h, generation: g, event: e }), () => {})
  const h = 'rexit'
  m.start(h, { cliPath: 'claude', cwd: '/tmp', gated: true } as any)
  const c = (globalThis as any).__spawns__[0]
  pet = new Pet()
  const id = pinNow(h)
  ready(id)
  c.emit('close', 1)
  const last = pet.got.at(-1)
  ok(last?.type === 'unpin' && last.pinId === id && last.reason === 'exit', 'exit: the pet is told to dismiss, as an exit')
  const exited = pet.got.at(-2)
  ok(exited?.type === 'entry' && exited.event.source === 'session' && exited.event.event.type === 'process-exit', 'exit: right after the exit itself')
  ok(exportState(h) === null && pinned() === null, 'exit: the shadow and the pin are gone')
  dismissed(id)
  equal(closes, 1, 'exit: the window closes after the dismiss')
  const sent = all.length
  const windows = opened.length
  const resumed = 'rexit-resumed'
  m.start(resumed, { cliPath: 'claude', cwd: '/tmp', gated: true, resumeSessionId: 's' } as any)
  s(resumed, { type: 'message-start' })
  f({ type: 'dispatch-accepted', handle: resumed, generation: 1, uuid: 'u1' })
  ok(all.length === sent && opened.length === windows && pinned() === null, 'resume: the new handle brings no pet')
  closes = 0
  m.stopAll()
}

// A side added after the pin shows its attention. The 1.5b case: the side's ask predates a parent ask the pet already
// has, and the pet still shows the older one first.
{
  const P = 'rap'
  const S1 = 'ras1'
  const S2 = 'ras2'
  start(P)
  openShadow(S1)
  f({ type: 'side-added', parent: P, side: S1 })
  f({ type: 'dispatch-accepted', handle: S1, generation: 1, uuid: 'v1' })
  s(S1, { type: 'permission-request', requestId: 'q1', toolName: 'Bash', input: {} })
  const snap = pet.a.snapshot()
  ok(snap.primary.owner === 'attention' && snap.primary.handleId === S1, `side added: its ask shows on the pet (${snap.primary.episode})`)
  f({ type: 'side-removed', parent: P, side: S1 })
  openShadow(S2)
  s(S2, { type: 'permission-request', requestId: 'old', toolName: 'Bash', input: {} })
  s(P, { type: 'permission-request', requestId: 'new', toolName: 'Bash', input: {} })
  equal(pet.a.snapshot().primary.episode, `${P}/1/attention/new`, "mid-pin: before it's added, only the parent's ask is drawn")
  f({ type: 'side-added', parent: P, side: S2 })
  equal(pet.a.snapshot().primary.episode, `${S2}/1/attention/old`, 'mid-pin: once added, the older side ask comes first')
  equal(pet.a.snapshot().attentionCount, 2, 'mid-pin: both asks count')
  close(P, S1, S2)
}

// Restore order: the parent first, then its sides, then select.
{
  const P = 'rop'
  const S = 'ros'
  pet = new Pet()
  openShadow(P)
  openShadow(S)
  f({ type: 'side-added', parent: P, side: S })
  s(S, { type: 'permission-request', requestId: 'o1', toolName: 'Bash', input: {} })
  const id = pinNow(P)
  ready(id)
  const sync = pet.syncs()[0]!
  equal(sync.restore.map((r) => r.handle).join(), `${P},${S}`, 'order: the parent is restored before its side')
  ok(sync.parent === P && sync.sides.join() === S && sync.mode === 'init', 'order: then select(parent, sides), with init')
  equal(pet.a.snapshot().primary.handleId, S, "order: the parent is selected and the side's ask is drawn")
  close(P, S)
}

// An entry stamped as the pet is seeded is forwarded exactly once, and a browser answer likewise.
{
  const P = 'rex'
  const id = start(P, false)
  f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' })
  const asked = stamp({ source: 'browser', handleId: P, generation: 1, event: { type: 'site-request', requestId: 'br-1', site: 'x', cause: 'agent', from: null, tab: 1 } as any })
  // Ready arrives inside the stamp of the browser answer, after the shadow and the relay have seen it.
  let answer = 0
  const off = tap((e) => {
    if (e.seq === answer) ready(id)
  })
  answer = log.at(-1)!.seq + 1
  f({ type: 'attention-outcome', handle: P, generation: 1, requestId: 'br-1', outcome: 'accepted' })
  off()
  const sync = pet.syncs()[0]!
  equal(sync.seq, answer, 'export: taken at the answer')
  equal(sync.restore[0]?.state.requests.length, 0, 'export: it holds the answer, so no ask is restored')
  s(P, { type: 'permission-request', requestId: 'e1', toolName: 'Bash', input: {} })
  stamp({ source: 'browser', handleId: P, generation: 1, event: { type: 'login-request', requestId: 'br-2', site: 'x', tab: 2, request: { kind: 'save', site: 'x' } } as any })
  f({ type: 'attention-outcome', handle: P, generation: 1, requestId: 'br-2', outcome: 'accepted' })
  const seqs = pet.entries().map((e) => e.seq)
  equal(new Set(seqs).size, seqs.length, 'export: no entry is forwarded twice')
  ok(seqs.every((x) => x > sync.seq) && !seqs.includes(asked), 'export: nothing at or before the export is forwarded')
  equal(seqs.length, 3, 'export: everything after it is')
  equal(pet.a.snapshot().attentionCount, 1, 'export: the pet shows only the open ask')
  close(P)
}

// A side added and another added and removed while the pet is being created: the export is taken at ready.
{
  const P = 'rsp'
  const S1 = 'rss1'
  const S2 = 'rss2'
  const id = start(P, false)
  openShadow(S1)
  f({ type: 'side-added', parent: P, side: S1 })
  openShadow(S2)
  f({ type: 'side-added', parent: P, side: S2 })
  f({ type: 'side-removed', parent: P, side: S2 })
  equal(pet.got.length, 0, 'seeding: nothing is sent before ready')
  ready(id)
  equal(pet.syncs()[0]?.restore.map((r) => r.handle).join(), `${P},${S1}`, 'seeding: the live side is restored, the removed one is not')
  const sent = pet.got.length
  s(S2, { type: 'permission-request', requestId: 'n1', toolName: 'Bash', input: {} })
  f({ type: 'side-removed', parent: P, side: S2 })
  equal(pet.got.length, sent, "seeding: a non-member's events never reach the pet")
  close(P, S1, S2)
}

// A side event after many parent events: one counter, so the side's next entry is still newer than the cursor.
{
  const P = 'rmp'
  const S = 'rms'
  start(P)
  openShadow(S)
  f({ type: 'side-added', parent: P, side: S })
  f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' })
  for (let i = 0; i < 3000; i++) {
    s(P, { type: 'message-start' })
    if (i % 100 === 0) pet.ack()
  }
  s(S, { type: 'permission-request', requestId: 'm1', toolName: 'Bash', input: {} })
  equal(pet.a.snapshot().primary.episode, `${S}/1/attention/m1`, 'one counter: the side ask lands after 3000 parent events')
  equal(pet.syncs().filter((x) => x.mode === 'resync').length, 0, 'one counter: an acking pet never overflows')
  close(P, S)
}

// Re-pin (D4): a pet not up yet is retargeted; one that's up dismisses, and the next pin opens only once it has. A
// ready, dismissed or ack for a pin that's been replaced is dropped.
{
  const A = 'rpa'
  const B = 'rpb'
  const C = 'rpc'
  const G: Ground = { centerX: 400, floorY: 700 }
  const first = start(A, false)
  openShadow(B)
  const second = pinNow(B)
  ok(second !== first && opened.at(-1)?.pinId === second && !pet.got.length, 're-pin: a pet not up yet is retargeted, with no dismiss')
  ready(first)
  equal(pet.got.length, 0, 're-pin: a ready for the replaced pin seeds nothing')
  ready(second)
  equal(pet.syncs()[0]?.pinId, second, 're-pin: the current pin is seeded at its ready')
  openShadow(C)
  const windows = opened.length
  ok(pin(C, G), 're-pin: accepted')
  const asked = pet.got.at(-1)
  ok(asked?.type === 'unpin' && asked.pinId === second, 're-pin: the pet up is told to dismiss where it stands')
  ok(pinned() === null && opened.length === windows, 're-pin: nothing pins until it has')
  const sent = pet.got.length
  s(B, { type: 'message-start' })
  equal(pet.got.length, sent, "re-pin: the old member's events no longer reach the pet")
  dismissed(first)
  equal(opened.length, windows, 're-pin: a dismissed for an older pin is ignored')
  dismissed(second)
  const next = opened.at(-1)!
  ok(opened.length === windows + 1 && next.ground === G && next.pinId !== second, 're-pin: dismissed, the window opens at the new ground under a new pinId')
  equal(pinned(), next.pinId, 're-pin: which is the pin now')
  equal(pet.got.length, sent, 're-pin: and nothing is sent before its ready')
  ready(next.pinId)
  const sync = pet.syncs().at(-1)!
  ok(sync.pinId === next.pinId && sync.mode === 'init' && !sync.close.length && sync.restore.map((r) => r.handle).join() === C, 're-pin: its ready restores the new member, init')
  equal([...pet.a.sessions.keys()].join(), C, 're-pin: the pet holds only the new member')
  dismissed(second)
  ok(opened.length === windows + 1 && pinned() === next.pinId, 're-pin: a late dismissed for the old pin changes nothing')
  s(C, { type: 'message-start' })
  ack(second, Number.MAX_SAFE_INTEGER)
  advance(10_000)
  equal(closes, 1, "re-pin: an ack for the old pin doesn't satisfy the new one's watchdog")
  closes = 0
  close(A, B, C)
}

// Pins while a dismiss plays: the latest wins. Hide or turning the companion off meanwhile leaves nothing next.
{
  const A = 'rla'
  const B = 'rlb'
  const C = 'rlc'
  const id = start(A)
  openShadow(B)
  openShadow(C)
  pin(B)
  pin(C)
  equal(pet.got.filter((m) => m.type === 'unpin').length, 1, 'latest: one dismiss for both pins')
  const windows = opened.length
  dismissed(id)
  ok(opened.length === windows + 1 && pinned() !== null, 'latest: one window opens')
  ready(pinned()!)
  equal(pet.syncs().at(-1)?.parent, C, 'latest: for the last pin')
  const now = pinned()!
  pin(A)
  unpin('off')
  dismissed(now)
  ok(opened.length === windows + 1 && closes === 1 && pinned() === null, 'hide: an unpin during the dismiss drops the pin that waited, and the window closes')
  closes = 0
  close(A, B, C)
}

// A drag-out's drop cuts (specs/M11-drag.md §5): the pet up goes in the same tick with no dismiss, the window opens at
// once under a new pinId, and a dismiss under way, its bound and the pin it held go with it.
{
  const A = 'rca'
  const B = 'rcb'
  const C = 'rcc'
  const G: Ground = { centerX: 300, floorY: 600 }
  const H: Ground = { centerX: 900, floorY: 500 }
  const id = start(A)
  openShadow(B)
  openShadow(C)
  ok(!cut('rc-none', G) && pinned() === id && !pet.got.some((m) => m.type === 'unpin'), 'cut: a handle with no shadow is refused, and the pet stays')
  const windows = opened.length
  ok(cut(B, G), 'cut: accepted')
  const first = opened.at(-1)!
  ok(opened.length === windows + 1 && first.ground === G && first.pinId === pinned() && first.pinId !== id, 'cut: the window opens at the new ground under a new pinId, in the same tick')
  ok(!pet.got.some((m) => m.type === 'unpin'), 'cut: nothing is told to dismiss')
  const sent = pet.got.length
  s(A, { type: 'message-start' })
  equal(pet.got.length, sent, "cut: the old member's events no longer reach the pet")
  ready(id)
  equal(pet.got.length, sent, 'cut: a ready for the cut pin seeds nothing')
  ready(first.pinId)
  const sync = pet.syncs().at(-1)!
  ok(sync.pinId === first.pinId && sync.mode === 'init' && sync.parent === B && sync.restore.map((r) => r.handle).join() === B, 'cut: its ready restores the new member, init')

  // The pinned session itself: cut, then hatch where it's dropped.
  ok(cut(B, H) && opened.at(-1)!.ground === H && pinned() !== first.pinId && !pet.got.some((m) => m.type === 'unpin'), 'cut: the pinned session itself cuts and reopens at the drop')
  ready(pinned()!)
  equal(pet.syncs().at(-1)?.parent, B, 'cut: and its ready restores it')

  // A dead session's dismiss under way, with a pin waiting on it: the cut takes neither.
  const dying = pinned()!
  pin(C)
  pin(A)
  const asked = pet.got.at(-1)
  ok(asked?.type === 'unpin' && asked.pinId === dying && pinned() === null, 'cut: a dismiss is under way, with a pin waiting')
  ok(cut(C, G) && opened.at(-1)!.pinId === pinned(), 'cut: the dismiss is cut, and the window opens at once')
  const live = pinned()!
  const open = opened.length
  dismissed(dying)
  ok(opened.length === open && pinned() === live, 'cut: its late dismissed opens nothing, and the waiting pin is gone')
  advance(10_000)
  equal(closes, 0, "cut: the dismiss's bound is cancelled")
  ready(live)
  equal(pet.syncs().at(-1)?.parent, C, 'cut: the pin is the cut one')
  close(A, B, C)
}

// The dismiss bound: a page that never answers is taken as hung, and the window closes with no animation after 10 s.
{
  const P = 'rdb'
  const id = start(P)
  unpin('off')
  const last = pet.got.at(-1)
  ok(last?.type === 'unpin' && last.pinId === id && last.reason === 'off', 'bound: the pet is told to dismiss, with the reason given')
  advance(9_999)
  equal(closes, 0, 'bound: not yet at 9.999 s')
  advance(1)
  equal(closes, 1, 'bound: closed at 10 s')
  const windows = opened.length
  dismissed(id)
  ok(closes === 1 && opened.length === windows, 'bound: a dismissed after it does nothing')
  closes = 0
  close(P)
}

// An unpin before the pet is up has nothing to dismiss: the window closes at once, and the page is told nothing.
{
  const P = 'run'
  start(P, false)
  unpin('close')
  ok(closes === 1 && !pet.got.length && pinned() === null, 'not up: closed at once, no dismiss')
  closes = 0
  close(P)
}

// Overflow: past 1,024 unacked, a resync with a new pinId that keeps tombstones, the drawn episode and the notices.
{
  const P = 'rov'
  const first = start(P)
  f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' })
  s(P, { type: 'tool-use-start', id: 't1', name: 'Bash' })
  s(P, { type: 'bg-task-started', taskId: 'b1', description: 'x', runId: 'r1' })
  s(P, { type: 'bg-task-notification', taskId: 'b1', status: 'completed', runId: 'r1' })
  const before = pet.a.snapshot()
  ok(before.primary.episode === `${P}/1/tool/t1` && before.notices.some((n) => n.semantic === 'background-success'), 'overflow: a tool drawn, a notice showing')
  for (let i = 0; i < 1100; i++) s(P, { type: 'message-start' })
  const resyncs = pet.syncs().filter((x) => x.mode === 'resync')
  equal(resyncs.length, 1, 'overflow: one resync')
  ok(!!resyncs[0] && resyncs[0].pinId !== first, 'overflow: under a new pinId')
  const after = pet.a.snapshot()
  equal(after.primary.episode, before.primary.episode, 'overflow: the drawn episode survives')
  ok(!pet.a.endings.has(before.primary.episode), 'overflow: and was never ended, so the animation does not restart')
  // The shadow keeps every terminal task, so the export always carries the tombstones; activity-fork.test.mjs proves
  // the resync merge on a lossy export.
  equal(JSON.stringify(after.notices), JSON.stringify(before.notices), 'overflow: the showing notice survives')
  ack(first, Number.MAX_SAFE_INTEGER)
  advance(10_000)
  equal(closes, 1, 'overflow: an ack under the old pinId is dropped')
  closes = 0
  close(P)
}

// Overflow while held deltas flush: the resync's export already holds the ones not yet sent, so they're dropped.
{
  const P = 'rhp'
  const S = 'rhs'
  start(P)
  openShadow(S)
  f({ type: 'side-added', parent: P, side: S })
  // One slot left once the first delta goes, so the first held delta overflows.
  const fill = 1024 - pet.got.length - 1
  for (let i = 0; i < fill; i++) s(P, { type: 'message-start' })
  s(P, { type: 'text-delta', text: 'a' })
  s(P, { type: 'text-delta', text: 'b' })
  s(S, { type: 'text-delta', text: 'c' })
  advance(100)
  const i = pet.got.findIndex((m) => m.type === 'sync' && m.mode === 'resync')
  const resync = pet.got[i]
  ok(resync?.type === 'sync', 'held overflow: the flush overflows into a resync')
  const later = pet.got.slice(i + 1).flatMap((m) => (m.type === 'entry' ? [m.event.seq] : []))
  ok(resync?.type === 'sync' && later.every((x) => x > resync.seq), `held overflow: nothing at or before the resync's seq follows it (${later.join()})`)
  close(P, S)
}

// Overflow on a stalled pet: the resync's own watchdog starts at the resync, not at the backlog it replaced.
{
  const P = 'row'
  start(P)
  s(P, { type: 'message-start' })
  advance(9_000)
  for (let i = 0; i < 1100; i++) s(P, { type: 'message-start' })
  equal(pet.syncs().filter((x) => x.mode === 'resync').length, 1, 'stalled overflow: one resync, 9 s into the backlog')
  advance(9_999)
  equal(closes, 0, 'stalled overflow: the old backlog no longer times the pet out')
  advance(1)
  equal(closes, 1, 'stalled overflow: 10 s after the resync without an ack does')
  closes = 0
  close(P)
}

// A pin on a handle with no shadow is refused, and the pet keeps the pin it has.
{
  const A = 'rna'
  const B = 'rnb'
  const id = start(A)
  ok(!pin(B), 'no shadow: the pin is refused')
  const sent = pet.got.length
  const e = s(A, { type: 'message-start' })
  ok(pet.got.length === sent + 1 && pet.entries().at(-1)?.seq === e && pet.pinId === id, "no shadow: the pet still gets A's entries under A's pin")
  close(A)
}

// The parent closed before the pet came up: the seed finds nothing, and the window it would feed closes.
{
  const P = 'rgo'
  const id = start(P, false)
  f({ type: 'handle-closed', handle: P, generation: 1, exit: false })
  closeShadow(P)
  ready(id)
  ok(closes === 1 && !pet.got.length && pinned() === null, 'gone at ready: the window closes, with nothing sent')
  closes = 0
  close()
}

// Ack timeout: 10 s with messages pending and no ack loses the transport; acks keep it alive.
{
  const P = 'rto'
  const id = start(P)
  s(P, { type: 'message-start' })
  advance(9_000)
  pet.ack()
  advance(20_000)
  equal(closes, 0, 'timeout: nothing pending after the ack, so no watchdog')
  s(P, { type: 'message-start' })
  advance(5_000)
  s(P, { type: 'message-start' })
  advance(4_999)
  equal(closes, 0, 'timeout: not yet at 9.999 s')
  advance(1)
  equal(closes, 1, 'timeout: transport lost at 10 s')
  ok(!pet.got.some((m) => m.type === 'unpin'), 'timeout: the window goes with no dismiss (E7)')
  const sent = all.length
  s(P, { type: 'message-start' })
  ready(id)
  ack(id, Number.MAX_SAFE_INTEGER)
  equal(all.length, sent, 'timeout: the relay unpinned and sends nothing more')
  closes = 0
  close(P)
}

// Coalescing: only text, thinking and tool-input deltas, per handle, flushed before anything else, latest kept.
{
  const P = 'rcp'
  const S = 'rcs'
  start(P)
  openShadow(S)
  f({ type: 'side-added', parent: P, side: S })
  f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u1' })
  f({ type: 'dispatch-accepted', handle: S, generation: 1, uuid: 'v1' })
  const mark = pet.got.length
  const types = (): string[] => pet.got.slice(mark).flatMap((m) => (m.type === 'entry' ? [`${m.event.source === 'host' ? m.event.fact.type : m.event.event.type}@${m.event.seq}`] : []))
  const d1 = s(P, { type: 'text-delta', text: 'a' })
  s(P, { type: 'text-delta', text: 'b' })
  s(S, { type: 'thinking-delta', text: 'c' })
  const d3 = s(P, { type: 'thinking-delta', text: 'd' })
  const d4 = s(S, { type: 'tool-use-input-delta', id: 'x', partialJson: '{' })
  equal(types().join(), `text-delta@${d1}`, 'coalesce: the first delta goes at once, the rest wait')
  advance(100)
  equal(types().join(), [`text-delta@${d1}`, `thinking-delta@${d3}`, `tool-use-input-delta@${d4}`].join(), 'coalesce: at 100 ms, the latest per handle, in seq order')
  const d5 = s(P, { type: 'text-delta', text: 'e' })
  const d6 = s(P, { type: 'text-delta', text: 'f' })
  const t1 = s(P, { type: 'tool-use-start', id: 't1', name: 'Bash' })
  const t2 = s(P, { type: 'tool-use-stop', id: 't1', input: {} })
  const h1 = f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u2' })
  const h2 = f({ type: 'dispatch-accepted', handle: P, generation: 1, uuid: 'u3' })
  const k1 = s(P, { type: 'thinking-tokens', estimated: 1 })
  const k2 = s(P, { type: 'thinking-tokens', estimated: 2 })
  const tail = types().slice(3)
  equal(tail.join(), [`text-delta@${d5}`, `text-delta@${d6}`, `tool-use-start@${t1}`, `tool-use-stop@${t2}`, `dispatch-accepted@${h1}`, `dispatch-accepted@${h2}`, `thinking-tokens@${k1}`, `thinking-tokens@${k2}`].join(), 'coalesce: a held delta flushes before lifecycle events, which with host facts are never held')
  const seqs = pet.entries().map((e) => e.seq)
  ok(seqs.every((x, i) => !i || x > seqs[i - 1]!), 'coalesce: the pet still receives entries in seq order')
  advance(100)
  close(P, S)
}

// Nothing the relay forwards is invented: every entry is the projection of the stamped entry with its seq.
{
  const entries = all.flatMap((m) => (m.type === 'entry' ? [m.event] : []))
  const invented = entries.filter((e) => {
    const src = at(e.seq)
    return !src || JSON.stringify(project(src)) !== JSON.stringify(e)
  })
  equal(invented.length, 0, `no synthesis: all ${entries.length} forwarded entries are stamped entries, projected`)
  ok(entries.length > 1000, 'no synthesis: over a real volume')
}
