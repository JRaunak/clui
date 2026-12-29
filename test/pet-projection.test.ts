// Boundary: the privacy projection from main's stamped stream to the pet. A sentinel sits in every field the pet
// must not see; none may survive, and every field the adapter reads must cross unchanged.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { artifactOf, DROPPED, isPetEvent, project } from '../src/shared/pet.ts'
import { equal, ok } from './support/harness.mjs'

const S = 'SENTINEL-7f3a'
const same = (a: unknown, b: unknown, msg: string): void => ok(isDeepStrictEqual(a, b), `${msg}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`)

/** The `type` tags of one exported union, read from source so a new variant fails here before it reaches the pet. */
function tags(file: string, union: string): string[] {
  const src = readFileSync(new URL(`../src/shared/${file}`, import.meta.url), 'utf8')
  const start = src.indexOf(`export type ${union} =`)
  const body = src.slice(start, src.indexOf('\nexport ', start + 1))
  return [...new Set([...body.matchAll(/type: '([a-z-]+)'/g)].map((m) => m[1]))]
}

const session: Record<string, object> = {
  'session-init': { sessionId: S, model: S, cwd: S, permissionMode: S, tools: [S], mcpServers: [{ name: S, status: S }], autoMemory: S },
  'slash-commands': { commands: [{ name: S, description: S, argumentHint: S }] },
  'model-efforts': { efforts: { [S]: ['high'] } },
  reconnected: {},
  'session-ready': { provider: 'firstParty', usageDetails: true },
  'message-start': {},
  'text-delta': { text: S, contextUsage: { model: S, categories: [S] } },
  'thinking-delta': { text: S },
  'thinking-tokens': { estimated: 12 },
  'compact-status': { state: 'failed', error: S },
  'compact-boundary': { trigger: S, preTokens: 10, postTokens: 5 },
  'tool-use-start': { id: 'tu1', name: 'mcp__clui-browser__navigate' },
  'tool-use-input-delta': { id: 'tu1', partialJson: S },
  'tool-use-stop': { id: 'tu1', input: { command: S, description: S, run_in_background: true, block: false } },
  'tool-result': {
    toolUseId: 'tu1',
    content: S,
    isError: false,
    notRun: 'skipped',
    stopped: false,
    toolUses: 3,
    resolvedModel: S,
    needsAuth: { server: S, only: true },
    resultParts: [{ kind: S, length: 1 }]
  },
  'mcp-servers': { servers: [{ name: S, status: S }] },
  'mcp-auth-expired': { server: S },
  'model-fallback': { model: S, original: S, trigger: S },
  'model-replied': { model: S },
  'permission-check': { toolUseId: 'tu1', checking: false },
  'rate-limit': { info: { status: 'rejected', resetsAt: 1, window: S, utilization: 0.9, extraUsage: false } },
  'turn-complete': { stopReason: S },
  'workflow-started': { taskId: 'wf1', toolUseId: 'tu2', name: S, description: S },
  'workflow-progress': { taskId: 'wf1', phases: [{ index: 0, title: S }], agents: [{ index: 0, label: S, phaseIndex: 0, state: S, promptPreview: S }] },
  'workflow-ended': { taskId: 'wf1', status: 'failed', summary: S },
  'agent-usage': { taskId: 'a1', toolUseId: 'tu4', toolUses: 2, activity: S },
  'subagent-message': { parentToolUseId: 'tu4', role: 'assistant', kind: 'text', text: S },
  'subagent-tool': { parentToolUseId: 'tu4', toolUseId: 'tu5', name: S, input: { command: S } },
  'subagent-tool-result': { parentToolUseId: 'tu4', toolUseId: 'tu5', content: S, isError: false },
  'subagent-nested': { parentToolUseId: 'tu4', childToolUseId: 'tu6', name: S, description: S, subagentType: S },
  result: {
    sessionId: S,
    isError: false,
    result: S,
    totalCostUsd: 0.5,
    fromTaskNotification: false,
    fromPeer: false,
    denials: [{ toolName: S, input: { command: S }, reason: S, code: S }],
    usage: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [{ model: S }] },
    messageId: S,
    answersUser: true,
    wokenRunId: 'run1',
    sendNowPending: false,
    endReason: { kind: 'early', reason: S },
    durationMs: 9,
    localCommand: false,
    userMessageUuids: ['u1', 'u2'],
    quiet: true,
    fellBack: true
  },
  'peer-pending': {},
  'peer-message': { from: S, body: S, senderTaskId: S, name: S },
  'peer-lifecycle-end': {},
  'permission-request': {
    requestId: 'r1',
    toolName: 'Bash',
    input: { command: S },
    toolUseId: 'tu1',
    title: S,
    displayName: S,
    description: S,
    permissionSuggestions: [{ type: S, mode: S, destination: S }],
    decisionReason: S,
    decisionReasonType: S,
    decisionReasonCode: S,
    blockedPath: S,
    suppressAlwaysAllow: true,
    agentToolUseId: S,
    agentDescription: S,
    agentId: S,
    autoModeUnchecked: true
  },
  'cli-message': { text: S, source: S, blocked: false, command: S, prompt: S, level: 'warning', remedy: 'new-session' },
  'elicitation-request': { requestId: 'r2', request: { serverName: S, message: S, mode: 'url', url: S, elicitationId: S, requestedSchema: { x: S } } },
  'permission-cancel': { requestId: 'r1' },
  'permission-mode-changed': { mode: 'plan' },
  'context-usage': { usedTokens: 1, contextWindow: 2, usedPercent: 50, measured: true, cacheRead: 1, cacheWrite: 0 },
  'bg-task-started': { taskId: 't1', toolUseId: 'tu3', description: S, taskType: 'monitor_ws', runId: 'run1' },
  'bg-task-updated': { taskId: 't1', status: 'killed', summary: S },
  'bg-task-notification': { taskId: 't1', status: 'completed', summary: S, runId: 'run1', durationMs: 4 },
  'bg-tasks-changed': { taskIds: ['t1', 't2'] },
  'task-list': { tasks: [{ id: '1', subject: S, status: 'in_progress', activeForm: S, blockedBy: [S] }] },
  error: { message: S, severity: 'info', untilInit: true },
  'api-retry': { attempt: 1, maxRetries: 3, delayMs: 500, status: 529 },
  'memory-over': { path: S, lines: 300, bytes: 30000, sig: S },
  'config-corrupt': { path: S, backup: false },
  'process-exit': { code: null },
  'mod-status': { plugin: S, text: S },
  'mod-toast': { plugin: S, text: S, timeoutMs: 1000 },
  'mod-log': { plugin: S, text: S },
  'process-replaced': { midTurn: true },
  'effort-deferred': { effort: S, running: S, waitingOn: 'turn' },
  schedules: { schedules: [{ id: 'c1', prompt: S, schedule: S, recurring: true, nextFireAt: 1 }] }
}

