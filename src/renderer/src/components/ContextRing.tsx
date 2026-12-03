import type { CompactWindow } from '../../../shared/settings'
import { compactPoint, compactStage } from '../lib/compaction'
import { Tooltip } from './Tooltip'
import { fmtTokens } from '../lib/formatTokens'

const STAGE_COLOR = { ok: 'var(--color-ok)', suggest: 'var(--color-warn)', 'last-call': 'var(--color-err)' }

/**
 * C1: Context fill as a gauge (like the CLI statusline's `used_percentage`), measured against the
 * auto-compact point rather than the window: the CLI summarizes there, so an arc over the whole window
 * could never fill. Colour comes from `lib/compaction.ts`, so the ring turns when the compact suggestion
 * appears. Until the CLI has reported its auto-compact window, the ring falls back to percent of the
 * window and makes no compaction claim.
 */
export function ContextRing({
  percent,
  usedTokens,
  contextWindow,
  acw,
  pinned
}: {
  percent: number | null
  usedTokens: number | null
  contextWindow: number | null
  acw: CompactWindow | null
  /** The session launched with a window set in Settings rather than Auto. */
  pinned: boolean
}): JSX.Element {
  const c = compactPoint(contextWindow, acw)
  // Show an empty ring (0%) before the first turn rather than hiding it entirely.
  const p = c != null && usedTokens != null ? Math.min(100, Math.round((usedTokens / c) * 100)) : Math.max(0, Math.min(100, percent ?? 0))
  const size = 30
  const stroke = 3
  const r = (size - stroke) / 2
  const circ = 2 * Math.PI * r
  const dash = (p / 100) * circ
  const cx = size / 2
  const cy = size / 2

  const color =
    c != null && usedTokens != null
      ? STAGE_COLOR[compactStage(usedTokens, c)]
      : p >= 85
        ? 'var(--color-err)'
        : p >= 60
          ? 'var(--color-warn)'
          : 'var(--color-ok)'

  let tooltip: string
  if (c != null && contextWindow) {
    const set = acw === 'full' ? contextWindow : (acw ?? contextWindow)
    const windows =
      pinned && set > contextWindow
        ? `${fmtTokens(contextWindow)} window, auto-compacts at its full window (${fmtTokens(set)} in Clui Settings).`
        : `${fmtTokens(contextWindow)} window, auto-compact window ${fmtTokens(Math.min(set, contextWindow))} (${pinned ? 'from Clui Settings' : 'Auto'}).`
    tooltip =
      usedTokens != null
        ? `Context: ${fmtTokens(usedTokens)} of ${fmtTokens(c)} tokens before auto-compact (${p}%). ${windows}`
        : `Context: no turns yet. Auto-compacts at ${fmtTokens(c)} tokens.`
  } else {
    tooltip =
      usedTokens != null && contextWindow
        ? `Context: ${fmtTokens(usedTokens)} of ${fmtTokens(contextWindow)} tokens used (${p}%).`
        : `Context window: ${p}% used${percent === null ? ' (no turns yet)' : ''}`
  }

  return (
    <Tooltip content={tooltip} placement="top" align="end" describedBy={false}>
      <div
        className="relative flex h-[30px] w-[30px] items-center justify-center"
        // A gauge is a meter, not a slider (read-only status). aria-valuetext carries the
        // same human-readable figures as the tooltip so AT speaks tokens, not a bare %.
        role="meter"
        aria-label={c != null ? 'Context used toward auto-compact' : 'Context window usage'}
        aria-valuenow={p}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={tooltip}
      >
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--color-border)" strokeWidth={stroke} />
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circ}`}
            style={{ transition: 'stroke-dasharray var(--dur-stage) var(--ease-out), stroke var(--dur-base) var(--ease-out)' }}
          />
        </svg>
        <span
          className="absolute font-mono text-badge leading-none tabular-nums"
          style={{ color }}
        >
          {p}
        </span>
      </div>
    </Tooltip>
  )
}
