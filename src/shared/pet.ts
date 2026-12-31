/**
 * Main's stamped stream, and what the pet may see of it. Every field of the pet's view is one the pet's adapter fork or wrapper reads, copied
 * one by one, so text, tool input, paths, URLs and results can't reach the pet by riding along on an object.
 */
import type { ExportedState, PetActivityAdapter } from '../pet/lib/activity.mjs'
import type { BrowserEvent } from './browser'
import type { DomainEvent, NotRun, RateLimit, SessionTask, TurnEnd } from './events'
import type { AttentionOutcome } from './ipc'
import { OPEN_OUTCOMES, type OpenOutcome, type SurfaceTarget } from './surface-tools'
import { kindForPath } from './surfaces'

type Scoped = { handle: string; generation: number }

/** A process generation's dispatches, as its mapper sees them. A re-`queued` uuid is accepted again. */
export type DispatchFact = { type: 'dispatch-accepted'; uuid: string } | { type: 'dispatch-retired'; uuids: string[] }

/** What the pet cues for a surface it prepared but didn't show. */
export type SurfaceArtifact = 'document' | 'visual' | 'sheet' | 'preview'

/** `preview`: the reply says Claude's lines landed on a Preview. On a CSV that's its grid, which is still the sheet. */
export function artifactOf(t: SurfaceTarget, preview: boolean): SurfaceArtifact {
  if (t.kind === 'browser') return 'preview'
  const as = t.kind === 'file' ? kindForPath(t.path) : null
  if (as === 'sheet') return 'sheet'
  if (preview) return 'preview'
  return as === 'image' ? 'visual' : 'document'
}

export type HostFact =
  | (DispatchFact & Scoped)
  | ({ type: 'attention-outcome' } & AttentionOutcome & Scoped)
  /** `exit`: the CLI died, as against an explicit stop. Main's alone: the pet never sees it. */
  | ({ type: 'handle-closed'; exit: boolean } & Scoped)
  | ({ type: 'stop-intent' | 'stop-revoked'; taskId: string } & Scoped)
  | ({ type: 'surface-reply'; requestId: string; outcome: OpenOutcome; kind: SurfaceTarget['kind']; artifact: SurfaceArtifact } & Scoped)
  | { type: 'side-added' | 'side-removed'; parent: string; side: string }
  | { type: 'suspend' | 'resume' }

/** One entry of main's stamped stream (`src/main/stream.ts`). */
export type Source =
  | { source: 'session'; handleId: string; generation: number; event: DomainEvent }
  | { source: 'browser'; handleId: string; generation: number; event: BrowserEvent }
  | { source: 'host'; fact: HostFact }

export type Entry = Source & { seq: number }

/** Accepted by the adapter but change nothing, or rejected by it outright. */
export const DROPPED = [
  'session-init',
  'slash-commands',
  'model-efforts',
  'reconnected',
  'session-ready',
  'workflow-progress',
  'agent-usage',
  'subagent-message',
  'subagent-tool',
  'subagent-tool-result',
  'subagent-nested',
  'peer-pending',
  'peer-lifecycle-end',
  'mod-status',
  'mod-toast',
  'mod-log',
  'model-replied',
  'mcp-servers',
  'mcp-auth-expired',
  'model-fallback',
  'memory-over',
  'config-corrupt',
  'process-replaced',
  'effort-deferred',
  'schedules'
] as const satisfies readonly DomainEvent['type'][]

/** The adapter acts on these by type alone. */
const BARE = [
  'message-start',
  'text-delta',
  'thinking-delta',
  'thinking-tokens',
  'tool-use-input-delta',
  'turn-complete',
  'compact-boundary',
  'api-retry',
  'peer-message',
  'context-usage'
] as const satisfies readonly DomainEvent['type'][]

type Dropped = (typeof DROPPED)[number]
type Bare = (typeof BARE)[number]

