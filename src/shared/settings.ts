/**
 * User-configurable app settings. Persisted by the main process to
 * `<userData>/settings.json`. All fields optional; sensible defaults applied.
 */
export interface CluiSettings {
  /** Explicit path to the `claude` binary (overrides auto-detection). */
  cliPath: string
  /** Editor command for opening files/diffs (e.g. `code`, `cursor`, `subl`). */
  editorCommand: string
  /**
   * Permission mode for new sessions.
   * - 'inherit': pass NO --permission-mode; honor your ~/.claude/settings.json
   *   `permissions.defaultMode` exactly as the terminal does.
   * - 'default': interactive approve/deny dialog for every asking tool.
   * - 'acceptEdits'/'plan': the CLI's respective modes (some tools still prompt).
   * - 'bypassPermissions': auto-approve everything (no dialog).
   * In every case Clui opens the stdio permission channel, so whenever the CLI
   * decides to ask, the dialog can answer it.
   */
  permissionMode:
    | 'inherit'
    | 'dontAsk'
    | 'default'
    | 'auto'
    | 'acceptEdits'
    | 'plan'
    | 'bypassPermissions'
  /** Default model for NEW sessions (a concrete choice; no inherit). */
  model: ModelChoice
  /**
   * Default effort for NEW sessions (a concrete choice; no inherit). Effort is
   * launch-only in the CLI; changing it mid-session respawns via --resume.
   */
  effort: EffortChoice
  /** Default workspace folder to offer when starting a session. */
  defaultWorkspace: string
  /**
   * Color theme. 'system' follows the OS `prefers-color-scheme`. Applied to
   * `<html data-theme>`; the light palette re-maps only the semantic token layer
   * (see styles.css). Persisted to `<userData>/settings.json` (never ~/.claude).
   */
  theme: ThemeChoice
  /**
   * First-run flag. False until the user dismisses the first-run intro; once
   * true the intro never shows again. Independent of the CLI health check, which
   * gates on live `detectCli` regardless of this flag.
   */
  onboarded: boolean
  /**
   * Collapsed session sidebar (focus mode). When true the left column shrinks to a
   * status rail. Default false so first run and a fresh userData dir start
   * expanded. Toggled by ⌘B or the header/rail button; persisted like `onboarded`.
   */
  sidebarCollapsed: boolean
  /** Expanded sidebar width in px. Applied clamped to the live window, so a width saved on a wide
   *  monitor still fits a laptop. Persisted like `sidebarCollapsed`. */
  sidebarWidth: number
  /** Where a link Clui renders opens: a new tab in the session's own browser, or the default browser.
   *  'clui' takes effect only in a session with the browser tools; elsewhere links go to the default browser. */
  linkTarget: LinkTarget
  /** Where a file path in Claude's replies and tool cards opens: the File surface or the editor command. */
  fileLinkTarget: FileLinkTarget
  /** Send each annotated element with a small screenshot of it, besides its text and HTML. */
  annotateScreenshots: boolean
  /** HTML Claude created in the session may load scripts, styles and fonts over HTTPS. Other HTML never may. */
  artifactRemoteResources: boolean
  /** The same pages may fetch files in their own folder and connect over HTTPS, WSS and to localhost. */
  artifactNetworkRequests: boolean
  /** Browser tool bundles past observing (snapshot, tabs, navigate): screenshot, page input, and the
   *  console/network/storage readers. Read once at spawn: a running session keeps whatever it started with,
   *  because MCP servers are fixed for the life of the process. */
  browserVisual: boolean
  browserInteract: boolean
  browserDebug: boolean
  /** Offer the CLI task-tracking tools (they feed the task puck) to the model. Default off:
   *  the CLI gates them off on Opus 4.8+, so leave it to an explicit opt-in. */
  enableTaskTools: boolean
  /** Spawn sessions with the CLI's blockWritesOutsideWorkingDirectories, fencing Write/Edit/NotebookEdit
   *  to the workspace in every permission mode. Read at spawn; Quick sessions never get it. */
  blockOutsideWrites: boolean
  /** The user's standing instructions, appended to every session's system prompt, Quick included. Read at spawn;
   *  a resumed session keeps the text it first launched with, because the CLI freezes the prompt on its first
   *  request. At most ADDITIONAL_INSTRUCTIONS_MAX characters. */
  additionalInstructions: string
  /** Directory a "no directory" session spawns in. Empty resolves to ~/.clui, a dedicated,
   *  contained location so a directoryless session can't touch the whole home tree. */
  defaultChatDir: string
  /** Model family a Quick (ephemeral) session runs. Its latest live model is resolved at
   *  spawn (see latestModelInFamily), never a hardcoded id. Applies to every quick session. */
  quickModelFamily: 'opus' | 'sonnet' | 'haiku'
  /** Permission mode a Quick session launches with. 'inherit' honors ~/.claude/settings.json. */
  quickPermissionMode: CluiSettings['permissionMode']
  /** Config switched off in the Configuration panel, as CLI tokens (see DisabledConfig). Read at spawn. */
  disabledConfig: DisabledConfig
  /** Tokens the CLI lets context grow to before it auto-compacts, sent as `--settings` at spawn and resume
   *  only, since the CLI ignores a live change. 'auto' sends nothing and leaves the CLI's per-model pick. */
  autoCompactWindow: 'auto' | number
  /** Launch with `--fallback-model` set to the next older model of the chosen one's family (fallbackModelFor). Read at
   *  spawn; a session keeps that value for its model switches. */
  fallbackModel: boolean
  /** Over-limit MEMORY.md advisories the user closed, as path to the `size:mtimeMs` it had then. Any change to the
   *  file re-arms its advisory. */
  memoryDismissed: Record<string, string>
  /** The desktop pet. `avatar` is a registry id; only the installed bundle knows the roster, so an id it lacks passes
   *  here and the consumer falls back. */
  companion: Companion
}

