// Boundary: the CLI transport (`ClaudeSession`) driven against a fake child.
// Covers reconnect, generation, settlement, and the child's env.
import { ClaudeSession, childEnv, isSignInUrl, parseUsage } from '../src/main/cli/session.ts'
import { parseAutoCompact } from '../src/main/cli/autocompact.ts'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { CHANGE_READ_TOOL } from '../src/shared/context.ts'
import { HOOKS_TOKEN } from '../src/shared/settings.ts'
import { SessionManager } from '../src/main/sessions/manager.ts'
import { equal, ok } from './support/harness.mjs'

equal(childEnv({ enableTaskTools: true }, { CLAUDE_CODE_ENABLE_TODO_TOOLS: '0' }).CLAUDE_CODE_ENABLE_TODO_TOOLS, '0', 'env: a shell task-tools value wins')
equal('CLAUDE_CODE_SESSION_ID' in childEnv({}, { CLAUDE_CODE_SESSION_ID: 'x' }), false, 'env: runtime markers are stripped')
for (const k of ['CLAUDE_CODE_CHILD_NOTES_DIR', 'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS', 'CLAUDE_CODE_3P_PROBE_WROTE_HAIKU_DEFAULT', 'CLAUDE_CODE_3P_PROBE_WROTE_OPUS_DEFAULT', 'CLAUDE_CODE_3P_PROBE_WROTE_SONNET_DEFAULT', 'CLAUDE_CODE_3P_SEEDED_OPUS_DEFAULT', 'CLAUDE_CODE_3P_SEEDED_SONNET_DEFAULT'])
  equal(k in childEnv({}, { [k]: 'x' }), false, `env: the parent's ${k} is stripped`)
equal(childEnv({}, { CLAUDE_CODE_PLUGIN_DIRS: '/p' }).CLAUDE_CODE_PLUGIN_DIRS, '/p', 'env: user-set plugin dirs pass through')
equal(childEnv({}, { CLAUDE_CODE_AUTO_MODE_SERVER: '0' }).CLAUDE_CODE_AUTO_MODE_SERVER, '0', "env: the shell's own classifier choice passes through")

const spawns = (): any[] => (globalThis as any).__spawns__ || []
const reset = (): void => {
  ;(globalThis as any).__spawns__ = []
}
const W = (c: any): any[] => c.stdin.writes.map((w: string) => JSON.parse(w))
const initId = (c: any): string => W(c).find((o: any) => o.request?.subtype === 'initialize')?.request_id
const ackInit = (c: any, commands: unknown[] = []): void =>
  c.stdout.emit(
    'data',
    JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: initId(c), response: { commands } } }) + '\n'
  )
const respond = (c: any, subtype: string, sub: 'success' | 'error', payload?: object): void => {
  const id = W(c).filter((o: any) => o.request?.subtype === subtype).pop()?.request_id
  c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: sub, request_id: id, response: payload } }) + '\n')
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const prep = (text: string) => async (_uuid: string) => ({ ok: true as const, content: text, text })
const mk = (opts: Record<string, unknown> = {}): ClaudeSession =>
  new ClaudeSession({ cliPath: 'claude', cwd: '/tmp', gated: true, model: 'orig', ...opts } as any)

// init flush + queue-before-ack
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  const sent = s.send(false, prep('hi'))
  await tick()
  ok(!W(c).some((o: any) => o.type === 'user'), 'transport: user msg queued before init ACK')
  ackInit(c)
  const r: any = await sent
  const env = W(c).find((o: any) => o.type === 'user')
  ok(!!env, 'transport: queued msg flushed on ACK')
  ok(r.ok && r.packetId === env?.uuid && r.text === 'hi' && r.joined === false, 'transport: the reply names the envelope uuid')
}

// One --settings carries ultracode and the write fence; a Quick session never gets the fence.
reset()
{
  const flags = (opts: Record<string, unknown>): string[] => {
    reset()
    mk(opts).start()
    const a: string[] = spawns()[0].spawnargs
    return a.flatMap((x, i) => (x === '--settings' ? [a[i + 1]] : []))
  }
  equal(
    JSON.stringify(flags({ ultracode: true, blockOutsideWrites: true })),
    JSON.stringify([JSON.stringify({ ultracode: true, permissions: { blockWritesOutsideWorkingDirectories: true } })]),
    'transport: ultracode and the fence merge into one --settings'
  )
  equal(flags({ blockOutsideWrites: true, ephemeral: true }).length, 0, 'transport: an ephemeral session gets no fence')
  equal(
    JSON.stringify(flags({ ultracode: true, autoCompactWindow: 600_000 })),
    JSON.stringify([JSON.stringify({ ultracode: true, autoCompactWindow: 600_000 })]),
    'transport: a pinned auto-compact window rides the same --settings'
  )
  equal(flags({}).length, 0, 'transport: no settings, no flag')
  equal(JSON.stringify(flags({ disabledConfig: ['hooks', 'mcp__a'] })), JSON.stringify([JSON.stringify({ disableAllHooks: true })]), 'transport: hooks off rides --settings')
}

// /autocompact's first line names the window; a bare "auto" is the model's full window, anything else no claim.
{
  const r = (result: string, is_error = false): string => JSON.stringify({ type: 'result', is_error, result })
  equal(JSON.stringify(parseAutoCompact(r('Auto-compact window for Opus 5.5: auto (400k tokens)\nAuto-compact summarizes...'))), JSON.stringify({ window: 400_000, fromSettings: false }), 'autocompact: auto with a figure')
  equal(JSON.stringify(parseAutoCompact(r('Auto-compact window for Opus 5.5: 1m tokens (from settings)'))), JSON.stringify({ window: 1_000_000, fromSettings: true }), 'autocompact: a settings pin says so')
  equal(JSON.stringify(parseAutoCompact(r('Auto-compact window for Opus 5.5: 600k tokens (from CLAUDE_CODE_AUTO_COMPACT_WINDOW)'))), JSON.stringify({ window: 600_000, fromSettings: false }), 'autocompact: an env pin is not a settings pin')
  equal(parseAutoCompact(r('Auto-compact window for Haiku 4.5: auto\nAuto-compact summarizes...'))?.window, 'full', 'autocompact: bare auto is the full window')
  equal(parseAutoCompact(r('Auto-compact window for Haiku 4.5: disabled')), null, 'autocompact: an unknown state makes no claim')
  equal(parseAutoCompact(r('Auto-compact window for Opus 5.5: auto (400k tokens)', true)), null, 'autocompact: an error result makes no claim')
  equal(parseAutoCompact('not json'), null, 'autocompact: garbage makes no claim')
}

