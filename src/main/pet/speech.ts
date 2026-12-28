/**
 * Main's side of the pet's announcements (specs/M9-phrases.md §4, ARCHITECTURE "Announcements"). At most one a second,
 * the newest held back, an attention never displaced by a notice. Dropped, never queued, while the main window isn't
 * focused: VoiceOver reads its live region only then, and a stale "Done" on refocus is noise. `isFocused()` and not
 * the renderer's `document.hasFocus()`, which is false while a browser tab's view holds focus inside Clui.
 */
export type Said = { text: string; handle: string; attention: boolean }

type Timer = (fn: () => void, ms: number) => void

const GAP_MS = 1000

export function speech(o: { focused(): boolean; send(s: Said): void; now?: () => number; timer?: Timer }): (s: Said) => void {
  const now = o.now ?? (() => performance.now())
  const timer = o.timer ?? ((fn, ms) => void setTimeout(fn, ms))
  let last = -Infinity
  let held: Said | null = null
  let waiting = false

  function flush(): void {
    waiting = false
    const s = held
    held = null
    if (!s || !o.focused()) return
    last = now()
    o.send(s)
  }

  return (s) => {
    if (!o.focused() || (held?.attention && !s.attention)) return
    held = s
    if (waiting) return
    const wait = last + GAP_MS - now()
    if (wait <= 0) return flush()
    waiting = true
    timer(flush, wait)
  }
}
