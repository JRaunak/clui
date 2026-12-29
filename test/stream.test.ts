// Boundary: main's one stamped stream. Session events (stamped by a sink shaped as index.ts's), browser events and host
// facts share one `seq`; dispatches open at the write and retire once, right after the result or `cancelled` that ends
// them. Wire shapes are the CLI's from .claude/plans/pets/evidence/1.9-identity-trace.md.
import { SessionManager } from '../src/main/sessions/manager.ts'
import { BrowserManager } from '../src/main/browser/manager.ts'
import { surfaceBridge } from '../src/main/surfaces/mcp-surface.ts'
import { stamp, tap } from '../src/main/stream.ts'
import type { Entry } from '../src/shared/pet.ts'
import { equal, ok } from './support/harness.mjs'

const spawns = (): any[] => (globalThis as any).__spawns__ || []
const W = (c: any): any[] => c.stdin.writes.map((w: string) => JSON.parse(w))
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const ackInit = (c: any): void => {
  const id = W(c).find((o: any) => o.request?.subtype === 'initialize')?.request_id
  c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response: {} } }) + '\n')
}

const log: Entry[] = []
tap((e) => log.push(e))
const sink = (handleId: string, event: any, generation: number): void => void stamp({ source: 'session', handleId, generation, event })
const of = (h: string): Entry[] => log.filter((e) => (e.source === 'host' ? 'handle' in e.fact && e.fact.handle === h : e.handleId === h))

let n = 0
function live(opts: Record<string, unknown> = {}) {
  ;(globalThis as any).__spawns__ = []
  const m = new SessionManager(sink, () => {})
  const h = `h${++n}`
  m.start(h, { cliPath: 'claude', cwd: '/tmp', gated: true, ...opts } as any)
  const c = spawns()[0]
  ackInit(c)
  const names = new Map<string, string>()
  const send = async (name: string, now = false): Promise<string> => {
    const r: any = await m.send(h, now, async () => ({ ok: true as const, content: name, text: name }))
    names.set(r.packetId, name)
    return r.packetId
  }
  const out = (env: object): void => void c.stdout.emit('data', JSON.stringify(env) + '\n')
  const result = (uuids: string[], extra: object = {}): void =>
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's', num_turns: 1, user_message_uuids: uuids, ...extra })
  const life = (uuid: string, state: string): void => out({ type: 'command_lifecycle', command_uuid: uuid, state })
  const name = (u: string): string => names.get(u) ?? '?'
  /** Results and dispatch facts in `seq` order: `+L` accepted, `-L,N` retired. */
  const trail = (): string =>
    of(h)
      .flatMap((e) => {
        if (e.source === 'session') return e.event.type === 'result' ? [e.event.quiet ? 'quiet' : 'result'] : []
        if (e.source !== 'host') return []
        const f = e.fact
        return f.type === 'dispatch-accepted' ? [`+${name(f.uuid)}`] : f.type === 'dispatch-retired' ? [`-${f.uuids.map(name).join(',')}`] : []
      })
      .join(' ')
  /** What the facts leave open, replayed as a consumer would. */
  const open = (): string => {
    const o = new Set<string>()
    for (const e of of(h)) {
      if (e.source !== 'host') continue
      if (e.fact.type === 'dispatch-accepted') o.add(name(e.fact.uuid))
      if (e.fact.type === 'dispatch-retired') for (const u of e.fact.uuids) o.delete(name(u))
    }
    return [...o].join(',')
  }
  return { m, h, c, send, out, result, life, trail, open }
}

