// Boundary: main's pet shadows. Each live non-ephemeral handle has one adapter fork fed the projected stream; it lives
// from SessionManager.start to the handle-closed stamp, a new generation starts fresh from BrowserManager's Gates, and
// the projection loses nothing the adapter acts on. Wire shapes are the CLI's (1.9-identity-trace.md).
import { SessionManager } from '../src/main/sessions/manager.ts'
import { BrowserManager } from '../src/main/browser/manager.ts'
import { apply, exportState, seedGates } from '../src/main/pet/shadow.ts'
import { stamp, tap } from '../src/main/stream.ts'
import { project, type Entry } from '../src/shared/pet.ts'
import { PetActivityAdapter } from '../src/pet/lib/activity.mjs'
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
  const h = `ps${++n}`
  m.start(h, { cliPath: 'claude', cwd: '/tmp', gated: true, ...opts } as any)
  const c = spawns()[0]
  ackInit(c)
  const send = async (name: string, now = false): Promise<string> => ((await m.send(h, now, async () => ({ ok: true as const, content: name, text: name }))) as any).packetId
  const out = (env: object, child = c): void => void child.stdout.emit('data', JSON.stringify(env) + '\n')
  const ev = (event: object): void => out({ type: 'stream_event', event })
  const result = (uuids: string[], extra: object = {}): void =>
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's', num_turns: 1, user_message_uuids: uuids, ...extra })
  const life = (uuid: string, state: string): void => out({ type: 'command_lifecycle', command_uuid: uuid, state })
  const tool = (index: number, id: string, name: string, input: object): void => {
    ev({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name } })
    ev({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
    ev({ type: 'content_block_stop', index })
  }
  const toolResult = (id: string, isError = false): void =>
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'secret output', is_error: isError }] } })
  const sys = (subtype: string, fields: object): void => out({ type: 'system', subtype, session_id: 's', ...fields })
  return { m, h, c, send, out, ev, result, life, tool, toolResult, sys }
}

/** The handle's state as a restored pet would draw it. */
function drawn(h: string) {
  const state = exportState(h)
  if (!state) return null
  const a = new PetActivityAdapter({ now: () => 0 })
  a.restore(h, state)
  return { state, snap: a.snapshot() }
}

/** The same entries through two adapters, one fed main's originals and one their projection, compared after each. */
function equivalent(h: string, label: string): void {
  let t = 0
  const raw = new PetActivityAdapter({ now: () => t })
  const pet = new PetActivityAdapter({ now: () => t })
  const entries = of(h)
  const generation = entries.find((e) => e.source !== 'host')?.generation ?? 1
  raw.openSession(h, { generation })
  pet.openSession(h, { generation })
  let same = true
  let at = ''
  for (const e of entries) {
    t += 500
    apply(raw, h, generation, e as any)
    const p = project(e)
    if (p) apply(pet, h, generation, p)
    if (same && JSON.stringify(raw.snapshot()) !== JSON.stringify(pet.snapshot())) {
      same = false
      at = e.source === 'host' ? e.fact.type : e.event.type
    }
  }
  ok(same, `equivalence ${label}: identical snapshots after every entry${at ? `, first split at ${at}` : ''}`)
  equal(JSON.stringify(pet.exportState(h)), JSON.stringify(raw.exportState(h)), `equivalence ${label}: identical exported state`)
  ok(entries.length > 10, `equivalence ${label}: a stream of ${entries.length} entries`)
}

