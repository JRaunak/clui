/**
 * Reconstruct a renderable transcript from a session's `.jsonl` (for showing
 * history on resume). The jsonl format is internal + version-dependent, so this
 * is DEFENSIVE, display-only parsing: unknown entry/block shapes are skipped,
 * never thrown. Live streaming (documented stream-json) is the load-bearing path;
 * this is a best-effort rendering of the past.
 *
 * Output matches the renderer's ChatMessage/ToolCall (via HistoryMessage) so
 * history and new turns render identically.
 */
import { createReadStream } from 'node:fs'
import { readdir, stat, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { claudeHome } from '../lib/claude-home'
import type { AgentMeta, HistoryMessage, HistoryToolCall, TranscriptResult, WokenTask } from '../../shared/sessions'
import { agentIdOf, contextUsageOf, needsAuthOf, notRunOf, parseCliMessage, resultPartsOf, type TurnUsage } from '../../shared/events'
import { readSessionUsage } from './usage'

export const projectsRoot = (): string => join(claudeHome(), 'projects')

/**
 * OOM safety ceiling, NOT a render cap. The transcript is VIRTUALIZED
 * (react-virtuoso in Chat.tsx renders only the visible window), so we return the
 * WHOLE transcript. This ceiling only guards against a pathological/corrupt
 * multi-hundred-MB file OOMing the main process; a real human transcript never
 * approaches it (measured corpus max ~4,600 msgs).
 */
const SAFETY_CAP = 50_000

/** A raw jsonl transcript entry (only the fields we read). */
interface RawEntry {
  type?: string
  subtype?: string
  /** For `system`/local_command entries: the raw stdout wrapper string. */
  content?: unknown
  uuid?: string
  isSidechain?: boolean
  message?: {
    role?: string
    id?: string
    content?: unknown
    usage?: RawUsage
    model?: string
  }
  usage?: RawUsage
  /** Record-level effort on an agent transcript's assistant entries (effort-capable models). */
  effort?: string
  isCompactSummary?: boolean
  isMeta?: boolean
  /** The CLI's own note to the model, e.g. its nudge after a reply with no visible text. */
  ownNote?: boolean
  /** On a meta record the CLI injects for a tool call, e.g. the body of a skill the Skill tool loaded. */
  sourceToolUseID?: string
  compactMetadata?: { trigger?: string; preTokens?: number; postTokens?: number }
  preventContinuation?: boolean
  attachment?: { type?: string; commandMode?: string; prompt?: unknown }
  durationMs?: number
  /** On a tool-result record; a string for some tools. */
  toolUseResult?: unknown
  /** On a tool-result record for a call that never ran, the live stream's `non_execution_kind`. */
  toolDenialKind?: string
  /** Beside `toolUseResult`: the live stream's `tool_result_meta[].remedy`, same shape (2.1.351). */
  toolResultRemedy?: unknown
  /** Beside `toolUseResult`: the live stream's `tool_result_meta[].parts` (2.1.353). */
  toolResultParts?: unknown
  /** On the /context command's local_command record: the live envelope's `context_usage` (2.1.353). */
  contextUsage?: unknown
  /** On a CLI-injected record: what produced it, e.g. `coordinator` for a message main sent a subagent. */
  origin?: { kind?: string; from?: string; senderTaskId?: string; name?: string; body?: string }
}

/** Exact: a reworded wrapper keeps its full text. */
const COORDINATOR = /^The coordinator sent a message while you were working:\n([\s\S]*)\n\nAddress this before completing your current task\.$/
/** The whole text of the user record a Stop leaves (2.1.337), the second one when it stopped a tool call. */
const INTERRUPTED = new Set(['[Request interrupted by user]', '[Request interrupted by user for tool use]'])
/** What a `--resume` (2.1.351) writes for the call a killed process died under. The call keeps no result,
 *  as when the CLI writes none, so it reopens as ended rather than failed. */
const ENDED_UNDER = '[Tool call interrupted: the session ended'
/** The reply the same resume writes after it. Other `<synthetic>` records are API errors and stay. */
const NO_RESPONSE = 'No response requested.'

/** Unwrap a slash command's <local-command-stdout> or, for a command that failed, <local-command-stderr>. */
function stripCommandOutput(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const m = /<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/.exec(raw)
  return (m ? m[2] : raw).trim()
}

/**
 * True when a user message is CLI plumbing that the terminal never shows: the
 * `<command-name>/x</command-name>` echo and the `<local-command-caveat>…` notice
 * the CLI injects around a slash command. Rendering them as "You" bubbles is the
 * raw-XML noise seen on resume. (The command's OUTPUT is a separate local_command
 * record, surfaced above, so hiding these loses nothing the user typed.)
 */
function isCommandPlumbing(text: string): boolean {
  // Suppress synthetic user turns the CLI injects into the transcript: slash-command
  // plumbing (<command-*>/<local-command-*>) AND background-task/workflow completion
  // notices (<task-notification>). The CLI feeds a finished bg task's result back to
  // the model as a user message. The parser reads a notice into its call and the caption
  // over the reply it woke, so the raw XML never renders as a bubble.
  return /^\s*<(command-(message|name|args)|local-command-(caveat|stdout)|task-notification)>/.test(
    text
  )
}

function contentText(content: unknown): string {
  return typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (c && typeof c === 'object' && 'text' in c ? String(c.text) : '')).join('') : ''
}