// One --disallowedTools carries Quick's set and the switched-off config; hooks never lands in it.
reset()
{
  const argv = (opts: Record<string, unknown>): string[] => {
    reset()
    mk({ cluiMcp: { config: '{}', allow: ['x'] }, resumeSessionId: 'R', ...opts }).start()
    return spawns()[0].spawnargs
  }
  const a = argv({ ephemeral: true, disabledConfig: ['hooks', 'mcp__srv', 'Agent(rev)'] })
  equal(a.filter((x) => x === '--disallowedTools').length, 1, 'transport: one --disallowedTools')
  const list = a.slice(a.indexOf('--disallowedTools') + 1, a.indexOf('--mcp-config'))
  ok(list.includes('Task') && list.includes('mcp__srv') && list.includes('Agent(rev)') && !list.includes('hooks'), 'transport: it holds Quick tools and config tokens, not hooks')
  ok(['Edit', 'Write', 'NotebookEdit'].every((t) => list.includes(t)) && !list.includes('Bash'), 'transport: Quick withholds the file-edit tools and keeps Bash')
  ok(list.every((x) => !x.startsWith('--')), 'transport: the next flag closes the list')
  const b = argv({ disabledConfig: ['Agent(rev)'] })
  equal(JSON.stringify(b.slice(b.indexOf('--disallowedTools') + 1, b.indexOf('--mcp-config'))), JSON.stringify(['Agent(rev)']), 'transport: a full session carries only its config tokens')
  ok(!argv({ disabledConfig: ['hooks'] }).includes('--disallowedTools'), 'transport: hooks alone adds no --disallowedTools')
}

// reconnect write-safety + fork one-shot
reset()
{
  const s = mk({ resumeSessionId: 'ORIG', fork: true })
  s.start()
  const c1 = spawns()[0]
  ok(c1.spawnargs.includes('--fork-session'), 'transport: first spawn forks')
  ackInit(c1)
  c1.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'FORKED', cwd: '/tmp', tools: [], model: 'orig' }) + '\n')
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'FORKED' }) + '\n')
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  const during = s.send(false, prep('during-reconnect'))
  await tick()
  ok(!W(c1).some((o: any) => o.type === 'user'), 'transport: send during reconnect not written to ended stdin')
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  ok(!c2.spawnargs.includes('--fork-session'), 'transport: reconnect does not re-fork')
  ok(c2.spawnargs[c2.spawnargs.indexOf('--resume') + 1] === 'FORKED', 'transport: reconnect resumes the live id')
  ackInit(c2)
  await during
  ok(W(c2).some((o: any) => o.type === 'user' && o.message.content === 'during-reconnect'), 'transport: queued send flushed to new child')
}

// A resume knows its id before turn 1's init; a fork doesn't until init reports the new one.
reset()
{
  equal(mk({ resumeSessionId: 'ORIG' }).getSessionId(), 'ORIG', 'transport: a resume reports its id before init')
  equal(mk().getSessionId(), null, 'transport: a fresh session has no id before init')
  const f = mk({ resumeSessionId: 'ORIG', fork: true })
  equal(f.getSessionId(), null, "transport: a fork doesn't claim its source's id")
  f.start()
  const c = spawns()[0]
  c.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'FORKED', cwd: '/tmp', tools: [], model: 'orig' }) + '\n')
  equal(f.getSessionId(), 'FORKED', 'transport: a fork reports the id its init gave')
  f.stop()
}

// A fork that respawns before its init reported an id forks the source again instead of resuming it.
reset()
{
  const s = mk({ resumeSessionId: 'ORIG', fork: true })
  s.start()
  const c1 = spawns()[0]
  ackInit(c1)
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  ok(c2.spawnargs[c2.spawnargs.indexOf('--resume') + 1] === 'ORIG' && c2.spawnargs.includes('--fork-session'), 'transport: a pre-init fork respawn re-forks the source')
  s.stop()
}

// background_tasks false payload
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const p = s.backgroundTask('t1')
  respond(c, 'background_tasks', 'success', { backgrounded: false })
  ok((await p) === false, 'transport: background_tasks success+backgrounded:false → false')
}

// setModel commits only on success ACK
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const p = s.setModel('new')
  respond(c, 'set_model', 'success')
  ok((await p).ok, 'transport: setModel → ok on success ACK')
  const p2 = s.setModel('bad')
  const id = W(c).filter((o: any) => o.request?.subtype === 'set_model').pop()?.request_id
  const error = 'API error: 400 The provided model identifier is invalid · model not changed'
  c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error, error_code: 'check_rejected' } }) + '\n')
  const r2 = await p2
  ok(!r2.ok && r2.errorCode === 'check_rejected' && r2.reason === error && !r2.timedOut, 'transport: setModel error ACK carries the code and reason')
}

// Leaving a model that takes no effort re-sends the stored effort, clamped to the new model
reset()
{
  const s = mk({ model: 'claude-haiku-4-5-20251001', effort: 'xhigh' })
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const p = s.setModel('claude-sonnet-4-6')
  respond(c, 'set_model', 'success')
  await tick()
  respond(c, 'apply_flag_settings', 'success')
  ok((await p).ok, 'transport: regained-effort switch succeeds')
  const sent = W(c).filter((o: any) => o.request?.subtype === 'apply_flag_settings')
  ok(sent.length === 1 && sent[0].request.settings.effortLevel === 'high', 'transport: stored effort re-sent, clamped')
  await s.setEffort('high')
  ok(W(c).filter((o: any) => o.request?.subtype === 'apply_flag_settings').length === 1, 'transport: the follow-up setEffort no-ops')
  const p2 = s.setModel('claude-opus-5-5')
  respond(c, 'set_model', 'success')
  await p2
  ok(W(c).filter((o: any) => o.request?.subtype === 'apply_flag_settings').length === 1, 'transport: effort-to-effort switch sends no effort')
}

