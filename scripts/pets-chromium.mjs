// The Electron half of the scripts that derive data from a pets bundle. Chromium is the only WebP decoder the repo has,
// and it's the one the pet page draws with.
import { app, BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repo = fileURLToPath(new URL('../', import.meta.url))
export const lock = JSON.parse(await readFile(join(repo, 'scripts/pets-assets.lock.json'), 'utf8'))
export const installed = join(repo, 'resources/pets', lock.installDir, 'bundle')
export const readJson = async (bundle, p) => JSON.parse(await readFile(join(bundle, p), 'utf8'))

// The alpha extent of the image's top-left w×h pixels, [x, y, width, height].
const scan = `async (b64, w, h) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const bm = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }), 0, 0, w, h, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
  const ctx = new OffscreenCanvas(w, h).getContext('2d')
  ctx.drawImage(bm, 0, 0)
  const d = ctx.getImageData(0, 0, w, h).data
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  return x1 < 0 ? null : [x0, y0, x1 + 1 - x0, y1 + 1 - y0]
}`

// Runs main(alphaBox) in a hidden page, where alphaBox(file, w, h) measures an image file; null when it's transparent.
export function run(main) {
  // An ESM main that awaits `ready` at top level never gets it.
  app.dock?.hide()
  app.whenReady().then(async () => {
    const page = new BrowserWindow({ show: false })
    try {
      await page.loadURL('data:text/html,')
      await main(async (file, w, h) => {
        const b64 = (await readFile(file)).toString('base64')
        return page.webContents.executeJavaScript(`(${scan})(${JSON.stringify(b64)}, ${w}, ${h})`)
      })
    } finally {
      page.destroy()
    }
  }).then(
    () => app.quit(),
    (e) => {
      console.error(e)
      app.exit(1)
    }
  )
}