export type PetSessionEvent =
  | { type: Bare }
  | { type: 'tool-use-start'; id: string; name: string }
  | { type: 'tool-use-stop'; id: string; input: { run_in_background?: boolean; block?: boolean } }
  | { type: 'tool-result'; toolUseId: string; isError: boolean; notRun?: NotRun; stopped?: boolean }
  | { type: 'permission-check'; toolUseId: string; checking: boolean }
  | { type: 'permission-request'; requestId: string; toolName: string; toolUseId?: string }
  | { type: 'elicitation-request'; requestId: string; request: { mode: 'url' | 'form' } }
  | { type: 'permission-cancel'; requestId: string }
  | { type: 'compact-status'; state: 'running' | 'done' | 'failed' }
  | { type: 'rate-limit'; info: { status: RateLimit['status']; extraUsage: boolean } }
  | {
      type: 'result'
      isError: boolean
      fromTaskNotification?: boolean
      fromPeer?: boolean
      answersUser?: boolean
      wokenRunId?: string
      localCommand?: boolean
      sendNowPending?: boolean
      endReason?: { kind: TurnEnd['kind'] }
      userMessageUuids?: string[]
      quiet?: true
    }
  | { type: 'bg-task-started'; taskId: string; toolUseId?: string; taskType?: string; runId?: string }
  | { type: 'bg-task-updated'; taskId: string; status?: string }
  | { type: 'bg-task-notification'; taskId: string; status?: string; runId?: string }
  | { type: 'bg-tasks-changed'; taskIds: string[] }
  | { type: 'workflow-started'; taskId: string }
  | { type: 'workflow-ended'; taskId: string; status?: string }
  | { type: 'task-list'; tasks: { id: string; status: SessionTask['status'] }[] }
  | { type: 'permission-mode-changed'; mode: string }
  | { type: 'cli-message'; blocked: boolean }
  | { type: 'error'; severity?: 'error' | 'info' }
  | { type: 'process-exit'; code: number | null }

/** `tab` lets the pet's wrapper name the ask and navigate to it. */
export type PetBrowserEvent = { type: 'site-request' | 'login-request'; requestId: string; tab: number }

export type PetHostFact =
  | ({ type: 'dispatch-accepted'; uuid: string } & Scoped)
  | ({ type: 'dispatch-retired'; uuids: string[] } & Scoped)
  | ({ type: 'attention-outcome'; requestId: string; outcome: AttentionOutcome['outcome'] } & Scoped)
  | ({ type: 'handle-closed' } & Scoped)
  | ({ type: 'stop-intent' | 'stop-revoked'; taskId: string } & Scoped)
  | ({ type: 'surface-reply'; requestId: string; outcome: OpenOutcome; kind: SurfaceTarget['kind']; artifact: SurfaceArtifact } & Scoped)
  | { type: 'side-added' | 'side-removed'; parent: string; side: string }
  | { type: 'suspend' | 'resume' }

export type PetEvent =
  | { source: 'session'; seq: number; handleId: string; generation: number; event: PetSessionEvent }
  | { source: 'browser'; seq: number; handleId: string; generation: number; event: PetBrowserEvent }
  | { source: 'host'; seq: number; fact: PetHostFact }

const dropped = (e: DomainEvent): e is Extract<DomainEvent, { type: Dropped }> => (DROPPED as readonly string[]).includes(e.type)
const bare = (e: DomainEvent): e is Extract<DomainEvent, { type: Bare }> => (BARE as readonly string[]).includes(e.type)

/** An absent field stays absent instead of crossing as `undefined`; `false` still crosses. */
const some = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } => (v === undefined ? {} : ({ [k]: v } as { [P in K]: V }))
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

