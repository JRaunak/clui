// usage: node_modules/.bin/electron scripts/pets-tokens.mjs
//
// Writes src/pet/derived/token-art.json from the installed bundle (node scripts/pets-assets.mjs first): per avatar, the
// drag token's image and where it draws on the 512-unit stage. A spawnToken avatar (Ben 10) uses its token at the
// manifest's hotspots; every other avatar uses `hatch` frame 0, boxed to its alpha extent. Rerun after every asset lock bump.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { installed as bundle, lock, readJson, repo, run } from './pets-chromium.mjs'

const out = join(repo, 'src/pet/derived/token-art.json')
const json = (p) => readJson(bundle, p)

run(async (alphaBox) => {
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
    const box = await alphaBox(join(bundle, a.package, src), cell[0], cell[1])
    if (!box) throw new Error(`${a.id}: hatch#0 is empty`)
    // A cell smaller than the stage draws centred on it (sourcePlacement).
    const [ox, oy] = [(512 - cell[0]) / 2, (512 - cell[1]) / 2]
    tokens[a.id] = { src, cell, draw: [ox, oy, ...cell], box: [box[0] + ox, box[1] + oy, box[2], box[3]] }
  }
  await writeFile(out, JSON.stringify({ lockSha: lock.sha256, tokens }, null, 1) + '\n')
  console.log(`wrote ${out}`)
})
