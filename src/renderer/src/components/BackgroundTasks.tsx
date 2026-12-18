/**
 * Background-task indicator for the bottom info bar. A backgrounded task keeps running
 * after the turn's `result` fires, so this is deliberately NOT in the composer, which is
 * reserved for the foreground turn's verb+timer footer. Blue reads as "ambient /
 * informational, no action needed", distinct from amber foreground running.
 *
 * This tray holds backgrounded subagents (taskType 'local_agent'), bg bash shells, Monitors and schedules.
 * A subagent row opens its forwarded transcript, keyed by toolUseId (the parent tool_use id).
 */
import { useEffect, useRef, useState } from 'react'
import {
  useActive,
  useSession,
  subagentOwnerOfTask,
  resetPhrase,
  EMPTY_SCHEDULES,
  type BackgroundTask,
  type SessionSchedule,
  type MonitorRecord,
  type NestedSubagent,
  type SubagentMessage
} from '../store'
import { usePopover } from './Popover'
import { useStopFocus } from '../lib/useStopFocus'
import { IconCheck, IconStop, IconWarn, IconNoEntry } from './Icon'
import { focusPaneTitle } from '../lib/dive'
import { cadenceOf, scheduledCount } from '../lib/schedules'
import type { SavedSchedule, SavedSchedules } from '../../../shared/events'

const EMPTY: Record<string, BackgroundTask> = {}
const EMPTY_SUB_MSGS: Record<string, SubagentMessage[]> = {}
const EMPTY_SUB_CHILDREN: Record<string, NestedSubagent[]> = {}
const EMPTY_MONITORS: Record<string, MonitorRecord> = {}
const EMPTY_SAVED: SavedSchedules = { mine: [], others: [] }

const LINGER_MS = 15_000

const HOLLOW_RING = <span className="h-1.5 w-1.5 rounded-full border-[1.5px] border-dim" />

