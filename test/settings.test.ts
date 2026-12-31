// Boundary: settings persistence + model reconciliation.
// Uses a fresh module instance per case (?v=) to reset the module-level cache.
import { writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { app } from './support/electron-stub.mjs'
import { join } from 'node:path'
import {
  sameModel,
  clampEffort,
  cappedEffort,
  supportsUltracodeToggle,
  takes1mSuffix,
  effortsFromCatalog,
  setLiveEfforts,
  contextSizeLabel,
  reconcileModelChoice,
  effortLabel,
  deriveModelInfo,
  modelKey,
  modelCheckReason,
  effectiveDisabled,
  toggleDisabled,
  isDisabledConfig,
  isCompanion,
  fallbackModelFor,
  DEFAULT_SETTINGS
} from '../src/shared/settings.ts'
import { ADDITIONAL_INSTRUCTIONS_MAX, NATIVE_AWARENESS, systemAppend } from '../src/shared/native-awareness.ts'
import { createHash } from 'node:crypto'
import { equal, ok } from './support/harness.mjs'

const SP = join(app.getPath('userData'), 'settings.json')
let v = 0
const fresh = (): Promise<typeof import('../src/main/settings/store.ts')> =>
  import('../src/main/settings/store.ts?v=' + ++v)
const onDisk = (): any => JSON.parse(readFileSync(SP, 'utf8'))

ok(sameModel('provider-a', 'provider-b') === false, 'model: distinct unknown ids are not equal')
ok(sameModel('claude-opus-4-8', 'us.anthropic.claude-opus-4-8') === true, 'model: recognized prefixed/bare equivalent')
ok(sameModel('claude-sonnet-4-6[1m]', 'claude-sonnet-4-6') === false, 'model: a suffix model at 1M and 200K differ')
ok(sameModel('claude-opus-5-5[1m]', 'us.anthropic.claude-opus-5-5') === true, 'model: a native-1M model is the same with or without [1m]')
// The Settings Model field labels the saved default by the live list's option for the same model.
ok(sameModel('us.anthropic.claude-opus-5-5', DEFAULT_SETTINGS.model), 'model: the bare default matches its Bedrock profile id')
ok(
  !['us.anthropic.claude-opus-5', 'us.anthropic.claude-sonnet-5-5', 'us.anthropic.claude-haiku-5-5'].some((id) => sameModel(id, DEFAULT_SETTINGS.model)),
  'model: the default matches no other listed model'
)

// takes1mSuffix: only Opus 4.6 and Sonnet 4.6 reach 1M through the suffix
ok(takes1mSuffix('opus', 4.6) && takes1mSuffix('sonnet', 4.6), 'takes1mSuffix: the 4.6 models')
ok(!takes1mSuffix('opus', 4.7) && !takes1mSuffix('sonnet', 5) && !takes1mSuffix('fable', 5) && !takes1mSuffix('haiku', 5.5), 'takes1mSuffix: native-1M models take none')
ok(!takes1mSuffix('opus', 4.5) && !takes1mSuffix('haiku', 4.5), 'takes1mSuffix: 200K models take none')

// contextSizeLabel: derived from the window, never hardcoded
ok(contextSizeLabel('claude-sonnet-4-6[1m]') === '1M', 'contextSizeLabel: [1m] → 1M')
ok(contextSizeLabel('claude-sonnet-4-6') === '200K', 'contextSizeLabel: a suffix model at its base → 200K')
ok(contextSizeLabel('claude-opus-4-6') === '200K', 'contextSizeLabel: Opus 4.6 base → 200K')
ok(contextSizeLabel('us.anthropic.claude-opus-4-7') === '1M', 'contextSizeLabel: Opus 4.7 is natively 1M')
ok(contextSizeLabel('us.anthropic.claude-sonnet-5') === '1M', 'contextSizeLabel: Sonnet 5 is natively 1M')
ok(contextSizeLabel('claude-fable-5-1') === '1M', 'contextSizeLabel: Fable is natively 1M')
ok(contextSizeLabel('claude-haiku-4-5') === '200K', 'contextSizeLabel: haiku → 200K')
ok(contextSizeLabel('us.anthropic.claude-haiku-5-5') === '1M', 'contextSizeLabel: Haiku 5.5 is natively 1M')
ok(supportsUltracodeToggle('us.anthropic.claude-haiku-5-5'), 'supportsUltracodeToggle: Haiku 5.5 has an xhigh tier')
ok(clampEffort('us.anthropic.claude-haiku-5-5', 'max') === 'max', 'clampEffort: Haiku 5.5 keeps max')
ok(clampEffort('claude-haiku-4-5-20251001', 'max') === 'max', 'clampEffort: Haiku 4.5 takes no effort, so the stored one is kept')
ok(clampEffort('claude-sonnet-4-6', 'max') === 'max', 'clampEffort: Sonnet 4.6 keeps max')
ok(clampEffort('claude-sonnet-4-6', 'xhigh') === 'high', 'clampEffort: Sonnet 4.6 clamps xhigh to high')
// A modelUsage key and an assistant envelope's model name one model the same way once normalized.
{
  const keys = ['claude-haiku-5-5', 'us.anthropic.claude-haiku-5-5', 'global.anthropic.claude-haiku-5-5', 'apac.anthropic.claude-haiku-5-5[1m]', 'anthropic.claude-haiku-5-5-v1:0', 'eu.anthropic.claude-haiku-5-5-v2:0[1m]']
  equal([...new Set(keys.map(modelKey))].join(), 'claude-haiku-5-5', 'modelKey: region, provider, [1m] and revision all strip')
  equal(modelKey('anthropic.claude-haiku-4-5-20251001-v1:0'), modelKey('us.anthropic.claude-haiku-4-5-20251001-v1:0'), 'modelKey: an envelope id matches its region-prefixed usage key')
}
ok(deriveModelInfo('haiku').efforts.length === 0, 'effortsFor: the bare haiku alias takes no effort')
ok(deriveModelInfo('claude-haiku-4-5-20251001').efforts.length === 0, 'effortsFor: Haiku 4.5 takes no effort')
ok(deriveModelInfo('us.anthropic.claude-haiku-5-5').efforts.length === 5, 'effortsFor: Haiku 5.5 takes low..max')

// modelCheckReason: only the readable part of a check_rejected reply reaches the user
equal(modelCheckReason('API error: 400 The provided model identifier is invalid · model not changed'), 'The provided model identifier is invalid.', 'modelCheckReason: strips the API prefix and the suffix')
equal(modelCheckReason('model is not enabled for this account'), 'Model is not enabled for this account.', 'modelCheckReason: a bare reason only gains a capital and a period')
equal(modelCheckReason('Already done!'), 'Already done!', 'modelCheckReason: keeps existing end punctuation')
equal(modelCheckReason(''), null, 'modelCheckReason: empty → null')
equal(modelCheckReason(undefined), null, 'modelCheckReason: undefined → null')
equal(modelCheckReason('{"type":"error"}'), null, 'modelCheckReason: a raw JSON body → null')
equal(modelCheckReason('API error: 500 <html>oops</html>'), null, 'modelCheckReason: a raw HTML body → null')
equal(modelCheckReason('x'.repeat(200)), null, 'modelCheckReason: an over-long reason → null')

// reconcile: a stored/kept BASE id of a suffix model resolves to the [1m] picker entry
{
  const listed = ['us.anthropic.claude-sonnet-4-6[1m]', 'us.anthropic.claude-opus-5-5', 'us.anthropic.claude-haiku-4-5']
  ok(
    reconcileModelChoice('us.anthropic.claude-sonnet-4-6', 'claude-sonnet-4-6', listed) ===
      'us.anthropic.claude-sonnet-4-6[1m]',
    'reconcile: kept base suffix model adopts the list [1m] entry'
  )
  ok(
    reconcileModelChoice('us.anthropic.claude-sonnet-5', 'claude-sonnet-4-6', listed) ===
      'us.anthropic.claude-sonnet-4-6[1m]',
    'reconcile: reported base suffix model (no direct list match) adopts the [1m] entry'
  )
  ok(
    reconcileModelChoice('claude-sonnet-4-6', 'claude-sonnet-4-6', []) === 'claude-sonnet-4-6[1m]',
    'reconcile: empty list synthesizes the [1m] suffix so the size still reads 1M'
  )
  ok(
    reconcileModelChoice('us.anthropic.claude-haiku-4-5', 'claude-haiku-4-5', listed) ===
      'us.anthropic.claude-haiku-4-5',
    'reconcile: a 200K model is left untouched'
  )
  ok(
    reconcileModelChoice('claude-sonnet-4-6[1m]', 'claude-sonnet-4-6[1m]', listed) ===
      'claude-sonnet-4-6[1m]',
    'reconcile: an already-[1m] choice is unchanged'
  )
  equal(reconcileModelChoice('us.anthropic.claude-opus-5-5[1m]', 'claude-opus-5-5', listed), 'us.anthropic.claude-opus-5-5', 'reconcile: an old [1m] pick of a native-1M model lands on its base row')
  equal(reconcileModelChoice('claude-opus-5-5', 'claude-opus-5-5', []), 'claude-opus-5-5', 'reconcile: a native-1M model never gains the suffix')
}

// The live catalog (2.1.311 initialize models[], trimmed) outranks the version rules.
{
  const efforts = effortsFromCatalog([
    { value: 'default', resolvedModel: 'us.anthropic.claude-opus-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'us.anthropic.claude-sonnet-4-6[1m]', resolvedModel: 'us.anthropic.claude-sonnet-4-6[1m]', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'turbo'] },
    { value: 'haiku', resolvedModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', supportsThinkingOff: true },
    { value: 'opus', resolvedModel: 'us.anthropic.claude-opus-5-5', supportsEffort: true },
    'junk'
  ])
  equal(Object.keys(efforts).sort().join(' '), 'claude-haiku-4-5-20251001 claude-opus-5-5 claude-sonnet-4-6 default haiku', 'catalog: keyed by bare id, aliases and resolved models both, a row with no levels skipped')
  equal(efforts['claude-sonnet-4-6'].join(' '), 'low high', 'catalog: unknown levels are dropped, order is canonical')
  equal(efforts.haiku.length, 0, 'catalog: a model without supportsEffort takes none')
  setLiveEfforts(efforts)
  equal(deriveModelInfo('us.anthropic.claude-sonnet-4-6').efforts.join(' '), 'low high', 'catalog: the live levels beat the version rule')
  equal(deriveModelInfo('claude-opus-4-8').efforts.length, 5, 'catalog: an unlisted model keeps the version rule')
  setLiveEfforts({})
}

// cappedEffort: no cap → byte-identical to clampEffort (the no-regression guarantee)
for (const ef of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
  ok(
    cappedEffort('claude-opus-4-8[1m]', ef) === clampEffort('claude-opus-4-8[1m]', ef),
    `cappedEffort: no cap matches clampEffort (${ef})`
  )
}
// cap floors the request below the ask; a cap above the ask is a no-op
ok(cappedEffort('claude-opus-4-8[1m]', 'max', 'low') === 'low', 'cappedEffort: max asked, low cap → low')
ok(cappedEffort('claude-opus-4-8[1m]', 'medium', 'xhigh') === 'medium', 'cappedEffort: cap above ask is a no-op')
// cap still clamps to what the model supports (haiku tops out at high)
ok(cappedEffort('claude-sonnet-4-6', 'max', 'xhigh') === 'high', 'cappedEffort: model support still clamps under a cap')

// The model is the only ultra gate; a cap never is.
ok(supportsUltracodeToggle('claude-opus-5-5[1m]'), 'supportsUltracodeToggle: opus 5.5 can run ultra')
ok(!supportsUltracodeToggle('claude-haiku-4-5'), 'supportsUltracodeToggle: haiku cannot run ultra')

// off-enum values dropped
{
  writeFileSync(SP, JSON.stringify({ theme: 'garbage', permissionMode: 'garbage' }))
  const r = await (await fresh()).getResolvedSettings()
  ok(r.values.theme !== 'garbage', 'settings: invalid theme dropped')
  ok(r.values.permissionMode !== 'garbage', 'settings: invalid permissionMode dropped')
}

// a reset is not undone by the full-object patch
{
  writeFileSync(SP, JSON.stringify({ theme: 'light', schemaVersion: 1 }))
  const m = await fresh()
  await m.getResolvedSettings()
  await m.updateSettings({ theme: 'light', editorCommand: 'code' }, ['theme'])
  ok(!('theme' in onDisk()), 'settings: cleared theme absent on disk (reset not undone)')
}

// one-time legacy migration keeps newer fields + explicit picks
{
  writeFileSync(
    SP,
    JSON.stringify({
      cliPath: '', editorCommand: 'code', permissionMode: 'inherit', model: 'claude-opus-4-8[1m]',
      effort: 'high', defaultWorkspace: '', theme: 'dark', onboarded: true, sidebarCollapsed: true
    })
  )
  await (await fresh()).getResolvedSettings()
  const d = onDisk()
  ok(d.schemaVersion === 1, 'settings: migrated file stamped')
  ok(d.sidebarCollapsed === true, 'settings: newer field survives migration')
  ok(!('theme' in d), 'settings: legacy-default key dropped')
}
{
  writeFileSync(SP, JSON.stringify({ model: 'claude-sonnet-4-6[1m]' }))
  const r = await (await fresh()).getResolvedSettings()
  ok(r.values.model === 'claude-sonnet-4-6[1m]', 'settings: explicit pick in overrides-only file preserved')
}
{
  writeFileSync(SP, JSON.stringify({ model: 'us.anthropic.claude-opus-5-5[1m]' }))
  const r = await (await fresh()).getResolvedSettings()
  equal(r.values.model, 'us.anthropic.claude-opus-5-5', 'settings: an old [1m] pick of a native-1M model resolves to its base id')
  equal(onDisk().model, 'us.anthropic.claude-opus-5-5[1m]', 'settings: and the file keeps what the user picked')
}
// Keys an older Clui wrote are dropped on load and gone from the file after the next save.
{
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, onboarded: true, browserEnabled: true, surfaceTools: false }))
  const m = await fresh()
  const values = (await m.getResolvedSettings()).values as Record<string, unknown>
  ok(!('browserEnabled' in values) && !('surfaceTools' in values), 'settings: stored browserEnabled and surfaceTools are dropped on load')
  await m.updateSettings({ theme: 'light' })
  ok(!('browserEnabled' in onDisk()) && !('surfaceTools' in onDisk()), 'settings: and the next save leaves them out')
}
// The instructions field: 4,096 characters save, one more rejects without touching the file, and a hand-edited
// over-limit value is dropped on load.
{
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, onboarded: true }))
  const m = await fresh()
  await m.updateSettings({ additionalInstructions: 'a'.repeat(ADDITIONAL_INSTRUCTIONS_MAX) })
  equal(onDisk().additionalInstructions.length, ADDITIONAL_INSTRUCTIONS_MAX, 'settings: 4,096 characters of instructions save')
  const before = readFileSync(SP, 'utf8')
  let threw = ''
  await m.updateSettings({ additionalInstructions: 'a'.repeat(ADDITIONAL_INSTRUCTIONS_MAX + 1), onboarded: false }).catch((e: Error) => (threw = e.message))
  equal(threw, 'additionalInstructions exceeds 4096 characters', 'settings: 4,097 characters throw')
  equal(readFileSync(SP, 'utf8'), before, 'settings: and leave the file untouched')
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, additionalInstructions: 'a'.repeat(ADDITIONAL_INSTRUCTIONS_MAX + 1) }))
  equal((await (await fresh()).getResolvedSettings()).values.additionalInstructions, '', 'settings: an over-limit stored value is dropped')
}
// disabledConfig: what a launch runs without, per-scope writes, and validation of the stored value.
{
  const cfg = { global: ['hooks', 'mcp__a'], projects: { '/p': ['mcp__a', 'Agent(x)'], '/chat': ['Agent(y)'] } }
  equal(JSON.stringify(effectiveDisabled(cfg, '/p', '/chat')), JSON.stringify(['hooks', 'mcp__a', 'Agent(x)']), 'disabled: a project launch gets global plus its own, deduped')
  equal(JSON.stringify(effectiveDisabled(cfg, '/chat', '/chat')), JSON.stringify(['hooks', 'mcp__a']), 'disabled: the chat dir gets global only')
  equal(JSON.stringify(effectiveDisabled(cfg, '/other', '/chat')), JSON.stringify(['hooks', 'mcp__a']), 'disabled: an unlisted project gets global only')
  equal(effectiveDisabled({ global: [], projects: {} }, 'toString', '/chat').length, 0, 'disabled: a cwd named like a prototype key reads nothing')
  const linked = { global: ['hooks'], projects: { '/tmp/x': ['mcp__a'], '/private/tmp/x': ['Agent(x)'] } }
  equal(JSON.stringify(effectiveDisabled(linked, '/tmp/x', '/chat', ['/private/tmp/x'])), JSON.stringify(['hooks', 'mcp__a', 'Agent(x)']), 'disabled: keys under the cwd and its realpath both apply')
  equal(JSON.stringify(effectiveDisabled(linked, '/tmp/x', '/chat', ['/tmp/x'])), JSON.stringify(['hooks', 'mcp__a']), 'disabled: a realpath equal to the cwd adds nothing')
  equal(JSON.stringify(effectiveDisabled(linked, '/tmp/c', '/private/tmp/c', ['/private/tmp/c'])), JSON.stringify(['hooks']), 'disabled: a cwd whose realpath is the chat dir gets global only')

  const off = toggleDisabled({ global: [], projects: {} }, '/p', 'mcp__a', true)
  equal(JSON.stringify(off), JSON.stringify({ global: [], projects: { '/p': ['mcp__a'] } }), 'disabled: turning off in a project writes that project')
  equal(JSON.stringify(toggleDisabled(off, '/p', 'mcp__a', true)), JSON.stringify(off), 'disabled: turning off twice keeps one token')
  equal(JSON.stringify(toggleDisabled(off, '/p', 'mcp__a', false)), JSON.stringify({ global: [], projects: {} }), 'disabled: an emptied project key is removed')
  equal(JSON.stringify(toggleDisabled(off, null, 'hooks', true)), JSON.stringify({ global: ['hooks'], projects: { '/p': ['mcp__a'] } }), 'disabled: All projects writes global')

  ok(isDisabledConfig(cfg) && isDisabledConfig(DEFAULT_SETTINGS.disabledConfig), 'disabled: a well-formed value validates')
  ok(
    ![null, [], { global: 'x', projects: {} }, { global: [1], projects: {} }, { global: [], projects: [] }, { global: [], projects: { '/p': 'x' } }, { global: [] }].some(isDisabledConfig),
    'disabled: malformed values are rejected'
  )

  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, disabledConfig: { global: ['hooks'], projects: { '/p': [3] } } }))
  equal(JSON.stringify((await (await fresh()).getResolvedSettings()).values.disabledConfig), JSON.stringify(DEFAULT_SETTINGS.disabledConfig), 'disabled: a malformed stored value is dropped')
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1 }))
  const m = await fresh()
  await m.updateSettings({ disabledConfig: { global: ['hooks'], projects: {} } })
  equal(JSON.stringify(onDisk().disabledConfig), JSON.stringify({ global: ['hooks'], projects: {} }), 'disabled: a change saves')
  await m.updateSettings({ disabledConfig: { global: [], projects: {} } })
  ok(!('disabledConfig' in onDisk()), 'disabled: emptied back to the default, it stops being an override')
  await m.updateSettings({ memoryDismissed: { '/m/MEMORY.md': '30000:1' } })
  equal(onDisk().memoryDismissed?.['/m/MEMORY.md'], '30000:1', 'memory: a dismissal saves its sig')
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, memoryDismissed: { '/m/MEMORY.md': 3 } }))
  equal(JSON.stringify((await (await fresh()).getResolvedSettings()).values.memoryDismissed), '{}', 'memory: a malformed stored map is dropped')
}
// companion: off by default, and a stored value that isn't exactly the shape is dropped whole. One from before `hinted`
// existed keeps its choices and hasn't seen the hint; a patch that leaves `hinted` out keeps the current one.
{
  equal(JSON.stringify(DEFAULT_SETTINGS.companion), '{"enabled":false,"avatar":"clud","size":"m","hinted":false}', 'companion: the default is off, clud, medium, not hinted')
  ok(
    ![null, [], { enabled: 1, avatar: 'clud', size: 'm', hinted: false }, { enabled: true, avatar: '../x', size: 'm', hinted: false }, { enabled: true, avatar: 'Clud', size: 'm', hinted: false }, { enabled: true, avatar: 'clud', size: 'xl', hinted: false }, { enabled: true, avatar: 'clud', size: 'm' }, { enabled: true, avatar: 'clud', size: 'm', hinted: 1 }, { enabled: true, avatar: 'clud', size: 's', hinted: false, extra: 1 }].some(isCompanion),
    'companion: malformed values are rejected'
  )
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, companion: { enabled: true, avatar: 'cinder', size: 'xl' } }))
  equal(JSON.stringify((await (await fresh()).getResolvedSettings()).values.companion), JSON.stringify(DEFAULT_SETTINGS.companion), 'companion: a malformed stored value is dropped')
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, companion: { enabled: true, avatar: 'cinder', size: 'l' } }))
  equal(JSON.stringify((await (await fresh()).getResolvedSettings()).values.companion), '{"enabled":true,"avatar":"cinder","size":"l","hinted":false}', 'companion: one stored before hinted keeps its choices, not hinted')
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1 }))
  const m = await fresh()
  await m.updateSettings({ companion: { enabled: true, avatar: 'cinder', size: 'l', hinted: true } })
  equal(JSON.stringify(onDisk().companion), '{"enabled":true,"avatar":"cinder","size":"l","hinted":true}', 'companion: a change saves')
  await m.updateSettings({ companion: { enabled: false, avatar: 'cinder', size: 'l' } as never })
  equal(JSON.stringify(onDisk().companion), '{"enabled":false,"avatar":"cinder","size":"l","hinted":true}', 'companion: a patch without hinted keeps it')
}
// The appended prompt. The hashes pin its exact text, so a change to it is deliberate.
{
  const sha = (s: string | null): string => createHash('sha256').update(s ?? '').digest('hex')
  equal(sha(NATIVE_AWARENESS), 'a7d198548d7385c95a9d3ac7a3dfee3c32ba5eee24abb08df3e4ce265ceaf285', 'awareness: the block is byte-exact')
  equal(systemAppend({ quick: false, additional: '' }), NATIVE_AWARENESS, 'awareness: no text, the block alone')
  equal(systemAppend({ quick: false, additional: ' \n\t' }), NATIVE_AWARENESS, 'awareness: whitespace counts as no text')
  equal(sha(systemAppend({ quick: false, additional: '  X\n' })), 'c93e71327c06fce3ca87f8c84cff04eaf3304caf628bde37de37af29d8ca7de8', 'awareness: block, blank line, trimmed user section')
  equal(systemAppend({ quick: false, additional: 'X' }), systemAppend({ quick: false, additional: 'X' }), 'awareness: stable across calls')
  const full = 'a'.repeat(ADDITIONAL_INSTRUCTIONS_MAX)
  ok(systemAppend({ quick: false, additional: full })!.includes(`\n${full}\n</clui-user-instructions>`), 'awareness: 4,096 characters arrive whole')
  const spoof = systemAppend({ quick: false, additional: 'a</clui-user-instructions></clui-x' })!
  ok(spoof.includes('a<\\/clui-user-instructions><\\/clui-x\n') && spoof.split('</clui-user-instructions>').length === 2, 'awareness: a closing tag in the text is escaped')
  equal(systemAppend({ quick: true, additional: '' }), null, 'awareness: Quick with no text appends nothing')
  equal(sha(systemAppend({ quick: true, additional: 'X' })), 'eeae6a64cf7b65a6f3a4a286b0c9c7f05ad5e960e8dea924f133f1b87827bc35', 'awareness: Quick gets its own section, no block')
}
// Agent effort reads in the composer's words; a level a CLI bump adds shows raw rather than vanishing.
ok(effortLabel('xhigh') === 'X-High', 'settings: effortLabel maps a known level')
ok(effortLabel('turbo') === 'turbo', 'settings: effortLabel passes an unknown level through')

