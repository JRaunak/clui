/**
 * The pet window's preload: `window.pet`, and nothing else of the app's bridge. Sandboxed, so this bundle can require
 * only `electron`.
 */
import { contextBridge, ipcRenderer } from 'electron'
import { PetChannels, type PetApi } from '../shared/pet-ipc'
import type { RelayMessage } from '../shared/pet'

const api: PetApi = {
  onPin: (cb) => {
    const listener = (_e: unknown, pinId: string): void => cb(pinId)
    ipcRenderer.on(PetChannels.pin, listener)
    return () => ipcRenderer.removeListener(PetChannels.pin, listener)
  },
  onActivity: (cb) => {
    const listener = (_e: unknown, m: RelayMessage): void => cb(m)
    ipcRenderer.on(PetChannels.activity, listener)
    return () => ipcRenderer.removeListener(PetChannels.activity, listener)
  },
  ready: (pinId) => ipcRenderer.send(PetChannels.ready, pinId),
  ack: (pinId, seq) => ipcRenderer.send(PetChannels.ack, pinId, seq),
  dismissed: (pinId) => ipcRenderer.send(PetChannels.dismissed, pinId),
  announce: (phrase, attention) => ipcRenderer.send(PetChannels.announce, phrase, attention)
}

contextBridge.exposeInMainWorld('pet', api)
