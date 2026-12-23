import type { Source } from './transition-player-v2.mjs'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export function drawRosterFrame(ctx: CanvasRenderingContext2D, image: CanvasImageSource, source: Source, index: number, nominalSize?: number, dpr?: number): Rect & { canvasSize: number }

export function decodedSourceBytes(source: Pick<Source, 'cell' | 'frames'>): number

export function stageOriginForGround(ground: { centerX: number; floorY: number }, idleSoleY: number, nominalSize?: number): Rect
