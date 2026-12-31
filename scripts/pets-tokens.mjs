// usage: node_modules/.bin/electron scripts/pets-tokens.mjs
//
// Writes src/pet/derived/token-art.json from the installed bundle (node scripts/pets-assets.mjs first): per avatar, the
// drag token's image and where it draws on the 512-unit stage. A spawnToken avatar (Ben 10) uses its token at the
// manifest's hotspots; every other avatar uses `hatch` frame 0, boxed to its alpha extent. Electron because Chromium is
// the only WebP decoder the repo has, and it's the one the pet page draws with. Rerun after every asset lock bump.
import { app, BrowserWindow } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))
const lock = JSON.parse(await readFile(join(repo, 'scripts/pets-assets.lock.json'), 'utf8'))
const bundle = join(repo, 'resources/pets', lock.installDir, 'bundle')
const out = join(repo, 'src/pet/derived/token-art.json')
const json = async (p) => JSON.parse(await readFile(join(bundle, p), 'utf8'))

// The alpha extent of the strip's first cell, [x, y, width, height] in cell pixels.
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

async function main() {
  const page = new BrowserWindow({ show: false })
  try {
    await page.loadURL('data:text/html,')
    const registry = await json((await json('bundle-lock.json')).registry)
    const tokens = {}
    for (const a of registry.avatars) {
      const m = await json(a.manifest)
      const t = m.spawnToken
      if (t) {
        const draw = [t.sceneHotspot[0] - t.tokenHotspot[0], t.sceneHotspot[1] - t.tokenHotspot[1], ...t.size]
        if (t.nominalSizeBase !== 256 || t.sceneCell.join() !== '512,512') throw new Error(`${a.id}: spawnToken off the 512-unit stage`)
        tokens[a.id] = { src: t.src, cell: t.size, draw, box: draw }
        continue
      }
      const { src, cell } = m.sources.hatch
      const b64 = (await readFile(join(bundle, a.package, src))).toString('base64')
      const box = await page.webContents.executeJavaScript(`(${scan})(${JSON.stringify(b64)}, ${cell[0]}, ${cell[1]})`)
      if (!box) throw new Error(`${a.id}: hatch#0 is empty`)
      // A cell smaller than the stage draws centred on it (sourcePlacement).
      const [ox, oy] = [(512 - cell[0]) / 2, (512 - cell[1]) / 2]
      tokens[a.id] = { src, cell, draw: [ox, oy, ...cell], box: [box[0] + ox, box[1] + oy, box[2], box[3]] }
    }
    await writeFile(out, JSON.stringify({ lockSha: lock.sha256, tokens }, null, 1) + '\n')
    console.log(`wrote ${out}`)
  } finally {
    page.destroy()
  }
}

// An ESM main that awaits `ready` at top level never gets it.
app.dock?.hide()
app.whenReady().then(main).then(
  () => app.quit(),
  (e) => {
    console.error(e)
    app.exit(1)
  }
)