const bare = ['message-start', 'text-delta', 'thinking-delta', 'thinking-tokens', 'tool-use-input-delta', 'turn-complete', 'compact-boundary', 'api-retry', 'peer-message', 'context-usage']
const expected: Record<string, object> = {
  ...Object.fromEntries(bare.map((t) => [t, {}])),
  'tool-use-start': { id: 'tu1', name: 'mcp__clui-browser__navigate' },
  'tool-use-stop': { id: 'tu1', input: { run_in_background: true, block: false } },
  'tool-result': { toolUseId: 'tu1', isError: false, notRun: 'skipped', stopped: false },
  'permission-check': { toolUseId: 'tu1', checking: false },
  'permission-request': { requestId: 'r1', toolName: 'Bash', toolUseId: 'tu1' },
  'elicitation-request': { requestId: 'r2', request: { mode: 'url' } },
  'permission-cancel': { requestId: 'r1' },
  'compact-status': { state: 'failed' },
  'rate-limit': { info: { status: 'rejected', extraUsage: false } },
  result: {
    isError: false,
    fromTaskNotification: false,
    fromPeer: false,
    answersUser: true,
    wokenRunId: 'run1',
    localCommand: false,
    sendNowPending: false,
    endReason: { kind: 'early' },
    userMessageUuids: ['u1', 'u2'],
    quiet: true
  },
  'bg-task-started': { taskId: 't1', toolUseId: 'tu3', taskType: 'monitor_ws', runId: 'run1' },
  'bg-task-updated': { taskId: 't1', status: 'killed' },
  'bg-task-notification': { taskId: 't1', status: 'completed', runId: 'run1' },
  'bg-tasks-changed': { taskIds: ['t1', 't2'] },
  'workflow-started': { taskId: 'wf1' },
  'workflow-ended': { taskId: 'wf1', status: 'failed' },
  'task-list': { tasks: [{ id: '1', status: 'in_progress' }] },
  'permission-mode-changed': { mode: 'plan' },
  'cli-message': { blocked: false },
  error: { severity: 'info' },
  'process-exit': { code: null }
}

let seq = 0
const inSession = (type: string, fields: object): any => ({ source: 'session', seq: ++seq, handleId: 'h1', generation: 2, event: { type, ...fields } })