// init error ACK tears down instead of hanging
reset()
{
  const events: string[] = []
  const s = mk()
  s.on('event', (e) => events.push(e.type))
  s.start()
  const c = spawns()[0]
  c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: initId(c) } }) + '\n')
  ok(events.includes('error') && events.includes('process-exit'), 'transport: init error ACK → error + exit')
}

// an open elicitation is answered `cancel` on interrupt and on stop, and its card is withdrawn
reset()
{
  const s = mk()
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const elicit = (id: string): void =>
    c.stdout.emit('data', JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'elicitation', mcp_server_name: 'stub', message: 'Sign in', mode: 'url', url: 'https://example.com' } }) + '\n')
  const answers = (): any[] => W(c).filter((o: any) => o.type === 'control_response').map((o: any) => [o.response.request_id, o.response.response.action])
  elicit('e1')
  elicit('e2')
  s.respondElicitation('e1', { action: 'accept' })
  s.interrupt()
  ok(JSON.stringify(answers()) === '[["e1","accept"],["e2","cancel"]]', 'transport: interrupt cancels only the unanswered elicitation')
  ok(events.some((e) => e.type === 'permission-cancel' && e.requestId === 'e2'), 'transport: interrupt withdraws the open card')
  const cancelIdx = W(c).findIndex((o: any) => o.type === 'control_response' && o.response.request_id === 'e2')
  const intIdx = W(c).findIndex((o: any) => o.request?.subtype === 'interrupt')
  ok(cancelIdx >= 0 && cancelIdx < intIdx, 'transport: the cancel is written before the interrupt')
  s.interrupt()
  ok(answers().length === 2, 'transport: a second interrupt answers nothing twice')
  elicit('e3')
  s.stop()
  ok(answers().at(-1)?.[0] === 'e3' && answers().at(-1)?.[1] === 'cancel', 'transport: stop cancels an open elicitation')
}

// the test MCP config rides alongside Clui's in one variadic --mcp-config
reset()
{
  const s = mk({ cluiMcp: { config: '{"mcpServers":{}}', allow: [CHANGE_READ_TOOL] }, mcpConfigPath: '/tmp/stub.json' })
  s.start()
  const a: string[] = spawns()[0].spawnargs
  const i = a.indexOf('--mcp-config')
  ok(i >= 0 && a[i + 2] === '/tmp/stub.json' && a.indexOf('--mcp-config', i + 1) === -1, 'transport: both MCP configs in one --mcp-config')
  s.stop()
}

// The allow rules: the surface tool alone without the browser, the browser server after it with it. Each list
// ends at the next flag or at the end of argv.
reset()
{
  const allowed = (allow: string[], resume?: string): string[] => {
    const s = mk({ cluiMcp: { config: '{"mcpServers":{}}', allow }, ...(resume ? { resumeSessionId: resume } : {}) })
    s.start()
    const a: string[] = spawns().at(-1).spawnargs
    s.stop()
    const i = a.indexOf('--allowedTools')
    const end = a.findIndex((x, k) => k > i && x.startsWith('--'))
    return i < 0 ? [] : a.slice(i + 1, end < 0 ? undefined : end)
  }
  equal(allowed([CHANGE_READ_TOOL]).join(' '), 'mcp__clui-surface__change_read', 'transport: the surface allow rule alone, tool-level')
  equal(allowed([CHANGE_READ_TOOL, 'mcp__clui-browser'], 'S').join(' '), 'mcp__clui-surface__change_read mcp__clui-browser', 'transport: the browser rule after it, closed by --resume')
}

// One 0600 config file holds both servers, and an effort respawn writes the same contents again.
reset()
{
  const config = JSON.stringify({ mcpServers: { 'clui-surface': { type: 'http', url: 'u1' }, 'clui-browser': { type: 'http', url: 'u2' } } })
  const s = mk({ cluiMcp: { config, allow: [CHANGE_READ_TOOL] } })
  s.start()
  const c1 = spawns()[0]
  const file = (c: any): string => c.spawnargs[c.spawnargs.indexOf('--mcp-config') + 1]
  ok(c1.spawnargs.filter((x: string) => x === '--mcp-config').length === 1 && readFileSync(file(c1), 'utf8') === config, 'transport: one config file with both servers')
  equal(statSync(file(c1)).mode & 0o777, 0o600, 'transport: the config is 0600')
  ackInit(c1)
  c1.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'S', cwd: '/tmp', tools: [], model: 'orig' }) + '\n')
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'S' }) + '\n')
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  ok(!!c2 && readFileSync(file(c2), 'utf8') === config, 'transport: an effort respawn reuses the same config contents')
  s.stop()
}

