// Boundary: clui-pet:, the installed pets tree read-only. Per host only its own extensions, GET only, nothing
// outside the tree by traversal or symlink, and no CORS header.
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { petAssetServer } from '../src/main/pet/protocol.ts'
import { equal, ok } from './support/harness.mjs'

const fx = realpathSync(mkdtempSync(join(tmpdir(), 'clui-pet-protocol-')))
const tree = join(fx, 'v1')
const clud = join(tree, 'bundle', 'avatars', 'clud')
mkdirSync(clud, { recursive: true })
mkdirSync(join(tree, 'thumbs'))
mkdirSync(join(tree, 'bundle', 'dir.json'))
mkdirSync(join(fx, 'outside'))
writeFileSync(join(clud, 'manifest.json'), '{"id":"clud"}')
writeFileSync(join(clud, 'strip.webp'), 'RIFFwebp')
writeFileSync(join(clud, 'notes.txt'), 'x')
writeFileSync(join(clud, 'cell.png'), 'png')
writeFileSync(join(tree, 'bundle', '.hidden.json'), '{}')
writeFileSync(join(tree, 'thumbs', 'clud.png'), 'png')
writeFileSync(join(tree, 'thumbs', 'manifest.json'), '{}')
writeFileSync(join(fx, 'outside', 'secret.json'), '{"secret":1}')
symlinkSync(join(fx, 'outside', 'secret.json'), join(tree, 'bundle', 'escape.json'))
symlinkSync(join(fx, 'outside'), join(tree, 'bundle', 'out'))
symlinkSync(join(clud, 'strip.webp'), join(tree, 'bundle', 'alias.json'))
// The loader stubs child_process for src; this suite needs the real one.
;(createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')).execFileSync('mkfifo', [join(tree, 'bundle', 'pipe.json')])

let valid = true
const serve = petAssetServer(async () => (valid ? tree : null))
const get = (url: string, method = 'GET'): Promise<Response> => serve(new Request(url, { method }))

{
  const r = await get('clui-pet://bundle/avatars/clud/manifest.json')
  equal(r.status, 200, 'pet protocol: a manifest is served')
  equal(r.headers.get('content-type'), 'application/json', 'pet protocol: manifests are JSON')
  equal(await r.text(), '{"id":"clud"}', 'pet protocol: the manifest bytes')
  ok(!r.headers.has('access-control-allow-origin'), 'pet protocol: no CORS header')
  equal(r.headers.get('x-content-type-options'), 'nosniff', 'pet protocol: nosniff')
  const s = await get('clui-pet://bundle/avatars/clud/strip.webp')
  equal(`${s.status} ${s.headers.get('content-type')}`, '200 image/webp', 'pet protocol: a strip is served as WebP')
  const t = await get('clui-pet://thumbs/clud.png')
  equal(`${t.status} ${t.headers.get('content-type')}`, '200 image/png', 'pet protocol: a thumbnail is served as PNG')
}

for (const [what, url] of [
  ['bundle .txt', 'clui-pet://bundle/avatars/clud/notes.txt'],
  ['bundle .png', 'clui-pet://bundle/avatars/clud/cell.png'],
  ['thumbs .json', 'clui-pet://thumbs/manifest.json'],
  ['thumbs .webp', 'clui-pet://thumbs/../bundle/avatars/clud/strip.webp'],
  ['an unknown host', 'clui-pet://other/avatars/clud/manifest.json'],
  ['the host root', 'clui-pet://bundle/'],
  ['a directory', 'clui-pet://bundle/dir.json'],
  ['a FIFO', 'clui-pet://bundle/pipe.json']
]) equal((await get(url)).status, 404, `pet protocol: 404 for ${what}`)

for (const [what, url] of [
  ['an encoded climb', 'clui-pet://bundle/avatars/clud/..%2F..%2F..%2F..%2Foutside%2Fsecret.json'],
  ['a climb that lands back inside', 'clui-pet://bundle/avatars/clud/..%2Fclud%2Fmanifest.json'],
  ['a dotfile', 'clui-pet://bundle/.hidden.json']
]) equal((await get(url)).status, 404, `pet protocol: traversal refused (${what})`)

equal((await get('clui-pet://bundle/escape.json')).status, 404, 'pet protocol: a symlink out of the tree is refused')
equal((await get('clui-pet://bundle/out/secret.json')).status, 404, 'pet protocol: a symlinked directory out of the tree is refused')
equal((await get('clui-pet://bundle/alias.json')).status, 404, 'pet protocol: a symlink to a file of another type is refused')

for (const method of ['HEAD', 'POST', 'PUT', 'DELETE']) equal((await get('clui-pet://bundle/avatars/clud/manifest.json', method)).status, 405, `pet protocol: ${method} is refused`)

valid = false
equal((await get('clui-pet://bundle/avatars/clud/manifest.json')).status, 404, 'pet protocol: nothing is served from a tree that failed its check')
rmSync(fx, { recursive: true, force: true })