function isImageSourceNote(content: unknown): boolean {
  return /^(\[Image: source: [^\]]+\]\s*)+$/.test(contentText(content).trim())
}

function isSystemReminder(content: unknown): boolean {
  return /^<system-reminder>[\s\S]*<\/system-reminder>$/.test(contentText(content).trim())
}

/**
 * Parse an inbound peer message off a resumed transcript: an isMeta user record whose text
 * embeds a `<cross-session-message from-name="…">…</cross-session-message>` wrapper.
 * `isCommandPlumbing` is start-anchored so it misses this, and the record would otherwise
 * render as a raw-XML "You" bubble. Returns sender + body (from-name wins over from).
 */
function parseCrossSessionMessage(text: string): { from: string; body: string } | null {
  // Anchored to the WHOLE trimmed message: a genuine peer record's text IS exactly the
  // wrapper, whereas a real user quoting `<cross-session-message …>…</…>` inside a longer
  // sentence has surrounding prose and must keep its full text + own authorship.
  const m = /^<cross-session-message\b([^>]*)>\n?([\s\S]*?)\n?<\/cross-session-message>$/.exec(text.trim())
  if (!m) return null
  const attrs = m[1]
  const name = /\bfrom-name="([^"]+)"/.exec(attrs) ?? /\bfrom="([^"]+)"/.exec(attrs)
  return { from: name ? name[1] : 'a peer', body: m[2].trim() }
}

interface RawUsage {
  input_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

/** Resident context tokens from a usage record (input + cache), or 0 if none. */
function residentTokens(u: RawUsage | undefined): number {
  if (!u) return 0
  return (
    (u.input_tokens ?? 0) +
    (u.cache_read_input_tokens ?? 0) +
    (u.cache_creation_input_tokens ?? 0)
  )
}

interface ContentBlock {
  type?: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
  /** Image block: `{ type:'base64', media_type, data }` (Anthropic content shape). The
   *  bytes are inlined in the jsonl, so a resumed session can recover the user's own
   *  attached images. `url`-type sources are not recoverable here. */
  source?: { type?: string; media_type?: string; data?: string; url?: string }
}

/** Budget for recovered images per transcript read: full-size base64 held in the
 *  store bloats memory. (The LIVE path downscales a small preview before storing;
 *  the renderer has canvas, main does not.) Clui-sent images are already ≤1568px, so
 *  this only bites on full-res images from another client. Beyond the cap the block
 *  degrades to an `image-unavailable` placeholder. */
const MAX_RECOVERED_IMAGES = 30
const MAX_RECOVERED_IMAGE_BYTES = 25 * 1024 * 1024

/** Locate a session's jsonl across project dirs (optionally scoped to a cwd slug). */
export async function findTranscriptFile(sessionId: string): Promise<string | null> {
  const root = projectsRoot()
  let slugs: string[]
  try {
    slugs = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name)
  } catch {
    return null
  }
  for (const slug of slugs) {
    const p = join(root, slug, `${sessionId}.jsonl`)
    try {
      const st = await stat(p)
      if (st.size > 0) return p
    } catch {
      // not here; keep looking
    }
  }
  return null
}

/** A session's main transcript and every subagent/workflow-agent transcript under `<session>/subagents/`. */
export async function sessionTranscriptFiles(sessionId: string): Promise<{ main: string | null; agents: string[] }> {
  const main = await findTranscriptFile(sessionId)
  if (!main) return { main: null, agents: [] }
  const agents: string[] = []
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 3) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isDirectory()) await walk(join(dir, e.name), depth + 1)
      else if (e.isFile() && e.name.startsWith('agent-') && e.name.endsWith('.jsonl')) agents.push(join(dir, e.name))
    }
  }
  await walk(join(dirname(main), sessionId, 'subagents'), 0)
  return { main, agents }
}