// The appended prompt: one 0600 file flag ahead of the first variadic flag, gone once the CLI has read it, written again on a respawn.
reset()
{
  const cluiMcp = { config: '{"mcpServers":{}}', allow: [CHANGE_READ_TOOL] }
  const flag = '--append-system-prompt-file'
  const file = (c: any): string => c.spawnargs[c.spawnargs.indexOf(flag) + 1]
  const s = mk({ cluiMcp, appendSystemPrompt: 'BLOCK' })
  s.start()
  const c1 = spawns()[0]
  const a: string[] = c1.spawnargs
  ok(a.filter((x) => x === flag).length === 1 && a.indexOf(flag) < a.indexOf('--mcp-config'), 'transport: one append flag, before --mcp-config')
  equal(readFileSync(file(c1), 'utf8'), 'BLOCK', 'transport: the append file holds the text')
  equal(statSync(file(c1)).mode & 0o777, 0o600, 'transport: the append file is 0600')
  ackInit(c1)
  c1.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'S', cwd: '/tmp', tools: [], model: 'orig' }) + '\n')
  ok(!existsSync(file(c1)), 'transport: the append file is removed after init')
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'S' }) + '\n')
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  equal(readFileSync(file(c2), 'utf8'), 'BLOCK', 'transport: an effort respawn passes the same text')
  s.stop()
  ok(!existsSync(file(c2)), 'transport: stop removes the append file')

  const args = (opts: Record<string, unknown>): string[] => {
    reset()
    const t = mk({ cluiMcp, ...opts })
    t.start()
    t.stop()
    return spawns()[0].spawnargs
  }
  const q = args({ appendSystemPrompt: 'Q', ephemeral: true })
  ok(q.indexOf(flag) >= 0 && q.indexOf(flag) < q.indexOf('--disallowedTools'), 'transport: Quick puts it before --disallowedTools')
  ok(!args({}).includes(flag), 'transport: no text, no flag')
}

// onWritten: once, right after its envelope is written; never for a send that wasn't.
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const seen: string[] = []
  const r: any = await s.send(false, async (uuid) => ({
    ok: true,
    content: 'x',
    text: 'x',
    onWritten: () => seen.push(`${uuid}:${W(c).filter((o: any) => o.type === 'user' && o.uuid === uuid).length}`)
  }))
  equal(seen.join(), `${r.packetId}:1`, 'transport: onWritten runs once, after the envelope is written')
  const stopped = mk()
  stopped.start()
  const c2 = spawns()[1]
  let ran = 0
  const sent = stopped.send(false, async () => ({ ok: true, content: 'y', text: 'y', onWritten: () => ran++ }))
  stopped.interrupt()
  ackInit(c2)
  ok(((await sent) as any).reason === 'cancelled' && ran === 0, 'transport: a cancelled send never runs onWritten')
}

// One outbox: a slow first prepare can't let the second message overtake it.
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  ackInit(c)
  let release!: () => void
  const slow = s.send(false, async () => {
    await new Promise<void>((r) => (release = r))
    return { ok: true, content: 'first', text: 'first' }
  })
  const fast = s.send(false, prep('second'))
  await tick()
  ok(!W(c).some((o: any) => o.type === 'user'), 'transport: the second message waits for the first prepare')
  release()
  await Promise.all([slow, fast])
  ok(W(c).filter((o: any) => o.type === 'user').map((o: any) => o.message.content).join() === 'first,second', 'transport: messages write in send order')
}

// A Stop before the init ACK cancels what hasn't been written.
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  const sent = s.send(false, prep('stopped'))
  s.interrupt()
  ackInit(c)
  const r: any = await sent
  ok(r.ok === false && r.reason === 'cancelled' && !W(c).some((o: any) => o.type === 'user'), 'transport: interrupt before init ACK cancels the send')
}

// A reconnect during prepare re-prepares against the new child, and the uuid is the packetId in the text.
reset()
{
  const s = mk({ resumeSessionId: 'ORIG' })
  s.start()
  const c1 = spawns()[0]
  ackInit(c1)
  c1.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'S', cwd: '/tmp', tools: [], model: 'orig' }) + '\n')
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'S' }) + '\n')
  const uuids: string[] = []
  const written: string[] = []
  let first = true
  let release!: () => void
  const sent = s.send(false, async (uuid) => {
    uuids.push(uuid)
    if (first) {
      first = false
      await new Promise<void>((r) => (release = r))
    }
    return { ok: true, content: `id ${uuid}`, text: `id ${uuid}`, onWritten: () => written.push(uuid) }
  })
  await tick()
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  release()
  await tick()
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  ackInit(c2)
  const r: any = await sent
  const env = W(c2).find((o: any) => o.type === 'user')
  ok(uuids.length === 2 && !W(c1).some((o: any) => o.type === 'user'), 'transport: a reconnect during prepare prepares again and skips the old child')
  ok(env && env.uuid === r.packetId && env.message.content === `id ${env.uuid}`, 'transport: the envelope uuid is the packetId in its text')
  ok(written.length === 1 && written[0] === env?.uuid && written[0] === uuids[1], "transport: only the second preparation's onWritten runs, with the uuid written")
}

// Send now joins an open turn and arms the cut; with no turn open it starts one.
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const r: any = await s.send(true, prep('now'))
  ok(r.ok && r.joined === false, 'transport: send now with no open turn starts one')
}

