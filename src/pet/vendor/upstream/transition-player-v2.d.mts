export interface Frame {
  source: string
  index: number
}

export interface Phase {
  frames: Frame[]
  durationsMs: number[]
  playback: 'once' | 'loop' | 'static'
}

export interface Source {
  src: string
  frames: number
  cell: [number, number]
}

export interface Action {
  kind: 'event' | 'hold' | 'loop' | 'task'
  onCancel: string
  phases: Partial<Record<'entry' | 'hold' | 'sample' | 'exit', Phase>>
}

export interface Manifest {
  actions: Record<string, Action>
  sources: Record<string, Source>
  reviewTransitionPolicy: { dismiss: { terminalFrame: Frame } } & Record<string, unknown>
}

export type FinishReason = 'complete' | 'cancel' | 'interrupt'

/** The player's own serial, or the episode a caller names (the adapter's are strings). */
export type Episode = number | string

export class TransitionPlayer {
  constructor(manifest: Manifest)
  readonly manifest: Manifest
  readonly id: string
  readonly episode: Episode
  readonly phaseName: 'entry' | 'hold' | 'sample' | 'exit'
  readonly elapsed: number
  readonly cleanup: Phase | null
  readonly pending: { id: string; episode: Episode } | null
  readonly dismissed: boolean
  activate(id: string, episode: Episode): void
  phase(): Phase
  frame(): Frame
  start(id: string, episode?: Episode): void
  acknowledgeDrop(id: string, hoverEpisode: Episode, receiptEpisode?: Episode): boolean
  finish(reason: FinishReason, episode?: Episode): void
  advance(ms: number): void
}
