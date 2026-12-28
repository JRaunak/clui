/** The pet window's IPC. Apart from shared/ipc.ts because the two preloads must not share a module (electron.vite.config.ts). */
import type { RelayMessage } from './pet'

/** The pet window's bridge, `window.pet` (src/preload/pet.ts). Main names the pin, the page answers `ready` for it,
 *  then acks each `sync` and `entry` by `seq` under that pin, and answers an `unpin` with `dismissed` once it has
 *  played the dismiss. */
export interface PetApi {
  onPin: (cb: (pinId: string) => void) => () => void
  onActivity: (cb: (m: RelayMessage) => void) => () => void
  ready: (pinId: string) => void
  ack: (pinId: string, seq: number) => void
  dismissed: (pinId: string) => void
  /** A phrase for main to speak (shared/pet-label.ts), never session text. */
  announce: (phrase: string, attention: boolean) => void
}

/** Accepted only from the pet window, and the app's channels never from it (E5). */
export const PetChannels = {
  pin: 'pet:pin',
  activity: 'pet:activity',
  ready: 'pet:ready',
  ack: 'pet:ack',
  dismissed: 'pet:dismissed',
  announce: 'pet:announce'
} as const

/** The relay mints pin ids with randomUUID. */
export const isPinId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)
/** A sync taken before main stamped anything carries `seq` 0. */
export const isSeq = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
