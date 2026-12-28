import { CHANGE_REFS, fallbackNote, mcpAuthCopy, modelUsageRows, resumable, sessionCost, stoppedNotice, canFork, paneFacts, sidePending, sideShown, toolSurfaceDiff, loadWorkflowRun, surfacesSave, watchAgentTabs, useSession, wakeCandidates, countWake, apiRetryCopy, effectiveMode, rateLimitCopy, chipMode, notePaneInput, paneTarget, restoredPane, evictionVictim, expireEvicted, PANE_RECENT_MS, lastAppliedSeq } from '../src/renderer/src/store.ts'
import { spokenLine, turnEndLine, wokenLine } from '../src/renderer/src/lib/turnEnd.ts'
import { monitorMeta, monitorRowState, rowState } from '../src/renderer/src/lib/instrument.ts'
import { noticeLead } from '../src/renderer/src/lib/refCopy.ts'
import { activityLine, agentRows, agentRunState, hasAgents, runningAgents, stopTargetOf, toolUsesOf } from '../src/renderer/src/lib/agents.ts'
import { mock } from 'node:test'
import { hasWorkflows, workflowRows, workflowSummary } from '../src/renderer/src/lib/workflow.ts'
import { queueHeader, sendNowOf } from '../src/renderer/src/lib/queue.ts'
import { equal, ok } from './support/harness.mjs'
import { HOOKS_TOKEN } from '../src/shared/settings.ts'
import { sidePhase, sideThreadText, sideTools, sideTurns, unhanded } from '../src/renderer/src/lib/side.ts'
import { MAX_TEXT_BYTES, toWireAttachment } from '../src/renderer/src/lib/images.ts'
import { sessionStatusOf } from '../src/renderer/src/lib/sessionStatus.ts'
import { askedBecause, noticeCopy } from '../src/renderer/src/lib/denialNotice.ts'
import { EventMapper } from '../src/main/cli/event-mapper.ts'
import { compactPoint, compactStage, compactSuggestion, contextFillTone, suggestAt } from '../src/renderer/src/lib/compaction.ts'
import { parseTokens } from '../src/renderer/src/lib/formatTokens.ts'

// The store's IPC is stubbed: each call is recorded and resolves true unless `replies` overrides it.
const calls: { name: string; args: unknown[] }[] = []
const landed = (requestId: string): unknown => ({ requestId, outcome: 'accepted' })
const replies: Record<string, (...args: any[]) => unknown> = {
  setModel: () => ({ ok: true }),
  respondPermission: (_h, v) => landed(v.requestId),
  respondElicitation: (_h, id) => landed(id),
  browserSiteVerdict: (_h, id) => landed(id),
  browserLoginVerdict: (_h, id) => landed(id)
}
;(globalThis as any).window = {
  clui: new Proxy({}, { get: (_t, name: string) => async (...args: unknown[]) => (calls.push({ name, args }), replies[name] ? replies[name](...args) : true) })
}
const slice = (over: Record<string, unknown> = {}): any => ({
  handleId: 'h1',
  cwd: '/tmp/w',
  sessionId: null,
  model: 'claude-opus-5-5[1m]',
  modelChoice: 'claude-opus-5-5[1m]',
  effortChoice: 'high',
  ultracode: true,
  contextTokens: null,
  contextPercent: null,
  contextWindow: null,
  costUsd: null,
  prevCumUsage: { costUSD: 0, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] },
  busy: true,
  interrupting: false,
  thinkingTokens: null,
  messages: [],
  queuedMessages: [],
  lastError: null,
  exited: false,
  lastActivityMs: 0,
  backgroundTasks: {},
  subagentMessages: {},
  subagentChildren: {},
  nestedLaunches: {},
  agentMetas: {},
  workflows: {},
  workflowReads: {},
  runs: { status: 'idle', data: null },
  agentToolUses: {},
  agentActivity: {},
  checkingTools: {},
  repliedModels: [],
  ranAuto: false,
  pendingPermissions: [],
  rateLimit: null,
  rateLimitDismissed: false,
  rateLimitAnnounce: '',
  turnTasks: [],
  endedTasks: [],
  endedRuns: {},
  droppedWoken: [],
  monitors: {},
  schedules: [],
  turnStartMs: null,
  annotate: { at: null, note: null },
  contextRefs: [],
  referenceNotices: {},
  changeRead: null,
  launchedDisabled: [],
  liveMcp: [],
  mcpAuth: {},
  referenceEditTarget: null,
  refAnnounce: '',
  surfaces: { order: [], active: null, tabs: {}, browserLastViewedAt: {}, browserUnseen: {} },
  effortDeferred: null,
  statusAnnounce: '',
  ...over
})
const reset = (over?: Record<string, unknown>, caps = {}): void => {
  calls.length = 0
  useSession.setState({ sessions: { h1: slice(over) }, activeHandleId: 'h1', notice: null, effortCaps: caps })
}
const cur = (): any => useSession.getState().sessions.h1
const st = useSession.getState

// A held effort change: mirrored while it waits, cleared by its end or the process's, announced only on the move to background.
{
  const held = (waitingOn: string | null, running: string | null = 'medium'): any => ({ type: 'effort-deferred', effort: 'high', running, waitingOn })
  const heard = (): string => cur().statusAnnounce.replace(/\u200b/g, '')
  reset()
  st().applyEvent('h1', held('turn'))
  equal(JSON.stringify(cur().effortDeferred), JSON.stringify({ effort: 'high', running: 'medium', waitingOn: 'turn' }), 'effort-deferred: a turn hold is mirrored')
  ok(heard() === '', 'effort-deferred: a turn hold says nothing')
  st().applyEvent('h1', held('background'))
  ok(cur().effortDeferred?.waitingOn === 'background' && heard() === 'High waits for background tasks to finish. Running at Medium until then.', 'effort-deferred: turn to background announces')
  useSession.setState((s) => ({ sessions: { ...s.sessions, h1: { ...s.sessions.h1, statusAnnounce: '' } } }))
  st().applyEvent('h1', held('background', 'low'))
  ok(cur().effortDeferred?.running === 'low' && heard() === '', 'effort-deferred: a re-send while still on background stays quiet')
  st().applyEvent('h1', held('turn'))
  ok(cur().effortDeferred?.waitingOn === 'turn' && heard() === '', 'effort-deferred: background to turn stays quiet')
  st().applyEvent('h1', held(null))
  ok(cur().effortDeferred === null, 'effort-deferred: waitingOn null clears it')
  reset()
  st().applyEvent('h1', held('background', null))
  ok(heard() === 'High waits for background tasks to finish.', 'effort-deferred: no launch effort drops the running clause')
  st().applyEvent('h1', { type: 'process-exit' })
  ok(cur().effortDeferred === null, 'effort-deferred: process-exit clears it')
}

// A pre-init error: a fresh launch's slice is about to be dropped, so the banner; a resumed one stays, so in-chat.
{
  reset({ model: null, sessionId: null, lastError: null })
  st().applyEvent('h1', { type: 'error', message: 'spawn claude ENOENT' })
  ok(st().notice?.message === 'spawn claude ENOENT' && st().notice?.tone === 'error' && cur().lastError === null, 'pre-init error: a fresh launch goes to the banner only')
  reset({ model: null, sessionId: 'sess-1', lastError: null })
  st().applyEvent('h1', { type: 'error', message: 'spawn claude ENOENT' })
  ok(cur().lastError === 'spawn claude ENOENT' && st().notice === null, 'pre-init error: a resumed slice shows it in-chat only')
}

// The CLI inits every turn: an init clears a respawn's status notice and leaves a task's end toast up.
{
  const init = { type: 'session-init', sessionId: 'sess-1', model: 'm', permissionMode: 'default', tools: [], mcpServers: [], cwd: '/tmp/w' } as const
  reset({ sessionId: 'sess-1' })
  st().applyEvent('h1', { type: 'error', severity: 'info', untilInit: true, message: 'Reconnecting to apply "high"…' })
  ok(st().notice?.message === 'Reconnecting to apply "high"…', 'init: the respawn status shows')
  st().applyEvent('h1', init)
  ok(st().notice === null, 'init: it clears the respawn status')
  reset({ sessionId: 'sess-1', busy: false, backgroundTasks: { t1: { taskId: 't1', description: 'sleep', taskType: 'local_bash', toolUseId: 'tu', status: 'running', startMs: 0 } } })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'completed' })
  const toast = st().notice
  ok(toast !== null, 'init: a task end toasts')
  st().applyEvent('h1', init)
  ok(st().notice === toast, 'init: the toast outlives the turn its task woke')
}

// A launch advisory outlives the turn's init, stacks under another without repeating, and never covers an error.
{
  const init = { type: 'session-init', sessionId: 'sess-1', model: 'm', permissionMode: 'default', tools: [], mcpServers: [], cwd: '/tmp/w' } as const
  const info = (message: string, untilInit?: true) => st().applyEvent('h1', { type: 'error', severity: 'info', message, ...(untilInit ? { untilInit } : {}) })
  reset({ sessionId: 'sess-1' })
  info('Workspace not trusted')
  st().applyEvent('h1', init)
  ok(st().notice?.message === 'Workspace not trusted' && st().notice?.advisory === true, 'advisory: survives the next init')
  info('Unknown model')
  info('Workspace not trusted')
  equal(st().notice?.message, 'Workspace not trusted\nUnknown model', 'advisory: a second joins on a new line, a repeat is skipped')
  reset({ sessionId: 'sess-1' })
  info('Reconnecting…', true)
  info('Workspace not trusted')
  ok(st().notice?.message === 'Workspace not trusted' && st().notice?.advisory === true && !st().notice?.untilInit, 'advisory: takes the slot from a reconnect status')
  st().applyEvent('h1', init)
  ok(st().notice?.message === 'Workspace not trusted', 'advisory: the init that would clear the status leaves it')
  st().applyEvent('h1', { type: 'reconnected' })
  ok(st().notice?.message === 'Workspace not trusted', 'advisory: a respawn handshake leaves it')
  useSession.setState({ notice: null })
  info('Reconnecting…', true)
  st().applyEvent('h1', { type: 'reconnected' })
  ok(st().notice === null, 'reconnected: it clears the respawn status')
  info('Workspace not trusted')
  info('Reconnecting…', true)
  ok(st().notice?.untilInit === true, 'advisory: a respawn status covers it')
  st().applyEvent('h1', { type: 'reconnected' })
  ok(st().notice?.message === 'Workspace not trusted' && st().notice?.advisory === true, 'advisory: it comes back when the status clears')
  info('Reconnecting…', true)
  info('Workspace not trusted')
  ok(st().notice?.message === 'Workspace not trusted' && !st().notice?.untilInit, 'advisory: a re-read repeat under the status takes the slot back')
  info('Reconnecting…', true)
  info('Unknown model')
  st().applyEvent('h1', init)
  equal(st().notice?.message, 'Workspace not trusted\nUnknown model', 'advisory: a new one under the status joins the covered one')
  reset({ sessionId: 'sess-1' })
  const err = { message: 'Boom', tone: 'error' } as const
  useSession.setState({ notice: err })
  info('Workspace not trusted')
  ok(st().notice === err, 'advisory: an error notice stays')
}

// An attach or send on a stopped session offers Resume, focused only from the keyboard; a Quick one has nothing to resume.
{
  reset({ exited: true, sessionId: 'sess-1' })
  stoppedNotice(cur(), true)
  const n = st().notice
  ok(n?.message === 'This session has stopped.' && n.tone === 'warn' && n.action?.label === 'Resume session' && n.action.focus === true, 'stopped: Resume, focused when keyed')
  stoppedNotice(cur(), false)
  ok(st().notice?.action?.focus === false, 'stopped: a drop or paste does not take focus')
  reset({ exited: true, sessionId: 'sess-1', ephemeral: true })
  stoppedNotice(cur(), false)
  ok(st().notice?.message === 'This session has stopped.' && !st().notice?.action, 'stopped: a Quick session gets no Resume')
  for (const over of [{ sessionId: 'sess-1' }, { sessionId: null }, { sessionId: 'sess-1', ephemeral: true }]) {
    reset({ exited: true, ephemeral: false, ...over })
    stoppedNotice(cur(), false)
    equal(!!st().notice?.action, resumable(cur()), `stopped: Resume shows exactly when the session is resumable (${JSON.stringify(over)})`)
  }
  ok(resumable({ sessionId: 's', ephemeral: false }) && !resumable({ sessionId: null, ephemeral: false }) && !resumable({ sessionId: 's', ephemeral: true }), 'stopped: resumable needs a saved, non-Quick session')
}

// Ultra is only gated by the model: a cap keeps it on, a model without Ultra drops it.
{
  reset({}, { maxEffortLevel: 'medium' })
  await st().setModel('claude-opus-4-8[1m]')
  ok(cur().ultracode === true, 'store: a capped model keeps Ultra on')
  ok(!calls.some((c) => c.name === 'setUltracode'), 'store: a capped switch sends no ultracode change')
  reset()
  await st().setModel('claude-haiku-4-5')
  ok(cur().ultracode === false, 'store: a model without Ultra turns it off')
}

// A refused or unanswered switch reverts the picker and says why; a superseded reply changes nothing.
{
  const fail = (r: Record<string, unknown>) => (replies.setModel = () => ({ ok: false, ...r }))
  fail({ errorCode: 'check_rejected', reason: 'API error: 400 The provided model identifier is invalid · model not changed' })
  reset({ ultracode: false })
  await st().setModel('claude-haiku-4-5-20251001')
  equal(st().notice?.message, "Couldn't switch to Haiku 4.5. The provided model identifier is invalid. The session is still on Opus 5.5.", 'store: a rejected switch shows the cleaned reason')
  equal(cur().modelChoice, 'claude-opus-5-5[1m]', 'store: and reverts the picker')
  fail({ errorCode: 'unknown_subtype', reason: 'Unknown subtype set_model' })
  reset({ ultracode: false, modelChoice: 'claude-sonnet-4-6[1m]' })
  await st().setModel('claude-sonnet-4-6')
  equal(st().notice?.message, "Couldn't switch to Sonnet 4.6 (200K). The session is still on Sonnet 4.6 (1M).", 'store: other errors get the generic line, sizes split equal labels')
  fail({ timedOut: true })
  reset({ ultracode: false })
  await st().setModel('claude-sonnet-4-6')
  ok(st().notice?.tone === 'warn' && st().notice?.message.startsWith('The switch to Sonnet 4.6 timed out, so the picker is back on Opus 5.5.'), 'store: a timeout warns instead')
  let release = (): void => {}
  replies.setModel = (_h: string, m: string) => (m === 'claude-sonnet-4-6' ? new Promise((r) => (release = () => r({ ok: false }))) : { ok: true })
  reset({ ultracode: false })
  const first = st().setModel('claude-sonnet-4-6')
  await st().setModel('claude-opus-4-8[1m]')
  release()
  await first
  ok(cur().modelChoice === 'claude-opus-4-8[1m]' && !st().notice, 'store: a superseded failure neither reverts nor notifies')
  replies.setModel = () => ({ ok: true })
}

// modelPending covers the wait for the ack, and only the newest pick clears it.
{
  let release = (_r: unknown): void => {}
  replies.setModel = () => new Promise((r) => (release = r))
  reset({ ultracode: false, modelPending: false })
  const pick = st().setModel('claude-sonnet-4-6')
  ok(cur().modelPending, 'model pending: set while the switch is out')
  release({ ok: true })
  await pick
  ok(!cur().modelPending, 'model pending: cleared when the ack lands')

  reset({ ultracode: false, modelPending: false })
  const failed = st().setModel('claude-sonnet-4-6')
  release({ ok: false })
  await failed
  ok(!cur().modelPending && cur().modelChoice === 'claude-opus-5-5[1m]', 'model pending: cleared by the failure revert')

  reset({ ultracode: false, modelPending: false })
  const first = st().setModel('claude-sonnet-4-6')
  const releaseFirst = release
  const second = st().setModel('claude-opus-4-8[1m]')
  releaseFirst({ ok: true })
  await first
  ok(cur().modelPending, 'model pending: a superseded ack leaves it to the newer pick')
  release({ ok: true })
  await second
  ok(!cur().modelPending, 'model pending: the newer pick clears it')

  const exiting = st().setModel('claude-sonnet-4-6')
  st().applyEvent('h1', { type: 'process-exit', code: 0 })
  ok(!cur().modelPending, 'model pending: an exit clears it')
  release({ ok: true })
  await exiting
  replies.setModel = () => ({ ok: true })
}

// A failed stop puts the Stop button back and says so, and never spends a turn on it.
{
  const task = { taskId: 't1', description: 'x'.repeat(80), taskType: 'local_bash', status: 'running', startMs: 0 }
  replies.stopTask = () => false
  reset({ busy: false, backgroundTasks: { t1: task } })
  await st().stopBackgroundTask('h1', 't1')
  ok(!cur().backgroundTasks.t1.stopping && cur().backgroundTasks.t1.status === 'running', 'stop task: a failure clears stopping')
  equal(st().notice?.message, `Couldn't stop "${'x'.repeat(59)}…". It's still running.`, 'stop task: a failure raises the truncated notice')
  ok(!calls.some((c) => c.name === 'sendMessage') && !cur().busy, 'stop task: a failure sends no message')
  replies.stopTask = () => (st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'completed' }), false)
  reset({ busy: false, backgroundTasks: { t1: task } })
  await st().stopBackgroundTask('h1', 't1')
  ok(st().notice?.message !== `Couldn't stop "${'x'.repeat(59)}…". It's still running.`, 'stop task: a task that ended meanwhile raises nothing')

  replies.stopTask = () => true
  mock.timers.enable({ apis: ['setTimeout'] })
  reset({ busy: false, backgroundTasks: { t1: task } })
  await st().stopBackgroundTask('h1', 't1')
  mock.timers.tick(9_999)
  ok(cur().backgroundTasks.t1.stopping && st().notice === null, 'stop task: an acked stop holds stopping through the grace window')
  mock.timers.tick(1)
  ok(!cur().backgroundTasks.t1.stopping && cur().backgroundTasks.t1.status === 'running', 'stop task: an acked stop that never lands clears stopping')
  equal(st().notice?.message, `Couldn't stop "${'x'.repeat(59)}…". It's still running.`, 'stop task: and says so')
  reset({ busy: false, backgroundTasks: { t1: task } })
  await st().stopBackgroundTask('h1', 't1')
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'stopped' })
  mock.timers.tick(10_000)
  ok(!st().notice?.message.startsWith("Couldn't stop"), 'stop task: an acked stop that lands raises no failure')

  const wf = { taskId: 'w1', name: 'review', description: '', phases: [], agents: [{ index: 0, label: 'a', phaseIndex: 0, state: 'start', agentId: 'a1' }], endedStatus: null }
  reset({ busy: false, workflows: { w1: wf } })
  await st().stopRun('h1', { kind: 'agent', workflowId: 'w1', agentId: 'a1', stopping: false })
  mock.timers.tick(10_000)
  ok(!cur().workflows.w1.agents[0].stopping && st().notice?.message === 'Couldn\'t stop "a". It\'s still running.', 'stopRun: an acked agent stop that never lands clears stopping and says so')
  mock.timers.reset()
  delete replies.stopTask
}

// A model with no effort keeps the stored one and sends none, so it's still there on the way back.
{
  reset({ ultracode: false, effortChoice: 'max' })
  await st().setModel('claude-haiku-4-5-20251001')
  ok(cur().effortChoice === 'max' && !calls.some((c) => c.name === 'setEffort'), 'store: no-effort switch keeps the effort and sends none')
  await st().setModel('claude-opus-5-5[1m]')
  equal(cur().effortChoice, 'max', 'store: the switch back restores it')
}

// Toggling Ultra never touches effort, and its IPC carries only the flag.
{
  reset({ ultracode: false, effortChoice: 'max' })
  await st().setUltracode(true)
  await st().setUltracode(false)
  await st().setUltracode(true)
  ok(cur().effortChoice === 'max', 'store: Ultra toggles keep the stored effort')
  ok(!calls.some((c) => c.name === 'setEffort'), 'store: Ultra toggles never send an effort')
  const ultraCalls = calls.filter((c) => c.name === 'setUltracode')
  ok(ultraCalls.length === 3 && ultraCalls.every((c) => c.args.length === 2 && typeof c.args[1] === 'boolean'), 'store: setUltracode IPC is only (handle, on)')
  calls.length = 0
  await st().setEffort('low')
  ok(cur().ultracode === true && cur().effortChoice === 'low', 'store: picking an effort with Ultra on keeps Ultra')
  ok(!calls.some((c) => c.name === 'setUltracode'), 'store: picking an effort sends no ultracode change')
}

// Under System Default the CLI's reported mode is the one in effect; under a concrete pick a mismatch is a downgrade.
{
  const m = (modeChoice: string, permissionMode: string | null) => effectiveMode({ modelMode: null, modeChoice: modeChoice as any, permissionMode })
  equal(JSON.stringify(m('inherit', 'plan')), JSON.stringify({ mode: 'plan', downgraded: false, inherited: true }), 'mode: inherit + reported plan shows plan, inherited')
  equal(JSON.stringify(m('inherit', null)), JSON.stringify({ mode: 'inherit', downgraded: false, inherited: false }), 'mode: inherit before a report stays System Default')
  equal(JSON.stringify(m('auto', 'default')), JSON.stringify({ mode: 'default', downgraded: true, inherited: false }), 'mode: auto run as default is a downgrade')
}

// Picking System Default shows no mode until main names the one settings.json resolved to.
{
  reset({ modeChoice: 'plan', modelMode: null, permissionMode: 'plan' })
  let release!: () => void
  replies.setPermissionMode = () => new Promise((r) => (release = () => r({ ok: true, mode: 'bypassPermissions' })))
  const p = st().setPermissionMode('inherit')
  ok(cur().modeChoice === 'inherit' && cur().permissionMode === null, 'store: inherit pick clears the reported mode while pending')
  release()
  await p
  ok(cur().permissionMode === 'bypassPermissions' && effectiveMode(cur()).inherited, 'store: inherit pick takes the resolved mode from main')
  delete replies.setPermissionMode
}

// Retry copy
{
  const r = { attempt: 3, maxRetries: 10, delayMs: 11200, status: 403 as number | null }
  equal(apiRetryCopy(r), 'The API returned 403. Retrying in 12s, attempt 3 of 10.', 'store: retry copy with a status')
  equal(apiRetryCopy({ ...r, status: null }), "No response from the API. Retrying in 12s, attempt 3 of 10.", 'store: retry copy without a response')
  equal(apiRetryCopy({ ...r, attempt: 10 }), 'The API returned 403. Last retry in 12s.', 'store: last retry copy')
  equal(apiRetryCopy({ ...r, status: null, attempt: 10 }), "No response from the API. Last retry in 12s.", 'store: last retry copy without a response')
  equal(apiRetryCopy({ ...r, delayMs: 200 }), 'The API returned 403. Retrying in 1s, attempt 3 of 10.', 'store: retry delay floors at 1s')
  ok(![apiRetryCopy(r), apiRetryCopy({ ...r, status: null, attempt: 10 })].some((c) => /[–—…]/.test(c)), 'store: retry copy has no dashes or ellipsis')
}

const retry = (attempt: number, status: number | null = 403): any => ({ type: 'api-retry', attempt, maxRetries: 10, delayMs: 11200, status })

// Retry state is set by api-retry and cleared by stream, result, exit and Stop.
{
  const clears: [string, () => void | Promise<void>][] = [
    ['text-delta', () => st().applyEvent('h1', { type: 'text-delta', text: 'hi' })],
    ['message-start', () => st().applyEvent('h1', { type: 'message-start' })],
    ['result', () => st().applyEvent('h1', { type: 'result', sessionId: 's', isError: true, result: null })],
    ['process-exit', () => st().applyEvent('h1', { type: 'process-exit', code: 1 })],
    ['Stop', () => st().interrupt()]
  ]
  for (const [name, clear] of clears) {
    reset()
    st().applyEvent('h1', retry(3))
    ok(cur().apiRetry?.attempt === 3, `store: api-retry sets retry state (${name})`)
    st().dismissApiRetry()
    await clear()
    ok(cur().apiRetry === null && cur().apiRetryDismissed === false, `store: ${name} clears retry state`)
  }
  reset()
  st().applyEvent('h1', retry(3))
  st().applyEvent('h1', { type: 'result', sessionId: 's', isError: false, result: null, fromTaskNotification: true } as any)
  ok(cur().apiRetry?.attempt === 3, 'store: a bg result leaves the foreground retry')
}

// streamMs moves only on what the API itself sends for the turn.
{
  const bumps: any[] = [
    { type: 'message-start' },
    { type: 'text-delta', text: 'hi' },
    { type: 'thinking-delta', text: 'hm' },
    { type: 'thinking-tokens', estimated: 40 },
    { type: 'tool-use-start', id: 't1', name: 'Read' },
    { type: 'tool-result', toolUseId: 't1', content: 'ok', isError: false },
    { type: 'compact-status', state: 'done' }
  ]
  for (const e of bumps) {
    reset({ streamMs: 1 })
    st().applyEvent('h1', e)
    ok(cur().streamMs > 1, `store: ${e.type} bumps streamMs`)
  }
  for (const e of [retry(1), { type: 'elicitation-request', requestId: 'r', request: { serverName: 'm' } }, { type: 'subagent-message', parentToolUseId: 'p', role: 'assistant', kind: 'text', text: 'x' }] as any[]) {
    reset({ streamMs: 1 })
    st().applyEvent('h1', e)
    ok(cur().streamMs === 1, `store: ${e.type} leaves streamMs`)
  }
}

// Dismiss holds for the run; the live text changes only on the first and last attempts.
{
  reset()
  const said: string[] = []
  for (let a = 1; a <= 10; a++) {
    st().applyEvent('h1', retry(a))
    if (said.at(-1) !== cur().apiRetryAnnounce) said.push(cur().apiRetryAnnounce)
    if (a === 3) st().dismissApiRetry()
  }
  ok(said.length === 2 && said[1] === 'The API returned 403. Last retry in 12s.', 'store: ten attempts announce twice')
  ok(cur().apiRetryDismissed === true, 'store: a dismissed retry stays hidden for later attempts')
  st().applyEvent('h1', { type: 'result', sessionId: 's', isError: true, result: null })
  st().applyEvent('h1', retry(1))
  ok(cur().apiRetry?.attempt === 1 && cur().apiRetryDismissed === false, "store: the next turn's retry shows again")
}

// Plugin status: keyed by plugin in first-arrival order, null removes, exit clears.
{
  reset({ modStatus: [], busy: false })
  const status = (plugin: string, text: string | null): void => st().applyEvent('h1', { type: 'mod-status', plugin, text })
  status('a', '1')
  status('b', '1')
  status('a', '2')
  ok(cur().modStatus.map((l: any) => `${l.plugin}${l.text}`).join() === 'a2,b1', 'store: a repeat status replaces in place')
  status('a', null)
  ok(cur().modStatus.length === 1 && cur().modStatus[0].plugin === 'b', 'store: a null status removes the line')
  st().applyEvent('h1', { type: 'process-replaced', midTurn: false })
  ok(cur().modStatus.length === 0, 'store: a respawn clears plugin status')
}

// Plugin toasts: the viewed session pops (deduped, capped at 3); a background one logs instead.
{
  reset({ modStatus: [], busy: false })
  useSession.setState({ modToasts: [] })
  const toast = (text: string, h = 'h1'): void => st().applyEvent(h, { type: 'mod-toast', plugin: 'p', text, timeoutMs: 60_000 })
  toast('one')
  toast('one')
  ok(st().modToasts.length === 1 && st().modToasts[0].count === 2, 'store: a repeated toast bumps its count')
  ok(st().modToasts[0].durationMs === 20_000, 'store: toast duration clamps to 20s')
  toast('two')
  toast('three')
  toast('four')
  ok(st().modToasts.map((t) => t.text).join() === 'four,three,two', 'store: a 4th toast evicts the oldest')
  ok(st().modToastAnnounce.text.startsWith('p plugin: four'), 'store: the latest toast is announced')
  useSession.setState({ sessions: { ...st().sessions, h2: slice({ handleId: 'h2', modStatus: [], busy: false }) } })
  toast('bg', 'h2')
  ok(st().modToasts.length === 3, 'store: a background session does not pop')
  const note = st().sessions.h2.messages.at(-1)?.hookNotes?.[0]
  ok(note?.plugin === 'p' && note.text === 'bg', 'store: a background toast lands in its transcript')
  st().applyEvent('h1', { type: 'mod-log', plugin: 'p', text: 'logged' })
  ok(cur().messages.at(-1)?.hookNotes?.[0]?.plugin === 'p', 'store: an idle log is a standalone note')
  ok(!cur().messages.some((m: any) => m.blocks?.some((b: any) => b.kind === 'text')), 'store: a log never becomes a text block')
}