// Send now, and the cut turn's result arrives after the new message was queued.
{
  const s = live()
  const L = await s.send('L')
  s.life(L, 'queued')
  s.life(L, 'started')
  const N = await s.send('N', true)
  s.life(N, 'queued')
  s.result([L], { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' })
  s.life(L, 'cancelled')
  equal(s.trail(), '+L +N result -L', 'send now: the late old result retires only its own uuid, once')
  equal(s.open(), 'N', 'send now: the new dispatch stays open')
  s.result([N])
  equal(s.open(), '', 'send now: its own result retires it')
  s.m.stopAll()
}

// Two successive Send-nows the CLI folded into one turn.
{
  const s = live()
  const L = await s.send('L')
  const N1 = await s.send('N1', true)
  const N2 = await s.send('N2', true)
  s.result([L], { subtype: 'error_during_execution', is_error: true })
  s.life(L, 'cancelled')
  s.result([N1, N2])
  equal(s.trail(), '+L +N1 +N2 result -L result -N1,N2', 'send now: one result retires both Send-nows in one fact')
  s.m.stopAll()
}

// A local command from idle, and one queued behind a running turn.
{
  const s = live()
  const U = await s.send('U')
  s.life(U, 'queued')
  s.life(U, 'started')
  s.out({ type: 'assistant', message: { content: [{ type: 'text', text: 'usage' }] } })
  s.result([U], { num_turns: 0, stop_reason: null, local_command: 'usage' })
  s.life(U, 'completed')
  const r = of(s.h).find((e) => e.source === 'session' && e.event.type === 'result') as any
  ok(r.event.quiet === true && r.event.localCommand === true && r.event.userMessageUuids.join() === U, 'local: the result is quiet and names its uuid')
  equal(s.trail(), '+U quiet -U', 'local: from idle it retires after its quiet result')
  const T = await s.send('T')
  const V = await s.send('V')
  s.result([T])
  s.result([V], { num_turns: 0, local_command: 'usage' })
  equal(s.trail(), '+U quiet -U +T +V result -T quiet -V', 'local: behind a pending dispatch, each result retires its own')
  s.m.stopAll()
}

// A UserPromptSubmit hook blocked the prompt: success, no turn, no local_command.
{
  const s = live()
  const P = await s.send('P')
  s.out({ type: 'system', subtype: 'informational', content: 'blocked' })
  s.result([P], { num_turns: 0, stop_reason: null, result: 'UserPromptSubmit operation blocked by hook' })
  const r = of(s.h).find((e) => e.source === 'session' && e.event.type === 'result') as any
  ok(r.event.quiet === true && !r.event.localCommand, 'hook-blocked: quiet without being a local command')
  equal(s.trail(), '+P quiet -P', 'hook-blocked: retired by its result')
  const X = await s.send('X')
  s.result([X], { num_turns: 0, stop_reason: 'end_turn' })
  equal(s.trail(), '+P quiet -P +X result -X', 'quiet: no turns with a stop reason is an ordinary result')
  const Y = await s.send('Y')
  s.result([Y], { subtype: 'error_during_execution', is_error: true, num_turns: 0, stop_reason: null })
  equal(s.trail(), '+P quiet -P +X result -X +Y result -Y', 'quiet: a failure with no turns stays loud, and still retires')
  s.m.stopAll()
}

// Stop while running: the interrupted uuid gets an error result and then `cancelled`.
{
  const s = live()
  const L = await s.send('L')
  const Q = await s.send('Q')
  s.m.interrupt(s.h)
  s.out({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
  s.result([L], { subtype: 'error_during_execution', is_error: true })
  s.life(L, 'cancelled')
  equal(s.trail(), '+L +Q result -L', 'interrupt: a result then cancelled retires once')
  equal(s.open(), 'Q', 'interrupt: the queued message stays open')
  s.m.stopAll()
}

// A bare `cancelled`, as cancel_async_message produces: no result ever comes.
{
  const s = live()
  const Q = await s.send('Q')
  s.life(Q, 'queued')
  s.life(Q, 'cancelled')
  equal(s.trail(), '+Q -Q', 'cancelled: retires an open uuid with no result')
  s.m.stopAll()
}

// Put-back: the CLI queues a retired uuid again.
{
  const s = live()
  const P = await s.send('P')
  s.life(P, 'queued')
  s.result([P])
  s.life(P, 'queued')
  s.life(P, 'queued')
  equal(s.open(), 'P', 're-queued: a retired uuid re-opens, once')
  s.result([P])
  equal(s.trail(), '+P result -P +P result -P', 're-queued: its next result retires it again')
  s.life('not-ours', 'queued')
  equal(s.trail(), '+P result -P +P result -P', "re-queued: a uuid Clui didn't send opens nothing")
  s.m.stopAll()
}

// Two Send-nows whose `queued` frames land late, then /usage.
{
  const s = live()
  const L = await s.send('L')
  s.life(L, 'queued')
  s.life(L, 'started')
  const N1 = await s.send('N1', true)
  const N2 = await s.send('N2', true)
  s.result([L], { subtype: 'error_during_execution', is_error: true })
  s.life(L, 'cancelled')
  const U = await s.send('U')
  s.life(N1, 'queued')
  s.life(N2, 'queued')
  s.life(N1, 'started')
  s.life(N2, 'started')
  s.result([N1, N2])
  s.life(U, 'queued')
  s.life(U, 'started')
  s.result([U], { num_turns: 0, local_command: 'usage' })
  equal(s.open(), '', 'late queued: ends idle')
  equal(s.trail(), '+L +N1 +N2 result -L +U result -N1,N2 quiet -U', 'late queued: a queued for an open uuid re-opens nothing')
  s.m.stopAll()
}

// One result naming several, while a newer one waits.
{
  const s = live()
  const a = await s.send('a')
  const b = await s.send('b')
  await s.send('c')
  s.result([a, b])
  equal(s.trail(), '+a +b +c result -a,b', 'several: one result retires every uuid it names')
  equal(s.open(), 'c', 'several: the newer dispatch stays open')
  s.m.stopAll()
}

// A failed prepare writes nothing and opens nothing.
{
  const s = live()
  const r = await s.m.send(s.h, false, async () => ({ ok: false as const, reason: 'invalid' as const }))
  ok(!r.ok && !W(s.c).some((o: any) => o.type === 'user'), 'prepare: nothing written')
  equal(s.trail(), '', 'prepare: no dispatch')
  s.m.stopAll()
}

// The CLI can answer before the renderer's send resolves; the acceptance is stamped at the write, ahead of it.
{
  const s = live()
  let resolved = false
  const seen: string[] = []
  const stop = tap((e) => {
    if (e.source === 'host' && e.fact.type === 'dispatch-accepted' && e.fact.handle === s.h) {
      const uuid = e.fact.uuid
      queueMicrotask(() => s.result([uuid]))
    }
    if (e.source !== 'browser' && !resolved) seen.push(e.source === 'host' ? e.fact.type : e.event.type)
  })
  const sent = s.m.send(s.h, false, async () => ({ ok: true as const, content: 'x', text: 'x' }))
  await sent
  resolved = true
  stop()
  equal(seen.join(), 'dispatch-accepted,result,dispatch-retired', 'early: accepted, then the result and its retirement, all before the send resolved')
  s.m.stopAll()
}

// A wake turn's result names no user message, so it retires nothing.
{
  const s = live()
  const D = await s.send('D')
  s.life(D, 'queued')
  s.result([], { origin: { kind: 'task-notification', runId: 'r1' } })
  s.out({ type: 'result', subtype: 'success', is_error: false, session_id: 's', origin: { kind: 'task-notification' } })
  equal(s.trail(), '+D result result', 'wake: no retirement')
  equal(s.open(), 'D', 'wake: the user dispatch stays open')
  s.m.stopAll()
}

// Generations: facts carry the process they came from, and a stop that fails after a respawn revokes nothing.
{
  const s = live()
  const stopIntent = (): any[] => of(s.h).filter((e) => e.source === 'host' && e.fact.type.startsWith('stop-')).map((e: any) => `${e.fact.type}@${e.fact.generation}`)
  const failStop = (c: any): void => {
    const id = W(s.c).filter((o: any) => o.request?.subtype === 'stop_task').pop()?.request_id
    c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'no such task' } }) + '\n')
  }
  const first = s.m.stopTask(s.h, 't1')
  failStop(s.c)
  equal(await first, false, 'stop: the CLI refused')
  equal(stopIntent().join(), 'stop-intent@1,stop-revoked@1', 'stop: a failed stop revokes its intent')

  const stale = s.m.stopTask(s.h, 't2')
  ;(s.m as any).sessions.get(s.h).respawnWith()
  s.c.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  ackInit(c2)
  failStop(c2)
  equal(await stale, false, 'respawn: the old stop resolves false')
  equal(stopIntent().join(), 'stop-intent@1,stop-revoked@1,stop-intent@1', 'respawn: the stale failure stamps no revoke')
  const replaced = of(s.h).find((e) => e.source === 'session' && e.event.type === 'process-replaced') as any
  equal(replaced?.generation, 2, 'respawn: process-replaced carries the new generation')
  const r: any = await s.m.send(s.h, false, async () => ({ ok: true as const, content: 'y', text: 'y' }))
  const accepted = of(s.h).filter((e) => e.source === 'host' && e.fact.type === 'dispatch-accepted').pop() as any
  ok(accepted.fact.uuid === r.packetId && accepted.fact.generation === 2, 'respawn: a new dispatch is accepted under the new generation')
  s.m.stopAll()
}

