/** Sample a phase without deciding whether its owning operation has completed. */
export function samplePhase(phase, elapsedMs) {
  if (!Number.isFinite(elapsedMs)) throw new TypeError('elapsedMs must be finite');
  if (phase.playback === 'static') {
    return { frame: phase.frames[0], finished: false, nextChangeMs: null };
  }
  const duration = phase.durationsMs.reduce((sum, ms) => sum + ms, 0);
  const elapsed = Math.max(0, elapsedMs);
  if (phase.playback === 'once' && elapsed >= duration) {
    return { frame: phase.frames.at(-1), finished: true, nextChangeMs: null };
  }
  let remaining = phase.playback === 'loop' ? elapsed % duration : elapsed;
  for (let i = 0; i < phase.frames.length; i++) {
    if (remaining < phase.durationsMs[i]) {
      return { frame: phase.frames[i], finished: false, nextChangeMs: phase.durationsMs[i] - remaining };
    }
    remaining -= phase.durationsMs[i];
  }
  throw new Error('Invalid phase recipe');
}

export function drawFrame(ctx, image, source, index, { x = 0, y = 0, width = 112, height = 112 } = {}) {
  if (!Number.isInteger(index) || index < 0 || index >= source.frames) throw new RangeError('Invalid frame index');
  const [cellWidth, cellHeight] = source.cell;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, index * cellWidth, 0, cellWidth, cellHeight, x, y, width, height);
}