/**
 * Resolved agent-transcript paths, keyed by `agent:<agentId>` / `tool:<toolUseId>`. The
 * finders below run a depth-5 readdir DFS over the whole projects tree; while a subagent
 * panel is open the UI re-calls them every ~2s, and once a transcript file exists its path
 * never moves. Cache the resolved path and revalidate with a single `stat` on the next
 * lookup, collapsing the steady-state to one syscall instead of re-walking the tree. A
 * stale entry (file gone) falls back to a fresh walk.
 */
const agentPathCache = new Map<string, string>()
async function cachedFind(key: string, walk: () => Promise<string | null>): Promise<string | null> {
  const hit = agentPathCache.get(key)
  if (hit) {
    try {
      if ((await stat(hit)).size >= 0) return hit
    } catch {
      agentPathCache.delete(key) // moved/deleted; fall through to a fresh walk
    }
  }
  const found = await walk()
  if (found) agentPathCache.set(key, found)
  return found
}

/**
 * Find an agent transcript `agent-<agentId>.jsonl` anywhere under the projects tree
 * (it lives in a per-session `subagents/` dir, possibly nested under `workflows/<wf>`).
 * Bounded recursive walk (depth-limited; only descends `subagents`/`workflows`/session
 * dirs) so it stays cheap even with many projects. Returns the first match.
 */
function findAgentFile(agentId: string): Promise<string | null> {
  const target = `agent-${agentId}.jsonl`
  const root = projectsRoot()
  // Depth-limited DFS: projects/<slug>/<session>/subagents/[workflows/<wf>/]<file>.
  async function walk(dir: string, depth: number): Promise<string | null> {
    if (depth > 5) return null
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const e of entries) {
      if (e.isFile()) {
        if (e.name === target) return join(dir, e.name)
      } else if (e.isDirectory() || e.isSymbolicLink()) {
        // Only descend dirs that could hold agent transcripts (keeps the walk cheap).
        const found = await walk(join(dir, e.name), depth + 1)
        if (found) return found
      }
    }
    return null
  }
  return cachedFind(`agent:${agentId}`, () => walk(root, 0))
}

/**
 * Nesting: locate an agent transcript by its Agent `tool_use_id` rather than its agentId,
 * because for a NESTED subagent the UI only ever learns the tool_use_id (from the parent's
 * forwarded `tool_use` block), never its taskId. `forwardSubagentText` streams every depth
 * live (verified on 2.1.220), so this is the dormant-session path: a resumed session whose
 * nested agents finished before Clui attached has no live stream left to replay. Each
 * `agent-<id>.jsonl` has a sibling `agent-<id>.meta.json` carrying
 * `{toolUseId, parentAgentId, spawnDepth, …}`; we scan those sidecars for the matching
 * toolUseId and return the paired transcript path.
 */
function findAgentFileByToolUseId(toolUseId: string): Promise<string | null> {
  const root = projectsRoot()
  async function walk(dir: string, depth: number): Promise<string | null> {
    if (depth > 5) return null
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const e of entries) {
      if (e.isFile()) {
        if (e.name.startsWith('agent-') && e.name.endsWith('.meta.json')) {
          try {
            const meta = JSON.parse(await readFile(join(dir, e.name), 'utf8')) as {
              toolUseId?: string
            }
            if (meta.toolUseId === toolUseId) {
              // The transcript is the sibling .jsonl (same base name).
              return join(dir, e.name.replace(/\.meta\.json$/, '.jsonl'))
            }
          } catch {
            // Unreadable/partial sidecar; skip it, keep scanning.
          }
        }
      } else if (e.isDirectory() || e.isSymbolicLink()) {
        const found = await walk(join(dir, e.name), depth + 1)
        if (found) return found
      }
    }
    return null
  }
  return cachedFind(`tool:${toolUseId}`, () => walk(root, 0))
}

/** A single recovered tool result is bounded so one pathological multi-MB output can't
 *  blow up peak memory when the whole transcript is parsed. */
const MAX_RESULT_CHARS = 100_000

export function truncateResult(s: string): string {
  return s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + '\n…[truncated]' : s
}

/** tool_result content can be a string or blocks; normalize to text (bounded). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return truncateResult(content)
  if (Array.isArray(content)) {
    return truncateResult(
      content
        .map((b) => (b && typeof b === 'object' && 'text' in b ? String((b as { text: unknown }).text) : ''))
        .join('')
    )
  }
  if (content == null) return ''
  try {
    return truncateResult(JSON.stringify(content))
  } catch {
    return ''
  }
}

/**
 * Read + reconstruct the FULL transcript for `sessionId` (virtualized in the UI, so
 * no render cap). `cap` is only the OOM safety ceiling; `capped` is essentially
 * always false now (only a pathological file could trip it).
 */