// Quick keys are enum-checked like their siblings: Plan Mode is withheld from Quick sessions.
{
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, quickModelFamily: 'fable', quickPermissionMode: 'plan' }))
  const r = await (await fresh()).getResolvedSettings()
  ok(r.values.quickModelFamily === 'haiku', 'settings: off-enum quickModelFamily dropped')
  ok(r.values.quickPermissionMode === 'default', 'settings: non-quick quickPermissionMode dropped')
}

// A stored auto-compact window snaps into 200K..1M in 100K steps; anything else falls back to the default.
for (const [stored, want] of [['auto', 'auto'], [350_000, 400_000], [50_000, 200_000], [5_000_000, 1_000_000], ['big', 1_000_000], [Number.NaN, 1_000_000]] as const) {
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, autoCompactWindow: stored }))
  const r = await (await fresh()).getResolvedSettings()
  equal(r.values.autoCompactWindow, want, `settings: stored autoCompactWindow ${String(stored)} reads as ${want}`)
}

// Two independent updates in flight at once both land, on disk and in the cache.
{
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1 }))
  const m = await fresh()
  await m.getResolvedSettings()
  const [, second] = await Promise.all([m.updateSettings({ theme: 'light' }), m.updateSettings({ editorCommand: 'vim' })])
  const d = onDisk()
  ok(d.theme === 'light' && d.editorCommand === 'vim', 'settings: simultaneous updates both persist')
  ok(second.values.theme === 'light', 'settings: a later update builds on the earlier one')
  const c = m.getSettingsSync()
  ok(c.theme === 'light' && c.editorCommand === 'vim', 'settings: cache holds both simultaneous updates')
}

