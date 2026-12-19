/**
 * Clui-native rendering of the CLI's `/usage` and `/cost` reports.
 *
 * WHY THIS EXISTS: the CLI emits that report as preformatted, column-aligned text
 * (newlines + runs of spaces). Piping it through react-markdown collapses the
 * whitespace into one unreadable run-on line. A raw <pre> looks like terminal
 * spillover, so instead we parse the key/value lines into a Clui-native stat card.
 *
 * Parsing is best-effort. parseUsageReport returns null if the text doesn't look like
 * the report (the CLI could change its wording on an upgrade); callers fall back to a
 * formatting-preserving <pre> so output is never lost. Worst case it looks plain, never
 * blank or scrambled.
 */
import { Fragment } from 'react'
import type { UsageReport } from '../lib/usageReport'
import type { ContextReport } from '../lib/contextReport'
import { contextFillTone } from '../lib/compaction'

/** Category → bar color. Free space is neutral; the rest use the tool-surface content
 *  ramp so the card reads as one system (no new accent spend). */
function catColor(name: string): string {
  if (/free space|autocompact buffer/i.test(name)) return 'bg-border-strong'
  return 'bg-dim'
}

export function ContextCard({ report }: { report: ContextReport }): JSX.Element {
  const pct = report.percent ?? 0
  const fillTone = contextFillTone(report.usedLabel, report.totalLabel, pct)
  const inWindow = report.categories.filter((c) => c.section === 'window')
  const deferred = report.categories.filter((c) => c.section === 'deferred')
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border bg-tool">
      <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-2">
        <span className="text-caps uppercase text-dim">
          Context
        </span>
        {report.model && (
          <span className="truncate font-mono text-meta text-faint" title={report.model}>
            {report.model}
          </span>
        )}
      </div>
      {report.usedLabel && report.totalLabel && (
        <div className="px-3.5 pt-3">
          <div className="flex items-baseline justify-between font-mono text-sm tabular-nums">
            <span className="text-content">
              {report.usedLabel} <span className="text-faint">/ {report.totalLabel}</span>
            </span>
            <span className="text-dim">{pct}%</span>
          </div>
          {/* Fill gauge: a horizontal echo of the composer's context ring. */}
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-bg-raised">
            <div className={`h-full rounded-full ${fillTone}`} style={{ width: `${Math.max(1, pct)}%` }} />
          </div>
        </div>
      )}
      {inWindow.length > 0 && (
        <div className="flex flex-col gap-1.5 px-3.5 py-3">
          {inWindow.map((c) => (
            <div key={c.name} className="flex items-center gap-2 text-xs">
              <span className="sr-only">{`${c.name}, ${c.tokens} tokens, ${c.percent}% of window`}</span>
              <span aria-hidden="true" className="w-40 shrink-0 truncate text-dim" title={c.name}>
                {c.name}
              </span>
              <div aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-raised">
                <div
                  className={`h-full rounded-full ${catColor(c.name)}`}
                  style={{ width: `${Math.max(1, Math.min(100, c.percent))}%` }}
                />
              </div>
              <span aria-hidden="true" className="w-14 shrink-0 text-right font-mono tabular-nums text-faint">
                {c.tokens}
              </span>
            </div>
          ))}
        </div>
      )}
      {deferred.length > 0 && (
        <div className="mx-3.5 mb-3 mt-1 flex flex-col gap-1.5 border-t border-border/60 pt-2">
          <span className="text-caps uppercase text-faint">Loaded on demand, not in the window</span>
          {deferred.map((c) => (
            <div key={c.name} className="flex items-center gap-2 text-xs">
              <span className="sr-only">{`${c.name}, ${c.tokens} tokens, loaded on demand`}</span>
              <span aria-hidden="true" className="min-w-0 flex-1 truncate text-dim" title={c.name}>
                {c.name}
              </span>
              <span aria-hidden="true" className="w-14 shrink-0 text-right font-mono tabular-nums text-faint">
                {c.tokens}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

type StatProps = { label: string; value: string; note?: string }

export function Stat({ label, value, note }: StatProps): JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-caps uppercase text-faint">{label}</span>
      <span className="font-mono text-sm tabular-nums text-content">{value}</span>
      {note && <span className="text-meta tabular-nums text-dim">{note}</span>}
    </div>
  )
}

export function UsageCard({ report }: { report: UsageReport }): JSX.Element {
  const stats = [
    report.cost && {
      label: 'Cost',
      value: report.cost,
      note: report.modCost && `Includes ${report.modCost} from plugins`
    },
    report.apiDuration && { label: 'API time', value: report.apiDuration },
    report.wallDuration && { label: 'Wall time', value: report.wallDuration },
    report.codeChanges && { label: 'Code changes', value: report.codeChanges }
  ].filter(Boolean) as StatProps[]

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border bg-tool">
      <div className="border-b border-border/60 px-3.5 py-2">
        <span className="text-caps uppercase text-dim">Usage</span>
      </div>
      {stats.length > 0 && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-3.5 py-3 sm:grid-cols-4">
          {stats.map((s) => (
            <Stat key={s.label} {...s} />
          ))}
        </div>
      )}
      {report.models.length > 0 && (
        <div className="border-t border-border/60 px-3.5 py-2.5">
          <span className="text-caps uppercase text-faint">By model</span>
          <div className="mt-1.5 flex flex-col gap-1">
            {report.models.map((m, i) => (
              <div key={i} className="flex flex-col gap-0.5 font-mono text-xs sm:flex-row sm:gap-2">
                {m.model && <span className="shrink-0 font-semibold text-content">{m.model}</span>}
                <span className="text-dim">{m.detail}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {report.promptCache.length > 0 && (
        <div className="border-t border-border/60 px-3.5 py-2.5">
          <span className="text-caps uppercase text-faint">Prompt cache</span>
          <div className="mt-1.5 flex flex-col gap-1">
            {report.promptCache.map((c, i) => (
              <div key={i} className="flex flex-col gap-0.5 font-mono text-xs sm:flex-row sm:gap-2">
                <span className="shrink-0 font-semibold text-content">{c.scope}</span>
                <span className="text-dim">
                  {c.segments.map((seg, j) => (
                    <Fragment key={j}>
                      {j > 0 && <span className="text-faint"> · </span>}
                      {seg}
                    </Fragment>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