export async function readTranscript(
  sessionId: string,
  cap = SAFETY_CAP
): Promise<TranscriptResult> {
  const file = await findTranscriptFile(sessionId)
  if (!file) return { messages: [], total: 0, capped: false, contextTokens: null }
  // Every session's entries, not just this one's: a fork's early turns were recorded under its parent.
  const turnUsage = new Map(Object.values(await readSessionUsage()).flatMap((m) => Object.entries(m)))
  return parseTranscriptFile(file, cap, { turnUsage })
}

/**
 * Locate + read a WORKFLOW/SUBAGENT agent transcript by its agentId. These live at
 * `projects/<slug>/<session>/subagents/[workflows/<wf>/]agent-<id>.jsonl` (same
 * record shape as a session transcript, so it reuses the same parser). Returns empty
 * if not found (still streaming, or the CLI changed the layout).
 */
export async function readAgentTranscript(
  agentId: string,
  cap = SAFETY_CAP
): Promise<TranscriptResult & { found: boolean }> {
  const file = await findAgentFile(agentId)
  if (!file) return { messages: [], total: 0, capped: false, contextTokens: null, found: false }
  // An agent transcript's OWN records are all `isSidechain:true` (they ARE the
  // sidechain), so we must NOT skip them here. In a main-session read, sidechain
  // records are a subagent's output to be excluded.
  return { ...(await parseTranscriptFile(file, cap, { includeSidechain: true })), found: true }
}

/** The outcome fields of an agent's `.meta.json` sidecar. The sidecar is re-read on each call: `finished` flips at
 *  completion. */