// Auto-open on Claude's browser use: half, only from closed, held back by a manual hide until the
// next prompt, deferred for a background session, skipped over a subagent pane or a narrow Stage.
{
  const browser = { tabs: [{ id: 1, url: 'about:blank', title: '', drive: 'idle' }], viewed: 1, multi: false, toolTabs: {}, enter: [], announce: '' }
  const surfaces = { order: ['browser:1'], active: 'browser:1', tabs: {}, browserLastViewedAt: {}, browserUnseen: {} }
  const pane = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    browser,
    surfaces,
    annotate: { at: null, note: null },
    paneOpen: false,
    surfacePaneFull: true,
    paneAutoOpen: false,
    paneAutoOpenSuppressed: false,
    statusAnnounce: '',
    ...over
  })
  const fresh = (over?: Record<string, unknown>): void => {
    reset(pane(over))
    useSession.setState({ stageWide: true })
  }
  const said = (h = 'h1'): boolean => st().sessions[h].statusAnnounce.startsWith('Claude opened the browser')

  fresh()
  ok(st().autoOpenPane('h1', 'browser:1') && said(), 'browser auto-open: the viewed closed pane opens and is announced')
  fresh({ paneOpen: true })
  ok(!st().autoOpenPane('h1', 'browser:1') && !said(), 'browser auto-open: an open pane is left alone')
  fresh({ browser: null, surfaces: { ...surfaces, order: [], active: null } })
  ok(!st().autoOpenPane('h1', 'browser:1'), 'browser auto-open: a session without the browser never opens')

  fresh({ paneOpen: true, paneAutoOpen: true })
  st().togglePane()
  ok(!cur().paneOpen && cur().paneAutoOpenSuppressed, 'browser auto-open: a manual hide suppresses')
  ok(!cur().paneAutoOpen, 'browser auto-open: a manual hide drops a pending open')
  ok(!st().autoOpenPane('h1', 'browser:1'), 'browser auto-open: suppressed until the next prompt')
  await st().sendMessage('next')
  ok(!cur().paneAutoOpenSuppressed && st().autoOpenPane('h1', 'browser:1'), 'browser auto-open: a prompt lifts the suppression')

  fresh({ paneOpen: true })
  st().setPane('collapsed')
  ok(!cur().paneAutoOpenSuppressed, 'browser auto-open: a programmatic collapse does not suppress')

  fresh()
  useSession.setState({ stageWide: false })
  ok(!st().autoOpenPane('h1', 'browser:1') && !cur().paneAutoOpen, 'browser auto-open: skipped, not deferred, on a narrow Stage')

  fresh()
  useSession.setState({ sessions: { ...st().sessions, h2: slice({ handleId: 'h2', ...pane() }) } })
  ok(!st().autoOpenPane('h2', 'browser:1'), 'browser auto-open: a background session does not open now')
  const h2 = st().sessions.h2
  ok(h2.paneAutoOpen && !h2.paneOpen && !said('h2') && !said(), 'browser auto-open: a background session is marked, silently')
  ok(h2.surfacePaneFull, 'browser auto-open: a deferral leaves the pane size alone')
  useSession.setState({ stageWide: false })
  st().activateSession('h2')
  ok(!st().sessions.h2.paneOpen && st().sessions.h2.paneAutoOpen, 'browser auto-open: a narrow Stage holds the deferred open')
  st().activateSession('h1')
  useSession.setState({ stageWide: true })
  st().activateSession('h2')
  const back = st().sessions.h2
  ok(back.paneOpen && !back.paneAutoOpen && said('h2'), 'browser auto-open: activation opens the deferred pane and announces')
  ok(!back.surfacePaneFull, 'browser auto-open: the deferred open is half')

  // Arriving at a session whose pane is already open mounts it without taking focus. If the Stage
  // already shows a browser pane nothing mounts, so no flag may be left behind.
  fresh()
  useSession.setState({ paneOpenedQuietly: false, sessions: { ...st().sessions, h2: slice({ handleId: 'h2', ...pane({ paneOpen: true }) }) } })
  st().activateSession('h2')
  ok(st().paneOpenedQuietly, 'session switch: an open pane mounts quietly')
  useSession.setState({ paneOpenedQuietly: false, sessions: { ...st().sessions, h1: { ...st().sessions.h1, paneOpen: true } } })
  st().activateSession('h1')
  ok(!st().paneOpenedQuietly, 'session switch: a pane already on the Stage sets no flag')

  // The hand-offs that pick a neighbour without activateSession open it the same way.
  const pair = (h1: Record<string, unknown>): void => {
    fresh({ createdMs: 2, lastActivityMs: 2, ...h1 })
    const h2 = slice({ handleId: 'h2', createdMs: 1, lastActivityMs: 1, ...pane({ paneAutoOpen: true }) })
    useSession.setState({ sessions: { ...st().sessions, h2 } })
  }
  pair({})
  await st().closeSession('h1')
  ok(st().activeHandleId === 'h2' && st().sessions.h2.paneOpen && said('h2'), 'browser auto-open: closing hands off to an opened neighbour')
  pair({ model: null })
  st().applyEvent('h1', { type: 'process-exit', code: 1 })
  ok(st().activeHandleId === 'h2' && st().sessions.h2.paneOpen && said('h2'), 'browser auto-open: a failed launch hands off to an opened neighbour')
  pair({})
  useSession.setState({ activeHandleId: 'h2', sessions: { ...st().sessions, h3: slice({ handleId: 'h3', ...pane() }) } })
  await st().closeSession('h3')
  ok(!st().sessions.h2.paneOpen, 'browser auto-open: closing a background session leaves the viewed one alone')

  fresh({ paneOpen: true, surfacePaneFull: false })
  useSession.setState({ sessions: { ...st().sessions, h2: slice({ handleId: 'h2', ...pane({ surfacePaneFull: false }) }) } })
  st().setPane('full')
  ok(cur().surfacePaneFull && !st().sessions.h2.surfacePaneFull, 'pane size: kept per session')
  st().setPane('collapsed')
  ok(cur().surfacePaneFull, 'pane size: hiding keeps the choice for the next open')
}

// Surface intents (focus, open, prepare) and browser placement reconciliation.
{
  const tab = (id: number, over: Record<string, unknown> = {}): any => ({ id, url: 'about:blank', title: '', drive: 'idle', ...over })
  const browserOf = (ids: number[], viewed = ids[0]): any => ({ tabs: ids.map((id) => tab(id)), viewed, multi: ids.length > 1, toolTabs: {}, enter: [], announce: '' })
  const empty = { order: [], active: null, tabs: {}, browserLastViewedAt: {}, browserUnseen: {} }
  const fresh = (over: Record<string, unknown> = {}): void => {
    reset({ browser: null, surfaces: empty, paneOpen: false, paneAutoOpen: false, paneAutoOpenSuppressed: false, surfacePaneFull: false, statusAnnounce: '', annotate: { at: null, note: null }, ...over })
    useSession.setState({ stageWide: true, paneOpenedQuietly: false, settingsSection: null })
    notePaneInput(0)
  }
  const sur = (): any => cur().surfaces
  const DIFF = { kind: 'diff' as const, key: '', title: 'Claude changes' }
  const FILE = { kind: 'file' as const, key: '/tmp/w/src/a.ts', title: 'a.ts' }
  const openDiff = (): void => void st().openSurface('h1', DIFF, 'open', 'user', 'user')

  // focus · user · any → active, pane opens, focus moves (the mount isn't quiet).
  fresh()
  const id = st().openSurface('h1', FILE, 'focus', 'user', 'user')
  ok(id === 'file:/tmp/w/src/a.ts' && sur().active === id && cur().paneOpen && !st().paneOpenedQuietly, 'intent: a user focus activates, opens and takes focus')

  // Agent tabs open through the same intents: a closed pane opens at its size, a second open focuses the same tab.
  fresh({ surfacePaneFull: true })
  st().openAgentTab('h1', { by: 'tool', id: 't1' }, { title: 'Probe agent' })
  ok(cur().paneOpen && cur().surfacePaneFull && sur().active === 'agent:tool:t1', 'agent tab: opens a closed pane at its size, active')
  st().openSurface('h1', DIFF, 'focus', 'user', 'user')
  st().openAgentTab('h1', { by: 'tool', id: 't1' })
  ok(sur().active === 'agent:tool:t1' && sur().order.filter((x: string) => x === 'agent:tool:t1').length === 1 && sur().tabs['agent:tool:t1'].title === 'Probe agent', 'agent tab: a second open focuses it, no duplicate, title kept')
  st().openAgentTab('h1', { by: 'tool', id: 't2' }, { trail: ['agent:tool:t1'] })
  ok(sur().tabs['agent:tool:t2'].trail?.join() === 'agent:tool:t1', 'agent tab: a nested child stores its trail')
  useSession.setState((s: any) => ({ sessions: { ...s.sessions, h1: { ...s.sessions.h1, subagentMessages: { t2: [{ kind: 'tool', tool: { id: 't3', name: 'Agent', input: { description: 'Grandchild' } } }] }, subagentChildren: { t1: [{ childToolUseId: 't2', name: 'Agent' }] } } } }))
  st().openAgentTab('h1', { by: 'tool', id: 't3' })
  ok(sur().tabs['agent:tool:t3'].trail?.join() === 'agent:tool:t1,agent:tool:t2' && sur().tabs['agent:tool:t3'].title === 'Grandchild', 'agent tab: with no trail given, the known ancestors are its trail')
  st().togglePane()
  ok(!cur().paneOpen, 'agent tab: the toggle hides the pane over an agent tab')

  // One resource, one tab: a file open of a page Claude made lands on its artifact tab.
  fresh()
  const art = st().openSurface('h1', { kind: 'artifact', key: '/tmp/w/index.html', title: 'index.html', provenance: { sessionId: 's', creatingEditId: 'e1' } }, 'prepare', 'claude', 'change')
  ok(st().openSurface('h1', { kind: 'file', key: '/tmp/w/index.html', title: 'index.html' }, 'focus', 'user', 'user') === art, 'identity: a file open of an artifact path returns the artifact tab')
  ok(sur().order.length === 1 && sur().active === art && sur().tabs[art].kind === 'artifact', 'identity: no second tab, and the artifact tab is active')
  st().openSurface('h1', { kind: 'file', key: '/tmp/w/other.html', title: 'other.html' }, 'focus', 'user', 'user')
  ok(sur().order.length === 2, 'identity: another path still gets its own file tab')

  // focus · Claude · open, user on another tab and touched the pane in the last 10s → prepare.
  fresh({ paneOpen: true })
  openDiff()
  notePaneInput(Date.now() - 2000)
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === 'diff' && sur().tabs[id].unseen === true, 'intent: Claude focus downgrades to prepare after recent pane input')
  notePaneInput(Date.now() - PANE_RECENT_MS - 1)
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === id && !sur().tabs[id].unseen && !st().paneOpenedQuietly, 'intent: Claude focus with an open pane activates once the input is older than 10s')

  // focus · Claude while a Gate or the subagent view is up → prepare.
  fresh({ paneOpen: true, pendingPermissions: [{ requestId: 'r', toolName: 'Bash', input: {} }] })
  openDiff()
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === 'diff', 'intent: Claude focus waits while a Gate is up')
  fresh({ paneOpen: true })
  st().openAgentTab('h1', { by: 'tool', id: 't1' }, { title: 'Probe agent' })
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === 'agent:tool:t1' && sur().tabs[id].unseen === true, 'intent: Claude focus waits behind an agent tab, its tab unseen')

  // focus · Claude · closed → active; the pane opens only under the auto-open conditions.
  fresh()
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === id && cur().paneOpen && st().paneOpenedQuietly && cur().statusAnnounce.startsWith('Claude opened a.ts'), 'intent: Claude focus on a closed pane auto-opens quietly and says so')
  fresh()
  useSession.setState({ stageWide: false })
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === id && !cur().paneOpen, 'intent: a narrow Stage keeps the pane closed')
  fresh({ paneAutoOpenSuppressed: true })
  st().openSurface('h1', FILE, 'focus', 'claude', 'claude')
  ok(sur().active === id && !cur().paneOpen, 'intent: a manual hide keeps the pane closed')
  fresh()
  useSession.setState({ sessions: { ...st().sessions, h2: slice({ handleId: 'h2', browser: null, surfaces: empty, paneOpen: false, annotate: { at: null, note: null } }) } })
  st().openSurface('h2', FILE, 'focus', 'claude', 'claude')
  ok(st().sessions.h2.surfaces.active === id && !st().sessions.h2.paneOpen && st().sessions.h2.paneAutoOpen, 'intent: a background session opens on its next visit')

  // The announcement says what became visible, by kind, and only when it did.
  const heard = (): string => cur().statusAnnounce.replace(/\u200b/g, '')
  fresh()
  st().openSurface('h1', DIFF, 'focus', 'claude', 'claude')
  ok(heard() === 'Claude opened its changes', 'announce: a diff opening the pane says "its changes"')
  fresh({ paneOpen: true })
  openDiff()
  st().openSurface('h1', { ...FILE, location: { line: 40, endLine: 52 } }, 'focus', 'claude', 'claude')
  ok(heard() === 'Claude opened lines 40 to 52 of a.ts', 'announce: a new tab in a visible pane is opened, with its range')
  st().openSurface('h1', DIFF, 'focus', 'claude', 'claude')
  ok(heard() === 'Claude is showing its changes', 'announce: an existing tab made active is showing')
  st().openSurface('h1', { kind: 'file', key: '/tmp/w/main/a.ts', title: 'a.ts', location: { line: 142 } }, 'focus', 'claude', 'claude')
  ok(heard() === 'Claude opened a.ts in main at line 142', 'announce: a shared basename adds its distinguishing folder')
  st().openSurface('h1', { kind: 'tree', key: '', title: 'w', location: { file: '/tmp/w/src/main' } }, 'focus', 'claude', 'claude')
  ok(heard() === 'Claude opened src/main in the file tree', 'announce: a tree location reads cwd-relative')
  const before = cur().statusAnnounce
  st().openSurface('h1', DIFF, 'prepare', 'claude', 'claude')
  st().openSurface('h1', FILE, 'focus', 'user', 'user')
  ok(cur().statusAnnounce === before, 'announce: prepare and user opens say nothing')

  // open · any · open → active; open · closed → a user open opens the pane, Claude's follows the auto-open conditions.
  fresh({ paneOpen: true })
  openDiff()
  st().openSurface('h1', FILE, 'open', 'claude', 'link')
  ok(sur().active === id, 'intent: open with the pane up activates')
  fresh()
  st().openSurface('h1', FILE, 'open', 'user', 'link')
  ok(cur().paneOpen && !st().paneOpenedQuietly, 'intent: a user open on a closed pane opens it with focus')
  fresh()
  useSession.setState({ stageWide: false })
  st().openSurface('h1', FILE, 'open', 'claude', 'link')
  ok(sur().active === id && !cur().paneOpen, 'intent: a Claude open on a closed pane follows the auto-open conditions')

  // prepare → placed unseen, nothing else moves; on the active tab the destination waits in pendingShow.
  fresh({ paneOpen: true })
  openDiff()
  st().openSurface('h1', { ...FILE, location: { line: 9 } }, 'prepare', 'claude', 'claude')
  ok(sur().active === 'diff' && sur().tabs[id].unseen && sur().tabs[id].location.line === 9, 'intent: prepare places an unseen tab behind')
  fresh()
  st().openSurface('h1', DIFF, 'prepare', 'claude', 'change')
  ok(!cur().paneOpen && sur().active === null && sur().order.join() === 'diff', 'intent: prepare never opens the pane')
  fresh({ paneOpen: true })
  openDiff()
  st().openSurface('h1', { ...DIFF, location: { file: 'b.ts' } }, 'prepare', 'claude', 'change')
  ok(sur().tabs.diff.pendingShow?.location.file === 'b.ts' && !sur().tabs.diff.location, 'intent: prepare on the active tab only records pendingShow')
  st().openSurface('h1', FILE, 'open', 'user', 'user')
  st().activateSurface('h1', 'diff')
  ok(sur().tabs.diff.location?.file === 'b.ts' && !sur().tabs.diff.pendingShow, 'intent: a later activation applies the pending destination')
  st().openSurface('h1', DIFF, 'open', 'user', 'user')
  ok(sur().order.filter((x: string) => x === 'diff').length === 1, 'intent: the diff is a session singleton')

  // The tree taking over from a file in the cwd reveals it once; other tabs, outside files and a sent destination don't.
  const TREE = { kind: 'tree' as const, key: '', title: 'w' }
  fresh({ paneOpen: true })
  st().openSurface('h1', FILE, 'open', 'user', 'user')
  st().openSurface('h1', TREE, 'open', 'user', 'user')
  ok(sur().active === 'tree' && sur().tabs.tree.reveal === FILE.key, 'reveal: the tree opened from a cwd file reveals it')
  st().activateSurface('h1', 'tree')
  ok(!sur().tabs.tree.reveal, 'reveal: re-activating the active tree reveals nothing')
  openDiff()
  st().activateSurface('h1', 'tree')
  ok(!sur().tabs.tree.reveal, 'reveal: from a non-file tab nothing is revealed')
  st().openSurface('h1', { kind: 'file', key: '/elsewhere/b.ts', title: 'b.ts' }, 'open', 'user', 'user')
  st().activateSurface('h1', 'tree')
  ok(!sur().tabs.tree.reveal, 'reveal: a file outside the cwd is not revealed')
  st().activateSurface('h1', id)
  st().openSurface('h1', { ...TREE, location: { file: '/tmp/w/src' } }, 'open', 'claude', 'claude')
  ok(!sur().tabs.tree.reveal && sur().tabs.tree.location.file === '/tmp/w/src', 'reveal: a destination sent with the open wins')
  st().activateSurface('h1', id)
  st().openSurface('h1', { ...TREE, location: { file: '/tmp/w/main' } }, 'prepare', 'claude', 'claude')
  st().activateSurface('h1', 'tree')
  ok(!sur().tabs.tree.reveal && sur().tabs.tree.location.file === '/tmp/w/main', 'reveal: a destination Claude placed behind wins')
  st().openSurface('h1', { ...TREE, location: { file: '/tmp/w/lib' } }, 'prepare', 'claude', 'claude')
  st().activateSurface('h1', id)
  st().activateSurface('h1', 'tree')
  ok(!sur().tabs.tree.reveal && sur().tabs.tree.location.file === '/tmp/w/lib', 'reveal: a pending destination wins')
  st().activateSurface('h1', id)
  st().togglePane()
  st().activateSurface('h1', 'tree')
  ok(!cur().paneOpen && sur().tabs.tree.reveal === FILE.key, 'reveal: a hidden pane still reveals the last file tab')

  // Reconciliation: seeded tab 1, Claude's tab behind and unseen, optimistic close, neighbour, last tab.
  fresh({ browser: browserOf([1]), surfaces: { ...empty, order: ['browser:1'], active: 'browser:1' }, paneOpen: true })
  st().applyBrowserEvent('h1', { type: 'tab-opened', tab: tab(2), by: 'agent', viewed: 1 })
  ok(sur().order.join() === 'browser:1,browser:2' && sur().active === 'browser:1' && sur().browserUnseen['browser:2'], 'placement: a Claude tab is placed behind, unseen')
  st().applyBrowserEvent('h1', { type: 'tab-opened', tab: tab(3), by: 'user', viewed: 3 })
  ok(sur().active === 'browser:3', "placement: the user's own new tab is active")
  st().activateSurface('h1', 'browser:2')
  ok(sur().active === 'browser:2' && !sur().browserUnseen['browser:2'] && cur().browser.viewed === 2 && calls.some((c) => c.name === 'browserViewTab' && c.args[1] === 2), 'placement: activating views the tab in main and clears unseen')
  openDiff()
  st().applyBrowserEvent('h1', { type: 'tool-tab', toolUseId: 'u1', tab: 2 })
  ok(sur().browserUnseen['browser:2'], "placement: Claude's work in an inactive tab marks it unseen")
  st().activateSurface('h1', 'browser:2')
  st().closeSurface('h1', 'browser:2')
  ok(sur().order.join() === 'browser:1,browser:3,diff' && sur().active === 'browser:3' && cur().browser.viewed === 3 && calls.some((c) => c.name === 'browserCloseTab'), 'placement: an optimistic close hands the active placement to its right neighbour')
  st().applyBrowserEvent('h1', { type: 'tab-closed', tab: 2, by: 'user', viewed: 3 })
  ok(sur().active === 'browser:3', 'placement: main confirming the close changes nothing')
  st().applyBrowserEvent('h1', { type: 'tab-closed', tab: 3, by: 'agent', viewed: 1 })
  ok(sur().active === 'diff' && sur().order.join() === 'browser:1,diff', 'placement: an active placement Claude closed hands over to its neighbour in the strip')
  st().activateSurface('h1', 'diff')
  st().applyBrowserEvent('h1', { type: 'tab-closed', tab: 1, by: 'agent', viewed: 1 })
  ok(sur().active === 'diff' && cur().paneOpen, 'placement: closing a browser tab behind another surface leaves it active')
  st().closeSurface('h1', 'diff')
  ok(!cur().paneOpen && sur().order.length === 0 && sur().active === null && cur().statusAnnounce.startsWith('Closed the last tab. Pane hidden.') && !cur().paneAutoOpenSuppressed, 'placement: closing the last tab hides the pane, says so, and leaves auto-open on')

  // Claude's closes are said from where the strip lands, including the picker when the pane empties.
  fresh({ browser: browserOf([1, 2]), surfaces: { ...empty, order: ['browser:1', 'browser:2'], active: 'browser:2' }, paneOpen: true })
  openDiff()
  st().activateSurface('h1', 'browser:2')
  st().applyBrowserEvent('h1', { type: 'tab-closed', tab: 2, by: 'agent', viewed: 1 })
  ok(cur().browser.announce.startsWith('Claude closed tab 2. Showing Claude changes'), 'announce: a close that lands on another kind names it')
  st().closeSurface('h1', 'diff')
  st().applyBrowserEvent('h1', { type: 'tab-closed', tab: 1, by: 'agent', viewed: 1 })
  ok(!cur().paneOpen && sur().active === null && cur().statusAnnounce.startsWith('Claude closed the last tab. Pane hidden.') && !cur().paneAutoOpenSuppressed, 'announce: Claude closing the last tab hides the pane and says so in the status region')

  // The toggle opens on the tab Claude drives; ⇧⌘B stays on the browser.
  fresh({ browser: { ...browserOf([1, 2]), tabs: [tab(1), tab(2, { drive: 'driving' })] }, surfaces: { ...empty, order: ['browser:1', 'browser:2', 'diff'], active: 'diff', tabs: { diff: { id: 'diff', kind: 'diff', key: '', title: 'Claude changes', openedBy: 'user', openedAt: 0, lastViewedAt: 0 } } } })
  ok(paneTarget(cur()) === 'browser:2', 'toggle: a driven tab is the target while the pane is hidden')
  st().togglePane()
  ok(cur().paneOpen && sur().active === 'browser:2', 'toggle: opening activates the target')
  st().activateSurface('h1', 'diff')
  st().toggleBrowser()
  ok(cur().paneOpen && sur().active === 'browser:2', 'browser toggle: from another kind it shows the browser')
  st().toggleBrowser()
  ok(!cur().paneOpen && cur().paneAutoOpenSuppressed, 'browser toggle: on the browser it hides and suppresses')
  await st().sendMessage('next')
  ok(!cur().paneAutoOpenSuppressed, 'suppression: cleared on the next prompt')

  // setSurfaceView refuses a viewState of another kind.
  st().setSurfaceView('h1', 'diff', { viewState: { kind: 'file', topLine: 1, offsetPx: 0, scrollLeft: 0 } })
  ok(!sur().tabs.diff.viewState, 'view state: a mismatched kind is refused')
  st().setSurfaceView('h1', 'diff', { viewState: { kind: 'diff', offsetPx: 12 } })
  ok(sur().tabs.diff.viewState?.offsetPx === 12, 'view state: a matching kind is kept')

  // The picker: an empty pane opens with a cwd, and the toggle opens it without a browser.
  fresh({ cwd: '' })
  st().setPane('half')
  ok(!cur().paneOpen, 'picker: no cwd, no pane')
  fresh()
  calls.length = 0
  st().togglePane()
  ok(cur().paneOpen && sur().active === null && !calls.some((c) => c.name === 'browserNewTab'), 'picker: the toggle opens an empty pane on the picker without a browser')
  st().togglePane()
  ok(!cur().paneOpen, 'picker: the toggle hides it again')
  fresh({ browser: browserOf([]) })
  calls.length = 0
  st().togglePane()
  ok(cur().paneOpen && sur().active === null && !calls.some((c) => c.name === 'browserNewTab'), 'picker: with a browser and no tab, the toggle shows the picker too')
}

const res = (over: Record<string, unknown> = {}): any => ({ type: 'result', sessionId: 's', isError: false, result: null, ...over })
const q = (id: string, text: string): any => ({ id, text, refs: [] })

// A user's message folded into a background-woken turn ends the user's turn at that turn's result.
{
  reset({ queuedMessages: [q('q1', 'next')] })
  st().applyEvent('h1', res({ fromTaskNotification: true }))
  ok(cur().busy && cur().queuedMessages.length === 1, 'store: a woken turn that took nothing of the user\'s keeps busy and the queue')
  st().applyEvent('h1', res({ fromTaskNotification: true, answersUser: true }))
  ok(!cur().busy || calls.some((c) => c.name === 'sendMessage'), 'store: a woken turn that answered the user ends the user\'s turn')
  ok(cur().queuedMessages.length === 0, 'store: and releases the next queued message')
}

// Send now cuts the turn and the message runs as its own: the cut turn's result isn't the end.
{
  reset({ queuedMessages: [q('q1', 'later')], turnStartMs: 5, messages: [{ id: 'a', role: 'assistant', text: 'x', thinking: '', tools: [], blocks: [] }, { id: 'u', role: 'user', text: 'now', thinking: '', tools: [], blocks: [] }] })
  st().applyEvent('h1', res({ sendNowPending: true, durationMs: 3000, usage: { costUSD: 0.01, inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] } }))
  ok(cur().busy && cur().queuedMessages.length === 1, 'store: a cut turn keeps busy and holds the queue')
  ok(cur().messages[0].usage?.costUSD === 0.01, 'store: the cut turn\'s result records the reply above the sent message')
  st().applyEvent('h1', res({ durationMs: 2000 }))
  ok(cur().queuedMessages.length === 0, 'store: the sent message\'s own result is the boundary')
}

// A respawn that cut a turn is that turn's end; one at a boundary leaves the turn a released message started.
{
  const open = (): any => ({ id: 'a', role: 'assistant', text: '', thinking: '', tools: [{ id: 't', name: 'Bash', input: {} }], blocks: [] })
  const gate = { requestId: 'r', toolName: 'Bash', input: {} }
  reset({ turnStartMs: 5, thinkingTokens: 9, pendingPermissions: [gate], queuedMessages: [q('q1', 'a'), q('q2', 'b')], messages: [open()] })
  st().applyEvent('h1', { type: 'process-replaced', midTurn: true })
  ok(cur().pendingPermissions.length === 0 && cur().messages[0].tools[0].ended && cur().thinkingTokens === null, 'respawn: a cut turn leaves no gate or open call')
  ok(!cur().exited && cur().queuedMessages.map((m: any) => m.id).join() === 'q2', 'respawn: the slice stays live and the queue head is released')
  ok(cur().busy && cur().turnStartMs !== 5 && cur().messages.at(-1)?.text === 'a', 'respawn: the released head starts its own turn')
  reset({ turnStartMs: 5, queuedMessages: [q('q1', 'a')] })
  st().applyEvent('h1', { type: 'process-replaced', midTurn: false })
  ok(cur().busy && cur().turnStartMs === 5 && cur().queuedMessages.length === 1, 'respawn: at a boundary the running turn and the queue are untouched')
  reset({ turnStartMs: 5, queuedMessages: [{ ...q('q1', 'a'), needsReview: [{ resourceId: 'x', label: 'x', oldVersion: '', at: 0, reason: 'missing', removed: [] }] }] })
  st().applyEvent('h1', { type: 'process-replaced', midTurn: true })
  ok(!cur().busy && cur().queuedMessages.length === 1, 'respawn: a paused head stays queued')
}