export type CompanionSize = 's' | 'm' | 'l'
export const COMPANION_SIZES: CompanionSize[] = ['s', 'm', 'l']
/** D14's nominal sizes in CSS px; the 512-unit stage draws at nominal/256 px per unit. */
export const COMPANION_NOMINAL = { s: 84, m: 112, l: 140 } as const
export interface Companion {
  enabled: boolean
  avatar: string
  size: CompanionSize
  /** The sidebar's one-time pop-out hint is done: dismissed, or a first pop out landed. */
  hinted: boolean
}

export function isCompanion(v: unknown): v is Companion {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const { enabled, avatar, size, hinted } = v as Record<string, unknown>
  return Object.keys(v).length === 4 && typeof enabled === 'boolean' && typeof avatar === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(avatar) && (COMPANION_SIZES as unknown[]).includes(size) && typeof hinted === 'boolean'
}

/** The slider's range: 200K to 1M in 100K steps. The floor is the smallest model window, so those models always
 *  compact at their full window. */
export const AUTO_COMPACT_STEP = 100_000
export const AUTO_COMPACT_MIN = 2 * AUTO_COMPACT_STEP
export const AUTO_COMPACT_MAX = 10 * AUTO_COMPACT_STEP

export function isAutoCompactWindow(v: unknown): v is CluiSettings['autoCompactWindow'] {
  return v === 'auto' || (typeof v === 'number' && Number.isInteger(v / AUTO_COMPACT_STEP) && v >= AUTO_COMPACT_MIN && v <= AUTO_COMPACT_MAX)
}

/** A stored window snapped to the slider's range, or undefined to drop it. */
export function sanitizeAutoCompactWindow(v: unknown): CluiSettings['autoCompactWindow'] | undefined {
  if (v === 'auto') return v
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  return Math.min(AUTO_COMPACT_MAX, Math.max(AUTO_COMPACT_MIN, Math.round(v / AUTO_COMPACT_STEP) * AUTO_COMPACT_STEP))
}

/** The auto-compact window the CLI reports for a session: a token figure, or 'full' for the model's whole window. */
export type CompactWindow = number | 'full'

/** The probe's answer. `fromSettings` marks a window the user pinned in their Claude Code settings, not the CLI's own pick. */
export interface CompactProbe {
  window: CompactWindow
  fromSettings: boolean
}

/**
 * Agents, MCP servers and hooks switched off, as literal launch tokens: `mcp__<server>` and
 * `Agent(<name>)` go to `--disallowedTools`, `hooks` becomes `disableAllHooks` in `--settings`.
 * `projects` is keyed by cwd and never holds an empty list.
 */
export interface DisabledConfig {
  global: string[]
  projects: Record<string, string[]>
}

export const HOOKS_TOKEN = 'hooks'
export const mcpToken = (server: string): string => `mcp__${server}`
export const agentToken = (name: string): string => `Agent(${name})`

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

export function isDisabledConfig(v: unknown): v is DisabledConfig {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const { global, projects } = v as Record<string, unknown>
  if (!isStringList(global) || !projects || typeof projects !== 'object' || Array.isArray(projects)) return false
  return Object.values(projects).every(isStringList)
}

/** What a session launched in `cwd` runs without. `aliases` are other spellings of the same folder (/tmp/x is
 *  /private/tmp/x), whose project keys apply too. The chat dir means "no project", so it gets the global list only. */
