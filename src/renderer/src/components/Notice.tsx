import { useEffect, useRef } from 'react'
import { useSession, useActive, apiRetryCopy, memoryCopy, rateLimitCopy, focusFallback, type NoticeAction, type NoticeTone } from '../store'
import { IconCheck, IconWarn, IconNoEntry, IconClose, IconInfo, IconRefresh } from './Icon'
import { openEditor } from './surfaces/fileDoc'
import { tilde } from '../lib/tree'

type Glyph = (p: { className?: string }) => JSX.Element

/** The tier on show. `announce` replaces the live region's text when the tier paces its own announcements. */
interface Shown {
  message: string
  tone: NoticeTone
  icon?: Glyph
  action?: NoticeAction
  dismiss: () => void
  announce?: string
}

/** Per-tone notice styling. Message text stays text-content in the render, not the tone color:
 *  content on any 10% tint clears 4.5:1, a colored body would not. */
const NOTICE_STYLES: Record<
  NoticeTone,
  { cls: string; Icon: Glyph; tint: string }
> = {
  success: { cls: 'border-ok/40 bg-ok/10', Icon: IconCheck, tint: 'text-ok' },
  warn: { cls: 'border-warn/40 bg-warn/10', Icon: IconWarn, tint: 'text-warn' },
  error: { cls: 'border-err/40 bg-err/10', Icon: IconNoEntry, tint: 'text-err' },
  info: { cls: 'border-info/40 bg-info/10', Icon: IconInfo, tint: 'text-info' }
}

/** The app-level notice strip, or else the viewed session's usage limit, API retry, or MEMORY.md advisory. A
 *  global notice always wins, so a retry never hides an error, and a blocked account outranks a retry that
 *  can't succeed. Its tint is translucent, so it sits on an opaque bg-bg base and the transcript
 *  never shows through it. */
export function Notice(): JSX.Element {
  const notice = useSession((s) => s.notice)
  const dismissNotice = useSession((s) => s.dismissNotice)
  const dismissApiRetry = useSession((s) => s.dismissApiRetry)
  const retry = useActive((s) => (s && !s.apiRetryDismissed ? s.apiRetry : null))
  const retryAnnounce = useActive((s) => s?.apiRetryAnnounce ?? '')
  const dismissRateLimit = useSession((s) => s.dismissRateLimit)
  const limit = useActive((s) => (s && !s.rateLimitDismissed ? s.rateLimit : null))
  const limitAnnounce = useActive((s) => s?.rateLimitAnnounce ?? '')
  const handleId = useSession((s) => s.activeHandleId)
  const memory = useActive((s) => s?.memoryOver ?? null)
  const dismissMemory = useSession((s) => s.dismissMemory)
  const blocked = limit?.status === 'rejected' && !limit.extraUsage
  // The memory advisory is the bottom tier, so closing it always clears the strip and focus needs a new home.
  const memoryShown: Shown | null =
    memory && handleId
      ? {
          message: memoryCopy(memory),
          tone: 'warn',
          action: { label: 'Open MEMORY.md', title: tilde(memory.path, window.clui.homeDir), run: () => void openEditor(handleId, memory.path) },
          dismiss: () => {
            dismissMemory()
            focusFallback()
          }
        }
      : null
  // The retry glyph is static on purpose: WorkingStatus already carries the busy cue, and a retry run can last minutes.
  const shown: Shown | null =
    (notice && { ...notice, dismiss: dismissNotice }) ??
    (limit && (blocked || !retry)
      ? { message: rateLimitCopy(limit), tone: blocked ? 'error' : 'warn', dismiss: dismissRateLimit, announce: limitAnnounce }
      : null) ??
    (retry ? { message: apiRetryCopy(retry), tone: 'info', icon: IconRefresh, dismiss: dismissApiRetry, announce: retryAnnounce } : null) ??
    memoryShown
  const { cls, tint, Icon: toneIcon } = NOTICE_STYLES[shown?.tone ?? 'info']
  const Icon = shown?.icon ?? toneIcon
  const action = shown?.action
  const actionRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (action?.focus) actionRef.current?.focus()
  }, [action])
  return (
    <>
      {/* Always mounted: a live region that mounts with its first message often goes unannounced. */}
      <span className="sr-only" role="status">
        {shown ? (shown.announce ?? (action ? `${shown.message} ${action.label}` : shown.message)) : ''}
      </span>
      {shown && (
        <div data-ui="notice" className="bg-bg">
          {/* Top-aligned so the glyph and buttons stay on a stacked message's first line; the offsets center that
              18px line in the 28px button row. */}
          <div className={`flex items-start gap-2 border-b py-1 pl-4 pr-2 text-label text-content ${cls}`}>
            <Icon className={`mt-[7px] h-3.5 w-3.5 shrink-0 ${tint}`} />
            <span className="flex-1 whitespace-pre-line py-[5px] tabular-nums">{shown.message}</span>
            {action && (
              <button
                ref={actionRef}
                title={action.title}
                className="h-7 shrink-0 rounded-md border border-border px-2 text-label font-medium text-content pointer-fine:hover:bg-bg-raised"
                onClick={() => {
                  shown.dismiss()
                  action.run()
                  focusFallback()
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  e.preventDefault()
                  shown.dismiss()
                  focusFallback()
                }}
              >
                {action.label}
              </button>
            )}
            <button
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-dim transition-colors hover:bg-bg-raised hover:text-content"
              onClick={shown.dismiss}
              aria-label="Dismiss"
              title="Dismiss"
            >
              <IconClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  )
}