// Send now leaves the queue at once and goes over its own channel.
{
  reset({ queuedMessages: [q('q1', 'a'), q('q2', 'b')] })
  st().sendQueuedNow('q1')
  ok(cur().queuedMessages.map((m: any) => m.id).join() === 'q2', 'store: Send now removes the row synchronously')
  ok(cur().messages.at(-1)?.text === 'a', 'store: Send now appends the user bubble')
  await new Promise((r) => setTimeout(r, 0))
  ok(calls.some((c) => c.name === 'sendMessage' && (c.args[1] as any).text === 'a' && (c.args[1] as any).now === true), 'store: Send now goes through sendMessage with now')
  reset({ interrupting: true, busy: false, queuedMessages: [q('q1', 'a')] })
  st().sendQueuedNow('q1')
  ok(cur().queuedMessages.length === 1, 'store: Send now does nothing while stopping')
  reset({ messages: [{ id: 'a', role: 'assistant', text: 'x', thinking: '', tools: [{ id: 't', name: 'Bash', input: {} }], blocks: [] }] })
  st().applyEvent('h1', res({ endReason: { kind: 'cut' } }))
  ok(cur().messages[0].tools[0].stopped && cur().messages[0].tools[0].result === '', 'store: a call left without a result at the turn end reads stopped')
  ok(cur().statusAnnounce?.replace(/\u200b/g, '') === 'Claude stopped its current step to answer.', 'store: a cut turn announces the cut')
  reset({ messages: [{ id: 'a', role: 'assistant', text: 'x', thinking: '', tools: [{ id: 't', name: 'Bash', input: {} }], blocks: [] }] })
  st().applyEvent('h1', res({ endReason: { kind: 'failed' } }))
  ok(!cur().messages[0].tools[0].stopped && cur().messages[0].tools[0].isError, 'store: a call left without a result by a failed turn reads failed')
}

// too_few_groups: an oversized first message, nothing to summarize yet (live 2.1.346).
{
  const user = (text: string): any => ({ id: 'u', role: 'user', text, thinking: '', tools: [], blocks: [] })
  const tooShort = { type: 'compact-status', state: 'failed', error: 'too_few_groups' } as const
  reset({ lastError: null, messages: [user('a very long paste')] })
  st().applyEvent('h1', { type: 'compact-status', state: 'running' })
  st().applyEvent('h1', tooShort)
  ok(!cur().compacting && !cur().lastError && cur().statusAnnounce === '', 'store: an auto-compact with too few groups ends quietly')
  reset({ lastError: null, messages: [user('/compact')] })
  st().applyEvent('h1', tooShort)
  equal(cur().lastError, 'Nothing to compact yet. The conversation is too short to summarize.', 'store: a manual /compact with too few groups says why')
  equal(cur().statusAnnounce, cur().lastError, 'store: and announces it')
  reset({ lastError: null, contextPercent: null, messages: [user('hi')] })
  st().applyEvent('h1', { type: 'compact-status', state: 'failed' })
  ok(cur().lastError?.startsWith('Auto-compact failed.'), 'store: any other auto-compact failure keeps its banner')
}

// A call skipped for a question keeps which not-run it is.
{
  reset({ messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [{ id: 't', name: 'Bash', input: {} }], blocks: [] }] })
  st().applyEvent('h1', { type: 'tool-result', toolUseId: 't', content: '[Tool call skipped: …]', isError: true, notRun: 'skipped' })
  equal(cur().messages[0].tools[0].notRun, 'skipped', 'store: a skipped result marks its call')
}

// A Stop before anything streamed leaves only the prompt, so the record goes on it. Nothing else does.
{
  const u = { id: 'u', role: 'user', text: 'hi', thinking: '', tools: [], blocks: [] }
  const heard = (): string => cur().statusAnnounce.replace(/\u200b/g, '')
  reset({ statusAnnounce: '', messages: [u] })
  st().applyEvent('h1', res({ isError: true, endReason: { kind: 'stopped' }, durationMs: 150 }))
  ok(cur().messages.length === 1 && cur().messages[0].turnEnd?.reason?.kind === 'stopped', 'store: a Stop before any block records the stop on the prompt')
  equal(heard(), 'Stopped by you', 'store: and announces it')
  reset({ statusAnnounce: '', messages: [u, { id: 'a', role: 'assistant', text: 'par', thinking: '', tools: [], blocks: [] }] })
  st().applyEvent('h1', res({ isError: true, endReason: { kind: 'stopped' }, durationMs: 2000 }))
  ok(!cur().messages[0].turnEnd && cur().messages[1].turnEnd?.reason?.kind === 'stopped', 'store: a Stop mid-stream still records on the reply')
  equal(heard(), 'Stopped by you after 2s', 'store: with its duration')
  reset({ statusAnnounce: '', messages: [{ ...u, blocked: { reason: 'no' } }] })
  st().applyEvent('h1', res({ endReason: { kind: 'early', reason: 'hook_stopped' } }))
  ok(!cur().messages[0].turnEnd && cur().statusAnnounce === '', 'store: a blocked prompt stays recordless')
  reset({ statusAnnounce: '', messages: [u] })
  st().applyEvent('h1', res({ isError: true, endReason: { kind: 'failed' } }))
  ok(!cur().messages[0].turnEnd, 'store: a failure before any block leaves the prompt recordless')
}

// A turn a background task's end started opens its own message, captioned with that task.
{
  const ended = { id: 'a', role: 'assistant', text: 'launched', thinking: '', tools: [], blocks: [], turnEnd: {} }
  reset({ busy: false, messages: [ended], backgroundTasks: { t1: { taskId: 't1', description: 'sleep', taskType: 'local_agent', toolUseId: 'tu', status: 'running', startMs: 0 } } })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'completed' })
  st().applyEvent('h1', { type: 'text-delta', text: 'Both done' })
  const msgs = cur().messages
  ok(msgs.length === 2 && msgs[0].text === 'launched' && msgs[1].text === 'Both done', 'store: woken text starts a new message')
  ok(msgs[1].wokenBy?.[0]?.kind === 'agent' && msgs[1].wokenBy[0].description === 'sleep', 'store: the woken message names its task')
  ok(cur().endedTasks.length === 0, 'store: the caption consumes the ended tasks')
}

// Monitors: a turn that starts on its own is billed to the monitors watching, and a peer turn isn't.
{
  const call = (id: string, description: string): any => ({ id, name: 'Monitor', input: { command: 'tail -f /tmp/x.log', description, timeout_ms: 600000 }, result: 'Monitor started' })
  const usage = { costUSD: 0.004, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] }
  const host = { id: 'a', role: 'assistant', text: '', thinking: '', tools: [call('m1', 'build log'), call('m2', 'test log')], blocks: [], turnEnd: {} }
  const wake = (over: Record<string, unknown>): void => {
    st().applyEvent('h1', { type: 'text-delta', text: 'saw it' })
    st().applyEvent('h1', res({ usage, ...over }))
  }
  reset({ busy: false, messages: [host] })
  st().applyEvent('h1', { type: 'bg-task-started', taskId: 't1', toolUseId: 'm1', description: 'tail', taskType: 'local_bash' })
  equal(cur().monitors.m1?.description, 'build log', 'monitor: the record takes the call\'s description')
  ok(cur().backgroundTasks.t1, 'monitor: the tray still gets the task')
  wake({ fromTaskNotification: true })
  equal(wokenLine(cur().messages.at(-1).wokenBy).text, 'Woken by monitor: build log', 'monitor: one running monitor captions the wake')
  equal(monitorMeta(cur().monitors.m1, true), '1 wake · $0.0040', 'monitor: the wake and its cost are counted')
  st().applyEvent('h1', { type: 'bg-task-started', taskId: 't2', toolUseId: 'm2', description: 'tail', taskType: 'local_bash' })
  wake({ fromTaskNotification: true })
  equal(wokenLine(cur().messages.at(-1).wokenBy).text, 'Woken by one of 2 monitors', 'monitor: two running monitors share the caption')
  equal(monitorMeta(cur().monitors.m1, true), '2 wakes, 1 shared · $0.0080', 'monitor: a shared wake counts on the first')
  equal(monitorMeta(cur().monitors.m2, true), '1 wake, 1 shared · $0.0040', 'monitor: and on the second')
  wake({ fromPeer: true })
  ok(!cur().messages.at(-1).wokenBy, 'monitor: a turn from elsewhere drops the guess')
  equal(cur().monitors.m1.wakes, 2, 'monitor: and counts nothing')
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'completed' })
  equal(useSession.getState().notice?.message, 'Monitor ended: build log', 'monitor: its end toasts as a monitor')
  equal(cur().monitors.m1.status, 'completed', 'monitor: the record outlives its task')
  wake({ fromTaskNotification: true })
  equal(wokenLine(cur().messages.at(-1).wokenBy).text, 'Monitor ended: build log', 'monitor: the stream-end wake names the ended monitor')
  ok(cur().monitors.m1.wakes === 2 && Math.abs(cur().monitors.m1.costUsd - 0.012) < 1e-9, 'monitor: its end turn is billed to it but is no wake')
  equal(cur().monitors.m2.wakes, 1, 'monitor: not to the one still watching')
  st().applyEvent('h1', { type: 'bg-tasks-changed', taskIds: [] })
  equal(cur().monitors.m2.status, 'completed', 'monitor: one dropped from the running snapshot has ended')
  reset({ busy: false, messages: [{ ...host, tools: [call('m3', 'exit 3')] }] })
  st().applyEvent('h1', { type: 'bg-task-started', taskId: 't3', toolUseId: 'm3', description: 'sleep', taskType: 'local_bash' })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't3', status: 'failed' })
  wake({ fromTaskNotification: true })
  equal(monitorMeta(cur().monitors.m3, false), 'no wakes · $0.0040', 'monitor: one whose only turn is its end has no wakes but its cost')
  reset({ monitors: { m: { taskId: 't', description: 'd', status: 'running', startMs: 0, wakes: 0, sharedWakes: 0, costUsd: 0, estimated: false } } })
  st().applyEvent('h1', { type: 'process-exit', code: 0 })
  equal(cur().monitors.m.status, 'completed', 'monitor: an exited session stops watching')
  reset({
    backgroundTasks: {
      a: { taskId: 'a', description: 'sleep', taskType: 'local_bash', status: 'running', startMs: 0, stopping: true },
      b: { taskId: 'b', description: 'done', taskType: 'local_bash', status: 'completed', startMs: 0 }
    }
  })
  st().applyEvent('h1', { type: 'process-exit', code: 0 })
  ok(cur().backgroundTasks.a.status === 'killed' && !cur().backgroundTasks.a.stopping, 'bg task: an exit marks a running task killed')
  equal(cur().backgroundTasks.b.status, 'completed', 'bg task: and leaves a finished one alone')
  reset({
    exited: false,
    modStatus: [],
    backgroundTasks: { a: { taskId: 'a', description: 'sleep', taskType: 'local_bash', status: 'running', startMs: 0 } },
    monitors: { m: { taskId: 't', description: 'd', status: 'running', startMs: 0, wakes: 0, sharedWakes: 0, costUsd: 0, estimated: false } }
  })
  st().applyEvent('h1', { type: 'process-replaced', midTurn: false })
  ok(cur().backgroundTasks.a.status === 'killed' && cur().backgroundTasks.a.ended, 'bg task: a respawn kills a running task')
  ok(cur().monitors.m.status === 'completed' && !cur().exited, 'monitor: a respawn stops it and the session stays live')
}
// A backgrounded shell's Bash call reads how the shell ended, in the tray's word, by any of its ends.
{
  const shell = (id: string): any => ({ id, name: 'Bash', input: { run_in_background: true }, result: 'Command running in background' })
  const bgs = (...ids: string[]): any => ({ messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: ids.map(shell), blocks: [] }] })
  const ends = (): string => cur().messages[0].tools.map((t: any) => `${t.id}:${rowState(t, false)}`).join()
  const start = (n: string): void => st().applyEvent('h1', { type: 'bg-task-started', taskId: `t${n}`, toolUseId: `b${n}`, description: 'sleep', taskType: 'local_bash' })
  reset({ busy: false, modStatus: [], ...bgs('b1', 'b2', 'b3', 'b4') })
  for (const n of '1234') start(n)
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'completed' })
  st().applyEvent('h1', { type: 'bg-task-updated', taskId: 't2', status: 'failed' })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't3', status: 'stopped' })
  equal(ends(), 'b1:done,b2:failed,b3:stopped,b4:launched', 'bg shell: its notice or update stamps the call')
  const before = cur().messages
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't2', status: 'failed' })
  ok(cur().messages === before, 'bg shell: a second word for the same end leaves the transcript alone')
  st().applyEvent('h1', { type: 'process-replaced', midTurn: false })
  equal(ends(), 'b1:done,b2:failed,b3:stopped,b4:ended', 'bg shell: a respawn ends the one still running')
  reset({ busy: false, exited: false, ...bgs('b1', 'b2') })
  start('1')
  start('2')
  cur().backgroundTasks.t1.stopping = true
  st().applyEvent('h1', { type: 'process-exit', code: 0 })
  equal(ends(), 'b1:stopped,b2:ended', 'bg shell: an exit ends it, or finishes the stop the user asked for')
}
// Schedules die with their process: a respawn ends them and its seed adds the new process's list beside them.
{
  const sched = (id: string, nextFireAt: number): any => ({ id, prompt: id, schedule: '* * * * *', recurring: true, nextFireAt })
  reset({ modStatus: [] })
  st().applyEvent('h1', { type: 'schedules', schedules: [sched('a', 2), sched('b', 1)] })
  equal(cur().schedules.map((x: any) => x.id).join(), 'a,b', 'schedules: the seed is stored as listed')
  st().applyEvent('h1', { type: 'schedules', schedules: [sched('a', 3)] })
  equal(cur().schedules.map((x: any) => `${x.id}${x.nextFireAt}`).join(), 'a3', 'schedules: a read-back replaces the live list')
  st().applyEvent('h1', { type: 'process-replaced', midTurn: false })
  ok(cur().schedules[0].ended === true, 'schedules: a respawn ends them')
  st().applyEvent('h1', { type: 'schedules', schedules: [sched('c', 4)] })
  equal(cur().schedules.map((x: any) => `${x.id}${x.ended ? '-' : '+'}`).join(), 'a-,c+', "schedules: the new process's seed keeps the ended rows")
  const before = cur().schedules
  st().applyEvent('h1', { type: 'process-exit', code: 0 })
  st().applyEvent('h1', { type: 'schedules', schedules: [] })
  ok(cur().schedules.every((x: any) => x.ended) && cur().schedules !== before, 'schedules: an exit ends them')
  const ended = cur().schedules
  st().applyEvent('h1', { type: 'schedules', schedules: [] })
  ok(cur().schedules === ended, 'schedules: an empty seed with nothing live keeps the same list')
}
// A Monitor reads stopped only when the user stopped it; the CLI reports a closed socket or a timeout as killed too.
{
  const call = { id: 'm1', name: 'Monitor', input: { description: 'feed' }, result: 'Monitor started' }
  const start = (): void => {
    reset({ busy: false, messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [call], blocks: [], turnEnd: {} }] })
    st().applyEvent('h1', { type: 'bg-task-started', taskId: 't1', toolUseId: 'm1', description: 'ws', taskType: 'local_bash' })
  }
  const notice = (): string => `${st().notice?.message} ${st().notice?.tone}`
  replies.stopTask = () => true
  mock.timers.enable({ apis: ['setTimeout'] })
  start()
  await st().stopBackgroundTask('h1', 't1')
  st().applyEvent('h1', { type: 'bg-task-updated', taskId: 't1', status: 'killed' })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'stopped' })
  equal(notice(), 'Monitor stopped: feed warn', 'monitor: a user stop toasts stopped')
  ok(cur().monitors.m1.byUser === true, 'monitor: and records the user')
  equal(cur().endedTasks.at(-1)?.status, 'killed', 'monitor: and its wake reads stopped')
  start()
  st().applyEvent('h1', { type: 'bg-task-updated', taskId: 't1', status: 'killed' })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'stopped' })
  equal(notice(), 'Monitor ended: feed success', 'monitor: a kill nobody asked for toasts ended')
  ok(cur().monitors.m1.byUser === false && cur().monitors.m1.status === 'killed', 'monitor: and records no user')
  equal(cur().endedTasks.at(-1)?.status, 'completed', 'monitor: and its wake reads ended')
  start()
  await st().stopBackgroundTask('h1', 't1')
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'stopped' })
  st().applyEvent('h1', { type: 'bg-task-updated', taskId: 't1', status: 'killed' })
  ok(cur().monitors.m1.byUser === true, 'monitor: a notification before the update still records the user')
  equal(notice(), 'Monitor stopped: feed warn', 'monitor: and toasts stopped')
  mock.timers.reset()
  delete replies.stopTask
}
equal(wakeCandidates(undefined, [], { m: { taskId: 't', description: 'd', status: 'running', startMs: 0, wakes: 0, sharedWakes: 0, costUsd: 0, estimated: false } }).map((c) => `${c.id}:${c.woke}`).join(), 'm:true', 'monitor: a wake with no streamed reply goes to the running monitors')
{
  const rec = (status: string): any => ({ taskId: 't', description: 'd', status, startMs: 0, wakes: 0, sharedWakes: 0, costUsd: 0, estimated: false })
  const named = wakeCandidates([{ kind: 'monitor', id: 'a', description: 'a', status: 'running' }, { kind: 'monitor', id: 'b', description: 'b', status: 'running' }, { kind: 'monitor', id: 'c', description: 'c', status: 'completed' }], [], {})
  equal(named.map((c) => `${c.id}:${c.woke}`).join(), 'a:true,b:true,c:false', 'monitor: a named ended monitor is a candidate that didn\'t wake')
  const usage = { costUSD: 0.01, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] }
  const two = countWake({ a: rec('running'), b: rec('running'), c: rec('completed') }, named, usage)
  ok(two.a.wakes === 1 && two.a.sharedWakes === 1 && two.b.sharedWakes === 1, 'monitor: two woken together still share the wake')
  ok(two.c.wakes === 0 && two.c.sharedWakes === 0 && two.c.costUsd === 0.01, 'monitor: the ended one takes the cost and no wake')
  const one = countWake({ a: rec('running'), c: rec('completed') }, [{ id: 'a', woke: true }, { id: 'c', woke: false }], usage)
  equal(one.a.sharedWakes, 0, 'monitor: an ended monitor in the same turn doesn\'t make the wake shared')
}
equal(wakeCandidates(undefined, [{ kind: 'agent', description: 'a', status: 'completed' }], {}).length, 0, 'monitor: a subagent\'s wake is no monitor\'s')
ok(countWake({ m: { taskId: 't', description: 'd', status: 'running', startMs: 0, wakes: 0, sharedWakes: 0, costUsd: 0, estimated: false } }, [{ id: 'm', woke: true }], { costUSD: 1, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [{ model: 'x' }] }).m.estimated, 'monitor: an unpriced wake is an estimate')

// A turn that launched background work counts it in its footer until it ends.
{
  reset({ messages: [{ id: 'a', role: 'assistant', text: 'go', thinking: '', tools: [], blocks: [] }] })
  st().applyEvent('h1', { type: 'bg-task-started', taskId: 't1', toolUseId: 'x', description: 'd', taskType: 'local_agent' })
  st().applyEvent('h1', res({ durationMs: 61000 }))
  ok(cur().messages[0].turnEnd?.bgTaskIds?.[0] === 't1', 'store: the turn keeps the tasks it launched')
  ok(/^Waiting for 1 background task/.test(cur().statusAnnounce), 'store: a turn with running tasks announces the wait')
}

// Auto mode's check shows from checking to done, the tool's result, or a permission request.
{
  reset()
  st().applyEvent('h1', { type: 'permission-check', toolUseId: 't', checking: true })
  ok(cur().checkingTools.t, 'store: checking marks the tool')
  st().applyEvent('h1', { type: 'permission-request', requestId: 'r', toolName: 'Bash', input: {}, toolUseId: 't' })
  ok(!cur().checkingTools.t, 'store: a permission request ends the check')
  st().applyEvent('h1', { type: 'permission-check', toolUseId: 't', checking: true })
  st().applyEvent('h1', { type: 'permission-check', toolUseId: 't', checking: false })
  ok(!cur().checkingTools.t, 'store: done ends the check')
}

// An exit leaves nothing waiting on the dead process: no gate, no check, no call still running, in its own slice only.
{
  const call = (id: string, over: Record<string, unknown> = {}): any => ({ id, name: 'Bash', input: {}, startMs: 0, ...over })
  const ask = (id: string): any => ({ type: 'permission-request', requestId: `r-${id}`, toolName: 'Bash', input: {}, toolUseId: id })
  const check = (id: string): any => ({ type: 'permission-check', toolUseId: id, checking: true })
  const tools = (): any[] => cur().messages.flatMap((m: any) => m.tools)
  const byId = (id: string): any => tools().find((t) => t.id === id)
  for (const code of [0, 1, null]) {
    for (const [kind, gate] of [['request', ask], ['check', check]] as const) {
      const user = { id: 'u', role: 'user', text: 'go', thinking: '', tools: [], blocks: [] }
      const done = { id: 'a0', role: 'assistant', text: '', thinking: '', tools: [call('t0', { result: 'ok' })], blocks: [] }
      const open = { id: 'a1', role: 'assistant', text: '', thinking: '', tools: [call('t1'), call('t2', { result: 'out' }), call('t3', { result: '', stopped: true }), call('ag', { name: 'Agent' })], blocks: [] }
      reset({ sessionId: 'sess-1', messages: [user, done, open], subagentMessages: { ag: [{ kind: 'tool', tool: call('n1') }, { kind: 'tool', tool: call('n2', { result: 'fine' }) }] } })
      const h2 = slice({ handleId: 'h2', pendingPermissions: [{ requestId: 'r2', toolName: 'Write', input: {} }], checkingTools: { x: true } })
      useSession.setState({ sessions: { ...st().sessions, h2 } })
      st().applyEvent('h1', gate('t1'))
      const at = `exit ${code}, ${kind}`
      ok(kind === 'request' ? cur().pendingPermissions.length === 1 : !!cur().checkingTools.t1, `exit: the ${kind} is up before (${at})`)
      st().applyEvent('h1', { type: 'process-exit', code })
      equal(cur().pendingPermissions.length, 0, `exit: no permission is left pending (${at})`)
      equal(Object.keys(cur().checkingTools).length, 0, `exit: no check is left running (${at})`)
      equal(rowState(byId('t1'), false), 'ended', `exit: the unanswered call reads ended (${at})`)
      equal(rowState(cur().subagentMessages.ag[0].tool, false), 'ended', `exit: a subagent's unanswered call reads ended (${at})`)
      equal(cur().subagentMessages.ag[1].tool.result, 'fine', `exit: a subagent's answered call keeps its result (${at})`)
      equal(agentRunState(cur(), { by: 'tool', id: 'ag' }).state, 'interrupted', `exit: the agent it ended under reads interrupted, never done (${at})`)
      ok(sessionStatusOf(cur(), Date.now()).kind !== 'needs', `exit: the sidebar no longer says needs you (${at})`)
      ok(byId('t2').result === 'out' && !byId('t2').ended, `exit: an answered call keeps its result (${at})`)
      ok(byId('t3').stopped && !byId('t3').ended, `exit: a stopped call stays stopped (${at})`)
      ok(cur().messages[0] === user && cur().messages[1] === done, `exit: messages with nothing open keep their identity (${at})`)
      ok(st().sessions.h2 === h2, `exit: another session keeps its own gate and check (${at})`)
    }
  }

  reset({ busy: false, messages: [{ id: 'r', role: 'assistant', text: '', thinking: '', tools: [{ id: 'rg', name: 'Agent', input: {}, result: '', ended: true }], blocks: [] }] })
  equal(agentRunState(cur(), { by: 'tool', id: 'rg' }).state, 'interrupted', 'exit: a reopened agent its process ended under reads interrupted, never done')

  reset({ sessionId: 'sess-1', pendingPermissions: [{ requestId: 'rp', toolName: 'Edit', input: {} }] })
  const parentBefore = cur()
  const side = slice({ handleId: 's9', side: { parent: 'h1', openedAt: 0, readOnly: '', readOnlySent: true, ready: true, firstRequest: null, cacheMiss: null }, messages: [{ id: 'sa', role: 'assistant', text: '', thinking: '', tools: [call('st')], blocks: [] }] })
  useSession.setState({ sideSessions: { s9: side } })
  st().applyEvent('s9', ask('st'))
  st().applyEvent('s9', { type: 'process-exit', code: 0 })
  const s9 = st().sideSessions.s9
  ok(!!s9 && s9.pendingPermissions.length === 0 && rowState(s9.messages[0].tools[0], false) === 'ended', "exit: a side's exit clears the side's gate and ends its call")
  ok(cur() === parentBefore && cur().pendingPermissions.length === 1, "exit: a side's exit leaves its parent's gate alone")
  useSession.setState({ sideSessions: {} })
}

// Work the exit cut off reads ended, never stopped by the user or completed; a real stop still reads stopped.
{
  const bgTask = (taskId: string, toolUseId: string, over: Record<string, unknown> = {}): any => ({ taskId, description: 'd', taskType: 'local_agent', toolUseId, status: 'running', startMs: 0, ...over })
  const live = { taskId: 'w1', name: 'review', description: '', phases: [], agents: [{ index: 0, label: 'a', phaseIndex: 0, state: 'start', agentId: 'a1' }], endedStatus: null, stopping: true }
  const finished = { ...live, taskId: 'w2', agents: [], endedStatus: 'completed', stopping: false }
  const mon = { id: 'm', name: 'Monitor', input: {}, startMs: 0, result: 'watching' }
  for (const code of [0, 1, null]) {
    reset({
      sessionId: 'sess-1',
      busy: false,
      messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [mon], blocks: [] }],
      workflows: { w1: live, w2: finished },
      backgroundTasks: { b1: bgTask('b1', 'tb'), b2: bgTask('b2', 'ts', { stopping: true }) },
      monitors: { m: { taskId: 'tm', description: 'd', status: 'running', startMs: 0, wakes: 0, sharedWakes: 0, costUsd: 0, estimated: false } }
    })
    st().applyEvent('h1', { type: 'process-exit', code })
    const at = `exit ${code}`
    const w = cur().workflows.w1
    ok(w.endedStatus === 'interrupted' && !w.stopping, `exit: a live workflow ends interrupted, its stop dropped (${at})`)
    const sum = workflowSummary(w, [])
    ok(sum.state.state === 'interrupted' && sum.state.reason === 'ended', `exit: the workflow reads interrupted, its session ended (${at})`, JSON.stringify(sum.state))
    ok(cur().workflows.w2 === finished, `exit: a finished workflow is untouched (${at})`)
    ok(stopTargetOf(cur(), { kind: 'workflow', key: 'w1' }) === null, `exit: the dead workflow offers no Stop (${at})`)
    const a = agentRunState(cur(), { by: 'tool', id: 'tb' })
    ok(a.state === 'interrupted' && a.reason === 'ended', `exit: a background agent reads interrupted, never stopped (${at})`, JSON.stringify(a))
    equal(agentRunState(cur(), { by: 'tool', id: 'ts' }).state, 'stopped', `exit: an agent the user was already stopping reads stopped (${at})`)
    equal(monitorRowState(mon, false, false, cur().monitors.m), 'ended', `exit: a monitor reads ended (${at})`)
  }
  reset({ busy: false, backgroundTasks: { b1: bgTask('b1', 'tb') } })
  await st().stopBackgroundTask('h1', 'b1')
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 'b1', status: 'killed' } as any)
  equal(agentRunState(cur(), { by: 'tool', id: 'tb' }).state, 'stopped', 'exit: a user stop still reads stopped')
}

// A stopped session's queue: Send now offers Resume, and a resume carries the queue and sends it in order.
{
  const q = (id: string, over: Record<string, unknown> = {}): any => ({ id, text: id, refs: [], ...over })
  const sentTo = (): string[] => calls.filter((c) => c.name === 'sendMessage').map((c) => `${c.args[0]}:${(c.args[1] as { text: string }).text}`)
  const tick = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
  }
  let n = 0
  Object.assign(replies, {
    getSettings: () => ({ values: { permissionMode: 'default', model: 'm', effort: 'high' } }),
    readTranscript: () => ({ messages: [] }),
    listModels: () => ({ ids: [] }),
    getSessionModels: () => ({}),
    getEffortCaps: () => ({}),
    getChanges: () => null,
    probeAutoCompact: () => null,
    startSession: () => ({ handleId: `r${++n}`, browser: false, surfaces: { status: 'none' }, disabled: [], autoCompactWindow: null }),
    sendMessage: (_h: string, p: { text: string }) => ({ ok: true, packetId: 'p', text: p.text, joined: false })
  })
  useSession.setState({ sessionGroups: [] })

  reset({ sessionId: 'sess-1', exited: true, busy: false, queuedMessages: [q('one'), q('two')] })
  st().sendQueuedNow('one', 'h1', true)
  ok(st().notice?.message === 'This session has stopped.' && st().notice?.action?.focus === true, 'stopped queue: Send now offers Resume, focused when keyed')
  ok(!sentTo().length && cur().queuedMessages.length === 2, 'stopped queue: Send now sends nothing and keeps the queue')

  const h = await st().resumeSession('/tmp/w', 'sess-1')
  await tick()
  const s = h ? st().sessions[h] : undefined
  equal(sentTo().join(), `${h}:one`, 'stopped queue: the resume sends the first queued message on the new handle')
  ok(!st().sessions.h1 && s?.queuedMessages.map((m: any) => m.id).join() === 'two' && s.busy, 'stopped queue: the rest wait behind it', JSON.stringify(s?.queuedMessages))
  st().applyEvent(h!, { type: 'result', sessionId: 'sess-1', isError: false, result: null } as any)
  await tick()
  equal(sentTo().join(), `${h}:one,${h}:two`, 'stopped queue: the next one drains at the turn boundary')

  calls.length = 0
  reset({ sessionId: 'sess-2', exited: true, busy: false, queuedMessages: [q('held', { needsReview: [{ resourceId: 'x', label: 'x', oldVersion: '', at: 0, reason: 'missing', removed: [] }] }), q('after')] })
  useSession.setState({ sessionGroups: [] })
  const h2 = await st().resumeSession('/tmp/w', 'sess-2')
  await tick()
  ok(!sentTo().length && st().sessions[h2!]?.queuedMessages.map((m: any) => m.id).join() === 'held,after', 'stopped queue: a paused head holds the carried queue')

  calls.length = 0
  reset({ sessionId: 'sess-3', exited: true, busy: false, queuedMessages: [q('first')] })
  useSession.setState({ sessionGroups: [] })
  await st().sendMessage('typed')
  st().notice!.action!.run()
  await tick()
  const h3 = Object.keys(st().sessions).find((k) => st().sessions[k].sessionId === 'sess-3')!
  ok(sentTo().join() === `${h3}:first` && st().sessions[h3].queuedMessages.map((m: any) => m.text).join() === 'typed', 'stopped queue: a message sent on the stopped session lands after the carried queue')

  for (const k of ['getSettings', 'readTranscript', 'listModels', 'getSessionModels', 'getEffortCaps', 'getChanges', 'probeAutoCompact', 'startSession', 'sendMessage']) delete replies[k]
}

