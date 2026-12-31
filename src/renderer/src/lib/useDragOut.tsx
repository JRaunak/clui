import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { PetPopOut } from '../../../shared/ipc'
import { DRAG_THRESHOLD, PET_SCHEME } from '../../../shared/pet'
import { IconNoEntry } from '../components/Icon'
import { cssMs, cssVar, reducedMotion } from './motion'

/** What a sidebar row knows about whether it can pop out. */
export interface DragRow {
  handleId?: string
  title: string
  live: boolean
  ephemeral: boolean
}

type Refusal = 'quick' | 'dormant'
/** How a drag ended for the user; null when nothing is said (Clui lost focus, or the companion is off). */
export type DragEnd = PetPopOut | Refusal | null

const REFUSED: Record<Refusal, string> = { quick: 'Quick sessions can’t pop out', dormant: 'Resume this session first' }
const GHOST_H = 28
const GAP = 12
const INSET = 8

const outside = (p: { clientX: number; clientY: number }): boolean =>
  p.clientX < 0 || p.clientY < 0 || p.clientX >= innerWidth || p.clientY >= innerHeight

/**
 * The avatar's thumbnail once it loads, else null. `clui-pet:` answers 404 unless the installed assets verified, so a
 * load is also the renderer's read of `petAssets().state === 'valid'`. An avatar the bundle lacks falls back to clud,
 * as the pet does.
 */
export function usePetThumb(avatar: string | null): string | null {
  const [thumb, setThumb] = useState<string | null>(null)
  useEffect(() => {
    setThumb(null)
    if (!avatar) return
    let live = true
    const load = (id: string): void => {
      const img = new Image()
      img.onload = () => live && setThumb(img.src)
      img.onerror = () => live && id !== 'clud' && load('clud')
      img.src = `${PET_SCHEME}://thumbs/${id}.png`
    }
    load(avatar)
    return () => {
      live = false
    }
  }, [avatar])
  return thumb
}

/**
 * A sidebar row's drag-out to pop its session out as the companion (specs/M11-drag.md §2 to §6), for both the
 * expanded row and the rail tile. `bind` is the row's onPointerDown, undefined when the companion can't be offered.
 * Main owns the token past the window's edge; this owns the threshold, the ghost inside, and the ends.
 */
