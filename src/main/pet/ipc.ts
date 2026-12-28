import type { IpcMain, IpcMainEvent } from 'electron'
import { isPhrase } from '../../shared/pet-label'
import { isPinId, isSeq, PetChannels } from '../../shared/pet-ipc'

type Inbound = {
  ready: (pinId: string) => void
  ack: (pinId: string, seq: number) => void
  dismissed: (pinId: string) => void
  announce: (phrase: string, attention: boolean) => void
}

/** The pet's channels, each dropped unless it comes from the pet window with a well-formed payload. */
export function petIpc(ipc: Pick<IpcMain, 'on'>, fromPet: (e: IpcMainEvent) => boolean, to: Inbound): void {
  ipc.on(PetChannels.ready, (e, pinId: unknown) => {
    if (fromPet(e) && isPinId(pinId)) to.ready(pinId)
  })
  ipc.on(PetChannels.ack, (e, pinId: unknown, seq: unknown) => {
    if (fromPet(e) && isPinId(pinId) && isSeq(seq)) to.ack(pinId, seq)
  })
  ipc.on(PetChannels.dismissed, (e, pinId: unknown) => {
    if (fromPet(e) && isPinId(pinId)) to.dismissed(pinId)
  })
  // Only a phrase from the table crosses into main's live region, so nothing else the page holds can be spoken.
  ipc.on(PetChannels.announce, (e, phrase: unknown, attention: unknown) => {
    if (fromPet(e) && isPhrase(phrase) && typeof attention === 'boolean') to.announce(phrase, attention)
  })
}
