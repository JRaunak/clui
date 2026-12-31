// Boundary: the drag token's art and geometry (specs/M11-drag.md §4) against the registry, at every size. The art is a
// scan of the locked bundle, so a lock bump fails here until scripts/pets-tokens.mjs rewrites it.
import { readFileSync } from 'node:fs'
import { bounds, clampLanding, landing, tokenStage, type TokenArt } from '../src/main/pet/controller.ts'
import { spawnPlacement } from '../src/pet/vendor/upstream/roster-renderer-v1.mjs'
import { COMPANION_NOMINAL } from '../src/shared/settings.ts'
import { equal, ok } from './support/harness.mjs'

const json = (path: string): any => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const lock = json('../scripts/pets-assets.lock.json')
const band = json('../src/pet/derived/alpha-band.json')
const art: { lockSha: string; tokens: Record<string, TokenArt> } = json('../src/pet/derived/token-art.json')
const registry = json('./fixtures/pets/references/runtime-roster.json')
const sizes = Object.values(COMPANION_NOMINAL)
const inside = (r: { x: number; y: number; width: number; height: number }, o: typeof r): boolean =>
  r.x >= o.x && r.y >= o.y && r.x + r.width <= o.x + o.width && r.y + r.height <= o.y + o.height

equal(art.lockSha, lock.sha256, 'token: the asset lock changed; run `node_modules/.bin/electron scripts/pets-tokens.mjs` against the new bundle')
equal(Object.keys(art.tokens).sort().join(), registry.avatars.map((a: { id: string }) => a.id).sort().join(), 'token: one token per registry avatar')

// Fractional points, as screenX can be at a fractional scale.
const points = [{ x: 800, y: 600 }, { x: 801.5, y: 433.25 }, { x: -1200.75, y: 90.4 }]
for (const a of registry.avatars) {
  const t = art.tokens[a.id]
  const [bx, by, bw, bh] = t.box
  ok(by >= band.top && by + bh <= band.bottom && bx >= 0 && bx + bw <= 512, `token: ${a.id} box ${t.box} inside the stage band`)
  for (const n of sizes) {
    const s = n / 256
    const at = tokenStage(t, n)
    for (const p of points) {
      const l = landing(t, p, a.idleSoleY, n)
      ok(inside(l.token, l.pet), `token: ${a.id} at ${n}, the token ${JSON.stringify(l.token)} inside the pet window ${JSON.stringify(l.pet)}`)
      equal(JSON.stringify(l.pet), JSON.stringify(bounds(l.ground, a.idleSoleY, n)), `token: ${a.id} at ${n}, the pet window is the one its ground places`)
      // The pet's stage origin is its window's top left, raised n/4 for the 64 rows above the window.
      const [ox, oy] = [l.pet.x, l.pet.y - n / 4]
      ok(l.token.x + at.x === ox && l.token.y + at.y === oy, `token: ${a.id} at ${n}, the token's stage is the pet's`)
      ok(Number.isInteger(l.token.x) && Number.isInteger(l.token.y) && Number.isInteger(l.token.width) && Number.isInteger(l.token.height), `token: ${a.id} at ${n}, on whole points`)
      ok(l.token.x <= ox + bx * s && l.token.x + l.token.width >= ox + (bx + bw) * s && l.token.width < bw * s + 2 && l.token.height < bh * s + 2, `token: ${a.id} at ${n}, the box widened by under a point`)
      // The box's center sits on the landing point, to the stage origin's rounding.
      ok(Math.abs(ox + (bx + bw / 2) * s - p.x) <= 0.5 && Math.abs(oy + (by + bh / 2) * s - p.y) <= 0.5, `token: ${a.id} at ${n}, the box center on the landing point`)
      if (!t.src.endsWith('spawn-token.webp')) continue
      // A Ben 10 token, as the manifest's hotspots put it: the scene lands where spawnPlacement says, to the rounding.
      const half = [t.cell[0] / 2, t.cell[1] / 2]
      const sp = spawnPlacement({ nominalSizeBase: 256, tokenHotspot: half, sceneHotspot: [t.draw[0] + half[0], t.draw[1] + half[1]], size: t.cell, sceneCell: [512, 512], action: 'hatch' }, [p.x, p.y], n)
      ok(Math.abs(sp.scene.x - ox) <= 0.5 && Math.abs(sp.scene.y - oy) <= 0.5 && Math.abs(sp.token.x - (ox + t.draw[0] * s)) <= 0.5, `token: ${a.id} at ${n}, placed as spawnPlacement`)
    }
  }
}

// The landing point holds the pet window inside the work area, and moves only as far as that takes.
const area = { x: 0, y: 25, width: 1512, height: 870 }
for (const a of registry.avatars) {
  const t = art.tokens[a.id]
  for (const n of sizes) {
    for (const p of [{ x: -500, y: -500 }, { x: 5000, y: 5000 }, { x: 0, y: 25 }, { x: 1511, y: 894 }, { x: 756, y: -3 }]) {
      const l = landing(t, clampLanding(t, p, a.idleSoleY, n, area), a.idleSoleY, n)
      ok(inside(l.pet, area), `clamp: ${a.id} at ${n} from ${JSON.stringify(p)}, the pet window ${JSON.stringify(l.pet)} in the work area`)
    }
    const mid = { x: 700.25, y: 450.5 }
    equal(JSON.stringify(clampLanding(t, mid, a.idleSoleY, n, area)), JSON.stringify(mid), `clamp: ${a.id} at ${n}, a point with room is kept`)
  }
}
