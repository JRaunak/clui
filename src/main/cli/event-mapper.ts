/**
 * Map raw CLI stream-json envelopes → typed `DomainEvent`s.
 *
 * The raw shapes were captured live from claude 2.1.206. This mapper is deliberately
 * defensive: an unknown envelope maps to nothing rather than throwing, so CLI version
 * drift skips the envelope instead of crashing the app.
 */
import { contextUsageOf, needsAuthOf, normalizeSlashCommands, resultPartsOf, notRunOf, parseCliMessage, type DenialSource, type DomainEvent, type PermissionDenial, type PermissionSuggestion, type RateLimit, type TurnEnd, type TurnUsage, type UncheckedKind, workflowProgressOf } from '../../shared/events'
import { contextWindowForModel, deriveModelInfo, modelKey } from '../../shared/settings'
import { isAbsolute } from 'node:path'
import type { DispatchFact } from '../../shared/pet'

type ModelUsage = Record<
  string,
  {
    contextWindow?: number
    costUSD?: number
    inputTokens?: number
    outputTokens?: number
    cacheReadInputTokens?: number
    cacheCreationInputTokens?: number
    thinkingTokens?: number
    provider?: string
    canonicalModel?: string
    costBasis?: 'list' | 'managed' | 'unknown'
  }
>

// Minimal structural typing of the raw envelopes we care about.
interface RawEnvelope {
  type?: string
  subtype?: string
  commands?: unknown
  status?: string
  /** Present on envelopes forwarded from a RUNNING subagent (the id of the
   *  Agent tool_use that launched it). Routes the message to a subagent card. */
  parent_tool_use_id?: string
  session_id?: string
  model?: string
  cwd?: string
  permissionMode?: string
  tools?: string[]
  /** init: `{name, status, source}` per server (verified 2.1.319). Untrusted, so typed loosely. */
  mcp_servers?: unknown
  /** init: `{auto}` is the auto memory folder; the whole field is null when auto memory is off (2.1.354). */
  memory_paths?: { auto?: unknown } | null
  estimated_tokens?: number
  /** `system/informational`: the notice text, and whether it ended the turn. */
  content?: string
  level?: string
  // system/ui_{status,toast,log} from a user's plugin. Untrusted, so typed loosely.
  plugin?: unknown
  text?: unknown
  timeout_ms?: unknown
  uuid?: unknown
  prevent_continuation?: boolean
  compact_result?: string
  compact_error?: string
  compact_metadata?: { trigger?: string; pre_tokens?: number; post_tokens?: number }
  request_id?: string
  request?: {
    subtype?: string
    tool_name?: string
    input?: unknown
    tool_use_id?: string
    title?: string
    display_name?: string
    description?: string
    permission_suggestions?: PermissionSuggestion[]
    decision_reason?: string
    decision_reason_type?: string
    decision_reason_code?: string
    blocked_path?: string
    suppress_always_allow_rule?: boolean
    /** The asking subagent's task_id, absent when the main session asks. */
    agent_id?: string
    mcp_server_name?: string
    message?: string
    mode?: string
    url?: string
    elicitation_id?: string
    requested_schema?: unknown
    /** Unverified on the wire: the schema says the call comes "marked auto_mode_unchecked" without naming the field. */
    auto_mode_unchecked?: unknown
  }
  event?: {
    type?: string
    index?: number
    content_block?: { type?: string; id?: string; name?: string }
    delta?: {
      type?: string
      text?: string
      partial_json?: string
      thinking?: string
      stop_reason?: string | null
    }
  }
  message?: {
    role?: string
    id?: string
    model?: string
    content?: Array<{
      type?: string
      text?: string
      thinking?: string
      tool_use_id?: string
      content?: unknown
      is_error?: boolean
      // tool_use block fields (nesting: a subagent's forwarded message can carry an
      // Agent/Task tool_use where it spawned a child).
      id?: string
      name?: string
      input?: unknown
    }>
    stop_reason?: string | null
    usage?: RawUsage
  }
  is_error?: boolean
  result?: string | null
  terminal_reason?: string
  duration_ms?: number
  errors?: string[]
  /** The Clui-stamped uuids of the user messages this result answered. */
  user_message_uuids?: string[]
  /** 0 when no model turn ran: a local command, or a prompt a UserPromptSubmit hook blocked. */
  num_turns?: number
  /** The result's own; null when no model turn ran. */
  stop_reason?: string | null
  /** Set on a local slash command's result (/usage, /context), which ran no model turn. */
  local_command?: string
  /** On the /context command's assistant envelope. */
  context_usage?: unknown
  /** On a user/tool_result envelope: why a call didn't run, keyed by tool_use_id. */
  tool_result_meta?: Array<{
    id?: string
    non_execution_kind?: string
    remedy?: unknown
    rewritten_by_plugin?: unknown
    parts?: unknown
  }>
  /** On a user/tool_result envelope: the tool's structured result, a string for some tools. */
  tool_use_result?: { totalToolUseCount?: unknown; resolvedModel?: unknown } | string | null
  rate_limit_info?: {
    status?: string
    resetsAt?: number
    rateLimitType?: string
    utilization?: number
    overageStatus?: string
    isUsingOverage?: boolean
  }
  // system/api_retry
  attempt?: number
  max_retries?: number
  retry_delay_ms?: number
  error_status?: number | null
  // An API error's remedy rides the assistant message that wraps it; the result repeats
  // only the status.
  is_api_error_message?: boolean
  api_error_status?: number | null
  /** The result's error category, e.g. 'provider_credentials' for a Bedrock credential or entitlement refusal. */
  api_error?: string | null
  api_error_params?: { remedy?: string }
  /** An API error envelope's category. 'authentication_failed' covers both a missing login and a Bedrock 403. */
  error?: string
  total_cost_usd?: number
  modelUsage?: ModelUsage
  /** Usage since the previous result. Unlike modelUsage, it never carries a resumed session's earlier total. */
  model_usage_since_last_result?: ModelUsage
  /** Every tool call denied this turn, whoever denied it. */
  permission_denials?: Array<{ tool_name?: string; tool_use_id?: string; tool_input?: unknown; auto_mode_unchecked?: string }>
  /** The CLI stopped the turn at a permission check it couldn't run. */
  stopped_by_permission_check?: boolean
  // system/permission_denied, which fires before the errored tool_result. The gate's Deny emits none.
  decision_reason_type?: string
  decision_reason?: string
  decision_reason_code?: string
  /** Origin of a turn's result. `kind:'task-notification'` = a backgrounded subagent's
   *  completion turn (foreground result has origin null). `kind:'peer'` = a cross-session
   *  message woke this session; its sender + body ride here (the only place). Live 2.1.250. */
  origin?: { kind?: string; name?: string; body?: string; from?: string; senderTaskId?: string; msg_id?: string; fromMode?: string; runId?: string }
  /** `command_lifecycle` envelope: brackets a peer-triggered turn. `state:'started'` fires
   *  before the autonomous reply streams, 'completed'/'cancelled' at the very end. Clui's
   *  own stdin turns carry no client-supplied uuid, so they never get a lifecycle. */
  command_uuid?: string
  state?: string
  /** Set on a turn a schedule fired (`schedule_wakeup` for a cron job, `loop_wakeup` for ScheduleWakeup, 2.1.351). */
  wakeup_source?: string
  // system/model_fallback (2.1.354). `content` carries the CLI's own sentence, which Clui doesn't show.
  trigger?: string
  original_model?: string
  fallback_model?: string
  // Background-task lifecycle (system/{task_started,task_updated,task_notification,
  // background_tasks_changed}). Verified live: task_id is stable; tasks[] is the
  // authoritative running snapshot; patch carries the status change.
  task_id?: string
  /** One run of a task: a task-notification result's `origin.runId` names the run whose end woke it. */
  run_id?: string
  tool_use_id?: string
  description?: string
  task_type?: string
  /** true = running in the background (2.1.243+): set at spawn on task_started, or on a
   *  later foreground→background move reported via task_updated.patch. */
  is_backgrounded?: boolean
  summary?: string
  patch?: { status?: string; end_time?: number; is_backgrounded?: boolean }
  tasks?: Array<{ task_id?: string; task_type?: string; description?: string }>
  // Dynamic-workflow fields (task_type 'local_workflow' + system/task_progress).
  workflow_name?: string
  usage?: { tool_uses?: number; duration_ms?: number }
  workflow_progress?: unknown[]
}

