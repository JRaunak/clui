import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import type { BlockedPrompt, CompactionMarker } from '../../../shared/sessions'
import { fmtTokens } from '../lib/formatTokens'
import {
  activeSlice,
  mcpAuthCopy,
  paneable,
  useActive,
  useSession,
  type ChatMessage,
  type HookNote,
  type MessageAttachment,
  type ShownAttachment,
  type PeerMessage,
  type ToolCall,
  type WokenTask
} from '../store'
import { FileLinkContext, Markdown, StreamingContext } from './Markdown'
import { attachmentChip, BADGE, ContextChip, legacyChip, refChip, unavailableChip } from './ContextChip'
import { openRef } from './ContextChips'
import { usePopover } from './Popover'
import { RefCard, SideCard, type CardRef } from './RefCard'
import { sideChatOf } from '../lib/side'
import { focusComposer } from './gates/GateFrame'
import { absOf } from '../lib/peek'
import { Button } from './Button'
import { parseRefs, type ContextReference } from '../../../shared/context'
import { baseOf } from '../lib/refCopy'
import { viaOf, type Via } from '../lib/motion'
import { useGuardedAsync } from '../lib/useGuardedAsync'
import { peerSenderOf } from '../lib/agents'
import { diveInto } from '../lib/dive'
import { InstrumentRow } from './InstrumentRow'
import { RunSentence } from './RunSentence'
import { foldPlan, signInAction } from '../lib/instrument'
import { IconArrowUp, IconChevron, IconClose, IconEye, IconFile, IconChecklist, IconMessage, IconNoEntry, IconSendToTray, IconShield, IconShieldOff, IconStop, IconWarn } from './Icon'
import { highlightOf } from '../lib/toolHighlight'
import { openFileAt, useLinkRoot } from '../lib/openLink'
import { formatCost } from '../lib/formatCost'
import { turnEndLine, wokenLine } from '../lib/turnEnd'
import { isListPriced, type ContextUsage, type PermissionDenial, type TurnUsage } from '../../../shared/events'
import { noticeCopy, noticeGroup, type NoticeSource } from '../lib/denialNotice'
import { deriveModelInfo } from '../../../shared/settings'

export { summarizeInput } from '../lib/instrument'

/** Non-image attachments render as a file chip matching the composer pill's language. */
function MessageAttachmentView({ att }: { att: ShownAttachment }): JSX.Element {
  if (att.kind === 'image') {
    return (
      <img
        src={att.previewUrl}
        alt={att.name || 'Attached image'}
        className="max-h-40 max-w-[200px] rounded-md border border-border object-contain"
      />
    )
  }
  const meta =
    att.kind === 'text' ? `${Math.max(1, Math.round(att.bytes / 1024))} KB · ${att.lines} lines` : `${Math.max(1, Math.round(att.bytes / 1024))} KB · PDF`
  return (
    <div className="flex items-center gap-2 rounded-md border border-border bg-bg-raised px-2.5 py-1.5">
      <IconFile className="h-4 w-4 shrink-0 text-dim" />
      <div className="flex min-w-0 flex-col">
        <span className="max-w-[160px] truncate text-xs text-content" title={att.name}>
          {att.name}
        </span>
        <span className="font-mono text-meta text-faint">{meta}</span>
      </div>
    </div>
  )
}

/** The composer inserts an agent mention as the literal token @"name (agent)", the quoted
 *  form the CLI needs to delegate the turn. Display-only: message.text keeps the literal
 *  token; the chip is styled by typeface + wash + @ sigil, not hue, so it can't collide
 *  with the scarce accent or the state-carrying status tones. Non-greedy up to the closing
 *  quote so agent names containing spaces still resolve. */
const AGENT_MENTION = /@"([^"]+?) \(agent\)"/g

/** Returns string runs interleaved with chip elements; the parent's whitespace-pre-wrap
 *  still governs the string runs, so newlines/spacing are preserved. */