// A surface request belongs to the process that asked, even when the reply lands after a respawn.
{
  const s = live()
  const cmds: any[] = []
  const bridge = surfaceBridge((c) => (cmds.push(c), true))
  const asked = bridge.request(s.h, { op: 'state' }, s.m.generationOf(s.h))
  ;(s.m as any).sessions.get(s.h).respawnWith()
  s.c.emit('close', 0)
  equal(s.m.generationOf(s.h), 2, 'surface: the handle respawned inside the reply window')
  equal(JSON.stringify(bridge.reply(cmds[0].reqId, {})), JSON.stringify({ handleId: s.h, sessionGen: 1, op: { op: 'state' } }), 'surface: the reply carries the generation it was asked in')
  await asked
  s.m.stopAll()
}

// Quit: stopAll signals every child, parents and sides, once.
{
  ;(globalThis as any).__spawns__ = []
  const m = new SessionManager(sink, () => {})
  m.start('qp', { cliPath: 'claude', cwd: '/tmp', gated: true } as any)
  m.start('qs', { cliPath: 'claude', cwd: '/tmp', gated: true, side: { hook: '/h' } } as any, 'qp')
  m.start('qo', { cliPath: 'claude', cwd: '/tmp', gated: true } as any)
  m.stopAll()
  equal(spawns().map((c) => c.signals.join('+')).join(), 'SIGTERM,SIGTERM,SIGTERM', 'quit: each child gets one SIGTERM')
  m.stopAll()
  equal(spawns().map((c) => c.signals.length).join(), '1,1,1', 'quit: a second stopAll signals nothing')
}

