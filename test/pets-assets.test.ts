// Boundary: scripts/pets-assets.mjs, the build's pets installer, run as a process against a synthetic
// bundle served from 127.0.0.1. The bundle carries a stand-in verify-bundle.mjs with the upstream
// contract (exit status, a pass result naming registryVersion), so no real upload or 80 MB zip is needed.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { equal, ok } from './support/harness.mjs'

const { execFile } = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
const exec = promisify(execFile)
const script = new URL('../scripts/pets-assets.mjs', import.meta.url).pathname
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const fx = mkdtempSync('/tmp/clui-pets-assets-')

const verifier = `import {createHash} from 'node:crypto'
import {readFileSync, readdirSync} from 'node:fs'
import {dirname, join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'
const root = dirname(fileURLToPath(import.meta.url))
const lock = JSON.parse(readFileSync(join(root, 'bundle-lock.json'), 'utf8'))
const walk = d => readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [relative(root, join(d, e.name))])
const die = m => { process.stderr.write('Bundle verification failed: ' + m + '\\n'); process.exit(1) }
const want = Object.keys(lock.files).sort()
if (JSON.stringify(walk(root).filter(f => f !== 'bundle-lock.json').sort()) !== JSON.stringify(want)) die('inventory')
for (const f of want) if (createHash('sha256').update(readFileSync(join(root, f))).digest('hex') !== lock.files[f]) die('hash ' + f)
process.stdout.write(JSON.stringify({status: 'pass', registryVersion: lock.registryVersion}) + '\\n')
`

// An opaque two-frame strip, 32 px cells: frame 0 red, frame 1 blue. A BMP under the .webp name;
// sips reads by content.
function strip(): Buffer {
  const w = 64
  const h = 32
  const b = Buffer.alloc(54 + w * h * 4)
  b.write('BM')
  b.writeUInt32LE(b.length, 2)
  b.writeUInt32LE(54, 10)
  b.writeUInt32LE(40, 14)
  b.writeInt32LE(w, 18)
  b.writeInt32LE(-h, 22)
  b.writeUInt16LE(1, 26)
  b.writeUInt16LE(32, 28)
  b.writeUInt32LE(w * h * 4, 34)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = 54 + (y * w + x) * 4
    b[o + (x < 32 ? 2 : 0)] = 255
    b[o + 3] = 255
  }
  return b
}

// Two avatars: one rests on frame 0 (the offset sips mishandles), one on frame 1.
async function zip(name: string, registryVersion: string, extra = ''): Promise<Buffer> {
  const dir = join(fx, `src-${name}`)
  const files: Record<string, Buffer> = { 'verify-bundle.mjs': Buffer.from(verifier) }
  const avatars = [['red', 0], ['blue', 1]].map(([id, index]) => {
    const pkg = `packages/${id}`
    const s = strip()
    files[`${pkg}/sprites/idle.webp`] = s
    files[`${pkg}/manifest.json`] = Buffer.from(JSON.stringify({ sources: { idle: { src: 'sprites/idle.webp', cell: [32, 32], frames: 2 } }, rest: { source: 'idle', index } }))
    return { id, manifest: `${pkg}/manifest.json`, package: pkg, files: { [`${pkg}/sprites/idle.webp`]: sha(s) } }
  })
  files['references/runtime-roster.json'] = Buffer.from(JSON.stringify({ version: registryVersion, avatars, extra }))
  const lock = { registry: 'references/runtime-roster.json', registryVersion, files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])) }
  files['bundle-lock.json'] = Buffer.from(JSON.stringify(lock))
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), data)
  }
  const out = join(fx, `${name}.zip`)
  await exec('zip', ['-qrX', out, '.'], { cwd: dir })
  return readFileSync(out)
}

const good = await zip('good', 'pets-v1')
const next = await zip('next', 'pets-v1', 'a later release')
const flipped = Buffer.from(next)
flipped[flipped.length >> 1] ^= 0xff

const hits: string[] = []
const server = createServer((req, res) => {
  hits.push(req.url!)
  const body = { '/good.zip': good, '/next.zip': next, '/flipped.zip': flipped, '/trunc.zip': next }[req.url!]
  if (!body) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-length': body.length })
  if (req.url === '/trunc.zip') {
    res.write(body.subarray(0, body.length >> 1))
    setTimeout(() => res.destroy(), 20)
  } else res.end(body)
})
await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

