// The pets install's availability check, shared by the installer (scripts/pets-assets.mjs) and main, which
// runs it against the packaged tree. `run` executes the bundle's own verify-bundle.mjs and resolves its stdout,
// or rejects with its stderr as the message.
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, posix } from 'node:path'

export const THUMB = 96

export class Fail extends Error {}
export const fail = msg => {
  throw new Fail(msg)
}

export const exists = async p => !!(await lstat(p).catch(() => null))
export const isDir = async p => !!(await lstat(p).catch(() => null))?.isDirectory()
export const sha256 = data => createHash('sha256').update(data).digest('hex')

export function pngSize(buf) {
  const sig = '89504e470d0a1a0a'
  if (buf.length < 24 || buf.subarray(0, 8).toString('hex') !== sig || buf.toString('ascii', 12, 16) !== 'IHDR') return null
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

// Runs the bundle's own verifier from outside the bundle. Returns null on pass, else why not.
export async function verifyBundle(bundle, lock, run) {
  if (!(await isDir(bundle))) return 'bundle/ is missing'
  if (!(await exists(join(bundle, 'verify-bundle.mjs')))) return 'bundle/verify-bundle.mjs is missing'
  let out
  try {
    out = await run(join(bundle, 'verify-bundle.mjs'))
  } catch (e) {
    return e.message.trim()
  }
  let result
  try {
    result = JSON.parse(out)
  } catch {
    return 'verify-bundle.mjs printed no result'
  }
  if (result.status !== 'pass') return `verify-bundle.mjs status ${result.status}`
  if (result.registryVersion !== lock.registryId) return `bundle registry id is ${result.registryVersion}, lock wants ${lock.registryId}`
  return null
}

// The registry's avatars with each one's rest strip, read from a verified bundle.
export async function restStrips(bundle) {
  const json = async rel => JSON.parse(await readFile(join(bundle, ...rel.split('/')), 'utf8'))
  const registry = await json((await json('bundle-lock.json')).registry)
  const avatars = []
  for (const a of registry.avatars) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(a.id)) fail(`avatar id ${JSON.stringify(a.id)} is not a safe file name`)
    const manifest = await json(a.manifest)
    const source = manifest.sources[manifest.rest.source]
    const strip = posix.join(posix.dirname(a.manifest), source.src)
    avatars.push({ id: a.id, strip, stripSha256: a.files[strip], cell: source.cell, index: manifest.rest.index })
  }
  return avatars
}

export async function checkThumbs(thumbs, avatars) {
  if (!(await isDir(thumbs))) return 'thumbs/ is missing'
  let manifest
  try {
    manifest = JSON.parse(await readFile(join(thumbs, 'manifest.json'), 'utf8'))
  } catch {
    return 'thumbs/manifest.json is missing or unreadable'
  }
  const want = new Set(['manifest.json', ...avatars.map(a => `${a.id}.png`)])
  const have = await readdir(thumbs)
  if (have.length !== want.size || !have.every(n => want.has(n))) return 'thumbs/ has missing or extra files'
  for (const a of avatars) {
    const m = manifest.avatars?.[a.id]
    if (!m || m.source !== a.strip || m.sourceSha256 !== a.stripSha256) return `thumbs/${a.id}.png is stale for its source strip`
    const png = await readFile(join(thumbs, `${a.id}.png`))
    const size = pngSize(png)
    if (png.length !== m.bytes || sha256(png) !== m.sha256 || !size || size[0] !== m.width || size[1] !== m.height || Math.max(...size) !== THUMB)
      return `thumbs/${a.id}.png does not match thumbs/manifest.json`
  }
  return null
}

export const NOTHING = 'nothing installed'

// Why the bundle at `target` isn't the locked one, NOTHING when there is no install, or null when it is.
export async function bundleProblem(target, lock, run) {
  if (!(await exists(target))) return NOTHING
  const stamp = await readFile(join(target, 'source.json'), 'utf8').then(JSON.parse, () => null)
  return stamp?.sha256 && stamp.sha256 === lock.sha256 ? verifyBundle(join(target, 'bundle'), lock, run) : 'install is not from the locked zip'
}

export async function availability(target, lock, run) {
  const bundleWhy = await bundleProblem(target, lock, run)
  const why = bundleWhy ?? (await checkThumbs(join(target, 'thumbs'), await restStrips(join(target, 'bundle'))))
  if (!why) return { state: 'valid' }
  return { state: bundleWhy === NOTHING ? 'absent' : 'invalid', why }
}