export function useDragOut(thumb: string | null, onEnd: (end: DragEnd, title: string) => void) {
  const ghostRef = useRef<HTMLDivElement>(null)
  const [ghost, setGhost] = useState<{ title: string; refusal: Refusal | null }>({ title: '', refusal: null })
  const abort = useRef<(() => void) | null>(null)
  const endRef = useRef(onEnd)
  endRef.current = onEnd
  useEffect(() => () => abort.current?.(), [])

  const down = (e: React.PointerEvent<HTMLElement>, row: DragRow): void => {
    if (e.button !== 0 || e.ctrlKey || abort.current) return
    const hit = (e.target as Element).closest('button, input, a, [popover]')
    if (hit && hit !== e.currentTarget && !hit.hasAttribute('data-drags-row')) return
    const el = ghostRef.current
    if (!el) return
    const src = e.currentTarget
    const id = e.pointerId
    const x0 = e.clientX
    const y0 = e.clientY
    const html = document.documentElement
    // `held`: the drag is over but the button is still down, so its release mustn't click.
    let phase: 'pending' | 'drag' | 'held' = 'pending'
    let refusal: Refusal | null = row.ephemeral ? 'quick' : row.live && row.handleId ? null : 'dormant'
    let out = false
    let last: PointerEvent | null = null
    let frame = 0
    let width = 0

    const place = (p: PointerEvent): void => {
      let x = p.clientX + GAP
      let y = p.clientY - GHOST_H / 2
      // A refused ghost has no token past the edge, so it stays parked inside, still saying why.
      if (refusal) {
        x = Math.min(Math.max(x, INSET), innerWidth - width - INSET)
        y = Math.min(Math.max(y, INSET), innerHeight - GHOST_H - INSET)
      }
      el.style.transform = `translate(${x}px, ${y}px)`
    }
    const show = (r: Refusal | null): void => {
      refusal = r
      flushSync(() => setGhost({ title: row.title, refusal: r }))
      width = el.offsetWidth
      html.classList.toggle('drag-refused', !!r)
      el.style.visibility = out && !r ? 'hidden' : ''
      if (last) place(last)
    }
    const tick = (): void => {
      frame = 0
      if (!last) return
      if (!refusal) {
        const o = outside(last)
        if (o !== out) {
          out = o
          window.clui.petDragOutside(o)
          el.style.visibility = o ? 'hidden' : ''
        }
        window.clui.petDragMove(last.screenX, last.screenY)
      }
      place(last)
    }
    const fade = (home: boolean): void => {
      const from = el.style.transform
      const r = src.getBoundingClientRect()
      // Back to the row only while it's on screen: gone, scrolled out or collapsed, the ghost fades where it is.
      const slide = home && !reducedMotion() && src.isConnected && src.contains(document.elementFromPoint(r.left + GAP, r.top + r.height / 2))
      const to = slide ? `translate(${r.left + GAP}px, ${r.top + r.height / 2 - GHOST_H / 2}px)` : from
      const a = el.animate([{ transform: from, opacity: 1 }, { transform: to, opacity: 0 }], {
        duration: cssMs(slide ? '--dur-base' : '--dur-fast'),
        easing: cssVar(slide ? '--ease-snap' : '--ease-in'),
        fill: 'forwards'
      })
      a.onfinish = () => {
        el.hidePopover()
        a.cancel()
      }
    }
    const drop = (): void => {
      el.getAnimations().forEach((a) => a.cancel())
      if (el.matches(':popover-open')) el.hidePopover()
    }
    const stop = (): void => {
      cancelAnimationFrame(frame)
      html.classList.remove('drag-out', 'drag-refused')
    }
    // Inside: the release, Escape, a lost capture. Outside, Escape cuts with no animation.
    const cancel = (): void => {
      stop()
      phase = 'held'
      if (refusal) fade(false)
      else {
        window.clui.petDragCancel()
        if (out) drop()
        else fade(true)
      }
      endRef.current('cancelled', row.title)
    }
    const start = (): void => {
      if (!src.isConnected) return finish()
      phase = 'drag'
      // On the root, not the row: a session ending mid-drag remounts its row, and the drop has to say it ended.
      html.setPointerCapture(id)
      getSelection()?.removeAllRanges()
      html.classList.add('drag-out')
      drop()
      el.showPopover()
      show(refusal)
      // After the begin below in IPC order, so main has the drag when the first point lands.
      frame = requestAnimationFrame(tick)
      if (!row.handleId) return
      // Main's answer wins over the guess: the renderer's view of the session can be stale.
      void window.clui.petDragBegin(row.handleId).then((r) => {
        if (phase !== 'drag') return
        if (r === 'off') {
          stop()
          phase = 'held'
          drop()
          endRef.current(null, row.title)
        } else if (r !== refusal) show(r)
      })
    }

    const swallow = (ev: MouseEvent): void => {
      ev.stopPropagation()
      ev.preventDefault()
    }
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== id) return
      // Released where this window couldn't see it, before the threshold.
      if (phase === 'pending' && !(ev.buttons & 1)) return finish()
      if (phase === 'pending') {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_THRESHOLD) return
        last = ev
        return start()
      }
      if (phase !== 'drag') return
      last = ev
      frame ||= requestAnimationFrame(tick)
    }
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== id) return
      if (phase === 'pending') return finish()
      // The click after this release would land on the row under it and open the session.
      addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => removeEventListener('click', swallow, true))
      if (phase === 'drag') {
        stop()
        if (refusal) {
          fade(false)
          endRef.current(refusal, row.title)
        } else if (outside(ev)) {
          drop()
          void window.clui.petDragDrop(ev.screenX, ev.screenY).then((r) => endRef.current(r, row.title))
        } else cancel()
      }
      finish()
    }
    const onLost = (ev: PointerEvent): void => {
      if (ev.pointerId === id && phase === 'drag') cancel()
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape' || phase !== 'drag') return
      ev.preventDefault()
      ev.stopImmediatePropagation()
      cancel()
    }
    // Main ends its side on deactivation; the ghost goes with it, silently, since Clui isn't frontmost.
    const end = (): void => {
      if (phase === 'drag') window.clui.petDragCancel()
      stop()
      drop()
      finish()
    }
    // A capture listener on window also sees every element's blur.
    const onBlur = (ev: Event): void => {
      if (ev.target === window) end()
    }
    // A release outside with no capture never reaches this window; the next press ends the gesture it left behind.
    const onDown = (): void => {
      if (phase !== 'drag') finish()
    }
    const listeners: [string, EventListener][] = [
      ['pointermove', onMove as EventListener],
      ['pointerup', onUp as EventListener],
      ['pointercancel', onLost as EventListener],
      ['lostpointercapture', onLost as EventListener],
      ['pointerdown', onDown],
      ['keydown', onKey as EventListener],
      ['blur', onBlur]
    ]
    function finish(): void {
      for (const [t, f] of listeners) removeEventListener(t, f, true)
      abort.current = null
    }
    for (const [t, f] of listeners) addEventListener(t, f, true)
    abort.current = end
  }

  const bind = thumb ? (row: DragRow) => (e: React.PointerEvent<HTMLElement>) => down(e, row) : () => undefined

  const view = (
    <div
      ref={ghostRef}
      popover="manual"
      aria-hidden="true"
      data-ui="drag-ghost"
      data-refused={ghost.refusal ?? undefined}
      className="glass-thick pointer-events-none fixed top-0 right-auto bottom-auto left-0 m-0 flex h-7 max-w-60 items-center gap-2 overflow-hidden rounded-md px-2.5 py-0"
    >
      {ghost.refusal ? (
        <>
          <IconNoEntry className="h-3.5 w-3.5 shrink-0 text-dim" />
          <span className="min-w-0 truncate text-xs text-content">{REFUSED[ghost.refusal]}</span>
        </>
      ) : (
        <>
          {thumb && <img src={thumb} alt="" width={20} height={20} className="h-5 w-5 shrink-0" />}
          <span className="min-w-0 truncate text-xs text-content">{ghost.title}</span>
        </>
      )}
    </div>
  )

  return { bind, ghost: view }
}