export function effectiveDisabled(cfg: DisabledConfig, cwd: string, chatDir: string, aliases: string[] = []): string[] {
  const dirs = [cwd, ...aliases]
  if (dirs.includes(chatDir)) return [...new Set(cfg.global)]
  return [...new Set([...cfg.global, ...dirs.flatMap((d) => (Object.hasOwn(cfg.projects, d) ? cfg.projects[d] : []))])]
}

/** Turn `token` off or on in one scope: null is global, else a project cwd. */
export function toggleDisabled(cfg: DisabledConfig, scope: string | null, token: string, off: boolean): DisabledConfig {
  const flip = (list: string[]): string[] => (off ? [...new Set([...list, token])] : list.filter((t) => t !== token))
  if (scope === null) return { ...cfg, global: flip(cfg.global) }
  const list = flip(Object.hasOwn(cfg.projects, scope) ? cfg.projects[scope] : [])
  const { [scope]: _, ...rest } = cfg.projects
  return { ...cfg, projects: list.length ? { ...rest, [scope]: list } : rest }
}

/** A settings key (used by the per-field reset affordance). */
export type SettingsKey = keyof CluiSettings

/**
 * Where a resolved setting came from. `override` = the user set it in Clui's own
 * settings.json; `cli` = inherited from ~/.claude/settings.json (model/effort only);
 * `default` = the bundled constant. Absence of an override is what makes a per-field
 * reset possible, so this is exact, never best-effort.
 */
export type SettingsSource = 'override' | 'cli' | 'default'

/** Resolved values plus per-key provenance. Returned by `getSettings`. */
export interface ResolvedSettings {
  /** Always-concrete values; every existing consumer reads these. */
  values: CluiSettings
  sources: Record<SettingsKey, SettingsSource>
}

/** Color theme choices. 'system' tracks the OS `prefers-color-scheme`. */
export type ThemeChoice = 'dark' | 'light' | 'system'

export const THEME_CHOICES: ThemeChoice[] = ['dark', 'light', 'system']

export type LinkTarget = 'clui' | 'system'
export const LINK_TARGETS: LinkTarget[] = ['clui', 'system']
export type FileLinkTarget = 'clui' | 'editor'
export const FILE_LINK_TARGETS: FileLinkTarget[] = ['clui', 'editor']

/** How an editor command takes a line: VS Code's family wants `-g path:line:col`, Sublime and Zed a bare
 *  `path:line:col`. Null for any other editor, which gets the file alone. */
export function editorLineStyle(cmd: string): 'goto' | 'suffix' | null {
  const bin = (cmd.trim().split(/\s+/)[0] ?? '').split('/').pop()
  if (bin === 'code' || bin === 'cursor' || bin === 'code-insiders' || bin === 'windsurf') return 'goto'
  return bin === 'subl' || bin === 'zed' ? 'suffix' : null
}

export const THEME_LABELS: Record<ThemeChoice, string> = {
  dark: 'Dark',
  light: 'Light',
  system: 'System'
}

/**
 * A model "choice" is the actual `--model` value (id or alias), so the list is
 * derived from whatever Bedrock returns, never a fixed hardcoded union. Labels
 * and effort capabilities are derived from the id (see deriveModelInfo).
 */
export type ModelChoice = string

/** Effort choices (CLI: low/medium/high/xhigh/max). No inherit. Ultracode is a
 *  separate per-session toggle for workflow orchestration that runs at the stored
 *  effort; see `setUltracode` in the store. */
export type EffortChoice = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export const EFFORT_CHOICES: EffortChoice[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** Narrow an arbitrary value (a hand-edited config field) to an effort level. */
export function isEffortChoice(v: unknown): v is EffortChoice {
  return typeof v === 'string' && (EFFORT_CHOICES as string[]).includes(v)
}

export const EFFORT_LABELS: Record<EffortChoice, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'X-High',
  max: 'Max'
}

/** A level the labels don't know (a CLI bump added one) shows as the raw word. */
export function effortLabel(v: string): string {
  return isEffortChoice(v) ? EFFORT_LABELS[v] : v
}

/** True if this model can run ultracode. The CLI offers it only on models with an
 *  xhigh tier, so that tier is the gate, though ultra runs at the stored effort. */
export function supportsUltracodeToggle(id: string): boolean {
  return effortsFor(id).includes('xhigh')
}

/** Parsed shape of a model id. */
export interface ModelInfo {
  /** The exact `--model` value (id or alias). */
  id: string
  /** Friendly label, e.g. "Opus 4.8 (1M)". */
  label: string
  /** Effort levels this model supports (derived from family + version). */
  efforts: EffortChoice[]
  /** Family + numeric version, derived from the id, used to GROUP the live list
      in the picker (never to filter or hardcode which models exist). */
  family: 'opus' | 'sonnet' | 'haiku' | 'fable' | 'unknown'
  version: number
}

