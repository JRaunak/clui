import type { IpcMain, IpcMainEvent } from 'electron'
import { isPinId, isSeq, PetChannels } from '../../shared/pet-ipc'

type Inbound = { ready: (pinId: string) => void; ack: (pinId: string, seq: number) => void }

/** The pet's channels, each dropped unless it comes from the pet window with a well-formed payload. */
export function petIpc(ipc: Pick<IpcMain, 'on'>, fromPet: (e: IpcMainEvent) => boolean, to: Inbound): void {
  ipc.on(PetChannels.ready, (e, pinId: unknown) => {
    if (fromPet(e) && isPinId(pinId)) to.ready(pinId)
  })
  ipc.on(PetChannels.ack, (e, pinId: unknown, seq: unknown) => {
    if (fromPet(e) && isPinId(pinId) && isSeq(seq)) to.ack(pinId, seq)
  })
}
