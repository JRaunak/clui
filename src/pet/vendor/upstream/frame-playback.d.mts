import type { Frame, Phase } from './transition-player-v2.mjs'

/** `nextChangeMs` is null for a static phase and a finished once-phase. */
export function samplePhase(phase: Phase, elapsedMs: number): { frame: Frame; finished: boolean; nextChangeMs: number | null }

/** Draws cell `index` of `source` into `placement`, unsmoothed. */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  source: { cell: number[]; frames: number },
  index: number,
  placement?: { x?: number; y?: number; width?: number; height?: number }
): void