// A queued message's controls once its process is gone: a stopped session offers Resume, an ended side can't send.
{
  const base = { exited: true, side: false, resumable: true, paused: false, interrupting: false }
  equal(JSON.stringify(queueHeader({ ...base, exited: false })), JSON.stringify({ text: 'Queued · sends when the current turn finishes', ended: false }), 'queue: a live queue waits for the turn')
  equal(JSON.stringify(queueHeader(base)), JSON.stringify({ text: 'Queued · sends when you resume the session', ended: false }), 'queue: a stopped session waits for Resume')
  equal(JSON.stringify(queueHeader({ ...base, side: true })), JSON.stringify({ text: 'Not sent · this side chat ended', ended: true }), 'queue: an ended side says it never sent')
  equal(JSON.stringify(queueHeader({ ...base, resumable: false })), JSON.stringify({ text: "Not sent · this session can't be resumed", ended: true }), "queue: a stopped session that can't resume says it never sent")
  const resume = sendNowOf(base)
  ok(!resume.disabled && resume.label === 'Resume and send' && resume.title === 'Resume the session and send this  ⌘↵' && resume.edit, 'queue: Send now on a stopped session stays live and says Resume and send')
  const side = sendNowOf({ ...base, side: true })
  ok(side.disabled && side.label === 'Send now' && side.title === "This side chat ended, so this can't send" && !side.edit, 'queue: an ended side disables Send now and hides Edit')
  const stuck = sendNowOf({ ...base, resumable: false, paused: true })
  ok(stuck.disabled && stuck.label === 'Send now' && stuck.title === "This session can't be resumed, so this can't send" && !stuck.edit, "queue: a stopped session that can't resume disables Send now and hides Edit, ahead of a pause")
  const live = sendNowOf({ ...base, exited: false, side: true, resumable: false })
  ok(!live.disabled && live.label === 'Send now' && live.edit, 'queue: a live queue sends and edits whatever its resume')
}

// Usage-limit copy.
{
  const now = new Date(2026, 9, 12, 9, 0)
  const at = (h: number, m: number, d = 12): number => new Date(2026, 9, d, h, m).getTime() / 1000
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(at(15, 40) * 1000))
  ok(rateLimitCopy({ status: 'allowed_warning', utilization: 0.82, window: 'five_hour', resetsAt: at(15, 40), extraUsage: false }, now) === `You've used 82% of your 5-hour limit. It resets at ${time}.`, 'rate limit: warning names window and reset')
  ok(rateLimitCopy({ status: 'allowed_warning', utilization: 0.5, window: 'seven_day_opus', extraUsage: false }, now) === "You've used 50% of your usage limit.", 'rate limit: an unnamed window drops the phrase, no reset drops the clause')
  ok(rateLimitCopy({ status: 'rejected', resetsAt: at(15, 40), extraUsage: false }, now) === `Usage limit reached. Claude can't respond until ${time}.`, 'rate limit: same-day reset after until has no preposition')
  ok(rateLimitCopy({ status: 'rejected', extraUsage: false }, now) === "Usage limit reached. Claude can't respond until it resets.", 'rate limit: blocked with no reset')
  ok(/^Usage limit reached\. Extra usage is on, .* until \w+day at /.test(rateLimitCopy({ status: 'rejected', resetsAt: at(15, 40, 14), extraUsage: true }, now)), 'rate limit: extra usage, a later weekday')
  const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(at(9, 0, 25) * 1000))
  ok(rateLimitCopy({ status: 'allowed_warning', resetsAt: at(9, 0, 25), extraUsage: false }, now) === `You're close to your usage limit. It resets on ${date}.`, 'rate limit: a week out reads as a date')
}

// Turn-end lines.
{
  ok(turnEndLine(undefined, 63000, 0)?.text === 'Worked for 1m 03s', 'turn end: completed')
  ok(turnEndLine(undefined, 63000, 2)?.text === 'Waiting for 2 background tasks', 'turn end: a completed turn with running tasks shows only the wait')
  ok(turnEndLine(undefined, undefined, 0) === null, 'turn end: nothing to say')
  ok(turnEndLine({ kind: 'stopped' }, 47000, 1)?.text === 'Stopped by you after 47s · Waiting for 1 background task', 'turn end: a stop keeps its lead and appends the wait')
  ok(turnEndLine({ kind: 'max-turns', limit: 3 }, 5000, 0)?.text === 'Stopped at the 3-turn limit after 5s · Send a message to continue', 'turn end: turn limit')
  ok(turnEndLine({ kind: 'max-turns', limit: 3 }, 95000, 2)?.text === 'Stopped at the 3-turn limit after 1m 35s · Waiting for 2 background tasks · Send a message to continue', 'turn end: the wait sits before the call to continue')
  ok(turnEndLine({ kind: 'early', reason: 'hook_stopped' }, undefined, 0)?.title.includes('hook_stopped'), 'turn end: an early stop names its reason on hover')
  ok(turnEndLine({ kind: 'failed' }, 2000, 0)?.glyph === 'warn', 'turn end: a failure carries the warning glyph')
  ok(turnEndLine({ kind: 'cut' }, 63000, 2)?.text === 'Stopped for your message after 1m 03s · Waiting for 2 background tasks', 'turn end: a Send now cut keeps the wait')
  equal(turnEndLine({ kind: 'stopped' }, 999, 0)?.text, 'Stopped by you', 'turn end: under a second says no duration')
  equal(turnEndLine(undefined, 999, 0)?.text, 'Worked for 0s', 'turn end: a completed turn keeps its duration')
  ok(turnEndLine({ kind: 'cut' }, undefined, 0)?.text === 'Stopped for your message', 'turn end: a cut with no duration')
  const unchecked = turnEndLine({ kind: 'unchecked', count: 1, detail: 'Auto mode could not check Bash.' }, 12000, 0)
  ok(unchecked?.text === "Worked for 12s · 1 action not checked" && unchecked.glyph === 'warn' && unchecked.title.endsWith('\nAuto mode could not check Bash.'), 'turn end: unchecked, one, with its detail on hover')
  equal(spokenLine(unchecked?.text ?? ''), "Worked for 12s, 1 action not checked", 'turn end: unchecked reads as a sentence')
  equal(turnEndLine({ kind: 'unchecked', count: 3 }, 2000, 0)?.text, "Worked for 2s · 3 actions not checked", 'turn end: unchecked, several')
  equal(turnEndLine({ kind: 'unchecked', count: 0 }, undefined, 0)?.text, "Some actions weren't checked", 'turn end: unchecked, no count or duration')
  ok(wokenLine([{ kind: 'command', description: 'npm test', status: 'failed' }]).text === 'Background command failed: npm test', 'woken: one command')
  ok(wokenLine([{ kind: 'agent', description: 'a', status: 'completed' }, { kind: 'agent', description: 'b', status: 'failed' }]).text === '2 background tasks ended, 1 failed', 'woken: several, one failed')
}

// The live announcement reads the line as a sentence.
{
  reset({ turnStartMs: 1, messages: [{ id: 'a', role: 'assistant', text: 'x', thinking: '', tools: [], blocks: [] }] })
  st().applyEvent('h1', { type: 'result', sessionId: 's', isError: true, result: null, endReason: { kind: 'max-turns', limit: 2 }, durationMs: 4000 } as any)
  ok(cur().statusAnnounce.startsWith('Stopped at the 2-turn limit after 4s, send a message to continue'), 'store: the announcement lowercases after its commas')
  reset({ turnStartMs: 1, messages: [{ id: 'a', role: 'assistant', text: 'x', thinking: '', tools: [], blocks: [] }] })
  st().applyEvent('h1', { type: 'result', sessionId: 's', isError: false, result: null, localCommand: true } as any)
  ok(cur().messages[0].turnEnd?.durationMs === undefined, 'store: a local command gets no duration')
}

// The chip never shows System Default: an unknown resolved mode is named as written, nothing reported reads Interactive.
{
  const unknown = effectiveMode({ modelMode: null, modeChoice: 'inherit', permissionMode: 'turbo' } as any)
  ok(chipMode(unknown.mode, 'turbo').raw === 'turbo', 'chip: a mode Clui does not know is named as written')
  ok(chipMode('inherit', null).mode === 'default' && chipMode('inherit', null).raw === null, 'chip: nothing reported reads Interactive')
  ok(chipMode('bypassPermissions', 'bypassPermissions').raw === null, 'chip: a known mode shows its own label')
}

// Changes mirror main's ledger; a session main has let go of keeps its last summaries.
{
  const row = { path: '/w/a.ts', added: 3, removed: 1, created: false, missingOnDisk: false, approximate: false, diffAvailable: true, snapshot: true, segments: 1, edits: [{ id: 't1', added: 3, removed: 1, created: false }] }
  reset({ changes: [] })
  replies.getChanges = () => [row]
  await st().refreshChanges('h1')
  ok(cur().changes.length === 1 && cur().changes[0].added === 3, 'store: refreshChanges mirrors main')
  replies.getChanges = () => null
  await st().refreshChanges('h1')
  ok(cur().changes.length === 1, 'store: a null reply keeps the last summaries')
  delete replies.getChanges
}

// Git decoration mirrors main by path; a reply older than the handle's latest request is dropped.
{
  reset()
  useSession.setState({ gitStatus: {} })
  const release: Array<() => void> = []
  const replyWith = (x: string) => () => new Promise((r) => release.push(() => r({ '/w/a.ts': { state: 'changed', x, y: '.' } })))
  replies.getChangeGitStatus = replyWith('A')
  const older = st().refreshGitStatus('h1')
  replies.getChangeGitStatus = replyWith('M')
  const newer = st().refreshGitStatus('h1')
  release[1]()
  await newer
  release[0]()
  await older
  equal((st().gitStatus['/w/a.ts'] as any)?.x, 'M', 'git: a stale reply cannot overwrite the newer one')
  const before = st().gitStatus
  replies.getChangeGitStatus = () => ({ '/w/a.ts': { state: 'changed', x: 'M', y: '.' } })
  await st().refreshGitStatus('h1')
  ok(st().gitStatus === before, 'git: an unchanged poll leaves state alone')
  replies.getChangeGitStatus = () => ({ '/w/a.ts': { state: 'unlisted' } })
  useSession.setState({ sessions: {} })
  await st().refreshGitStatus('h1')
  equal((st().gitStatus['/w/a.ts'] as any)?.x, 'M', 'git: a reply for a closed session is dropped')
  delete replies.getChangeGitStatus
}

// Restore seeds the slice; the tab cap evicts the least recently viewed eligible tab before an open.
{
  const ftab = (n: number, viewed: number): any => ({ id: `file:/w/${n}.ts`, kind: 'file', key: `/w/${n}.ts`, title: `${n}.ts`, openedBy: 'user', openedAt: 1, lastViewedAt: viewed })
  const singles: any = {
    tree: { id: 'tree', kind: 'tree', key: '', title: 'w', openedBy: 'user', openedAt: 1, lastViewedAt: 0 },
    diff: { id: 'diff', kind: 'diff', key: '', title: 'Claude changes', openedBy: 'user', openedAt: 1, lastViewedAt: 0 }
  }
  const saved = (browserTabs: any): any => ({
    status: 'ok',
    entry: {
      set: { order: ['browser:3', 'tree', 'file:/w/1.ts', 'browser:5'], active: 'browser:5', tabs: { tree: singles.tree, 'file:/w/1.ts': ftab(1, 9) } },
      browserTabs,
      open: true,
      full: true
    }
  })
  const b = { tabs: [{ id: 3, url: 'https://a.test/', lastViewedAt: 7 }, { id: 5, url: 'about:blank', lastViewedAt: 8 }], nextId: 6, viewed: 5 }
  const on = restoredPane(saved(b), true)
  ok(on.surfaces.order.join() === 'browser:3,tree,file:/w/1.ts,browser:5' && on.surfaces.active === 'browser:5' && on.paneOpen && on.surfacePaneFull, 'restore: order, active and pane intent come back')
  ok(on.browser?.tabs.map((t) => `${t.id}:${t.url}`).join() === '3:https://a.test/,5:about:blank' && on.browser.viewed === 5 && on.browser.multi && !on.browser.enter.length, 'restore: browser tabs keep their ids and addresses, and none fades in')
  ok(on.surfaces.browserLastViewedAt['browser:3'] === 7, 'restore: browser last-viewed times come from the records')
  const off = restoredPane(saved(null), false)
  ok(off.browser === null && off.surfaces.order.join() === 'tree,file:/w/1.ts' && off.surfaces.active === 'file:/w/1.ts', 'restore: without browser access placements drop out and the active one hands over')
  const newer = restoredPane({ status: 'newer' }, true)
  ok(newer.restoreNote === 'newer' && !newer.surfaces.order.length && !newer.browser?.tabs.length && !newer.paneOpen, 'restore: a newer sidecar opens like a new session, noted for the picker')
  const fresh0 = restoredPane({ status: 'none' }, true)
  ok(fresh0.browser?.tabs.length === 0 && fresh0.browser.viewed === 1 && !fresh0.surfaces.order.length && fresh0.surfaces.active === null, 'restore: a new browser session starts with no tab')
  const none = restoredPane(saved({ tabs: [], nextId: 1, viewed: 1 }), true)
  ok(none.browser?.tabs.length === 0 && none.surfaces.order.join() === 'tree,file:/w/1.ts' && none.surfaces.active === 'file:/w/1.ts', 'restore: a session saved with no browser tab drops its stale placements')
  const old = saved({ tabs: [{ id: 1, url: 'about:blank', lastViewedAt: 0 }], nextId: 2, viewed: 1 })
  const seeded = restoredPane({ ...old, entry: { ...old.entry, set: { order: ['browser:1'], active: 'browser:1', tabs: {} } } }, true)
  ok(seeded.browser?.tabs.length === 1 && seeded.surfaces.order.join() === 'browser:1' && seeded.surfaces.active === 'browser:1', "restore: an older sidecar's blank seeded tab loads as a real tab")

  // The note goes with the first tab and doesn't come back.
  const empty = { order: [], active: null, tabs: {}, browserLastViewedAt: {}, browserUnseen: {} }
  reset({ browser: null, surfaces: empty, restoreNote: 'corrupt', paneOpen: true, paneAutoOpen: false, paneAutoOpenSuppressed: false, surfacePaneFull: false, statusAnnounce: '', annotate: { at: null, note: null }, tabsEvicted: false })
  useSession.setState({ stageWide: true, settingsSection: null, evictedTabs: [] })
  st().openSurface('h1', { kind: 'diff', key: '', title: 'Claude changes' }, 'open', 'user', 'user')
  st().closeSurface('h1', 'diff')
  ok(cur().restoreNote === null, "restore: the picker's note is gone once a tab opens")

  // Eviction picks the least recently viewed inactive file; tree, diff and the active tab stay.
  const full = (): any => {
    const tabs: any = { ...singles }
    for (let n = 0; n < 22; n++) tabs[`file:/w/${n}.ts`] = ftab(n, 100 + n)
    tabs['file:/w/0.ts'].lastViewedAt = 1
    return { ...empty, order: Object.keys(tabs), active: 'file:/w/0.ts', tabs }
  }
  equal(evictionVictim(full(), 'file:/w/new.ts'), 'file:/w/1.ts', 'evict: the active tab is skipped even when it is the oldest')
  equal(evictionVictim({ ...full(), tabs: { ...singles } }, 'x'), null, 'evict: under the cap nothing goes')
  reset({ browser: null, surfaces: full(), paneOpen: true, paneAutoOpen: false, paneAutoOpenSuppressed: false, surfacePaneFull: false, statusAnnounce: '', annotate: { at: null, note: null }, tabsEvicted: false, restoreNote: null })
  st().setSurfaceView('h1', 'file:/w/1.ts', { viewState: { kind: 'file', topLine: 77, offsetPx: 0, scrollLeft: 0 } })
  st().openSurface('h1', { kind: 'file', key: '/w/new.ts', title: 'new.ts' }, 'open', 'user', 'user')
  const sur = (): any => cur().surfaces
  ok(Object.keys(sur().tabs).length === 24 && !sur().tabs['file:/w/1.ts'] && sur().active === 'file:/w/new.ts', 'evict: opening a 25th tab closes the oldest eligible one first')
  const card = st().evictedTabs[0]
  ok(card?.tab.id === 'file:/w/1.ts' && card.index === 3 && st().evictedAnnounce.text.startsWith('Closed 1.ts. Clui keeps up to 24 tabs'), 'evict: the first eviction gets a card and its announcement')
  st().openSurface('h1', { kind: 'file', key: '/w/new2.ts', title: 'new2.ts' }, 'open', 'user', 'user')
  ok(st().evictedTabs.length === 1 && !cur().surfaces.tabs['file:/w/0.ts'] && cur().statusAnnounce.startsWith('Closed 0.ts to stay under 24 tabs.'), 'evict: a later one is only announced, and the once-active tab is eligible again')
  st().reopenEvicted(card.id)
  ok(sur().order[3] === 'file:/w/1.ts' && sur().active === 'file:/w/1.ts' && sur().tabs['file:/w/1.ts'].viewState.topLine === 77, 'evict: Reopen puts the tab back at its index with its view state')
  ok(Object.keys(sur().tabs).length === 24 && !sur().tabs['file:/w/2.ts'] && !st().evictedTabs.length, 'evict: Reopen makes room by evicting the next one quietly')
  useSession.setState({ evictedTabs: [card, { ...card, id: 'evicted-other' }] })
  expireEvicted(card.id)
  ok(st().evictedTabs.map((c) => c.id).join() === 'evicted-other', 'evict: an expired card drops only itself')
}

// References: one staged list per target, mirrored to main's outlines and watches, removed only by staleness or the user.
{
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  const V = `sha256:${'a'.repeat(32)}`
  const V2 = `sha256:${'b'.repeat(32)}`
  const DOC = 'A'.repeat(32)
  const target = { tag: 'button', role: 'button', name: 'Sign in', text: 'Sign in', selector: '#s', bbox: { x: 0, y: 0, width: 1, height: 1 }, styles: {}, html: '', url: 'http://localhost:5173/' }
  const pin = (sel = '#s'): any => ({ kind: 'browser', pin: { source: { kind: 'browser', tabId: 1, docId: DOC }, target: { ...target, selector: sel } } })
  const lines = (start = 1, end = 2, v = V, note?: string): any => ({ kind: 'file', path: '/tmp/w/a.ts', lines: { start, end }, sourceVersion: v, ...(note ? { note } : {}) })
  const orders = (): any[] => calls.filter((c) => c.name === 'syncAnnotationOrder').map((c) => c.args[1])

  reset({ busy: false })
  const a = st().addRef('h1', lines())
  const b = st().addRef('h1', lines())
  ok(a.status === 'added' && b.status === 'duplicate' && (b as any).id === (a as any).id, 'refs: the same refKey returns the existing id')
  ok(st().addRef('h1', { kind: 'file', path: 'rel.ts' } as any).status === 'invalid', 'refs: a relative path is refused')
  for (let i = 3; i <= 21; i++) st().addRef('h1', lines(i, i))
  ok(cur().contextRefs.length === 20 && st().addRef('h1', lines(40, 40)).status === 'cap', 'refs: 20 per target, the 21st refused')

  // Change text per message is capped at attach, so Claude can always read all of it in one window.
  reset({ busy: false })
  const chg = (n: number): any => ({ kind: 'change', changeRef: `chg_${n.toString(16).padStart(32, '0')}`, path: '/tmp/w/a.ts', side: 'diff', new: { start: 1, end: 1 } })
  ok(st().addRef('h1', chg(1)).status === 'invalid', 'refs: a change ref without its mint size is refused')
  ok([1, 2, 3, 4].every((n) => st().addRef('h1', chg(n), { bytes: 32 * 1024 }).status === 'added'), 'refs: 128 KiB of change text attaches')
  ok(st().addRef('h1', chg(5), { bytes: 1 }).status === 'budget' && cur().contextRefs.length === 4, 'refs: one byte more is refused as budget')
  ok(st().addRef('h1', lines()).status === 'added', 'refs: a file ref still attaches past it')
  ok(cur().contextRefs[0].bytes === 32 * 1024 && cur().contextRefs[4].bytes === undefined, 'refs: the size rides only on change refs')

  // Change refs leave as a set: one notice per reason however many files they came from, announced once.
  reset({ busy: false })
  st().addRef('h1', chg(1), { bytes: 10 })
  st().addRef('h1', { ...chg(2), path: '/tmp/w/b.ts', side: 'before', old: { start: 40, end: 45 }, new: undefined }, { bytes: 10 })
  st().addRef('h1', lines())
  useSession.setState((s: any) => ({ sessions: { h1: { ...s.sessions.h1, queuedMessages: [{ id: 'q1', text: 'later', refs: [{ ref: { ...chg(3), id: 'r90' }, bytes: 5 }] }] } } }))
  ok(st().invalidateSource('h1', `change:${chg(1).changeRef}`, { reason: 'denied' }) === 0, 'change: one ref is never invalidated alone')
  equal(st().invalidateSource('h1', CHANGE_REFS, { reason: 'changed' }), 0, 'change: a file change never touches them')
  equal(st().invalidateSource('h1', CHANGE_REFS, { reason: 'denied' }), 3, 'change: losing change_read removes every change ref, draft and queue')
  ok(cur().contextRefs.length === 1 && cur().contextRefs[0].ref.kind === 'file', 'change: other refs stay')
  equal(Object.keys(cur().referenceNotices).join(), 'change:denied', 'change: one notice, keyed by reason')
  equal(cur().referenceNotices['change:denied'].removed.map((r: any) => r.label).join('|'), 'a.ts · diff L1, added|b.ts · before L40-45', 'change: it lists both files')
  ok(cur().refAnnounce.startsWith("Claude can't read changes in this session. 2 changes were removed from the message."), 'change: announced once for the draft')
  ok(cur().queuedMessages[0].refs.length === 0 && cur().queuedMessages[0].needsReview?.[0].resourceId === 'change:denied', 'change: the queued message pauses under the same key')

  // A newer LibreOffice re-lays the pages, so references made under the old one go stale with the converted-again notice.
  {
    reset({ busy: false })
    const VD = `sha256:${'b'.repeat(32)}`
    const slide = (by: string): any => ({ kind: 'doc', path: '/tmp/w/deck.pptx', sourceVersion: VD, pages: 30, page: 3, text: { quote: 'Q3', nth: 0 }, converted: { by, unit: 'slide' } })
    st().addRef('h1', slide('LibreOffice 26.8.2.2'))
    st().addRef('h1', { kind: 'doc', path: '/tmp/w/paper.pdf', sourceVersion: VD, pages: 3, page: 1, text: { quote: 'x', nth: 0 } } as any)
    equal(st().invalidateSource('h1', 'doc:/tmp/w/deck.pptx', { reason: 'reconverted', by: 'LibreOffice 26.8.2.2' }), 0, 'reconverted: the same converter keeps the chip')
    equal(st().invalidateSource('h1', 'doc:/tmp/w/deck.pptx', { reason: 'reconverted', by: 'LibreOffice 26.9.0.1' }), 1, 'reconverted: another converter makes it stale')
    ok(cur().contextRefs.length === 1 && cur().contextRefs[0].ref.path === '/tmp/w/paper.pdf', 'reconverted: other refs stay')
    equal(noticeLead(cur().referenceNotices['doc:/tmp/w/deck.pptx']), 'deck.pptx was converted again. Select it again.', 'reconverted: the notice says so')
  }

  // A draft carried to another session leaves its change refs behind: their grants stayed with the old one.
  reset({ busy: false })
  const asked: unknown[] = []
  replies.validateRefs = (_h: unknown, refs: unknown) => (asked.push(refs), [])
  await st().carryRefs('h1', [{ ref: { ...chg(4), id: 'r91' }, bytes: 5 }, { ref: { ...lines(), id: 'r92' } }])
  ok(cur().contextRefs.length === 1 && cur().contextRefs[0].ref.kind === 'file', 'carry: the file ref moves, the change ref does not')
  ok(!JSON.stringify(asked).includes('chg_'), 'carry: a change ref is never asked of the new session')
  equal(cur().referenceNotices['change:session']?.removed[0].label, 'a.ts · diff L1, added', 'carry: it becomes a session notice')
  delete replies.validateRefs
  // The carried file's watch would otherwise count as already synced below.
  st().removeRef('h1', cur().contextRefs[0].ref.id)
  await tick()

  reset({ busy: false })
  st().addRef('h1', pin('#a'), { pinId: 7 })
  st().addRef('h1', lines())
  st().addRef('h1', pin('#b'), { pinId: 8 })
  await tick()
  ok(orders().length === 1 && JSON.stringify(orders()[0].shown) === '[[7,1],[8,3]]' && orders()[0].room === 17, 'refs: outline numbers are chip positions across kinds, synced once per tick')
  ok(calls.some((c) => c.name === 'syncRefWatches' && (c.args[1] as any[]).length === 1 && (c.args[1] as any[])[0].version === V), 'refs: the selection is watched')
  st().moveRef('h1', cur().contextRefs[2].ref.id, -1)
  await tick()
  ok(JSON.stringify(orders().at(-1).shown) === '[[7,1],[8,2]]', 'refs: moveRef renumbers the outlines')
  st().removeRef('h1', cur().contextRefs[0].ref.id)
  await tick()
  ok(JSON.stringify(orders().at(-1).keep) === '[8]' && JSON.stringify(orders().at(-1).shown) === '[[8,1]]', 'refs: removeRef drops the pin')

  // A note is the user's text on one reference: stored as typed, capped, deleted when empty, order untouched.
  reset({ busy: false })
  st().addRef('h1', lines(1, 1))
  st().addRef('h1', lines(2, 2))
  const [n1, n2] = cur().contextRefs.map((d: any) => d.ref.id)
  st().setRefNote('h1', n2, ' retry twice ', null)
  equal(cur().contextRefs[1].ref.note, ' retry twice ', 'note: stored as typed')
  ok(cur().contextRefs[0].ref.note === undefined && cur().contextRefs[0].ref.id === n1, 'note: other refs and order untouched')
  st().setRefNote('h1', n2, 'x'.repeat(2100), null)
  equal(cur().contextRefs[1].ref.note.length, 2000, 'note: capped at REF_NOTE_MAX')
  st().setRefNote('h1', n2, '', null)
  ok(!('note' in cur().contextRefs[1].ref), 'note: an empty note is deleted, never ""')
  useSession.setState((s: any) => ({ sessions: { h1: { ...s.sessions.h1, queuedMessages: [{ id: 'q1', text: 'later', refs: [{ ref: { ...lines(3, 3), id: 'r95' } }] }] } } }))
  st().setRefNote('h1', 'r95', 'queued', 'q1')
  ok(cur().queuedMessages[0].refs[0].ref.note === 'queued' && cur().contextRefs.every((d: any) => d.ref.note === undefined), 'note: lands on its target only')

  // Submit consumes the draft by id and the queued item keeps the pins: no sync drops them in between.
  reset({ busy: true })
  st().addRef('h1', pin('#a'), { pinId: 7 })
  await tick()
  calls.length = 0
  const refs = cur().contextRefs
  st().clearRefs('h1', refs.map((d: any) => d.ref.id))
  await st().sendMessage('later', undefined, { refs })
  await tick()
  ok(cur().queuedMessages[0]?.text === 'later' && cur().queuedMessages[0].refs.length === 1 && !cur().contextRefs.length, 'queue: typed text and structured refs, nothing serialized')
  ok(!orders().some((o) => !o.keep.includes(7)), 'queue: the pin survives the move from draft to queue')

  // A page pin goes with any change to its page: a new revision of the file, or an asset its view saw change.
  reset({ busy: false })
  const { url: _u, ...pageTarget } = target
  const page = (sel = '#s'): any => ({ kind: 'page', path: '/tmp/w/r.html', revision: V, target: { ...pageTarget, selector: sel } })
  st().applyAnnotateEvent('h1', { type: 'pinned', pinId: 11, ref: page(), crop: null })
  st().addRef('h1', lines())
  await tick()
  ok(cur().contextRefs[0]?.pinId === 11 && JSON.stringify(calls.filter((c) => c.name === 'syncRefWatches').at(-1)?.args[1]).includes('"path":"/tmp/w/r.html"'), 'page: a pick lands as a pinned ref and its file is watched')
  st().invalidateSource('h1', 'page:/tmp/w/r.html', { reason: 'changed', version: V })
  ok(cur().contextRefs.length === 2, 'page: its own revision keeps it')
  st().invalidateSource('h1', 'page:/tmp/w/r.html', { reason: 'changed' })
  ok(cur().contextRefs.length === 1 && cur().contextRefs[0].ref.kind === 'file' && cur().referenceNotices['page:/tmp/w/r.html']?.label === 'r.html', "page: an asset's change removes it, with the file's notice, and leaves the file's lines")
  st().applyAnnotateEvent('h1', { type: 'pinned', pinId: 12, ref: page('#t'), crop: null })
  ok(!cur().referenceNotices['page:/tmp/w/r.html'], 'page: pointing again clears the notice')
  const htmlTab = { id: 'file:/tmp/w/r.html', kind: 'file', key: '/tmp/w/r.html', title: 'r.html', openedBy: 'user', mode: 'auto', openedAt: 0, lastViewedAt: 0 }
  const twinTab = { ...htmlTab, id: 'artifact:/tmp/w/r.html', kind: 'artifact' }
  useSession.setState((x) => ({ sessions: { ...x.sessions, h1: { ...x.sessions.h1, surfaces: { order: [htmlTab.id, twinTab.id], active: htmlTab.id, tabs: { [htmlTab.id]: htmlTab, [twinTab.id]: twinTab }, browserLastViewedAt: {}, browserUnseen: {} } } as any } }))
  calls.length = 0
  st().closeSurface('h1', twinTab.id)
  ok(cur().contextRefs.length === 2 && !cur().referenceNotices['page:/tmp/w/r.html'], 'page: closing one of two tabs on its path keeps it')
  equal(JSON.stringify(calls.find((c) => c.name === 'rehomePins')?.args), JSON.stringify(['h1', twinTab.id, htmlTab.id]), "page: the closed tab's pins move to the one still open")
  st().closeSurface('h1', htmlTab.id)
  ok(cur().contextRefs.length === 1 && cur().referenceNotices['page:/tmp/w/r.html']?.reason === 'closed', "page: closing the page's tab removes it")

  // A pick the store refuses has its outline taken down.
  reset({ busy: false })
  for (let i = 1; i <= 20; i++) st().addRef('h1', lines(i, i))
  await tick()
  calls.length = 0
  st().applyAnnotateEvent('h1', { type: 'pinned', pinId: 9, ref: pin(), crop: null })
  await tick()
  ok(cur().contextRefs.length === 20 && orders().length === 1 && !orders()[0].keep.includes(9), 'pinned at cap: not added, and the forced sync drops the outline')
  ok(cur().annotate.note === '20 references max. Remove one to add another.', 'pinned at cap: the strip says why')

  // A document gone: draft and queued pins on that tab leave, with a notice and a paused row.
  reset({ busy: true, queuedMessages: [{ id: 'q1', text: 'later', refs: [{ ref: { ...pin('#q'), id: 'r900' }, pinId: 3 }] }] })
  st().addRef('h1', pin('#a'), { pinId: 4 })
  st().addRef('h1', { kind: 'file', path: '/tmp/w/b.ts' })
  st().applyAnnotateEvent('h1', { type: 'gone', tab: 1, reason: 'navigated' })
  const key = `browser:1:${DOC}`
  ok(cur().contextRefs.length === 1 && cur().contextRefs[0].ref.kind === 'file', 'gone: page refs leave the draft, the file stays')
  ok(cur().referenceNotices[key]?.label === 'localhost:5173' && cur().referenceNotices[key].removed[0].label === 'button "Sign in"', 'gone: the notice names the host and the element')
  ok(!cur().queuedMessages[0].refs.length && cur().queuedMessages[0].needsReview?.[0].reason === 'navigated', 'gone: the queued copy pauses')
  st().sendQueuedNow('q1')
  ok(cur().queuedMessages.length === 1, 'queue: Send now refuses a paused item')
  calls.length = 0
  st().applyEvent('h1', res())
  ok(cur().queuedMessages.length === 1 && !calls.some((c) => c.name === 'sendMessage'), 'queue: a paused head is not released at a result')
  st().addRef('h1', { ...pin('#a'), pin: { ...pin('#a').pin, source: { kind: 'browser', tabId: 1, docId: 'B'.repeat(32) } } })
  ok(!cur().referenceNotices[key], 'gone: a pick in the same tab clears the notice')
  replies.validateRefs = () => []
  ok(await st().acceptReview('h1', 'q1'), 'review: no failures passes')
  ok(cur().queuedMessages.length === 0 && calls.some((c) => c.name === 'sendMessage' && (c.args[1] as any).text === 'later'), 'review: an idle head sends at once')
  delete replies.validateRefs

  // A file changed: a same-size replacement is a new version, so the selection goes and the whole file stays.
  const tab = { id: 'file:/tmp/w/a.ts', kind: 'file', key: '/tmp/w/a.ts', title: 'a.ts', openedBy: 'user', openedAt: 0, lastViewedAt: 0, selection: { lines: { start: 1, end: 2 } } }
  const sent = { id: 'u0', role: 'user', text: 'sent before', thinking: '', tools: [], blocks: [] }
  reset({ busy: false, messages: [sent], surfaces: { order: [tab.id], active: tab.id, tabs: { [tab.id]: tab }, browserLastViewedAt: {}, browserUnseen: {} } })
  st().addRef('h1', lines(1, 2, V, 'check the retry'))
  st().addRef('h1', { kind: 'file', path: '/tmp/w/a.ts' })
  ok(st().invalidateSource('h1', 'file:/tmp/w/a.ts', { reason: 'changed', version: V }) === 0, 'stale: the same version removes nothing')
  ok(st().invalidateSource('h1', 'file:/tmp/w/a.ts', { reason: 'changed', version: V2 }) === 1, 'stale: a new version removes the selection')
  ok(cur().contextRefs.length === 1 && !cur().contextRefs[0].ref.lines, 'stale: the whole-file ref stays')
  ok(cur().surfaces.tabs[tab.id].selection === undefined, "stale: the File tab's selection clears")
  ok(cur().messages[0] === sent, 'stale: sent bubbles are untouched')
  const n = cur().referenceNotices['file:/tmp/w/a.ts']
  ok(n?.label === 'a.ts' && n.removed[0].label === 'L1-2' && n.removed[0].note === 'check the retry', 'stale: the notice keeps the range and the note')
  ok(cur().refAnnounce.startsWith('a.ts changed. Lines 1 to 2 were removed from the message.'), 'stale: announced once')
  st().addRef('h1', lines(3, 4, V2))
  ok(!cur().referenceNotices['file:/tmp/w/a.ts'] && cur().contextRefs.at(-1).ref.note === 'check the retry', 'stale: reselection clears the notice and brings the note back')

  // Dispatch: a stale reply sends nothing, and the message waits at the queue head.
  reset({ busy: false })
  st().addRef('h1', lines())
  const out = cur().contextRefs
  let answer!: (v: unknown) => void
  replies.sendMessage = () => new Promise((r) => (answer = r))
  st().clearRefs('h1', out.map((d: any) => d.ref.id))
  const p = st().sendMessage('explain', undefined, { refs: out })
  ok(cur().busy && cur().messages.at(-1).text.startsWith('<clui-context version="1">\n'), 'dispatch: the optimistic bubble carries the block without a packetId')
  st().addRef('h1', lines(5, 6))
  answer({ ok: false, reason: 'stale', invalid: [{ id: out[0].ref.id, reason: 'changed' }] })
  await p
  ok(!cur().busy && !cur().messages.length, 'dispatch: stale removes the bubble and rolls back busy')
  ok(cur().queuedMessages[0]?.text === 'explain' && cur().queuedMessages[0].needsReview?.[0].reason === 'changed' && !cur().queuedMessages[0].refs.length, 'dispatch: the message waits at the head, paused')
  ok(cur().contextRefs.length === 1 && cur().contextRefs[0].ref.lines.start === 5, 'dispatch: a ref added during the await stays in the draft')
  replies.sendMessage = () => ({ ok: true, packetId: 'x', text: 'ACCEPTED', joined: false })
  reset({ busy: false })
  await st().sendMessage('hi')
  ok(cur().messages.at(-1)?.text === 'ACCEPTED', "dispatch: the bubble takes main's accepted text")
  delete replies.sendMessage
}

