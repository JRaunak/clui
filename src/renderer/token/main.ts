/**
 * The drag token (specs/M11-drag.md §4): one cell, drawn on the pet page's whole stage with the pet's own placement,
 * the stage offset so its origin is where the pet's will be; the window crops it to the box. No bridge and no motion.
 * Main shows the window once `drawn` settles.
 */
import { drawFrame } from '../../pet/vendor/upstream/frame-playback.mjs'

const q = new URLSearchParams(location.search)
const num = (k: string): number => Number(q.get(k))
const n = num('n')
const s = n / 256
const source = { cell: [num('cw'), num('ch')], frames: 1 }
const [dx, dy, dw, dh] = q.get('draw')!.split(',').map(Number)
const at = { x: dx * s, y: dy * s, width: dw * s, height: dh * s }
const canvas = document.querySelector('canvas')!
const ctx = canvas.getContext('2d', { alpha: true })!

// Cut from the strip as the pet page cuts its cells, so the draw samples the same bitmap.
async function load(): Promise<ImageBitmap> {
  const strip = await createImageBitmap(await (await fetch(q.get('src')!)).blob())
  try {
    return await createImageBitmap(strip, 0, 0, source.cell[0], source.cell[1])
  } finally {
    strip.close()
  }
}

// At a fractional scale, nearest-neighbour rounding depends on where the cell sits in the backing store: a canvas
// cropped to the box picks other texel rows than the pet's, so this one is the pet's.
function draw(cell: ImageBitmap): void {
  const dpr = devicePixelRatio
  canvas.width = canvas.height = 2 * n * dpr
  canvas.style.width = canvas.style.height = `${2 * n}px`
  canvas.style.left = `${num('x')}px`
  canvas.style.top = `${num('y')}px`
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  drawFrame(ctx, cell, source, 0, at)
  matchMedia(`(resolution: ${dpr}dppx)`).addEventListener('change', () => draw(cell), { once: true })
}

declare global {
  // eslint-disable-next-line no-var
  var drawn: Promise<void>
}
globalThis.drawn = load().then(draw)
