import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'

/**
 * IPC from the top frame of exactly `wc`, a live window's own contents (E5). Another window, a subframe, a frame
 * already gone (`senderFrame` null) and a destroyed window's stale sender all fail.
 */
export function fromContents(e: IpcMainEvent | IpcMainInvokeEvent, wc: WebContents | null): boolean {
  if (!wc || wc.isDestroyed() || e.sender !== wc) return false
  const frame = e.senderFrame
  return !!frame && frame === e.sender.mainFrame
}
