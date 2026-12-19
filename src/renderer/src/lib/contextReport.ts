import type { ContextUsage } from '../../../shared/events'
import { fmtTokens } from './formatTokens'

/** One row of the /context card. `percent` is its share of the window; a deferred row has no share, since its tools
 *  load on demand and sit outside the window. */
export interface ContextCategory {
  name: string
  tokens: string
  percent: number
  section: 'window' | 'deferred'
}

/** A /context report, typed (contextFromUsage) or parsed from the CLI's markdown. Fields optional; render what we found. */
export interface ContextReport {
  model?: string
  usedLabel?: string // "16.9k"
  totalLabel?: string // "1m"
  percent?: number // 2
  categories: ContextCategory[]
}

const DEFERRED = /\s*\(deferred\)\s*$/i

/**
 * Parse the `/context` markdown: a **Tokens:** X / Y (Z%) line and a "usage by category" table. Gated on the
 * "## Context Usage" heading (stable across the versions verified). Null when it doesn't match, so the caller falls
 * back to normal markdown and output is never lost.
 */
export function parseContextReport(text: string): ContextReport | null {
  if (!/^\s*##\s+Context Usage/m.test(text)) return null
  const report: ContextReport = { categories: [] }

  const model = /\*\*Model:\*\*\s*(.+?)\s*$/m.exec(text)
  if (model) report.model = model[1].trim()

  const tok = /\*\*Tokens:\*\*\s*([\d.]+[kmb]?)\s*\/\s*([\d.]+[kmb]?)\s*\((\d+)%\)/i.exec(text)
  if (tok) {
    report.usedLabel = tok[1]
    report.totalLabel = tok[2]
    report.percent = Number(tok[3])
  }

  // Only the "Estimated usage by category" section, up to its next "### " sibling, so other token tables can never
  // leak in as phantom bars.
  const catSection = /###\s+Estimated usage by category([\s\S]*?)(?=\n###\s|$)/i.exec(text)?.[1] ?? text
  const rowRe = /^\|\s*([^|]+?)\s*\|\s*([\d.]+[kmb]?)\s*\|\s*([\d.]+)%\s*\|\s*$/gim
  const deferred: ContextCategory[] = []
  let m: RegExpExecArray | null
  while ((m = rowRe.exec(catSection)) !== null) {
    const name = m[1].trim()
    if (/^category$/i.test(name)) continue
    if (DEFERRED.test(name)) deferred.push({ name: name.replace(DEFERRED, ''), tokens: m[2], percent: 0, section: 'deferred' })
    else report.categories.push({ name, tokens: m[2], percent: Number(m[3]), section: 'window' })
  }
  report.categories.push(...deferred)

  if (report.percent === undefined && report.categories.length === 0) return null
  return report
}

const NAMES: Record<string, string> = {
  system_prompt: 'System prompt',
  system_tools: 'System tools',
  mcp_tools: 'MCP tools',
  memory_files: 'Memory files',
  skills: 'Skills',
  messages: 'Messages',
  autocompact_buffer: 'Autocompact buffer',
  free_space: 'Free space'
}

const KINDS = ['used', 'buffer', 'free', 'deferred'] as const
type Kind = (typeof KINDS)[number]
interface Category {
  id: string
  name?: unknown
  tokens: number
  kind: Kind
}

const isCategory = (c: unknown): c is Category => {
  if (!c || typeof c !== 'object') return false
  const { id, tokens, kind } = c as Record<string, unknown>
  return typeof id === 'string' && typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 && KINDS.includes(kind as Kind)
}

function nameOf(c: Category): string {
  if (typeof c.name === 'string' && c.name.trim()) return c.name.replace(DEFERRED, '').trim()
  const id = c.kind === 'deferred' ? c.id.replace(/_deferred$/, '') : c.id
  const spaced = id.replace(/_/g, ' ').trim()
  return NAMES[id] ?? spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** The typed report: used rows in CLI order, then the buffer, then free space, then the deferred rows. Null when a
 *  kind is unknown or the window's rows don't add up to it, so the caller falls back to the markdown. */
export function contextFromUsage(u: ContextUsage): ContextReport | null {
  const { model, total_tokens: total, raw_max_tokens: max, categories } = u
  if (typeof total !== 'number' || typeof max !== 'number' || !(max > 0) || !(total >= 0)) return null
  if (!Array.isArray(categories) || !categories.every(isCategory)) return null
  const inWindow = categories.filter((c) => c.kind !== 'deferred')
  if (inWindow.reduce((sum, c) => sum + c.tokens, 0) !== max) return null
  const ordered = KINDS.flatMap((k) => categories.filter((c) => c.kind === k))
  return {
    ...(typeof model === 'string' && model ? { model } : {}),
    usedLabel: fmtTokens(total),
    totalLabel: fmtTokens(max),
    percent: Math.round((total / max) * 100),
    categories: ordered.map((c) => ({
      name: nameOf(c),
      tokens: fmtTokens(c.tokens),
      percent: c.kind === 'deferred' ? 0 : Math.round((c.tokens / max) * 1000) / 10,
      section: c.kind === 'deferred' ? 'deferred' : 'window'
    }))
  }
}