// Claude's parts on a tab behind the active one: the reply waits for that tab's diagram to say what it found.
{
  const { answerSurface } = await import('../src/renderer/src/store.ts')
  const { reportFound } = await import('../src/renderer/src/lib/pointedText.ts')
  const tab = (key: string): any => ({ id: `file:${key}`, kind: 'file', key, title: key.slice(3), openedBy: 'user', openedAt: 0, lastViewedAt: 0 })
  const open = (reqId: string): Promise<unknown> => {
    calls.length = 0
    answerSurface({ reqId, handleId: 'h1', op: 'open', expiresAt: Date.now() + 5000, args: { kind: 'file', path: '/w/flow.mmd', parts: ['A', 'G'], focus: true } } as never)
    return new Promise((done) => {
      const poll = (): void => void (calls.find((c) => c.name === 'surfaceReply') ? done(calls.find((c) => c.name === 'surfaceReply')!.args[1]) : setTimeout(poll, 1))
      poll()
    })
  }
  const two = { order: ['file:/w/seq.mmd'], active: 'file:/w/seq.mmd', tabs: { 'file:/w/seq.mmd': tab('/w/seq.mmd') }, browserLastViewedAt: {}, browserUnseen: {} }
  notePaneInput(0)
  reset({ paneOpen: true, surfaces: two })
  useSession.setState({ settingsSection: null, stageWide: true })
  let replied = false
  const r = open('p1').then((v) => ((replied = true), v))
  await new Promise((d) => setTimeout(d, 20))
  equal(cur().surfaces.active, 'file:/w/flow.mmd', 'claude parts: focus brings the diagram forward')
  ok(!replied, 'claude parts: the reply waits for the diagram')
  reportFound('file:/w/flow.mmd', ['G'])
  equal(JSON.stringify(await r), JSON.stringify({ outcome: 'shown', missing: ['G'] }), 'claude parts: shown, with what the drawn diagram lacks')
  notePaneInput()
  reset({ paneOpen: true, surfaces: two })
  equal(JSON.stringify(await open('p2')), JSON.stringify({ outcome: 'prepared' }), 'claude parts: input in the pane holds the focus, so the tab is prepared and nothing is checked')
  ok(cur().surfaces.active === 'file:/w/seq.mmd' && cur().surfaces.tabs['file:/w/flow.mmd']?.unseen && JSON.stringify(cur().surfaces.tabs['file:/w/flow.mmd'].highlight) === JSON.stringify({ parts: ['A', 'G'] }), 'claude parts: the prepared tab keeps the parts to mark when it draws')
  notePaneInput(0)
}

// The scope picker's folders: one per folder across /tmp and /private/tmp spellings, never the chat dir.
{
  const { projectDirs } = await import('../src/renderer/src/lib/useProjectDirs.ts')
  equal(
    JSON.stringify(projectDirs(['/tmp/x', '/private/tmp/x', '/p', '/private/tmp/chat', '/p', '/q'], '/tmp/chat')),
    JSON.stringify(['/tmp/x', '/p', '/q']),
    'dirs: deduped by firmlink spelling, first one kept, chat dir dropped'
  )
  equal(projectDirs(['/a'], null).length, 1, 'dirs: no chat dir yet drops nothing')
}

// Agent tabs in the store: a bg stop reads stopped in either order, saves drop workflow tabs, eviction spares the list
// singletons, an open tab keeps its record, and a finish while elsewhere lights the tab.
{
  const T1 = { by: 'tool' as const, id: 't1' }
  const row = (status = 'running'): any => ({ taskId: 'x', description: 'Probe', taskType: 'local_agent', toolUseId: 't1', status, startMs: 1 })
  const agent = (id: string, over: Record<string, unknown> = {}): any => ({ id: `agent:tool:${id}`, kind: 'agent', key: `tool:${id}`, title: id, openedBy: 'user', openedAt: 1, lastViewedAt: 1, ...over })
  const set = (tabs: any[], active: string | null = null): any => ({ order: tabs.map((t) => t.id), active, tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), browserLastViewedAt: {}, browserUnseen: {} })
  for (const [a, b] of [[['bg-task-updated', 'killed'], ['bg-task-notification', 'stopped']], [['bg-task-notification', 'stopped'], ['bg-task-updated', 'killed']]]) {
    reset({ backgroundTasks: { x: row() }, statusAnnounce: '' })
    st().applyEvent('h1', { type: a[0], taskId: 'x', status: a[1] } as any)
    st().applyEvent('h1', { type: b[0], taskId: 'x', status: b[1] } as any)
    ok(cur().backgroundTasks.x.status === 'killed' && agentRunState(cur(), T1).state === 'stopped', `bg stop: ${a[1]} then ${b[1]} ends killed and reads stopped`)
  }

  const wf = { id: 'workflow:w1', kind: 'workflow', key: 'w1', title: 'wf', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }
  const side = { id: 'side', kind: 'side', key: '', title: 'Side chat', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }
  const saved = surfacesSave({ ...cur(), paneOpen: true, surfacePaneFull: false, surfaces: set([agent('t1', { trail: ['agent:tool:t0'] }), wf, side], 'side') })
  ok(saved.set.order.join() === 'agent:tool:t1,workflow:w1' && !!saved.set.tabs['workflow:w1'] && !saved.set.tabs.side && saved.set.active === null, 'save: a workflow tab is kept, a side tab and its active are dropped')
  ok(saved.set.tabs['agent:tool:t1'].trail?.[0] === 'agent:tool:t0', 'save: an agent tab keeps its trail')

  const many = [...Array.from({ length: 22 }, (_, i) => agent(`a${i}`, { lastViewedAt: 10 + i })), { id: 'agents', kind: 'agents', key: '', title: 'Subagents', openedBy: 'user', openedAt: 1, lastViewedAt: 0 }, { id: 'workflows', kind: 'workflows', key: '', title: 'Workflows', openedBy: 'user', openedAt: 1, lastViewedAt: 0 }]
  equal(evictionVictim(set(many, 'agent:tool:a5'), 'agent:tool:new'), 'agent:tool:a0', 'evict: the least recently viewed agent goes, never a list tab')

  reset({ backgroundTasks: { x: row('completed'), y: { ...row('completed'), taskId: 'y', toolUseId: 't9' } }, surfaces: set([agent('t1')], 'agent:tool:t1') })
  st().clearCompletedBgWork('subagent')
  ok(!!cur().backgroundTasks.x && !cur().backgroundTasks.y, 'linger: a finished bg agent whose tab is open keeps its record')

  reset({ paneOpen: false, surfacePaneFull: false, surfaces: set([wf], 'workflow:w1') })
  st().openAgentTab('h1', { by: 'agent', id: 'a1' }, { title: 'Map reads', trail: ['workflow:w1'] })
  const opened = cur().surfaces.tabs['agent:agent:a1']
  ok(cur().surfaces.active === 'agent:agent:a1' && opened?.trail?.join() === 'workflow:w1' && cur().paneOpen, "workflow tab: an agent's open action creates its own tab inside the workflow, active")

  const stop = watchAgentTabs()
  const tick = (): Promise<void> => new Promise((d) => queueMicrotask(d))
  reset({ paneOpen: true, backgroundTasks: { x: row() }, surfaces: set([agent('t1'), { id: 'diff', kind: 'diff', key: '', title: 'Claude changes', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }], 'diff') })
  st().applyEvent('h1', { type: 'bg-task-updated', taskId: 'x', status: 'completed' } as any)
  await tick()
  ok(cur().surfaces.tabs['agent:tool:t1'].unseen === true, 'unseen: a bg agent finishing behind another tab lights its tab')
  reset({ paneOpen: true, backgroundTasks: { x: row() }, surfaces: set([agent('t1')], 'agent:tool:t1') })
  st().applyEvent('h1', { type: 'bg-task-updated', taskId: 'x', status: 'completed' } as any)
  await tick()
  ok(!cur().surfaces.tabs['agent:tool:t1'].unseen, 'unseen: finishing while its tab is active lights nothing')
  reset({ paneOpen: true, busy: false, surfaces: set([agent('t5'), { id: 'diff', kind: 'diff', key: '', title: 'Claude changes', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }], 'diff') })
  useSession.setState((s: any) => ({ sessions: { ...s.sessions, h1: { ...s.sessions.h1, agentMetas: { t5: { shape: 'background', finished: true } } } } }))
  await tick()
  ok(!cur().surfaces.tabs['agent:tool:t5'].unseen, 'unseen: a restored tab never lights on load')
  stop()
}

// Workflow records: a restored tab seeds its run from disk, a run left running reads interrupted, a live record always
// wins, and a read that fails or finds nothing says so. A live run that ends reads its result once.
{
  const tick = (): Promise<void> => new Promise((d) => setTimeout(d, 0))
  const run = (over: Record<string, unknown> = {}): any => ({ taskId: 'w1', runId: 'wf_1', name: 'review', status: 'running', summary: 'Review it', result: 'All good.', durationMs: 900, phases: [{ index: 1, title: 'Map' }], agents: [{ index: 1, label: 'Map reads', phaseIndex: 1, state: 'start', agentId: 'a1' }], ...over })
  const live = { taskId: 'w1', toolUseId: 'tu-w', name: 'live', description: '', phases: [], agents: [], endedStatus: null }
  const load = async (reply: () => unknown, over: Record<string, unknown> = {}): Promise<void> => {
    reset({ sessionId: 's1', workflows: {}, workflowReads: {}, ...over })
    replies.readWorkflowRun = reply
    loadWorkflowRun('h1', 'w1')
    await tick()
  }

  await load(() => run())
  const seeded = cur().workflows.w1
  ok(seeded?.endedStatus === 'interrupted' && seeded.restored && seeded.result === 'All good.' && seeded.description === 'Review it' && !cur().workflowReads.w1, 'load: a record left running seeds an interrupted, restored run', JSON.stringify(seeded))

  reset({ sessionId: 's1', workflows: {}, workflowReads: {} })
  replies.readWorkflowRun = async () => (await tick(), run())
  loadWorkflowRun('h1', 'w1')
  equal(cur().workflowReads.w1, 'loading', 'load: the read is loading until it lands')
  st().applyEvent('h1', { type: 'workflow-started', taskId: 'w1', toolUseId: 'tu-w', name: 'live', description: '' } as any)
  await tick()
  await tick()
  ok(cur().workflows.w1.name === 'live' && cur().workflows.w1.endedStatus === null && !cur().workflows.w1.restored, 'load: a live record that arrived meanwhile is never overwritten')

  await load(() => null)
  ok(cur().workflowReads.w1 === 'gone' && !cur().workflows.w1, 'load: no record on disk is gone')
  await load(() => Promise.reject(new Error('EACCES')))
  equal(cur().workflowReads.w1, 'error', 'load: a failed read is an error')
  replies.readWorkflowRun = () => run({ status: 'completed' })
  loadWorkflowRun('h1', 'w1')
  await tick()
  ok(cur().workflows.w1?.endedStatus === 'completed' && !cur().workflowReads.w1, 'load: Try again reads it afresh')

  await load(() => run(), { workflows: { w1: live } })
  ok(calls.every((c) => c.name !== 'readWorkflowRun'), 'load: a running live record reads nothing')
  await load(() => run({ status: 'completed' }), { workflows: { w1: { ...live, endedStatus: 'completed', summary: 'Dynamic workflow "review" completed' } } })
  ok(cur().workflows.w1.result === 'All good.' && cur().workflows.w1.durationMs === 900 && cur().workflows.w1.name === 'live', 'load: an ended live run takes its result and duration from the record')

  reset({ workflows: { w1: { ...live, startMs: Date.now() - 5000 } } })
  st().applyEvent('h1', { type: 'workflow-ended', taskId: 'w1', status: 'completed', summary: 'done' } as any)
  ok(cur().workflows.w1.summary === 'done' && cur().workflows.w1.durationMs >= 5000, 'ended: a live run keeps its summary and how long it ran')
  st().applyEvent('h1', { type: 'permission-request', requestId: 'r1', toolName: 'Bash', input: {}, agentId: 'a1' } as any)
  equal(cur().pendingPermissions[0].agentId, 'a1', "gate: a workflow agent's request keeps its agent id")

  const wfTab = { id: 'workflow:w1', kind: 'workflow', key: 'w1', title: 'wf', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }
  const agentTab = { id: 'agent:agent:a1', kind: 'agent', key: 'agent:a1', title: 'Map reads', openedBy: 'user', openedAt: 1, lastViewedAt: 1, trail: ['workflow:w1'] }
  const ended = (taskId: string, agentId: string): any => ({ ...live, taskId, endedStatus: 'completed', agents: [{ index: 1, label: 'x', phaseIndex: 1, state: 'done', agentId }] })
  reset({ workflows: { w1: ended('w1', 'a1'), w2: ended('w2', 'a2') }, surfaces: { order: [agentTab.id], active: agentTab.id, tabs: { [agentTab.id]: agentTab }, browserLastViewedAt: {}, browserUnseen: {} } })
  st().clearCompletedBgWork('workflow')
  ok(!!cur().workflows.w1 && !cur().workflows.w2, "linger: an ended workflow stays while one of its agents' tabs is open")

  const stop = watchAgentTabs()
  const diff = { id: 'diff', kind: 'diff', key: '', title: 'Claude changes', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }
  reset({ paneOpen: true, workflows: { w1: live }, surfaces: { order: [wfTab.id, 'diff'], active: 'diff', tabs: { [wfTab.id]: wfTab, diff }, browserLastViewedAt: {}, browserUnseen: {} } })
  st().applyEvent('h1', { type: 'workflow-ended', taskId: 'w1', status: 'completed' } as any)
  await tick()
  ok(cur().surfaces.tabs['workflow:w1'].unseen === true, 'unseen: a workflow finishing behind another tab lights its tab')
  stop()
}

// The Subagents list: live rows before any disk read, disk outcomes for what this process never watched, no tokens,
// and nesting from the disk's parent links.
{
  const call = (id: string, over: object = {}): any => ({ id, name: 'Agent', input: { description: `do ${id}`, subagent_type: 'Explore' }, ...over })
  const msgs = (...tools: any[]): any[] => [{ id: 'm1', role: 'assistant', text: '', thinking: '', tools, blocks: [] }]
  ok(!hasAgents(slice()) && hasAgents(slice({ messages: msgs(call('t1')) })), 'list: hasAgents is false on a fresh slice and true after one Agent call')
  ok(!hasWorkflows(slice()) && hasWorkflows(slice({ messages: [{ id: 'm', role: 'assistant', text: '', thinking: '', tools: [{ id: 'w', name: 'Workflow', input: {} }], blocks: [] }] })), 'list: hasWorkflows follows a Workflow call')

  const live = slice({ busy: true, messages: msgs(call('t1', { startMs: 1000 })) })
  const [row] = agentRows(live, null)
  ok(row?.id === 't1' && row.status.state === 'running' && !('tokens' in row) && row.label === 'do t1' && row.type === 'Explore', 'list: a live-only row shows before any disk read, without tokens', JSON.stringify(row))
  ok(runningAgents(live, null) === 1, 'list: a call still out counts as running')

  const disk = (id: string, over: object = {}): any => ({ toolUseId: id, description: `disk ${id}`, background: true, outcome: 'open', ...over })
  const bgTask = (status: string): any => ({ x: { taskId: 'x', description: 'd', taskType: 'local_agent', toolUseId: 't2', status, startMs: 5 } })
  const resumed = slice({ busy: false, messages: msgs(call('t2', { background: true, result: 'Async agent launched' })) })
  ok(agentRows(resumed, [disk('t2')])[0]?.status.state === 'interrupted', 'list: an open disk row with no live fact reads interrupted')
  ok(agentRows({ ...resumed, backgroundTasks: bgTask('running') }, [disk('t2')])[0]?.status.state === 'background', 'list: an open disk row reads running while its background task runs')
  ok(agentRows(resumed, [disk('t2', { outcome: 'failed', durationMs: 900 })])[0]?.status.state === 'failed', 'list: a disk outcome stands for an agent this process never watched')

  const tree = agentRows(slice({ busy: false, messages: msgs(call('a'), call('b')) }), [disk('a', { outcome: 'done' }), disk('b', { outcome: 'done' }), disk('k1', { parent: 'a', outcome: 'done' }), disk('k2', { parent: 'a', outcome: 'done' }), disk('g', { parent: 'k1', outcome: 'done' })])
  ok(tree.map((r) => r.id).join() === 'b,a', 'list: top level newest first', tree.map((r) => r.id).join())
  const a = tree[1]
  ok(a.children.map((r) => r.id).join() === 'k1,k2' && a.children[0].children[0]?.id === 'g', 'list: children nest under their parent in launch order')
  ok(a.children[0].trail.join() === 'agent:tool:a' && a.children[0].children[0].trail.join() === 'agent:tool:a,agent:tool:k1', "list: a child's trail is its ancestors' tab ids, root first")
  ok(a.children[1].label === 'disk k2', 'list: a row with no launch in the slice takes its description from disk')

  // A busy main with a nested history child only its parent's transcript holds: nothing live places it, so it isn't
  // running, and the strip, picker and summary count (runningAgents) agrees with the tree.
  const busy = slice({ busy: true, messages: msgs(call('p', { startMs: 1 }), call('q', { result: 'done' })), subagentChildren: { p: [{ childToolUseId: 'c1', name: 'Agent', description: 'live child' }] } })
  const hist = [disk('q', { outcome: 'done', background: false }), disk('ghost', { parent: 'q' }), disk('c1', { parent: 'p' }), disk('orphan')]
  const t = agentRows(busy, hist)
  const flat = (rows: any[]): any[] => rows.flatMap((r) => [r, ...flat(r.children)])
  const byId = new Map(flat(t).map((r) => [r.id, r]))
  ok(byId.get('ghost')?.status.state === 'interrupted' && byId.get('orphan')?.status.state === 'interrupted', 'list: an open history agent the busy slice cannot place reads interrupted', JSON.stringify(t))
  ok(byId.get('c1')?.status.state === 'running' && byId.get('p')?.status.state === 'running', 'list: a placed nested child and a call still out read running')
  const shown = flat(t).filter((r) => ['running', 'background', 'needs', 'stopping'].includes(r.status.state)).length
  ok(shown === 2 && runningAgents(busy, hist) === 2, 'list: the running count matches the tree', `${shown} vs ${runningAgents(busy, hist)}`)

  const wfs = workflowRows({ workflows: { w2: { taskId: 'w2', name: 'live', description: '', phases: [], agents: [], startMs: 30, endedStatus: null } as any } }, [
    { taskId: 'w1', runId: 'wf_1', name: 'old', status: 'running', startTime: 10, phases: [], agents: [] },
    { taskId: 'w2', runId: 'wf_2', name: 'disk copy', status: 'completed', startTime: 30, phases: [], agents: [] }
  ])
  ok(wfs.map((w) => `${w.taskId}:${w.name}:${w.endedStatus}`).join() === 'w2:live:null,w1:old:interrupted', 'list: workflows newest first, a live one over its record, a record left running interrupted', JSON.stringify(wfs))
}