// A side fork is the parent's launch plus the fork, no-persistence, mode and deny-hook flags, and nothing else.
reset()
{
  const parent = { model: 'claude-haiku-4-5', effort: 'low', ultracode: true, appendSystemPrompt: 'APPEND', disabledConfig: ['Agent(x)'], cluiMcp: { config: '{"mcpServers":{}}', allow: ['mcp__clui-browser'] }, name: 'p' }
  const launch = (opts: Record<string, unknown>): { args: string[]; files: string[] } => {
    reset()
    mk(opts).start()
    const args: string[] = spawns()[0].spawnargs
    const at = (flag: string): string => readFileSync(args[args.indexOf(flag) + 1], 'utf8')
    return { args, files: [at('--append-system-prompt-file'), at('--mcp-config')] }
  }
  const after = (args: string[], flag: string, n = 1): string => JSON.stringify(args.slice(args.indexOf(flag) + 1, args.indexOf(flag) + 1 + n))
  const p = launch(parent)
  const { name: _name, ...base } = parent
  const sideOpts = { ...base, resumeSessionId: 's', fork: true, permissionMode: 'default', side: { hook: '/bin/sh /x' } }
  const sd = launch(sideOpts)
  const a = sd.args
  ok(a.includes('--no-session-persistence') && after(a, '--permission-mode') === '["default"]', 'side argv: no persistence and an explicit mode')
  equal(JSON.stringify(a.slice(-3)), '["--resume","s","--fork-session"]', 'side argv: the fork closes the argv')
  ok(!a.includes('-n') && !a.includes('--tools') && !a.includes('--strict-mcp-config'), 'side argv: no name, no tool list, no strict MCP')
  equal(a.filter((x) => x === '--settings').length, 1, 'side argv: one --settings')
  const settings = JSON.parse(a[a.indexOf('--settings') + 1])
  ok(settings.ultracode === true && settings.disableAllHooks === false, "side argv: the settings keep the parent's ultracode and override any disableAllHooks")
  equal(JSON.stringify(settings.hooks.PreToolUse[0]), JSON.stringify({ matcher: '*', hooks: [{ type: 'command', command: '/bin/sh /x', onFailure: 'block' }] }), 'side argv: the deny hook runs on every tool and a hook failure blocks')
  for (const flag of ['--model', '--effort', '--disallowedTools', '--allowedTools'])
    equal(after(a, flag), after(p.args, flag), `side argv: ${flag} matches the parent's`)
  ok(!a.includes('Task'), 'side argv: none of Quick’s withheld tools')
  ok(p.args.includes('--allow-dangerously-skip-permissions') && a.includes('--allow-dangerously-skip-permissions'), 'argv: every launch allows a live switch to Autonomous')
  equal(JSON.stringify(sd.files), JSON.stringify(p.files), "side argv: the appended prompt and MCP config hold the parent's text")
  reset()
  let threw = false
  try {
    mk({ ...sideOpts, disabledConfig: ['Agent(x)', HOOKS_TOKEN] }).start()
  } catch {
    threw = true
  }
  ok(threw && !spawns().length, 'side argv: a side launched with hooks off never spawns')
}

// The initialize ACK reports the session ready, with the provider when the CLI names one.
reset()
{
  const ready = (response: object): any[] => {
    reset()
    const s = mk()
    const seen: any[] = []
    s.on('event', (e) => e.type === 'session-ready' && seen.push(e))
    s.start()
    const c = spawns()[0]
    c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: initId(c), response } }) + '\n')
    return seen
  }
  equal(JSON.stringify(ready({ account: { apiProvider: 'bedrock' } })), '[{"type":"session-ready","provider":"bedrock"}]', 'ready: the ACK names its provider')
  equal(JSON.stringify(ready({})), '[{"type":"session-ready"}]', 'ready: an ACK without an account still reports ready')
  equal(JSON.stringify(ready({ account: { apiProvider: 'nope' } })), '[{"type":"session-ready"}]', 'ready: an unknown provider is dropped')
  equal(JSON.stringify(ready({ capabilities: ['x', 'get_usage_detached_v1'] })), '[{"type":"session-ready","usageDetails":true}]', 'ready: get_usage_detached_v1 enables usage details')
  equal(JSON.stringify(ready({ capabilities: 'get_usage_detached_v1' })), '[{"type":"session-ready"}]', 'ready: capabilities that are not a list enable nothing')
}

// Schedules: the ACK seeds them; a schedule tool's result and a scheduled turn read them back with the same flags.
reset()
{
  const s = mk()
  const seen: any[] = []
  s.on('event', (e) => e.type === 'schedules' && seen.push(e.schedules))
  s.start()
  const c = spawns()[0]
  const out = (o: object): void => void c.stdout.emit('data', JSON.stringify(o) + '\n')
  const cron = { id: 'a1', schedule: '*/10 * * * *', recurring: true, prompt: 'say tick', next_fire_at: 1797512550515.7766 }
  out({ type: 'control_response', response: { subtype: 'success', request_id: initId(c), response: { work_in_flight: { session_cron_list: [cron, { id: 'bad' }] } } } })
  equal(
    JSON.stringify(seen),
    JSON.stringify([[{ id: 'a1', prompt: 'say tick', schedule: '*/10 * * * *', recurring: true, nextFireAt: cron.next_fire_at }]]),
    'schedules: the ACK seeds the list and drops a malformed entry'
  )
  const rereads = (): any[] => W(c).filter((o: any) => o.request?.subtype === 'initialize').slice(1)
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'CronCreate', input: {} }, { type: 'tool_use', id: 't2', name: 'Bash', input: {} }] } })
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } })
  equal(rereads().length, 0, 'schedules: an unrelated result reads nothing back')
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Scheduled' }] } })
  ok(rereads().length === 1 && rereads()[0].request.forwardSubagentText && rereads()[0].request.perTaskStopAffordance, 'schedules: a CronCreate result reads the list back with the spawn flags')
  respond(c, 'initialize', 'success', { work_in_flight: { session_cron_list: [] } })
  await tick()
  equal(JSON.stringify(seen.at(-1)), '[]', 'schedules: the read-back replaces the list')
  out({ type: 'command_lifecycle', command_uuid: 'x', state: 'started' })
  equal(rereads().length, 1, "schedules: a peer's turn reads nothing back")
  out({ type: 'command_lifecycle', command_uuid: 'y', state: 'started', wakeup_source: 'schedule_wakeup' })
  equal(rereads().length, 2, 'schedules: a scheduled turn reads the list back')
}

// get_usage's session parses only with every total present; a malformed model row is dropped.
{
  const totals = { total_cost_usd: 1.5, total_api_duration_ms: 1000, total_duration_ms: 2000, total_lines_added: 3, total_lines_removed: 1 }
  const row = { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, costUSD: 0.5 }
  const u = parseUsage({ ...totals, model_usage: { a: { ...row, canonicalModel: 'A', provider: 'bedrock' }, b: row, c: { ...row, costUSD: '1' } } })
  const kept = { ...row, thinkingTokens: 0 }
  ok(isDeepStrictEqual(u?.model_usage, { a: { ...kept, canonicalModel: 'A' }, b: kept }), 'usage: rows keep the shown fields, thinking defaults to 0, a bad row is dropped')
  equal(parseUsage({ ...totals, total_lines_added: undefined }), null, 'usage: a missing total fails the read')
  equal(JSON.stringify(parseUsage(totals)?.model_usage), '{}', 'usage: no model_usage reads as no rows')
}