let lockN = 0
function lock(fields: Record<string, unknown>): string {
  const file = join(fx, `lock-${lockN++}.json`)
  writeFileSync(file, JSON.stringify({ tag: 't', installDir: 'v1', registryId: 'pets-v1', url: null, size: null, sha256: null, ...fields }))
  return file
}
const lockFor = (route: string, data: Buffer, extra: Record<string, unknown> = {}): string => lock({ url: `${base}${route}`, size: data.length, sha256: sha(data), ...extra })

type Run = { code: number; stdout: string; stderr: string }
async function pets(args: string[]): Promise<Run> {
  try {
    const { stdout, stderr } = await exec(process.execPath, [script, ...args], { cwd: fx })
    return { code: 0, stdout, stderr }
  } catch (e) {
    const err = e as { code: number; stdout: string; stderr: string }
    return { code: err.code, stdout: err.stdout, stderr: err.stderr }
  }
}
const state = (r: Run): string => /^pets-assets: (\w+)/m.exec(r.stdout)?.[1] ?? `(no state: ${r.stdout}${r.stderr})`
const mtimes = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => `${e.name}:${statSync(join(e.parentPath, e.name)).mtimeMs}`)
    .sort()
    .join(',')

// The thumbnail's dominant channel, via sips back to BMP.
async function hue(png: string): Promise<string> {
  const bmp = join(fx, 'probe.bmp')
  await exec('sips', ['-s', 'format', 'bmp', png, '--out', bmp])
  const b = readFileSync(bmp)
  const px = b.readUInt16LE(28) / 8
  const w = b.readInt32LE(18)
  const o = b.readUInt32LE(10) + 48 * Math.ceil((w * px) / 4) * 4 + 48 * px
  return b[o + 2] > 200 && b[o] < 50 ? 'red' : b[o] > 200 && b[o + 2] < 50 ? 'blue' : `rgb(${b[o + 2]},${b[o + 1]},${b[o]})`
}

{
  const usage = await pets(['--bogus'])
  equal(usage.code, 2, 'pets-assets: an unknown flag is a usage error')
  ok(/unknown argument '--bogus'/.test(usage.stderr) && /usage:/.test(usage.stderr), 'pets-assets: the usage error names the flag and prints usage')
  const help = await pets(['--help'])
  ok(help.code === 0 && /--required/.test(help.stdout) && /--lock FILE/.test(help.stdout) && /--dest DIR/.test(help.stdout), 'pets-assets: --help lists every flag on stdout')
}

{
  const dest = join(fx, 'unfilled')
  const opt = await pets(['--lock', lock({}), '--dest', dest])
  ok(opt.code === 0 && state(opt) === 'absent' && hits.length === 0, 'pets-assets: optional mode with no release url reports absent, exits 0 and downloads nothing')
  const req = await pets(['--required', '--lock', lock({}), '--dest', dest])
  ok(req.code === 1 && state(req) === 'absent', 'pets-assets: required mode with no release url fails')
  ok(/has no release url yet; upload the bundle zip and fill url, size and sha256/.test(req.stderr), 'pets-assets: the failure says how to fill the lock')
  const gone = await pets(['--required', '--lock', lockFor('/missing.zip', good), '--dest', dest])
  ok(gone.code === 1 && state(gone) === 'absent' && /HTTP 404/.test(gone.stderr), 'pets-assets: a missing release asset fails required mode with the HTTP status')
}

const dest = join(fx, 'dest with space')
const target = join(dest, 'v1')
const goodLock = lockFor('/good.zip', good)
{
  const r = await pets(['--required', '--lock', goodLock, '--dest', dest])
  ok(r.code === 0 && state(r) === 'valid', `pets-assets: a fresh install is valid (${r.stderr.trim()})`)
  equal(readdirSync(target).sort().join(' '), 'bundle source.json thumbs', 'pets-assets: install dir holds bundle, thumbs and the source stamp')
  equal(readdirSync(join(target, 'thumbs')).sort().join(' '), 'blue.png manifest.json red.png', 'pets-assets: one thumbnail per avatar plus the manifest')
  const m = JSON.parse(readFileSync(join(target, 'thumbs', 'manifest.json'), 'utf8')).avatars
  ok(m.red.width === 96 && m.red.height === 96 && m.red.sourceSha256 === sha(strip()), 'pets-assets: the manifest records size and source hash')
  equal(await hue(join(target, 'thumbs', 'red.png')), 'red', 'pets-assets: a rest frame at index 0 crops the first cell')
  equal(await hue(join(target, 'thumbs', 'blue.png')), 'blue', 'pets-assets: a rest frame at index 1 crops the second cell')
  ok(readdirSync(dest).every(n => n === 'v1'), 'pets-assets: no staging dir is left behind')
}

