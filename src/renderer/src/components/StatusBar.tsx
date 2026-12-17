import { useEffect, useRef, useState } from 'react'
import { useActive, useSession, modelUsageRows, sessionCost, sessionDisplayTitle, type ModStatusLine } from '../store'
import type { SessionUsage } from '../../../shared/ipc'
import { BackgroundTasks } from './BackgroundTasks'
import { usePopover } from './Popover'
import { WorkflowTray } from './WorkflowTray'
import { IconFolder } from './Icon'
import { formatCost } from '../lib/formatCost'
import { formatElapsed } from '../lib/turnEnd'
import { Stat } from './CommandOutput'

/** The session's status line at the bottom of the Stage, spanning both panes. Solid, because nothing
 *  scrolls beneath it. It's a container so it can shed detail as the window narrows. */
export function StatusBar(): JSX.Element {
  const cwd = useActive((s) => s?.cwd ?? null)
  const sessionId = useActive((s) => s?.sessionId ?? null)
  const costUsd = useActive(sessionCost)
  const hasTasks = useActive((s) => !!s && (Object.keys(s.backgroundTasks).length > 0 || s.schedules.length > 0))
  const sessionGroups = useSession((s) => s.sessionGroups)
  const sliceTitle = useActive((s) => sessionDisplayTitle(s))
  const activeTitle = useActive((s) => s?.title ?? null)
  const chatDir = useSession((s) => s.chatDir)
  // Live title wins so a rename shows instantly; else the on-disk resolved title so the bar matches
  // the sidebar row; else the slice's own title before the jsonl lands.
  const displayTitle =
    activeTitle ??
    sessionGroups.flatMap((g) => g.sessions).find((s) => s.id === sessionId)?.title ??
    sliceTitle
  // "Untitled" is a placeholder, not a name.
  const showTitle = !!displayTitle && displayTitle !== 'Untitled'
  const cost = costUsd !== null ? formatCost(costUsd) : null

  return (
    <div
      data-ui="status-bar"
      className="@container relative flex h-8 shrink-0 items-center gap-2.5 border-t border-border bg-bg px-4"
    >
      <div className="flex min-w-[min(24ch,45cqw)] flex-1 items-center gap-2.5">
        {showTitle && (
          <span
            data-ui="session-title"
            className="min-w-0 max-w-[40ch] truncate text-label font-medium text-content"
            title={cost ? `${displayTitle} · ${cost}` : displayTitle}
          >
            {displayTitle}
          </span>
        )}
        {cwd && cwd !== chatDir && (
          <span
            data-ui="session-project"
            className="flex shrink-0 items-center gap-1 text-meta text-dim"
            title={cwd}
            aria-label={`Working directory: ${cwd}`}
          >
            <IconFolder className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[20ch] truncate @max-[560px]:hidden">{basename(cwd)}</span>
          </span>
        )}
        {sessionId && <SessionIdButton id={sessionId} />}
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <ModStatus />
        {hasTasks && <BackgroundTasks />}
        <WorkflowTray />
        {cost && <SessionCost cost={cost} />}
      </div>
    </div>
  )
}

const NO_STATUS: ModStatusLine[] = []

