/**
 * Typed domain event model for Clui.
 *
 * The `claude` CLI (2.1.206) emits newline-delimited JSON on stdout when run with
 * `--output-format stream-json --include-partial-messages --verbose`. Those raw
 * envelopes are internal and version-dependent. The main process's event mapper
 * (`src/main/cli/event-mapper.ts`) translates them into the small, stable set of
 * `DomainEvent`s below, which are the ONLY shape the renderer ever sees.
 *
 * Keep this list minimal and defensive; never hard-depend on the raw jsonl shape.
 */
import type { CompactionMarker } from './sessions'
import type { EffortChoice } from './settings'
import type { ApiProvider } from './ipc'

/**
 * One entry from the CLI's live task list (Task tool family), read from disk at
 * `~/.claude/tasks/<sessionId>/N.json`. Only the fields the checklist renders are
 * kept; `blockedBy` holds the ids of tasks that gate this one (resolved to their
 * subjects in the UI). The dir exists only while the session is LIVE.
 */
export interface SessionTask {
  id: string
  subject: string
  status: 'created' | 'pending' | 'in_progress' | 'completed'
  /** Present-tense label the CLI shows while a task runs (e.g. "Wiring the store"). */
  activeForm?: string
  /** Ids of tasks that must finish first; non-empty = this task is blocked. */
  blockedBy?: string[]
}

/** An MCP server's `elicitation/create`, relayed by the CLI as a control_request. `requestedSchema`
 *  is form mode's flat JSON schema, passed through unvalidated for the Gate to read. */
export interface ElicitationRequest {
  serverName: string
  message: string
  mode: 'url' | 'form'
  url?: string
  elicitationId?: string
  requestedSchema?: unknown
}

/** The answer the server receives. `content` rides only on a form-mode accept. */
export interface ElicitationResponse {
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, string | number | boolean>
}

/** One slash command from the CLI's `initialize` response (dynamic discovery). */
export interface SlashCommandInfo {
  /** Command name WITHOUT the leading slash (e.g. "compact"). */
  name: string
  description: string
  /** Hint for arguments (e.g. "<model>"), may be empty. */
  argumentHint?: string
  aliases?: string[]
  builtin?: boolean
  /** The owning plugin's name, set only on plugin commands. */
  plugin?: string
}

/** Normalize the CLI's raw `commands[]` (initialize response, `commands_changed`), dropping malformed entries. */
export function normalizeSlashCommands(raw: unknown): SlashCommandInfo[] {
  if (!Array.isArray(raw)) return []
  const out: SlashCommandInfo[] = []
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object') continue
    const c = entry as Record<string, unknown>
    if (typeof c.name !== 'string') continue
    out.push({
      name: c.name,
      description: typeof c.description === 'string' ? c.description : '',
      argumentHint: typeof c.argumentHint === 'string' ? c.argumentHint : undefined,
      aliases: Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === 'string') : undefined,
      builtin: c.builtin === true,
      plugin: typeof c.plugin === 'string' && c.plugin ? c.plugin : undefined
    })
  }
  return out
}

/** A schedule the CLI process will fire (CronCreate, ScheduleWakeup, /loop). It lives in that process's memory only. */
export interface Schedule {
  id: string
  prompt: string
  /** Raw cron. */
  schedule: string
  recurring: boolean
  /** Epoch ms. */
  nextFireAt: number
}

/** A durable job from `<cwd>/.claude/scheduled_tasks.json`. That file holds every session's jobs for the project, and
 *  session_cron_list never lists them (2.1.351). */
export interface SavedSchedule {
  id: string
  prompt: string
  cron: string
  recurring: boolean
  /** Epoch ms; absent when the file's value doesn't parse. */
  createdAt?: number
}

/** `mine` were created by the asking session; `others` by any other, or by none the file names. */
export interface SavedSchedules {
  mine: SavedSchedule[]
  others: SavedSchedule[]
}