/** Token usage fields we read to compute context-window utilization. */
interface RawUsage {
  input_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  output_tokens?: number
}

/** modelUsage is cumulative for the process, so a result's own usage comes from model_usage_since_last_result.
 *  models[] is kept so a multi-model turn can show a per-model split. */
function turnUsageFrom(env: RawEnvelope): TurnUsage | undefined {
  const entries = Object.entries(env.model_usage_since_last_result ?? {})
  if (entries.length === 0) return undefined
  const usage: TurnUsage = {
    costUSD: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    thinkingTokens: 0,
    models: []
  }
  for (const [id, u] of entries) {
    usage.costUSD = (usage.costUSD ?? 0) + (u.costUSD ?? 0)
    usage.inputTokens += u.inputTokens ?? 0
    usage.outputTokens += u.outputTokens ?? 0
    usage.cacheReadInputTokens += u.cacheReadInputTokens ?? 0
    usage.cacheCreationInputTokens += u.cacheCreationInputTokens ?? 0
    usage.thinkingTokens += u.thinkingTokens ?? 0
    usage.models.push({ id, model: u.canonicalModel ?? id, provider: u.provider, costUSD: u.costUSD, costBasis: u.costBasis })
  }
  return usage
}

/** Track in-flight tool_use blocks by their stream index → id, to attach input deltas. */
export class EventMapper {
  /** The current turn's latest main-thread assistant message id. */
  private lastMessageId: string | undefined
  private replied = new Set<string>()

  /** content-block index → tool_use id (for input-delta association). */
  private indexToToolId = new Map<number, string>()
  private toolInputJson = new Map<string, string>()
  /** Model's context window (tokens); learned from the model id / result. */
  private contextWindow = 200_000
  private windowMeasured = false
  /** Last emitted usage tuple, to skip identical context-usage events. Dedup on the full
   *  (usedTokens, contextWindow) pair, not just the rounded percent: two different token
   *  counts can round to the same percent yet be distinct. */
  private lastUsed = -1
  private lastWindow = -1
  /** Whether any text_delta streamed since the last message boundary. Slash
   *  commands (/usage, /cost, /context) emit a bare `assistant` snapshot with text
   *  but NO message_start/text_delta, so we detect that (snapshot text + nothing
   *  streamed) and surface the text so it renders instead of being dropped. */
  private streamedTextSinceStart = false
  /** All assistant text streamed in the CURRENT foreground turn (reset at its result).
   *  Lets a failing result dedupe by identity: surface the error unless its text was
   *  already rendered as a bubble. */
  private turnText = ''
  /** Set when the user pressed Stop. The interrupt makes the CLI end the turn with a
   *  `result{is_error:true}`, which is a user action, not a failure to surface. Consumed
   *  (and cleared) by the next `result` so it suppresses that one turn's error box only. */
  private interrupted = false
  /** True from a Clui-injected `/rename` until its result. Swallows the whole turn; the
   *  result's cost is cumulative not new, so mapping it would double-count. */
  private suppressRenameTurn = false
  /** task_ids that are TRUE background work (Bash run_in_background = 'local_bash', or a
   *  WebSocket Monitor = 'monitor_ws').
   *  Only these belong in the bg tray. `task_started` is the only event that carries
   *  a reliable `task_type`, so we record the local_bash ids here and gate the later
   *  task_updated/notification/changed events on membership. Subagents ('local_agent')
   *  run in the foreground turn (shown as Agent cards) and must NEVER emit bg-task
   *  events (else a finished subagent fires a spurious "Background task finished" toast). */
  private bgTaskIds = new Set<string>()
  /** task_ids that are dynamic WORKFLOWS (task_type 'local_workflow'). Tracked so
   *  task_progress/task_notification for them route to the workflow events, not the
   *  bg-bash path. */
  private workflowIds = new Set<string>()
  /** task_ids of BACKGROUNDED subagents (task_type 'local_agent' AND launched
   *  with run_in_background:true). These DO get a persistent tray handle, unlike a
   *  FOREGROUND subagent (same task_type, run in the turn, already an Agent card), which
   *  must stay dropped (else a double-count + spurious completion toast). We can't tell
   *  the two apart from `task_started` alone (both are local_agent); the distinguisher
   *  is that a backgrounded one is announced in `background_tasks_changed`, which fires
   *  BEFORE its task_started (verified live 2.1.216), so its task_id lands in
   *  `bgAgentTaskIds` first, and the matching task_started then promotes it to a tray
   *  handle here. Gated like bgTaskIds on the later update/notification/changed events. */
  private bgSubagentIds = new Set<string>()
  /** task_ids seen in a `background_tasks_changed` snapshot as task_type
   *  'local_agent', the reliable "this subagent was backgrounded" signal (a foreground
   *  subagent never appears in that snapshot). Consumed by the task_started handler. */
  private bgAgentTaskIds = new Set<string>()
  private lastThinkingEmitMs = 0
  private seenUiUuids = new Set<string>()
  /** tool_use_id + description per local_agent, local_bash, or monitor_ws task_id, so a task moved to the
   *  background AFTER its task_started (no fresh one fires) can still get a tray handle
   *  from its later task_updated. Cleared on the task's terminal notification. */
  private taskMeta = new Map<string, { toolUseId?: string; description?: string; taskType: string }>()
  /** The session's current model, for naming it in a model-access error. */
  private model: string
  /** The model answering this turn in the chosen one's place, from its `model_fallback` to its result. */
  private fallback: string | null = null

  /** `model` is the id the session was spawned with. */
  constructor(model = '') {
    this.model = model
  }
  /** This foreground turn's API error, from its `is_api_error_message` assistant envelope. */
  private apiError: ApiError | null = null
  /** Messages Clui sent that no result has answered yet. A result lists the uuids it answered,
   *  whichever turn took them in, so a message folded into a background turn still finds its end. */
  private unanswered = new Set<string>()
  /** The ones sent with Send now. While one is unanswered, a result isn't the end of the user's turn:
   *  it's the turn the interrupt cut, and the message's own turn follows. */
  private sentNow = new Set<string>()
  /** Every uuid Clui stamped, so their command_lifecycle frames aren't read as a peer's. */
  private stamped = new Set<string>()
  /** Dispatches no result has named and the CLI hasn't cancelled. Unlike `unanswered`, a result that lists nothing
   *  retires none of them. */
  private open = new Set<string>()
  private dispatch: DispatchFact[] = []
  /** This turn's permission_denied attributions by tool_use_id, joined into the result's denials. */
  private deniedBy = new Map<string, Pick<PermissionDenial, 'source' | 'reason' | 'code'>>()
  /** This turn's open gate requests, request_id to tool_use_id. A gated call the result lists as
   *  denied with no permission_denied event was refused by the user: the gate's Deny is the only
   *  denial that emits none. A withdrawn request leaves, since nobody answered it. */
  private gated = new Map<string, string>()
  /** From a turn's `system/init`, or a peer command's `started`, to its result. The CLI opens every turn with an
   *  init, a wake or a peer message included, and those leave no uuid in `unanswered`. */
  private running = false
  private inFlight = false

