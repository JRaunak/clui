import type { PetBrowserEvent, PetSessionEvent, SurfaceArtifact } from '../../shared/pet'
import type { OpenOutcome, SurfaceTarget } from '../../shared/surface-tools'
import type { Frame, Manifest, TransitionPlayer } from '../vendor/upstream/transition-player-v2.mjs'

/** Main's global sequence number, a positive integer. Any other value throws a TypeError. */
export type Seq = number

export interface ExportedRequest {
  requestId: string
  kind: 'permission' | 'elicitation' | 'browser-site' | 'browser-login'
  toolName?: string
  toolUseId?: string
  mode?: 'url' | 'form'
  tab?: number
  seq: Seq
}

export interface ExportedTask {
  taskId: string
  kind: 'task' | 'workflow'
  runId?: string
  seenRunIds: string[]
  status: string
  monitor: boolean
  byUser: boolean
  wakes: number
  sharedWake: boolean
  seq: Seq
}

export interface ExportedState {
  generation: number
  turn: {
    open: string[]
    turnId: string | null
    busy: boolean
    stream: 'thinking' | 'responding'
    retry: Seq | null
    compact: boolean
  }
  known: string[]
  tools: { id: string; name: string; background: boolean; block: boolean; seq: Seq }[]
  knownTools: [toolUseId: string, name: string][]
  checks: string[]
  requests: ExportedRequest[]
  background: ExportedTask[]
  taskStamp: [id: string, status: string][] | null
}

export interface Candidate {
  action: string
  semantic: string
  episode: string
  owner: 'attention' | 'operation' | 'turn' | 'background' | 'notice' | 'idle'
  handleId: string | null
}

export interface Snapshot {
  primary: Candidate
  monitors: { taskId: string; handleId: string; wakes: number; sharedWake: boolean }[]
  backgroundCount: number
  attentionCount: number
  notices: { action: string; semantic: string; episode: string; expiresAt: number }[]
  statusLabel: string
  nextDeadline: number
}

interface Scoped {
  handleId: string
  generation?: number
}

export class PetActivityAdapter {
  constructor(options?: { now?: () => number; outcomeMs?: number })
  readonly now: () => number
  readonly endings: ReadonlyMap<string, 'complete' | 'cancel'>
  /** Only the current turn is read, to pass back as `turnId`: Clui's events carry none. */
  readonly sessions: ReadonlyMap<string, { readonly turnId: string | null; readonly generation: number }>
  openSession(handleId: string, options?: { generation?: number }): void
  closeSession(handleId: string): void
  select(handleId: string | null, relatedHandles?: string[]): void
  beginTurn(handleId: string, turnId: string): void
  retireTurn(handleId: string, turnId: string): boolean
  reopenTurn(handleId: string, turnId: string): boolean
  ingest(input: Scoped & { turnId?: string | null; eventId: Seq; event: PetSessionEvent }): boolean
  browserEvent(input: Scoped & { eventId: Seq; event: PetBrowserEvent }): boolean
  resolveAttention(handleId: string, requestId: string, options?: { generation?: number; cancelled?: boolean }): boolean
  surfaceReply(input: Scoped & {
    turnId: string | null
    requestId: string
    reply: { outcome: OpenOutcome }
    kind?: SurfaceTarget['kind']
    artifact?: SurfaceArtifact
  }): boolean
  monitorStoppedByUser(handleId: string, taskId: string, options?: { generation?: number }): boolean
  revokeMonitorStop(handleId: string, taskId: string, options?: { generation?: number }): boolean
  exportState(handleId: string): ExportedState
  restore(handleId: string, state: ExportedState, options?: { mode?: 'init' | 'resync' }): void
  snapshot(at?: number): Snapshot
  /** Main's sleep fact: no lease runs out until `resume`. Repeats before a resume are no-ops. */
  suspend(): void
  /** Ends the pulses showing at `suspend` and gives those cued since a whole lease from `at`. */
  resume(at?: number): void
}

/** Drives the vendored player from the adapter's primary candidate. */
export class PetActivityPlayer {
  constructor(manifest: Manifest, adapter: Pick<PetActivityAdapter, 'now' | 'snapshot' | 'endings'>)
  readonly player: TransitionPlayer
  update(deltaMs?: number, at?: number): Snapshot & { frame: Frame; dismissed: boolean }
}