/**
 * Base model ids for when no live list has landed: the CLI couldn't be asked for its catalog and
 * Bedrock (if configured) couldn't be queried. Base ids only: `withVariants` synthesizes the [1m]
 * twins on the Bedrock and fallback paths, so the 1M rule lives in one place. Each entry
 * must be a working `--model` value on Bedrock as written, so a model Bedrock lists only
 * date-suffixed (Haiku 4.5) stays out. Re-check against `aws bedrock list-inference-profiles`
 * when a new family ships.
 */
export const FALLBACK_MODEL_IDS: string[] = [
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-opus-4-6',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-haiku-5-5'
]

// A model id is never shortened for use: only the full Bedrock profile id, a suffix-free
// id, or a short alias ('haiku') is a valid `--model` value. Stripping the prefix off a
// date-suffixed profile yields 'claude-haiku-4-5', which the API rejects. `labelFor`
// parses the full id for display.

/**
 * Parse family + numeric version + 1M flag out of a model id, across every provider's id
 * shape: Bedrock's `us.anthropic.claude-opus-5`, Vertex's `claude-sonnet-4-5@20250929`,
 * Foundry's bare `claude-sonnet-4-6`, Mantle's `anthropic.claude-opus-5`, and the bare
 * aliases (`opus`, `haiku`) the CLI uses on first-party providers. Matching is by substring
 * so an unfamiliar prefix or suffix still parses.
 *
 * An alias carries no version, and it is NOT assumed to be the newest: the CLI's own table
 * maps `sonnet` to Sonnet 4.5 on Bedrock while Sonnet 5 exists. `versioned` reports the
 * absence so the gates below can decline to downgrade a model they can't identify.
 */
function parseModelId(id: string): {
  family: 'opus' | 'sonnet' | 'haiku' | 'fable' | 'unknown'
  version: number
  is1m: boolean
  versioned: boolean
} {
  const s = id.toLowerCase()
  const family = s.includes('opus')
    ? 'opus'
    : s.includes('sonnet')
      ? 'sonnet'
      : s.includes('haiku')
        ? 'haiku'
        : s.includes('fable')
          ? 'fable'
          : 'unknown'
  // "opus-4-8" → 4.8, "sonnet-5" → 5, "3-5-sonnet" → 3.5 (the pre-4 families put the
  // version BEFORE the name). The minor part is a single digit on purpose: profile ids
  // carry a date next ("sonnet-4-20250514"), and a greedy \d+ read that as 2025051.4.
  const after = s.match(/(?:opus|sonnet|haiku|fable)-(\d+)(?:-(\d)(?!\d))?/)
  const before = s.match(/(\d+)-(\d)-(?:opus|sonnet|haiku|fable)/)
  const m = after ?? before
  const version = m ? Number(m[1]) + (m[2] ? Number(m[2]) / 10 : 0) : 0
  return { family, version, is1m: /\[1m\]/.test(s) || native1m(family, version), versioned: version > 0 }
}

/** Effort levels by model key from the CLI's initialize `models[]`. That list comes from the CLI's model catalog,
 *  which refreshes without a CLI release, so it outranks the version rules in effortsFor. */
let liveEfforts: Record<string, EffortChoice[]> = {}

/** A model id with its window suffix, provider prefix and Bedrock `-v1:0` revision stripped. */
export const modelKey = (id: string): string =>
  id.toLowerCase().replace(/\[1m\]$/, '').replace(/^(?:[a-z0-9-]+\.)*anthropic\./, '').replace(/-v\d+:\d+$/, '')

/** The effort levels each model in an initialize response's `models[]` takes. An alias also keys its resolved
 *  model, unless the list names that model itself. */
export function effortsFromCatalog(models: unknown): Record<string, EffortChoice[]> {
  const out: Record<string, EffortChoice[]> = {}
  if (!Array.isArray(models)) return out
  const rows = models.flatMap((m) => {
    if (!m || typeof m !== 'object') return []
    const { value, resolvedModel, supportsEffort, supportedEffortLevels: levels } = m as Record<string, unknown>
    if (typeof value !== 'string') return []
    if (supportsEffort === true && !Array.isArray(levels)) return []
    const efforts = supportsEffort === true ? EFFORT_CHOICES.filter((e) => (levels as unknown[]).includes(e)) : []
    return [{ ids: typeof resolvedModel === 'string' ? [value, resolvedModel] : [value], efforts }]
  })
  for (const pass of [0, 1]) for (const { ids, efforts } of rows) if (ids[pass]) out[modelKey(ids[pass])] ??= efforts
  return out
}