async function agentMetaOf(file: string): Promise<AgentMeta | null> {
  try {
    const m = JSON.parse(await readFile(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as { requestShape?: unknown; finished?: unknown; stoppedByUser?: unknown }
    return {
      ...(m.requestShape === 'background' || m.requestShape === 'foreground' ? { shape: m.requestShape } : {}),
      ...(m.finished === true ? { finished: true } : {}),
      ...(m.stoppedByUser === true ? { stoppedByUser: true } : {})
    }
  } catch {
    return null
  }
}

/**
 * Nesting: read a subagent transcript located by its Agent `tool_use_id` (via the
 * `.meta.json` sidecar), for NESTED children whose taskId the UI never learns and whose
 * text never streams live. Same sidechain-inclusive parse as `readAgentTranscript`.
 */
export async function readAgentTranscriptByToolUseId(
  toolUseId: string,
  cap = SAFETY_CAP
): Promise<TranscriptResult & { found: boolean; agentMeta: AgentMeta | null }> {
  const file = await findAgentFileByToolUseId(toolUseId)
  if (!file) return { messages: [], total: 0, capped: false, contextTokens: null, found: false, agentMeta: null }
  const [t, agentMeta] = await Promise.all([parseTranscriptFile(file, cap, { includeSidechain: true }), agentMetaOf(file)])
  return { ...t, found: true, agentMeta }
}

/**
 * Parse a transcript at a KNOWN path (skips the dir scan `readTranscript` does).
 * Used by the search engine so it reuses the EXACT same parser, guaranteeing the
 * message ids (`h-<seq>-<uuid>`) it returns match `store.messages` for jump-to-hit.
 */
export async function readTranscriptAtPath(file: string): Promise<TranscriptResult> {
  return parseTranscriptFile(file, SAFETY_CAP)
}

const isAgentCall = (t: HistoryToolCall): boolean => t.name === 'Agent' || t.name === 'Task'

const MONITOR_STARTED = /^Monitor started \(task ([^,\s)]+)/
// The CLI writes these events itself when a monitor without a command ends.
const MONITOR_ENDED = /^\[(Monitor stopped|Monitor expired|WebSocket closed)/
const NOTICE_STATUS = new Map<string, Exclude<WokenTask['status'], 'running'>>([['completed', 'completed'], ['failed', 'failed'], ['killed', 'killed'], ['stopped', 'killed']])

const tag = (note: string, name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(note)?.[1]

function wokenKind(call: HistoryToolCall): WokenTask['kind'] | null {
  return isAgentCall(call) ? 'agent' : call.name === 'Bash' ? 'command' : call.name === 'Monitor' ? 'monitor' : null
}

/** What a notice says about the call it names, as the caption over the reply it woke. A Monitor's
 *  notice also counts toward its wakes or records its end. */
function noticeWake(call: HistoryToolCall, note: string): WokenTask | null {
  const kind = wokenKind(call)
  if (!kind) return null
  const input = call.input as { description?: unknown } | null
  const description = typeof input?.description === 'string' ? input.description : ''
  const status = tag(note, 'status')
  if (kind === 'monitor') {
    if (status === undefined && !MONITOR_ENDED.test(tag(note, 'event') ?? '')) {
      call.wakes = (call.wakes ?? 0) + 1
      return { kind, status: 'running', id: call.id, description }
    }
    call.monitorEnd = status === 'failed' ? 'failed' : 'completed'
    call.wakes ??= 0
    return { kind, status: call.monitorEnd, id: call.id, description }
  }
  const ended = status === undefined ? undefined : NOTICE_STATUS.get(status)
  return ended ? { kind, status: ended, description } : null
}

/** A launched agent's `toolUseResult`: async for a background launch, totals for a foreground one. */
function agentOutcome(call: HistoryToolCall, r: unknown): void {
  if (!r || typeof r !== 'object') return
  const { isAsync, totalDurationMs, totalToolUseCount, resolvedModel } = r as { isAsync?: unknown; totalDurationMs?: unknown; totalToolUseCount?: unknown; resolvedModel?: unknown }
  if (isAsync === true) call.background = true
  if (typeof totalDurationMs === 'number') call.durationMs = totalDurationMs
  if (typeof totalToolUseCount === 'number') call.toolUses = totalToolUseCount
  if (typeof resolvedModel === 'string' && resolvedModel) call.resolvedModel = resolvedModel
}

function forkDirective(blocks: ContentBlock[]): string | null {
  const text = blocks.find((b) => b?.type === 'text' && b.text?.startsWith('<fork-boilerplate>'))?.text
  if (!text) return null
  const end = text.indexOf('</fork-boilerplate>')
  return end < 0 ? null : text.slice(end + '</fork-boilerplate>'.length).trim().replace(/^Your directive:\s*/, '')
}

/** Separate blocks render as separate paragraphs live, so merged ones keep the break. */
const joinBlocks = (a: string, b: string): string => (a && b ? `${a}\n\n${b}` : a || b)

async function parseTranscriptFile(
  file: string,
  cap: number,
  opts: { includeSidechain?: boolean; turnUsage?: Map<string, TurnUsage> } = {}
): Promise<TranscriptResult> {
  const messages: HistoryMessage[] = []
  /** API message id → the last rendered message carrying it, where that turn's saved usage lands. */
  const lastByMessageId = new Map<string, HistoryMessage>()
  /** tool_use id → the ToolCall object, so tool_results can be attached later. */
  const toolCallsById = new Map<string, HistoryToolCall>()
  /** A Monitor's task id → its call: a Monitor's event notices name only the task. */
  const monitorsByTask = new Map<string, HistoryToolCall>()
  /** The notices since the last pushed message, captioned on the reply they woke if it comes next. */
  let woken: WokenTask[] = []
  let wokenAt = 0
  let seq = 0
  // Recovered-image budget across the whole transcript (see the cap consts).
  let recoveredImages = 0
  let recoveredImageBytes = 0
  // Track the LAST usage seen so the context ring reflects the real fill on resume
  // (assistant entries carry usage; the final one is the resident context).
  let lastContextTokens = 0
  // First assistant record's model + effort, for an agent transcript's header chip (the live
  // stream carries neither).
  let agentModel: string | undefined
  let agentEffort: string | null | undefined

  const rl = createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  try {
    for await (const line of rl) {
      const trimmed = line.trim()
      // api-request* records hold whole request bodies (tens of KB) and nothing here reads them.
      if (!trimmed || trimmed.startsWith('{"type":"api-request')) continue
      let entry: RawEntry
      try {
        const parsed = JSON.parse(trimmed)
        // A valid-JSON line can be a scalar/array/null; only a plain object has the fields
        // we read, so skip anything else instead of throwing on `entry.isSidechain` and
        // discarding the whole transcript.
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        entry = parsed as RawEntry
      } catch {
        continue
      }
      // Only render the main thread; skip subagent sidechains, UNLESS we're reading
      // an agent's own transcript (whose records are all sidechains).
      if (entry.isSidechain && !opts.includeSidechain) continue
      // A message a running turn took in (one sent while a background-woken turn ran) is saved only
      // as this attachment, at the step that read it. One that ran as its own turn is a user record.
      if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.commandMode === 'prompt') {
        entry = { ...entry, type: 'user', message: { role: 'user', content: entry.attachment.prompt } }
      }
      // The terminal records how long each turn took; headless sessions don't.
      if (entry.type === 'system' && entry.subtype === 'turn_duration' && typeof entry.durationMs === 'number') {
        const last = messages.findLast((m) => m.stopped || (m.role === 'assistant' && !m.compaction))
        if (last) last.durationMs = entry.durationMs
        continue
      }
      // Capture usage (main thread only); the last one is the resident context.
      const usedNow = residentTokens(entry.message?.usage ?? entry.usage)
      if (usedNow > 0) lastContextTokens = usedNow

      if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
        const meta = entry.compactMetadata
        if (meta?.postTokens) lastContextTokens = meta.postTokens
        messages.push({
          id: `h-${seq++}-${entry.uuid ?? ''}`,
          role: 'assistant',
          text: '',
          thinking: '',
          tools: [],
          compaction: { trigger: meta?.trigger ?? 'manual', preTokens: meta?.preTokens ?? 0, postTokens: meta?.postTokens ?? 0 }
        })
        continue
      }
      if (entry.isCompactSummary) continue
      // A hook-blocked prompt is persisted only as this notice; the prompt itself never is.
      if (entry.type === 'system' && entry.subtype === 'informational' && entry.preventContinuation && typeof entry.content === 'string') {
        const m = parseCliMessage(entry.content, true)
        messages.push({
          id: `h-${seq++}-${entry.uuid ?? ''}`,
          role: 'user',
          text: m.prompt ?? '',
          thinking: '',
          tools: [],
          blocked: { reason: m.text, command: m.command }
        })
        continue
      }
      // The CLI notes where it saved a message's images as a meta "user" record of bare `[Image: source: …]`
      // placeholders. The images are already on the real message, so the note isn't something the user said.
      if (entry.isMeta && entry.type === 'user' && isImageSourceNote(entry.message?.content)) continue
      // A meta `<system-reminder>` record (e.g. the tools a background agent used, logged before its report)
      // is context for the model; the live stream never shows it, so resume mustn't render it as a user bubble.
      if (entry.isMeta && entry.type === 'user' && isSystemReminder(entry.message?.content)) continue
      // The live stream never shows the CLI's own notes, and the CLI's own renderer skips them on resume.
      if (entry.isMeta && entry.type === 'user' && entry.ownNote) continue
      // A skill's instructions reach the model as a meta "user" record tied to the Skill call; the live
      // stream never renders them, so a resumed transcript mustn't show them as the user's words.
      if (entry.isMeta && entry.type === 'user' && entry.sourceToolUseID && toolCallsById.get(entry.sourceToolUseID)?.name === 'Skill') continue
      // Main's SendMessage reaches an agent as a meta record where the agent took it in, so it sits in delivery order.
      // A peer's message carries its sender on the record; a subagent's also names its agent id and type. Records
      // without an origin fall back to the wrapper parse below.
      if (entry.isMeta && entry.type === 'user' && entry.origin?.kind === 'peer' && typeof entry.origin.body === 'string') {
        const { from, senderTaskId, name } = entry.origin
        messages.push({ id: `h-${seq++}-${entry.uuid ?? ''}`, role: 'user', text: entry.origin.body, thinking: '', tools: [], peer: { from: name ?? from ?? 'a peer', senderTaskId, name } })
        continue
      }
      if (entry.isMeta && entry.type === 'user' && entry.origin?.kind === 'coordinator') {
        const t = contentText(entry.message?.content)
        messages.push({ id: `h-${seq++}-${entry.uuid ?? ''}`, role: 'user', text: COORDINATOR.exec(t)?.[1] ?? t, thinking: '', tools: [], coordinator: true })
        continue
      }

      // Slash-command output is logged as a `system` record of subtype
      // `local_command` carrying <local-command-stdout>…</local-command-stdout>
      // (e.g. the /usage report), NOT as an assistant message. Surface it as an
      // assistant bubble so resumed history shows the command's result instead of
      // dropping it. Live turns get this via the assistant snapshot; this is the
      // resume-only path.
      if (entry.type === 'system' && entry.subtype === 'local_command') {
        const out = stripCommandOutput(entry.content)
        if (out) {
          const contextUsage = contextUsageOf(entry.contextUsage)
          messages.push({ id: `h-${seq++}-${entry.uuid ?? ''}`, role: 'assistant', text: out, thinking: '', tools: [], ...(contextUsage ? { contextUsage } : {}) })
        }
        continue
      }

      const role = entry.message?.role
      if (entry.type !== 'user' && entry.type !== 'assistant') continue
      if (role !== 'user' && role !== 'assistant') continue
      if (entry.message?.model === '<synthetic>' && contentText(entry.message.content) === NO_RESPONSE) continue
      if (!agentModel && role === 'assistant' && typeof entry.message?.model === 'string') {
        agentModel = entry.message.model
        agentEffort = typeof entry.effort === 'string' ? entry.effort : null
      }

      const content = entry.message?.content
      let blocks: ContentBlock[] =
        typeof content === 'string'
          ? [{ type: 'text', text: content }]
          : Array.isArray(content)
            ? (content as ContentBlock[])
            : []
      // A fork's transcript opens with a copy of the parent's Agent call, answered by a placeholder
      // result plus the CLI's fork instructions. Only the directive after them is the fork's prompt.
      const directive = opts.includeSidechain && role === 'user' ? forkDirective(blocks) : null
      if (directive !== null) {
        messages.length = 0
        toolCallsById.clear()
        monitorsByTask.clear()
        lastByMessageId.clear()
        blocks = [{ type: 'text', text: directive }]
      }

      // A user entry that is ONLY tool_results carries no visible user text: we
      // attach those results to prior tool calls and don't emit a user bubble.
      const isToolResultOnly =
        role === 'user' && blocks.length > 0 && blocks.every((b) => b?.type === 'tool_result')

      if (isToolResultOnly) {
        for (const b of blocks) {
          if (!b || typeof b !== 'object') continue
          if (b.type === 'tool_result' && b.tool_use_id) {
            const call = toolCallsById.get(b.tool_use_id)
            if (call && !contentText(b.content).startsWith(ENDED_UNDER)) {
              call.result = resultText(b.content)
              call.isError = Boolean(b.is_error)
              const notRun = notRunOf(entry.toolDenialKind, call.result)
              if (notRun) call.notRun = notRun
              // No capture shows the disk record marking a plugin's rewrite of the text, so a rebuilt row keeps the
              // text it has rather than Clui's wording of the advice.
              const needsAuth = needsAuthOf(entry.toolResultRemedy, true)
              if (needsAuth) call.needsAuth = needsAuth
              const parts = resultPartsOf(entry.toolResultParts)
              if (parts) call.resultParts = parts
              if (isAgentCall(call)) agentOutcome(call, entry.toolUseResult)
              const task = call.name === 'Monitor' ? MONITOR_STARTED.exec(call.result)?.[1] : undefined
              if (task) monitorsByTask.set(task, call)
            }
          }
        }
        continue
      }

      const msg: HistoryMessage = {
        id: `h-${seq++}-${entry.uuid ?? ''}`,
        role,
        text: '',
        thinking: '',
        tools: []
      }
      for (const [blockIndex, b] of blocks.entries()) {
        if (!b || typeof b !== 'object') continue // a null/scalar block must not throw
        switch (b.type) {
          case 'text':
            if (typeof b.text === 'string') {
              // A dropped TEXT FILE is inlined as a `<file name="…">…</file>` text block
              // (drop-file feature). On resume, recover it as a metadata-only chip rather
              // than dumping the raw wrapper + full contents into the bubble.
              const fileMatch = /^<file name="([^"]*)">\n([\s\S]*)\n<\/file>$/.exec(b.text.trim())
              if (fileMatch) {
                const [, name, body] = fileMatch
                ;(msg.attachments ??= []).push({
                  kind: 'text',
                  name: name.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') || 'file.txt',
                  bytes: body.length,
                  lines: body.split('\n').length,
                  blockIndex
                })
              } else {
                msg.text += b.text
              }
            }
            break
          case 'thinking':
            if (typeof b.thinking === 'string') msg.thinking += b.thinking
            break
          case 'tool_use': {
            if (b.id) {
              const call: HistoryToolCall = {
                id: b.id,
                name: b.name ?? '',
                input: b.input ?? {}
              }
              msg.tools.push(call)
              toolCallsById.set(b.id, call)
            }
            break
          }
          case 'tool_result': {
            // A tool_result mixed into an assistant/other message; attach it.
            if (b.tool_use_id) {
              const call = toolCallsById.get(b.tool_use_id)
              if (call && !contentText(b.content).startsWith(ENDED_UNDER)) {
                call.result = resultText(b.content)
                call.isError = Boolean(b.is_error)
                const notRun = notRunOf(entry.toolDenialKind, call.result)
                if (notRun) call.notRun = notRun
              }
            }
            break
          }
          case 'image': {
            // Recover the user's own inlined image. Only base64 sources
            // are recoverable; fall back to the placeholder for url-type or over-budget.
            const src = b.source
            const data = src?.data
            const mediaType = src?.media_type
            const bytes = data ? Math.round((data.length * 3) / 4) : 0
            if (
              src?.type === 'base64' &&
              typeof data === 'string' &&
              typeof mediaType === 'string' &&
              recoveredImages < MAX_RECOVERED_IMAGES &&
              recoveredImageBytes + bytes <= MAX_RECOVERED_IMAGE_BYTES
            ) {
              ;(msg.attachments ??= []).push({ kind: 'image', dataUrl: `data:${mediaType};base64,${data}`, blockIndex })
              recoveredImages += 1
              recoveredImageBytes += bytes
            } else {
              ;(msg.attachments ??= []).push({ kind: 'image-unavailable', blockIndex })
            }
            break
          }
          case 'document': {
            // A dropped PDF is inlined as a base64 `document` block (drop-file). We do
            // NOT re-inline its (large) bytes into the store on resume; recover a
            // metadata-only chip so the bubble honestly shows a PDF was attached.
            const src = b.source
            const bytes = typeof src?.data === 'string' ? Math.round((src.data.length * 3) / 4) : 0
            ;(msg.attachments ??= []).push({ kind: 'document', name: 'document.pdf', bytes, blockIndex })
            break
          }
          default:
            // Unknown block type; skip defensively.
            break
        }
      }

      // Recover an inbound peer message into the peer block (role stays 'user' on disk).
      if (role === 'user' && msg.tools.length === 0 && !msg.thinking) {
        const peer = parseCrossSessionMessage(msg.text)
        if (peer) {
          msg.peer = { from: peer.from }
          msg.text = peer.body
          messages.push(msg)
          continue
        }
      }
      // A Stop is saved as this exact user record after whatever the turn got to, so it marks that message. After a
      // notice the stopped turn was a woken one with no reply yet, and the message before it had already finished.
      if (role === 'user' && INTERRUPTED.has(msg.text) && msg.tools.length === 0 && !msg.attachments?.length) {
        const last = messages.at(-1)
        const woke = woken.length > 0 && wokenAt === messages.length
        if (last && !woke && !last.compaction && !last.peer && !last.coordinator && !last.blocked) last.stopped = true
        continue
      }
      // Skip empty shells (e.g. an assistant entry that was only signatures). An
      // attachments-only user turn is NOT empty: it has chips/thumbnails to render.
      if (!msg.text && !msg.thinking && msg.tools.length === 0 && !msg.attachments?.length) continue
      // Drop CLI slash-command plumbing user-bubbles (<command-name>/<caveat>):
      // noise the terminal never shows; the command's output is surfaced separately.
      if (role === 'user' && msg.tools.length === 0 && !msg.thinking && isCommandPlumbing(msg.text)) {
        // A resume's notice names the SendMessage that woke the agent, or no call at all, so its task id, which is the
        // agent id, places it. Its usage is the total over every run, so the last notice's stands.
        const note = /^\s*<task-notification>/.test(msg.text) ? msg.text : ''
        const named = toolCallsById.get(/<tool-use-id>([^<]+)<\/tool-use-id>/.exec(note)?.[1] ?? '')
        const task = /<task-id>([^<]+)<\/task-id>/.exec(note)?.[1]
        const call = named && wokenKind(named) ? named : task ? monitorsByTask.get(task) ?? [...toolCallsById.values()].find((t) => isAgentCall(t) && agentIdOf(t.result) === task) : undefined
        const wake = call ? noticeWake(call, note) : null
        if (wake) {
          if (wokenAt !== messages.length) woken = []
          wokenAt = messages.length
          woken.push(wake)
        }
        if (call && isAgentCall(call)) {
          call.notifiedAt ??= messages.length
          const ms = /<duration_ms>(\d+)<\/duration_ms>/.exec(msg.text)
          if (ms) call.durationMs = Number(ms[1])
          const uses = /<tool_uses>(\d+)<\/tool_uses>/.exec(msg.text)
          if (uses) call.toolUses = Number(uses[1])
        }
        continue
      }
      // The CLI writes each block of one reply as its own entry under the reply's message id, tool results between.
      // A rebuilt message renders its text above its tools, so text after a tool starts a message of its own.
      const run = role === 'assistant' && entry.message?.id ? lastByMessageId.get(entry.message.id) : undefined
      if (run && run === messages.at(-1) && !(msg.text && run.tools.length)) {
        run.thinking = joinBlocks(run.thinking, msg.thinking)
        run.text = joinBlocks(run.text, msg.text)
        run.tools.push(...msg.tools)
        continue
      }
      // Anything pushed after the notices means the reply didn't follow them.
      if (role === 'assistant' && woken.length && wokenAt === messages.length) msg.wokenBy = woken
      woken = []
      messages.push(msg)
      if (role === 'assistant' && entry.message?.id) lastByMessageId.set(entry.message.id, msg)
    }
  } finally {
    rl.close()
  }
  if (opts.turnUsage) {
    for (const [id, msg] of lastByMessageId) {
      const usage = opts.turnUsage.get(id)
      if (usage) msg.usage = usage
    }
  }

  const contextTokens = lastContextTokens > 0 ? lastContextTokens : null
  const total = messages.length
  // Only trips at the OOM safety ceiling (SAFETY_CAP), never in normal use: the UI
  // is virtualized, so the full transcript renders fine. `capped` stays for shape.
  if (total > cap) {
    return { messages: messages.slice(total - cap), total, capped: true, contextTokens, agentModel, agentEffort }
  }
  return { messages, total, capped: false, contextTokens, agentModel, agentEffort }
}
