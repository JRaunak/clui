// usage: node_modules/.bin/electron scripts/pets-band.mjs [bundle]
//
// Writes src/pet/derived/alpha-band.json from the installed bundle (node scripts/pets-assets.mjs first): the rows of the
// 512-unit stage any frame of any strip of any avatar draws in, `bottom` exclusive. The pet window crops the stage to a
// band that has to hold this one (specs/M8-look.md). Rerun after every asset lock bump. Given a bundle directory, it
// prints that bundle's band instead, since the lock only names the installed one.
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { installed, lock, readJson, repo, run } from './pets-chromium.mjs'

const arg = process.argv[2]
const bundle = arg ? resolve(arg) : installed
const out = join(repo, 'src/pet/derived/alpha-band.json')
const json = (p) => readJson(bundle, p)

run(async (alphaBox) => {
  const registry = await json((await json('bundle-lock.json')).registry)
  let top = 512
  let bottom = 0
  for (const a of registry.avatars) {
    const m = await json(a.manifest)
    for (const { src, frames, cell } of Object.values(m.sources)) {
      // Frames sit side by side, so the strip's extent is the union of its frames'.
      const box = await alphaBox(join(bundle, a.package, src), frames * cell[0], cell[1])
      // A strip can be empty on purpose (a dismiss that ends with the avatar gone).
      if (!box) continue
      // A cell smaller than the stage draws centred on it (sourcePlacement).
      const oy = (512 - cell[1]) / 2
      top = Math.min(top, box[1] + oy)
      bottom = Math.max(bottom, box[1] + box[3] + oy)
    }
  }
  if (arg) return console.log(JSON.stringify({ top, bottom }))
  await writeFile(out, JSON.stringify({ lockSha: lock.sha256, top, bottom }) + '\n')
  console.log(`wrote ${out}: ${top}-${bottom}`)
})