{
  const before = hits.length
  const t = mtimes(join(target, 'thumbs'))
  const r = await pets(['--required', '--lock', goodLock, '--dest', dest])
  ok(r.code === 0 && state(r) === 'valid', 'pets-assets: a second run on a valid install is valid')
  equal(hits.length, before, 'pets-assets: a second run downloads nothing')
  equal(mtimes(join(target, 'thumbs')), t, 'pets-assets: a second run leaves thumbs/ mtimes unchanged')
}

for (const [how, damage] of [
  ['deleted', () => unlinkSync(join(target, 'thumbs', 'red.png'))],
  ['wrong-size', () => appendFileSync(join(target, 'thumbs', 'blue.png'), 'x')]
] as const) {
  const before = hits.length
  const b = mtimes(join(target, 'bundle'))
  damage()
  const r = await pets(['--required', '--lock', goodLock, '--dest', dest])
  ok(r.code === 0 && state(r) === 'valid' && /regenerating thumbnails/.test(r.stderr), `pets-assets: a ${how} thumbnail is regenerated`)
  ok(hits.length === before && mtimes(join(target, 'bundle')) === b, `pets-assets: a ${how} thumbnail regenerates thumbnails only, no download, bundle untouched`)
  equal(readdirSync(join(target, 'thumbs')).length, 3, `pets-assets: thumbs/ is whole again after a ${how} thumbnail`)
}

for (const [route, what, why] of [
  ['/flipped.zip', 'a corrupt zip (flipped byte)', /sha256 [0-9a-f]{64} does not match the lock/],
  ['/trunc.zip', 'a truncated download', /download failed/]
] as const) {
  const kept = mtimes(target)
  const r = await pets(['--required', '--lock', lockFor(route, next), '--dest', dest])
  ok(r.code === 1 && why.test(r.stderr), `pets-assets: ${what} fails required mode (${r.stderr.trim().split('\n').pop()})`)
  equal(state(r), 'invalid', `pets-assets: after ${what} the kept tree reads invalid against the new lock`)
  equal(mtimes(target), kept, `pets-assets: after ${what} the last valid tree survives untouched`)
  ok(readdirSync(dest).every(n => n === 'v1'), `pets-assets: ${what} leaves no staging dir`)
}

{
  const r = await pets(['--required', '--lock', lockFor('/next.zip', next, { registryId: 'other-v1' }), '--dest', join(fx, 'wrong-id')])
  ok(r.code === 1 && /bundle registry id is pets-v1, lock wants other-v1/.test(r.stderr), 'pets-assets: a bundle whose registry id differs from the lock is refused')
}

{
  const r = await pets(['--required', '--lock', lockFor('/next.zip', next), '--dest', dest])
  ok(r.code === 0 && state(r) === 'valid', 'pets-assets: a new lock replaces the installed tree')
  equal(JSON.parse(readFileSync(join(target, 'source.json'), 'utf8')).sha256, sha(next), 'pets-assets: the source stamp follows the new lock')
}

{
  const before = hits.length
  renameSync(target, `${target}.old`)
  mkdirSync(join(dest, '.stage-crashed'))
  const r = await pets(['--required', '--lock', lockFor('/next.zip', next), '--dest', dest])
  ok(r.code === 0 && state(r) === 'valid' && hits.length === before, 'pets-assets: a swap interrupted between renames is restored with no download')
  ok(readdirSync(dest).every(n => n === 'v1'), 'pets-assets: leftover staging and .old dirs are cleared')
}

{
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const s of ['package', 'dist']) ok(pkg.scripts[s].startsWith('node scripts/pets-assets.mjs --required && npm run test:pets:assets && electron-vite build'), `pets-assets: ${s} runs the required install and the asset suites before electron-vite build`)
  for (const s of ['dev', 'build']) ok(/^node scripts\/pets-assets\.mjs && electron-vite /.test(pkg.scripts[s]), `pets-assets: ${s} runs the install in optional mode`)
  ok(pkg.build.extraResources?.some((r: { from: string }) => r.from === 'resources/pets'), 'pets-assets: electron-builder ships resources/pets as extraResources')
}

server.close()
rmSync(fx, { recursive: true, force: true })