/**
 * The picker ids in an initialize response's `models[]`, in list order. An alias row becomes the model it
 * resolves to, since a session started on an alias reports that model anyway; a resolution that carries no
 * version (an alias resolving to an alias) keeps the row's own value. `[1m]` rows stay distinct from their
 * base model and none is synthesized: off Bedrock the suffix's validity is unverified.
 */
export function catalogIds(models: unknown): string[] {
  if (!Array.isArray(models)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of models) {
    if (!m || typeof m !== 'object') continue
    const { value, resolvedModel } = m as Record<string, unknown>
    if (typeof value !== 'string' || !value || value === 'default') continue
    const id = typeof resolvedModel === 'string' && parseModelId(resolvedModel).versioned ? resolvedModel : value
    const key = modelKey(id) + (/\[1m\]$/i.test(id) ? '[1m]' : '')
    if (key.startsWith('claude-3-') || seen.has(key)) continue
    seen.add(key)
    out.push(id)
  }
  return out
}

export function setLiveEfforts(efforts: Record<string, EffortChoice[]>): void {
  liveEfforts = efforts
}

/**
 * Which effort levels a model supports, derived from the CLI's verified gates
 * (binary strings "Fable 5, Opus 4.7+, Sonnet 5" for xhigh and "…Opus 4.6+,
 * Sonnet 4.6+" for max). Version-based so future models qualify automatically.
 * Empty means the model takes no effort level at all.
 */
function effortsFor(id: string): EffortChoice[] {
  const live = liveEfforts[modelKey(id)]
  if (live) return live
  const { family, version, versioned } = parseModelId(id)
  const base: EffortChoice[] = ['low', 'medium', 'high']
  let max = false
  let xhigh = false
  // An unversioned alias can't be gated by version, and capping it at `high` would strip
  // xhigh/max from what is usually the newest model in its family. Offer the full range and
  // let the CLI reject a level it doesn't support, since a visible error beats a silent
  // downgrade. The bare `haiku` alias resolves to Haiku 4.5, which the CLI's initialize
  // `models[]` lists with no effort support (2.1.310).
  if (!versioned) {
    if (family === 'opus' || family === 'sonnet' || family === 'fable') return [...base, 'xhigh', 'max']
    return family === 'haiku' ? [] : base
  }
  if (family === 'opus') {
    max = version >= 4.6
    xhigh = version >= 4.7
  } else if (family === 'sonnet') {
    max = version >= 4.6
    xhigh = version >= 5
  } else if (family === 'fable') {
    max = version >= 5
    xhigh = version >= 5
  } else if (family === 'haiku') {
    // Haiku 4.x takes no effort (initialize `models[]`, 2.1.310). Haiku 5.5's levels come from
    // the CLI's model catalog (2.1.293).
    if (version < 5.5) return []
    max = true
    xhigh = true
  }
  // unknown: high only.
  const out = [...base]
  if (xhigh) out.push('xhigh')
  if (max) out.push('max')
  return out
}

/** The CLI's non-model selector values, which name a policy rather than a model. */
const SELECTOR_LABELS: Record<string, string> = {
  default: 'Default',
  best: 'Best available',
  opusplan: 'Opus for plans, Sonnet to build'
}

function labelFor(id: string): string {
  const selector = SELECTOR_LABELS[id.toLowerCase().replace(/\[1m\]$/, '')]
  if (selector) return selector
  const { family, version } = parseModelId(id)
  if (family === 'unknown') return id
  const cap = family.charAt(0).toUpperCase() + family.slice(1)
  const ver = version ? ` ${version % 1 === 0 ? version : version.toFixed(1)}` : ''
  return `${cap}${ver}`
}

export function deriveModelInfo(id: string): ModelInfo {
  const { family, version } = parseModelId(id)
  return { id, label: labelFor(id), efforts: effortsFor(id), family, version }
}

export function isModelSelector(id: string): boolean {
  return id.toLowerCase().replace(/\[1m\]$/, '') in SELECTOR_LABELS
}

const stripWindow = (id: string): string => id.replace(/\[1m\]$/i, '')

/**
 * The `--model` value a Quick session should spawn: the highest-version model of `family`
 * in the LIVE list, preferring the non-1M id on a version tie (leaner for a throwaway chat).
 * Falls back to the newest in-family id from FALLBACK_MODEL_IDS when the live list carries no
 * member of the family, null when neither does. Never a hardcoded id; a newer family member
 * in the live list wins automatically.
 */
export function latestModelInFamily(family: ModelInfo['family'], models: ModelInfo[]): string | null {
  const pick = (list: ModelInfo[]): string | null => {
    const inFamily = list.filter((m) => m.family === family)
    if (inFamily.length === 0) return null
    // Version desc; on a tie the non-1M id wins (1M is heavier, pointless for a quick chat).
    inFamily.sort(
      (a, b) => b.version - a.version || Number(a.id.includes('[1m]')) - Number(b.id.includes('[1m]'))
    )
    return inFamily[0].id
  }
  return pick(models) ?? pick(FALLBACK_MODEL_IDS.map(deriveModelInfo))
}