// Exhaustiveness: every DomainEvent type has a fixture, and each is projected exactly as expected or explicitly dropped.
const domain = tags('events.ts', 'DomainEvent')
same(Object.keys(session).sort(), domain.slice().sort(), 'a fixture for every DomainEvent type')
same([...DROPPED, ...Object.keys(expected)].sort(), domain.slice().sort(), 'every DomainEvent type is projected or dropped, never both')
for (const type of domain) {
  const entry = inSession(type, session[type] ?? {})
  const out: any = project(entry)
  ok(!JSON.stringify(out).includes(S), `${type}: no sentinel crosses`)
  if ((DROPPED as readonly string[]).includes(type)) {
    equal(out, null, `${type} is dropped`)
    continue
  }
  ok(isPetEvent(out), `${type}: output passes isPetEvent`)
  same(out, { source: 'session', seq: entry.seq, handleId: 'h1', generation: 2, event: { type, ...expected[type] } }, `${type} keeps exactly the fields the adapter reads`)
}

// Absent stays absent; a non-boolean flag in tool input never crosses.
{
  const out: any = project(inSession('tool-result', { toolUseId: 'tu1', content: S, isError: true }))
  same(Object.keys(out.event), ['type', 'toolUseId', 'isError'], 'absent tool-result flags stay absent')
  const stop: any = project(inSession('tool-use-stop', { id: 'tu1', input: { run_in_background: 'true', block: S } }))
  same(stop.event.input, {}, 'only boolean input flags cross')
  same((project(inSession('tool-use-stop', { id: 'tu1', input: S })) as any).event.input, {}, 'non-object input crosses as {}')
  same((project(inSession('result', { sessionId: S, isError: false, result: null })) as any).event, { type: 'result', isError: false }, 'a bare result stays bare')
}

// Arrays are copied, so a later change to main's event can't reach a projected one.
{
  const ids = ['t1']
  const out: any = project(inSession('bg-tasks-changed', { taskIds: ids }))
  ids.push(S)
  same(out.event.taskIds, ['t1'], 'taskIds are copied')
}

const browser: Record<string, object> = {
  'tab-state': { tab: 1, patch: { url: S, title: S } },
  'tab-opened': { tab: { id: 2, url: S, title: S }, by: 'agent', viewed: 2, url: S },
  'tab-closed': { tab: 2, by: 'user', viewed: 1 },
  'tool-tab': { toolUseId: 'tu1', tab: 1 },
  'site-request': { requestId: 'b1', site: S, cause: 'page', from: S, tab: 3 },
  'login-request': { requestId: 'b2', request: { kind: 'choose', site: S, usernames: [S] }, tab: 4 },
  filled: { site: S, tab: 1 },
  'user-input': { tab: 1 }
}
const asks: Record<string, object> = { 'site-request': { requestId: 'b1', tab: 3 }, 'login-request': { requestId: 'b2', tab: 4 } }
same(Object.keys(browser).sort(), tags('browser.ts', 'BrowserEvent').sort(), 'a fixture for every BrowserEvent type')
for (const [type, fields] of Object.entries(browser)) {
  const entry: any = { source: 'browser', seq: ++seq, handleId: 'h1', generation: 2, event: { type, ...fields } }
  const out: any = project(entry)
  ok(!JSON.stringify(out).includes(S), `browser ${type}: no sentinel crosses`)
  if (!asks[type]) {
    equal(out, null, `browser ${type} is dropped`)
    continue
  }
  ok(isPetEvent(out), `browser ${type}: output passes isPetEvent`)
  same(out, { source: 'browser', seq: entry.seq, handleId: 'h1', generation: 2, event: { type, ...asks[type] } }, `browser ${type} keeps requestId and tab`)
}