function session(e: DomainEvent): PetSessionEvent | null {
  if (dropped(e)) return null
  if (bare(e)) return { type: e.type }
  switch (e.type) {
    case 'tool-use-start':
      return { type: e.type, id: e.id, name: e.name }
    case 'tool-use-stop': {
      const i = (e.input && typeof e.input === 'object' ? e.input : {}) as { run_in_background?: unknown; block?: unknown }
      return { type: e.type, id: e.id, input: { ...some('run_in_background', bool(i.run_in_background)), ...some('block', bool(i.block)) } }
    }
    case 'tool-result':
      return { type: e.type, toolUseId: e.toolUseId, isError: e.isError, ...some('notRun', e.notRun), ...some('stopped', e.stopped) }
    case 'permission-check':
      return { type: e.type, toolUseId: e.toolUseId, checking: e.checking }
    case 'permission-request':
      return { type: e.type, requestId: e.requestId, toolName: e.toolName, ...some('toolUseId', e.toolUseId) }
    case 'elicitation-request':
      return { type: e.type, requestId: e.requestId, request: { mode: e.request.mode } }
    case 'permission-cancel':
      return { type: e.type, requestId: e.requestId }
    case 'compact-status':
      return { type: e.type, state: e.state }
    case 'rate-limit':
      return { type: e.type, info: { status: e.info.status, extraUsage: e.info.extraUsage } }
    case 'result':
      return {
        type: e.type,
        isError: e.isError,
        ...some('fromTaskNotification', e.fromTaskNotification),
        ...some('fromPeer', e.fromPeer),
        ...some('answersUser', e.answersUser),
        ...some('wokenRunId', e.wokenRunId),
        ...some('localCommand', e.localCommand),
        ...some('sendNowPending', e.sendNowPending),
        ...some('endReason', e.endReason && { kind: e.endReason.kind }),
        ...some('userMessageUuids', e.userMessageUuids?.slice()),
        ...some('quiet', e.quiet)
      }
    case 'bg-task-started':
      return { type: e.type, taskId: e.taskId, ...some('toolUseId', e.toolUseId), ...some('taskType', e.taskType), ...some('runId', e.runId) }
    case 'bg-task-updated':
      return { type: e.type, taskId: e.taskId, ...some('status', e.status) }
    case 'bg-task-notification':
      return { type: e.type, taskId: e.taskId, ...some('status', e.status), ...some('runId', e.runId) }
    case 'bg-tasks-changed':
      return { type: e.type, taskIds: e.taskIds.slice() }
    case 'workflow-started':
      return { type: e.type, taskId: e.taskId }
    case 'workflow-ended':
      return { type: e.type, taskId: e.taskId, ...some('status', e.status) }
    case 'task-list':
      return { type: e.type, tasks: e.tasks.map((t) => ({ id: t.id, status: t.status })) }
    case 'permission-mode-changed':
      return { type: e.type, mode: e.mode }
    case 'cli-message':
      return { type: e.type, blocked: e.blocked }
    case 'error':
      return { type: e.type, ...some('severity', e.severity) }
    case 'process-exit':
      return { type: e.type, code: e.code }
    default: {
      const unhandled: never = e
      return unhandled
    }
  }
}

function browser(e: BrowserEvent): PetBrowserEvent | null {
  switch (e.type) {
    case 'site-request':
    case 'login-request':
      return { type: e.type, requestId: e.requestId, tab: e.tab }
    case 'tab-state':
    case 'tab-opened':
    case 'tab-closed':
    case 'tool-tab':
    case 'filled':
    case 'user-input':
      return null
  }
}

function host(f: HostFact): PetHostFact {
  switch (f.type) {
    case 'dispatch-accepted':
      return { type: f.type, handle: f.handle, generation: f.generation, uuid: f.uuid }
    case 'dispatch-retired':
      return { type: f.type, handle: f.handle, generation: f.generation, uuids: f.uuids.slice() }
    case 'attention-outcome':
      return { type: f.type, handle: f.handle, generation: f.generation, requestId: f.requestId, outcome: f.outcome }
    case 'handle-closed':
      return { type: f.type, handle: f.handle, generation: f.generation }
    case 'stop-intent':
    case 'stop-revoked':
      return { type: f.type, handle: f.handle, generation: f.generation, taskId: f.taskId }
    case 'surface-reply':
      return { type: f.type, handle: f.handle, generation: f.generation, requestId: f.requestId, outcome: f.outcome, kind: f.kind, artifact: f.artifact }
    case 'side-added':
    case 'side-removed':
      return { type: f.type, parent: f.parent, side: f.side }
    case 'suspend':
    case 'resume':
      return { type: f.type }
  }
}

/** The pet's view of one stamped entry; null when the pet has no use for it. */
export function project(e: Entry): PetEvent | null {
  if (e.source === 'host') return { source: e.source, seq: e.seq, fact: host(e.fact) }
  if (e.source === 'browser') {
    const event = browser(e.event)
    return event && { source: e.source, seq: e.seq, handleId: e.handleId, generation: e.generation, event }
  }
  const event = session(e.event)
  return event && { source: e.source, seq: e.seq, handleId: e.handleId, generation: e.generation, event }
}