export function BackgroundTasks(): JSX.Element | null {
  const tasks = useActive((s) => s?.backgroundTasks ?? EMPTY)
  const subMsgs = useActive((s) => s?.subagentMessages ?? EMPTY_SUB_MSGS)
  const subChildren = useActive((s) => s?.subagentChildren ?? EMPTY_SUB_CHILDREN)
  const monitors = useActive((s) => s?.monitors ?? EMPTY_MONITORS)
  const schedules = useActive((s) => s?.schedules ?? EMPTY_SCHEDULES)
  const handleId = useActive((s) => s?.handleId ?? null)
  const sessionId = useActive((s) => s?.sessionId ?? null)
  const busy = useActive((s) => !!s?.busy)
  const stopTask = useSession((s) => s.stopBackgroundTask)
  const openAgentTab = useSession((s) => s.openAgentTab)
  const clearCompleted = useSession((s) => s.clearCompletedBgWork)
  // Upward from the status bar, clear of the dock; with the pane full there's no dock, so it
  // opens above its own pill instead.
  const hasDock = !!document.querySelector('[data-ui="composer-dock"]')
  const p = usePopover({ placement: 'up', align: 'end', above: hasDock ? '--composer-dock' : undefined })
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [read, setRead] = useState<{ handleId: string; saved: SavedSchedules } | null>(null)
  const saved = read && read.handleId === handleId ? read.saved : EMPTY_SAVED

  const list = Object.values(tasks).sort((a, b) => a.startMs - b.startMs)
  const running = list.filter((t) => t.status === 'running')
  const ended = list.filter((t) => t.ended).length
  const stopped = list.filter((t) => t.status === 'killed').length - ended
  const failed = list.filter((t) => t.status === 'failed').length
  const done = list.length - running.length - stopped - ended - failed
  const live = schedules.filter((x) => !x.ended).sort((a, b) => a.nextFireAt - b.nextFireAt)
  const mine = [...saved.mine].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const gone = schedules.filter((x) => x.ended)
  const scheduled = scheduledCount(schedules, saved.mine)
  // Work the user's own turn started, split by kind. Anything a subagent started (a shell
  // it ran, or an agent it spawned) nests under that agent. Only one level of indent,
  // because the popover is 420px wide and deeper chains would march right past the edge.
  const ownerOf = (t: BackgroundTask): string | null =>
    subagentOwnerOfTask(t.toolUseId, subMsgs, subChildren)
  const byToolUseId = new Map(list.filter((t) => t.toolUseId).map((t) => [t.toolUseId as string, t]))
  // The owning TASK (if the owner is itself a tray task); undefined when the owner is a
  // foreground agent (not trayed) → this task is an orphan and becomes its own root.
  const ownerTask = (t: BackgroundTask): BackgroundTask | undefined => {
    const o = ownerOf(t)
    return o ? byToolUseId.get(o) : undefined
  }
  // Walk up to the topmost ancestor that IS a tray task, with a cycle guard. Every task
  // resolves to a root, so none is dropped; deeper levels flatten under that root to keep
  // the single indent the 420px popover was designed for.
  const rootOf = (t: BackgroundTask): BackgroundTask => {
    let cur = t
    const chain = [t]
    const seen = new Set<string>([t.taskId])
    for (;;) {
      const parent = ownerTask(cur)
      if (!parent) return cur
      // Cycle: pick a deterministic representative (lowest taskId in the chain) so every
      // node in the cycle resolves to the same root; otherwise a 2-cycle leaves neither
      // node a root and both vanish.
      if (seen.has(parent.taskId)) return chain.reduce((a, b) => (a.taskId <= b.taskId ? a : b))
      seen.add(parent.taskId)
      chain.push(parent)
      cur = parent
    }
  }
  const isRoot = (t: BackgroundTask): boolean => rootOf(t).taskId === t.taskId
  const agents = list.filter((t) => t.taskType === 'local_agent' && isRoot(t))
  const shells = list.filter((t) => t.taskType !== 'local_agent' && isRoot(t))
  const childrenOf = (agent: BackgroundTask): BackgroundTask[] =>
    list.filter((t) => t.taskId !== agent.taskId && rootOf(t).taskId === agent.taskId)
  // Only a subagent has a transcript to open; a bg shell has none.
  const openTranscript = (t: BackgroundTask): (() => void) | undefined =>
    t.taskType === 'local_agent' && t.toolUseId
      ? () => {
          p.close({ returnFocus: false })
          if (handleId) openAgentTab(handleId, { by: 'tool', id: t.toolUseId as string })
          requestAnimationFrame(focusPaneTitle)
          // Opening a completed subagent = "seen", so stop lingering it.
          if (t.status !== 'running') clearCompleted('subagent')
        }
      : undefined
  // Lingering = terminal subagent rows kept clickable post-completion.
  const lingering = list.filter((t) => t.taskType === 'local_agent' && t.status !== 'running')

  // Linger grace timer: arm a ~15s one-shot to clear lingering completed subagents when
  // nothing is running. Timer in a ref (StrictMode-safe). A new running task re-arms on
  // the next change. Opening the tray also clears them, counting as "seen".
  useEffect(() => {
    if (lingering.length > 0 && running.length === 0) {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => clearCompleted('subagent'), LINGER_MS)
    }
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [lingering.length, running.length, clearCompleted])

  // No watcher on the file: a session's own CronCreate or CronDelete lands inside a turn, so a read at each turn edge
  // keeps the pill's count true, and opening the tray picks up another session's change.
  useEffect(() => {
    if (!handleId || !sessionId) return
    let current = true
    window.clui.readSavedSchedules(handleId).then(
      (saved) => current && setRead({ handleId, saved }),
      () => {}
    )
    return () => {
      current = false
    }
  }, [handleId, sessionId, busy, p.open])
  if (list.length === 0 && schedules.length === 0 && saved.mine.length === 0) return null

  return (
    <div className="relative">
      <button
        {...p.triggerProps}
        data-ui="bg-tasks"
        className={`flex h-6 items-center gap-1.5 rounded-full bg-control px-2 text-meta transition-colors hover:bg-control-hover ${running.length > 0 ? 'text-info' : 'text-dim'}`}
        title={
          running.length > 0
            ? `${running.length} background task${running.length > 1 ? 's' : ''}`
            : scheduled > 0
              ? `${scheduled} scheduled`
              : 'Background tasks'
        }
      >
        {(running.length > 0 || failed > 0) && <span className={`h-1.5 w-1.5 rounded-full ${running.length > 0 ? 'bg-info' : 'bg-err'}`} aria-hidden="true" />}
        {running.length > 0 ? (
          <>
            <span>{running.length}</span>
            <span className="@max-[560px]:sr-only"> background task{running.length > 1 ? 's' : ''}</span>
          </>
        ) : scheduled > 0 ? (
          <>
            <span>{scheduled}</span>
            <span className="@max-[560px]:sr-only"> scheduled</span>
          </>
        ) : (
          'Background tasks'
        )}
      </button>

      <div {...p.popoverProps} aria-label="Background tasks" className="pop-base pop glass-thick w-[min(420px,90vw)] overflow-hidden rounded-lg">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <span className="text-xs font-semibold text-content">Background tasks</span>
            {/* Failed sits in its own err-toned segment so an outcome isn't folded into the
                neutral "done" count. */}
            <span className="ml-auto flex items-center gap-1 font-mono text-meta text-dim">
              {running.length} running
              {done > 0 ? ` · ${done} done` : ''}
              {stopped > 0 ? ` · ${stopped} stopped` : ''}
              {ended > 0 ? ` · ${ended} ended` : ''}
              {failed > 0 && (
                <span className="flex items-center gap-1 text-content">
                  {' · '}
                  <IconWarn className="h-3 w-3 text-err" aria-hidden="true" />
                  {failed} failed
                </span>
              )}
              {scheduled > 0 ? ` · ${scheduled} scheduled` : ''}
            </span>
          </div>
          <div className="max-h-[40vh] overflow-y-auto py-1">
            {/* Each header depends only on its own section. Don't also condition it on the
                other kind: bash rows are deleted on terminal, so the last shell finishing
                would drop both headers and shift every surviving row up ~26px. */}
            {agents.length > 0 && (
              <>
                <SectionLabel>Agents</SectionLabel>
                {agents.map((t) => (
                  <div key={t.taskId}>
                    <Row
                      task={t}
                      onStop={() => handleId && void stopTask(handleId, t.taskId)}
                      onOpen={openTranscript(t)}
                    />
                    {/* Indentation is the only visual carrier of ownership and AT can't see it,
                        so the group names its owner too. Without it a screen reader hears a
                        subagent's shell as a peer of the user's own tasks. */}
                    {childrenOf(t).length > 0 && (
                      <div role="group" aria-label={`Started by ${t.description}`}>
                        {/* A child agent keeps its open-transcript affordance; a child shell
                            has none, so openTranscript returns undefined. */}
                        {childrenOf(t).map((child) => (
                          <Row
                            key={child.taskId}
                            task={child}
                            nested
                            ownerDesc={t.description}
                            onStop={() => handleId && void stopTask(handleId, child.taskId)}
                            onOpen={openTranscript(child)}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
            {shells.length > 0 && (
              <>
                <SectionLabel>Tasks</SectionLabel>
                {shells.map((t) => (
                  <Row
                    key={t.taskId}
                    task={t}
                    monitor={!!t.toolUseId && t.toolUseId in monitors}
                    onStop={() => handleId && void stopTask(handleId, t.taskId)}
                  />
                ))}
              </>
            )}
            {schedules.length + mine.length > 0 && (
              <>
                <SectionLabel>Scheduled</SectionLabel>
                {live.map((x) => (
                  <ScheduleRow key={x.id} prompt={x.prompt} title={`${x.prompt} · ${x.schedule}`} meta={whenOf(x)} />
                ))}
                {mine.map((j) => (
                  <SavedRow key={j.id} job={j} />
                ))}
                {gone.map((x) => (
                  <ScheduleRow key={x.id} prompt={x.prompt} title={`${x.prompt} · ${x.schedule}`} meta="ended" ended />
                ))}
                <div className="px-3 pb-2 text-meta text-dim">Ask Claude to cancel a schedule</div>
              </>
            )}
            {saved.others.length > 0 && (
              <>
                <SectionLabel>Saved by other sessions</SectionLabel>
                {saved.others.map((j) => (
                  <SavedRow key={j.id} job={j} />
                ))}
              </>
            )}
          </div>
      </div>
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div className="px-3 pb-1 pt-2 text-caps uppercase text-dim">
      {children}
    </div>
  )
}

function Row({
  task,
  onStop,
  onOpen,
  nested,
  ownerDesc,
  monitor
}: {
  task: BackgroundTask
  /** A shell that is a Monitor tool's watch. */
  monitor?: boolean
  onStop: () => void
  /** Present only for a backgrounded subagent row; opens its transcript. */
  onOpen?: () => void
  /** Work a subagent started (a shell or an agent): indented under it. */
  nested?: boolean
  /** The owning subagent's description, for a nested row's accessible names. */
  ownerDesc?: string
}): JSX.Element {
  const running = task.status === 'running'
  const isSubagent = task.taskType === 'local_agent'
  const stopRef = useStopFocus<HTMLButtonElement>(!!task.stopping)

  // Fixed width: the dot is 6px and the terminal icons 14px, so an auto-width slot would
  // shift every label 8px the moment a task finishes.
  const statusDot = (
    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true">
      {running ? (
        <span className="h-1.5 w-1.5 rounded-full bg-info" />
      ) : task.status === 'failed' ? (
        // Killed was a requested stop, so only a real failure takes the err tone. The
        // trailing word states it too, so this isn't colour alone.
        <IconWarn className="h-3.5 w-3.5 text-err" />
      ) : task.ended ? (
        HOLLOW_RING
      ) : task.status === 'killed' ? (
        <IconNoEntry className="h-3.5 w-3.5 text-dim" />
      ) : (
        <IconCheck className="h-3.5 w-3.5 text-ok" />
      )}
    </span>
  )

  // A subagent keeps its "Agent" label even when nested: it's the only at-rest cue separating
  // a nested agent (clickable, has a transcript) from a nested shell, since the arrow is one
  // small glyph and hover shows nothing until hovered. Nested spends faint rather than the
  // accent so a parent/child pair doesn't spend the scarce accent twice.
  const typeLabel = (isSubagent || monitor) && (
    <span
      className={`shrink-0 font-mono text-meta font-semibold ${nested ? 'text-dim' : 'text-content'}`}
    >
      {isSubagent ? 'Agent' : 'Monitor'}
    </span>
  )
  const labelInner = (
    <>
      {typeLabel}
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-content" title={task.description}>
        {task.description}
      </span>
      {/* Open-transcript affordance, mirroring the inline Agent card's arrow. Inside the button
          so clicking the glyph opens too, with pr-1.5 to clear the inset focus ring. */}
      {onOpen && <span className="shrink-0 pr-1.5 font-mono text-meta text-dim">→</span>}
    </>
  )

  const stopLabel = `${monitor ? 'Stop monitor' : `Stop background ${isSubagent ? 'subagent' : 'task'}`}: ${task.description}${
    ownerDesc ? ` (started by ${ownerDesc})` : ''
  }`
  const trailing = running ? (
    <>
      <BgTimer startMs={task.startMs} />
      {task.stopping ? (
        <span className="text-meta text-dim">stopping…</span>
      ) : (
        <button
          ref={stopRef}
          // h-6 w-6 is the house pattern for a row's icon button; the 14px glyph alone is an
          // 18px target, under the 24px floor.
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-dim opacity-0 transition-opacity hover:text-content focus-visible:opacity-100 focus-visible:outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-accent group-hover:opacity-100"
          onClick={onStop}
          title="Stop this task"
          aria-label={stopLabel}
        >
          <IconStop className="h-3.5 w-3.5" />
        </button>
      )}
    </>
  ) : (
    <span className="text-meta text-dim">
      {task.ended ? 'ended' : task.status === 'killed' ? 'stopped' : task.status === 'failed' ? 'failed' : 'done'}
    </span>
  )

  // min-h-10 holds the row at its running height: the trailing slot swaps a 24px stop button
  // for a shorter status word, which would otherwise shrink the row when a task finishes.
  const rowCls = `group flex min-h-10 items-center gap-2.5 py-1 pr-3 ${nested ? 'pl-6' : 'pl-3'}`
  // A subagent row opens its transcript; a bg-shell row has none. The button is the label
  // region, not the whole row: a row-level button would nest the stop button inside it, which
  // is invalid HTML and AT may never expose the inner control. The ring is inset because the
  // global one's outline-offset sits outside the element, where the popover clips it.
  if (onOpen) {
    return (
      <div className={`${rowCls} hover:bg-bg-raised focus-within:bg-bg-raised`}>
        {statusDot}
        <button
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left focus-visible:outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-accent"
          onClick={onOpen}
          title="Open this subagent's transcript"
        >
          {labelInner}
        </button>
        {trailing}
      </div>
    )
  }
  return (
    <div className={rowCls}>
      {statusDot}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{labelInner}</span>
      {trailing}
    </div>
  )
}

/** The time is a clock time, so nothing ticks. */
const whenOf = (x: SessionSchedule): string =>
  x.nextFireAt <= Date.now() ? 'due' : `${x.recurring ? 'next' : 'once'} ${resetPhrase(x.nextFireAt / 1000, false)}`

function SavedRow({ job: j }: { job: SavedSchedule }): JSX.Element {
  const cadence = j.recurring ? cadenceOf(j.cron) : 'once'
  const at = j.createdAt === undefined ? '' : ` · saved ${new Date(j.createdAt).toLocaleDateString()}`
  return (
    <ScheduleRow
      prompt={j.prompt}
      title={`${j.prompt} · ${j.cron}${at}`}
      meta={<>saved · {cadence ?? <span className="font-mono">{j.cron}</span>}</>}
    />
  )
}

/** Read-only: CronDelete is the model's tool, and a button that asked Claude to delete would be a turn the user
 *  never wrote. */
function ScheduleRow({ prompt, title, meta, ended }: { prompt: string; title: string; meta: React.ReactNode; ended?: boolean }): JSX.Element {
  return (
    <div className="flex min-h-10 items-center gap-2.5 py-1 pl-3 pr-3">
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true">
        {HOLLOW_RING}
      </span>
      <span className={`min-w-0 flex-1 truncate font-mono text-xs ${ended ? 'text-dim' : 'text-content'}`} title={title}>
        {prompt}
      </span>
      <span className="text-meta text-dim tabular-nums">{meta}</span>
    </div>
  )
}

function BgTimer({ startMs }: { startMs: number }): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(0, Math.floor((now - startMs) / 1000))
  const label = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  return <span className="font-mono tabular-nums text-meta text-dim">{label}</span>
}