/** The schedules in an initialize response's `work_in_flight.session_cron_list`, dropping malformed entries. */
export function schedulesOf(response: unknown): Schedule[] {
  const list = (response as { work_in_flight?: { session_cron_list?: unknown } } | undefined)?.work_in_flight?.session_cron_list
  if (!Array.isArray(list)) return []
  return list.flatMap((c: Record<string, unknown> | null) =>
    c && typeof c.id === 'string' && typeof c.prompt === 'string' && typeof c.next_fire_at === 'number'
      ? [{ id: c.id, prompt: c.prompt, schedule: typeof c.schedule === 'string' ? c.schedule : '', recurring: c.recurring === true, nextFireAt: c.next_fire_at }]
      : []
  )
}

/** An action the CLI suggests alongside a permission request (2.1.245+), e.g.
 *  {type:'setMode', mode:'acceptEdits', destination:'session'}. */
export interface PermissionSuggestion {
  type: string
  mode?: string
  destination?: string
}

/** Who stopped a denied call. `rule` covers everything the user configured: rules, hooks, a
 *  mode, working-directory limits. `you` is a Deny at the permission gate. */
export type DenialSource = 'safety' | 'classifier' | 'rule' | 'you'

/** A tool call the CLI denied this turn. `input` carries the tool's args so the UI can name
 *  what was blocked. `source` is absent when no attribution joined (CLI drift). */
export interface PermissionDenial {
  toolName: string
  input: unknown
  source?: DenialSource
  /** The CLI's decision_reason, verbatim. The envelope's `message` is written for the model, never shown. */
  reason?: string
  /** permission_denied's decision_reason_code. */
  code?: string
  /** Why auto mode couldn't check the call, from the result's permission_denials. */
  unchecked?: UncheckedKind
}

/** Auto mode couldn't check a call, so it didn't run. Not a verdict that it was unsafe. */
export type UncheckedKind = 'no_check_in_session' | 'no_verdict'

/** One model's slice of a turn's usage (a turn can span models via subagents/switches). */
export interface TurnUsageModel {
  /** The CLI's raw modelUsage key. */
  id?: string
  model: string
  provider?: string
  costUSD?: number
  /** How the CLI priced it: 'list' is an estimate from published prices, 'unknown' matched no price.
   *  Absent until priced, which also means list. */
  costBasis?: 'list' | 'managed' | 'unknown'
}

/** A single turn's usage from the result envelope's `model_usage_since_last_result`. Per-turn, distinct from the
 *  cumulative-session context ring and footer cost. */
export interface TurnUsage {
  costUSD?: number
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  thinkingTokens: number
  models: TurnUsageModel[]
}

/** A turn without a costBasis counts as a list-price estimate, which on Bedrock is every turn. */
export function isListPriced(usage: TurnUsage): boolean {
  return usage.models.some((m) => (m.costBasis ?? 'list') === 'list')
}

/** Why a turn stopped short of completing, for the turn's footer. Errors aren't here: they keep the red box. */
export type TurnEnd =
  | { kind: 'stopped' }
  /** Send now interrupted it so Claude could answer the sent message. */
  | { kind: 'cut' }
  | { kind: 'max-turns'; limit?: number }
  | { kind: 'budget'; limit?: number }
  | { kind: 'early'; reason: string }
  | { kind: 'failed' }
  /** Auto mode couldn't check some calls. `count` is 0 when only the error text said so. */
  | { kind: 'unchecked'; count: number; detail?: string }

/** The CLI's `rate_limit_event` info, narrowed to what the banner reads. `resetsAt` is epoch seconds. */
export interface RateLimit {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  resetsAt?: number
  window?: string
  utilization?: number
  extraUsage: boolean
}

