#!/usr/bin/env node
// usage: node scripts/pets-assets.mjs [--required | --check] [--lock FILE] [--dest DIR]
//
// Installs the locked pets bundle into DEST/<installDir>/{bundle,thumbs} and reports its
// availability: absent, invalid or valid. macOS only (unzip, sips).
//
// Filling the lock after uploading the release asset (ZIP is the uploaded file, URL its
// download link):
//   z=ZIP u=URL; jq --arg u "$u" --arg s "$(shasum -a 256 "$z" | cut -d' ' -f1)" --argjson n "$(stat -f %z "$z")" \
//     '.url=$u | .sha256=$s | .size=$n' scripts/pets-assets.lock.json > scripts/pets-assets.lock.json.new \
//     && mv scripts/pets-assets.lock.json.new scripts/pets-assets.lock.json
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createWriteStream, rmSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const THUMB = 96
const STALL_MS = 60_000

const usage = `usage: node scripts/pets-assets.mjs [--required | --check] [--lock FILE] [--dest DIR]

Install the locked pets bundle and its thumbnails, then print its availability
(absent, invalid or valid). A valid install is kept as is: no download, no regeneration.

Options:
  --required     exit 1 unless the result is valid (package and dist use this)
  --check        install and repair nothing; exit 1 unless the install is already valid
  --lock FILE    read the lock from FILE (default: scripts/pets-assets.lock.json)
  --dest DIR     install under DIR (default: resources/pets)
  -h, --help     print this help

Exit status: 0 valid, or not valid without --required or --check; 1 failure; 2 usage error.

Example:
  node scripts/pets-assets.mjs --required
`

const say = msg => process.stderr.write(`pets-assets: ${msg}\n`)
const usageError = msg => {
  process.stderr.write(`pets-assets: error: ${msg}\n\n${usage}`)
  process.exit(2)
}

