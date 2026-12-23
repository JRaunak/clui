import { forwardRef, useContext, useEffect, useId, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode } from 'react'
import { SliceScope, type PendingPermission } from '../../store'
import { Button } from '../Button'
import { FieldError } from '../LoginFields'
import { SLOW_MS } from '../RefPreview'

/** Position of this Gate in the session's pending queue; the header shows "1 of N" when N > 1. */
export interface GateCount {
  index: number
  total: number
}

/** One Gate's answer on its way to main, and which of its buttons sent it. */
export interface Answering {
  submitting: boolean
  failed: number
  /** In flight for at least SLOW_MS, long enough to say so on the button. */
  slow: boolean
  sentBy: string | null
  send: (by: string) => void
}

export function useAnswering(request: PendingPermission): Answering {
  const submitting = !!request.submitting
  const [slow, setSlow] = useState(false)
  const [sentBy, setSentBy] = useState<string | null>(null)
  useEffect(() => {
    if (!submitting) return
    const t = setTimeout(() => setSlow(true), SLOW_MS)
    return () => {
      clearTimeout(t)
      setSlow(false)
    }
  }, [submitting])
  // The store drops a second answer while one is in flight, so the button that sent the first one keeps the label.
  const send = (by: string): void => {
    if (!submitting) setSentBy(by)
  }
  return { submitting, failed: request.failed ?? 0, slow, sentBy, send }
}

/**
 * A footer button that answers the Gate. Once the answer is slow it says so in place of its label, keeping its fill,
 * which `<Button busy>` dims below contrast; the other answers go aria-disabled, never disabled, so focus stays put.
 * Both labels share one grid cell so the footer holds its width.
 */
export const AnswerButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & { answering: Answering; name: string; busyLabel?: string }
>(function AnswerButton({ answering: a, name, busyLabel = 'Sending…', onClick, children, ...rest }, ref) {
  const busy = a.slow && a.sentBy === name
  return (
    <Button
      ref={ref}
      {...rest}
      aria-busy={busy || undefined}
      aria-disabled={(a.slow && !busy) || undefined}
      onClick={(e) => {
        a.send(name)
        onClick?.(e)
      }}
    >
      <span className="grid justify-items-center">
        <span className={`[grid-area:1/1] ${busy ? 'invisible' : ''}`}>{children}</span>
        <span className={`[grid-area:1/1] ${busy ? '' : 'invisible'}`}>{busyLabel}</span>
      </span>
    </Button>
  )
})

/** The CLI-bound Gates' line when main couldn't write the answer. It claims transport only, never that Claude acted. */
export const PASS_FAILED = "Clui couldn't pass your answer to Claude. Try again."

const COMPOSER = '[data-composer-input]'
const SIDE_COMPOSER = '[data-ui="side-composer"]'

/** A side gate hands focus back to the side's composer, never to main's. */
export function focusComposer(side = false): void {
  document.querySelector<HTMLElement>(side ? SIDE_COMPOSER : COMPOSER)?.focus()
}

/**
 * The shared shape of a Gate: a region inside the composer dock, above the textarea. Focus lands
 * on the title, never on a button, because a stray Enter or Space must not approve it. The title
 * is w-fit so the ring hugs one line instead of framing the whole dock. Esc hands focus back to
 * the composer without deciding.
 */
export function GateFrame({
  icon,
  kicker,
  title,
  source,
  count,
  tabs,
  footer,
  describedBy,
  onKeyDown,
  answering,
  error = PASS_FAILED,
  children
}: {
  icon: ReactNode
  kicker: string
  title: ReactNode
  /** Who is asking, under the title. */
  source?: ReactNode
  count: GateCount
  tabs?: ReactNode
  footer: ReactNode
  describedBy?: string
  onKeyDown?: (e: KeyboardEvent) => void
  answering: Answering
  /** Shown while the last answer failed. */
  error?: string
  children: ReactNode
}): JSX.Element {
  const titleId = useId()
  const errorId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const side = !!useContext(SliceScope)

  useEffect(() => {
    const a = document.activeElement as HTMLTextAreaElement | null
    // Taking the caret from a half-typed message would drop whatever is typed next; the announcer
    // still speaks and the Gate is one Tab away.
    const drafting = !!a?.matches(side ? SIDE_COMPOSER : COMPOSER) && a.value.trim() !== ''
    // A side gate never pulls focus out of main or the rest of the pane.
    const near = !side || !a || a === document.body || !!a.closest('[data-ui="side-dock"]')
    if (near && !drafting) ref.current?.focus({ preventScroll: true })
    return () => {
      // A decided Gate unmounts with focus inside it, which drops focus to body. Hand it to the
      // composer, unless the user has already moved somewhere else.
      const a = document.activeElement
      if (!a || a === document.body) focusComposer(side)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The pressed button is still mounted, so focus only moves when it was already lost, and never onto a button.
  useEffect(() => {
    if (answering.failed && document.activeElement === document.body) ref.current?.focus({ preventScroll: true })
  }, [answering.failed])

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      // An open dropdown closes first through its own Esc layer, whether focus sits in its list or still on its trigger.
      // Lists stay mounted, so only one that's open counts.
      if (document.querySelector('[role="listbox"]:popover-open')) return
      e.preventDefault()
      e.stopPropagation()
      focusComposer(side)
      return
    }
    onKeyDown?.(e)
  }

  return (
    <section
      data-ui="gate"
      role="region"
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      aria-busy={answering.submitting || undefined}
      onKeyDown={onKey}
      className="@container flex max-h-[60vh] flex-col rounded-t-[calc(var(--radius-xl)-1px)]"
    >
      <header className="shrink-0 px-5 pt-4 pb-3">
        <div className="flex items-center gap-2">
          <span className="flex items-center gap-1.5 text-caps uppercase text-warn">
            {icon}
            {kicker}
          </span>
          {count.total > 1 && (
            <span data-ui="gate-queue" className="ml-auto text-meta tabular-nums text-dim">
              {count.index} of {count.total}
            </span>
          )}
        </div>
        <div
          ref={ref}
          id={titleId}
          data-ui="gate-title"
          tabIndex={-1}
          className="mt-1.5 w-fit max-w-full rounded-sm text-title text-content outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {title}
        </div>
        {source}
      </header>
      {tabs}
      <div className="min-h-0 flex-1 overflow-y-auto px-5">{children}</div>
      {/* Outside the scroller, so a long plan or diff can't scroll it out of view. Gone while the retry is out, and
          keyed on the count so a repeat failure is announced again. */}
      {answering.failed && !answering.submitting ? (
        <div key={answering.failed} className="px-5 pt-3">
          <FieldError id={errorId} text={error} />
        </div>
      ) : null}
      <footer className="flex shrink-0 items-center gap-3 px-5 pt-3 pb-4">{footer}</footer>
    </section>
  )
}