// An agent's tool calls: the count at its latest progress while it runs, its result's total once it has one, the
// last progress seen for one whose end carries none, and a workflow agent's own figure.
{
  const msgs = (tool: object): any[] => [{ id: 'm1', role: 'assistant', text: '', thinking: '', tools: [{ id: 't1', name: 'Agent', input: { description: 'probe' }, startMs: 1, ...tool }], blocks: [] }]
  reset({ messages: msgs({}) })
  equal(toolUsesOf(cur(), { by: 'tool', id: 't1' }), undefined, 'tool calls: none before any progress')
  st().applyEvent('h1', { type: 'agent-usage', toolUseId: 't1', toolUses: 3 })
  st().applyEvent('h1', { type: 'agent-usage', toolUseId: 't1', activity: 'Reading files' })
  equal(toolUsesOf(cur(), { by: 'tool', id: 't1' }), 3, 'tool calls: live, the latest progress count, kept by a step with none')
  st().applyEvent('h1', { type: 'tool-result', toolUseId: 't1', content: 'done', isError: false, toolUses: 14 })
  equal(toolUsesOf(cur(), { by: 'tool', id: 't1' }), 14, "tool calls: done, the result's total wins")
  st().applyEvent('h1', { type: 'tool-result', toolUseId: 't1', content: 'done', isError: false })
  equal(toolUsesOf(cur(), { by: 'tool', id: 't1' }), 14, 'tool calls: a later result with no count keeps the total')
  reset({ messages: msgs({ background: true, result: 'Async agent launched' }) })
  st().applyEvent('h1', { type: 'agent-usage', toolUseId: 't1', toolUses: 6 })
  equal(toolUsesOf(cur(), { by: 'tool', id: 't1' }), 6, 'tool calls: a background launch keeps its last progress count')
  equal(toolUsesOf(slice({ messages: msgs({ result: 'done', toolUses: 0 }) }), { by: 'tool', id: 't1' }), 0, 'tool calls: a recorded 0 counts')
  const wf = { w1: { taskId: 'w1', name: 'review', description: '', phases: [], agents: [{ index: 1, label: 'a', phaseIndex: 1, state: 'done', agentId: 'a1', toolCalls: 5 }], endedStatus: 'completed' } }
  equal(toolUsesOf(slice({ workflows: wf }), { by: 'agent', id: 'a1' }), 5, "tool calls: a workflow agent reads its record's figure")
}

// The activity line: the first step shows at once, steps inside the 1s hold collapse to the newest, a pending gate
// lets a step straight through, and the agent's end drops its line and any held step.
{
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 })
  const msgs = (tool: object): any[] => [{ id: 'm1', role: 'assistant', text: '', thinking: '', tools: [{ id: 't1', name: 'Agent', input: { description: 'probe' }, startMs: 1, ...tool }], blocks: [] }]
  reset({ messages: msgs({}) })
  const step = (activity: string): void => st().applyEvent('h1', { type: 'agent-usage', toolUseId: 't1', toolUses: 1, activity })
  const shown = (): string | undefined => cur().agentActivity.t1
  step('A')
  equal(shown(), 'A', 'activity: the first step replaces Starting at once')
  mock.timers.tick(100)
  step('B')
  mock.timers.tick(100)
  step('C')
  st().applyEvent('h1', { type: 'agent-usage', toolUseId: 't1', toolUses: 2 })
  equal(shown(), 'A', 'activity: steps inside the hold wait, and a count-only event changes nothing')
  mock.timers.tick(799)
  equal(shown(), 'A', 'activity: the hold lasts the full second')
  mock.timers.tick(1)
  equal(shown(), 'C', 'activity: the hold ends on the newest step, the ones between dropped')
  mock.timers.tick(500)
  step('D')
  mock.timers.tick(499)
  equal(shown(), 'C', 'activity: the released step is held a second in turn')
  mock.timers.tick(1)
  equal(shown(), 'D', 'activity: then the next one shows')
  mock.timers.tick(1500)
  step('E')
  equal(shown(), 'E', 'activity: a step after a quiet second shows at once')
  useSession.setState((s) => ({ sessions: { h1: { ...s.sessions.h1, pendingPermissions: [{ requestId: 'r', toolName: 'Bash', agentToolUseId: 't1' } as any] } } }))
  step('F')
  equal(shown(), 'F', 'activity: while the agent waits on the user a step goes straight in')
  useSession.setState((s) => ({ sessions: { h1: { ...s.sessions.h1, pendingPermissions: [] } } }))
  step('G')
  equal(shown(), 'F', 'activity: and the hold resumes after')
  st().applyEvent('h1', { type: 'tool-result', toolUseId: 't1', content: 'done', isError: false } as any)
  ok(!('t1' in cur().agentActivity), 'activity: the end drops the line')
  mock.timers.tick(2000)
  ok(!('t1' in cur().agentActivity), 'activity: a step held at the end never comes back')

  equal(activityLine('running', undefined, true), 'Starting…', 'line: a top-level live agent holds the slot from launch')
  equal(activityLine('running', undefined, false), '', 'line: a nested one waits for its first step')
  equal(activityLine('background', 'Reading', false), 'Reading', 'line: a step shows on a background agent')
  equal(activityLine('needs', 'Reading', true), 'Paused until you answer', 'line: a pending gate overrides the step')
  equal(activityLine('done', 'Reading', true), '', 'line: an ended agent shows none')
  mock.timers.reset()
}

// A tab's Stop goes down the matching path and only that one: stop_task for a bg agent or a workflow's task id,
// interrupt for main's turn. A foreground agent it ends reads stopped, and a workflow stop that fails says so.
{
  mock.timers.enable({ apis: ['setTimeout'] })
  const fgTool = { id: 'tf', name: 'Agent', input: { description: 'Probe' }, startMs: 1 }
  reset({ busy: true, messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [fgTool], blocks: [] }] })
  await st().stopRun('h1', { kind: 'turn', stopping: false })
  ok(calls.map((c) => c.name).join() === 'interrupt' && cur().interrupting, 'stopRun: turn interrupts main and nothing else')
  equal(agentRunState(cur(), { by: 'tool', id: 'tf' }).state, 'stopping', 'stopRun: the fg agent reads stopping while the interrupt is out')
  st().applyEvent('h1', res({ isError: true, endReason: { kind: 'stopped' } }))
  ok(cur().messages[0].tools[0].stopped && agentRunState(cur(), { by: 'tool', id: 'tf' }).state === 'stopped', 'stopRun: the interrupted turn leaves the fg agent stopped, never failed')

  const bgTask = { taskId: 'b1', description: 'Probe', taskType: 'local_agent', toolUseId: 'tb', status: 'running', startMs: 1 }
  reset({ busy: false, backgroundTasks: { b1: bgTask } })
  await st().stopRun('h1', { kind: 'task', taskId: 'b1', stopping: false })
  ok(calls.length === 1 && calls[0].name === 'stopTask' && calls[0].args.join() === 'h1,b1', 'stopRun: task calls stopTask with the bg task id')

  const wf = { taskId: 'w1', name: 'review', description: '', phases: [], agents: [{ index: 0, label: 'a', phaseIndex: 0, state: 'start', agentId: 'a1' }], endedStatus: null }
  for (const status of ['stopped', 'killed']) {
    reset({ busy: false, workflows: { w1: wf } })
    const out = st().stopRun('h1', { kind: 'workflow', taskId: 'w1', stopping: false })
    ok(cur().workflows.w1.stopping, `stopRun: workflow marks it stopping (${status})`)
    await out
    ok(calls.length === 1 && calls[0].name === 'stopTask' && calls[0].args.join() === 'h1,w1', `stopRun: workflow calls stopTask with the workflow task id, never an agent id (${status})`)
    st().applyEvent('h1', { type: 'workflow-ended', taskId: 'w1', status } as any)
    ok(!cur().workflows.w1.stopping && agentRunState(cur(), { by: 'agent', id: 'a1' }).state === 'stopped', `stopRun: workflow-ended ${status} ends it with its agent stopped`)
  }
  replies.stopTask = () => false
  reset({ busy: false, workflows: { w1: wf } })
  await st().stopRun('h1', { kind: 'workflow', taskId: 'w1', stopping: false })
  ok(!cur().workflows.w1.stopping && st().notice?.message === 'Couldn\'t stop "review". It\'s still running.', 'stopRun: a failed workflow stop clears stopping and says so')
  replies.stopTask = () => (st().applyEvent('h1', { type: 'workflow-ended', taskId: 'w1', status: 'completed' } as any), false)
  reset({ busy: false, workflows: { w1: wf } })
  await st().stopRun('h1', { kind: 'workflow', taskId: 'w1', stopping: false })
  ok(st().notice === null, 'stopRun: a workflow that ended meanwhile raises nothing')
  reset({ busy: false, workflows: { w1: { ...wf, endedStatus: 'completed' } } })
  await st().stopRun('h1', { kind: 'workflow', taskId: 'w1', stopping: false })
  ok(!calls.length, 'stopRun: an ended workflow sends nothing')
  mock.timers.reset()
  delete replies.stopTask
}

// Side chat: a hidden fork in its own map, addressed by its own handle.
{
  const sides = (): any[] => Object.values(st().sideSessions)
  const side = (): any => sides()[0]
  const sent = (h: string): string[] => calls.filter((c) => c.name === 'sendMessage' && c.args[0] === h).map((c) => (c.args[1] as { text: string }).text)
  let nextSide = 0
  const parent = (over: Record<string, unknown> = {}): void => {
    reset({ sessionId: 'sess-1', busy: false, ephemeral: false, modeChoice: 'default', permissionMode: 'default', modelMode: null, apiProvider: 'bedrock', initTools: [], sideCostUsd: 0, ...over })
    useSession.setState({ sideSessions: {} })
    replies.startSide = () => ({ ok: true, handleId: `s${++nextSide}` })
    replies.sendMessage = (_h: string, p: { text: string }) => ({ ok: true, packetId: 'p', text: p.text, joined: false })
  }
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  const ev = (e: any): void => st().applyEvent(side().handleId, e)
  const usage = (cacheRead: number, cacheWrite: number) => ({ type: 'context-usage', usedTokens: cacheRead + cacheWrite + 3, contextWindow: 200_000, usedPercent: 6, measured: false, cacheRead, cacheWrite })
  const answer = (total: number, costUSD = 0.01): void => {
    ev({ type: 'text-delta', text: 'kiwi' })
    ev({ type: 'result', sessionId: 'fork', isError: false, result: 'kiwi', totalCostUsd: total, usage: { costUSD, inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] } })
  }

  parent()
  const keys = Object.keys(st().sessions).join()
  ok((await st().openSide('h1', 'q')).ok, 'side: opens')
  await tick()
  ok(sides().length === 1 && side().side.parent === 'h1', 'side: one side slice, keyed to its parent')
  ok(Object.keys(st().sessions).join() === keys && st().activeHandleId === 'h1', 'side: the sessions map and the active session are untouched')
  equal(JSON.stringify(calls.find((c) => c.name === 'startSide')?.args), '[{"parentHandleId":"h1","permissionMode":"default"}]', 'side: startSide gets the parent and a concrete mode, nothing else')
  const line = side().side.readOnly
  equal(line, 'This is a read-only side chat. Only Read, Grep, Glob and WebFetch will run here; any other tool call is denied.', 'side: a Bedrock parent names four tools')
  equal(JSON.stringify(sent(side().handleId)), JSON.stringify([`${line}\n\nq`]), 'side: the first message carries the read-only line, sent to the side handle')
  equal(side().messages[0].text, `${line}\n\nq`, 'side: the bubble holds the same string')
  ok(!sent('h1').length, 'side: nothing goes to the parent')
  ok(side().side.ready === false, 'side: Starting until the handshake')
  ev({ type: 'session-ready', provider: 'bedrock' })
  ok(side().side.ready === true && side().apiProvider === 'bedrock', 'side: ready on its ACK')

  ev(usage(0, 11983))
  ev(usage(11983, 200))
  answer(0.05, 0.04)
  equal(JSON.stringify(side().side.cacheMiss), '{"costUsd":0.04,"written":11983}', "side: a first request that wrote more than it read is a miss, from that answer's own cost")
  await st().sendSide(side().handleId, 'again')
  equal(sent(side().handleId).at(-1), 'again', 'side: a follow-up goes bare')

  parent({ apiProvider: null })
  await st().openSide('h1')
  ok(side().side.readOnly.includes('WebFetch and WebSearch') && !side().side.readOnly.includes('ToolSearch'), 'side: an unknown provider names WebSearch, never ToolSearch')
  ok(!calls.some((c) => c.name === 'sendMessage'), 'side: no question sends nothing')
  await st().sendSide(side().handleId, 'x')
  equal(side().messages[0].text, `${side().side.readOnly}\n\nx`, 'side: the line rides the first message the user sends')
  ev(usage(21289, 680))
  answer(0.01)
  ok(side().side.firstRequest.read === 21289 && side().side.cacheMiss === null, 'side: a first request that read the cache is a hit')
  await st().sendSide(side().handleId, 'y')
  ev(usage(0, 30000))
  answer(0.02)
  ok(side().side.cacheMiss === null && side().side.firstRequest.read === 21289, 'side: a later turn is never judged')

  parent()
  await st().openSide('h1', 'q')
  ev({ type: 'result', sessionId: 'fork', isError: true, result: null, endReason: { kind: 'stopped' } })
  ok(side().messages[0].turnEnd?.reason?.kind === 'stopped', 'side: a Stop before the answer records on the question')
  await st().sendSide(side().handleId, 'again')
  ev(usage(0, 11983))
  answer(0.05, 0.04)
  ok(side().side.cacheMiss?.written === 11983, 'side: the first answer after a stopped question is still judged')

  // Cost: each turn's own usage, since the fork's total may or may not carry the parent's (live CLI 2.1.323).
  parent({ costUsd: 1 })
  await st().openSide('h1')
  answer(0.2, 0.2)
  answer(0.5, 0.3)
  ok(Math.abs(cur().sideCostUsd - 0.5) < 1e-9 && cur().costUsd === 1, "side: its turns' spend lands on the parent's sideCostUsd, never its costUsd")
  await st().openSide('h1')
  answer(1.25, 0.25)
  ok(Math.abs(cur().sideCostUsd - 0.75) < 1e-9, "side: a fork whose total carries the parent's still adds only its turn's usage")

  // Gates hold no suggestions, so nothing can persist a rule or switch mode.
  const req = { type: 'permission-request', requestId: 'r', toolName: 'WebFetch', input: {}, permissionSuggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }
  ev(req)
  ok(side().pendingPermissions[0].permissionSuggestions === undefined && side().pendingPermissions[0].suppressAlwaysAllow === true, 'side gate: no suggestions, no always-allow')
  st().applyEvent('h1', req as any)
  ok(cur().pendingPermissions[0].permissionSuggestions?.length === 1, 'side gate: a main gate keeps its suggestions')
  await st().respondPermission({ requestId: 'r', behavior: 'allow', updatedInput: {} }, side().handleId)
  ok(!side().pendingPermissions.length && calls.some((c) => c.name === 'respondPermission' && c.args[0] === side().handleId), "side gate: answered on the side's own handle")
  const answers = calls.filter((c) => c.name === 'respondPermission').length
  await st().respondPermission({ requestId: 'r', behavior: 'allow', updatedInput: {} }, side().handleId)
  equal(calls.filter((c) => c.name === 'respondPermission').length, answers, 'gate: a second answer to an answered request never reaches the CLI')
  ev({ type: 'text-delta', text: 'z' })
  ok(side().messages.at(-1).text.endsWith('z'), 'side: events land in sideSessions')

  // Init: a diagnostic, never a stop.
  parent({ initTools: ['Read', 'Bash'], liveMcp: [{ name: 'clui-surface', status: 'connected' }] })
  await st().openSide('h1')
  const warn = mock.method(console, 'warn', () => {})
  ev({ type: 'session-init', sessionId: 'fork-1', model: 'm', permissionMode: 'default', tools: ['Read', 'Bash'], mcpServers: [{ name: 'clui-surface', status: 'pending' }], cwd: '/tmp/w' })
  ok(side().cacheCold === false && side().initTools.join() === 'Read,Bash', 'side init: same tools and servers is warm')
  ev({ type: 'session-init', sessionId: 'fork-1', model: 'm', permissionMode: 'default', tools: ['Read', 'Bash', 'Agent'], mcpServers: [{ name: 'clui-surface', status: 'connected' }], cwd: '/tmp/w' })
  ok(side().cacheCold === true && warn.mock.callCount() === 1 && !calls.some((c) => c.name === 'stopSession'), 'side init: an extra tool is cold, warned once, and the side keeps running')
  warn.mock.restore()
  ok(!calls.some((c) => c.name === 'setSessionModel'), "side init: the fork's id never reaches session-models")
  parent()
  await st().openSide('h1')
  ev({ type: 'session-init', sessionId: 'fork-2', model: 'm', permissionMode: 'default', tools: ['Read'], mcpServers: [], cwd: '/tmp/w' })
  ok(side().cacheCold === null, 'side init: no parent init to compare is null')
  equal(JSON.stringify(toolSurfaceDiff({ initTools: ['Read', 'Bash'], liveMcp: [{ name: 'a' }] }, { tools: ['Read', 'Agent'], mcpServers: [{ name: 'b' }] })), '["+Agent","-Bash","+b","-a"]', 'toolSurfaceDiff: tools and server names both ways')

  // Replace and end.
  parent()
  await st().openSide('h1')
  const first = side().handleId
  await st().openSide('h1')
  ok(sides().length === 1 && side().handleId !== first && calls.some((c) => c.name === 'stopSession' && c.args[0] === first), 'side: a second open stops the first and leaves one')
  const second = side().handleId
  await st().endSide('h1')
  st().applyEvent(second, { type: 'text-delta', text: 'late' } as any)
  ok(!sides().length && !st().sessions[second], 'side: events after endSide are dropped')

  // Lifetimes: the parent's close ends it, the parent's crash doesn't, its own exit keeps the transcript.
  parent()
  await st().openSide('h1')
  st().applyEvent('h1', { type: 'process-exit', code: 1 } as any)
  ok(sides().length === 1 && !calls.some((c) => c.name === 'stopSession'), "side: the parent's process exiting leaves the side running")
  const live = side().handleId
  await st().closeSession('h1')
  ok(!sides().length && calls.some((c) => c.name === 'stopSession' && c.args[0] === live), "side: closing the parent stops it")
  parent()
  await st().openSide('h1', 'q')
  ev({ type: 'process-exit', code: 1 })
  ok(sides().length === 1 && side().exited && side().messages[0].text.endsWith('\n\nq'), 'side: one that dies before init keeps its question')
  parent()
  await st().openSide('h1')
  ev({ type: 'session-init', sessionId: 'f', model: 'm', permissionMode: 'default', tools: [], mcpServers: [], cwd: '/tmp/w' })
  answer(0.01)
  ev({ type: 'process-exit', code: 0 })
  ok(sides().length === 1 && side().exited && side().messages.length === 1, 'side: one that exits after init keeps its slice and messages')

  // Refusals.
  for (const [over, why] of [[{ ephemeral: true }, 'quick'], [{ ephemeral: true, exited: true }, 'quick'], [{ sessionId: null }, 'no-first-message'], [{ exited: true }, 'stopped'], [{ exited: true, sessionId: null }, 'not-live'], [{ launchedDisabled: [HOOKS_TOKEN] }, 'hooks-off']] as const) {
    parent(over)
    equal(canFork(cur()), why, `canFork: ${why}`)
    const r = await st().openSide('h1', 'q')
    ok(!r.ok && r.reason === why && !calls.some((c) => c.name === 'startSide'), `side: ${why} refuses before main`)
  }
  parent()
  replies.startSide = () => ({ ok: false, reason: 'hooks-off' })
  const r = await st().openSide('h1')
  ok(!r.ok && r.reason === 'hooks-off' && !sides().length, "side: main's refusal maps through")
  parent({ modeChoice: 'inherit', permissionMode: 'acceptEdits' })
  await st().openSide('h1')
  equal((calls.find((c) => c.name === 'startSide')?.args[0] as any).permissionMode, 'acceptEdits', 'side: an inherited mode arrives concrete')
  parent({ modeChoice: 'default', modelMode: 'plan' })
  await st().openSide('h1')
  equal((calls.find((c) => c.name === 'startSide')?.args[0] as any).permissionMode, 'plan', "side: a model-entered plan mode is the mode in effect")
  delete replies.startSide
  delete replies.sendMessage
  useSession.setState({ sideSessions: {} })
}

// The side tab: it lives and dies with its thread, is never saved, evicted or reported, and lights when an answer
// lands out of sight.
{
  const sides = (): any[] => Object.values(st().sideSessions)
  const side = (): any => sides()[0]
  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  const diff = { id: 'diff', kind: 'diff', key: '', title: 'Claude changes', openedBy: 'user', openedAt: 1, lastViewedAt: 1 }
  const open = async (over: Record<string, unknown> = {}): Promise<void> => {
    reset({ sessionId: 'sess-1', busy: false, apiProvider: 'bedrock', initTools: [], sideCostUsd: 0, changes: [], paneOpen: false, surfaces: { order: ['diff'], active: 'diff', tabs: { diff }, browserLastViewedAt: {}, browserUnseen: {} }, ...over })
    useSession.setState({ sideSessions: {} })
    replies.startSide = () => ({ ok: true, handleId: 'sx' })
    replies.sendMessage = (_h: string, p: { text: string }) => ({ ok: true, packetId: 'p', text: p.text, joined: false })
    await st().openSide('h1')
  }
  const ev = (e: any): void => st().applyEvent('sx', e)
  const answer = (): void => {
    ev({ type: 'text-delta', text: 'kiwi' })
    ev({ type: 'result', sessionId: 'fork', isError: false, result: 'kiwi', totalCostUsd: 0.01, usage: { costUSD: 0.01, inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] } })
  }

  await open()
  ok(cur().surfaces.active === 'side' && cur().paneOpen && cur().surfaces.tabs.side.title === 'Side chat', 'side tab: opening the thread opens and shows its tab')
  const facts: any = paneFacts('h1')
  ok(facts.session === 'covered' && !facts.active && !facts.tabs.some((t: any) => t.kind === 'side'), 'side tab: surface_state reports covered and never lists it')
  ok(sideShown(st(), 'h1') && !surfacesSave(cur()).set.order.includes('side'), 'side tab: shown, and never saved')
  st().closeSurface('h1', 'side')
  await tick()
  ok(!sides().length && !cur().surfaces.tabs.side && calls.some((c) => c.name === 'stopSession' && c.args[0] === 'sx'), 'side tab: closing it ends the thread')
  await open()
  await st().endSide('h1')
  ok(!cur().surfaces.tabs.side && cur().surfaces.active === 'diff', 'side tab: ending the thread closes its tab')

  const file = (i: number): any => ({ id: `file:/w/${i}.ts`, kind: 'file', key: `/w/${i}.ts`, title: `${i}.ts`, openedBy: 'user', openedAt: 1, lastViewedAt: 10 + i })
  const tabs = [{ ...diff, id: 'side', kind: 'side', title: 'Side chat', lastViewedAt: 0 }, ...Array.from({ length: 23 }, (_, i) => file(i))]
  equal(evictionVictim({ order: tabs.map((t) => t.id), active: 'file:/w/5.ts', tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), browserLastViewedAt: {}, browserUnseen: {} }, 'file:/w/new.ts'), 'file:/w/0.ts', 'side tab: the cap never evicts it')

  const stop = watchAgentTabs()
  await open()
  ev({ type: 'session-ready', provider: 'bedrock' })
  st().activateSurface('h1', 'diff')
  await tick()
  ok(!cur().surfaces.tabs.side.unseen, 'side unseen: a Starting that settles with no question lights nothing')
  await st().sendSide('sx', 'q')
  answer()
  await tick()
  ok(cur().surfaces.tabs.side.unseen === true && unhanded(side()), 'side unseen: an answer landing behind another tab lights it, and it is unhanded')
  st().activateSurface('h1', 'side')
  await st().sendSide('sx', 'again')
  answer()
  await tick()
  ok(!cur().surfaces.tabs.side.unseen, 'side unseen: an answer landing on screen lights nothing')
  stop()

  const stops = (): number => calls.filter((c) => c.name === 'stopSession' && c.args[0] === 'sx').length
  const before = stops()
  st().closeSurface('h1', 'side')
  await tick()
  ok(JSON.stringify(st().sideConfirm) === '{"parent":"h1","reason":"close"}' && sides().length === 1 && !!cur().surfaces.tabs.side && stops() === before, 'side close: unhanded answers ask first and keep the thread and its tab')
  useSession.setState({ sideConfirm: null })

  // Hand back: the thread goes into the parent's draft as one chip beside what's there, and the side ends.
  const note = { kind: 'text', id: 'a1', name: 'notes.txt', text: 'n', bytes: 1, lines: 1 }
  useSession.setState((s) => ({ sessions: { ...s.sessions, h1: { ...s.sessions.h1, draftText: 'see this', draftAttachments: [note] } } }))
  st().addRef('h1', { kind: 'file', path: '/tmp/w/a.ts' })
  const thread = sideThreadText(sideTurns(side()), sideTools(side().initTools, 'bedrock'))
  const sentBefore = calls.filter((c) => c.name === 'sendMessage').length
  ok(st().handBackSide('h1'), 'hand back: succeeds')
  const [kept, chip] = cur().draftAttachments
  ok(kept === note && cur().draftText === 'see this' && cur().contextRefs.length === 1, "hand back: the draft's text, attachments and refs are untouched")
  ok(chip.origin === 'side' && chip.name === 'Side chat' && chip.text === thread && chip.bytes === new TextEncoder().encode(thread).length, 'hand back: one side chip carrying the thread text')
  equal(JSON.stringify({ ...chip.side, openedAt: 0 }), '{"openedAt":0,"answers":2,"sources":0}', 'hand back: its meta counts the completed answers and their evidence')
  ok(chip.side.openedAt > 0 && chip.text.includes('Question 1: q\n') && !chip.text.includes('read-only side chat'), "hand back: the fork's time rides the meta and the read-only line stays out")
  ok(!sides().length && !cur().surfaces.tabs.side && stops() === before + 1 && st().sideConfirm === null, 'hand back: the thread and its tab close without asking')
  ok(calls.filter((c) => c.name === 'sendMessage').length === sentBefore, 'hand back: nothing is sent')
  ok(cur().refAnnounce.includes('Side chat added to your message.'), 'hand back: announced in the composer')
  equal(JSON.stringify(toWireAttachment(chip)), JSON.stringify({ kind: 'text', name: 'Side chat', text: thread }), 'hand back: the wire carries the text only')
  ok(!st().handBackSide('h1'), 'hand back: nothing open is a no-op')

  await open()
  await st().sendSide('sx', 'long')
  ev({ type: 'text-delta', text: 'x'.repeat(MAX_TEXT_BYTES) })
  ev({ type: 'result', sessionId: 'fork', isError: false, result: 'x', totalCostUsd: 0.01, usage: { costUSD: 0.01, inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] } })
  ok(!st().handBackSide('h1') && sides().length === 1 && !cur().draftAttachments?.length, 'hand back: over the cap it refuses and keeps the side')
  ok(/^This side chat is too long to hand back: 257 KB, and the limit is 256 KB\. It stays open\.$/.test(st().notice?.message ?? '') && st().notice?.tone === 'warn', 'hand back: the refusal says how long and the limit')
  await st().endSide('h1')
  await open()
  answer()
  st().closeSurface('h1', 'side')
  await st().endSide('h1')
  ok(st().sideConfirm === null && !sides().length, 'side close: ending the thread drops a confirm left open for it')

  const starts = calls.filter((c) => c.name === 'startSide').length
  await Promise.all([st().openSide('h1'), st().openSide('h1')])
  ok(sides().length === 1 && calls.filter((c) => c.name === 'startSide').length === starts + 1, 'side open: two opens at once start one side')
  await st().endSide('h1')

  await open()
  ev({ type: 'session-ready', provider: 'bedrock' })
  equal(sidePhase(side()), 'idle', 'side phase: idle once ready')
  ev({ type: 'permission-request', requestId: 'r', toolName: 'WebFetch', displayName: 'WebFetch', input: {} })
  equal(sidePhase(side()), 'needs', 'side phase: a gate is needs')
  ok(sidePending(st(), 'h1')?.requestId === 'r', 'side pending: the parent sees its side gate')
  const status = sessionStatusOf(cur(), Date.now(), sidePending(st(), 'h1'))
  ok(status.kind === 'needs' && status.rest === 'Side chat, allow WebFetch', "side pending: the parent's sidebar line reads it")
  ev({ type: 'process-exit', code: 1 })
  equal(sidePhase(side()), 'ended', 'side phase: ended outranks a waiting gate')
  delete replies.startSide
  delete replies.sendMessage
  useSession.setState({ sideSessions: {} })
}

// A send on a stopped session offers Resume session, which resumes the same id and sends on the new handle.
// beginSession needs a DOM, so resumeSession is stubbed to what it leaves behind.
{
  const realResume = st().resumeSession
  const resumed: unknown[][] = []
  reset({ sessionId: 'sess-1', exited: true })
  useSession.setState({
    sessionGroups: [],
    resumeSession: async (...args) => {
      resumed.push(args)
      useSession.setState((s) => {
        const { h1: _dead, ...rest } = s.sessions
        return { sessions: { ...rest, h2: slice({ handleId: 'h2', sessionId: 'sess-1', busy: false }) }, activeHandleId: 'h2' }
      })
      return 'h2'
    }
  })
  replies.sendMessage = (_h: string, p: { text: string }) => ({ ok: true, packetId: 'p', text: p.text, joined: false })
  await st().sendMessage('keep me')
  ok(st().notice?.action && !st().notice?.action?.focus, 'stopped send: a clicked Send leaves focus alone')
  await st().sendMessage('keep me', undefined, { keyed: true })
  const n = st().notice
  ok(n?.message === 'This session has stopped.' && n.tone === 'warn' && n.action?.label === 'Resume session', 'stopped send: the notice offers Resume session')
  ok(n?.action?.focus === true, 'stopped send: Enter puts focus on Resume session')
  ok(!calls.some((c) => c.name === 'sendMessage'), 'stopped send: nothing reaches main')
  n!.action!.run()
  for (let i = 0; i < 20 && !calls.some((c) => c.name === 'sendMessage'); i++) await new Promise((r) => setTimeout(r, 0))
  ok(resumed.length === 1 && resumed[0][0] === '/tmp/w' && resumed[0][1] === 'sess-1', 'stopped send: Resume resumes the same id')
  equal(calls.find((c) => c.name === 'sendMessage')?.args[0], 'h2', 'stopped send: the draft goes to the new handle')
  reset({ sessionId: null, exited: true })
  await st().sendMessage('x')
  ok(st().notice?.message === 'This session has stopped.' && !st().notice?.action, 'stopped send: an unsaved session gets no Resume')
  useSession.setState({ resumeSession: realResume })
  delete replies.sendMessage
}

