import type { TurnEnd } from '../../../shared/events'
import type { TurnRecord, WokenTask } from '../store'
import type { RunState } from './agents'
import { formatCost } from './formatCost'

/** `47s` / `1m 03s` / `1h 02m`, shared by the live timers and a finished turn's record. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}h ${String(m % 60).padStart(2, '0')}m`
}

export interface TurnLine {
  text: string
  /** Hover text: the line, plus any detail it doesn't show. */
  title: string
  glyph: 'stop' | 'warn' | 'send' | null
}

const CONTINUE = ' · Send a message to continue'

/** A finished turn's footer line, or null when there's nothing to say. A completed turn whose
 *  background tasks still run says only that, since its duration isn't the whole story yet. */
export function turnEndLine(reason: TurnEnd | undefined, durationMs: number | undefined, waiting: number): TurnLine | null {
  const d = durationMs === undefined ? null : formatElapsed(durationMs)
  const after = d && (durationMs ?? 0) >= 1000 ? ` after ${d}` : ''
  const wait = waiting > 0 ? `Waiting for ${waiting} background task${waiting === 1 ? '' : 's'}` : ''
  const line = (lead: string, glyph: TurnLine['glyph'], opts: { cont?: boolean; detail?: string } = {}): TurnLine => {
    const text = `${lead}${wait ? ` · ${wait}` : ''}${opts.cont ? CONTINUE : ''}`
    return { text, title: opts.detail ? `${text}\n${opts.detail}` : text, glyph }
  }
  switch (reason?.kind) {
    case undefined:
      if (wait) return { text: wait, title: wait, glyph: null }
      return d ? { text: `Worked for ${d}`, title: `Worked for ${d}`, glyph: null } : null
    case 'stopped':
      return line(`Stopped by you${after}`, 'stop')
    case 'cut':
      return line(`Stopped for your message${after}`, 'send')
    case 'max-turns':
      return line(`Stopped at the ${reason.limit ? `${reason.limit}-turn` : 'turn'} limit${after}`, 'stop', { cont: true })
    case 'budget':
      return line(`Stopped at the ${reason.limit !== undefined ? `${formatCost(reason.limit)} ` : ''}budget limit${after}`, 'stop', { cont: true })
    case 'early':
      return line(`Turn ended early${after}`, 'stop', { cont: true, detail: reason.reason })
    case 'failed':
      return line(`Failed${after}`, 'warn')
    case 'unchecked': {
      const n = reason.count
      const ran = n ? `${n} action${n === 1 ? '' : 's'} not checked` : "Some actions weren't checked"
      return line(d ? `Worked for ${d} · ${ran}` : ran, 'warn', { detail: reason.detail })
    }
  }
}

/** A turn line as speech: its ` · ` joins become commas. */
export const spokenLine = (text: string): string => text.replace(/ · (.)/g, (_, c: string) => `, ${c.toLowerCase()}`)

/** The record of the turn that just ended, or none when a later prompt never got one (a hook blocked it). */
export function settledRecord(messages: readonly { role: string; turnEnd?: TurnRecord }[]): TurnRecord | undefined {
  const i = messages.findLastIndex((m) => m.turnEnd)
  return i < 0 || messages.slice(i + 1).some((m) => m.role === 'user') ? undefined : messages[i].turnEnd
}

/** What the side chat says when it settles, from its last turn record. A failure only borrows the
 *  record's line when that record is the failure, since a startup failure leaves the previous turn's. */
export function sideSpoken(rec: TurnRecord | undefined): Partial<Record<RunState, string>> {
  const line = rec && turnEndLine(rec.reason, rec.durationMs, 0)
  const text = line && spokenLine(line.text)
  const said = text ? `Side chat ${text[0].toLowerCase()}${text.slice(1)}` : 'Side chat finished'
  return { done: said, stopped: said, failed: rec?.reason?.kind === 'failed' ? said : 'Side chat failed', interrupted: 'Side chat ended' }
}

const VERB: Record<Exclude<WokenTask['status'], 'running'>, string> = { completed: 'finished', failed: 'failed', killed: 'stopped' }
const MONITOR_VERB: Record<Exclude<WokenTask['status'], 'running'>, string> = { completed: 'ended', failed: 'failed', killed: 'stopped' }

/** The caption over a turn that a background task's end or a running monitor started. Only a
 *  monitor is ever `running` here. */
export function wokenLine(tasks: WokenTask[]): { text: string; title: string } {
  if (tasks.length === 1) {
    const [t] = tasks
    if (t.status === 'running') return { text: `Woken by monitor: ${t.description}`, title: t.description }
    if (t.kind === 'monitor') return { text: `Monitor ${MONITOR_VERB[t.status]}: ${t.description}`, title: t.description }
    const lead = `Background ${t.kind} ${VERB[t.status]}`
    return { text: t.description ? `${lead}: ${t.description}` : lead, title: t.description || lead }
  }
  if (tasks.every((t) => t.status === 'running')) {
    return { text: `Woken by one of ${tasks.length} monitors`, title: tasks.map((t) => t.description).join('\n') }
  }
  const failed = tasks.filter((t) => t.status === 'failed').length
  return {
    text: failed ? `${tasks.length} background tasks ended, ${failed} failed` : `${tasks.length} background tasks finished`,
    title: tasks.map((t) => t.description || `Background ${t.kind}`).join('\n')
  }
}