/** One entry into an adapter, the same in main's shadows and in the pet. */
export function apply(a: PetActivityAdapter, handle: string, generation: number, p: PetEvent): void {
  if (p.source === 'session') {
    a.ingest({ handleId: handle, generation, turnId: a.sessions.get(handle)?.turnId ?? null, eventId: p.seq, event: p.event })
    return
  }
  if (p.source === 'browser') {
    a.browserEvent({ handleId: handle, generation, eventId: p.seq, event: p.event })
    return
  }
  const f = p.fact
  switch (f.type) {
    case 'dispatch-accepted':
      // The mapper accepts a uuid again when the CLI puts it back in its queue after it retired.
      if (!a.reopenTurn(handle, f.uuid)) a.beginTurn(handle, f.uuid)
      return
    case 'dispatch-retired':
      for (const u of f.uuids) a.retireTurn(handle, u)
      return
    case 'attention-outcome':
      // A failed answer leaves the ask up for another try.
      if (f.outcome !== 'failed') a.resolveAttention(handle, f.requestId, { generation, cancelled: f.outcome === 'gone' })
      return
    case 'stop-intent':
      a.monitorStoppedByUser(handle, f.taskId, { generation })
      return
    case 'stop-revoked':
      a.revokeMonitorStop(handle, f.taskId, { generation })
      return
    case 'surface-reply':
      // ponytail: the reply is credited to the session's current turn, since the fact names no dispatch. Capture it at
      // the request (M14.3) if a reply ever lands for a turn that's already been replaced.
      a.surfaceReply({
        handleId: handle,
        generation,
        turnId: a.sessions.get(handle)?.turnId ?? null,
        requestId: f.requestId,
        reply: { outcome: f.outcome },
        kind: f.kind,
        artifact: f.artifact
      })
      return
  }
}

type Check = (v: unknown) => boolean

const isStr: Check = (v) => typeof v === 'string'
const isBool: Check = (v) => typeof v === 'boolean'
const isInt: Check = (v) => Number.isSafeInteger(v)
/** Keyed by the union it checks, so a member added to the type fails typecheck until it's added here. */
const oneOf = <T extends string>(members: Record<T, true>): Check => (v) => typeof v === 'string' && Object.hasOwn(members, v)
const listOf = (c: Check): Check => (v) => Array.isArray(v) && v.every(c)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)

/** Exactly these keys: an unknown one fails, so a field the projection never meant to send can't pass. */
const shape = (req: Record<string, Check>, opt: Record<string, Check> = {}): Check => (v) =>
  isObj(v) && Object.keys(req).every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => !!(own(req, k) ?? own(opt, k))?.(v[k]))

const tagged = (key: string, table: Record<string, Check>): Check => (v) =>
  isObj(v) && typeof v[key] === 'string' && !!own(table, v[key])?.(v)

const variant = (req: Record<string, Check>, opt?: Record<string, Check>): Check => shape({ type: isStr, ...req }, opt)

const SESSION: Record<PetSessionEvent['type'], Check> = {
  ...(Object.fromEntries(BARE.map((t) => [t, variant({})])) as Record<Bare, Check>),
  'tool-use-start': variant({ id: isStr, name: isStr }),
  'tool-use-stop': variant({ id: isStr, input: shape({}, { run_in_background: isBool, block: isBool }) }),
  'tool-result': variant({ toolUseId: isStr, isError: isBool }, { notRun: oneOf<NotRun>({ unchecked: true, skipped: true }), stopped: isBool }),
  'permission-check': variant({ toolUseId: isStr, checking: isBool }),
  'permission-request': variant({ requestId: isStr, toolName: isStr }, { toolUseId: isStr }),
  'elicitation-request': variant({ requestId: isStr, request: shape({ mode: oneOf<Extract<DomainEvent, { type: 'elicitation-request' }>['request']['mode']>({ url: true, form: true }) }) }),
  'permission-cancel': variant({ requestId: isStr }),
  'compact-status': variant({ state: oneOf<Extract<DomainEvent, { type: 'compact-status' }>['state']>({ running: true, done: true, failed: true }) }),
  'rate-limit': variant({ info: shape({ status: oneOf<RateLimit['status']>({ allowed: true, allowed_warning: true, rejected: true }), extraUsage: isBool }) }),
  result: variant(
    { isError: isBool },
    {
      fromTaskNotification: isBool,
      fromPeer: isBool,
      answersUser: isBool,
      wokenRunId: isStr,
      localCommand: isBool,
      sendNowPending: isBool,
      endReason: shape({ kind: oneOf<TurnEnd['kind']>({ stopped: true, cut: true, 'max-turns': true, budget: true, early: true, failed: true, unchecked: true }) }),
      userMessageUuids: listOf(isStr),
      quiet: (v) => v === true
    }
  ),
  'bg-task-started': variant({ taskId: isStr }, { toolUseId: isStr, taskType: isStr, runId: isStr }),
  'bg-task-updated': variant({ taskId: isStr }, { status: isStr }),
  'bg-task-notification': variant({ taskId: isStr }, { status: isStr, runId: isStr }),
  'bg-tasks-changed': variant({ taskIds: listOf(isStr) }),
  'workflow-started': variant({ taskId: isStr }),
  'workflow-ended': variant({ taskId: isStr }, { status: isStr }),
  'task-list': variant({ tasks: listOf(shape({ id: isStr, status: oneOf<SessionTask['status']>({ created: true, pending: true, in_progress: true, completed: true }) })) }),
  'permission-mode-changed': variant({ mode: isStr }),
  'cli-message': variant({ blocked: isBool }),
  error: variant({}, { severity: oneOf<NonNullable<Extract<DomainEvent, { type: 'error' }>['severity']>>({ error: true, info: true }) }),
  'process-exit': variant({ code: (v) => v === null || isInt(v) })
}