/** One agent of a dynamic workflow, as `workflow_progress` and the run's record on disk both carry it. */
export interface WorkflowAgent {
  index: number
  label: string
  phaseIndex: number
  /** The CLI's word: start, progress (running), done, error. */
  state: string
  /** On an `error`: the user stopped this one agent, so it didn't fail. */
  skipped?: boolean
  promptPreview?: string
  agentId?: string
  agentType?: string
  /** Set once the agent starts; tool calls and duration only once it's done. */
  startedAt?: number
  toolCalls?: number
  durationMs?: number
  model?: string
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** Splits a `workflow_progress` list, live or from a run's record, into its phases and agents. */
export function workflowProgressOf(items: readonly unknown[]): { phases: { index: number; title: string }[]; agents: WorkflowAgent[] } {
  const phases: { index: number; title: string }[] = []
  const agents: WorkflowAgent[] = []
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const it = raw as Record<string, unknown>
    const index = num(it.index)
    if (index === undefined) continue
    if (it.type === 'workflow_phase') phases.push({ index, title: text(it.title) ?? `Phase ${index}` })
    else if (it.type === 'workflow_agent')
      agents.push({
        index,
        label: text(it.label) ?? `agent ${index}`,
        phaseIndex: num(it.phaseIndex) ?? 0,
        state: text(it.state) ?? 'running',
        promptPreview: text(it.promptPreview),
        agentId: text(it.agentId),
        agentType: text(it.agentType),
        startedAt: num(it.startedAt),
        toolCalls: num(it.toolCalls),
        durationMs: num(it.durationMs),
        model: text(it.model),
        ...(it.skipped === true ? { skipped: true } : {})
      })
  }
  return { phases, agents }
}

/** What the CLI loads of MEMORY.md (2.1.354): the first 200 lines, then whole lines up to 25,000 bytes. */
export const MEMORY_MAX_LINES = 200
export const MEMORY_MAX_BYTES = 25_000