// An exit before init drops a fresh session's failed launch, but a resume keeps its slice and draft as stopped.
{
  reset({ model: null, sessionId: 'sess-1', draftText: 'keep me' })
  st().applyEvent('h1', { type: 'process-exit', code: 1 })
  ok(cur()?.exited === true && cur().draftText === 'keep me', 'pre-init exit: a resume stays, stopped, with its draft')
  reset({ model: null, sessionId: null, draftText: 'gone' })
  st().applyEvent('h1', { type: 'process-exit', code: 1 })
  ok(!cur(), 'pre-init exit: a fresh failed launch is dropped')
}

// A safety notice advises a mode switch only outside Interactive, where some safety denials can be approved.
{
  const d = (reason?: string): any => ({ toolName: 'Write', input: { file_path: '/c/.credentials.json' }, source: 'safety', ...(reason ? { reason } : {}) })
  const tokens = 'This would change Claude Code’s sign-in tokens'
  const one = noticeCopy('safety', [d(tokens)], true)
  equal(one.headline, '1 action stopped by a safety check', 'safety notice: the headline keeps its wording')
  equal(one.hint, `${tokens}.`, 'safety notice: one denial in Interactive shows its reason, closed with a period')
  ok(one.reasonInHint === true, 'safety notice: a reason in the hint is flagged so its row skips it')
  equal(noticeCopy('safety', [d('Blocked!')], true).hint, 'Blocked!', 'safety notice: a reason that already ends a sentence is kept as is')
  equal(noticeCopy('safety', [d(tokens), d('other')], true).hint, 'Claude Code blocks these in every permission mode.', 'safety notice: several in Interactive say no mode allows them')
  const bare = noticeCopy('safety', [d()], true)
  ok(bare.hint === 'Claude Code blocks this in every permission mode.' && !bare.reasonInHint, 'safety notice: one in Interactive with no reason')
  ok(!noticeCopy('safety', [d(tokens), d('other')], true).reasonInHint, 'safety notice: several keep their reasons in the rows')
  equal(noticeCopy('safety', [d(tokens)], false).hint, 'To approve it yourself, switch to Interactive, then ask Claude to try again. Some actions stay blocked in every mode.', 'safety notice: outside Interactive the switch advice hedges')
  equal(noticeCopy('safety', [d(), d()], false).headline, '2 actions stopped by a safety check', 'safety notice: the count headline')
  ok(!/Interactive/.test(noticeCopy('safety', [d(), d()], true).hint ?? ''), 'safety notice: never advises Interactive inside Interactive')
  equal(noticeCopy('classifier', [d()], false).hint, 'To approve it yourself, switch to Interactive, then ask Claude to try again.', 'classifier notice: outside Interactive it offers the switch')
  equal(noticeCopy('classifier', [d()], true).hint, 'Ask Claude to try again.', 'classifier notice: in Interactive a retry asks you, so no switch')
  ok(!noticeCopy('rule', [d()], false).hint, 'rule notice: still no hint')
  const u = (unchecked?: 'no_check_in_session' | 'no_verdict', code?: string): any => ({ toolName: 'Bash', input: {}, source: 'classifier', unchecked, code })
  equal(noticeCopy('unchecked', [u('no_check_in_session')], true).hint, "Adaptive mode's check isn't running in this session. Ask Claude to try again.", 'unchecked notice: in Interactive no switch')
  equal(noticeCopy('unchecked', [u('no_verdict')], true).hint, "Adaptive mode's check gave no answer, which isn't a judgment that it's unsafe. Ask Claude to try again.", 'unchecked notice: no verdict, in Interactive')
  equal(noticeCopy('unchecked', [u('no_verdict')], false).headline, "1 action not checked, so it didn't run", 'unchecked notice: one')
  equal(noticeCopy('unchecked', [u('no_verdict'), u()], false).headline, "2 actions not checked, so they didn't run", 'unchecked notice: several')
  equal(noticeCopy('unchecked', [u()], false).label, "Actions Adaptive mode couldn't check", 'unchecked notice: label')
  equal(noticeCopy('unchecked', [u('no_check_in_session')], false).hint, "Adaptive mode's check isn't running in this session. To approve it yourself, switch to Interactive, then ask Claude to try again.", 'unchecked notice: not running')
  equal(noticeCopy('unchecked', [u(undefined, 'auto_mode_no_check_in_session'), u(undefined, 'auto_mode_stop_no_check_in_session')], false).hint, "Adaptive mode's check isn't running in this session. To approve them yourself, switch to Interactive, then ask Claude to try again.", 'unchecked notice: not running, by code, plural')
  equal(noticeCopy('unchecked', [u(undefined, 'auto_mode_stop_no_verdict')], false).hint, "Adaptive mode's check gave no answer, which isn't a judgment that it's unsafe. Ask Claude to try again, or switch to Interactive to approve it yourself.", 'unchecked notice: no answer')
  equal(noticeCopy('unchecked', [u('no_verdict'), u(undefined, 'auto_mode_stop_no_result_for_calls')], false).hint, "Adaptive mode's check gave no answer, which isn't a judgment that they're unsafe. Ask Claude to try again, or switch to Interactive to approve them yourself.", 'unchecked notice: no answer, plural')
  equal(noticeCopy('unchecked', [u('no_verdict'), u('no_check_in_session')], false).hint, "This isn't a judgment that they're unsafe. To approve them yourself, switch to Interactive, then ask Claude to try again.", 'unchecked notice: mixed')
  equal(askedBecause('plan_ask_no_auto_mode_verdict'), "Plan Mode's automatic check gave no answer on this action. That isn't a judgment that it's unsafe.", 'gate: plan no-verdict reason')
  equal(askedBecause('org_ask_ceiling'), "Your organization's policy asks for approval on this tool.", 'gate: org ceiling reason')
  ok(askedBecause('auto_mode_stop_no_verdict') === undefined && askedBecause(undefined) === undefined, 'gate: other codes keep the CLI text')
  equal(askedBecause(undefined, true), "Adaptive mode's safety check isn't available right now, so Claude is asking you instead. That isn't a judgment that this action is unsafe.", 'gate: an unchecked ask says why')
  equal(askedBecause('org_ask_ceiling', true), "Your organization's policy asks for approval on this tool.", 'gate: coded copy wins over unchecked')
}

// The store fixes the turn's mode with its denials, so a later switch doesn't reword the notice.
{
  const turn = (over: Record<string, unknown>): void => {
    reset({ modelMode: null, ...over, messages: [{ id: 'a', role: 'assistant', text: 'x', thinking: '', tools: [], blocks: [] }] })
    st().applyEvent('h1', res({ denials: [{ toolName: 'Write', input: {}, source: 'safety' }] }))
  }
  turn({ modeChoice: 'default', permissionMode: 'default' })
  ok(cur().messages[0].denialsInInteractive === true, 'store: denials from an Interactive turn are marked')
  useSession.setState({ sessions: { h1: { ...cur(), modeChoice: 'dontAsk', permissionMode: 'dontAsk' } } })
  ok(cur().messages[0].denialsInInteractive === true, 'store: a later mode switch keeps the mark')
  turn({ modeChoice: 'dontAsk', permissionMode: 'dontAsk' })
  ok(!('denialsInInteractive' in cur().messages[0]), 'store: denials outside Interactive are unmarked')
  turn({ modeChoice: 'default', permissionMode: 'auto' })
  ok(!('denialsInInteractive' in cur().messages[0]), 'store: the reported mode outranks the pick')
}

// A Stop while a Bedrock credential_process hangs: "remote-cancel" reaches no bubble, error or side failure.
{
  reset({ busy: true, messages: [{ id: 'u', role: 'user', text: 'hi', thinking: '', tools: [], blocks: [] }] })
  const m = new EventMapper()
  m.markInterrupted()
  const evs = [
    { type: 'assistant', message: { id: 'm1', model: '<synthetic>', content: [{ type: 'text', text: 'remote-cancel' }] }, is_api_error_message: true, session_id: 's' },
    { type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'model_error', result: 'remote-cancel', session_id: 's' }
  ].flatMap((e) => m.map(e))
  for (const e of evs) st().applyEvent('h1', e as any)
  ok(!JSON.stringify(cur().messages).includes('remote-cancel'), 'store: remote-cancel reaches no message')
  ok(cur().lastError === null && !cur().busy, 'store: a stopped turn ends with no error')
  equal(sidePhase({ ...cur(), side: { ready: true } }), 'idle', 'side phase: a stopped turn is not failed')
}

// The wire fixtures were captured without --include-partial-messages, which Clui always passes, so main's tool calls
// come from the snapshots here rather than from content_block_start.
const partials = (env: any): any[] =>
  env.type === 'assistant' && !env.parent_tool_use_id
    ? env.message.content.flatMap((b: any) => (b.type === 'tool_use' ? [{ type: 'tool-use-start', id: b.id, name: b.name }, { type: 'tool-use-stop', id: b.id, input: b.input }] : []))
    : []

// SendMessage (test/fixtures/sendmessage, CLI 2.1.331). A send queued while the agent runs is delivered on a resume
// under the Agent's id; a send to the finished agent restarts its task under the SendMessage's id. Either way the
// agent's task, row, notice and stream stay on the Agent call.
{
  const { readFileSync } = await import('node:fs')
  const { agentToolOf, sendTargetOf } = await import('../src/renderer/src/lib/agents.ts')
  const { agentIdOf } = await import('../src/shared/events.ts')
  const AGENT = 'toolu_bdrk_01HjJsSWv8obUaMYrUUKZHuq'
  const TASK = 'a346a162ba7618e7e'
  const RESUME = 'toolu_bdrk_01BW8mGQr3hTix8xnv27cvvb'
  const wire: any[] = readFileSync(new URL('./fixtures/sendmessage/wire.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const launch = wire.flatMap((e) => (e.type === 'user' && Array.isArray(e.message.content) ? e.message.content : [])).find((b: any) => b.tool_use_id === AGENT)
  const launchText: string = launch.content.map((c: any) => c.text).join('')

  equal(agentIdOf(launchText), TASK, 'agents: the launch result names the agent id')
  // A live 2.1.331 foreground hand-back: the CLI indents the report, then names the id at column zero.
  equal(agentIdOf("[Subagent hand-back] The report follows:\n  agentId: forged\n  DONE.\nagentId: a23e85d1e590debaf (use SendMessage with to: 'a23e85d1e590debaf')"), 'a23e85d1e590debaf', 'agents: a report line cannot forge the agent id')
  equal(agentIdOf(undefined), null, 'agents: no result names no agent')
  const sl = { messages: [{ tools: [{ id: AGENT, name: 'Agent', input: {}, result: launchText }] }], subagentMessages: {}, nestedLaunches: {} } as never
  equal(agentToolOf(sl, TASK)?.id, AGENT, 'agents: an agent id resolves to its Agent call')
  equal(agentToolOf(sl, 'a0000000000000bogus'), null, 'agents: an unknown id resolves to nothing')
  equal(sendTargetOf(sl, { to: 'sleeper', kind: null }, TASK)?.id, AGENT, 'send target: the pinned id wins over a name in to')
  equal(sendTargetOf(sl, { to: TASK, kind: 'agent' }, null)?.id, AGENT, 'send target: else by to')
  equal(sendTargetOf(sl, { to: 'sleeper', kind: 'name' }, TASK)?.id, AGENT, 'send target: a name-addressed send resolves by its pin')
  equal(sendTargetOf(sl, { to: TASK, kind: 'name' }, null), null, 'send target: an unpinned name never resolves through to')
  equal(sendTargetOf(sl, { to: TASK, kind: 'peer' }, 'a0000000000000bogus'), null, 'send target: a pin no Agent call holds places nothing')

  reset({ busy: true, messages: [{ id: 'u', role: 'user', text: 'go', thinking: '', tools: [], blocks: [] }] })
  const m = new EventMapper()
  const run = (): string => agentRunState(cur(), { by: 'tool', id: AGENT }).state
  let resumedAt: string | undefined
  const between: string[] = []
  let watching = false
  let firstNotice: number | undefined
  for (const env of wire) {
    for (const e of [...partials(env), ...m.map(env)]) st().applyEvent('h1', e as any)
    if (env.subtype === 'task_started' && env.tool_use_id === RESUME) {
      resumedAt = cur().backgroundTasks[TASK]?.toolUseId
      watching = true
    }
    if (env.subtype === 'task_updated') watching = false
    if (watching) between.push(run())
    firstNotice ??= cur().messages.flatMap((x: any) => x.tools).find((t: any) => t.id === AGENT)?.notifiedAt
  }
  equal(resumedAt, AGENT, 'send replay: the resume task stays on the Agent call')
  ok(between.length > 0 && between.every((s) => s === 'background'), 'send replay: the Agent reads in background while resumed', JSON.stringify(between))
  equal(cur().backgroundTasks[TASK]?.toolUseId, AGENT, 'send replay: the task ends on the Agent call')
  equal(run(), 'done', 'send replay: the Agent reads done at the end')
  const tools = cur().messages.flatMap((x: any) => x.tools)
  ok(tools.filter((t: any) => t.name === 'SendMessage').length === 2 && tools.every((t: any) => t.name !== 'SendMessage' || t.notifiedAt === undefined), 'send replay: no SendMessage is stamped notified')
  ok(firstNotice !== undefined && tools.find((t: any) => t.id === AGENT)?.notifiedAt === firstNotice, 'send replay: the Agent keeps its first notice through both resumes', `${firstNotice}`)
  const coordinators = (): string[] => (cur().subagentMessages[AGENT] ?? []).filter((x: any) => x.kind === 'coordinator').map((x: any) => x.text)
  equal(JSON.stringify(coordinators()), JSON.stringify(['Also include the word BANANA in your reply.', 'Now reply with the word CHERRY.']), 'send replay: both sends sit in the agent stream, in send order')
  equal(cur().subagentMessages[RESUME], undefined, 'send replay: nothing streams under the SendMessage id')
  equal(tools.find((t: any) => t.id === AGENT)?.durationMs, 11961, 'send replay: the Agent call holds the running time over all three runs')
  equal(agentRunState(cur(), { by: 'tool', id: AGENT }).durationMs, 11961, 'send replay: the lingering task reads the total, not the last run')
  const pruned = agentRunState({ ...cur(), backgroundTasks: {} }, { by: 'tool', id: AGENT })
  ok(pruned.state === 'done' && pruned.durationMs === 11961, 'send replay: once the task is pruned the Agent reads done with the total', JSON.stringify(pruned))
  const unnoticed = { ...cur(), backgroundTasks: {}, messages: cur().messages.map((x: any) => ({ ...x, tools: x.tools.map((t: any) => (t.id === AGENT ? { ...t, durationMs: undefined } : t)) })) }
  const bare = agentRunState(unnoticed, { by: 'tool', id: AGENT })
  ok(bare.state === 'done' && bare.durationMs === undefined, 'send replay: a background launch never reads its launch ack as its run time', JSON.stringify(bare))

  const failed = '{"success":false,"message":"No agent named \'x\' is reachable."}'
  for (const e of [
    { type: 'tool-use-start', id: 'tu-fail', name: 'SendMessage' },
    { type: 'tool-use-stop', id: 'tu-fail', input: { to: TASK, message: 'lost', recipient_kind: 'agent' } },
    { type: 'tool-result', toolUseId: 'tu-fail', content: failed, isError: false }
  ]) st().applyEvent('h1', e as any)
  equal(coordinators().length, 2, 'send: a send that did not go through injects nothing')

  st().applyEvent('h1', { type: 'agent-usage', taskId: TASK, toolUseId: RESUME, toolUses: 9 })
  ok(cur().agentToolUses[AGENT] === 9 && cur().agentToolUses[RESUME] === undefined, 'agent-usage: a resumed run counts under its Agent call', JSON.stringify(cur().agentToolUses))
}

// Woken turns (test/fixtures/bg-wake-2.1.337.jsonl): a bg Agent, a bg Bash and a Monitor printing "one", "two" then
// exiting 3. The CLI drains woken turns FIFO: event "one", the Agent's end, event "two", the Bash end (a turn it
// opened and dropped, so no reply carries it), then the Monitor's end after it had already failed.
{
  const { readFileSync } = await import('node:fs')
  const wire: any[] = readFileSync(new URL('./fixtures/bg-wake-2.1.337.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  reset({ busy: true, messages: [{ id: 'u', role: 'user', text: 'arm', thinking: '', tools: [], blocks: [] }] })
  const m = new EventMapper()
  const results: any[] = []
  // Main's text as the deltas Clui would stream, so a woken turn's snapshot isn't taken for slash-command output.
  const deltas = (env: any): any[] =>
    env.type === 'assistant' && !env.parent_tool_use_id
      ? env.message.content.flatMap((b: any) => (b.type === 'text' ? [{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: b.text } } }] : []))
      : []
  for (const env of wire) {
    for (const e of [...partials(env), ...deltas(env).flatMap((d) => m.map(d)), ...m.map(env)]) {
      if (e.type === 'result') results.push(e)
      st().applyEvent('h1', e as any)
    }
  }
  equal(results.map((r) => r.wokenRunId ?? '-').join(), '-,-,0mxebvyyh-8fbb5953,-,0mxebvyxa-4f950030,0mxebvyxj-ec767b62', 'wake replay: the mapper carries each end turn\'s run')
  const MON = 'toolu_bdrk_01RaudAVe9dALpkDCdpYiUYr'
  const replies = cur().messages.filter((x: any) => x.role === 'assistant' && x.turnEnd)
  const woken = replies.map((x: any) => (x.wokenBy ?? []).map((t: any) => `${t.kind}:${t.status}`).join('+') || '-')
  equal(woken.join(), '-,monitor:running,agent:completed,monitor:running,command:completed+monitor:failed', "wake replay: each reply names what woke it, the user's own none, and the next reply carries a dropped turn's end")
  equal(wokenLine(replies[4].wokenBy).text, '2 background tasks ended, 1 failed', 'wake replay: the end turn names the failed monitor and the dropped bash end')
  const rec = cur().monitors[MON]
  const cost = (i: number): number => results[i].usage?.costUSD ?? 0
  equal(rec?.wakes, 2, 'wake replay: both events count as wakes')
  ok(Math.abs(rec.costUsd - (cost(1) + cost(3) + cost(5))) < 1e-9 && rec.costUsd > 0, 'wake replay: the monitor is billed both events and its end', `${rec.costUsd}`)
  equal(rec.sharedWakes, 0, 'wake replay: no other monitor shares them')
  equal(Object.keys(cur().endedRuns).length, 0, 'wake replay: every end turn consumed its run')
}

// Run ids: an event turn is shared by every monitor still owed a turn; an end turn finds its task results later.
{
  const call = (id: string): any => ({ id, name: 'Monitor', input: { description: id }, result: 'Monitor started' })
  const usage = { costUSD: 0.01, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] }
  const wake = (over: Record<string, unknown> = {}): void => {
    st().applyEvent('h1', { type: 'text-delta', text: 'saw it' })
    st().applyEvent('h1', res({ usage, fromTaskNotification: true, ...over }))
  }
  const caption = (): string => wokenLine(cur().messages.at(-1).wokenBy).text
  reset({ busy: false, messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [call('m1'), call('m2')], blocks: [], turnEnd: {} }] })
  st().applyEvent('h1', { type: 'bg-task-started', taskId: 't1', toolUseId: 'm1', description: 'tail', taskType: 'local_bash', runId: 'r1' })
  st().applyEvent('h1', { type: 'bg-task-started', taskId: 't2', toolUseId: 'm2', description: 'tail', taskType: 'local_bash', runId: 'r2' })
  st().applyEvent('h1', { type: 'bg-task-notification', taskId: 't1', status: 'completed', runId: 'r1' })
  wake()
  equal(caption(), 'Woken by one of 2 monitors', 'runs: an ended monitor whose end turn is queued can still have woken it')
  ok(cur().monitors.m1.sharedWakes === 1 && cur().monitors.m2.sharedWakes === 1, 'runs: and the wake is shared')
  wake()
  wake({ wokenRunId: 'r1' })
  equal(caption(), 'Monitor ended: m1', 'runs: the end turn found its entry two results after its task ended')
  ok(cur().monitors.m1.wakes === 2 && Math.abs(cur().monitors.m1.costUsd - 0.03) < 1e-9, 'runs: and is billed as no wake')
  wake()
  equal(caption(), 'Woken by monitor: m2', 'runs: once its end turn ran, an ended monitor is no candidate')
  const billed = cur().monitors.m2.wakes
  wake({ wokenRunId: 'gone' })
  equal(caption(), 'Woken by monitor: m2', 'runs: an end turn for a run nobody tracked keeps the guess')
  ok(cur().monitors.m2.wakes === billed, 'runs: and bills nothing')
  equal(cur().monitors.m2.wakes, 3, 'runs: and bills no monitor')
  reset({ endedRuns: { r: { kind: 'command', description: 'd', status: 'completed' } } })
  st().applyEvent('h1', { type: 'process-exit', code: 0 })
  equal(Object.keys(cur().endedRuns).length, 0, 'runs: an exit forgets the queued ends')
  reset({ busy: false, backgroundTasks: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`t${i}`, { taskId: `t${i}`, description: `d${i}`, taskType: 'local_bash', status: 'running', startMs: 0 }])) })
  for (let i = 0; i < 40; i++) st().applyEvent('h1', { type: 'bg-task-notification', taskId: `t${i}`, status: 'completed', runId: `r${i}` })
  const kept = Object.keys(cur().endedRuns)
  ok(kept.length === 32 && kept[0] === 'r8' && kept.at(-1) === 'r39', 'runs: unconsumed ends are capped, oldest out', kept.join())
}

// On disk (test/fixtures/sendmessage, CLI 2.1.331): a resume's notices carry the total running time, and the last one
// stands even when it names the SendMessage or no call. A subagent's message to main rebuilds from its origin.
{
  const { readTranscriptAtPath } = await import('../src/main/sessions/transcript.ts')
  const fx = (f: string): string => new URL(`./fixtures/sendmessage/${f}`, import.meta.url).pathname
  const main = await readTranscriptAtPath(fx('main.jsonl'))
  const agent = main.messages.flatMap((m) => m.tools).find((t) => t.name === 'Agent')
  ok(agent?.durationMs === 11961 && agent.notifiedAt !== undefined, 'send disk: the Agent reads the last notice\'s total', JSON.stringify([agent?.durationMs, agent?.notifiedAt]))
  const peer = await readTranscriptAtPath(fx('main-peer.jsonl'))
  const msg = peer.messages.find((m) => m.peer)
  ok(msg?.text === 'QUESTION-FROM-ASKER' && msg.peer?.senderTaskId === 'aa8200fd85ea70dc8' && msg.peer.name === 'general-purpose', 'peer disk: a subagent message rebuilds from its origin', JSON.stringify(msg))
  ok(!peer.messages.some((m) => m.text.includes('Another Claude session')), 'peer disk: the CLI wrapper shows nowhere')
}

// A subagent's message to main (live 2.1.331: origin carries senderTaskId, and name is the agent type) keeps its
// sender, which names it by its Agent call. A peer session reads by its @name.
{
  const { peerSenderOf } = await import('../src/renderer/src/lib/agents.ts')
  const launch = 'Async agent launched successfully.\nagentId: a7cbb5d9bf18f15cd (internal ID)'
  reset({ busy: false, messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [{ id: 'tu-asker', name: 'Agent', input: { description: 'asker', subagent_type: 'general-purpose' }, result: launch }], blocks: [] }] })
  st().applyEvent('h1', { type: 'peer-message', from: 'general-purpose', body: 'QUESTION-FROM-ASKER', senderTaskId: 'a7cbb5d9bf18f15cd', name: 'general-purpose' })
  const peer = cur().messages.at(-1).peer
  ok(peer?.senderTaskId === 'a7cbb5d9bf18f15cd' && peer.name === 'general-purpose' && !peer.pending, 'peer: a subagent message keeps its sender task', JSON.stringify(peer))
  equal(JSON.stringify(peerSenderOf(cur(), peer)), JSON.stringify({ label: 'asker', toolId: 'tu-asker' }), 'peer label: a placed subagent reads by its Agent call')
  equal(peerSenderOf(cur(), { ...peer, senderTaskId: 'a0000000000000bogus' }).label, 'general-purpose agent', 'peer label: an unplaced subagent reads by its type')
  equal(JSON.stringify(peerSenderOf(cur(), { from: 'a0000000000000bogus', senderTaskId: 'a0000000000000bogus' })), JSON.stringify({ label: 'Agent', toolId: null }), 'peer label: a subagent with no type reads Agent')
  equal(JSON.stringify(peerSenderOf(cur(), { from: 'other' })), JSON.stringify({ label: '@other', toolId: null }), 'peer label: a peer session keeps its @name')
}

// The compact point is min(model window, auto-compact window) less the 33K reserve; the ring and the suggestion share its stages.
{
  equal(compactPoint(1_000_000, 400_000), 367_000, 'compaction: Auto 400K on a 1M model')
  equal(compactPoint(200_000, 1_000_000), 167_000, 'compaction: a pin above the window is capped by it')
  equal(compactPoint(200_000, 'full'), 167_000, 'compaction: bare auto is the full window')
  equal(compactPoint(1_000_000, null), null, 'compaction: no claim while the probe is out')
  equal(suggestAt(367_000), 293_600, 'compaction: 80% on a large window')
  equal(suggestAt(100_000), 75_000, 'compaction: never under 25K of runway')
  equal(compactStage(293_000, 367_000), 'ok', 'compaction: below the offer')
  equal(compactStage(294_000, 367_000), 'suggest', 'compaction: offered')
  equal(compactStage(331_000, 367_000), 'last-call', 'compaction: inside the last-call band')
  const info = compactSuggestion(294_000, 367_000, null)
  ok(info?.tone === 'info' && info.compactTokens === 367_000 && info.runwayTokens === 73_000, 'compaction: first offer names C and the runway')
  equal(compactSuggestion(340_000, 367_000, 73_000)?.tone, 'warn', 'compaction: a dismissed offer re-arms once at last call')
  equal(compactSuggestion(340_000, 367_000, 30_000), null, 'compaction: a last-call dismissal silences it')
  equal(compactSuggestion(294_000, null, null), null, 'compaction: no compact point, no suggestion')
}

// /context's total is the auto-compact window, so its card takes the ring's stages from total less the reserve.
{
  const card = (used: string, total: string, pct: number): string => contextFillTone(used, total, pct)
  equal(parseTokens('16.9k'), 16_900, 'context card: a k label')
  equal(parseTokens('1m'), 1_000_000, 'context card: an m label')
  equal(parseTokens('lots'), null, 'context card: not a label')
  equal(card('14.6k', '250k', 6), 'bg-ok', 'context card: low fill is ok')
  equal(card('175k', '250k', 70), 'bg-warn', 'context card: past suggestAt(217K) warns at 70%')
  equal(card('200k', '250k', 80), 'bg-err', 'context card: inside the last-call band is red')
  equal(contextFillTone(undefined, '1m', 85), 'bg-warn', 'context card: a missing label keeps the percent ramp')
}

// The bar and the usage popover show one total: the session's own spend plus its side chats'.
{
  equal(sessionCost(null), null, 'cost: no session, no figure')
  equal(sessionCost({ costUsd: null, sideCostUsd: 0 }), null, 'cost: nothing reported yet')
  equal(sessionCost({ costUsd: 0.5, sideCostUsd: 0 }), 0.5, 'cost: the main spend alone')
  equal(sessionCost({ costUsd: null, sideCostUsd: 0.25 }), 0.25, 'cost: a side chat spent before the main reported')
  equal(sessionCost({ costUsd: 0.5, sideCostUsd: 0.25 }), 0.75, 'cost: main and side add')
}