// A verdict reaches the CLI as behavior plus its input or message, whatever else the renderer sent.
reset()
{
  const m = new SessionManager(() => {}, () => {})
  m.start('h', { cliPath: 'claude', cwd: '/tmp', gated: true })
  const c = spawns()[0]
  const last = (): any => W(c).at(-1).response.response
  for (const id of ['r1', 'r2'])
    c.stdout.emit('data', JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }) + '\n')
  m.respondPermission('h', { requestId: 'r1', behavior: 'allow', updatedInput: { a: 1 }, updatedPermissions: [{ type: 'setMode' }] } as any)
  equal(JSON.stringify(last()), '{"behavior":"allow","updatedInput":{"a":1}}', 'verdict: an allow carries only its input')
  m.respondPermission('h', { requestId: 'r2', behavior: 'deny', message: 'no', interrupt: true } as any)
  equal(JSON.stringify(last()), '{"behavior":"deny","message":"no"}', 'verdict: a deny carries only its message')
  m.stopAll()
}

// Corrupt ~/.claude.json, as 2.1.351 reports it before init: one typed fault, none of its stderr, no generic failed turn.
{
  const RESTORE = 'CLAUDE_CODE_RESTORE_CONFIG_FROM_BACKUP'
  equal(childEnv({}, { [RESTORE]: '1' })[RESTORE], undefined, "env: a shell's restore value never restores")
  equal(childEnv({ restoreConfig: true }, {})[RESTORE], '1', 'env: the launch that asks restores')
  const path = '/tmp/cfg/.claude.json'
  const report = [
    '',
    `Claude configuration file at ${path} is corrupted: JSON Parse error: Property name must be a string literal`,
    'The corrupted file has been backed up to: /tmp/cfg/backups/.claude.json.corrupted.1',
    'A backup file exists at: /tmp/cfg/backups/.claude.json.backup.1',
    'You can manually restore it by running: cp -f "/tmp/cfg/backups/.claude.json.backup.1" "/tmp/cfg/.claude.json"',
    '',
    `Configuration error in ${path}: JSON Parse error: Property name must be a string literal`,
    ''
  ].join('\n')
  const result = (backup: boolean): string =>
    JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, errors: [`Configuration error in ${path}`], startup_failure_reason: 'config_file_invalid', invalid_config_file: { path, is_global: true, backup_searched: true, ...(backup ? { backup_path: '/tmp/cfg/backups/.claude.json.backup.1' } : {}) } }) + '\n'
  for (const backup of [true, false]) {
    reset()
    const s = mk()
    const events: any[] = []
    s.on('event', (e) => events.push(e))
    s.start()
    const c = spawns()[0]
    equal(c.spawnopts.env[RESTORE], undefined, 'config: a plain launch does not restore')
    c.stderr.emit('data', report)
    c.stdout.emit('data', result(backup))
    c.emit('close', 1)
    equal(JSON.stringify(events.filter((e) => e.type !== 'process-replaced').map((e) => e.type)), '["config-corrupt","process-exit"]', `config: only the fault and the exit (backup ${backup})`)
    equal(JSON.stringify(events[0]), JSON.stringify({ type: 'config-corrupt', path, backup }), `config: the fault names the path and whether a backup exists (backup ${backup})`)
  }

  // The restore run prints the same report, restores, then handshakes; nothing it printed is an error.
  reset()
  const s = mk({ restoreConfig: true })
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c1 = spawns()[0]
  equal(c1.spawnopts.env[RESTORE], '1', 'config: the restore launch carries the variable')
  ok(!('restoreConfig' in s.options()), 'config: a side fork cloned from options() does not restore')
  c1.stderr.emit('data', `Claude configuration file at ${path} is corrupted: JSON Parse error\nThe corrupted file has already been backed up.\n`)
  ackInit(c1)
  c1.stderr.emit('data', `Restored ${path} from /tmp/cfg/backups/.claude.json.backup.1. Changes made since that backup are lost.\n`)
  ok(!events.some((e) => e.type === 'error'), 'config: the restore run reports no error')
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  c1.emit('close', 0)
  await tick()
  equal(spawns()[1].spawnopts.env[RESTORE], undefined, 'config: a later respawn does not restore again')
  ok(!events.some((e) => e.type === 'config-corrupt'), 'config: a restore that handshook is no fault')
  s.stop()
}

// Sign-in expiry warnings (2.1.351): the CLI's prefix and remedy, a middle invented around the binary's fragments.
{
  reset()
  const s = mk()
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const org = 'Warning: your organization sign-in ends at 2026-12-20 14:00 UTC. Renewing it does not move that date. Run claude auth login now, or use claude setup-token for unattended jobs.'
  const any = 'Warning: this sign-in can end at any time from now until 2026-12-24 09:00 UTC (2026-12-20 09:00 UTC at the earliest). Renewing it does not move those dates. Run claude auth login before then, or use claude setup-token for unattended jobs.'
  const ended = 'Warning: this sign-in may have ended between 2026-12-16 09:00 and 2026-12-17 09:00 UTC. If requests are refused, run claude auth login, or use claude setup-token for unattended jobs.'
  const google = 'Warning: this sign-in ends between 2026-12-20 09:00 and 2026-12-20 10:00 UTC, because the token exchanged for it (credential_source in the Google credentials file) expires then. Unless that token is renewed first, requests to this upstream will fail.'
  const drifted ='Warning: your organization sign-in ends at 2026-12-20 14:00 UTC. Run claude login.'
  c.stderr.emit('data', [org, org, any, ended, google, drifted, 'Warning: Opus 4.8 not available, using Opus 4.7 for this session', ''].join('\n'))
  const errors = events.filter((e) => e.type === 'error')
  equal(
    JSON.stringify(errors.map((e) => [e.severity, e.message])),
    JSON.stringify([
      ['info', 'Your organization sign-in ends at 2026-12-20 14:00 UTC. Renewing it does not move that date. Run claude auth login in a terminal now.'],
      ['info', 'This sign-in can end at any time from now until 2026-12-24 09:00 UTC (2026-12-20 09:00 UTC at the earliest). Renewing it does not move those dates. Run claude auth login in a terminal before then.'],
      ['info', 'This sign-in may have ended between 2026-12-16 09:00 and 2026-12-17 09:00 UTC. If requests are refused, run claude auth login in a terminal.'],
      ['info', 'This sign-in ends between 2026-12-20 09:00 and 2026-12-20 10:00 UTC, because the token exchanged for it (credential_source in the Google credentials file) expires then. Unless that token is renewed first, requests to this upstream will fail.'],
      ['info', 'Your organization sign-in ends at 2026-12-20 14:00 UTC. Run claude login.']
    ]),
    'expiry: both warnings advise once each, a changed tail keeps its text, any other warning drops'
  )
  s.stop()
}