export type DomainEvent =
  /** Session started; carries the CLI-assigned session id + metadata. */
  | {
      type: 'session-init'
      sessionId: string
      model: string
      cwd: string
      permissionMode: string
      tools: string[]
      /** The MCP servers the CLI loaded for this session, and each one's connection status. */
      mcpServers: { name: string; status: string }[]
      /** The auto memory folder (`memory_paths.auto`, with its trailing slash); null when auto memory is off. */
      autoMemory: string | null
    }
  /** The live slash-command list from the `initialize` control_response. Lets the
   *  composer's `/` menu track the CLI's real commands instead of a hardcoded list.
   *  Includes TUI-only commands the renderer filters out (the CLI carries no
   *  headless-safe flag, so see `isHeadlessSafeCommand`). */
  | { type: 'slash-commands'; commands: SlashCommandInfo[] }
  /** Effort levels by model key, from the initialize response's `models[]`. */
  | { type: 'model-efforts'; efforts: Record<string, EffortChoice[]> }
  /** A respawn finished its handshake. A session that hasn't run a turn emits no init, so this
   *  is what ends a respawn's "Reconnecting…" notice. */
  | { type: 'reconnected' }
  /** The CLI ACKed `initialize`, at spawn (`session-init` waits for the first turn). `provider` is its `account.apiProvider`;
   *  `usageDetails` means it answers `get_usage`. */
  | { type: 'session-ready'; provider?: ApiProvider; usageDetails?: true }
  | { type: 'message-start' }
  /** A streamed chunk of assistant-visible text. `contextUsage` rides the /context command's text. */
  | { type: 'text-delta'; text: string; contextUsage?: ContextUsage }
  /** A streamed chunk of thinking/reasoning text. */
  | { type: 'thinking-delta'; text: string }
  | { type: 'thinking-tokens'; estimated: number }
  /** `error` is the CLI's `compact_error` code on a failure, e.g. `too_few_groups`. */
  | { type: 'compact-status'; state: 'running' | 'done' | 'failed'; error?: string }
  | ({ type: 'compact-boundary' } & CompactionMarker)
  | { type: 'tool-use-start'; id: string; name: string }
  | { type: 'tool-use-input-delta'; id: string; partialJson: string }
  | { type: 'tool-use-stop'; id: string; input: unknown }
  | {
      type: 'tool-result'
      toolUseId: string
      content: string
      isError: boolean
      notRun?: NotRun
      /** A Stop or Send now ended the call while it ran. */
      stopped?: boolean
      /** An Agent call's tool calls and the model it ran on, from its result. */
      toolUses?: number
      resolvedModel?: string
      needsAuth?: NeedsAuth
      resultParts?: ResultPart[]
    }
  /** The live MCP list from `mcp_status`, read while a sign-in waits on the browser. */
  | { type: 'mcp-servers'; servers: { name: string; status: string }[] }
  /** A sign-in Clui was waiting on never reached `connected`: the CLI drops its callback after ~5 minutes. */
  | { type: 'mcp-auth-expired'; server: string }
  /** The chosen model couldn't take this turn, so the `--fallback-model` answers it (`system/model_fallback`, sent every
   *  such turn). `model` is the CLI's id for it and `original` the one it stands in for; `trigger` is
   *  `permission_denied` for an account without access. */
  | { type: 'model-fallback'; model: string; original: string; trigger: string }
  /** A reply, main thread or subagent, came from this model (its modelKey). Sent once per model per process. */
  | { type: 'model-replied'; model: string }
  /** Auto mode's classifier has been deciding on this call for a few seconds (`checking`), or stopped. */
  | { type: 'permission-check'; toolUseId: string; checking: boolean }
  | { type: 'rate-limit'; info: RateLimit }
  /** The current turn finished (one assistant message). */
  | { type: 'turn-complete'; stopReason: string | null }
  /**
   * A dynamic WORKFLOW (ultracode `Workflow` tool) started. task_type
   * 'local_workflow', distinct from local_bash (bg shell) / local_agent
   * (subagent). Drives the workflow tray chip + card. The live phase/agent tree
   * arrives via `workflow-progress` (keyed by the same taskId).
   */
  | {
      type: 'workflow-started'
      taskId: string
      toolUseId?: string
      name: string
      description: string
    }
  /**
   * Live snapshot of a workflow's phase→agent tree (from `system/task_progress`'s
   * `workflow_progress[]`). Emitted ~continuously; the store replaces the workflow's
   * tree with each snapshot. `phases` + `agents` are flat; agents group under a phase
   * by `phaseIndex`. `state` is the raw CLI agent state (start/running/done/failed…).
   */
  | {
      type: 'workflow-progress'
      taskId: string
      phases: { index: number; title: string }[]
      agents: WorkflowAgent[]
    }
  /** A workflow reached a terminal state (from its task_notification). */
  | { type: 'workflow-ended'; taskId: string; status?: string; summary?: string }
  /** A running Agent-tool subagent's tool calls so far and the CLI's line for its current step, from its `task_progress`.
   *  A stop's notification carries none. `toolUseId` is the call that started this run, which for a run SendMessage
   *  resumed is the SendMessage, so the store keys it by the task's Agent call. */
  | { type: 'agent-usage'; taskId: string; toolUseId: string; toolUses?: number; activity?: string }
  /**
   * Forwarded internal output of a RUNNING subagent, unlocked by
   * `initialize {forwardSubagentText:true}`. The CLI streams the subagent's own
   * assistant/user text as envelopes carrying `parent_tool_use_id` (the id of the
   * Agent tool_use that launched it), so these are correlated to a subagent card,
   * NOT the main thread. `role` distinguishes the subagent's own output
   * ('assistant') from its turn inputs ('user'). `kind` marks assistant reasoning
   * ('thinking') vs visible text ('text').
   */
  | {
      type: 'subagent-message'
      parentToolUseId: string
      role: 'assistant' | 'user'
      kind: 'text' | 'thinking'
      text: string
    }
  /**
   * A NON-Agent tool call (Bash, Read, Edit, …) made by a running subagent, from a
   * `tool_use` block in its forwarded message. Rendered as the same collapsed tool
   * card the main transcript uses, in stream order with the subagent's text, so a
   * subagent that shells a long command isn't silent until its summary lands.
   * Agent/Task tool_use blocks are NOT this; they map to `subagent-nested`.
   */
  | {
      type: 'subagent-tool'
      parentToolUseId: string
      toolUseId: string
      name: string
      input: unknown
    }
  /** The result of a subagent's tool call (forwarded `tool_result` block). Matched back
   *  to its `subagent-tool` by `toolUseId`; becomes the card's expandable output. */
  | {
      type: 'subagent-tool-result'
      parentToolUseId: string
      toolUseId: string
      content: string
      isError: boolean
    }
  /**
   * Nesting: a subagent spawned ANOTHER subagent, i.e. a forwarded subagent
   * message (tagged `parentToolUseId`) contained an Agent/Task `tool_use` block. The
   * child's own transcript streams separately under `childToolUseId` (its own PTU), so
   * this event lets the UI render a nested "Agent →" card inside the parent's transcript
   * that drills into the child. Nesting works fg + bg; the disk layout is flat
   * (`subagents/agent-<id>.jsonl`) with a `parentAgentId` sidecar.
   */
  | {
      type: 'subagent-nested'
      parentToolUseId: string
      childToolUseId: string
      name: string
      description?: string
      subagentType?: string
    }
  /** The whole request finished (final result envelope). */
  | {
      type: 'result'
      sessionId: string
      isError: boolean
      result: string | null
      totalCostUsd?: number
      /** True when this result is a backgrounded subagent's COMPLETION turn
       *  (CLI `origin.kind:'task-notification'`), not the user's own turn ending. Its
       *  cost is real (still accrued) but it must NOT clear the composer's `busy`. */
      fromTaskNotification?: boolean
      /** True when this result ends a peer-woken turn (`origin.kind:'peer'`). Like
       *  `fromTaskNotification`: cost is real but it isn't the user's turn, so it must not
       *  clear `busy` or run turn-end side effects. */
      fromPeer?: boolean
      /** Tool calls denied this turn, attributed by source. */
      denials?: PermissionDenial[]
      /** This turn's own usage (already a delta), background and peer turns included. Absent on a local command's result or one without modelUsage. */
      usage?: TurnUsage
      /** The API id of the turn's last main-thread assistant message, which keys its saved usage. */
      messageId?: string
      /** This result answered a message Clui sent, even when a background or peer turn took it in. */
      answersUser?: boolean
      /** The run of the background task whose end woke this turn (`origin.runId`). A Monitor's event turn has none. */
      wokenRunId?: string
      /** A message sent mid-turn hasn't been answered yet, so another turn follows this result. */
      sendNowPending?: boolean
      endReason?: TurnEnd
      durationMs?: number
      /** A local slash command (/usage, /context) ran no model turn, so it has no record to show. */
      localCommand?: boolean
      /** The uuids of Clui's messages this result answered, as the CLI listed them. */
      userMessageUuids?: string[]
      /** No model turn ran (a local command, or a prompt a hook blocked), so a success here is no outcome. */
      quiet?: true
      fellBack?: true
    }
  /** A peer began messaging this session (`command_lifecycle:started`): insert the
   *  anonymous placeholder, backfilled by `peer-message` at the result. */
  | { type: 'peer-pending' }
  /** An inbound peer message resolved (sender + body from `result.origin.kind:'peer'`):
   *  backfill the open placeholder in place, or append if none is open. A subagent's SendMessage to main arrives the
   *  same way; only its origin carries `senderTaskId`, and its `name` is the agent type. */
  | { type: 'peer-message'; from: string; body: string; senderTaskId?: string; name?: string }
  /** The peer turn's `command_lifecycle` ended (completed/cancelled): drop a still-pending
   *  placeholder that never resolved, so a non-peer lifecycle can't leave a phantom. */
  | { type: 'peer-lifecycle-end' }
  /** The CLI wants approval for a tool call. */
  | {
      type: 'permission-request'
      requestId: string
      toolName: string
      input: unknown
      toolUseId?: string
      title?: string
      displayName?: string
      description?: string
      permissionSuggestions?: PermissionSuggestion[]
      decisionReason?: string
      decisionReasonType?: string
      decisionReasonCode?: string
      blockedPath?: string
      suppressAlwaysAllow?: boolean
      /** Set when a subagent asks: its Agent tool_use id (opens its transcript) and task description. */
      agentToolUseId?: string
      agentDescription?: string
      /** A workflow agent's id when it asks: it has no Agent tool call to name. */
      agentId?: string
      /** Auto mode's safety check wasn't available, so the CLI asks instead of refusing. */
      autoModeUnchecked?: true
    }
  /** A notice the CLI shows the user (`system/informational`), in practice a hook's
   *  systemMessage. `blocked` means a UserPromptSubmit hook stopped the prompt, so the
   *  turn ends with no reply; `command` and `prompt` are parsed from that message. */
  | {
      type: 'cli-message'
      text: string
      source?: string
      blocked: boolean
      command?: string
      prompt?: string
      level?: 'warning'
      remedy?: 'new-session'
    }
  /** An MCP server asked the user to continue in the browser (url) or fill a form. */
  | { type: 'elicitation-request'; requestId: string; request: ElicitationRequest }
  /**
   * The CLI withdrew a still-pending permission request (e.g. the turn was
   * interrupted). Correlated by the same `requestId` as the original request; the
   * renderer dismisses that dialog so it doesn't hang.
   */
  | { type: 'permission-cancel'; requestId: string }
  // The session's permission mode changed mid-run (the model entering or leaving plan mode).
  // Carries the CLI's new mode so the composer chip reflects the session's actual mode.
  | { type: 'permission-mode-changed'; mode: string }
  /**
   * Context-window usage update (for the composer's context ring). Computed from
   * the stream's `usage` + the model's `contextWindow`, mirroring how the CLI's
   * statusline derives `context_window.used_percentage`.
   */
  | {
      type: 'context-usage'
      usedTokens: number
      contextWindow: number
      usedPercent: number
      /** The window came from a result's modelUsage; until then it's a guess from the model id. */
      measured: boolean
      /** This request's own cache split, set only from an assistant message's usage. */
      cacheRead?: number
      cacheWrite?: number
    }
  /**
   * A background task (e.g. a Bash `run_in_background` shell, or a backgrounded
   * subagent) started. Backgrounded work is unique in that the turn's `result`
   * fires while it keeps running, so these are tracked separately from the
   * turn-level `busy` flag. `taskId` is stable across its lifecycle events.
   */
  | {
      type: 'bg-task-started'
      taskId: string
      toolUseId?: string
      description: string
      taskType?: string
      /** The CLI's id for this run of the task; the result of the turn its end wakes names it. */
      runId?: string
    }
  /** A background task changed state (status: running | completed | killed | …). */
  | {
      type: 'bg-task-updated'
      taskId: string
      status?: string
      summary?: string
    }
  /**
   * A background task emitted a completion/terminal notification (fired when the
   * task finishes or is stopped), the trigger for the completion toast.
   */
  | {
      type: 'bg-task-notification'
      taskId: string
      status?: string
      summary?: string
      runId?: string
      /** A subagent's running time summed over every run, so a resume's notice carries the total. */
      durationMs?: number
    }
  /** Authoritative snapshot of all currently-running background tasks (ids only). */
  | { type: 'bg-tasks-changed'; taskIds: string[] }
  /**
   * Snapshot of the session's live task list (Task tool family), read from
   * `~/.claude/tasks/<sessionId>/*.json` in the main process. Last-write-wins: the
   * store replaces the whole list each time. Empty array = no tasks (dir absent or
   * cleared), which hides the task puck. Sourced from DISK, not the stream, because
   * the stream only confirms individual changes; disk is the authoritative set.
   */
  | { type: 'task-list'; tasks: SessionTask[] }
  /** Non-fatal error surfaced by the CLI or the wrapper. */
  | {
      type: 'error'
      message: string
      /** 'info' = not a failure → the top notice, not the red in-chat error box. Defaults to
       *  error severity when omitted. */
      severity?: 'error' | 'info'
      /** A status the next session-init resolves, such as a respawn's reconnect. */
      untilInit?: true
    }
  /** The CLI is retrying a failed API request (`system/api_retry`). `status` is null for a
   *  connection error with no HTTP response. */
  | { type: 'api-retry'; attempt: number; maxRetries: number; delayMs: number; status: number | null }
  /** Main, not the CLI: the auto memory's MEMORY.md is past what the CLI loads into a session. `sig` is
   *  `size:mtimeMs`, what a dismissal stores. */
  | { type: 'memory-over'; path: string; lines: number; bytes: number; sig: string }
  /** The CLI couldn't parse its global config before init, so this process is about to exit. `backup` is false when the
   *  CLI found no backup to restore from. */
  | { type: 'config-corrupt'; path: string; backup: boolean }
  /** The underlying CLI process exited. */
  | { type: 'process-exit'; code: number | null }
  /** A user's own Claude Code plugin writing to the UI (`system/ui_status|ui_toast|ui_log`).
   *  `plugin` and `text` are sanitized in main and stay untrusted plain text. A status is one line per
   *  plugin that its next call replaces; null clears it. */
  | { type: 'mod-status'; plugin: string; text: string | null }
  | { type: 'mod-toast'; plugin: string; text: string; timeoutMs: number }
  | { type: 'mod-log'; plugin: string; text: string }
  /** A respawn's child replaced the one it killed. Its exit never reaches the renderer as `process-exit`, so this is
   *  what ends the background work that died with it. The new child starts with no plugin status and the CLI never
   *  replays it. */
  | { type: 'process-replaced'; midTurn: boolean }
  /** A failed live effort change holds its respawn while a turn runs, then while background tasks do, since the
   *  respawn would kill them. `effort` is the target and `running` what the process runs meanwhile (null: launched
   *  with no --effort). Sent again when the reason or target changes. `waitingOn: null` ends it, with `effort` the
   *  one the process runs from then on: sent right before the respawn, or when the user picks `running` again. A
   *  `process-exit` ends it too. */
  | { type: 'effort-deferred'; effort: string; running: string | null; waitingOn: EffortWait | null }
  /** The process's full schedule list, read from initialize at spawn and again after each change or fire. */
  | { type: 'schedules'; schedules: Schedule[] }

