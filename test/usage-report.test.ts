// The /usage and /cost report becomes a stat card only when the whole document is the CLI's report.
import { readFileSync } from 'node:fs'
import { parseUsageReport } from '../src/renderer/src/lib/usageReport.ts'
import { contextFromUsage, parseContextReport } from '../src/renderer/src/lib/contextReport.ts'
import { equal, ok } from './support/harness.mjs'

// 2.1.337's template: "Estimated cost:" leads; "Mods' model calls:" appears only when plugins spent.
const current = `Estimated cost:        $1.23
Mods' model calls:     $0.0123 of the total
Total duration (API):  2m 3.4s
Total duration (wall): 10m 2.0s
Total code changes:    12 lines added, 3 lines removed
Usage by model:
  claude-sonnet-4-6:  774.3k input, 12.1k output, 1.2m cache read, 40.0k cache write ($1.23)
Prompt cache (main):   14 requests · 92% of input tokens from cache · no misses`

const r = parseUsageReport(current)
equal(r?.cost, '$1.23', 'usage: "Estimated cost:" leads the report and fills the cost')
equal(r?.modCost, '$0.0123', "usage: the mods' row keeps only the amount")
equal(parseUsageReport(current.replace(/^Mods'.*\n/m, ''))?.modCost, undefined, "usage: no mods' row, no modCost")
equal(r?.wallDuration, '10m 2.0s', 'usage: the one-space wall row still parses')
equal(r?.models[0]?.model, 'claude-sonnet-4-6', 'usage: per-model rows parse')
equal(r?.promptCache[0]?.segments.length, 3, 'usage: prompt cache segments split')
equal(parseUsageReport(current.replace('Estimated cost:', 'Total cost:    '))?.cost, '$1.23', 'usage: an older "Total cost:" report still parses')
ok(parseUsageReport(`Some prose first.\n${current}`) === null, 'usage: a report after prose is not the report')
ok(parseUsageReport(`${current}\nand a sentence with no colon`) === null, 'usage: stray prose falls back')

// /context: the typed counts (2.1.353) split the deferred tools out of the window, so the window's rows add up to it.
{
  const usage = JSON.parse(readFileSync(new URL('./fixtures/context-usage-2.1.353.json', import.meta.url), 'utf8'))
  const r = contextFromUsage(usage)
  equal(`${r?.usedLabel} / ${r?.totalLabel} ${r?.percent}%`, '19.4K / 400K 5%', 'context: header from total over max')
  const inWindow = r?.categories.filter((c) => c.section === 'window') ?? []
  equal(inWindow.map((c) => c.name).join(', '), 'System prompt, System tools, Skills, Messages, Autocompact buffer, Free space', 'context: used in CLI order, then buffer, then free')
  ok(Math.abs(inWindow.reduce((n, c) => n + c.percent, 0) - 100) < 0.5, 'context: window bars sum to 100%')
  equal(inWindow[0]?.percent, 0.8, 'context: share is tokens over the window')
  const deferred = r?.categories.filter((c) => c.section === 'deferred') ?? []
  equal(deferred.map((c) => `${c.name} ${c.tokens}`).join(), 'System tools 10.8K', 'context: the deferred row sits apart, its suffix stripped')
  const named = contextFromUsage({ ...usage, categories: usage.categories.map(({ name, ...c }: { name: string }) => ({ ...c, ...(name === 'Skills' ? {} : { name }) })) })
  ok(named?.categories.some((c) => c.name === 'Skills'), 'context: a missing name falls back by id')
  const odd = contextFromUsage({ ...usage, categories: [...usage.categories.slice(0, -1), { id: 'mcp_widgets', tokens: 347584, kind: 'free' }] })
  equal(odd?.categories.find((c) => c.tokens === '348K')?.name, 'Mcp widgets', 'context: an unmapped id reads sentence-cased')
  ok(contextFromUsage({ ...usage, categories: [...usage.categories, { id: 'x', tokens: 0, kind: 'reserved' }] }) === null, 'context: an unknown kind falls back to markdown')
  ok(contextFromUsage({ ...usage, raw_max_tokens: 200000 }) === null, "context: rows that don't add up to the window fall back")
  ok(contextFromUsage({ ...usage, categories: undefined }) === null, 'context: no categories falls back')

  const md = `## Context Usage

**Model:** claude-haiku-4-5
**Tokens:** 23.2k / 200k (12%)

### Estimated usage by category

| Category | Tokens | Percentage |
|----------|--------|------------|
| System prompt | 6.7k | 3.4% |
| System tools (deferred) | 12.9k | 6.4% |
| Free space | 176.8k | 88.4% |
`
  const p = parseContextReport(md)
  equal(p?.categories.map((c) => `${c.name}:${c.section}`).join(), 'System prompt:window,Free space:window,System tools:deferred', 'context: a markdown (deferred) row moves out of the window')
}