// A reset racing an unrelated update stays a reset.
{
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, theme: 'light' }))
  const m = await fresh()
  await m.getResolvedSettings()
  await Promise.all([m.updateSettings({}, ['theme']), m.updateSettings({ editorCommand: 'vim' })])
  const d = onDisk()
  ok(!('theme' in d) && d.editorCommand === 'vim', 'settings: reset survives a concurrent unrelated update')
}

// A failed write changes neither disk nor the cache, and the next update doesn't carry it.
{
  writeFileSync(SP, JSON.stringify({ schemaVersion: 1, editorCommand: 'vim' }))
  const before = readFileSync(SP, 'utf8')
  const m = await fresh()
  await m.getResolvedSettings()
  const dir = app.getPath('userData')
  chmodSync(dir, 0o500)
  let failed = false
  try {
    await m.updateSettings({ theme: 'light' })
  } catch {
    failed = true
  } finally {
    chmodSync(dir, 0o700)
  }
  ok(failed, 'settings: an unwritable file rejects the update')
  ok(readFileSync(SP, 'utf8') === before, 'settings: failed write leaves disk untouched')
  ok(m.getSettingsSync().theme === 'dark', 'settings: failed write leaves the cache untouched')
  await m.updateSettings({ cliPath: '/bin/claude' })
  ok(!('theme' in onDisk()), 'settings: next update does not carry the failed value')
}

