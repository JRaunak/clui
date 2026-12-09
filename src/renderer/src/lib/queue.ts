interface QueueEnd {
  exited: boolean
  side: boolean
  resumable: boolean
}

/** The queued list's header, `ended` when the queue can never send. A stopped session sends its queue on Resume;
 *  an ended side or one Resume can't bring back never will. */
export function queueHeader(x: QueueEnd): { text: string; ended: boolean } {
  if (!x.exited) return { text: 'Queued · sends when the current turn finishes', ended: false }
  if (x.side) return { text: 'Not sent · this side chat ended', ended: true }
  return x.resumable ? { text: 'Queued · sends when you resume the session', ended: false } : { text: "Not sent · this session can't be resumed", ended: true }
}

/** A queued row's Send now: whether it's disabled, its name and title, and whether the row offers Edit. */
export function sendNowOf(x: QueueEnd & { paused: boolean; interrupting: boolean }): { disabled: boolean; label: string; title: string; edit: boolean } {
  const label = 'Send now'
  if (x.exited && x.side) return { disabled: true, label, title: "This side chat ended, so this can't send", edit: false }
  if (x.exited && !x.resumable) return { disabled: true, label, title: "This session can't be resumed, so this can't send", edit: false }
  if (x.paused) return { disabled: true, label, title: 'Review this message before it sends', edit: false }
  if (x.exited) return { disabled: false, label: 'Resume and send', title: 'Resume the session and send this  ⌘↵', edit: true }
  if (x.interrupting) return { disabled: true, label, title: 'Stopping. It sends when the turn ends.', edit: true }
  return { disabled: false, label, title: 'Send now. Stops the current step, then Claude answers this  ⌘↵', edit: true }
}
