// Run by test:pets:assets with the installed bundle as cwd: every file LOCK.json takes from
// the bundle still equals that bundle's bytes, so a bundle bump can't leave the vendored
// helpers or fixtures behind.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const lock = JSON.parse(readFileSync(new URL('../../src/pet/vendor/upstream/LOCK.json', import.meta.url), 'utf8'))

test('LOCK.json matches the installed bundle', () => {
  assert.equal(JSON.parse(readFileSync('bundle-lock.json', 'utf8')).registryVersion, lock.registry)
  for (const [file, { from, path, sha256 }] of Object.entries(lock.files)) {
    if (from !== 'bundle') continue
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), sha256, `${file} vs bundle ${path}`)
  }
})
