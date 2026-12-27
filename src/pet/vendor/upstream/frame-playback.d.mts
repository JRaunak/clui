import type { Frame, Phase } from './transition-player-v2.mjs'

/** `nextChangeMs` is null for a static phase and a finished once-phase. */
export function samplePhase(phase: Phase, elapsedMs: number): { frame: Frame; finished: boolean; nextChangeMs: number | null }