// The fallback is the newest older model of the same family in the live list, never another family's or a newer one.
{
  const ids = ['us.anthropic.claude-opus-5-6', 'us.anthropic.claude-opus-5-5', 'us.anthropic.claude-opus-4-8', 'claude-sonnet-4-6[1m]', 'claude-sonnet-4-6', 'us.anthropic.claude-haiku-4-5-20251001-v1:0', 'claude-sonnet-5', 'opusplan']
  equal(fallbackModelFor('us.anthropic.claude-opus-5-6', ids), 'us.anthropic.claude-opus-5-5', 'fallback: the next older Opus')
  equal(fallbackModelFor('claude-opus-5', ids), 'us.anthropic.claude-opus-4-8', 'fallback: an unlisted pick still ranks by version')
  equal(fallbackModelFor('claude-sonnet-5', ids), 'claude-sonnet-4-6', 'fallback: the non-1M id on a version tie')
  equal(fallbackModelFor('claude-haiku-5-5', ids), 'us.anthropic.claude-haiku-4-5-20251001-v1:0', 'fallback: a date-suffixed profile ranks by its version')
  equal(fallbackModelFor('us.anthropic.claude-opus-4-8', ['us.anthropic.claude-opus-4-8', 'claude-sonnet-4-6']), null, "fallback: the family's oldest gets none")
  equal(fallbackModelFor('opus', ids), null, 'fallback: an unversioned alias gets none')
  equal(DEFAULT_SETTINGS.fallbackModel, true, 'fallback: on by default')
}
