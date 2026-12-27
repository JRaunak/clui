/**
 * The one reference IPC trusts as the pet (E5). Apart from controller.ts so the trust test can hold it without
 * BrowserWindow.
 */
import type { WebContents } from 'electron'

let pet: WebContents | null = null

/** The live pet window's contents, or null. Only IPC from it passes `fromPetWindow`. */
export const petContents = (): WebContents | null => (pet && !pet.isDestroyed() ? pet : null)

/** Set at window creation, cleared at teardown. */
export function setPetContents(wc: WebContents | null): void {
  pet = wc
}
