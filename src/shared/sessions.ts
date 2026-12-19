/**
 * Shared types for session history.
 */
import type { ContextUsage, NeedsAuth, NotRun, ResultPart, TurnUsage } from './events'

/** One past session, summarized from its on-disk `.jsonl`. */
export interface SessionSummary {
  /** CLI session id (the `.jsonl` filename stem). */
  id: string
  /** Display title: sidecar rename → customTitle → first user message → id. */
  title: string
  /** True if the title came from the app's sidecar rename map. */
  renamed: boolean
  /** A HARD title (sidecar rename or on-disk customTitle), absent for a derived one. On
   *  resume it's re-asserted as the CLI `-n` so the session stays peer-discoverable
   *  under this name. */
  hardTitle?: string
  /** Cumulative cost read from the transcript's last cost-state record. Null if the
   *  session has no completed turn on disk. */
  costUsd: number | null
  /** Absolute workspace path (from the jsonl `cwd`), authoritative. */
  cwd: string
  /** Project slug (the parent directory name under ~/.claude/projects). */
  projectSlug: string
  /** ISO timestamp of the first event, if known. */
  firstTimestamp: string | null
  /** ISO timestamp of the last event, if known. */
  lastTimestamp: string | null
  /** File mtime (ms): last activity. */
  mtimeMs: number
  /**
   * Session creation time (ms): file birthtime, falling back to the first
   * event's timestamp, then mtime. Immutable, so ordering by it is stable across
   * resume (which bumps mtime) and deletes.
   */
  createdMs: number
  /** Count of user+assistant messages (approximate). */
  messageCount: number
}

/** Sessions grouped by their workspace/project for the sidebar. */
export interface ProjectGroup {
  /** Absolute workspace path (best-effort; falls back to the slug). */
  cwd: string
  /** Human label (basename of cwd). */
  label: string
  /**
   * Whether the workspace folder is still on disk. A transcript outlives its folder
   * (deleted, moved, or a /tmp dir the OS reaped), and the CLI can't spawn into a missing
   * cwd, so resume and branch are impossible while export and delete still work. One stat
   * per GROUP rather than per session, inside a scan that already reads every file.
   */
  exists: boolean
  sessions: SessionSummary[]
}

/**
 * A reconstructed transcript message for rendering resumed history. Mirrors the
 * renderer's ChatMessage/ToolCall so history and live-streamed turns render the
 * same way. Built defensively from the version-dependent `.jsonl`; display only.
 */
export interface HistoryToolCall {
  id: string
  name: string
  input: unknown
  result?: string
  isError?: boolean
  notRun?: NotRun
  needsAuth?: NeedsAuth
  resultParts?: ResultPart[]
  /** Agent/Task calls only: launched in the background, the history message count when its completion notice
   *  arrived, how long it ran, how many tool calls it made and the model the CLI ran it on. */
  background?: true
  notifiedAt?: number
  durationMs?: number
  toolUses?: number
  resolvedModel?: string
  /** Monitor calls only, read off their notices: how the monitor ended (a Stop, a socket close and a timeout all
   *  read completed on disk) and how many events woke Claude. */
  monitorEnd?: 'completed' | 'failed'
  wakes?: number
}

/** A background task whose end woke Claude for a turn of its own. A `running` monitor is a
 *  provisional guess, made when a turn starts on its own while monitors watch. */
export interface WokenTask {
  kind: 'agent' | 'command' | 'monitor'
  description: string
  status: 'completed' | 'failed' | 'killed' | 'running'
  /** A monitor's tool_use id. */
  id?: string
}

/** The outcome fields of an agent's `.meta.json` sidecar. `shape` is the CLI's `requestShape`, absent in older ones. */
export interface AgentMeta {
  shape?: 'background' | 'foreground'
  finished?: true
  stoppedByUser?: true
}

/** An attachment recovered from a resumed USER turn (drop-file). Images
 *  come back as a displayable `data:` URL (bytes are inlined in the jsonl); document/
 *  text attachments come back as a metadata-only CHIP (name + size); we don't re-inline
 *  a PDF's base64 (memory) or re-dump a text file's contents (noise) into the bubble.
 *  `blockIndex` is the block's index in the user message's content array. */
export type HistoryAttachment =
  | { kind: 'image'; dataUrl: string; blockIndex: number }
  | { kind: 'image-unavailable'; blockIndex: number }
  | { kind: 'document'; name: string; bytes: number; blockIndex: number }
  | { kind: 'text'; name: string; bytes: number; lines: number; blockIndex: number }