// A get_usage answer raises the bar's figure to its total and never lowers it.
{
  const usage = (total: number): any => ({ ok: true, session: { total_cost_usd: total, total_api_duration_ms: 0, total_duration_ms: 0, total_lines_added: 0, total_lines_removed: 0, model_usage: {} } })
  const read = async (costUsd: number | null, reply: any): Promise<unknown> => {
    reset({ costUsd, sideCostUsd: 0 })
    replies.getUsage = () => reply
    const r = await useSession.getState().readUsage('h1')
    return [r && (r as any).total_cost_usd, useSession.getState().sessions.h1.costUsd]
  }
  equal(JSON.stringify(await read(null, usage(0.4))), '[0.4,0.4]', 'usage: an answer seeds an unreported cost')
  equal(JSON.stringify(await read(0.3, usage(0.4))), '[0.4,0.4]', 'usage: a higher total raises the bar')
  equal(JSON.stringify(await read(0.5, usage(0.4))), '[0.4,0.5]', 'usage: a lower total leaves the bar alone')
  equal(JSON.stringify(await read(0.5, { ok: false })), '[null,0.5]', 'usage: a failed read returns null and leaves the bar alone')
  delete replies.getUsage
  reset({ sideCostUsd: 0 })
  useSession.getState().applyEvent('h1', { type: 'session-ready', usageDetails: true })
  ok(useSession.getState().sessions.h1.usageDetails === true, 'usage: the ACK enables the details')
  useSession.getState().applyEvent('h1', { type: 'session-ready' })
  ok(useSession.getState().sessions.h1.usageDetails === false, "usage: a respawn whose CLI lacks get_usage turns them off")
}

// A model row reads as the picker names the model, from its canonical name or (after a resume) its id, and mentions
// thinking only when there was some.
{
  const m = { inputTokens: 1200, outputTokens: 3400, cacheReadInputTokens: 250_000, cacheCreationInputTokens: 21_500, thinkingTokens: 0, costUSD: 1.234 }
  const [canon] = modelUsageRows({ 'us.anthropic.claude-haiku-4-5-20251001-v1:0': { ...m, canonicalModel: 'claude-haiku-4-5' } }, [])
  equal(JSON.stringify(canon), JSON.stringify({ id: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', name: 'Haiku 4.5', detail: '1.2K input, 3.4K output, 250K cache read, 21.5K cache write ($1.23)', noReplies: false }), 'usage: picker name, no thinking')
  const [resumed] = modelUsageRows({ 'us.anthropic.claude-haiku-4-5-20251001-v1:0': { ...m, thinkingTokens: 900 } }, [])
  equal(resumed.name, 'Haiku 4.5', 'usage: a resumed row, with no canonical name, still reads as the picker names it')
  equal(resumed.detail, '1.2K input, 3.4K output, 250K cache read, 21.5K cache write, 900 thinking ($1.23)', 'usage: thinking listed when nonzero')
  equal(modelUsageRows({ 'some-new-model': m }, [])[0].name, 'some-new-model', 'usage: an unknown model keeps its id')
  const both = modelUsageRows({ a: { ...m, canonicalModel: 'claude-sonnet-4-5[1m]' }, b: { ...m, canonicalModel: 'claude-sonnet-4-5' } }, []).map((r) => r.name)
  ok(both[0] !== both[1] && both.every((n) => n.startsWith('Sonnet 4.5 ')), `usage: two variants of one model gain their context size (${both})`)
}

// A row no reply in this session came from is tagged and sorts after the answered ones; before any reply nothing is.
{
  const m = { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, costUSD: 0.01 }
  const usage = {
    'us.anthropic.claude-sonnet-5[1m]': { ...m, costUSD: 0.18 },
    'us.anthropic.claude-haiku-5-5': { ...m, canonicalModel: 'claude-haiku-5-5' },
    'global.anthropic.claude-opus-5-v1:0': m
  }
  const rows = modelUsageRows(usage, ['claude-haiku-5-5', 'claude-opus-5'])
  equal(rows.map((r) => `${r.name}:${r.noReplies}`).join(), 'Haiku 5.5:false,Opus 5:false,Sonnet 5:true', 'usage: the unanswered row is tagged and last')
  equal(modelUsageRows(usage, []).map((r) => `${r.name}:${r.noReplies}`).join(), 'Sonnet 5:false,Haiku 5.5:false,Opus 5:false', 'usage: no replies seen tags nothing and keeps the order')
}

// The model of each reply, main thread or subagent, is recorded from its first envelope; a reopened session records none.
{
  reset()
  const mapper = new EventMapper()
  const feed = (env: unknown): void => mapper.map(env).forEach((e) => st().applyEvent('h1', e))
  feed({ type: 'assistant', message: { id: 'm1', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }] } })
  equal(cur().repliedModels.join(), 'claude-haiku-5-5', 'replied: a main reply records its model at its first envelope')
  feed({ type: 'assistant', parent_tool_use_id: 'tu1', message: { id: 'm2', model: 'us.anthropic.claude-opus-5[1m]', role: 'assistant', content: [{ type: 'text', text: 'sub' }] } })
  feed({ type: 'assistant', message: { id: 'm3', model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: 'again' }] } })
  equal(cur().repliedModels.join(), 'claude-haiku-5-5,claude-opus-5', 'replied: a subagent reply records its model, normalized, once')
  feed({ type: 'assistant', message: { id: 'm4', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'remote-cancel' }] }, is_api_error_message: true })
  equal(cur().repliedModels.join(), 'claude-haiku-5-5,claude-opus-5', "replied: the CLI's synthetic error message is no reply")
  reset({ resumed: true })
  feed({ type: 'assistant', message: { id: 'm5', model: 'claude-sonnet-5', role: 'assistant', content: [{ type: 'text', text: 'hi' }] } })
  equal(cur().repliedModels.length, 0, "replied: a reopened session's usage spans replies Clui never saw, so it records none")
}

// Auto at any point in the session stays known after the mode moves on.
{
  const init = { type: 'session-init', sessionId: 'sess-1', model: 'm', permissionMode: 'auto', tools: [], mcpServers: [], cwd: '/tmp/w' } as const
  reset()
  st().applyEvent('h1', init)
  st().applyEvent('h1', { ...init, permissionMode: 'default' })
  ok(cur().ranAuto, 'ranAuto: an init in auto sticks past a later mode')
  reset()
  st().applyEvent('h1', { type: 'permission-mode-changed', mode: 'auto' })
  ok(cur().ranAuto, 'ranAuto: a reported switch into auto counts')
  reset({ modeChoice: 'default', permissionMode: 'default' })
  replies.setPermissionMode = () => ({ ok: false })
  await st().setPermissionMode('auto')
  ok(!cur().ranAuto, 'ranAuto: a refused switch to auto never ran it')
  replies.setPermissionMode = () => ({ ok: true })
  await st().setPermissionMode('auto')
  ok(cur().ranAuto, 'ranAuto: an accepted live switch to auto counts')
  delete replies.setPermissionMode
}

// A corrupt ~/.claude.json: one error strip with the restore action, never the in-chat error, then the restore run's outcome.
{
  const path = '/tmp/cfg/.claude.json'
  const fault = { type: 'config-corrupt', path, backup: true } as const
  const launch = { cwd: '/tmp/w', permissionMode: 'default' as const }
  reset({ model: null, sessionId: null, lastError: null, launch })
  st().applyEvent('h1', fault)
  const first = st().notice
  ok(first?.tone === 'error' && first.config === true && first.action?.label === 'Restore from backup and retry' && cur().lastError === null, 'config: a fresh launch gets the strip with the restore action')
  ok(first?.action?.focus === false, 'config: a launch with no keypress behind it leaves focus where it is')
  ok(first?.message.startsWith(`Claude's config file at ${path} is corrupted, so sessions can't start. Claude keeps a backup.`), 'config: the strip states the fault and that a backup exists')
  st().applyEvent('h1', { type: 'process-exit', code: 1 })
  ok(!st().sessions.h1 && st().notice === first, 'config: the dropped fresh slice leaves the strip up')
  useSession.setState({ sessions: { h1: slice({ model: null, sessionId: 'sess-2', launch: { cwd: '/tmp/w', resumeSessionId: 'sess-2' } }) } })
  st().applyEvent('h1', fault)
  ok(st().notice === first && cur().lastError === null, 'config: a second failing launch neither stacks nor reports in-chat')

  reset({ model: null, sessionId: 'sess-1', lastError: null, launch: { cwd: '/tmp/w', resumeSessionId: 'sess-1' } })
  st().applyEvent('h1', { ...fault, backup: false })
  ok(!st().notice?.action && st().notice?.message.includes('No backup of it was found. Move the file aside or repair it, then start a new session.'), 'config: with no backup there is nothing to restore')

  // The click relaunches the same way with the restore asked for, under a restoring status.
  replies.getSettings = () => ({ values: { permissionMode: 'default', model: 'm', effort: 'high', quickPermissionMode: 'default' } })
  replies.listModels = () => ({ ids: [] })
  replies.startSession = () => ({ handleId: 'h9', browser: false, surfaces: { status: 'none' }, disabled: [], autoCompactWindow: 'auto' })
  reset({ model: null, sessionId: null, launch })
  st().applyEvent('h1', fault)
  // Focus parked on New session moves to the relaunched composer; focus the user moved stays put.
  const focused: string[] = []
  const node = (name: string): any => ({ name, focus: () => focused.push(name), closest: () => null, matches: (sel: string) => sel === '[data-new-session]' && name === 'new' })
  const parked = node('new')
  const dom: any = { body: node('body'), activeElement: parked, querySelectorAll: (sel: string) => (sel === '[data-composer-input]' ? [node('composer')] : [parked]) }
  ;(globalThis as any).document = dom
  ;(globalThis as any).requestAnimationFrame = (f: () => void) => f()
  st().notice!.action!.run()
  ok(st().notice?.untilInit === true && st().notice?.tone === 'info' && st().notice?.message === `Restoring ${path} from its backup…`, 'config: the click shows the restoring status')
  await new Promise((r) => setTimeout(r, 0))
  const asked = calls.find((c) => c.name === 'startSession')?.args[0] as any
  ok(asked?.restoreConfig === true && asked.cwd === '/tmp/w' && !('restoring' in asked), 'config: the relaunch asks main to restore, once')
  ok(focused.join() === 'composer', 'config: focus parked on New session moves to the relaunched composer')
  reset({ model: null, sessionId: null, launch })
  st().applyEvent('h1', fault)
  focused.length = 0
  dom.activeElement = node('elsewhere')
  st().notice!.action!.run()
  await new Promise((r) => setTimeout(r, 0))
  ok(focused.length === 0, 'config: focus the user moved during the relaunch stays put')
  delete (globalThis as any).document
  delete (globalThis as any).requestAnimationFrame
  delete replies.getSettings
  delete replies.listModels
  delete replies.startSession

  const restoring = { ...launch, restoring: path }
  reset({ model: null, sessionId: null, launch: restoring })
  useSession.setState({ notice: { message: 'Restoring…', tone: 'info', untilInit: true, config: true } })
  st().applyEvent('h1', { type: 'session-ready' })
  ok(st().notice === null && cur().statusAnnounce.startsWith(`Restored ${path} from its backup.`) && cur().launch === null, 'config: the handshake clears the status and announces the restore')

  reset({ model: null, sessionId: null, launch: restoring })
  useSession.setState({ notice: { message: 'Restoring…', tone: 'info', untilInit: true, config: true } })
  st().applyEvent('h1', fault)
  ok(st().notice?.tone === 'error' && !st().notice?.action && st().notice?.message.startsWith(`Restoring from the backup didn't fix ${path}, so sessions still can't start.`), 'config: a restore run that reports it again offers no retry')

  reset({ model: null, sessionId: null, launch: restoring })
  useSession.setState({ notice: { message: 'Restoring…', tone: 'info', untilInit: true, config: true } })
  st().applyEvent('h1', { type: 'process-exit', code: 1 })
  ok(st().notice?.tone === 'error' && st().notice?.message.startsWith("Restoring from the backup didn't fix"), 'config: a restore run that dies before its handshake failed too')
}

// A CLI warning note keeps its level and remedy; a hook note gains neither.
{
  reset({ busy: false })
  st().applyEvent('h1', { type: 'cli-message', blocked: false, text: 'Optional API features are off after a refused request. A new session turns them back on.', level: 'warning', remedy: 'new-session' })
  st().applyEvent('h1', { type: 'cli-message', blocked: false, source: 'Stop', text: 'hi' })
  const [warn, hook] = cur().messages[0].hookNotes
  ok(warn.level === 'warning' && warn.remedy === 'new-session' && !warn.event, 'cli-message: a warning note carries level and remedy')
  ok(!('level' in hook) && !('remedy' in hook), 'cli-message: a hook note carries no level')
}

// MCP sign-in: one state per server, confirmed only by the CLI's own status.
{
  const heard = (): string => cur().statusAnnounce.replace(/\u200b/g, '')
  const line = (server: string): string => mcpAuthCopy(cur().mcpAuth[server]).join(server)
  const tool = (id: string): any => ({ id, name: 'mcp__srv__echo', input: {} })
  reset({ statusAnnounce: '', messages: [{ id: 'a', role: 'assistant', text: '', thinking: '', tools: [tool('t1'), tool('t2')], blocks: [] }] })
  const fail = (id: string): void =>
    st().applyEvent('h1', { type: 'tool-result', toolUseId: id, content: 'MCP server "srv" needs you to sign in again (run /mcp to re-authenticate)', isError: true, needsAuth: { server: 'srv', only: true } })
  fail('t1')
  equal(cur().messages[0].tools[0].needsAuth?.server, 'srv', 'mcp auth: the failed call names its server')
  equal(line('srv'), 'MCP server "srv" needs you to sign in again.', 'mcp auth: an unasked server reads as needing sign-in')

  replies.mcpSignIn = () => ({ ok: true, opened: true })
  await st().mcpSignIn('h1', 'srv')
  equal(cur().mcpAuth.srv.state, 'waiting', 'mcp auth: an opened link waits on the browser')
  equal(heard(), 'Opened sign-in for srv in your browser.', 'mcp auth: and says so')
  equal(line('srv'), 'Finish signing in to srv in your browser.', 'mcp auth: waiting copy')

  st().applyEvent('h1', { type: 'mcp-servers', servers: [{ name: 'srv', status: 'needs-auth' }] })
  equal(cur().mcpAuth.srv.state, 'waiting', 'mcp auth: needs-auth from the poll keeps waiting')
  st().applyEvent('h1', { type: 'mcp-servers', servers: [{ name: 'srv', status: 'connected' }] })
  equal(cur().mcpAuth.srv.state, 'signed-in', 'mcp auth: connected is signed in')
  equal(cur().liveMcp[0].status, 'connected', 'mcp auth: the poll updates the live MCP list')
  equal(heard(), 'Signed in to srv.', 'mcp auth: and announces it')

  fail('t2')
  equal(cur().mcpAuth.srv, undefined, 'mcp auth: a fresh failure needs signing in again')

  replies.mcpSignIn = () => ({ ok: false, error: 'Server not found: srv' })
  await st().mcpSignIn('h1', 'srv')
  equal(line('srv'), "Couldn't start sign-in for srv. Server not found: srv.", 'mcp auth: the CLI error closes as a sentence')
  equal(heard(), line('srv'), 'mcp auth: and announces the error line')

  replies.mcpSignIn = () => ({ ok: false, badUrl: true })
  await st().mcpSignIn('h1', 'srv')
  equal(line('srv'), "Clui didn't open the sign-in link for srv because it isn't a web address.", 'mcp auth: a non-web link is not opened')

  replies.mcpSignIn = () => ({ ok: true, opened: false })
  await st().mcpSignIn('h1', 'srv')
  equal(cur().mcpAuth.srv.state, 'confirming', 'mcp auth: no browser step goes straight to confirming')
  equal(line('srv'), 'Connecting to srv.', 'mcp auth: confirming copy')
  st().applyEvent('h1', { type: 'mcp-auth-expired', server: 'srv' })
  equal(cur().mcpAuth.srv, undefined, 'mcp auth: an expired sign-in starts over')
  equal(line('srv'), 'MCP server "srv" needs you to sign in again.', 'mcp auth: and reads as needing sign-in')

  let release = (): void => {}
  replies.mcpSignIn = () => new Promise((r) => (release = () => r({ ok: true, opened: true })))
  const first = st().mcpSignIn('h1', 'srv')
  ok(cur().mcpAuth.srv.busy, 'mcp auth: a request in flight marks the control busy')
  calls.length = 0
  await st().mcpSignIn('h1', 'srv')
  equal(calls.length, 0, 'mcp auth: a busy control ignores clicks')
  st().applyEvent('h1', { type: 'mcp-servers', servers: [{ name: 'srv', status: 'connected' }] })
  release()
  await first
  equal(cur().mcpAuth.srv.state, 'signed-in', 'mcp auth: a late reply never undoes a confirmed sign-in')
  delete replies.mcpSignIn
}

// A server that needs sign-in at launch gets one note, however often the CLI inits.
{
  const init = (status: string): void =>
    st().applyEvent('h1', { type: 'session-init', sessionId: 'sess-1', model: 'm', permissionMode: 'default', tools: [], mcpServers: [{ name: 'srv', status }, { name: 'ok', status: 'connected' }], cwd: '/tmp/w' })
  reset({ busy: true, messages: [{ id: 'u', role: 'user', text: 'hi', thinking: '', tools: [], blocks: [] }] })
  init('needs-auth')
  init('needs-auth')
  const notes = cur().messages.flatMap((m) => m.hookNotes ?? [])
  equal(notes.length, 1, 'launch auth: one note for the server, none for a connected one')
  ok(notes[0].remedy === 'mcp-sign-in' && notes[0].server === 'srv' && notes[0].count === 1 && notes[0].level === 'warning', 'launch auth: a re-init neither repeats nor bumps it')
  equal(notes[0].text, 'MCP server "srv" needs you to sign in before Claude can use it.', 'launch auth: the copy says nothing failed')
  ok(cur().messages.length === 1 && cur().messages[0].hookNotes?.length === 1, 'launch auth: mid-turn, the note hangs under the prompt')
  equal(mcpAuthCopy({ state: 'signed-in' }, true).join('srv'), 'Signed in to srv.', 'launch auth: signed in claims no retry')

  reset({ messages: [], side: { parent: 'p' } })
  init('needs-auth')
  equal(cur().messages.length, 0, 'launch auth: a side chat gets no note')
}

// A process that ends leaves no peer placeholder pending.
for (const end of [{ type: 'process-exit', code: 1 }, { type: 'process-replaced', midTurn: false }] as const) {
  reset({ busy: true, messages: [] })
  st().applyEvent('h1', { type: 'peer-message', from: 'a', body: 'kept' })
  st().applyEvent('h1', { type: 'peer-pending' })
  st().applyEvent('h1', end as never)
  equal(cur().messages.filter((m) => m.role === 'peer').map((m) => m.text).join(','), 'kept', `peer: ${end.type} drops the pending placeholder and keeps a delivered message`)
}

// Fallback is state: a turn's model-fallback sets it, a reply from the chosen model clears it, a failed turn keeps it.
// The transcript notes it once per slice, before the reply, and never in a side chat.
{
  const opus = 'us.anthropic.claude-opus-5-6'
  const fb = { type: 'model-fallback', model: 'claude-haiku-4-5-20251001', original: opus, trigger: 'permission_denied' } as const
  const end = (over: Record<string, unknown> = {}): any => ({ type: 'result', sessionId: 's', isError: false, result: 'ok', messageId: 'm', ...over })
  const notes = (): number => cur().messages.flatMap((m: any) => m.blocks).filter((b: any) => b.kind === 'fallback').length
  reset({ modelChoice: opus, effortChoice: 'high', fallback: null, fallbackNoted: false })
  st().applyEvent('h1', fb)
  equal(JSON.stringify(cur().fallback), JSON.stringify({ model: fb.model, original: opus, trigger: fb.trigger, chosen: opus }), 'fallback: set by the turn that reports it')
  equal(cur().messages.at(-1).blocks[0].text, "Opus 5.6 isn't available to your account, so Haiku 4.5 is answering. Each new turn tries Opus 5.6 first. Its context window is 200K tokens, down from 1M.", 'fallback: the note leads the turn in Clui words')
  st().applyEvent('h1', end({ fellBack: true }))
  ok(!!cur().fallback, 'fallback: a turn the fallback answered keeps it')
  const kept = cur().fallback
  st().applyEvent('h1', fb)
  ok(cur().fallback === kept && notes() === 1, 'fallback: a repeat is neither news nor a second note')
  st().applyEvent('h1', end({ isError: true }))
  ok(!!cur().fallback, 'fallback: a failed turn keeps it')
  st().applyEvent('h1', end({ messageId: undefined, localCommand: true }))
  ok(!!cur().fallback, 'fallback: a local command ran no model, so it keeps it')
  st().applyEvent('h1', end())
  ok(cur().fallback === null, 'fallback: a reply from the chosen model clears it')
  equal(fallbackNote({ model: 'claude-opus-5-5', original: '', trigger: 'overloaded', chosen: opus }, 'max'), 'Opus 5.5 is answering instead of Opus 5.6. Each new turn tries Opus 5.6 first.', 'fallback: an unknown trigger gets the neutral copy, same window, same effort')
  ok(fallbackNote({ model: 'claude-sonnet-4-5', original: 'us.anthropic.claude-sonnet-5', trigger: 'permission_denied', chosen: '' }, 'xhigh').endsWith('down from 1M. It runs at High effort.'), 'fallback: a clamped effort is named')
  useSession.setState({ sessions: {}, sideSessions: { h1: slice({ modelChoice: opus, side: { parent: 'p' }, fallback: null, fallbackNoted: false }) } })
  st().applyEvent('h1', fb)
  const side = useSession.getState().sideSessions.h1
  ok(!!side.fallback && !side.messages.length, 'fallback: a side chat follows the state and adds no row')
  useSession.setState({ sideSessions: {} })
}

// Attention outcome: the request stays mounted while main delivers it, and only main's outcome takes it down.
{
  const KINDS = {
    permission: { channel: 'respondPermission', ev: { type: 'permission-request', requestId: 'q', toolName: 'Bash', input: {} }, send: () => st().respondPermission({ requestId: 'q', behavior: 'allow', updatedInput: {} }) },
    elicitation: { channel: 'respondElicitation', ev: { type: 'elicitation-request', requestId: 'q', request: { serverName: 's', message: 'm', mode: 'url', url: 'https://example.com' } }, send: () => st().respondElicitation('q', { action: 'accept' }) },
    site: { channel: 'browserSiteVerdict', ev: { type: 'browser-event', event: { type: 'site-request', requestId: 'q', site: 'a.example', cause: 'agent', from: null, tab: 1 } }, send: () => st().respondPermission({ requestId: 'q', behavior: 'allow', updatedInput: {} }) },
    login: { channel: 'browserLoginVerdict', ev: { type: 'browser-event', event: { type: 'login-request', requestId: 'q', request: { kind: 'save', site: 'a.example' }, tab: 1 } }, send: () => st().respondBrowserLogin('q', { action: 'save', username: 'u', password: 'p' }) }
  } as const
  const raise = (k: keyof typeof KINDS): void => {
    const e = KINDS[k].ev as any
    if (e.type === 'browser-event') st().applyBrowserEvent('h1', e.event)
    else st().applyEvent('h1', e)
  }
  const pending = (): any[] => cur().pendingPermissions
  const sent = (channel: string): number => calls.filter((c) => c.name === channel).length
  for (const k of Object.keys(KINDS) as (keyof typeof KINDS)[]) {
    const { channel, send } = KINDS[k]
    const saved = replies[channel]
    for (const outcome of ['accepted', 'gone', 'failed'] as const) {
      reset({ exited: false })
      raise(k)
      let land!: () => void
      replies[channel] = () => new Promise((r) => (land = () => r({ requestId: 'q', outcome })))
      const first = send()
      await new Promise((r) => setTimeout(r, 0))
      ok(pending()[0]?.submitting === true, `outcome ${k}: the request stays mounted as submitting`)
      equal(await send(), null, `outcome ${k}: a second answer while submitting is dropped`)
      equal(sent(channel), 1, `outcome ${k}: the dropped answer reaches no IPC`)
      land()
      equal(await first, outcome, `outcome ${k}: the store returns main's ${outcome}`)
      if (outcome === 'failed') {
        const p = pending()[0]
        ok(p?.requestId === 'q' && !p.submitting && p.failed === 1 && pending().length === 1, `outcome ${k}: failed keeps the same request, answerable, once`)
        replies[channel] = () => ({ requestId: 'q', outcome: 'failed' })
        await send()
        equal(pending()[0]?.failed, 2, `outcome ${k}: a second failure counts again`)
      } else equal(pending().length, 0, `outcome ${k}: ${outcome} takes the request down`)
    }
    replies[channel] = saved
  }

  // A rejected invoke never reached the owner, so it reads as failed and the Gate stays.
  reset()
  raise('permission')
  replies.respondPermission = () => Promise.reject(new Error('ipc'))
  equal(await KINDS.permission.send(), 'failed', 'outcome: a rejected invoke is failed')
  equal(pending()[0]?.failed, 1, 'outcome: a rejected invoke keeps the request')
  replies.respondPermission = (_h, v) => landed(v.requestId)

  // The process exits mid-answer: ended handling clears the Gate, and the late gone puts nothing back or says anything.
  for (const k of ['permission', 'site'] as const) {
    reset({ exited: false })
    useSession.setState({ gateNotice: '', browserAnnounce: '' })
    raise(k)
    let land!: () => void
    const { channel } = KINDS[k]
    replies[channel] = () => new Promise((r) => (land = () => r({ requestId: 'q', outcome: 'gone' })))
    const answer = KINDS[k].send()
    await new Promise((r) => setTimeout(r, 0))
    st().applyEvent('h1', { type: 'process-exit', code: 0 } as any)
    equal(pending().length, 0, `exit ${k}: the ended session's Gate is gone`)
    land()
    equal(await answer, 'gone', `exit ${k}: the late outcome is gone`)
    ok(pending().length === 0 && st().gateNotice === '', `exit ${k}: nothing comes back and nothing new is said`)
    replies[channel] = channel === 'respondPermission' ? (_h, v) => landed(v.requestId) : (_h, id) => landed(id)
  }

  // A browser ask that vanished while its CLI runs says so once, in the Gate's own region; a CLI gone says nothing.
  for (const [k, said] of [['site', true], ['login', true], ['permission', false]] as const) {
    reset({ exited: false })
    useSession.setState({ gateNotice: '', browserAnnounce: '' })
    raise(k)
    const { channel } = KINDS[k]
    const saved = replies[channel]
    replies[channel] = () => ({ requestId: 'q', outcome: 'gone' })
    await KINDS[k].send()
    equal(st().gateNotice.replace(/\u200b/g, ''), said ? 'That request was withdrawn.' : '', `vanished ${k}: ${said ? 'one polite line' : 'no line'}`)
    equal(st().browserAnnounce, '', `vanished ${k}: the browser pane doesn't say it too`)
    if (said) {
      const first = st().gateNotice
      raise(k)
      await KINDS[k].send()
      ok(st().gateNotice !== first && st().gateNotice.replace(/\u200b/g, '') === 'That request was withdrawn.', `vanished ${k}: a repeat still changes the region, so it speaks`)
    }
    replies[channel] = saved
  }
}

// A Gate's "Allow & switch" lands after its answer, so it names its session instead of whichever is active by then.
reset()
useSession.setState((s) => ({ sessions: { ...s.sessions, h2: { ...s.sessions.h1, handleId: 'h2' } }, activeHandleId: 'h2' }))
replies.setPermissionMode = () => ({ ok: true })
await st().setPermissionMode('acceptEdits', 'h1')
ok(calls.some((c) => c.name === 'setPermissionMode' && c.args[0] === 'h1') && cur().modeChoice === 'acceptEdits' && st().sessions.h2.modeChoice !== 'acceptEdits', 'mode: a named session switches, not the active one')
delete replies.setPermissionMode

// Main's seq counts an event once the store applies it: an event parked before its slice exists counts when it drains.
{
  useSession.setState({ sessions: { h1: slice() }, activeHandleId: 'h1' })
  st().applyEvent('h1', { type: 'message-start' }, 9001)
  equal(lastAppliedSeq(), 9001, 'seq: an applied event is recorded')
  let parked = 0
  replies.getSettings = () => ({ values: { permissionMode: 'default', model: 'm', effort: 'high', quickPermissionMode: 'default' } })
  replies.listModels = () => ({ ids: [] })
  replies.startSession = () => {
    st().applyEvent('seq-h', { type: 'message-start' }, 9002)
    parked = lastAppliedSeq()
    return { handleId: 'seq-h', browser: false, surfaces: { status: 'none' }, disabled: [], autoCompactWindow: null }
  }
  await st().startSession('/tmp/w', 'default')
  equal(parked, 9001, 'seq: an event parked for a slice not yet made is not recorded')
  equal(lastAppliedSeq(), 9002, 'seq: the parked event is recorded when its slice lands and it applies')
  st().applyEvent('nobody', { type: 'message-start' }, 9003)
  equal(lastAppliedSeq(), 9002, 'seq: a later parked event stays unrecorded')
  delete replies.startSession
}