const BROWSER: Record<PetBrowserEvent['type'], Check> = {
  'site-request': variant({ requestId: isStr, tab: isInt }),
  'login-request': variant({ requestId: isStr, tab: isInt })
}

const scoped = { handle: isStr, generation: isInt }
const HOST: Record<PetHostFact['type'], Check> = {
  'dispatch-accepted': variant({ ...scoped, uuid: isStr }),
  'dispatch-retired': variant({ ...scoped, uuids: listOf(isStr) }),
  'attention-outcome': variant({ ...scoped, requestId: isStr, outcome: oneOf<AttentionOutcome['outcome']>({ accepted: true, failed: true, gone: true }) }),
  'handle-closed': variant(scoped),
  'stop-intent': variant({ ...scoped, taskId: isStr }),
  'stop-revoked': variant({ ...scoped, taskId: isStr }),
  'surface-reply': variant({
    ...scoped,
    requestId: isStr,
    outcome: oneOf(OPEN_OUTCOMES),
    kind: oneOf<SurfaceTarget['kind']>({ file: true, tree: true, diff: true, browser: true }),
    artifact: oneOf<SurfaceArtifact>({ document: true, visual: true, sheet: true, preview: true })
  }),
  'side-added': variant({ parent: isStr, side: isStr }),
  'side-removed': variant({ parent: isStr, side: isStr }),
  suspend: variant({}),
  resume: variant({})
}

const handled = { source: isStr, seq: isInt, handleId: isStr, generation: isInt }
const SOURCES: Record<PetEvent['source'], Check> = {
  session: shape({ ...handled, event: tagged('type', SESSION) }),
  browser: shape({ ...handled, event: tagged('type', BROWSER) }),
  host: shape({ source: isStr, seq: isInt, fact: tagged('type', HOST) })
}

export const isPetEvent = (v: unknown): v is PetEvent => tagged('source', SOURCES)(v)

/** Serves the installed pets tree: `clui-pet://bundle/<path>` (manifests, strips) and `clui-pet://thumbs/<id>.png`. */
export const PET_SCHEME = 'clui-pet'

/** CSS px a press travels before it's a drag rather than a click: a sidebar row's drag-out and the pet's own drag. */
export const DRAG_THRESHOLD = 6

export type Restore = { handle: string; state: ExportedState }

/** Why the pet goes: its CLI died, the session or the pet was closed, or the companion was turned off. */
export type UnpinReason = 'exit' | 'close' | 'off'

/**
 * `sync`: close each of `close`, restore each of `restore` in order (the parent first) with `mode`, then
 * `select(parent, sides)`. Entries follow with a higher `seq`. The pet acks a sync or entry by `seq` under its `pinId`.
 */
export type RelayMessage =
  | { type: 'sync'; pinId: string; seq: number; mode: 'init' | 'resync'; close: string[]; restore: Restore[]; parent: string; sides: string[] }
  | { type: 'entry'; pinId: string; event: PetEvent }
  | { type: 'unpin'; pinId: string; reason: UnpinReason }
