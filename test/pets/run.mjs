#!/usr/bin/env node
// usage: node test/pets/run.mjs [--selection FILE] | --assets [--dest DIR]
//
// Runs the upstream pets suites against the vendored helpers. The suites import their modules
// by ./ path and read the registry and packages relative to cwd, so every file in LOCK.json is
// staged at its upstream path in a temp dir and nothing vendored is edited. The adapter fork's
// suites import from the repo and run in the same cwd.
//
// Offline (test:pets): cwd is that staged tree, so only test/fixtures/pets/ data is read and
// resources/pets/ never is. --selection swaps the fixture avatars (paths relative to the tree).
// --assets (test:pets:assets): fails unless pets-assets reports the install valid, then runs
// the suites over every avatar with the installed bundle as cwd, plus bundle-match.
// Exit status is the failing step's.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const suites = ['frame-playback', 'roster-renderer-v1', 'phase-configuration', 'consumer-imports']
const json = file => JSON.parse(readFileSync(join(repo, file), 'utf8'))

function usage(msg) {
  process.stderr.write(`test/pets/run.mjs: ${msg}\nusage: node test/pets/run.mjs [--selection FILE] | --assets [--dest DIR]\n`)
  process.exit(2)
}
let assets = false
let dest
let selection
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--assets') assets = true
  else if (arg === '--dest' || arg === '--selection') {
    const value = argv[++i]
    if (!value) usage(`${arg} requires a value`)
    if (arg === '--dest') dest = value
    else selection = value
  } else usage(`unknown argument '${arg}'`)
}
if (assets ? selection : dest) usage(assets ? '--selection is offline only' : '--dest needs --assets')

// A registry or selection left in the caller's shell would narrow what the suites cover.
const env = { ...process.env }
delete env.CLUI_PET_REGISTRY
delete env.CLUI_PET_PACKAGE_SELECTION
if (!assets) env.CLUI_PET_PACKAGE_SELECTION = resolve(selection ?? join(repo, 'test/fixtures/pets/selection.json'))
const node = (args, cwd) => spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' }).status ?? 1

let cwd
if (assets) {
  const root = resolve(dest ?? join(repo, 'resources/pets'))
  const status = node([join(repo, 'scripts/pets-assets.mjs'), '--check', '--dest', root])
  if (status) process.exit(status)
  cwd = join(root, json('scripts/pets-assets.lock.json').installDir, 'bundle')
}

const stage = mkdtempSync(join(tmpdir(), 'clui-pets-test-'))
let status
try {
  for (const [file, { path }] of Object.entries(json('src/pet/vendor/upstream/LOCK.json').files)) cpSync(join(repo, file), join(stage, path))
  const files = [...suites.map(n => join(stage, 'integration', `${n}.test.mjs`)), join(repo, 'test/pets/activity.test.mjs'), join(repo, 'test/pets/activity-fork.test.mjs')]
  if (assets) files.push(join(repo, 'test/pets/bundle-match.test.mjs'))
  status = node(['--test', ...files], cwd ?? stage)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
process.exit(status)