// A working turn: thinking, text, a gated Bash call answered, a background shell, a Monitor whose stop fails, results.
{
  const s = live()
  s.sys('init', { model: 'claude-haiku-4-5', tools: ['Bash', 'Monitor'], cwd: '/tmp/private-path' })
  const U = await s.send('U')
  s.life(U, 'queued')
  s.life(U, 'started')
  s.ev({ type: 'message_start' })
  s.ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret thought' } })
  s.ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'secret text' } })
  s.tool(1, 'tu1', 'Bash', { command: 'rm -rf secret' })
  s.out({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu1', input: { command: 'rm -rf secret' } } })
  ok(drawn(s.h)?.snap.primary.owner === 'attention', 'shadow: a permission request shows as attention')
  s.m.respondPermission(s.h, { requestId: 'p1', behavior: 'allow', updatedInput: {} })
  equal(drawn(s.h)?.state.requests.length, 0, 'shadow: an accepted answer resolves the request')
  s.toolResult('tu1')
  s.tool(2, 'tu2', 'Bash', { command: 'sleep 99', run_in_background: true })
  s.sys('task_started', { task_id: 'b1', tool_use_id: 'tu2', task_type: 'local_bash', is_backgrounded: true, description: 'secret' })
  s.toolResult('tu2')
  s.tool(3, 'tu3', 'Monitor', { url: 'ws://secret' })
  s.sys('task_started', { task_id: 'mon', tool_use_id: 'tu3', task_type: 'monitor_ws', description: 'secret' })
  s.toolResult('tu3')
  s.ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
  s.result([U])
  const stopping = s.m.stopTask(s.h, 'mon')
  equal(drawn(s.h)?.state.background.find((b) => b.taskId === 'mon')?.byUser, true, 'shadow: a stop intent marks the Monitor stopped by the user')
  const id = W(s.c).filter((o: any) => o.request?.subtype === 'stop_task').pop()?.request_id
  s.out({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'no such task' } })
  await stopping
  equal(drawn(s.h)?.state.background.find((b) => b.taskId === 'mon')?.byUser, false, 'shadow: a failed stop revokes it')
  s.sys('task_notification', { task_id: 'b1', tool_use_id: 'tu2', status: 'completed', summary: 'secret' })
  s.sys('task_updated', { task_id: 'mon', patch: { status: 'killed' } })
  const V = await s.send('V')
  s.result([V], { num_turns: 0, stop_reason: null, local_command: 'usage' })
  equal(drawn(s.h)?.snap.primary.owner, 'idle', 'shadow: the working session ends idle')
  equivalent(s.h, 'working turn')
  s.m.stopAll()
}