export type EffortWait = 'turn' | 'background'

export type CliMessage = Extract<DomainEvent, { type: 'cli-message' }>

/** The agent id an Agent result names, the one SendMessage and the CLI's task events use. Line-anchored: the CLI
 *  indents a foreground agent's report above it, so a report can't forge it. */
export const agentIdOf = (result?: string): string | null => /^agentId: ([\w-]+)/m.exec(result ?? '')?.[1] ?? null

/** A call that never ran: auto mode's classifier didn't answer (`unchecked`), or Claude's reply also asked a
 *  question, so the CLI paused the turn before this call (`skipped`, 2.1.345). */
export type NotRun = 'unchecked' | 'skipped'

/** A call failed because its MCP server needs the person to sign in (`remedy.kind: 'mcp_needs_auth'`). `only`: the
 *  result text is the CLI's sign-in advice and nothing else, so Clui may word it itself. */
export interface NeedsAuth {
  server: string
  only: boolean
}

/** The live `tool_result_meta[].remedy` or the jsonl's `toolResultRemedy`. A tool belongs to one server, so the
 *  remedy names one. `rewritten`: a plugin rewrote the result text, which takes back the leave to word it. */
export function needsAuthOf(remedy: unknown, rewritten: boolean): NeedsAuth | undefined {
  if (!remedy || typeof remedy !== 'object') return undefined
  const { kind, servers, sign_in } = remedy as { kind?: unknown; servers?: unknown; sign_in?: unknown }
  const server = kind === 'mcp_needs_auth' && Array.isArray(servers) ? servers[0] : undefined
  return typeof server === 'string' && server ? { server, only: sign_in === 'only' && !rewritten } : undefined
}

