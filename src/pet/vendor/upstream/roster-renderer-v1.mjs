import {drawFrame} from './frame-playback.mjs';

export const LOGICAL_STAGE = 512;
export const NOMINAL_BASE = 256;

export function sourcePlacement(source, nominalSize = 112) {
  if (!Number.isFinite(nominalSize) || nominalSize <= 0) throw new RangeError('Invalid nominal size');
  const [w, h] = source.cell;
  if (![w, h].every(v => Number.isInteger(v) && v > 0 && v <= LOGICAL_STAGE)) throw new RangeError('Invalid source cell');
  const scale = nominalSize / NOMINAL_BASE;
  return {x: (LOGICAL_STAGE - w) / 2 * scale, y: (LOGICAL_STAGE - h) / 2 * scale,
    width: w * scale, height: h * scale, canvasSize: LOGICAL_STAGE * scale};
}

export function drawRosterFrame(ctx, image, source, index, nominalSize = 112, dpr = 1) {
  if (!Number.isFinite(dpr) || dpr <= 0) throw new RangeError('Invalid device pixel ratio');
  const placement = sourcePlacement(source, nominalSize);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawFrame(ctx, image, source, index, placement);
  return placement;
}

export function decodedSourceBytes(source) {
  const [w, h] = source.cell;
  if (![w, h, source.frames].every(v => Number.isInteger(v) && v > 0)) throw new RangeError('Invalid source dimensions');
  return w * h * source.frames * 4;
}

export function stageOriginForGround({centerX, floorY}, idleSoleY, nominalSize = 112) {
  if (![centerX, floorY, idleSoleY, nominalSize].every(Number.isFinite) || nominalSize <= 0 || idleSoleY < 0 || idleSoleY > LOGICAL_STAGE) {
    throw new RangeError('Invalid grounded stage placement');
  }
  const scale = nominalSize / NOMINAL_BASE;
  return {x: centerX - LOGICAL_STAGE / 2 * scale, y: floorY - idleSoleY * scale,
    width: LOGICAL_STAGE * scale, height: LOGICAL_STAGE * scale};
}

export function spawnPlacement(token, point, nominalSize = 112) {
  const scale = nominalSize / token.nominalSizeBase;
  if (!Number.isFinite(scale) || scale <= 0 || !point.every(Number.isFinite)) throw new RangeError('Invalid token placement');
  const [px, py] = point;
  return {
    token: {x: px - token.tokenHotspot[0] * scale, y: py - token.tokenHotspot[1] * scale,
      width: token.size[0] * scale, height: token.size[1] * scale},
    scene: {x: px - token.sceneHotspot[0] * scale, y: py - token.sceneHotspot[1] * scale,
      width: token.sceneCell[0] * scale, height: token.sceneCell[1] * scale},
    action: token.action,
  };
}

export function validateStillMap(manifest, entry, manifestSha256, mapStatus) {
  if (mapStatus !== 'visually-reviewed' || entry.visuallyVerified !== true) throw new Error('Reduced-motion selections are not visually reviewed');
  if (entry.manifestSha256 !== manifestSha256) throw new Error('Reduced-motion map manifest mismatch');
  const expected = Object.keys(manifest.actions).sort();
  if (JSON.stringify(Object.keys(entry.actions).sort()) !== JSON.stringify(expected)) throw new Error('Incomplete reduced-motion map');
  for (const [id, selection] of Object.entries(entry.actions)) {
    const source = manifest.sources[selection.frame.source];
    if (!source || !Number.isInteger(selection.frame.index) || selection.frame.index < 0 || selection.frame.index >= source.frames) {
      throw new RangeError(`Invalid reduced-motion frame: ${id}`);
    }
  }
  return true;
}

// The player still owns completion, attention, cancellation and host visibility.
export function reducedMotionFrame(player, entry) {
  if (player.dismissed) return player.manifest.reviewTransitionPolicy.dismiss.terminalFrame;
  const selection = entry.actions[player.id];
  if (!selection) throw new Error(`Missing reduced-motion action: ${player.id}`);
  return selection.frame;
}