// A failed live effort change waits out the open turn: the respawn's SIGTERM would end it with no result.
reset()
{
  const s = mk({ effort: 'high' })
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c1 = spawns()[0]
  let kills = 0
  c1.kill = () => ++kills > 0
  ackInit(c1)
  const r: any = await s.send(false, prep('sleep'))
  s.setEffort('low')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  const notices = (): string[] => events.filter((e) => e.type === 'error' && e.untilInit).map((e) => e.message)
  ok(kills === 0 && !notices().length, 'transport: a mid-turn effort failure kills nothing yet')
  s.setEffort('medium')
  await tick()
  equal(W(c1).filter((o: any) => o.request?.subtype === 'apply_flag_settings').length, 1, 'transport: a second change while deferred only moves the target')
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', user_message_uuids: [r.packetId] }) + '\n')
  ok(kills === 1 && notices().length === 1 && notices()[0].includes('"medium"'), "transport: the turn's result starts the respawn, naming the latest effort")
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  equal(c2.spawnargs[c2.spawnargs.indexOf('--effort') + 1], 'medium', 'transport: the respawn carries the latest effort')
  equal(JSON.stringify(events.find((e) => e.type === 'process-replaced')), JSON.stringify({ type: 'process-replaced', midTurn: false }), 'transport: a respawn at the boundary cut no turn')
  s.stop()
}

// Background work holds the respawn too, a new child starts with no snapshot, and a live success says nothing.
reset()
{
  const s = mk({ effort: 'high' })
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c1 = spawns()[0]
  let kills = 0
  c1.kill = () => ++kills > 0
  ackInit(c1)
  const out = (env: object): void => void c1.stdout.emit('data', JSON.stringify(env) + '\n')
  const waits = (): string => JSON.stringify(events.filter((e) => e.type === 'effort-deferred'))
  s.setEffort('max')
  await tick()
  respond(c1, 'apply_flag_settings', 'success')
  await tick()
  equal(waits(), '[]', 'transport: a live effort change emits no deferral')
  const r: any = await s.send(false, prep('watch'))
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'w1', task_type: 'local_workflow' }] })
  s.setEffort('low')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  const wait = (effort: string, waitingOn: string | null): object => ({ type: 'effort-deferred', effort, running: 'max', waitingOn })
  equal(waits(), JSON.stringify([wait('low', 'turn')]), 'transport: the deferral names the turn first and the effort the live change set')
  s.applyEffortNow()
  equal(kills, 0, 'transport: apply-now never cuts a running turn')
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', user_message_uuids: [r.packetId] })
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'w1', task_type: 'local_workflow' }] })
  equal(kills, 0, "transport: the turn's end leaves an untracked workflow running")
  equal(waits(), JSON.stringify([wait('low', 'turn'), wait('low', 'background')]), 'transport: the reason moves to the background once, not per envelope')
  s.setEffort('medium')
  await tick()
  equal(JSON.stringify(events.filter((e) => e.type === 'effort-deferred').pop()), JSON.stringify(wait('medium', 'background')), 'transport: a new target while waiting is reported')
  s.setEffort('max')
  await tick()
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  ok(kills === 0 && JSON.stringify(events.filter((e) => e.type === 'effort-deferred').pop()) === JSON.stringify(wait('max', null)), 'transport: picking the running effort again drops the wait and its respawn')
  out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'w2', task_type: 'local_workflow' }] })
  s.setEffort('low')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  s.applyEffortNow()
  ok(kills === 1 && JSON.stringify(events.filter((e) => e.type === 'effort-deferred').pop()) === JSON.stringify(wait('low', null)), 'transport: apply-now respawns over background work and clears the wait')
  c1.emit('close', 0)
  await tick()
  const c2 = spawns()[1]
  equal(c2.spawnargs[c2.spawnargs.indexOf('--effort') + 1], 'low', 'transport: the respawn carries the latest effort')
  let kills2 = 0
  c2.kill = () => ++kills2 > 0
  ackInit(c2)
  const before = events.length
  s.setEffort('high')
  await tick()
  respond(c2, 'apply_flag_settings', 'error')
  await tick()
  ok(kills2 === 1 && !events.slice(before).some((e) => e.type === 'effort-deferred'), "transport: the dead child's snapshot holds nothing on the next")
  s.stop()
}

// A deferred respawn dies with its session, and an idle failure still respawns at once.
reset()
{
  const s = mk({ effort: 'high' })
  s.start()
  const c1 = spawns()[0]
  ackInit(c1)
  const r: any = await s.send(false, prep('sleep'))
  s.setEffort('low')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  c1.emit('close', 0)
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', user_message_uuids: [r.packetId] }) + '\n')
  await tick()
  equal(spawns().length, 1, 'transport: an exit cancels a deferred respawn')

  reset()
  const t = mk({ effort: 'high' })
  t.start()
  const d1 = spawns()[0]
  let kills = 0
  d1.kill = () => ++kills > 0
  ackInit(d1)
  t.setEffort('low')
  await tick()
  respond(d1, 'apply_flag_settings', 'error')
  await tick()
  equal(kills, 1, 'transport: an idle effort failure respawns at once')
  t.stop()
}

