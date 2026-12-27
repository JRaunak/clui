/**
 * The installed pets tree and whether it's usable, by M4's own check: the bundle's verify-bundle.mjs and the thumbnail
 * check. The verifier runs in a worker, since a packaged Clui can't run itself as node (the runAsNode fuse).
 */
import { app } from 'electron'
import { once } from 'node:events'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { Worker } from 'node:worker_threads'
import lock from '../../../scripts/pets-assets.lock.json' with { type: 'json' }
import { availability, type Availability } from '../../../scripts/pets-check.mjs'

export type PetAssets = { state: Availability; why?: string; root: string }

// Unpackaged, from out/main: getAppPath() is the repo under `electron .` but out/main under `electron out/main/index.js`.
const root = (): string => join(app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources'), 'pets', lock.installDir)

async function verify(file: string): Promise<string> {
  const w = new Worker(file, { stdout: true, stderr: true })
  const [out, err, [code]] = await Promise.all([text(w.stdout), text(w.stderr), once(w, 'exit')])
  if (code) throw new Error(err || `verify-bundle.mjs exited ${code}`)
  return out
}

let checked: Promise<PetAssets> | null = null

/** Checked once, on first use: the tree is installed at build time and nothing writes it while Clui runs. */
export function petAssets(): Promise<PetAssets> {
  const dir = root()
  checked ??= availability(dir, lock, verify).then(
    (a) => ({ ...a, root: dir }),
    (e: Error) => ({ state: 'invalid' as const, why: e.message, root: dir })
  )
  return checked
}
