// Boundary: the pets registry against the stage band the pet window crops to (specs/M8-look.md). The band is
// a scan of every strip under one asset lock, so a lock bump fails here until someone rescans and updates it.
import { readFileSync } from 'node:fs'
import { bounds, groundOf } from '../src/main/pet/controller.ts'
import { COMPANION_NOMINAL } from '../src/shared/settings.ts'
import { equal, ok } from './support/harness.mjs'

const json = (path: string): any => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const lock = json('../scripts/pets-assets.lock.json')
const band = json('../src/pet/derived/alpha-band.json')
// The committed fixture is the installed registry byte for byte (its hash is in vendor/upstream/LOCK.json), so this runs offline.
const registry = json('./fixtures/pets/references/runtime-roster.json')

equal(band.lockSha, lock.sha256, 'band: the asset lock changed; nothing in the repo regenerates the band, so rescan every strip of the new bundle for its alpha extent before updating lockSha')
ok(band.top >= 64 && band.bottom <= 448, `band: ${band.top}-${band.bottom} inside the window's 64-448 crop`)
ok(registry.avatars.length > 0, 'band: the registry lists avatars')
for (const a of registry.avatars) ok(a.idleSoleY >= 352, `band: ${a.id} idle sole ${a.idleSoleY} at or below 352`)

// A window moved back on screen re-derives its feet: placed from them, it lands where it was moved to.
for (const a of registry.avatars) {
  for (const n of Object.values(COMPANION_NOMINAL)) {
    const clamped = { ...bounds({ centerX: 5000.4, floorY: 3000.7 }, a.idleSoleY, n), x: 1712, y: 931 }
    equal(JSON.stringify(bounds(groundOf(clamped, a.idleSoleY, n), a.idleSoleY, n)), JSON.stringify(clamped), `place: ${a.id} at ${n}, the clamped window from its re-derived ground`)
  }
}