/** The `--fallback-model` for `model`: the newest older version of its family in the live `ids`, the non-1M id on a
 *  tie since the suffix is the pricier one. Null for an unversioned id or the family's oldest. */
export function fallbackModelFor(model: string, ids: string[]): string | null {
  const cur = deriveModelInfo(model)
  if (cur.family === 'unknown' || !cur.version) return null
  const older = ids.map(deriveModelInfo).filter((m) => m.family === cur.family && m.version > 0 && m.version < cur.version)
  older.sort((a, b) => b.version - a.version || Number(a.id.includes('[1m]')) - Number(b.id.includes('[1m]')))
  return older[0]?.id ?? null
}

/** Group order for the model picker, most-capable families first. Unknown families
    fall through to a trailing "Other" bucket so a NEW Bedrock model is never dropped. */
const FAMILY_ORDER: ModelInfo['family'][] = ['opus', 'sonnet', 'haiku', 'fable', 'unknown']
const FAMILY_LABEL: Record<ModelInfo['family'], string> = {
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  fable: 'Fable',
  unknown: 'Other'
}

export interface ModelGroup {
  family: ModelInfo['family']
  label: string
  models: ModelInfo[]
}

/**
 * Group a LIVE model list by family, version-desc within each group, families in
 * FAMILY_ORDER. Purely a display transform: every input model lands in exactly one
 * group (unknown → "Other"), nothing is filtered or hardcoded, so the picker still
 * reflects whatever Bedrock returned, just scannable instead of a flat interleaved wall.
 */
export function groupModels(models: ModelInfo[]): ModelGroup[] {
  const byFamily = new Map<ModelInfo['family'], ModelInfo[]>()
  for (const m of models) {
    const arr = byFamily.get(m.family) ?? []
    arr.push(m)
    byFamily.set(m.family, arr)
  }
  const groups: ModelGroup[] = []
  for (const fam of FAMILY_ORDER) {
    const list = byFamily.get(fam)
    if (!list || list.length === 0) continue
    // Version desc; a 1M variant sorts just above its non-1M twin (larger context first).
    list.sort((a, b) => b.version - a.version || Number(b.id.includes('[1m]')) - Number(a.id.includes('[1m]')))
    groups.push({ family: fam, label: FAMILY_LABEL[fam], models: list })
  }
  return groups
}

/**
 * Models that run at 1M with no suffix: Opus 4.7+, Sonnet 5+, Fable and Haiku 5.5+ (CLI changelog; 2.1.311's initialize
 * `models[]` lists a `[1m]` twin only for Sonnet 4.6). The CLI echoes these without the suffix even when spawned with
 * it. Drifts like the effort gates; re-verify on a CLI/model bump.
 */
function native1m(family: ModelInfo['family'], version: number): boolean {
  return (
    (family === 'opus' && version >= 4.7) ||
    (family === 'sonnet' && version >= 5) ||
    (family === 'fable' && version >= 5) ||
    (family === 'haiku' && version >= 5.5)
  )
}

/** Models whose 1M window exists only at the `[1m]` id (Opus 4.6, Sonnet 4.6); their base id is 200K. */
export function takes1mSuffix(family: ModelInfo['family'], version: number): boolean {
  return (family === 'opus' && version >= 4.6 && version < 4.7) || (family === 'sonnet' && version >= 4.6 && version < 5)
}

/** A native-1M model's id without the `[1m]` an older pick or the CLI's settings may carry. */
export function canonicalModelId(id: string): string {
  const p = parseModelId(id)
  return native1m(p.family, p.version) ? stripWindow(id) : id
}

/**
 * Context-window size (tokens) for a model id. The `result` event carries the authoritative window once a turn
 * streams; this is the id-derived estimate used before that (session start, and on a mid-session model switch,
 * where the picker changes the window with no new turn to re-derive it).
 */
export function contextWindowForModel(id: string): number {
  return parseModelId(id).is1m ? 1_000_000 : 200_000
}

/**
 * Short context label for the picker ('1M', '200K'). Derived from contextWindowForModel
 * so the label can never drift from the window it names.
 */
export function contextSizeLabel(id: string): string {
  const n = contextWindowForModel(id)
  return n >= 1_000_000 ? '1M' : `${Math.round(n / 1000)}K`
}

/** True if two model ids denote the SAME model (family+version+1M), ignoring the
 *  Bedrock inference-profile prefix, so the CLI's raw report `claude-sonnet-5`
 *  matches a picker id `us.anthropic.claude-sonnet-5`. */