/** The live `tool_result_meta[].parts` or the jsonl's `toolResultParts`: the result text's slices in order. The CLI
 *  leaves them out when a hook or plugin changed the result. Kinds and lengths are checked against the text where
 *  they're read. */
export interface ResultPart {
  kind: string
  length: number
}

export function resultPartsOf(raw: unknown): ResultPart[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined
  const ok = raw.every((p) => p && typeof p === 'object' && typeof p.kind === 'string' && Number.isInteger(p.length) && p.length >= 0)
  return ok ? raw.map((p: ResultPart) => ({ kind: p.kind, length: p.length })) : undefined
}

/** The typed /context report: `context_usage` on its assistant envelope, `contextUsage` on its jsonl local_command
 *  record (2.1.353). Unchecked here; contextFromUsage validates it before anything renders from it. */
export interface ContextUsage {
  model?: unknown
  total_tokens?: unknown
  raw_max_tokens?: unknown
  categories?: unknown
}

/** Only the fields the card reads, so the skills and agents lists don't cross IPC. */
export function contextUsageOf(raw: unknown): ContextUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { model, total_tokens, raw_max_tokens, categories } = raw as ContextUsage
  return { model, total_tokens, raw_max_tokens, categories }
}

export const sentence = (text: string): string => {
  const t = text.trim()
  return t && !/[.!?]$/.test(t) ? `${t}.` : t
}