// handle-closed from stop, stopAll and the exit, after the handle's last event.
{
  const closed = (h: string): string => of(h).filter((e) => e.source === 'host' && e.fact.type === 'handle-closed').map((e: any) => `${e.fact.generation}:${e.fact.exit}`).join()
  const a = live()
  a.m.stop(a.h)
  equal(closed(a.h), '1:false', 'closed: an explicit stop, which emits no exit')
  a.m.stop(a.h)
  equal(closed(a.h), '1:false', 'closed: a second stop stamps nothing')
  const b = live()
  b.m.stopAll()
  equal(closed(b.h), '1:false', 'closed: stopAll')
  const c = live()
  c.c.emit('close', 1)
  const tail = of(c.h).slice(-2).map((e) => (e.source === 'host' ? e.fact.type : e.source === 'session' ? e.event.type : ''))
  equal(tail.join(), 'process-exit,handle-closed', 'closed: the exit, after process-exit')
  equal(closed(c.h), '1:true', 'closed: marked as the exit')
}

// Side membership against the side's own events.
{
  ;(globalThis as any).__spawns__ = []
  const m = new SessionManager(sink, () => {})
  const order = (side: string): string =>
    log
      .filter((e) => (e.source === 'host' ? ('side' in e.fact && e.fact.side === side) || ('handle' in e.fact && e.fact.handle === side) : e.handleId === side))
      .map((e) => (e.source === 'host' ? e.fact.type : e.source === 'session' ? e.event.type : ''))
      .filter((t) => t !== 'slash-commands' && t !== 'schedules' && t !== 'session-ready')
      .join()
  m.start('p', { cliPath: 'claude', cwd: '/tmp', gated: true } as any)
  m.start('s1', { cliPath: 'claude', cwd: '/tmp', gated: true, side: { hook: '/h' } } as any, 'p')
  const c = spawns()[1]
  ackInit(c)
  c.stdout.emit('data', JSON.stringify({ type: 'control_request', request_id: 'e1', request: { subtype: 'elicitation', mcp_server_name: 's', message: 'm', mode: 'url', url: 'https://example.com' } }) + '\n')
  equal(m.sidesOf('p').join(), 's1', 'side: listed under its parent')
  m.stop('s1')
  equal(order('s1'), 'side-added,elicitation-request,side-removed,permission-cancel,handle-closed', 'side: added before its first event, removed when the stop is asked for')
  equal(m.sidesOf('p').join(), '', 'side: gone from its parent once stopped')

  m.start('s2', { cliPath: 'claude', cwd: '/tmp', gated: true, side: { hook: '/h' } } as any, 'p')
  const c2 = spawns()[2]
  ackInit(c2)
  c2.emit('close', 0)
  equal(order('s2'), 'side-added,process-exit,side-removed,handle-closed', 'side: its own exit removes it after the exit')

  m.start('s3', { cliPath: 'claude', cwd: '/nonexistent-clui-cwd', gated: true, side: { hook: '/h' } } as any, 'p')
  equal(order('s3'), 'side-added,error,process-exit,side-removed,handle-closed', 'side: a spawn that fails at once still follows its membership')
  m.stopAll()
}

