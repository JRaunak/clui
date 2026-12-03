/**
 * Context-compaction thresholds. Single source of truth for the ContextRing's colour and the
 * in-chat compact suggestion so they never disagree.
 *
 * The CLI auto-compacts at `min(modelWindow, autoCompactWindow) − 33K` resident tokens (verified
 * live). The auto-compact window is whatever the CLI resolved for the session, so it comes from
 * the `/autocompact` probe and nothing here guesses it.
 *
 * The suggestion appears at `suggestAt(C) = min(0.8·C, C − 25K)` (user decision), so the runway it
 * leaves is a fifth of C and never under 25K.
 */
import type { CompactWindow } from '../../../shared/settings'
import { parseTokens } from './formatTokens'

/** The reserve the CLI keeps below the window before auto-compacting (tokens). */
const AUTO_COMPACT_RESERVE = 33_000

/** Resident tokens at which the CLI auto-compacts, or null while the window is unknown. */
export function compactPoint(modelWindow: number | null, acw: CompactWindow | null): number | null {
  if (!modelWindow || acw == null) return null
  const c = (acw === 'full' ? modelWindow : Math.min(modelWindow, acw)) - AUTO_COMPACT_RESERVE
  return c > 0 ? c : null
}

/** Resident tokens at which the manual-compaction suggestion first appears. */
export const suggestAt = (c: number): number => Math.min(0.8 * c, c - 25_000)

/** The last-call band: half the runway the first offer left, floored so small windows still re-arm. */
const lastCallRunway = (c: number): number => Math.max(20_000, (c - suggestAt(c)) / 2)

/** Where the fill sits against the compact point: before the offer, offered, or in the last-call band. */
export function compactStage(used: number, c: number): 'ok' | 'suggest' | 'last-call' {
  if (used < suggestAt(c)) return 'ok'
  return c - used <= lastCallRunway(c) ? 'last-call' : 'suggest'
}

/**
 * Decide whether (and how loudly) to show the compact suggestion for the current fill.
 * Returns null to hide it. `tone: 'info'` = first offer (calm advisory); `tone: 'warn'`
 * = the single "last-call" re-arm near auto-compact (louder, dismiss-once-more).
 *
 * `dismissedAtRunway` is the runway (tokens-until-auto-compact) at the user's last
 * dismissal this cycle, or null. Logic:
 *  - below `suggestAt` → hidden (and the caller resets dismissedAtRunway to null).
 *  - at/above it, not dismissed → show INFO.
 *  - dismissed, but runway has since shrunk into the last-call band → show WARN once.
 *    A second dismiss silences it.
 */
export function compactSuggestion(
  usedTokens: number | null,
  compactTokens: number | null,
  dismissedAtRunway: number | null
): { tone: 'info' | 'warn'; compactTokens: number; runwayTokens: number } | null {
  if (usedTokens == null || compactTokens == null) return null
  if (usedTokens < suggestAt(compactTokens)) return null
  const runway = Math.max(0, compactTokens - usedTokens)
  if (dismissedAtRunway == null) return { tone: 'info', compactTokens, runwayTokens: runway }
  // Re-appear once when runway has shrunk into the last-call band, and only if the
  // last dismissal wasn't already at that lower level.
  const lastCall = lastCallRunway(compactTokens)
  if (runway <= lastCall && dismissedAtRunway > lastCall) return { tone: 'warn', compactTokens, runwayTokens: runway }
  return null
}

const STAGE_TONE = { ok: 'bg-ok', suggest: 'bg-warn', 'last-call': 'bg-err' }

/**
 * The `/context` card's fill tone, from the same stages as the ContextRing. That report's total is the
 * auto-compact window, so the CLI compacts at the total less its reserve. Labels that don't parse fall back
 * to a percent ramp.
 */
export function contextFillTone(usedLabel: string | undefined, totalLabel: string | undefined, percent: number): string {
  const used = parseTokens(usedLabel)
  const c = compactPoint(parseTokens(totalLabel), 'full')
  if (used !== null && c !== null) return STAGE_TONE[compactStage(used, c)]
  return percent >= 90 ? 'bg-err' : percent >= 80 ? 'bg-warn' : 'bg-ok'
}