/** The CLI's advice points at `/mcp`, which can't sign in headless. */
export const withoutMcpAdvice = (text: string): string => sentence(text.replace(/\s*\(run \/mcp to re-authenticate\)\.?$/, ''))

/** `kind` is the live `non_execution_kind` or the jsonl's `toolDenialKind`. A skip is told by its text, since
 *  `cancelled` alone also covers calls a Stop ended. */
export function notRunOf(kind: unknown, content: string): NotRun | undefined {
  if (kind === 'automode-unavailable') return 'unchecked'
  if (content.startsWith('[Tool call skipped: the turn paused before this call ran')) return 'skipped'
  return undefined
}

/** Splits the CLI's hook wording into its parts: `<Event>[:<matcher>] says: <message>` for a
 *  systemMessage, and for a blocking UserPromptSubmit hook
 *  `<Event> operation blocked by hook:\n[<command>]: <reason>\n\n\nOriginal prompt: <prompt>`.
 *  Wording the patterns don't match is shown whole. The live stream and a resumed transcript
 *  both carry this text, so both parse it here. */
export function parseCliMessage(content: string, blocked: boolean): CliMessage {
  const block = /^(\S+) operation blocked by hook:\n\[([\s\S]*?)\]: ([\s\S]*?)\n+Original prompt: ([\s\S]*)$/.exec(content)
  if (block) return { type: 'cli-message', blocked: true, source: block[1], command: block[2], text: block[3].trim(), prompt: block[4] }
  const says = /^(\S+) says: ([\s\S]*)$/.exec(content)
  if (says) return { type: 'cli-message', blocked, source: says[1], text: says[2].trim() }
  return { type: 'cli-message', blocked, text: content.trim() }
}