// A respawn that lands mid-turn says so, which is what lets the renderer close the turn.
reset()
{
  const s = mk({ resumeSessionId: 'R' })
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c1 = spawns()[0]
  ackInit(c1)
  await s.send(false, prep('sleep'))
  ;(s as any).respawnWith()
  c1.emit('close', 0)
  await tick()
  equal(events.find((e) => e.type === 'process-replaced')?.midTurn, true, 'transport: a mid-turn respawn reports the cut turn')
  s.stop()
}

// MCP sign-in: only a web link opens, and the poll reports the server once it connects.
{
  ok(isSignInUrl('https://idp.example/authorize?x=1'), 'sign-in url: https opens')
  ok(isSignInUrl('http://localhost:8123/authorize') && isSignInUrl('http://127.0.0.1/a'), 'sign-in url: http opens on this machine')
  ok(!isSignInUrl('http://idp.example/authorize'), 'sign-in url: http elsewhere does not')
  ok(!isSignInUrl('file:///etc/passwd') && !isSignInUrl('javascript:alert(1)') && !isSignInUrl('x-app://a') && !isSignInUrl(42), 'sign-in url: nothing else opens')
}
reset()
{
  const s = mk()
  s.start()
  const c = spawns()[0]
  ackInit(c)
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  const opened: string[] = []
  const open = async (url: string): Promise<void> => void opened.push(url)
  const status = (st: string): void => respond(c, 'mcp_status', 'success', { mcpServers: [{ name: 'srv', status: st, transport: 'http' }] })
  const sub = (name: string): number => W(c).filter((o: any) => o.request?.subtype === name).length

  let r = s.mcpSignIn('srv', open)
  await tick()
  status('needs-auth')
  await tick()
  respond(c, 'mcp_authenticate', 'success', { authUrl: 'file:///etc/passwd', requiresUserAction: true })
  equal(JSON.stringify(await r), '{"ok":false,"badUrl":true}', 'transport: a non-web authUrl is refused')
  equal(opened.length, 0, 'transport: and never opened')

  r = s.mcpSignIn('srv', open)
  await tick()
  status('needs-auth')
  await tick()
  const id = W(c).filter((o: any) => o.request?.subtype === 'mcp_authenticate').pop().request_id
  c.stdout.emit('data', JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Server not found: srv' } }) + '\n')
  equal(JSON.stringify(await r), '{"ok":false,"error":"Server not found: srv"}', 'transport: an error reply is final, in the CLI\'s words')

  r = s.mcpSignIn('srv', open)
  await tick()
  status('needs-auth')
  await tick()
  equal(W(c).filter((o: any) => o.request?.subtype === 'mcp_authenticate').pop().request.serverName, 'srv', 'transport: mcp_authenticate names the server')
  respond(c, 'mcp_authenticate', 'success', { authUrl: 'http://localhost:9/authorize', requiresUserAction: true, callbackExpected: true })
  equal(JSON.stringify(await r), '{"ok":true,"opened":true}', 'transport: a web authUrl opens')
  equal(opened[0], 'http://localhost:9/authorize', 'transport: in the default browser')
  const before = sub('mcp_status')
  await new Promise((res) => setTimeout(res, 1050))
  equal(sub('mcp_status'), before + 1, 'transport: the sign-in is polled')
  status('connected')
  await tick()
  const up = events.filter((e) => e.type === 'mcp-servers').pop()
  equal(up?.servers[0].status, 'connected', 'transport: a connected server is reported')
  await new Promise((res) => setTimeout(res, 1050))
  equal(sub('mcp_status'), before + 1, 'transport: and the poll stops')

  r = s.mcpSignIn('srv', open)
  await tick()
  status('connected')
  equal(JSON.stringify(await r), '{"ok":true,"opened":false}', 'transport: an already connected server skips the browser')
  ok(events.filter((e) => e.type === 'mcp-servers').length === 2, 'transport: and is reported again, unchanged list or not')
  s.stop()
}

// A turn the CLI started (a wake, a peer message) has no Clui uuid, so its init and result bracket it instead.
for (const [label, opening, closing] of [
  ['task-notification', [{ type: 'system', subtype: 'init', session_id: 'S', model: 'orig' }, { type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' }], { origin: { kind: 'task-notification' } }],
  ['peer', [{ type: 'command_lifecycle', command_uuid: 'p1', state: 'started' }], { origin: { kind: 'peer', name: 'other', body: 'hi' } }]
] as const) {
  reset()
  const s = mk({ effort: 'high' })
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c1 = spawns()[0]
  let kills = 0
  c1.kill = () => ++kills > 0
  ackInit(c1)
  for (const env of opening) c1.stdout.emit('data', JSON.stringify(env) + '\n')
  s.setEffort('low')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  equal(kills, 0, `transport: an effort failure during a ${label} turn kills nothing yet`)
  c1.stdout.emit('data', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', ...closing }) + '\n')
  equal(kills, 1, `transport: the ${label} turn's result starts the respawn`)
  c1.emit('close', 0)
  await tick()
  equal(events.find((e) => e.type === 'process-replaced')?.midTurn, false, `transport: the ${label} respawn cut no turn`)
  s.stop()
}

// A CLI-started turn that never reports a result still can't hold a respawn past its process.
reset()
{
  const s = mk({ effort: 'high' })
  const events: any[] = []
  s.on('event', (e) => events.push(e))
  s.start()
  const c1 = spawns()[0]
  let kills = 0
  c1.kill = () => ++kills > 0
  ackInit(c1)
  c1.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'S', model: 'orig' }) + '\n')
  s.setEffort('low')
  await tick()
  respond(c1, 'apply_flag_settings', 'error')
  await tick()
  c1.emit('close', 0)
  await tick()
  ok(kills === 0 && spawns().length === 1, 'transport: an exit mid CLI-started turn drops the deferred respawn')
  ok(events.some((e) => e.type === 'process-exit'), 'transport: and the session ends instead of waiting on it')
  s.stop()
}
