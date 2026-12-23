// Boundary: src/pet/vendor/upstream/LOCK.json and the test:pets runner. Every vendored helper,
// upstream suite and fixture still has its locked bytes, no unlocked file sits beside them, and
// the runner's exit status is nonzero when a suite fails or the installed bundle isn't valid.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { equal, ok } from './support/harness.mjs'

// The loader stubs node:child_process for main-process code; this suite needs the real one.
const { spawnSync } = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process')
const repo = new URL('../', import.meta.url).pathname
const lock = JSON.parse(readFileSync(join(repo, 'src/pet/vendor/upstream/LOCK.json'), 'utf8')) as { files: Record<string, { sha256: string }> }

for (const [file, { sha256 }] of Object.entries(lock.files)) {
  equal(createHash('sha256').update(readFileSync(join(repo, file))).digest('hex'), sha256, `${file} matches LOCK.json`)
}

for (const dir of ['src/pet/vendor/upstream', 'test/pets/upstream']) {
  const stray = readdirSync(join(repo, dir)).filter(n => n !== 'LOCK.json' && !n.endsWith('.d.mts') && !lock.files[`${dir}/${n}`])
  equal(stray.join(', '), '', `${dir} holds only locked files and declarations`)
}

const runner = join(repo, 'test/pets/run.mjs')
const failing = spawnSync(process.execPath, [runner, '--selection', join(repo, 'test/fixtures/pets/failing/selection.json')], { encoding: 'utf8' })
equal(failing.status, 1, 'test:pets exits 1 when a fixture suite fails')
ok(/✖ missing:/.test(failing.stdout), 'the failing fixture is the test that failed')

const empty = mkdtempSync(join(tmpdir(), 'clui-pets-absent-'))
try {
  const absent = spawnSync(process.execPath, [runner, '--assets', '--dest', empty], { encoding: 'utf8' })
  equal(absent.status, 1, 'test:pets:assets exits 1 when nothing is installed')
  ok(/^pets-assets: absent /m.test(absent.stdout), 'test:pets:assets reports the install absent')
  equal(readdirSync(empty).length, 0, 'the availability check writes nothing')
} finally {
  rmSync(empty, { recursive: true, force: true })
}