function parseArgs(argv) {
  const opts = {
    required: false,
    check: false,
    lock: fileURLToPath(new URL('./pets-assets.lock.json', import.meta.url)),
    dest: fileURLToPath(new URL('../resources/pets', import.meta.url))
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const [name, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    const value = () => {
      const v = inline ?? argv[++i]
      if (!v || (inline === undefined && v.startsWith('-'))) usageError(`${name} requires a value`)
      return v
    }
    if (name === '-h' || name === '--help') {
      process.stdout.write(usage)
      process.exit(0)
    } else if (name === '--required' && inline === undefined) opts.required = true
    else if (name === '--check' && inline === undefined) opts.check = true
    else if (name === '--lock') opts.lock = value()
    else if (name === '--dest') opts.dest = value()
    else usageError(`unknown argument '${arg}'`)
  }
  return opts
}

class Fail extends Error {}
const fail = msg => {
  throw new Fail(msg)
}

async function readLock(file) {
  let lock
  try {
    lock = JSON.parse(await readFile(file, 'utf8'))
  } catch (e) {
    fail(`cannot read lock ${file}: ${e.message}`)
  }
  const bad = field => fail(`lock ${file}: invalid ${field}`)
  if (typeof lock.tag !== 'string' || !lock.tag) bad('tag')
  // installDir becomes a path component that this script renames and deletes under.
  if (typeof lock.installDir !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(lock.installDir)) bad('installDir')
  if (typeof lock.registryId !== 'string' || !lock.registryId) bad('registryId')
  const filled = [lock.url, lock.size, lock.sha256].filter(v => v != null).length
  if (filled !== 0 && filled !== 3) fail(`lock ${file}: url, size and sha256 must be filled together`)
  if (filled) {
    if (typeof lock.url !== 'string' || !/^https?:\/\//.test(lock.url)) bad('url')
    if (!Number.isSafeInteger(lock.size) || lock.size <= 0) bad('size')
    if (typeof lock.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(lock.sha256)) bad('sha256')
  }
  return lock
}

const tool = (cmd, args) => run(cmd, args, { maxBuffer: 1 << 24 }).catch(e => fail(`${cmd} failed: ${(e.stderr || e.message).trim()}`))
const exists = async p => !!(await lstat(p).catch(() => null))
const isDir = async p => !!(await lstat(p).catch(() => null))?.isDirectory()
const show = p => {
  const near = relative(process.cwd(), p)
  return near && !near.startsWith('..') ? near : p
}
const sha256 = data => createHash('sha256').update(data).digest('hex')

function pngSize(buf) {
  const sig = '89504e470d0a1a0a'
  if (buf.length < 24 || buf.subarray(0, 8).toString('hex') !== sig || buf.toString('ascii', 12, 16) !== 'IHDR') return null
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

// Runs the bundle's own verifier from outside the bundle. Returns null on pass, else why not.
async function verifyBundle(bundle, lock) {
  if (!(await isDir(bundle))) return 'bundle/ is missing'
  if (!(await exists(join(bundle, 'verify-bundle.mjs')))) return 'bundle/verify-bundle.mjs is missing'
  let out
  try {
    ;({ stdout: out } = await run(process.execPath, [join(bundle, 'verify-bundle.mjs')], { cwd: dirname(bundle), maxBuffer: 1 << 20 }))
  } catch (e) {
    return (e.stderr || e.message).trim()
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
async function restStrips(bundle) {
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

async function checkThumbs(thumbs, avatars) {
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

// sips ignores --cropOffset 0 0 (it centre-crops) and resamples before it crops, so the cell
// is cut from a sips-decoded BMP here and sips only decodes and scales.
async function makeThumbs(bundle, out, avatars) {
  await mkdir(out)
  const scratch = await mkdtemp(join(tmpdir(), 'pets-thumbs-'))
  try {
    const entries = {}
    for (const a of avatars) {
      const stripBmp = join(scratch, 'strip.bmp')
      const cellBmp = join(scratch, 'cell.bmp')
      await tool('sips', ['-s', 'format', 'bmp', join(bundle, ...a.strip.split('/')), '--out', stripBmp])
      const b = await readFile(stripBmp)
      const off = b.readUInt32LE(10)
      const w = b.readInt32LE(18)
      const rows = Math.abs(b.readInt32LE(22))
      const [cw, ch] = a.cell
      const x0 = a.index * cw
      // sips writes 32bpp when the strip has alpha and 24bpp when it is opaque.
      const px = b.readUInt16LE(28) / 8
      if ((px !== 3 && px !== 4) || ![0, 3].includes(b.readUInt32LE(30)) || rows !== ch || x0 + cw > w) fail(`unexpected BMP from sips for ${a.strip}`)
      const stride = Math.ceil((w * px) / 4) * 4
      const cellStride = Math.ceil((cw * px) / 4) * 4
      const cell = Buffer.alloc(off + rows * cellStride)
      b.copy(cell, 0, 0, off)
      cell.writeUInt32LE(cell.length, 2)
      cell.writeInt32LE(cw, 18)
      cell.writeUInt32LE(rows * cellStride, 34)
      for (let y = 0; y < rows; y++) b.copy(cell, off + y * cellStride, off + y * stride + x0 * px, off + y * stride + (x0 + cw) * px)
      await writeFile(cellBmp, cell)
      const dest = join(out, `${a.id}.png`)
      await tool('sips', ['-s', 'format', 'png', '-Z', String(THUMB), cellBmp, '--out', dest])
      const png = await readFile(dest)
      const size = pngSize(png)
      if (!size || Math.max(...size) !== THUMB) fail(`sips wrote a bad thumbnail for ${a.id}`)
      entries[a.id] = { source: a.strip, sourceSha256: a.stripSha256, width: size[0], height: size[1], bytes: png.length, sha256: sha256(png) }
    }
    await writeFile(join(out, 'manifest.json'), `${JSON.stringify({ avatars: entries }, null, 2)}\n`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function download(lock, file) {
  say(`downloading ${lock.url} (${(lock.size / 1e6).toFixed(1)} MB)`)
  const ctl = new AbortController()
  let timer
  const poke = () => {
    clearTimeout(timer)
    timer = setTimeout(() => ctl.abort(new Error(`no data for ${STALL_MS / 1000} s`)), STALL_MS)
  }
  poke()
  const hash = createHash('sha256')
  let got = 0
  let shown = -1
  const tty = process.stderr.isTTY
  try {
    const res = await fetch(lock.url, { signal: ctl.signal })
    if (!res.ok || !res.body) fail(`download failed: HTTP ${res.status} from ${lock.url}`)
    const sink = createWriteStream(file, { flags: 'wx' })
    const closed = new Promise((ok, ko) => sink.on('close', ok).on('error', ko))
    try {
      for await (const chunk of res.body) {
        poke()
        got += chunk.length
        if (got > lock.size) fail(`download is larger than the locked ${lock.size} bytes`)
        hash.update(chunk)
        if (!sink.write(chunk)) await new Promise(ok => sink.once('drain', ok))
        const pct = Math.floor((got * 100) / lock.size)
        if (tty && pct !== shown) process.stderr.write(`\rpets-assets: ${(shown = pct)}%`)
      }
    } finally {
      sink.end()
      await closed
      if (tty && shown >= 0) process.stderr.write('\n')
    }
  } catch (e) {
    if (e instanceof Fail) throw e
    fail(`download failed: ${ctl.signal.aborted ? ctl.signal.reason.message : e.cause?.message || e.message}`)
  } finally {
    clearTimeout(timer)
  }
  if (got !== lock.size) fail(`download is ${got} bytes, lock says ${lock.size}`)
  const digest = hash.digest('hex')
  if (digest !== lock.sha256) fail(`download sha256 ${digest} does not match the lock`)
}

// Two renames, so a crash can leave only dest.old behind; recover() puts it back.
async function swap(next, dest) {
  const old = `${dest}.old`
  await rm(old, { recursive: true, force: true })
  if (await exists(dest)) await rename(dest, old)
  await rename(next, dest)
  await rm(old, { recursive: true, force: true })
}

async function recover(root, target) {
  for (const d of [target, join(target, 'thumbs')]) {
    const old = `${d}.old`
    if (!(await exists(old))) continue
    if (await exists(d)) await rm(old, { recursive: true, force: true })
    else await rename(old, d)
  }
  for (const name of await readdir(root)) {
    if (name.startsWith('.stage-')) await rm(join(root, name), { recursive: true, force: true })
    else if (name !== basename(target) && name !== '.DS_Store') say(`warning: ${join(root, name)} is not the locked install and will be packaged; remove it`)
  }
}

const cleanups = new Set()
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(sig, () => {
    for (const p of cleanups) rmSync(p, { recursive: true, force: true })
    process.exit(code)
  })
}
async function temp(parent, prefix) {
  const dir = await mkdtemp(join(parent, prefix))
  cleanups.add(dir)
  return dir
}
async function drop(dir) {
  await rm(dir, { recursive: true, force: true })
  cleanups.delete(dir)
}

async function install(opts, lock) {
  const root = opts.dest
  const target = join(root, lock.installDir)
  if (!opts.check) {
    await mkdir(root, { recursive: true })
    await recover(root, target)
  }
  const shown = show(target)

  let bundleWhy = 'nothing installed'
  if (await exists(target)) {
    const stamp = await readFile(join(target, 'source.json'), 'utf8').then(JSON.parse, () => null)
    bundleWhy = stamp?.sha256 && stamp.sha256 === lock.sha256 ? await verifyBundle(join(target, 'bundle'), lock) : 'install is not from the locked zip'
  }
  const before = bundleWhy === 'nothing installed' ? 'absent' : 'invalid'
  if (opts.check) {
    const why = bundleWhy ?? (await checkThumbs(join(target, 'thumbs'), await restStrips(join(target, 'bundle'))))
    return why ? { state: bundleWhy ? before : 'invalid', where: shown, why } : { state: 'valid', where: shown }
  }

  try {
    if (!bundleWhy) {
      const avatars = await restStrips(join(target, 'bundle'))
      const thumbsWhy = await checkThumbs(join(target, 'thumbs'), avatars)
      if (!thumbsWhy) return { state: 'valid', where: shown }
      say(`${thumbsWhy}; regenerating thumbnails`)
      const stage = await temp(root, '.stage-')
      await makeThumbs(join(target, 'bundle'), join(stage, 'thumbs'), avatars)
      await swap(join(stage, 'thumbs'), join(target, 'thumbs'))
      await drop(stage)
      say(`regenerated ${avatars.length} thumbnails in ${shown}/thumbs`)
      return { state: 'valid', where: shown }
    }

    if (before === 'invalid') say(`${shown}: ${bundleWhy}`)
    if (!lock.url) return { state: before, where: shown, why: `${show(opts.lock)} has no release url yet; upload the bundle zip and fill url, size and sha256 (see the header of scripts/pets-assets.mjs)` }

    const dl = await temp(tmpdir(), 'pets-download-')
    const zip = join(dl, 'bundle.zip')
    await download(lock, zip)
    const stage = await temp(root, '.stage-')
    const bundle = join(stage, 'bundle')
    await mkdir(bundle)
    say('extracting')
    await tool('unzip', ['-q', '-n', zip, '-d', bundle])
    await drop(dl)
    say('verifying')
    const why = await verifyBundle(bundle, lock)
    if (why) fail(`downloaded bundle failed verification: ${why}`)
    const avatars = await restStrips(bundle)
    say(`generating ${avatars.length} thumbnails`)
    await makeThumbs(bundle, join(stage, 'thumbs'), avatars)
    await writeFile(join(stage, 'source.json'), `${JSON.stringify({ tag: lock.tag, url: lock.url, sha256: lock.sha256 }, null, 2)}\n`)
    await swap(stage, target)
    cleanups.delete(stage)
    say(`installed ${lock.tag} into ${shown}`)
    return { state: 'valid', where: shown }
  } catch (e) {
    if (!(e instanceof Fail)) throw e
    // Nothing above touches target before swap, so it is still whatever it was.
    const now = (await exists(target)) ? 'invalid' : 'absent'
    return { state: bundleWhy ? now : 'invalid', where: shown, why: e.message }
  } finally {
    for (const p of cleanups) await drop(p)
  }
}

const opts = parseArgs(process.argv.slice(2))
try {
  const lock = await readLock(opts.lock)
  const { state, where, why } = await install(opts, lock)
  process.stdout.write(`pets-assets: ${state} ${where}\n`)
  if (state !== 'valid') {
    const required = opts.required || opts.check
    say(`${required ? 'error' : 'warning'}: ${why}`)
    if (required) process.exitCode = 1
  }
} catch (e) {
  say(`error: ${e instanceof Fail ? e.message : e.stack}`)
  process.exitCode = 1
}
