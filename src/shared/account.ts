/**
 * The Settings Account section's data: who the CLI is signed in as, and the plan limits `get_usage` reports.
 * The parser is strict because a wrong number is worse than none: any present field that fails its check drops
 * every limit, and the section shows the plan alone.
 */
import { API_PROVIDERS, type ApiProvider } from './ipc'

export type AccountWindowKey = 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'seven_day_oauth_apps' | 'model'

export interface AccountWindow {
  key: AccountWindowKey
  /** A `model` window's server label, e.g. 'Fable'. */
  label?: string
  /** Percent of the window used, 0 to 100. */
  utilization: number | null
  /** Epoch ms. */
  resetsAt: number | null
}

/** Amounts in minor units of `currency` (cents for USD), per the SDK's SDKUsageReport. */
export interface ExtraUsage {
  enabled: boolean
  usedMinor: number | null
  limitMinor: number | null
  currency: string | null
}

export interface AccountLimits {
  windows: AccountWindow[]
  extra: ExtraUsage | null
}

export interface AccountFacts {
  provider: string | null
  email?: string
  organization?: string
  subscriptionType?: string
  awsAccount?: string
  region?: string
}

export type AccountRead =
  /** `rejected`: the CLI said limits apply, but its reply failed the parser, so they're hidden. */
  | { ok: true; facts: AccountFacts; limits: AccountLimits | null; rejected?: true; readAt: number }
  | { ok: false; error: string; readAt: number }

const WINDOW_KEYS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_oauth_apps'] as const

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A window's numbers, or undefined when either fails its check. Both keys are required by the SDK type. */
function windowOf(v: Record<string, unknown>): Pick<AccountWindow, 'utilization' | 'resetsAt'> | undefined {
  const { utilization: u, resets_at: r } = v
  if (u !== null && !(typeof u === 'number' && Number.isFinite(u) && u >= 0 && u <= 100)) return
  if (r === null) return { utilization: u, resetsAt: null }
  // Date.parse also accepts prose like "Dec 20 2026"; the CLI sends ISO 8601, so anything else is malformed.
  if (typeof r !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(r)) return
  const resetsAt = Date.parse(r)
  return Number.isNaN(resetsAt) ? undefined : { utilization: u, resetsAt }
}

const isAmount = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0)

/** null when absent, undefined when malformed. */
function extraOf(v: unknown): ExtraUsage | null | undefined {
  if (v == null) return null
  if (!isObj(v) || typeof v.is_enabled !== 'boolean' || !isAmount(v.used_credits) || !isAmount(v.monthly_limit)) return
  const { currency } = v
  if (currency != null && typeof currency !== 'string') return
  return { enabled: v.is_enabled, usedMinor: v.used_credits, limitMinor: v.monthly_limit, currency: currency || null }
}

/** `get_usage`'s plan limits, or null when the plan has none or any present field fails its check. */
export function parseLimits(usage: unknown): AccountLimits | null {
  if (!isObj(usage) || usage.rate_limits_available !== true || !isObj(usage.rate_limits)) return null
  const limits = usage.rate_limits
  const windows: AccountWindow[] = []
  for (const key of WINDOW_KEYS) {
    const v = limits[key]
    if (v == null) continue
    const w = isObj(v) ? windowOf(v) : undefined
    if (!w) return null
    windows.push({ key, ...w })
  }
  const scoped = limits.model_scoped
  if (scoped != null && !Array.isArray(scoped)) return null
  for (const v of (scoped ?? []) as unknown[]) {
    if (!isObj(v) || typeof v.display_name !== 'string' || !v.display_name.trim()) return null
    const w = windowOf(v)
    if (!w) return null
    windows.push({ key: 'model', label: v.display_name, ...w })
  }
  const extra = extraOf(limits.extra_usage)
  return extra === undefined ? null : { windows, extra }
}

const PROVIDER_LABELS: Record<ApiProvider, string> = {
  firstParty: 'Claude API',
  bedrock: 'Amazon Bedrock',
  mantle: 'Amazon Bedrock',
  vertex: 'Google Vertex AI',
  foundry: 'Microsoft Foundry',
  anthropicAws: 'Claude Platform on AWS',
  anthropicGoogleCloud: 'Claude on Google Cloud',
  gateway: 'Organization gateway'
}

/** The Plan row. A subscription names itself; otherwise the provider does, and an unknown one reads raw. */
export function planLabel({ provider, subscriptionType: sub }: AccountFacts): string {
  if (sub) return `Claude ${sub[0].toUpperCase()}${sub.slice(1)}`
  const known = API_PROVIDERS.find((p) => p === provider)
  return known ? PROVIDER_LABELS[known] : provider ?? ''
}

export const hasPlanLimits = (f: AccountFacts): boolean => !!f.subscriptionType