function renderUserText(text: string): (string | JSX.Element)[] {
  AGENT_MENTION.lastIndex = 0
  const out: (string | JSX.Element)[] = []
  let last = 0
  let key = 0
  let m: RegExpExecArray | null
  while ((m = AGENT_MENTION.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    out.push(
      <span
        key={key++}
        className="rounded bg-bg-raised px-1 py-0.5 font-mono text-[0.8125rem] font-medium text-content"
      >
        @{m[1]}
      </span>
    )
    last = m.index + m[0].length
  }
  if (out.length === 0) return [text]
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** `rebuilt`: read back from the transcript rather than sent in this renderer's lifetime. */
export function MessageView({ message, hideThinking = false, rebuilt = false }: { message: ChatMessage; hideThinking?: boolean; rebuilt?: boolean }): JSX.Element {
  const live = useActive((s) => !!s?.busy && s.messages[s.messages.length - 1]?.id === message.id)
  const linkRoot = useLinkRoot(message.role === 'assistant' && !live)
  if (message.role === 'peer' && message.peer) return <PeerMessageView message={message} peer={message.peer} />
  if (message.compaction) return <CompactionDivider marker={message.compaction} />
  const isUser = message.role === 'user'
  if (!isUser && message.hookNotes) return <HookNotes notes={message.hookNotes} />
  // An assistant turn whose only content is entering plan mode renders as a bare full-width
  // marker, not an empty "Claude" bubble.
  if (
    !isUser &&
    !message.text &&
    !message.thinking &&
    message.tools.length > 0 &&
    message.tools.some((t) => isPlanEntry(t.name)) &&
    message.tools.every((t) => isPlanEntry(t.name) || isTaskListTool(t.name))
  ) {
    return <PlanModeDivider />
  }
  const entries = isUser ? [] : spineEntries(message)
  const hasSpine = lastToolsIndex(entries) >= 0
  return (
    <StreamingContext.Provider value={live}>
      <FileLinkContext.Provider value={linkRoot}>
        <div
          className="flex flex-col gap-2"
          data-ui={isUser ? 'prompt-row' : hasSpine ? 'spine' : undefined}
          id={isUser ? `msg-${message.id}` : undefined}
          tabIndex={isUser ? -1 : undefined}
        >
          {!isUser && message.wokenBy && <WokenByLine tasks={message.wokenBy} />}
          <div
            className={`relative flex items-center gap-1.5 text-label font-semibold ${isUser ? 'text-dim' : 'text-accent spine-seg'}`}
            data-seg={isUser ? undefined : hasSpine ? 'head' : 'none'}
          >
            {/* The speaker dot is the top of the spine, centred on the line 15px left of the column. */}
            {!isUser && (
              <span
                className="absolute left-[-18.5px] top-1/2 h-[7px] w-[7px] -translate-y-1/2 rounded-full bg-accent"
                aria-hidden="true"
              />
            )}
            {isUser ? 'You' : 'Claude'}
          </div>
          {/* A blocked prompt read back from disk whose wording didn't parse has no text to show. */}
          {(!isUser || message.text || message.attachments?.length) && (
            <div className={isUser ? 'max-w-[80%] self-start rounded-lg rounded-tl-sm bg-user px-3.5 py-2.5' : 'flex flex-col gap-2'}>
              {message.thinking && !(hideThinking && !message.text && message.tools.length === 0) && (
                <div className={isUser ? undefined : 'spine-seg'} data-seg={isUser ? undefined : hasSpine ? 'through' : 'none'}>
                  <ThinkingBlock text={message.thinking} />
                </div>
              )}
              {isUser ? (
                <UserContent message={message} rebuilt={rebuilt} />
              ) : (
                <SpineItems entries={entries} live={live} />
              )}
            </div>
          )}
          {isUser && message.hookNotes && <HookNotes notes={message.hookNotes} />}
          {isUser && message.blocked && <BlockedPromptNotice prompt={parseRefs(message.text).rest} blocked={message.blocked} />}
          {!isUser && message.denials && message.denials.length > 0 && <BlockedActions denials={message.denials} interactive={!!message.denialsInInteractive} />}
          {(!isUser || message.turnEnd) && (message.turnEnd || message.usage) && <TurnFooter message={message} />}
        </div>
      </FileLinkContext.Provider>
    </StreamingContext.Provider>
  )
}

/** The checklist tools (surfaced by the task puck, so their inline cards are noise here).
 *  Enumerated explicitly rather than startsWith('Task'), which also swallowed TaskOutput
 *  and TaskStop (task execution/stop results the user still needs to see). */
const CHECKLIST_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite'])
function isTaskListTool(name: string): boolean {
  return CHECKLIST_TOOLS.has(name)
}

/** Entering plan mode (EnterPlanMode, empty input) is a state transition, not a tool result
 *  worth a card. Its inline card is dropped and a divider marks the transition instead. */
function isPlanEntry(name: string): boolean {
  return name === 'EnterPlanMode'
}

/** Full-width transcript marker for the model switching into plan mode, mirroring the
 *  "resumed here" divider but carrying plan mode's info-blue identity. */
function PlanModeDivider(): JSX.Element {
  return (
    <div className="my-6 flex items-center gap-2 text-caps">
      <span className="h-px flex-1 bg-border" aria-hidden="true" />
      <span className="flex items-center gap-1.5 text-info">
        <IconChecklist className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="uppercase">entered plan mode</span>
      </span>
      <span className="h-px flex-1 bg-border" aria-hidden="true" />
    </div>
  )
}

function CompactionDivider({ marker }: { marker: CompactionMarker }): JSX.Element {
  return (
    <div className="my-6 flex items-center gap-2 text-caps uppercase text-faint">
      <span className="h-px flex-1 bg-border" aria-hidden="true" />
      <span>
        {marker.trigger === 'auto' ? 'auto-compacted' : 'compacted'}{' '}
        <span className="font-mono normal-case tracking-normal tabular-nums">
          {fmtTokens(marker.preTokens)} <span aria-hidden="true">→</span>
          <span className="sr-only">to</span> {fmtTokens(marker.postTokens)}
        </span>{' '}
        tokens
      </span>
      <span className="h-px flex-1 bg-border" aria-hidden="true" />
    </div>
  )
}

interface DeniedRow {
  tool: string
  target: string
  reason?: string
  count: number
}

/** Collapse identical tool+target+reason denials into one row with a ×count. */
function dedupeDenials(denials: PermissionDenial[]): DeniedRow[] {
  const rows: DeniedRow[] = []
  for (const d of denials) {
    const target = highlightOf(d.input)?.value ?? ''
    const row = rows.find((r) => r.tool === d.toolName && r.target === target && r.reason === d.reason)
    if (row) row.count++
    else rows.push({ tool: d.toolName, target, reason: d.reason, count: 1 })
  }
  return rows
}

const NOTICE_ORDER: NoticeSource[] = ['safety', 'unchecked', 'classifier', 'rule', undefined]

/** One notice per source, since each carries different guidance. The user's own gate Deny gets
 *  none: repeating their answer back reads as if something else intervened. */
function BlockedActions({ denials, interactive }: { denials: PermissionDenial[]; interactive: boolean }): JSX.Element | null {
  const groups = NOTICE_ORDER.map((source) => ({ source, denials: denials.filter((d) => noticeGroup(d) === source) })).filter(
    (g) => g.denials.length > 0
  )
  if (!groups.length) return null
  return (
    <div className="flex flex-col gap-1.5">
      {groups.map((g) => (
        <BlockedActionsNotice key={g.source ?? 'unknown'} source={g.source} denials={g.denials} interactive={interactive} />
      ))}
    </div>
  )
}

/** Info-blue, not error: a guard or rule acting as designed is not a fault. */
function BlockedActionsNotice({ source, denials, interactive }: { source: NoticeSource; denials: PermissionDenial[]; interactive: boolean }): JSX.Element {
  const [open, setOpen] = useState(false)
  const hintId = useId()
  const rows = dedupeDenials(denials)
  const first = rows[0]
  const { headline, label, hint, reasonInHint } = noticeCopy(source, denials, interactive)
  const Icon = source === 'rule' || !source ? IconShieldOff : IconShield
  return (
    <section className="rounded-r-md border-l-2 border-info bg-info/7 py-[9px] pl-[13px] pr-3" aria-label={label}>
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left"
        aria-expanded={open}
        aria-describedby={hint ? hintId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <IconChevron
          className={`h-3.5 w-3.5 shrink-0 text-info transition-transform ${open ? 'rotate-90' : ''}`}
          aria-hidden="true"
        />
        <Icon className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
        <span className="shrink-0 text-label font-medium text-info">{headline}</span>
        {/* Single-denial only: on multi, a one-item preview misdirects to an arbitrary (often
            benign) entry and hides the rest, so the count alone is the headline. */}
        {!open && denials.length === 1 && first && (
          <span className="flex min-w-0 flex-1 items-baseline gap-1 text-meta">
            <span className="shrink-0 text-dim">{first.tool}</span>
            {first.target && (
              <>
                <span className="shrink-0 text-faint" aria-hidden="true">
                  ·
                </span>
                <span className="min-w-0 truncate font-mono text-content">{first.target}</span>
              </>
            )}
          </span>
        )}
      </button>
      {hint && (
        <p id={hintId} className="mt-0.5 pl-11 text-meta text-dim">
          {hint}
        </p>
      )}
      {open && (
        <ul className="mt-1.5 flex flex-col gap-1 pl-11">
          {rows.map((r, i) => (
            <li key={i} className="text-meta">
              <div className="flex items-baseline gap-1.5">
                <span className="shrink-0 font-medium text-content">{r.tool}</span>
                {r.target && (
                  <>
                    <span className="shrink-0 text-faint" aria-hidden="true">
                      ·
                    </span>
                    <span className="min-w-0 break-all font-mono text-content">{r.target}</span>
                  </>
                )}
                {r.count > 1 && <span className="shrink-0 text-faint">×{r.count}</span>}
              </div>
              {r.reason && !reasonInHint && <p className="break-words text-dim">{r.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** True while the element's clamped content is taller than its box. Re-measured on resize, since
 *  opening a pane narrows the transcript and can clamp text that fit before. */
function useOverflows(ref: RefObject<HTMLElement>, text: string): boolean {
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (): void => setOverflows(el.scrollHeight > el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, text])
  return overflows
}

function HookNotes({ notes }: { notes: HookNote[] }): JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      {notes.map((n, i) => (
        <HookNoteRow key={i} note={n} />
      ))}
    </div>
  )
}

function HookNoteRow({ note }: { note: HookNote }): JSX.Element {
  return note.level === 'warning' && !note.event && !note.plugin ? <CliWarningRow note={note} /> : <HookLine note={note} />
}

/** The first turn another model answered in place of the chosen one. Not a live region: the model chip announces it. */
function FallbackNoteRow({ text }: { text: string }): JSX.Element {
  return (
    <div data-ui="fallback-note" className="flex items-start gap-2 text-label text-content">
      <span className="flex h-[1lh] shrink-0 items-center">
        <IconWarn className="h-3.5 w-3.5 text-warn" aria-hidden="true" />
      </span>
      <span className="min-w-0 break-words">{text}</span>
    </div>
  )
}

/** A session-wide warning from the CLI itself, which the user can act on, so it reads at body weight. */
function CliWarningRow({ note }: { note: HookNote }): JSX.Element {
  const live = useActive((s) => !!s && !s.exited)
  const cwd = useActive((s) => s?.cwd ?? '')
  const ephemeral = useActive((s) => !!s?.ephemeral)
  const startSession = useSession((s) => s.startSession)
  const [startHere, pending] = useGuardedAsync(() => startSession(cwd, undefined, ephemeral ? { ephemeral: true } : undefined))
  const server = note.remedy === 'mcp-sign-in' ? note.server : undefined
  const auth = useActive((s) => (server ? s?.mcpAuth[server] : undefined))
  const handleId = useActive((s) => s?.handleId ?? '')
  const signIn = useSession((s) => s.mcpSignIn)
  const action = server && live ? signInAction(auth) : null
  const line = server ? mcpAuthCopy(auth, true) : null
  const signInFocused = useRef(false)
  useEffect(() => {
    if (action || !signInFocused.current) return
    signInFocused.current = false
    if (document.activeElement === document.body) focusComposer()
  }, [action])
  return (
    <div data-ui="cli-warning" className="flex items-center gap-2 text-label text-content">
      <IconWarn className="h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
      {line && server ? (
        <span data-ui="launch-mcp-auth" className="min-w-0 break-words">
          {line[0]}
          <span className="font-mono">{server}</span>
          {line[1]}
        </span>
      ) : (
        <span className="min-w-0 whitespace-pre-wrap break-words">{note.text}</span>
      )}
      {note.remedy === 'new-session' && live && (
        <button
          type="button"
          disabled={pending}
          onClick={() => void startHere()}
          className="h-7 shrink-0 rounded-md border border-border px-2 text-label font-medium text-content pointer-fine:hover:bg-bg-raised"
        >
          New session here
        </button>
      )}
      {server && action && (
        <button
          type="button"
          data-ui="launch-mcp-sign-in"
          aria-busy={auth?.busy || undefined}
          aria-label={action === 'sign-in' ? `Sign in to ${server}` : undefined}
          onClick={() => void signIn(handleId, server)}
          onFocus={() => {
            signInFocused.current = true
          }}
          // A blur to nowhere can be the button unmounting under the focus, which the effect above hands on.
          onBlur={(e) => {
            if (e.relatedTarget) signInFocused.current = false
          }}
          className="h-7 shrink-0 rounded-md border border-border px-2 text-label font-medium text-content pointer-fine:hover:bg-bg-raised aria-busy:cursor-default"
        >
          {action === 'sign-in' ? 'Sign in' : action}
        </button>
      )}
    </div>
  )
}

/** A hook's message, muted: it's context the user configured, not something to act on. */
function HookLine({ note }: { note: HookNote }): JSX.Element {
  const textRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  // Measured clamped: once open, the clamp is off and the text always fits.
  const clamped = useOverflows(textRef, note.text)
  return (
    <div data-ui="hook-note" data-source={note.plugin ? 'plugin' : undefined} className="flex items-baseline gap-1.5 text-meta text-dim">
      {note.plugin ? (
        <span className="shrink-0 text-faint">
          <span className="font-mono">{note.plugin}</span> plugin
        </span>
      ) : note.event && (
        <span className="shrink-0 text-faint">
          <span className="font-mono">
            {note.event}
            {note.matcher && `:${note.matcher}`}
          </span>{' '}
          hook
        </span>
      )}
      <span className="flex min-w-0 flex-col items-start">
        <span ref={textRef} className={`whitespace-pre-wrap break-words ${open ? '' : 'line-clamp-3'}`}>
          {note.text}
        </span>
        {(clamped || open) && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="min-h-6 rounded text-faint transition-colors hover:text-content"
          >
            {open ? 'Show less' : 'Show more'}
          </button>
        )}
      </span>
      {note.count > 1 && (
        <span className="shrink-0 tabular-nums text-faint">
          <span aria-hidden="true">×{note.count}</span>
          <span className="sr-only">{note.count} times</span>
        </span>
      )}
    </div>
  )
}

/** Warn, not error: the hook did what it was configured to do. The prompt never reached Claude, so
 *  the way forward is editing it. */
function BlockedPromptNotice({ prompt, blocked }: { prompt: string; blocked: BlockedPrompt }): JSX.Element {
  const [open, setOpen] = useState(false)
  const reasonRef = useRef<HTMLDivElement>(null)
  const clamped = useOverflows(reasonRef, blocked.reason)
  const detailsId = useId()
  const setDraftText = useSession((s) => s.setDraftText)
  const handleId = useActive((s) => s?.handleId ?? null)

  const edit = (): void => {
    if (!handleId) return
    // Read at click time, so typing in the composer doesn't re-render every blocked notice.
    const draft = activeSlice(useSession.getState())?.draftText ?? ''
    if (draft !== prompt) setDraftText(handleId, draft.trim() ? `${prompt}\n\n${draft}` : prompt)
    requestAnimationFrame(() => {
      const ta = document.querySelector<HTMLTextAreaElement>('[data-composer-input]')
      if (!ta) return
      ta.focus()
      ta.setSelectionRange(ta.value.length, ta.value.length)
    })
  }

  return (
    <section
      data-ui="prompt-blocked"
      className="rounded-r-md border-l-2 border-warn bg-warn/7 py-[9px] pl-[13px] pr-3"
      aria-label="Prompt blocked"
    >
      <div className="flex items-center gap-2">
        <IconNoEntry className="h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
        <span className="text-label font-medium text-warn">
          Blocked by your <span className="font-mono">UserPromptSubmit</span> hook
        </span>
      </div>
      <div ref={reasonRef} id={blocked.command ? undefined : detailsId} className={`mt-1 whitespace-pre-wrap break-words text-ui text-content ${open && !blocked.command ? '' : 'line-clamp-3'}`}>
        {blocked.reason}
      </div>
      <div className="mt-0.5 text-meta text-dim">Claude didn&apos;t receive this prompt.</div>
      {(prompt || blocked.command || clamped) && (
        <div className="mt-2 flex items-center gap-2">
          {prompt && (
            <Button data-ui="blocked-edit-prompt" variant="control" size="sm" onClick={edit}>
              Edit prompt
            </Button>
          )}
          {(blocked.command || clamped || open) && (
            <button
              type="button"
              data-ui="blocked-hook-command"
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen((o) => !o)}
              className="flex h-6 items-center gap-1 rounded px-1.5 text-meta text-dim transition-colors hover:text-content"
            >
              <IconChevron className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
              {`${open ? 'Hide' : 'Show'} ${blocked.command ? 'hook command' : 'full message'}`}
            </button>
          )}
        </div>
      )}
      {open && blocked.command && (
        <div id={detailsId}>
          <pre className="mt-1.5 whitespace-pre-wrap break-all rounded-md border border-border px-2.5 py-1.5 font-mono text-code text-content">
            {blocked.command}
          </pre>
          {clamped && <div className="mt-1.5 whitespace-pre-wrap break-words text-ui text-content">{blocked.reason}</div>}
        </div>
      )}
    </section>
  )
}

/** It isn't Claude's output, so it sits above the speaker label, off the spine. */
function WokenByLine({ tasks }: { tasks: WokenTask[] }): JSX.Element {
  const { text, title } = wokenLine(tasks)
  const monitors = tasks.every((t) => t.kind === 'monitor')
  const Glyph = monitors ? IconEye : IconSendToTray
  return (
    <div data-ui="woken-by" data-kind={monitors ? 'monitor' : undefined} className="mb-1 flex items-center gap-1.5 text-meta text-dim">
      <Glyph className="h-3.5 w-3.5 shrink-0 text-info" />
      <span className="max-w-[48ch] truncate" title={title}>
        {text}
      </span>
    </div>
  )
}

/** The turn's record on the left, its cost on the right. The waiting count follows the tray as
 *  tasks end, and nothing here ticks. */
function TurnFooter({ message }: { message: ChatMessage }): JSX.Element | null {
  const rec = message.turnEnd
  const waiting = useActive((s) => rec?.bgTaskIds?.filter((id) => s?.backgroundTasks[id]?.status === 'running').length ?? 0)
  const line = rec ? turnEndLine(rec.reason, rec.durationMs, waiting) : null
  if (!line && !message.usage) return null
  const Glyph = line?.glyph === 'stop' ? IconStop : line?.glyph === 'warn' ? IconWarn : line?.glyph === 'send' ? IconArrowUp : null
  return (
    <div data-ui="turn-footer" className="flex items-start justify-between gap-3">
      {line ? (
        <p className={`flex min-h-6 min-w-0 items-center gap-1.5 text-meta ${Glyph ? 'text-dim' : 'text-faint'}`} title={line.title}>
          {Glyph && <Glyph className="h-3 w-3 shrink-0 text-dim" />}
          <span className="truncate">{line.text}</span>
        </p>
      ) : (
        <span />
      )}
      {message.usage && <TurnUsageTrailer usage={message.usage} id={message.id} />}
    </div>
  )
}

const UNRECORDED = 'Not recorded for this turn'

function UsageRow({ label, value, strong, title }: { label: string; value: string; strong?: boolean; title?: string }): JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-6" title={title}>
      <dt className="text-faint">{label}</dt>
      <dd className={`font-mono tabular-nums ${strong ? 'text-content' : 'text-dim'}`}>{value}</dd>
    </div>
  )
}

/** This TURN's usage (the store deltas it off the cumulative envelope), the actionable signal
 *  for spotting the turn that blew the cache. The cumulative total lives in the footer + ring.
 *  Cache read vs creation is the Bedrock money signal, so cache creation gets its own row only
 *  when this turn actually wrote cache. */
function TurnUsageTrailer({ usage, id }: { usage: TurnUsage; id: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  const totalInput = usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens
  const cachedPct = totalInput > 0 ? Math.round((usage.cacheReadInputTokens / totalInput) * 100) : 0
  const n = (v: number): string => v.toLocaleString('en-US')
  const panelId = `turn-usage-${id}`
  const estimate = isListPriced(usage)
  const byCost = usage.models.length > 1 ? [...usage.models].sort((a, b) => (b.costUSD ?? -1) - (a.costUSD ?? -1)) : []
  const group = [usage.costUSD, ...usage.models.map((m) => m.costUSD)].filter((v): v is number => v !== undefined)
  const fmtCost = (v: number | undefined): string => (v === undefined ? '-' : formatCost(v, group))
  return (
    <div className="flex shrink-0 flex-col items-end">
      <button
        type="button"
        className="flex min-h-[24px] items-center gap-1 rounded px-1.5 font-mono text-meta tabular-nums text-faint transition-colors hover:text-content"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${usage.costUSD === undefined ? 'Turn cost not recorded' : `${estimate ? 'Estimated turn cost' : 'Turn cost'} ${fmtCost(usage.costUSD)}`}, show breakdown`}
        title={estimate ? 'Estimated at list prices' : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <IconChevron className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        {fmtCost(usage.costUSD)}
      </button>
      {open && (
        <div id={panelId} className="mt-1 w-80 max-w-full rounded-md border border-border bg-bg-elev px-3 py-2 text-meta">
          <dl className="flex flex-col gap-1">
            <UsageRow label="Turn cost" value={fmtCost(usage.costUSD)} strong title={usage.costUSD === undefined ? UNRECORDED : undefined} />
            <UsageRow label="Tokens" value={`${n(usage.inputTokens)} in · ${n(usage.outputTokens)} out`} />
            <UsageRow
              label="Cache read"
              value={totalInput > 0 ? `${n(usage.cacheReadInputTokens)} · ${cachedPct}% cached` : n(usage.cacheReadInputTokens)}
            />
            {usage.cacheCreationInputTokens > 0 && (
              <UsageRow label="Cache creation" value={n(usage.cacheCreationInputTokens)} />
            )}
            {usage.thinkingTokens > 0 && <UsageRow label="Thinking" value={n(usage.thinkingTokens)} />}
          </dl>
          {!!byCost.length && (
            <>
              <p className="mt-2 text-faint">By model</p>
              <dl className="mt-1 flex flex-col gap-1">
                {byCost.map((m) => (
                  <div key={m.id ?? m.model} className="flex items-baseline justify-between gap-6" title={m.costUSD === undefined ? UNRECORDED : undefined}>
                    <dt className="min-w-0 truncate text-faint" title={m.id ?? m.model}>
                      {deriveModelInfo(m.model).label}
                    </dt>
                    <dd className="shrink-0 font-mono tabular-nums text-dim">{fmtCost(m.costUSD)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {estimate && <p className="mt-1 border-t border-border pt-1 text-meta text-faint">Estimated at list prices. Your bill may differ.</p>}
        </div>
      )}
    </div>
  )
}

/** A body that fits one line renders expanded with no chevron (collapsing a one-liner is
 *  pointless friction); longer bodies collapse by default to a one-line preview. */
const MESSAGE_COLLAPSE_OVER = 72

const MESSAGE_SHELL = 'rounded-r-md border-l-2 border-info bg-info/7 py-[9px] pl-[13px] pr-3'
// A fixed leading slot for the chevron; the pending and short headers hold an empty one so
// the glyph/name column aligns across states (else stacked short + collapsed blocks don't).
const gutter = <span className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />

/**
 * An inbound peer message, from another session or from one of this session's subagents.
 * Info-blue (never terracotta), with identity on the glyph + name + verb, not hue alone; a
 * session's name carries an @ sigil. Pending is the anonymous placeholder that backfills in
 * place when the peer-origin result lands.
 */
function PeerMessageView({ message, peer }: { message: ChatMessage; peer: PeerMessage }): JSX.Element {
  // Crossfade the resolved header only on the live pending-to-resolved flip (same mounted
  // item), not on a fresh mount of an already-resolved block (resume / scroll re-entry),
  // where prevPending starts false.
  const [justResolved, setJustResolved] = useState(false)
  const prevPending = useRef(peer.pending)
  useEffect(() => {
    if (prevPending.current && !peer.pending) {
      setJustResolved(true)
      const t = setTimeout(() => setJustResolved(false), 220)
      prevPending.current = peer.pending
      return () => clearTimeout(t)
    }
    prevPending.current = peer.pending
    return undefined
  }, [peer.pending])
  const [toolId = '', label = ''] = useActive((s) => {
    const sender = s ? peerSenderOf(s, peer) : null
    return sender ? `${sender.toolId ?? ''}\0${sender.label}` : ''
  }).split('\0')

  if (peer.pending) {
    return (
      <div className={`${MESSAGE_SHELL} border-dashed`}>
        <div className="flex items-center gap-2">
          {gutter}
          <IconMessage className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
          {/* Accessible text is the stable sentence; the dots are decorative. */}
          <span className="text-label font-medium text-faint">
            A peer session is messaging this session
            <span className="peer-ellipsis inline-flex" aria-hidden="true">
              <b>.</b>
              <b>.</b>
              <b>.</b>
            </span>
          </span>
        </div>
      </div>
    )
  }
  return (
    <MessageBlock
      from={label}
      text={message.text}
      fresh={justResolved}
      onOpen={toolId ? (e) => diveInto(toolId, viaOf(e), undefined, message.id) : undefined}
      openLabel={`${label}, open transcript`}
    />
  )
}

/** A message someone sent in: a peer session or a subagent to this session, or Claude to one of its agents. Collapsible via
 *  ToolGroup's local-state pattern; Virtuoso remeasures on the height change. */
export function MessageBlock({ from, verb: said = 'messaged', text, defaultOpen, fresh, onOpen, openLabel }: { from: string; verb?: string; text: string; defaultOpen?: boolean; fresh?: boolean; onOpen?: (e: MouseEvent) => void; openLabel?: string }): JSX.Element {
  const long = text.includes('\n') || text.length > MESSAGE_COLLAPSE_OVER
  const [open, setOpen] = useState(defaultOpen ?? !long)
  const head = fresh ? 'peer-head-in' : ''
  const glyph = <IconMessage className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
  const name = (
    <span className="min-w-0 truncate text-label font-semibold text-info" title={from}>
      {from}
    </span>
  )
  // Full-strength info (not reduced opacity) for the contrast margin verified.
  const verb = <span className="shrink-0 text-meta text-info">{said}</span>

  return (
    <div className={MESSAGE_SHELL}>
      <div className="flex items-center gap-2">
        {long ? (
          <button
            type="button"
            className={`flex min-w-0 flex-1 items-center gap-2 text-left ${head}`}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <IconChevron
              className={`h-3.5 w-3.5 shrink-0 text-info transition-transform ${open ? 'rotate-90' : ''}`}
              aria-hidden="true"
            />
            {glyph}
            {name}
            {open ? (
              verb
            ) : (
              <span className="min-w-0 flex-1 truncate text-label italic text-dim">{text}</span>
            )}
          </button>
        ) : (
          <div className={`flex min-w-0 flex-1 items-center gap-2 ${head}`}>
            {gutter}
            {glyph}
            {name}
            {verb}
          </div>
        )}
        {onOpen && (
          <button
            type="button"
            className="-my-[3px] min-h-6 shrink-0 px-1.5 text-meta text-dim hover:text-content"
            aria-label={openLabel}
            onClick={onOpen}
          >
            Open transcript
          </button>
        )}
      </div>
      {open && (
        <div className="mb-px mt-2 whitespace-pre-wrap pl-[43px] text-sm text-content max-w-[70ch]">
          {text}
        </div>
      )}
    </div>
  )
}

type SpineEntry =
  | { kind: 'text'; text: string; contextUsage?: ContextUsage }
  | { kind: 'divider' }
  | { kind: 'hook'; note: HookNote }
  | { kind: 'fallback'; text: string }
  | { kind: 'tools'; tools: ToolCall[] }

/** Flattens a message into spine entries in stream order. Consecutive tools coalesce into one run
 *  (so a fan-out folds as one); entering plan mode breaks the run with a divider. */
function spineEntries(message: ChatMessage): SpineEntry[] {
  const out: SpineEntry[] = []
  if (message.blocks.length === 0) {
    // Rebuilt from disk: no stream order survives, so text, then the plan marker, then tools.
    if (message.text) out.push({ kind: 'text', text: message.text, contextUsage: message.contextUsage })
    if (message.tools.some((t) => isPlanEntry(t.name))) out.push({ kind: 'divider' })
    const tools = message.tools.filter((t) => !isTaskListTool(t.name) && !isPlanEntry(t.name))
    if (tools.length) out.push({ kind: 'tools', tools })
    return out
  }
  const byId = new Map(message.tools.map((t) => [t.id, t]))
  let run: ToolCall[] = []
  const flush = (): void => {
    if (run.length) out.push({ kind: 'tools', tools: run })
    run = []
  }
  for (const b of message.blocks) {
    if (b.kind === 'text') {
      flush()
      if (b.text.trim()) out.push({ kind: 'text', text: b.text, contextUsage: message.contextUsage })
      continue
    }
    if (b.kind === 'hook') {
      flush()
      out.push({ kind: 'hook', note: b })
      continue
    }
    if (b.kind === 'fallback') {
      flush()
      out.push(b)
      continue
    }
    const tc = byId.get(b.id)
    if (!tc) continue
    if (isPlanEntry(tc.name)) {
      flush()
      out.push({ kind: 'divider' })
    } else if (!isTaskListTool(tc.name)) run.push(tc)
  }
  flush()
  return out
}

function lastToolsIndex(entries: SpineEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].kind === 'tools') return i
  return -1
}

/** Items above the last tool run carry the line down; items after it (closing prose) don't. A run settles once a later
 *  block follows it and every call has returned, or when the turn ends. */
function SpineItems({ entries, live }: { entries: SpineEntry[]; live: boolean }): JSX.Element {
  const last = lastToolsIndex(entries)
  return (
    <>
      {entries.map((e, i) => {
        if (e.kind === 'tools') {
          const settled = !live || (i < entries.length - 1 && e.tools.every((t) => t.result !== undefined))
          return <ToolGroup key={e.tools[0].id} tools={e.tools} settled={settled} spine={i === last ? 'end' : 'through'} />
        }
        return (
          <div key={i} className="spine-seg" data-seg={i < last ? 'through' : 'none'}>
            {e.kind === 'text' ? (
              <Markdown text={e.text} contextUsage={e.contextUsage} />
            ) : e.kind === 'hook' ? (
              <HookNoteRow note={e.note} />
            ) : e.kind === 'fallback' ? (
              <FallbackNoteRow text={e.text} />
            ) : (
              <PlanModeDivider />
            )}
          </div>
        )
      })}
    </>
  )
}

const NONE: ReadonlySet<string> = new Set()

/**
 * A run of consecutive tool calls: always the sentence, then every row, so no count of calls remounts anything. Done
 * routine rows fold into the sentence and stay mounted under `hidden`. On the spine each bead sits on the line, and
 * 'end' marks the run that carries the transcript item's last bead. AgentTab keeps the default 'off', which puts beads
 * inline because its column has no spine gutter.
 */
export function ToolGroup({
  tools,
  settled,
  spine = 'off'
}: {
  tools: ToolCall[]
  settled: boolean
  spine?: 'off' | 'through' | 'end'
}): JSX.Element {
  // A row opened outside the sentence is kept out of it for good, closed or not. A row opened inside it keeps counting
  // and closes with it, so the count never changes under the reader.
  const [openIds, setOpenIds] = useState(NONE)
  const [keptIds, setKeptIds] = useState(NONE)
  const [sentenceOpen, setSentenceOpen] = useState(false)
  const [revealIds, setRevealIds] = useState(NONE)
  const [focusId, setFocusId] = useState<string | null>(null)
  const uid = useId()
  const runRef = useRef<HTMLDivElement>(null)
  const sentenceRef = useRef<HTMLButtonElement>(null)
  const plan = foldPlan(tools, { settled, keptIds, focusId, sentenceOpen })
  const isHidden = (id: string): boolean => plan.mergedInto.has(id) || (!sentenceOpen && plan.folded.has(id))
  const hiddenKey = tools.filter((t) => isHidden(t.id)).map((t) => t.id).join(' ')
  // Runs before Chromium's focus fixup, so a row that just hid still holds focus here and it never falls to <body>.
  useLayoutEffect(() => {
    const a = document.activeElement
    const row = a instanceof HTMLElement && runRef.current?.contains(a) ? a.closest<HTMLElement>('[data-row-id]') : null
    if (!row?.hidden) return
    const keep = plan.mergedInto.get(row.dataset.rowId ?? '')
    const to = keep ? document.getElementById(`${uid}${keep}`)?.querySelector('button') : sentenceRef.current
    to?.focus({ preventScroll: true })
  }, [hiddenKey])
  const toggleRow = (id: string): void => {
    if (!openIds.has(id) && !(sentenceOpen && plan.folded.has(id))) setKeptIds((s) => new Set(s).add(id))
    setOpenIds((s) => {
      const next = new Set(s)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }
  const toggleSentence = (e: MouseEvent): void => {
    setRevealIds(!sentenceOpen && viaOf(e) === 'pointer' ? plan.folded : NONE)
    setOpenIds((s) => new Set([...s].filter((id) => keptIds.has(id))))
    setSentenceOpen((o) => !o)
  }
  const placement = spine === 'off' ? 'inline' : 'spine'
  const seg = (id: string | null): 'through' | 'end' => (spine === 'end' && plan.lastVisible === id ? 'end' : 'through')
  const folded = tools.filter((t) => plan.folded.has(t.id))
  return (
    <div
      ref={runRef}
      data-ui="run"
      data-spine={spine === 'off' ? undefined : spine}
      className="@container relative flex flex-col gap-0.5"
      onFocus={(e) => setFocusId(e.target.closest<HTMLElement>('[data-row-id]')?.dataset.rowId ?? null)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocusId(null)
      }}
    >
      <RunSentence
        tools={folded}
        open={sentenceOpen}
        onToggle={toggleSentence}
        controls={folded.map((t) => `${uid}${t.id}`).join(' ')}
        placement={placement}
        seg={seg(null)}
        hidden={!folded.length}
        buttonRef={sentenceRef}
      />
      {tools.map((t) => (
        <InstrumentRow
          key={t.id}
          tool={t}
          placement={placement}
          seg={seg(t.id)}
          id={`${uid}${t.id}`}
          open={openIds.has(t.id)}
          onToggle={() => toggleRow(t.id)}
          hidden={isHidden(t.id)}
          reveal={revealIds.has(t.id)}
          edits={plan.merged.get(t.id)}
        />
      ))}
    </div>
  )
}

function ThinkingBlock({ text }: { text: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  return (
    <div className="text-xs">
      <button
        type="button"
        className="-ml-1.5 flex min-h-[24px] items-center gap-1 rounded px-1.5 text-xs text-faint transition-colors hover:text-content"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <IconChevron className={`h-3 w-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        Reasoning
      </button>
      {open && (
        <div id={panelId} className="mt-1 border-l-2 border-border px-2.5 py-1.5 text-dim italic [&_*]:text-dim">
          <Markdown text={text} />
        </div>
      )}
    </div>
  )
}

/** A sent message's reference block shows as chips; the block itself went to Claude only. A current reference
 *  claims its crop by content-array index. A legacy block can only pair by order: its crops travel first among
 *  the images, in pin order. Every chip opens its card; with a pane, ⌘-click opens a file or folder, and a change's
 *  file in Claude changes while the session still has them. A page has nothing to open, since its document is gone. */
function UserContent({ message, rebuilt }: { message: ChatMessage; rebuilt: boolean }): JSX.Element {
  const handleId = useActive((s) => s?.handleId ?? null)
  const cwd = useActive((s) => s?.cwd ?? null)
  const changes = useActive((s) => s?.changes)
  const pane = useActive(paneable)
  const changeRead = useActive((s) => s?.changeRead ?? null)
  // A side chat's first message leads with the read-only line it was sent with, shown as sent.
  const readOnly = useActive((s) => s?.side?.readOnly ?? null)
  const lead = readOnly && message.text.startsWith(`${readOnly}\n\n`) ? readOnly : null
  const { refs, rest: text } = parseRefs(lead ? message.text.slice(lead.length + 2) : message.text)
  const changeKey = refs.flatMap((r) => (r.kind === 'current' && r.value.ref.kind === 'change' ? [r.value.ref.changeRef] : [])).join(',')
  // Only main knows whether a grant survived; a bubble sent in this renderer is never asked, since its grant
  // activates on write, after the bubble is already on screen.
  const [readable, setReadable] = useState<Map<string, boolean> | null>(null)
  useEffect(() => {
    if (!rebuilt || !handleId || !changeKey || changeRead === false) return
    let live = true
    const list = changeKey.split(',')
    window.clui
      .changeRefStatus(handleId, list)
      .then((ok) => live && setReadable(ok.length === list.length ? new Map(list.map((r, i) => [r, ok[i]])) : null))
      .catch(() => live && setReadable(null))
    return () => {
      live = false
    }
  }, [rebuilt, handleId, changeKey, changeRead])
  const unavailable = (ref: ContextReference | null): boolean => ref?.kind === 'change' && (changeRead === false || readable?.get(ref.changeRef) === false)
  const all = message.attachments ?? []
  const images = all.filter((a): a is Extract<MessageAttachment, { kind: 'image' }> => a.kind === 'image')
  const legacyThumbs = images.slice(0, refs.filter((r) => r.kind === 'legacy' && r.value.crop).length)
  const names = new Map<string, number>()
  const named = (ref: ContextReference): ref is Extract<ContextReference, { kind: 'file' | 'change' }> => ref.kind === 'file' || ref.kind === 'change'
  for (const r of refs) if (r.kind === 'current' && named(r.value.ref)) names.set(baseOf(r.value.ref.path), (names.get(baseOf(r.value.ref.path)) ?? 0) + 1)
  let next = 0
  const chips = refs.map((r) => {
    if (r.kind === 'legacy') {
      const thumb = r.value.crop ? legacyThumbs[next++] : undefined
      const card: CardRef = { form: 'legacy', pin: r.value, crop: thumb?.previewUrl }
      return { view: legacyChip(`l${r.value.n}`, r.value.n, r.value.kind, r.value.name, r.value.host, thumb?.previewUrl), thumb, ref: null, card }
    }
    const { ref, visualAttachmentIndex: vi } = r.value
    const thumb = vi === undefined ? undefined : images.find((a) => a.blockIndex === vi)
    const dupe = named(ref) && (names.get(baseOf(ref.path)) ?? 0) > 1
    const view = refChip(ref, r.n, cwd, thumb?.previewUrl, dupe)
    const card: CardRef = { form: 'sent', ref, crop: thumb?.previewUrl, addable: !unavailable(ref) }
    return { view: unavailable(ref) ? unavailableChip(view) : view, thumb, ref, card }
  })
  // The sent revision may be stale, so a file opens scrolled to the range with nothing selected.
  const opener = (ref: ContextReference | null): ((via: Via) => void) | undefined => {
    if (!pane || !handleId || !ref || ref.kind === 'browser' || ref.kind === 'path') return undefined
    const abs = absOf(cwd, ref.path)
    if (ref.kind === 'change') return changes?.some((c) => c.path === abs) ? (via) => openRef(handleId, { ref: { ...ref, path: abs } }, via) : undefined
    const line = ref.kind === 'file' ? ref.lines?.start : undefined
    return (via) => openFileAt(handleId, abs, { line }, ref.kind === 'folder', via)
  }
  const hintId = useId()
  const [card, setCard] = useState<{ key: string; via: Via } | null>(null)
  const pop = usePopover<HTMLButtonElement>({ placement: 'down', align: 'start' })
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  /** The chip whose open card a pointerdown just light-dismissed, so its click doesn't reopen it. */
  const dismissedBy = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!card) return
    pop.triggerRef.current = buttons.current.get(card.key) ?? null
    pop.show(card.via)
    pop.popRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card])
  // A bubble the transcript virtualizes away takes its card with it; focus would otherwise fall to the body.
  useLayoutEffect(() => {
    const el = pop.popRef.current
    return () => {
      if (el?.contains(document.activeElement)) focusComposer()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const shown = card ? chips.find((c) => c.view.key === card.key) : undefined
  const openable = chips.some((c) => !!opener(c.ref))
  const inert = chips.some((c) => !opener(c.ref) && c.ref?.kind !== 'path')
  const pathOnly = chips.some((c) => c.ref?.kind === 'path')
  const notes = refs.flatMap((r) => (r.kind === 'current' && r.value.ref.note ? [{ n: r.n, note: r.value.ref.note }] : []))
  const used = new Set<MessageAttachment | undefined>(chips.map((c) => c.thumb))
  const rest = all
    .filter((a): a is ShownAttachment => a.kind !== 'image-unavailable' && !used.has(a))
    .map((att, i) => ({ att, key: `side${i}`, chat: sideChatOf(att) }))
  const chat = rest.find((a) => a.key === card?.key)?.chat
  const chats = rest.some((a) => a.chat)
  const lost = all.filter((a) => a.kind === 'image-unavailable').length
  const peekOf = (key: string) => ({
    peek: { expanded: pop.open && card?.key === key, ref: (el: HTMLButtonElement | null) => void (el ? buttons.current.set(key, el) : buttons.current.delete(key)) },
    style: card?.key === key ? pop.triggerProps.style : undefined
  })
  const dismiss = (): void => void (dismissedBy.current = pop.open ? card?.key ?? null : null)
  return (
    <>
      {chips.length > 0 && (
        <>
          <div className="flex flex-wrap gap-2" onPointerDownCapture={dismiss}>
            {chips.map((c) => {
              const o = opener(c.ref)
              const key = c.view.key
              return (
                <ContextChip
                  key={key}
                  view={c.view}
                  {...peekOf(key)}
                  describedBy={`${hintId}${o ? 'o' : c.ref?.kind === 'path' ? 'p' : 'i'}`}
                  onOpen={(e) => {
                    if (dismissedBy.current === key) return void (dismissedBy.current = null)
                    if (e.metaKey) return o?.(viaOf(e))
                    setCard({ key, via: viaOf(e) })
                  }}
                />
              )
            })}
          </div>
          {openable && (
            <span id={`${hintId}o`} hidden>
              Shows a preview. Command-click opens it in the pane.
            </span>
          )}
        </>
      )}
      {(inert || chats) && (
        <span id={`${hintId}i`} hidden>
          Shows a preview.
        </span>
      )}
      {pathOnly && (
        <span id={`${hintId}p`} hidden>
          Shows the path.
        </span>
      )}
      {chat ? (
        <SideCard pop={pop} chat={chat} sent />
      ) : (
        (chips.length > 0 || chats) && handleId && <RefCard pop={pop} handleId={handleId} shown={shown?.card} n={shown?.view.n ?? 0} cwd={cwd} onOpen={opener(shown?.ref ?? null)} />
      )}
      {notes.length > 0 && (
        <ul aria-label="Notes" data-ui="ref-notes" className="flex flex-col gap-1">
          {notes.map(({ n, note }) => (
            <li key={n} className="flex items-start gap-2 text-meta text-dim">
              <span aria-hidden="true" className={BADGE}>
                {n}
              </span>
              <span title={note} className="line-clamp-2 whitespace-pre-wrap break-words">
                <span className="sr-only">Note on reference {n}: </span>
                {note}
              </span>
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <div className="flex flex-wrap gap-2" onPointerDownCapture={dismiss}>
          {rest.map(({ att, key, chat }) =>
            chat ? (
              <ContextChip
                key={key}
                view={attachmentChip(key, att, true)}
                {...peekOf(key)}
                describedBy={`${hintId}i`}
                onOpen={(e) => {
                  if (dismissedBy.current === key) return void (dismissedBy.current = null)
                  setCard({ key, via: viaOf(e) })
                }}
              />
            ) : (
              <MessageAttachmentView key={key} att={att} />
            )
          )}
        </div>
      )}
      {lost > 0 && <p data-ui="image-unavailable" className="text-meta text-dim">{lost === 1 ? 'Image not available' : `${lost} images not available`}</p>}
      {lead && (
        <p data-ui="side-readonly-line" className="mb-1.5 text-meta text-dim">
          {lead}
        </p>
      )}
      {text && <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-content">{renderUserText(text)}</div>}
    </>
  )
}