/** The viewed session's plugin status lines: up to two inline, every line in full in the popover. */
function ModStatus(): JSX.Element | null {
  const lines = useActive((s) => s?.modStatus ?? NO_STATUS)
  const hasDock = !!document.querySelector('[data-ui="composer-dock"]')
  const p = usePopover({ placement: 'up', align: 'end', above: hasDock ? '--composer-dock' : undefined })
  // Read in the effect below, which runs before the popover's own unmount resets `open`.
  const openRef = useRef(false)
  openRef.current = p.open
  useEffect(() => {
    if (!lines.length && openRef.current) document.querySelector<HTMLElement>('[data-composer-input]')?.focus()
  }, [lines.length])
  if (!lines.length) return null

  const n = lines.length
  const only = n === 1 ? lines[0] : null
  return (
    <div className="relative min-w-0">
      <button
        {...p.triggerProps}
        type="button"
        data-ui="mod-status"
        aria-label={only ? `${only.plugin} plugin status: ${only.text.slice(0, 200)}` : `Plugin status, ${n} plugins`}
        className="flex h-6 min-w-0 max-w-[min(56ch,45cqw)] items-center gap-2 rounded-md px-1.5 text-meta text-dim transition-colors hover:bg-bg-raised hover:text-content"
      >
        {lines.slice(0, 2).map((l, i) => (
          <span key={l.plugin} className={`flex min-w-0 items-baseline gap-1 ${i ? '@max-[720px]:hidden' : ''}`}>
            <span className="shrink-0">
              <span className="font-mono text-faint">{l.plugin}</span> <span className="text-faint">plugin</span>
            </span>
            <span className="truncate @max-[560px]:hidden">{l.text.replace(/\s+/g, ' ')}</span>
          </span>
        ))}
        {n > 2 && <span className="shrink-0 tabular-nums text-faint @max-[720px]:hidden">+{n - 2}</span>}
        {n > 1 && <span className="hidden shrink-0 tabular-nums text-faint @max-[720px]:inline">+{n - 1}</span>}
      </button>
      <div {...p.popoverProps} aria-label="Plugin status" className="pop-base pop glass-thick w-[min(420px,90vw)] overflow-hidden rounded-lg">
        <div className="border-b border-border px-3 py-2">
          <span className="text-xs font-semibold text-content">Plugin status</span>
        </div>
        <div className="max-h-[40vh] overflow-y-auto py-1">
          {lines.map((l) => (
            <div key={l.plugin} className="px-3 py-1.5">
              <div className="font-mono text-meta text-dim">{l.plugin}</div>
              <div className="whitespace-pre-wrap break-words text-xs text-content">{l.text}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** A button opening the usage popover when the live process answers `get_usage`, else the bare figure. */
function SessionCost({ cost }: { cost: string }): JSX.Element {
  const handleId = useActive((s) => s?.handleId ?? null)
  const live = useActive((s) => !!s && s.usageDetails && !s.exited && !s.side)
  const side = useActive((s) => s?.sideCostUsd ?? 0)
  const busy = useActive((s) => !!s?.busy)
  const epoch = useActive((s) => s?.usageEpoch ?? 0)
  const replied = useActive((s) => s?.repliedModels)
  const ranAuto = useActive((s) => !!s?.ranAuto)
  const readUsage = useSession((s) => s.readUsage)
  const hasDock = !!document.querySelector('[data-ui="composer-dock"]')
  const p = usePopover({
    placement: 'up',
    align: 'end',
    above: hasDock ? '--composer-dock' : undefined,
    onOpenChange: (open) => {
      if (open && p.popRef.current?.dataset.via === 'keyboard') p.popRef.current.focus()
    }
  })
  // Tagged with its session, so switching sessions with the panel open never shows another's numbers.
  const [usage, setUsage] = useState<{ handleId: string; session: SessionUsage | null } | null>(null)
  useEffect(() => {
    if (!p.open || !handleId) return
    let stale = false
    void readUsage(handleId).then((session) => !stale && setUsage({ handleId, session }))
    return () => {
      stale = true
    }
  }, [p.open, handleId, epoch, readUsage])
  // Read in the effect below, which runs before the popover's own unmount resets `open`.
  const openRef = useRef(false)
  openRef.current = p.open
  useEffect(() => {
    if (!live && openRef.current) document.querySelector<HTMLElement>('[data-composer-input]')?.focus()
  }, [live])

  if (!live)
    return (
      <span data-ui="session-cost" className="font-mono text-meta tabular-nums text-dim @max-[560px]:hidden" title="Estimated session cost so far">
        <span className="sr-only">Estimated session cost so far: </span>
        {cost}
      </span>
    )

  const shown = usage?.handleId === handleId ? usage : null
  const note = [side > 0 && `Includes ${formatCost(side)} from side chats`, busy && "The reply in progress isn't counted yet."].filter(Boolean).join('. ')
  const models = modelUsageRows(shown?.session?.model_usage ?? {}, replied ?? [])
  return (
    <div className="relative min-w-0">
      <button
        {...p.triggerProps}
        type="button"
        data-ui="session-cost"
        aria-label={`Session cost ${cost}. Show usage details`}
        title="Show usage details"
        className="flex h-6 items-center rounded-md px-1.5 font-mono text-meta tabular-nums text-dim transition-colors hover:bg-bg-raised hover:text-content"
      >
        {cost}
      </button>
      <div {...p.popoverProps} aria-label="Usage" tabIndex={-1} className="pop-base pop glass-thick w-[min(360px,90vw)] overflow-hidden rounded-lg">
        <div className="flex flex-col border-b border-border px-3 py-2">
          <span className="text-xs font-semibold text-content">Usage</span>
          <span className="text-meta text-dim">Estimated</span>
        </div>
        <div className="flex flex-col gap-2.5 px-3 py-2.5">
          <Stat label="Cost" value={cost} note={note || undefined} />
          {shown && !shown.session && <p className="text-meta text-dim">Couldn't read usage details from Claude Code.</p>}
          {shown?.session && (
            <>
              <Stat label="API time" value={formatElapsed(shown.session.total_api_duration_ms)} />
              <Stat label="Wall time" value={formatElapsed(shown.session.total_duration_ms)} />
              <Stat
                label="Code changes"
                value={`${lines(shown.session.total_lines_added)} added, ${lines(shown.session.total_lines_removed)} removed`}
              />
            </>
          )}
          {models.length > 0 && (
            <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5">
              <span className="text-caps uppercase text-faint">By model</span>
              {models.map((row) => (
                <div key={row.id} className="flex flex-col gap-0.5">
                  <span className="text-xs font-semibold text-content [overflow-wrap:anywhere]" title={row.id}>
                    {row.name}
                    {row.noReplies && (
                      <>
                        <span className="sr-only">, </span>
                        <span className="ml-1.5 whitespace-nowrap text-meta font-normal text-dim">No replies</span>
                      </>
                    )}
                  </span>
                  <span className="text-meta tabular-nums text-dim">{row.detail}</span>
                </div>
              ))}
              {models.some((r) => r.noReplies) && (
                <p className="mt-1 text-meta text-dim">
                  {ranAuto
                    ? "No replies: spend Claude Code made on its own behalf, likely Adaptive mode's safety checks."
                    : 'No replies: spend Claude Code made on its own behalf.'}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const lines = (n: number): string => `${n} ${n === 1 ? 'line' : 'lines'}`

/** The short session id, copied on click. The label itself confirms the copy, the way the code-block
 *  copy buttons do, because the toast stack only carries delete-undo. */
function SessionIdButton({ id }: { id: string }): JSX.Element {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )
  const copy = (): void => {
    void navigator.clipboard.writeText(id)
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1500)
  }
  return (
    <>
      <button
        type="button"
        data-ui="session-id"
        onClick={copy}
        title={`Session ${id}. Click to copy.`}
        aria-label={`Copy session id ${id}`}
        className="-ml-1.5 flex h-6 min-w-[calc(8ch+0.75rem)] shrink-0 items-center justify-start rounded-md px-1.5 font-mono text-meta tabular-nums text-dim transition-colors hover:bg-bg-raised hover:text-content @max-[720px]:hidden"
      >
        {copied ? 'Copied' : id.slice(0, 8)}
      </button>
      <span className="sr-only" role="status">
        {copied ? 'Session id copied' : ''}
      </span>
    </>
  )
}

function basename(p: string): string {
  const parts = p.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || p
}