  trackSent(uuid: string, sendNow: boolean): void {
    this.unanswered.add(uuid)
    if (sendNow) this.sentNow.add(uuid)
    if (this.stamped.size >= 256) this.stamped.delete(this.stamped.values().next().value as string)
    this.stamped.add(uuid)
    this.accept(uuid)
  }

  /** The dispatch facts since the last call, for the session to stamp after the events they came with. */
  takeDispatch(): DispatchFact[] {
    const out = this.dispatch
    this.dispatch = []
    return out
  }

  private accept(uuid: string): void {
    if (this.open.has(uuid)) return
    this.open.add(uuid)
    this.dispatch.push({ type: 'dispatch-accepted', uuid })
  }

  private retire(uuids: string[]): void {
    const done = uuids.filter((u) => this.open.delete(u))
    if (done.length) this.dispatch.push({ type: 'dispatch-retired', uuids: done })
  }

  /** A message Clui sent is still being worked on, so a new one joins that turn. */
  hasOpenTurn(): boolean {
    return this.unanswered.size > 0
  }

  /** Clui's turn or one the CLI started is running, so a respawn would kill it. */
  turnRunning(): boolean {
    return this.unanswered.size > 0 || this.running
  }

  /** The CLI's last task snapshot listed something: a background shell, agent, Monitor or workflow, all of which a
   *  respawn kills. */
  backgroundRunning(): boolean {
    return this.inFlight
  }

  /** Suppress the next result's is_error box (see the `interrupted` field). */
  markInterrupted(): void {
    this.interrupted = true
  }

  /** A live `set_model` emits no fresh init, so the session reports the switch here. */
  setModel(model: string): void {
    this.model = model
  }

  /** Swallow everything from a Clui-injected `/rename` (see the `suppressRenameTurn` field). */
  beginRenameSuppression(): void {
    this.suppressRenameTurn = true
  }