// Browser events take the same counter, with the handle's generation, and answers stamp their outcome.
{
  const sent: any[] = []
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (...args: any[]) => sent.push(args) } }
  const b = new BrowserManager(() => win as any, () => '#000', (h) => (h === 'bh' ? 3 : 0))
  const before = log.length
  stamp({ source: 'session', handleId: 'bh', generation: 3, event: { type: 'message-start' } })
  const a = (b as any).ask('bh', 1, 'bh\nsite\nx.example', 'x.example', (requestId: string) => ({ type: 'site-request', requestId }))
  stamp({ source: 'session', handleId: 'bh', generation: 3, event: { type: 'message-start' } })
  const [, , e, seq, generation] = sent.at(-1)
  const mine = log.slice(before)
  ok(mine[1]?.source === 'browser' && mine[1].seq === seq && mine[0]!.seq < seq && seq < mine[2]!.seq, 'browser: stamped between the session events around it, and sent with that seq')
  ok(e.type === 'site-request' && generation === 3, 'browser: sent with the handle generation')
  await b.siteVerdict('bh', a.requestId, false)
  const outcome = log.at(-1) as any
  equal(JSON.stringify(outcome.fact), JSON.stringify({ type: 'attention-outcome', handle: 'bh', generation: 3, requestId: a.requestId, outcome: 'accepted' }), 'browser: the answer stamps its outcome')

  const s = live()
  s.m.respondPermission(s.h, { requestId: 'nope', behavior: 'allow', updatedInput: {} })
  const f = (log.at(-1) as any).fact
  ok(f.type === 'attention-outcome' && f.handle === s.h && f.generation === 1 && f.outcome === 'gone', 'permission: the answer stamps its outcome')
  s.m.stopAll()
}

ok(log.every((e, i) => i === 0 || e.seq === log[i - 1]!.seq + 1), 'seq: one gapless counter across every source')