// Host facts carry only ids and statuses already; an extra field still must not ride along.
const scoped = { handle: 'h1', generation: 2 }
const facts: object[] = [
  { type: 'dispatch-accepted', ...scoped, uuid: 'u1' },
  { type: 'dispatch-retired', ...scoped, uuids: ['u1', 'u2'] },
  { type: 'attention-outcome', ...scoped, requestId: 'r1', outcome: 'gone' },
  { type: 'handle-closed', ...scoped },
  { type: 'stop-intent', ...scoped, taskId: 't1' },
  { type: 'stop-revoked', ...scoped, taskId: 't1' },
  { type: 'surface-reply', ...scoped, requestId: 'sr1', outcome: 'pane-closed', kind: 'file', artifact: 'sheet' },
  { type: 'side-added', parent: 'h1', side: 'h2' },
  { type: 'side-removed', parent: 'h1', side: 'h2' },
  { type: 'suspend' },
  { type: 'resume' }
]
for (const fact of facts) {
  const entry: any = { source: 'host', seq: ++seq, fact: { ...fact, reply: S } }
  const out: any = project(entry)
  ok(!JSON.stringify(out).includes(S), `host ${(fact as any).type}: no sentinel crosses`)
  ok(isPetEvent(out), `host ${(fact as any).type}: output passes isPetEvent`)
  same(out, { source: 'host', seq: entry.seq, fact }, `host ${(fact as any).type} keeps its fields`)
}
{
  const out: any = project({ source: 'host', seq: ++seq, fact: { type: 'handle-closed', ...scoped, exit: true } })
  same(out.fact, { type: 'handle-closed', ...scoped }, "host handle-closed: main's exit flag stays in main")
}

// The validator takes exactly the schema: an unknown key, a wrong type or an unknown tag fails.
{
  const good: any = project(inSession('tool-use-start', { id: 'tu1', name: 'Bash' }))
  ok(isPetEvent(good), 'validator accepts a projected event')
  ok(!isPetEvent({ ...good, event: { ...good.event, input: { command: S } } }), 'validator rejects an extra event field')
  ok(!isPetEvent({ ...good, text: S }), 'validator rejects an extra envelope field')
  ok(!isPetEvent({ ...good, event: { ...good.event, name: 1 } }), 'validator rejects a wrong field type')
  ok(!isPetEvent({ ...good, event: { type: 'subagent-message', text: S } }), 'validator rejects a dropped type')
  ok(!isPetEvent({ ...good, event: { type: 'toString' } }), 'validator rejects a prototype key as a type')
  ok(!isPetEvent(JSON.parse('{"source":"host","seq":1,"fact":{"type":"suspend","__proto__":{"x":1}}}')), 'validator rejects an own __proto__ key')
  ok(!isPetEvent({ source: 'host', seq: 1.5, fact: { type: 'resume' } }), 'validator rejects a non-integer seq')
  const reply = { type: 'surface-reply', handle: 'h1', generation: 2, requestId: 'sr1', outcome: 'shown', kind: 'diff', artifact: 'document' }
  ok(isPetEvent({ source: 'host', seq: 1, fact: reply }), 'validator accepts a surface reply')
  for (const [k, v] of [['outcome', 'opened'], ['kind', 'doc'], ['artifact', 'image']])
    ok(!isPetEvent({ source: 'host', seq: 1, fact: { ...reply, [k]: v } }), `validator rejects a surface reply's unknown ${k}`)
  const { artifact: _, ...bare } = reply
  ok(!isPetEvent({ source: 'host', seq: 1, fact: bare }), 'validator rejects a surface reply missing a field')
  ok(!isPetEvent({ source: 'session', seq: 1, handleId: 'h1', generation: 0, event: { type: 'tool-result', toolUseId: 'tu1', isError: false, notRun: undefined } }), 'validator rejects a field present as undefined')
  ok(!isPetEvent(null) && !isPetEvent([]) && !isPetEvent('x'), 'validator rejects non-objects')
}

// A surface's artifact: a CSV's grid is a sheet even when its reply says Preview; an HTML or SVG Preview is a preview.
{
  const rows: [Parameters<typeof artifactOf>[0], boolean, string][] = [
    [{ kind: 'file', path: '/p/data.csv', line: 3 }, true, 'sheet'],
    [{ kind: 'file', path: '/p/book.xlsx', sheet: 'A' }, false, 'sheet'],
    [{ kind: 'file', path: '/p/page.html', line: 3 }, true, 'preview'],
    [{ kind: 'file', path: '/p/logo.svg', line: 3 }, true, 'preview'],
    [{ kind: 'browser', tab: 2 }, false, 'preview'],
    [{ kind: 'file', path: '/p/shot.png' }, false, 'visual'],
    [{ kind: 'file', path: '/p/notes.md', line: 1 }, false, 'document'],
    [{ kind: 'file', path: '/p/deck.pdf', page: 2 }, false, 'document'],
    [{ kind: 'diff', path: '/p/a.ts' }, false, 'document'],
    [{ kind: 'tree', path: '/p' }, false, 'document']
  ]
  const wrong = rows.flatMap(([t, preview, want]) => (artifactOf(t, preview) === want ? [] : [`${JSON.stringify(t)} ${preview}: ${artifactOf(t, preview)}`]))
  equal(wrong.join('; '), '', 'artifact: each surface maps to the artifact the pet cues')
}