export interface CompactionMarker {
  trigger: string
  preTokens: number
  postTokens: number
}

/** A prompt a UserPromptSubmit hook stopped before Claude saw it. `command` is absent when the
 *  CLI's wording didn't parse, and `reason` is then its whole message. */
export interface BlockedPrompt {
  reason: string
  command?: string
}

export interface HistoryMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  thinking: string
  tools: HistoryToolCall[]
  /** Attachments recovered from the transcript for a resumed USER turn. Absent when none. */
  attachments?: HistoryAttachment[]
  /** Set on an inbound peer message (an isMeta user record on disk): the sender name, plus a subagent sender's
   *  agent id and type; `text` holds the body. Role stays 'user' so search/export are untouched; the renderer promotes
   *  it to a 'peer' block on resume. */
  peer?: { from: string; senderTaskId?: string; name?: string }
  /** Set on a message main sent a subagent with SendMessage, read off the agent's transcript; `text` holds the
   *  message without the CLI's wrapper. */
  coordinator?: true
  /** The turn's own usage, saved by Clui when it finished (assistant messages only). */
  usage?: TurnUsage
  /** How long the turn took, when the jsonl recorded it (an assistant message, or a stopped prompt). */
  durationMs?: number
  /** The user stopped the turn this message ends: the reply so far, or the prompt when nothing came back. */
  stopped?: true
  compaction?: CompactionMarker
  /** Set on a user turn a hook blocked. The CLI never writes the prompt itself, so `text` is the
   *  prompt quoted in the hook's message. */
  blocked?: BlockedPrompt
  /** The notices that started this turn (assistant messages only). */
  wokenBy?: WokenTask[]
  /** A /context report's typed counts. */
  contextUsage?: ContextUsage
}

/** Result of reading a session transcript (may be capped for huge sessions). */
export interface TranscriptResult {
  messages: HistoryMessage[]
  /** Total messages in the transcript before any cap. */
  total: number
  /** True if older messages were dropped to keep rendering fast. */
  capped: boolean
  /**
   * Resident context tokens from the transcript's LAST usage record (input +
   * cache_read + cache_creation), so the context ring shows the real fill % on
   * resume instead of 0% until the first new turn. Null if no usage was found.
   */
  contextTokens: number | null
  /** A subagent's model + effort, read from its on-disk transcript (the live stream carries
   *  neither). Absent for a main-session transcript. */
  agentModel?: string
  agentEffort?: string | null
}

// ── Conversation search ──────────────────────────────────────────────────────

/** One match inside a message, as an inclusive-start/exclusive-end char range into
 *  the SNIPPET string (fed to highlightRuns). */
export interface SnippetRange {
  start: number
  end: number
}

/** A single search hit, LIGHTWEIGHT (never carries the full message). Enough to
 *  render a result row and navigate: the `messageId` maps to a rendered message in
 *  the (now-uncapped, virtualized) transcript via findIndex → scrollToIndex. */
export interface SearchHit {
  sessionId: string
  cwd: string
  /** Session display title (from the sidecar/first message). */
  title: string
  /** Stable message id (`h-<seq>-<uuid>`); matches store.messages for jump-to-hit. */
  messageId: string
  role: 'user' | 'assistant'
  /** A readable window of text centered on the first match, term(s) highlighted via
   *  `ranges` (indices into THIS snippet, not the full message). */
  snippet: string
  ranges: SnippetRange[]
  /** How many total matches this message had (may exceed the snippet's visible ones). */
  matchCount: number
}

/** Facets for a global search. Both optional; omitting = broadest scope. */
export interface SearchOptions {
  /** Restrict to one workspace by its project slug (skips other project dirs at the
   *  parse step, a cold-start perf win). Undefined = all workspaces. */
  scopeSlug?: string
  /** Only match USER messages (find your own prompts). False/undefined = everyone. */
  userOnly?: boolean
}

/** A workspace option for the scope dropdown (derived from the session list). */
export interface WorkspaceOption {
  slug: string
  /** Display label (workspace basename). */
  label: string
  cwd: string
  /** Session count in this workspace. */
  count: number
}

/** Results of a global content search across all on-disk sessions. */
export interface SearchResults {
  /** Hits, grouped-and-ordered by session (session order = most-recent-first). */
  sessions: {
    sessionId: string
    cwd: string
    title: string
    /** Workspace basename for the group header. */
    label: string
    mtimeMs: number
    hits: SearchHit[]
    /** Total hits in this session (hits[] may be capped for display). */
    totalHits: number
  }[]
  /** True if the query was too short to run a content scan (< min length). */
  tooShort: boolean
}