export function sameModel(a: string, b: string): boolean {
  if (a === b) return true // exact match: the only reliable test for custom/unknown ids
  const pa = parseModelId(a)
  const pb = parseModelId(b)
  // Equivalence (prefix-agnostic) only when BOTH ids were positively recognized with a
  // version. Two unrecognized ids both parse to unknown/0, so without this they'd wrongly
  // compare equal and reconcile one to the other.
  if (pa.family === 'unknown' || pb.family === 'unknown' || !pa.versioned || !pb.versioned) {
    return false
  }
  return pa.family === pb.family && pa.version === pb.version && pa.is1m === pb.is1m
}

/** Reconcile a CLI-reported model id to the matching picker id: if `reported`
 *  denotes the same model as `current`, keep `current` (preserves the exact
 *  prefixed string the picker matches on); otherwise find a list id that matches,
 *  else fall back to the reported id. Used on session-init so the picker reflects
 *  the model the CLI is ACTUALLY running (e.g. after a mid-session switch survives
 *  a resume) instead of the stale Settings default. */
export function reconcileModelChoice(current: string, reported: string, listed: string[]): string {
  const resolved = canonicalModelId(
    sameModel(current, reported) ? current : (listed.find((id) => sameModel(id, reported)) ?? reported)
  )
  // A model that takes the suffix is offered ONLY at its [1m] id, so a resolved BASE id (an older
  // stored pick, or the CLI reporting the base) matches no picker row. Adopt the list's
  // [1m] entry for the same model; synthesize the suffix when the list is empty so the size
  // still reads 1M. 200K models and models whose base entry is still offered are untouched.
  if (!/\[1m\]$/i.test(resolved)) {
    const p = parseModelId(resolved)
    if (takes1mSuffix(p.family, p.version)) {
      const oneM = listed.find((id) => {
        const q = parseModelId(id)
        return q.is1m && q.family === p.family && q.version === p.version
      })
      return oneM ?? `${resolved}[1m]`
    }
  }
  return resolved
}

/** Clamp an effort to what a model supports (nearest lower level). `EFFORT_CHOICES` is
 *  ordered low→max, so walking it downward from the requested index finds the highest
 *  supported level at or below the request. A model that takes no effort keeps the request,
 *  so it still applies after a switch back to one that does. */
export function clampEffort(model: ModelChoice, effort: EffortChoice): EffortChoice {
  const allowed = effortsFor(model)
  if (!allowed.length || allowed.includes(effort)) return effort
  const reqIdx = EFFORT_CHOICES.indexOf(effort)
  for (let i = reqIdx; i >= 0; i--) {
    if (allowed.includes(EFFORT_CHOICES[i])) return EFFORT_CHOICES[i]
  }
  return allowed[allowed.length - 1]
}

/** Index of an effort in the canonical low→max order. */
const idx = (e: EffortChoice): number => EFFORT_CHOICES.indexOf(e)

/** The lower of two effort levels by canonical order. */
const lowerOf = (a: EffortChoice, b: EffortChoice): EffortChoice => (idx(a) <= idx(b) ? a : b)

/**
 * The effort that will actually run: the request floored by the CLI's `maxEffortLevel` cap
 * (when set), then clamped to what the model supports.
 */
export function cappedEffort(
  model: ModelChoice,
  effort: EffortChoice,
  maxEffort?: EffortChoice
): EffortChoice {
  return clampEffort(model, maxEffort ? lowerOf(effort, maxEffort) : effort)
}

/**
 * The user-facing part of a `check_rejected` set_model reply, e.g. "API error: 400 The provided
 * model identifier is invalid · model not changed" → "The provided model identifier is invalid.".
 * Null when nothing readable is left: a raw response body, or text too long for a notice.
 */
