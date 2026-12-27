import type { Frame, Manifest, Source, TransitionPlayer } from './transition-player-v2.mjs'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** One avatar's entry in `reduced-motion-map.json`. */
export interface StillEntry {
  manifestSha256: string
  visuallyVerified: boolean
  actions: Record<string, { frame: Frame }>
}

export function drawRosterFrame(ctx: CanvasRenderingContext2D, image: CanvasImageSource, source: Source, index: number, nominalSize?: number, dpr?: number): Rect & { canvasSize: number }

export function decodedSourceBytes(source: Pick<Source, 'cell' | 'frames'>): number

export function stageOriginForGround(ground: { centerX: number; floorY: number }, idleSoleY: number, nominalSize?: number): Rect

/** Throws unless the map is reviewed, matches the manifest's hash and names a valid frame for every action. */
export function validateStillMap(manifest: Manifest, entry: StillEntry, manifestSha256: string, mapStatus: string): true

export function reducedMotionFrame(player: Pick<TransitionPlayer, 'dismissed' | 'manifest' | 'id'>, entry: Pick<StillEntry, 'actions'>): Frame