  /** Counts input + cache tokens (the resident context) to match the statusline's
   *  used_percentage. */
  private usageEvent(usage: RawUsage | undefined): DomainEvent[] {
    if (!usage) return []
    const used =
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0)
    if (used <= 0) return []
    if (used === this.lastUsed && this.contextWindow === this.lastWindow) return []
    this.lastUsed = used
    this.lastWindow = this.contextWindow
    const percent = Math.min(100, Math.round((used / this.contextWindow) * 100))
    return [
      {
        type: 'context-usage',
        usedTokens: used,
        contextWindow: this.contextWindow,
        usedPercent: percent,
        measured: this.windowMeasured,
        cacheRead: usage.cache_read_input_tokens ?? 0,
        cacheWrite: usage.cache_creation_input_tokens ?? 0
      }
    ]
  }

  map(raw: unknown): DomainEvent[] {
    if (!raw || typeof raw !== 'object') return []
    try {
      return this.mapEnvelope(raw as RawEnvelope)
    } catch (err) {
      // Wire data is external and version-drifting: a malformed envelope must not throw
      // out of the stdout callback and kill the session. Report, skip, keep streaming.
      console.error('[event-mapper] skipped a malformed envelope:', err)
      return []
    }
  }

  private mapEnvelope(env: RawEnvelope): DomainEvent[] {
    if (env.type === 'result') this.running = false
    else if (env.type === 'system' && env.subtype === 'init') this.running = true
    else if (env.type === 'command_lifecycle' && !(env.command_uuid && this.stamped.has(env.command_uuid))) {
      if (env.state === 'started') this.running = true
      else if (env.state === 'completed' || env.state === 'cancelled') this.running = false
    }
    // A Clui-injected `/rename` turn (see suppressRenameTurn): swallow through the result.
    if (this.suppressRenameTurn) {
      if (env.type === 'result') this.suppressRenameTurn = false
      return []
    }
    // A forwarded subagent message (carries parent_tool_use_id) must be routed
    // to a subagent card, NOT the main thread, so intercept BEFORE the normal
    // assistant/user handlers (which would fold its text into the main chat). Only
    // assistant/user envelopes forward this way; other types with the field (if any)
    // fall through unchanged.
    if (env.parent_tool_use_id && (env.type === 'assistant' || env.type === 'user')) {
      return this.mapSubagentMessage(env)
    }
    switch (env.type) {
      case 'system':
        return this.mapSystem(env)
      case 'stream_event':
        return this.mapStreamEvent(env)
      case 'user':
        return this.mapUser(env)
      case 'control_request':
        return this.mapControlRequest(env)
      case 'control_cancel_request':
        // The CLI withdrew a pending permission prompt (e.g. turn interrupted).
        // Surface it so the renderer can dismiss the matching dialog.
        if (!env.request_id) return []
        this.gated.delete(env.request_id)
        return [{ type: 'permission-cancel', requestId: env.request_id }]
      case 'assistant': {
        const out = this.repliedBy(env)
        if (env.message?.id) this.lastMessageId = env.message.id
        if (env.is_api_error_message) {
          const content = Array.isArray(env.message?.content) ? env.message.content : []
          this.apiError = {
            status: env.api_error_status ?? undefined,
            remedy: env.api_error_params?.remedy,
            category: env.error,
            text: content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('')
          }
          // A classified error is rewritten at the result, so its raw text never shows as a bubble. A Stop
          // while the request is still pending (a hung AWS credential_process) also comes back as an API
          // error, but the turn ends as stopped, so there is no failure to show.
          if (this.classifiedError() || this.interrupted) return this.usageEvent(env.message?.usage)
        }
        // Slash-command output (/usage, /cost, /context, …) arrives as a bare
        // snapshot with text but no message_start/text_delta. If we streamed no
        // text this turn, surface the snapshot's text so it renders (normal turns
        // already streamed their text, so we skip to avoid duplicating it).
        if (!this.streamedTextSinceStart) {
          const content = Array.isArray(env.message?.content) ? env.message.content : []
          const text = content
            .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
            .map((c) => c.text as string)
            .join('')
          if (text) {
            const contextUsage = contextUsageOf(env.context_usage)
            out.push({ type: 'message-start' }, { type: 'text-delta', text, ...(contextUsage ? { contextUsage } : {}) })
            this.turnText += text
            // Mark as streamed so a repeated snapshot in the same turn doesn't double it.
            this.streamedTextSinceStart = true
          }
        }
        // Full assistant snapshots also carry a usage object; use it for the ring.
        out.push(...this.usageEvent(env.message?.usage))
        return out
      }
      case 'result': {
        // The result carries the authoritative contextWindow per model. modelUsage spans the process, so after a
        // fallback or a switch its first entry can be another model's.
        const answering = modelKey(this.fallback ?? this.model)
        const used = Object.entries(env.modelUsage ?? {})
        const cw = (used.find(([id]) => modelKey(id) === answering) ?? used[0])?.[1].contextWindow
        const fellBack = !!this.fallback
        this.fallback = null
        const windowChanged = typeof cw === 'number' && cw > 0 && cw !== this.contextWindow
        if (typeof cw === 'number' && cw > 0) {
          this.contextWindow = cw
          this.windowMeasured = true
        }
        const fromTaskNotification = env.origin?.kind === 'task-notification'
        const fromPeer = env.origin?.kind === 'peer'
        const listed = Array.isArray(env.user_message_uuids) ? env.user_message_uuids : []
        const answersUser = listed.some((u) => this.unanswered.has(u))
        for (const u of listed) {
          this.unanswered.delete(u)
          this.sentNow.delete(u)
        }
        this.retire(listed)
        // A result that lists nothing (as an older CLI may) still ends the turn it ran for, so only a
        // Send now uuid survives it. Send now itself relies on the listing: re-verify on a bump.
        if (!listed.length && !fromTaskNotification && !fromPeer) {
          for (const u of this.unanswered) if (!this.sentNow.has(u)) this.unanswered.delete(u)
        }
        // A background-subagent-completion or peer-woken result is NOT the user's turn boundary,
        // unless the user's message folded into it, so it must not consume the user turn's
        // streamed/interrupt state (else it eats a Stop meant for the user's turn).
        const ownsTurn = (!fromTaskNotification && !fromPeer) || answersUser
        const wasInterrupted = ownsTurn && this.interrupted
        // Dedupe the failure by identity: only suppress the error box when the failure
        // text was ALREADY rendered as an assistant bubble (the API-error-as-text case),
        // not merely because some progress text streamed first.
        const alreadyShown = Boolean(env.result) && this.turnText.includes(env.result as string)
        const classified = ownsTurn ? this.classifiedError(env.api_error_status ?? undefined, env.api_error ?? undefined) : null
        if (ownsTurn) {
          this.streamedTextSinceStart = false
          this.interrupted = false
          this.turnText = ''
          this.apiError = null
        }
        const local = typeof env.local_command === 'string'
        // A hook-blocked prompt's result says success, so a turn that never ran must not read as one. A failure stays loud.
        const quiet = local || (env.num_turns === 0 && env.stop_reason == null && !env.is_error)
        const cut = this.sentNow.size > 0 && /^aborted_/.test(env.terminal_reason ?? '')
        const endReason = local ? undefined : turnEndOf(env, wasInterrupted, cut)
        // A local command ran no model turn, so it has no usage of its own.
        const usage = local ? undefined : turnUsageFrom(env)
        const messageId = this.lastMessageId
        this.lastMessageId = undefined
        // A bg/peer result isn't the user's turn, so its denials aren't theirs.
        const denials = ownsTurn && env.permission_denials?.length ? this.attribute(env.permission_denials) : undefined
        if (ownsTurn) {
          this.deniedBy.clear()
          this.gated.clear()
        }
        const out: DomainEvent[] = [
          {
            type: 'result',
            sessionId: env.session_id ?? '',
            isError: Boolean(env.is_error),
            result: env.result ?? null,
            totalCostUsd: env.total_cost_usd,
            // A backgrounded subagent's COMPLETION emits its own turn (init +
            // streamed text + this result) tagged origin.kind='task-notification'. Its
            // cost + text ARE real (accrue + render them), but it must NOT clear the
            // user's foreground `busy`, so flag it so the store can guard that.
            fromTaskNotification,
            // A peer-woken turn ends with origin.kind='peer'; same guard as above so it
            // doesn't clear the user's busy or run user-turn side effects.
            fromPeer,
            answersUser,
            ...(fromTaskNotification && env.origin?.runId ? { wokenRunId: env.origin.runId } : {}),
            sendNowPending: this.sentNow.size > 0,
            denials,
            usage,
            messageId: local ? undefined : messageId,
            endReason,
            durationMs: local ? undefined : env.duration_ms,
            ...(local ? { localCommand: true } : {}),
            ...(listed.length ? { userMessageUuids: listed } : {}),
            ...(quiet ? { quiet: true } : {}),
            ...(fellBack ? { fellBack: true } : {})
          }
        ]
        // Backfill the pending placeholder (or insert a resolved block) with the peer's sender + body.
        if (fromPeer && typeof env.origin?.body === 'string') {
          out.push({
            type: 'peer-message',
            from: env.origin.name ?? env.origin.from ?? 'a peer',
            body: env.origin.body,
            senderTaskId: env.origin.senderTaskId,
            name: env.origin.name
          })
        }
        // Surface the user's failure as the in-chat error box. `alreadyShown` de-dups the
        // API-error-as-assistant-text case; a Stop or a limit isn't a failure; a bg-subagent or
        // peer result is not the user's turn.
        const failed = env.is_error && ownsTurn && !wasInterrupted && (!endReason || endReason.kind === 'failed')
        if (failed && classified) {
          out.push({ type: 'error', message: classified, severity: 'error' })
        } else if (failed && !alreadyShown) {
          out.push({ type: 'error', message: env.result ?? 'The request failed.', severity: 'error' })
        }
        // The authoritative window changed (e.g. a model switch corrected 200K↔1M) but no
        // usage streamed to re-emit it. Push a corrected usage so the ring rescales instead
        // of holding the stale denominator until the next turn streams.
        if (windowChanged && this.lastUsed > 0) {
          this.lastWindow = this.contextWindow
          out.push({
            type: 'context-usage',
            usedTokens: this.lastUsed,
            contextWindow: this.contextWindow,
            usedPercent: Math.min(100, Math.round((this.lastUsed / this.contextWindow) * 100)),
            measured: this.windowMeasured
          })
        }
        return out
      }
      case 'rate_limit_event': {
        const info = env.rate_limit_info
        const status = info?.status
        if (status !== 'allowed' && status !== 'allowed_warning' && status !== 'rejected') return []
        const rateLimit: RateLimit = {
          status,
          resetsAt: typeof info?.resetsAt === 'number' ? info.resetsAt : undefined,
          window: info?.rateLimitType,
          utilization: typeof info?.utilization === 'number' ? info.utilization : undefined,
          extraUsage: info?.isUsingOverage === true || info?.overageStatus === 'allowed' || info?.overageStatus === 'allowed_warning'
        }
        return [{ type: 'rate-limit', info: rateLimit }]
      }
      case 'command_lifecycle':
        if (env.command_uuid && this.stamped.has(env.command_uuid)) {
          if (env.state === 'cancelled') {
            this.unanswered.delete(env.command_uuid)
            this.sentNow.delete(env.command_uuid)
            this.retire([env.command_uuid])
          }
          // The CLI can put a prompt back at the front of its queue under the same uuid, to run in a later turn.
          if (env.state === 'queued') this.accept(env.command_uuid)
          return []
        }
        // Brackets a peer-triggered turn, or a scheduled one, which no peer sent. `started` fires before the reply, so
        // the placeholder lands above it; the terminal state sweeps a placeholder that never resolved.
        if (env.state === 'started') return env.wakeup_source ? [] : [{ type: 'peer-pending' }]
        if (env.state === 'completed' || env.state === 'cancelled') return [{ type: 'peer-lifecycle-end' }]
        return []
      default:
        return []
    }
  }

  private mapSystem(env: RawEnvelope): DomainEvent[] {
    if (env.subtype === 'init') {
      // Seed the context window from the model id (refined later by the result). The CLI echoes a native-1M
      // model without the [1m] it was spawned with, so the spawned id names the window.
      const echo = env.model ?? ''
      this.contextWindow = contextWindowForModel(this.model.replace(/\[1m\]$/i, '') === echo ? this.model : echo)
      this.model = env.model ?? ''
      const auto = env.memory_paths?.auto
      return [
        {
          type: 'session-init',
          sessionId: env.session_id ?? '',
          model: env.model ?? '',
          cwd: env.cwd ?? '',
          permissionMode: env.permissionMode ?? '',
          tools: env.tools ?? [],
          mcpServers: liveMcp(env.mcp_servers),
          autoMemory: typeof auto === 'string' && isAbsolute(auto) ? auto : null
        }
      ]
    }
    // Background-task lifecycle. A backgrounded task (Bash run_in_background, or a
    // backgrounded subagent) keeps running AFTER the turn's `result` fires, so we
    // surface these as their own events rather than folding into turn-level busy.
    switch (env.subtype) {
      case 'model_fallback': {
        // Init seeded the chosen model's window; the turn runs in the fallback's, and the result measures that.
        if (env.parent_tool_use_id || typeof env.fallback_model !== 'string' || !env.fallback_model) return []
        this.fallback = env.fallback_model
        this.contextWindow = contextWindowForModel(env.fallback_model)
        this.windowMeasured = false
        const original = typeof env.original_model === 'string' ? env.original_model : ''
        return [{ type: 'model-fallback', model: env.fallback_model, original, trigger: typeof env.trigger === 'string' ? env.trigger : '' }]
      }
      case 'api_retry': {
        const kind = env.origin?.kind
        if (env.parent_tool_use_id || kind === 'task-notification' || kind === 'peer') return []
        if (typeof env.attempt !== 'number' || typeof env.max_retries !== 'number') return []
        return [
          {
            type: 'api-retry',
            attempt: env.attempt,
            maxRetries: env.max_retries,
            delayMs: env.retry_delay_ms ?? 0,
            status: env.error_status ?? null
          }
        ]
      }
      case 'task_started':
        // Only TRUE background work (Bash run_in_background = task_type 'local_bash')
        // belongs in the background tray. Subagents (task_type 'local_agent') run in
        // the foreground turn and are ALREADY shown as Agent tool cards; tracking
        // them here too would double-count them AND fire a spurious completion toast
        // when the subagent finishes. Record the local_bash ids so the later task
        // events (which lack a reliable task_type) can be gated too. A WebSocket Monitor
        // ('monitor_ws') carries no is_backgrounded and is always background work.
        if (env.task_id && (env.task_type === 'local_bash' || env.task_type === 'monitor_ws')) {
          this.taskMeta.set(env.task_id, { toolUseId: env.tool_use_id, description: env.description, taskType: env.task_type })
          // The CLI also registers a foreground shell after a couple of seconds, so it can be moved
          // to the background. It's still the turn's own tool card until that move.
          if (env.is_backgrounded === false) return []
          this.bgTaskIds.add(env.task_id)
          return [
            {
              type: 'bg-task-started',
              taskId: env.task_id,
              toolUseId: env.tool_use_id,
              description: env.description ?? 'Background task',
              taskType: env.task_type,
              runId: env.run_id
            }
          ]
        }
        // A dynamic workflow (ultracode): its own task type + progress stream.
        if (env.task_id && env.task_type === 'local_workflow') {
          this.workflowIds.add(env.task_id)
          return [
            {
              type: 'workflow-started',
              taskId: env.task_id,
              toolUseId: env.tool_use_id,
              name: env.workflow_name ?? 'workflow',
              description: env.description ?? 'Dynamic workflow'
            }
          ]
        }
        // Record every local_agent's meta up front (see taskMeta) so a later
        // background move can recover a tray handle for it.
        if (env.task_id && env.task_type === 'local_agent') {
          this.taskMeta.set(env.task_id, { toolUseId: env.tool_use_id, description: env.description, taskType: 'local_agent' })
        }
        // A BACKGROUNDED subagent earns a tray handle (keyed by the Agent tool_use id so the
        // row opens its transcript). Backgrounded-ness = `is_backgrounded` (2.1.243+) or, as
        // a fallback, membership in bgAgentTaskIds from a preceding background_tasks_changed
        // snapshot. A foreground subagent matches neither and falls through to `return []`,
        // unchanged, so no double-count or toast.
        if (
          env.task_id &&
          env.task_type === 'local_agent' &&
          (env.is_backgrounded === true || this.bgAgentTaskIds.has(env.task_id))
        ) {
          this.bgSubagentIds.add(env.task_id)
          // Drop the snapshot id (bgAgentTaskIds has no other reclamation path); a later
          // snapshot can re-add a still-running id, so growth stays bounded.
          this.bgAgentTaskIds.delete(env.task_id)
          return [
            {
              type: 'bg-task-started',
              taskId: env.task_id,
              toolUseId: env.tool_use_id,
              description: env.description ?? 'Background subagent',
              taskType: env.task_type,
              runId: env.run_id
            }
          ]
        }
        return []
      case 'task_progress': {
        const agent = env.task_id ? this.taskMeta.get(env.task_id) : undefined
        if (env.task_id && agent?.taskType === 'local_agent') {
          const toolUses = env.usage?.tool_uses
          const activity = env.description?.replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 300)
          return agent.toolUseId && (typeof toolUses === 'number' || activity)
            ? [{ type: 'agent-usage', taskId: env.task_id, toolUseId: agent.toolUseId, toolUses, activity: activity || undefined }]
            : []
        }
        // Live workflow phase/agent tree. workflow_progress[] mixes workflow_phase +
        // workflow_agent items; split them (agents group under phases by phaseIndex).
        if (!env.task_id || !this.workflowIds.has(env.task_id) || !Array.isArray(env.workflow_progress)) {
          return []
        }
        const { phases, agents } = workflowProgressOf(env.workflow_progress)
        return [
          {
            type: 'workflow-progress',
            taskId: env.task_id,
            phases,
            agents
          }
        ]
      }
      case 'task_updated': {
        // A subagent or shell moved to the background AFTER its task_started (auto-background
        // timer, or a client `background_tasks` request) arrives here with patch.is_backgrounded and
        // no fresh task_started to promote it. Give it the tray handle now from its meta.
        if (
          env.patch?.is_backgrounded === true &&
          env.task_id &&
          !this.bgSubagentIds.has(env.task_id) &&
          !this.bgTaskIds.has(env.task_id)
        ) {
          const meta = this.taskMeta.get(env.task_id)
          const shell = meta?.taskType === 'local_bash'
          ;(shell ? this.bgTaskIds : this.bgSubagentIds).add(env.task_id)
          return [
            {
              type: 'bg-task-started',
              taskId: env.task_id,
              toolUseId: meta?.toolUseId,
              description: meta?.description ?? (shell ? 'Background task' : 'Background subagent'),
              taskType: shell ? 'local_bash' : 'local_agent',
              runId: env.run_id
            },
            { type: 'bg-task-updated', taskId: env.task_id, status: env.patch?.status }
          ]
        }
        // Tracked bg work only: local_bash tasks OR backgrounded subagents. A
        // FOREGROUND subagent's update is not tray work → dropped.
        return env.task_id && (this.bgTaskIds.has(env.task_id) || this.bgSubagentIds.has(env.task_id))
          ? [{ type: 'bg-task-updated', taskId: env.task_id, status: env.patch?.status }]
          : []
      }
      case 'task_notification': {
        // A workflow's terminal notification → workflow-ended (its own path).
        if (env.task_id && this.workflowIds.has(env.task_id)) {
          if (env.status === 'killed' || env.status === 'completed' || env.status === 'failed' || env.status === 'stopped') {
            this.workflowIds.delete(env.task_id)
          }
          return [{ type: 'workflow-ended', taskId: env.task_id, status: env.status, summary: env.summary }]
        }
        // Release the task's meta on a terminal status (trayed or not) so the map
        // doesn't retain an entry per foreground subagent or shell.
        if (env.task_id && (env.status === 'killed' || env.status === 'completed' || env.status === 'failed' || env.status === 'stopped')) {
          this.taskMeta.delete(env.task_id)
        }
        // Only tracked bg tasks (local_bash OR backgrounded subagent) get a completion
        // toast; a foreground subagent finishing must NOT. Drop the id from its set on a
        // terminal status so it can't linger.
        const tracked =
          Boolean(env.task_id) &&
          (this.bgTaskIds.has(env.task_id as string) || this.bgSubagentIds.has(env.task_id as string))
        if (!tracked) return []
        if (env.status === 'killed' || env.status === 'completed' || env.status === 'failed' || env.status === 'stopped') {
          this.bgTaskIds.delete(env.task_id as string)
          this.bgSubagentIds.delete(env.task_id as string)
        }
        return [
          {
            type: 'bg-task-notification',
            taskId: env.task_id as string,
            status: env.status,
            summary: env.summary,
            durationMs: env.usage?.duration_ms,
            runId: env.run_id
          }
        ]
      }
      case 'background_tasks_changed': {
        // This snapshot is ALSO the reliable signal that a local_agent subagent was
        // backgrounded (foreground subagents never appear here). Record those task_ids so
        // the imminent task_started can promote them to a tray handle (the snapshot fires
        // BEFORE task_started, verified live). Note the snapshot's task objects carry
        // task_id + task_type but NOT tool_use_id (that comes on task_started).
        const tasks = Array.isArray(env.tasks) ? env.tasks : []
        this.inFlight = tasks.length > 0
        for (const t of tasks) {
          if (t && t.task_id && t.task_type === 'local_agent') this.bgAgentTaskIds.add(t.task_id)
        }
        // Snapshot the running list, keeping ids we track in the tray: local_bash bg
        // shells AND backgrounded subagents. The CLI's raw list can also include
        // foreground agent tasks we don't tray, and those are filtered out.
        return [
          {
            type: 'bg-tasks-changed',
            taskIds: tasks
              .map((t) => t?.task_id)
              .filter(
                (x): x is string =>
                  Boolean(x) &&
                  (this.bgTaskIds.has(x as string) || this.bgSubagentIds.has(x as string))
              )
          }
        ]
      }
      case 'status': {
        const out: DomainEvent[] = []
        if (env.status === 'compacting') out.push({ type: 'compact-status', state: 'running' })
        else if (typeof env.compact_result === 'string') {
          const done = env.compact_result === 'success'
          out.push({ type: 'compact-status', state: done ? 'done' : 'failed', ...(!done && env.compact_error ? { error: env.compact_error } : {}) })
        }
        // A live permission-mode switch arrives as a status envelope carrying the new
        // permissionMode; the status:'requesting' heartbeats carry none, so the field's
        // presence is the gate. Surfacing it lets the chip track a model-driven switch.
        if (typeof env.permissionMode === 'string' && env.permissionMode) {
          out.push({ type: 'permission-mode-changed', mode: env.permissionMode })
        }
        return out
      }
      case 'compact_boundary': {
        const meta = env.compact_metadata
        if (typeof meta?.post_tokens !== 'number') return []
        const post = meta.post_tokens
        this.lastUsed = post
        this.lastWindow = this.contextWindow
        return [
          {
            type: 'compact-boundary',
            trigger: meta.trigger ?? 'manual',
            preTokens: meta.pre_tokens ?? 0,
            postTokens: post
          },
          {
            type: 'context-usage',
            usedTokens: post,
            contextWindow: this.contextWindow,
            usedPercent: Math.min(100, Math.round((post / this.contextWindow) * 100)),
            measured: this.windowMeasured
          }
        ]
      }
      // The CLI pairs this with a system/notification key 'plain-mode' carrying the same news. That one stays
      // unmapped (default below), or the downgrade would show twice.
      case 'informational': {
        if (typeof env.content !== 'string' || !env.content.trim()) return []
        // /clear isn't runnable in Clui, and a new session in the same folder is the honest swap.
        if (PLAIN_MODE.test(env.content.trim()))
          return [{ type: 'cli-message', blocked: false, text: PLAIN_MODE_TEXT, level: 'warning', remedy: 'new-session' }]
        const msg = parseCliMessage(env.content, !!env.prevent_continuation)
        return [env.level === 'warning' ? { ...msg, level: 'warning' } : msg]
      }
      case 'ui_status':
      case 'ui_toast':
      case 'ui_log':
        return this.mapPluginUi(env)
      case 'permission_denied':
        if (env.tool_use_id) {
          this.deniedBy.set(env.tool_use_id, {
            source: sourceOf(env.decision_reason_type),
            ...(env.decision_reason ? { reason: env.decision_reason } : {}),
            ...(env.decision_reason_code ? { code: env.decision_reason_code } : {})
          })
        }
        return []
      case 'permission_check_status':
        return env.tool_use_id ? [{ type: 'permission-check', toolUseId: env.tool_use_id, checking: env.status === 'checking' }] : []
      case 'thinking_tokens': {
        if (typeof env.estimated_tokens !== 'number') return []
        const now = Date.now()
        if (now - this.lastThinkingEmitMs < 500) return []
        this.lastThinkingEmitMs = now
        return [{ type: 'thinking-tokens', estimated: env.estimated_tokens }]
      }
      case 'commands_changed': {
        const commands = normalizeSlashCommands(env.commands)
        return commands.length ? [{ type: 'slash-commands', commands }] : []
      }
      default:
        return []
    }
  }

  private mapPluginUi(env: RawEnvelope): DomainEvent[] {
    if (typeof env.uuid === 'string') {
      if (this.seenUiUuids.has(env.uuid)) return []
      // Bounded, on the bet that a duplicate lands close behind its original.
      if (this.seenUiUuids.size >= 256) this.seenUiUuids.delete(this.seenUiUuids.values().next().value as string)
      this.seenUiUuids.add(env.uuid)
    }
    if (env.text != null && typeof env.text !== 'string') return []
    const plugin = sanitizePluginName(env.plugin)
    const text = typeof env.text === 'string' ? sanitizePluginText(env.text) : ''
    if (env.subtype === 'ui_status') return [{ type: 'mod-status', plugin, text: text.trim() ? text : null }]
    if (!text.trim()) return []
    if (env.subtype === 'ui_log') return [{ type: 'mod-log', plugin, text }]
    const timeoutMs = typeof env.timeout_ms === 'number' && Number.isFinite(env.timeout_ms) ? env.timeout_ms : 4000
    return [{ type: 'mod-toast', plugin, text, timeoutMs }]
  }

  private mapStreamEvent(env: RawEnvelope): DomainEvent[] {
    const ev = env.event
    if (!ev) return []
    switch (ev.type) {
      case 'message_start':
        this.streamedTextSinceStart = false
        return [{ type: 'message-start' }]
      case 'content_block_start': {
        const cb = ev.content_block
        if (cb?.type === 'tool_use' && cb.id) {
          if (typeof ev.index === 'number') this.indexToToolId.set(ev.index, cb.id)
          this.toolInputJson.set(cb.id, '')
          return [{ type: 'tool-use-start', id: cb.id, name: cb.name ?? '' }]
        }
        return []
      }
      case 'content_block_delta': {
        const d = ev.delta
        if (!d) return []
        if (d.type === 'text_delta' && d.text) {
          this.streamedTextSinceStart = true
          this.turnText += d.text
          return [{ type: 'text-delta', text: d.text }]
        }
        if (d.type === 'thinking_delta' && d.thinking)
          return [{ type: 'thinking-delta', text: d.thinking }]
        if (d.type === 'input_json_delta' && typeof ev.index === 'number') {
          const id = this.indexToToolId.get(ev.index)
          if (id) {
            const partial = d.partial_json ?? ''
            this.toolInputJson.set(id, (this.toolInputJson.get(id) ?? '') + partial)
            return [{ type: 'tool-use-input-delta', id, partialJson: partial }]
          }
        }
        return []
      }
      case 'content_block_stop': {
        if (typeof ev.index !== 'number') return []
        const id = this.indexToToolId.get(ev.index)
        if (id) {
          const jsonStr = this.toolInputJson.get(id) ?? ''
          this.indexToToolId.delete(ev.index)
          this.toolInputJson.delete(id)
          let input: unknown = {}
          try {
            input = jsonStr ? JSON.parse(jsonStr) : {}
          } catch {
            input = { _raw: jsonStr }
          }
          return [{ type: 'tool-use-stop', id, input }]
        }
        return []
      }
      case 'message_delta':
        return [{ type: 'turn-complete', stopReason: ev.delta?.stop_reason ?? null }]
      default:
        return []
    }
  }

  /** Clui's copy for this turn's API error when it can name the real fix, else null (the
   *  caller keeps the CLI's own text). Model access is checked first: the CLI tags a Bedrock
   *  model-access 403 as `refresh_command` (captured live, 2.1.284), so the credential copy
   *  would send the user to refresh credentials that already work. */
  private classifiedError(resultStatus?: number, resultCategory?: string): string | null {
    const err = this.apiError
    const status = err?.status ?? resultStatus
    // A listed model the account isn't entitled to fails with this category and a 403, whether or not
    // its error text reached the stream.
    const deniedModel = resultCategory === 'provider_credentials' && status === 403
    if (!err && !deniedModel) return null
    const info = deriveModelInfo(this.model)
    const subject = info.family === 'unknown' ? 'This model' : info.label
    if (deniedModel || err?.remedy === 'model_access' || (status === 403 && MODEL_ACCESS_TEXT.test(providerMessage(err?.text ?? '')))) {
      return `${subject} isn't enabled on your AWS account in this region. Switch to another model, or ask your AWS admin to enable it in Amazon Bedrock.`
    }
    // The region's inference profiles name the model differently, and the CLI's copy offers a --model flag.
    const suggested = status === 400 ? SUGGESTED_MODEL.exec(err?.text ?? '') : null
    if (suggested) {
      return `${subject} isn't offered in this AWS region. Choose a model in the model picker, then send your message again. Bedrock suggests ${suggested[1]}.`
    }
    if (err?.remedy === 'refresh_command') {
      const command = /`([^`]+)`/.exec(err.text)?.[1] ?? 'your AWS sign-in command'
      return `Your AWS sign-in has expired. Run ${command} in a terminal, then send your message again.`
    }
    // The CLI's own copy points at /login, which Clui doesn't offer.
    if (err?.category === 'authentication_failed' && err.text.startsWith('Not logged in')) {
      return "You're not signed in to Claude. Run claude auth login in a terminal, or export your Bedrock or Vertex variables from your shell profile, then start a new session."
    }
    return null
  }

  /** The CLI's own messages (API errors) name the model `<synthetic>`, so they are no reply. */
  private repliedBy(env: RawEnvelope): DomainEvent[] {
    const id = env.message?.model
    if (!id || id === '<synthetic>' || env.is_api_error_message) return []
    const model = modelKey(id)
    if (this.replied.has(model)) return []
    this.replied.add(model)
    return [{ type: 'model-replied', model }]
  }

  /** Blocks are emitted in block order so the transcript renders text and tool cards
   *  in true stream order. Agent/Task tool_use maps to `subagent-nested` (a spawned
   *  child), any other tool_use to `subagent-tool`. */
  private mapSubagentMessage(env: RawEnvelope): DomainEvent[] {
    const parentToolUseId = env.parent_tool_use_id
    if (!parentToolUseId) return []
    const role = env.message?.role === 'user' ? 'user' : 'assistant'
    const out = env.type === 'assistant' ? this.repliedBy(env) : []
    const content = env.message?.content
    if (!Array.isArray(content)) return out
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        out.push({ type: 'subagent-message', parentToolUseId, role, kind: 'text', text: block.text })
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        out.push({ type: 'subagent-message', parentToolUseId, role, kind: 'thinking', text: block.thinking })
      } else if (
        block.type === 'tool_use' &&
        typeof block.id === 'string' &&
        (block.name === 'Agent' || block.name === 'Task')
      ) {
        // Nesting: this subagent spawned a CHILD subagent. Surface it as a nested
        // marker so the UI can render an "Agent →" card inside this transcript that opens
        // the child's own forwarded transcript (which streams under block.id = its PTU).
        // Its text/thinking flow via subagent-message above; dropping this block instead
        // makes nesting invisible in the UI.
        const input = (block.input ?? {}) as { description?: unknown; subagent_type?: unknown }
        out.push({
          type: 'subagent-nested',
          parentToolUseId,
          childToolUseId: block.id,
          name: block.name,
          description: typeof input.description === 'string' ? input.description : undefined,
          subagentType: typeof input.subagent_type === 'string' ? input.subagent_type : undefined
        })
      } else if (block.type === 'tool_use' && typeof block.id === 'string') {
        // A plain tool the subagent ran (Bash, Read, Edit, …). Surfaced so a subagent
        // that shells a slow command isn't silent until its summary lands.
        out.push({
          type: 'subagent-tool',
          parentToolUseId,
          toolUseId: block.id,
          name: block.name ?? '',
          input: block.input ?? {}
        })
      } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        // The forwarded result arrives in a later `user`-role envelope; the renderer
        // matches it to the card by toolUseId (same id-matching as the main thread).
        out.push({
          type: 'subagent-tool-result',
          parentToolUseId,
          toolUseId: block.tool_use_id,
          content: stringifyResultContent(block.content),
          isError: Boolean(block.is_error)
        })
      }
    }
    return out
  }

  private mapUser(env: RawEnvelope): DomainEvent[] {
    const content = env.message?.content
    if (!Array.isArray(content)) return []
    const out: DomainEvent[] = []
    const toolUses = typeof env.tool_use_result === 'object' ? env.tool_use_result?.totalToolUseCount : undefined
    const resolvedModel = typeof env.tool_use_result === 'object' ? env.tool_use_result?.resolvedModel : undefined
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_result' && block.tool_use_id) {
        const meta = env.tool_result_meta?.find((m) => m?.id === block.tool_use_id)
        const kind = meta?.non_execution_kind
        const text = stringifyResultContent(block.content)
        const notRun = notRunOf(kind, text)
        const needsAuth = needsAuthOf(meta?.remedy, !!meta?.rewritten_by_plugin)
        const resultParts = resultPartsOf(meta?.parts)
        out.push({
          type: 'tool-result',
          toolUseId: block.tool_use_id,
          content: text,
          isError: Boolean(block.is_error),
          ...(kind && STOP_KINDS.has(kind) && (this.interrupted || this.sentNow.size > 0) ? { stopped: true } : notRun ? { notRun } : {}),
          ...(typeof toolUses === 'number' ? { toolUses } : {}),
          ...(typeof resolvedModel === 'string' && resolvedModel ? { resolvedModel } : {}),
          ...(needsAuth ? { needsAuth } : {}),
          ...(resultParts ? { resultParts } : {})
        })
      }
    }
    return out
  }

  private attribute(raw: NonNullable<RawEnvelope['permission_denials']>): PermissionDenial[] {
    const gated = new Set(this.gated.values())
    return raw.map((d) => {
      const denial: PermissionDenial = { toolName: d.tool_name ?? 'a tool', input: d.tool_input }
      if (isUnchecked(d.auto_mode_unchecked)) denial.unchecked = d.auto_mode_unchecked
      if (!d.tool_use_id) return denial
      const by = this.deniedBy.get(d.tool_use_id) ?? (gated.has(d.tool_use_id) ? { source: 'you' as const } : undefined)
      return by ? { ...denial, ...by } : denial
    })
  }

  private mapControlRequest(env: RawEnvelope): DomainEvent[] {
    const req = env.request
    if (req?.subtype === 'can_use_tool' && env.request_id) {
      if (req.tool_use_id) this.gated.set(env.request_id, req.tool_use_id)
      const agent = req.agent_id ? this.taskMeta.get(req.agent_id) : undefined
      return [
        {
          type: 'permission-request',
          requestId: env.request_id,
          toolName: req.tool_name ?? '',
          input: req.input,
          toolUseId: req.tool_use_id,
          title: req.title,
          displayName: req.display_name,
          description: req.description,
          permissionSuggestions: req.permission_suggestions,
          decisionReason: req.decision_reason,
          decisionReasonType: req.decision_reason_type,
          decisionReasonCode: req.decision_reason_code,
          blockedPath: req.blocked_path,
          suppressAlwaysAllow: req.suppress_always_allow_rule,
          agentToolUseId: agent?.toolUseId,
          agentDescription: agent?.description,
          agentId: agent ? undefined : req.agent_id,
          ...(req.auto_mode_unchecked != null && req.auto_mode_unchecked !== false ? { autoModeUnchecked: true as const } : {})
        }
      ]
    }
    if (req?.subtype === 'elicitation' && env.request_id) {
      return [
        {
          type: 'elicitation-request',
          requestId: env.request_id,
          request: {
            serverName: req.mcp_server_name ?? '',
            message: req.message ?? '',
            // Anything but an explicit url request is a form, the MCP default.
            mode: req.mode === 'url' ? 'url' : 'form',
            url: req.url,
            elicitationId: req.elicitation_id,
            requestedSchema: req.requested_schema
          }
        }
      ]
    }
    return []
  }
}

const PLAIN_MODE = /^Optional API features are off after a refused request\.\s*\/clear turns them back on\.$/
const PLAIN_MODE_TEXT = 'Optional API features are off after a refused request. A new session turns them back on.'

/** How the CLI marks a tool an interrupt ended (2.1.296: a Stop and a Send now cut both report
 *  user-rejected). Only read while Clui's own interrupt is outstanding, since a refused permission
 *  prompt reports user-rejected too. */
const STOP_KINDS = new Set(['user-rejected', 'interrupted', 'cancelled'])

export function liveMcp(raw: unknown): { name: string; status: string }[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((m) =>
    m && typeof m.name === 'string' && typeof m.status === 'string' ? [{ name: m.name, status: m.status }] : []
  )
}

/** Turn ends the CLI reports as non-errors (2.1.296): the turn stopped short, and nothing failed. */
const EARLY_ENDS = new Set(['max_turns', 'aborted_streaming', 'aborted_tools', 'stop_hook_prevented', 'hook_stopped', 'tool_deferred', 'background_requested'])

/** Only a safety check and the classifier need the user to step in; everything else the CLI
 *  can report (rule, hook, mode, workingDir, and any value a bump adds) is the user's own setup. */
function sourceOf(type: string | undefined): DenialSource {
  return type === 'safetyCheck' ? 'safety' : type === 'classifier' ? 'classifier' : 'rule'
}

const UNCHECKED_TAG = ' [auto_mode_unchecked]'

const isUnchecked = (v: unknown): v is UncheckedKind => v === 'no_check_in_session' || v === 'no_verdict'

/** An unknown reason on an error result stays a failure, so a new kind of failure still shows its box. */
function turnEndOf(env: RawEnvelope, stoppedByUser: boolean, cutForMessage: boolean): TurnEnd | undefined {
  const reason = env.terminal_reason
  const detail = env.errors?.[0] ?? ''
  if (stoppedByUser) return { kind: 'stopped' }
  if (cutForMessage) return { kind: 'cut' }
  if (reason === 'max_turns') {
    // The limit is only in the error text, matched against 2.1.296's wording: re-verify on a CLI bump.
    const n = /maximum number of turns \((\d+)\)/.exec(detail)
    return { kind: 'max-turns', limit: n ? Number(n[1]) : undefined }
  }
  if (reason === 'budget_exhausted' || env.subtype === 'error_max_budget_usd') {
    const usd = /\$(\d+(?:\.\d+)?)/.exec(detail)
    return { kind: 'budget', limit: usd ? Number(usd[1]) : undefined }
  }
  // 2.1.337's schema, not yet seen live: auto mode couldn't check some calls, so the CLI marks a
  // finished turn as an error, or a turn it stopped there as error_during_execution. Not a failure: Claude's reply stands.
  if (env.is_error && (env.subtype === 'success' || env.stopped_by_permission_check)) {
    const count = env.permission_denials?.filter((d) => isUnchecked(d.auto_mode_unchecked)).length ?? 0
    const tagged = env.errors?.find((e): e is string => typeof e === 'string' && e.endsWith(UNCHECKED_TAG))
    if (count || tagged) return { kind: 'unchecked', count, ...(tagged ? { detail: tagged.slice(0, -UNCHECKED_TAG.length) } : {}) }
  }
  if (reason && reason !== 'completed' && (EARLY_ENDS.has(reason) || !env.is_error)) return { kind: 'early', reason }
  return env.is_error ? { kind: 'failed' } : undefined
}

interface ApiError {
  status?: number
  remedy?: string
  category?: string
  text: string
}

// An IAM deny on the model ("not authorized to perform … explicit deny") is model access too; an expired
// sign-in reads "security token … expired" instead.
// Terminal escapes a plugin may print: string sequences (OSC, incl. OSC 8 links, plus DCS/SOS/PM/APC)
// ended by BEL or ST, then CSI, then any other ESC sequence. 8-bit C1 introducers count too.
const ESC_STRING = /(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?/g
const ESC_CSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?/g
const ESC_OTHER = /\x1b[ -/]*[0-~]?/g
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g
// Bidi embeddings, overrides, isolates and marks, plus zero-width characters: invisible, and enough to spoof displayed text.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

/** A plugin's text as plain, display-safe characters: only \n and \t survive as controls. */
export function sanitizePluginText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(ESC_STRING, '')
    .replace(ESC_CSI, '')
    .replace(ESC_OTHER, '')
    .replace(CONTROLS, '')
    .replace(INVISIBLE, '')
}

export function sanitizePluginName(raw: unknown): string {
  const name = typeof raw === 'string' ? [...sanitizePluginText(raw).replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim() : ''
  return name || 'unnamed'
}

const MODEL_ACCESS_TEXT = /model access|marketplace|not enabled|enable this model|not authorized to perform|explicit deny/i

const SUGGESTED_MODEL = /run --model (\S+?)\.?$/

// 2.1.337 names the model on some errors: `API Error (claude-x): 400 …`.
const API_ERROR = /API Error(?: \([^)]*\))?:/g

/** The provider's own message, from the CLI's last `API Error:` marker. The CLI's Bedrock
 *  credentials template itself says "check AWS permissions and model access", so matching
 *  the whole text would flag every expired-credentials 403 as a model-access failure. */
export function providerMessage(text: string): string {
  const last = [...text.matchAll(API_ERROR)].at(-1)
  return last ? text.slice(last.index) : text
}

/** tool_result content can be a string or an array of blocks; normalize to text. */
function stringifyResultContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) =>
        b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : ''
      )
      .join('')
  }
  if (content == null) return ''
  return JSON.stringify(content)
}