export function modelCheckReason(raw: string | undefined): string | null {
  const s = (raw ?? '')
    .replace(/^API error:\s*(\d{3}\s+)?/i, '')
    .replace(/\s*·\s*model not changed\.?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s || /^[{<]/.test(s) || s.length > 140) return null
  const out = s[0].toUpperCase() + s.slice(1)
  return /[.!?]$/.test(out) ? out : `${out}.`
}

export const DEFAULT_SETTINGS: CluiSettings = {
  cliPath: '',
  editorCommand: 'code',
  // Default to honoring the user's ~/.claude/settings.json rather than overriding it.
  permissionMode: 'inherit',
  // Model/effort are Clui-managed and always concrete (independent of settings.json).
  // model is the raw --model value; the list is derived from Bedrock at runtime.
  model: 'claude-opus-5-5',
  effort: 'high',
  defaultWorkspace: '',
  // Dark is Clui's signature surface; light + system are opt-in.
  theme: 'dark',
  // First launch shows the intro card until dismissed.
  onboarded: false,
  sidebarCollapsed: false,
  sidebarWidth: 288,
  linkTarget: 'clui',
  fileLinkTarget: 'clui',
  annotateScreenshots: true,
  artifactRemoteResources: true,
  artifactNetworkRequests: false,
  browserVisual: true,
  browserInteract: true,
  browserDebug: true,
  enableTaskTools: false,
  blockOutsideWrites: false,
  additionalInstructions: '',
  // Empty → resolves to ~/.clui in main (getChatDir).
  defaultChatDir: '',
  // Quick sessions default to the leanest family + an asking mode: a throwaway chat should
  // be cheap and, by default, still ask before acting.
  quickModelFamily: 'haiku',
  quickPermissionMode: 'default',
  disabledConfig: { global: [], projects: {} },
  // The CLI caps it at each model's own window, so a 200K model runs with all of its window.
  autoCompactWindow: 1_000_000,
  fallbackModel: true,
  memoryDismissed: {},
  companion: { enabled: false, avatar: 'clud', size: 'm', hinted: false }
}

// Ordered by the risk ramp (safest concrete mode → riskiest), with System Default
// (settings.json-honoring) pinned first. `plan` sits among the asking modes since it
// only PROPOSES (touches nothing until approved), so it's no riskier than Interactive.
// `dontAsk`/`auto` are 2.1.210 CLI modes (verified accepted headless): dontAsk = never
// prompts, DENIES anything not pre-approved (most restrictive; verified it hard-denies a
// safe-but-unlisted command); auto = runs low-risk silently + delegates risk to Claude's
// classifier (Claude Code's new default). Auto is model-gated: a session spawned in auto on a
// model that can't run it (Haiku 4.5) silently starts in default, which effectiveMode() shows.
export const PERMISSION_MODES: CluiSettings['permissionMode'][] = [
  'inherit',
  'dontAsk',
  'default',
  'plan',
  'auto',
  'acceptEdits',
  'bypassPermissions'
]

/** Modes a Quick session may launch in. Plan Mode is out because a Quick session withholds the
 *  plan tools (EPHEMERAL_DISALLOWED_TOOLS), and Silent Deny / Auto Edit don't fit a throwaway chat. */
export const QUICK_PERMISSION_MODES: CluiSettings['quickPermissionMode'][] = [
  'inherit',
  'default',
  'auto',
  'bypassPermissions'
]

/** A Quick session picks a family, not a concrete id: its latest live model is resolved at spawn
 *  (latestModelInFamily). */
export const QUICK_MODEL_FAMILIES: CluiSettings['quickModelFamily'][] = ['opus', 'sonnet', 'haiku']

/** Human-friendly labels for the permission-mode pickers. */
export const PERMISSION_MODE_LABELS: Record<CluiSettings['permissionMode'], string> = {
  inherit: 'System Default',
  dontAsk: 'Silent Deny',
  default: 'Interactive',
  auto: 'Adaptive',
  acceptEdits: 'Auto Edit',
  plan: 'Plan Mode',
  bypassPermissions: 'Autonomous'
}

/**
 * Risk-based Tailwind text-color class per mode (green = safest → red = riskiest).
 * System Default is neutral (it inherits whatever settings.json says). `dontAsk` is
 * green because it's the MOST restrictive (only pre-approved actions run, rest denied);
 * `auto` is info-blue, a smart/managed middle (classifier decides), deliberately not green
 * since its live hard-block wasn't fully verified (don't over-signal "safe").
 */
export const PERMISSION_MODE_COLORS: Record<CluiSettings['permissionMode'], string> = {
  inherit: 'text-dim',
  dontAsk: 'text-ok',
  default: 'text-ok',
  auto: 'text-info',
  acceptEdits: 'text-warn',
  plan: 'text-info',
  bypassPermissions: 'text-err'
}

/**
 * One-line behavior descriptions shown UNDER each option in the open picker (menu
 * only; the collapsed composer chip stays compact). The terse labels ("Silent Deny",
 * "Adaptive") don't convey behavior alone, so each description says what the mode DOES
 * and whether it asks you, making the risk ordering self-explanatory. Kept ≤7 words.
 */
export const PERMISSION_MODE_DESCRIPTIONS: Record<CluiSettings['permissionMode'], string> = {
  inherit: 'Follows your CLI settings.json',
  dontAsk: 'Never asks; denies anything not pre-approved',
  default: 'Asks before running each tool',
  auto: 'Claude judges risk and decides per action',
  acceptEdits: 'Applies file edits without asking',
  plan: 'Proposes a plan before touching anything',
  bypassPermissions: 'Runs everything without asking'
}