// The 1.9 shapes: a Send now that cuts a turn, two folded into one result, an interrupt with a message queued, a
// hook-blocked prompt and a put-back.
{
  const s = live()
  const L = await s.send('L')
  s.life(L, 'queued')
  s.life(L, 'started')
  s.tool(1, 'tl', 'Read', { file_path: '/secret' })
  const N1 = await s.send('N1', true)
  const N2 = await s.send('N2', true)
  s.life(N1, 'queued')
  s.result([L], { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' })
  s.life(L, 'cancelled')
  s.life(N2, 'queued')
  s.result([N1, N2])
  const Q1 = await s.send('Q1')
  const Q2 = await s.send('Q2')
  s.m.interrupt(s.h)
  s.out({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
  s.result([Q1], { subtype: 'error_during_execution', is_error: true })
  s.life(Q1, 'cancelled')
  s.result([Q2])
  const P = await s.send('P')
  s.out({ type: 'system', subtype: 'informational', content: 'blocked' })
  s.result([P], { num_turns: 0, stop_reason: null, result: 'UserPromptSubmit operation blocked by hook' })
  const B = await s.send('B')
  s.life(B, 'queued')
  s.result([B])
  equal(drawn(s.h)?.state.turn.busy, false, 'put-back: idle once its result retired it')
  s.life(B, 'queued')
  const back = drawn(s.h)!.state
  ok(back.turn.busy && back.turn.open.join() === B, 'put-back: a re-queued uuid re-opens its dispatch')
  s.result([B])
  equal(drawn(s.h)?.snap.primary.owner, 'idle', 'put-back: its second result ends it')
  equivalent(s.h, '1.9 shapes')
  s.m.stopAll()
}

// Two Send-nows whose `queued` frames land late, then /usage: ends idle.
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
  const d = drawn(s.h)!
  ok(!d.state.turn.busy && !d.state.turn.open.length, 'late queued: no dispatch left open')
  equal(d.snap.primary.owner, 'idle', 'late queued: ends idle')
  s.m.stopAll()
}

// An explicit stop frees the shadow before any process-exit, and later output is ignored.
{
  const s = live()
  const U = await s.send('U')
  s.tool(1, 'tu1', 'Bash', { command: 'x' })
  ok(drawn(s.h)?.state.turn.busy === true && drawn(s.h)?.state.tools.length === 1, 'stop: busy with a tool running before the stop')
  const before = of(s.h).length
  s.m.stop(s.h)
  equal(exportState(s.h), null, 'stop: the shadow is gone')
  const tail = of(s.h).slice(before).map((e) => (e.source === 'host' ? e.fact.type : e.event.type))
  ok(!tail.includes('process-exit') && !tail.includes('result'), `stop: nothing terminal is stamped for it (${tail.join()})`)
  s.result([U])
  stamp({ source: 'session', handleId: s.h, generation: 1, event: { type: 'message-start' } })
  equal(exportState(s.h), null, 'stop: late output brings no shadow back')
}

// stopAll and the process's own exit free their shadows too; Quick never has one.
{
  const a = live()
  const b = live({ side: { hook: '/h' } })
  ok(!!exportState(a.h) && !!exportState(b.h), 'lifecycle: a main and a side each get a shadow at start')
  a.m.stopAll()
  equal(exportState(a.h), null, 'lifecycle: stopAll frees it')
  b.c.emit('close', 1)
  equal(exportState(b.h), null, 'lifecycle: the exit frees it, after its process-exit')
  const q = live({ ephemeral: true })
  equal(exportState(q.h), null, 'lifecycle: Quick has no shadow')
  q.m.stopAll()
  b.m.stopAll()
}

// A respawn starts a fresh shadow, re-seeded with the browser Gate that outlived the old process.
{
  const s = live()
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: () => {} } }
  const b = new BrowserManager(() => win as any, () => '#000', (h) => s.m.generationOf(h))
  seedGates((h) => b.gates(h))
  const U = await s.send('U')
  s.out({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu1', input: {} } })
  const gate = (b as any).ask(s.h, 4, `${s.h}\nsite\nx.example`, 'x.example', (requestId: string) => ({ type: 'site-request', requestId, site: 'x.example', cause: 'agent', from: null, tab: 4 }))
  const asked = log.findLast((e) => e.source === 'browser')!
  equal(drawn(s.h)?.state.requests.map((r) => r.kind).join(), 'permission,browser-site', 'respawn: before it, both asks are up')
  ;(s.m as any).sessions.get(s.h).respawnWith()
  s.c.emit('close', 0)
  await tick()
  ackInit(spawns()[1])
  const d = drawn(s.h)!
  equal(d.state.generation, 2, 'respawn: the shadow is the new generation')
  equal(JSON.stringify(d.state.requests), JSON.stringify([{ requestId: gate.requestId, kind: 'browser-site', tab: 4, seq: asked.seq }]), 'respawn: only the browser Gate carries over, at its own seq')
  ok(!d.state.turn.open.includes(U) && !d.state.turn.busy, "respawn: the old process's dispatch stays behind")
  equal(d.snap.primary.owner, 'attention', 'respawn: the pet still shows attention')
  await b.siteVerdict(s.h, gate.requestId, false)
  equal(drawn(s.h)?.state.requests.length, 0, "respawn: the Gate's answer, stamped under the new generation, clears it")
  const replaced = of(s.h).filter((e) => e.source === 'session' && (e.event.type === 'process-exit' || e.event.type === 'result'))
  equal(replaced.length, 0, 'respawn: no exit or result was invented for the old process')
  seedGates(() => [])
  s.m.stopAll()
}

// Closing a tab declines its login Gate, and the shadow drops the ask with it.
{
  const s = live()
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: () => {}, focus: () => {} } }
  const b = new BrowserManager(() => win as any, () => '#000', (h) => s.m.generationOf(h))
  ;(b as any).entries.set(s.h, { tabs: [{ id: 4, view: null, closers: [], stillTimer: null }], viewed: 4, slot: { hide: () => {}, place: () => {} } })
  const gate = b.loginGate(s.h, 4, 'x.example', [])
  equal(drawn(s.h)?.state.requests.map((r) => r.kind).join(), 'browser-login', 'tab closed: the login Gate is up')
  b.closeTab(s.h, 4, 'user')
  equal(JSON.stringify(await gate), JSON.stringify({ action: 'decline' }), 'tab closed: the Gate is declined')
  equal(drawn(s.h)?.state.requests.length, 0, 'tab closed: and the shadow holds no ask')
  s.m.stopAll()
}

// A surface reply cues by outcome, kind and artifact, in the current turn.
{
  const a = new PetActivityAdapter({ now: () => 0 })
  a.openSession('sr', { generation: 1 })
  apply(a, 'sr', 1, { source: 'host', seq: 1, fact: { type: 'dispatch-accepted', handle: 'sr', generation: 1, uuid: 'u1' } })
  const reply = (seq: number, requestId: string, outcome: any, kind: any, artifact: any): void =>
    apply(a, 'sr', 1, { source: 'host', seq, fact: { type: 'surface-reply', handle: 'sr', generation: 1, requestId, outcome, kind, artifact } })
  reply(2, 'r1', 'prepared', 'file', 'sheet')
  reply(3, 'r2', 'shown', 'diff', 'document')
  equal(a.snapshot().notices.map((x) => `${x.action}:${x.semantic}`).join(), 'diff:surface-shown,prepare-sheet:surface-prepared', 'surface: each reply cues its outcome')
}
