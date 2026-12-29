/**
 * The pet's words (specs/M9-phrases.md): a phrase per adapter semantic and action, the label the pet draws from them,
 * and what main may speak. Only these phrases leave the pet page; no tool input, path, title or transcript feeds them.
 * Shared because main checks every phrase the pet sends against this table.
 */
import type { Snapshot } from '../pet/lib/activity.mjs'
import type { CompanionSize } from './settings'

type Entry = string | Readonly<Record<string, string>>

/** `tool-running`, by the action the adapter picked for the tool. */
const TOOLS = {
  'read-document': 'Reading',
  'read-scroll': 'Reading a web page',
  'content-search': 'Searching',
  'file-search': 'Finding files',
  'write-edit': 'Editing',
  bash: 'Running a command',
  'tool-search': 'Looking up tools',
  skill: 'Using a skill',
  tasks: 'Managing tasks',
  schedule: 'Scheduling',
  worktree: 'Switching worktree',
  'enter-plan': 'Entering plan mode',
  'exit-plan': 'Leaving plan mode',
  'send-message': 'Sending a message',
  workflow: 'Starting a workflow',
  'surface-inspect': 'Inspecting',
  'launch-agent': 'Starting an agent',
  'wait-mixed': 'Waiting for results',
  diff: 'Reading changes',
  browser: 'Using the browser',
  mcp: 'Using an MCP tool',
  'generic-tool': 'Using a tool'
}

/** What a session is doing. Empty where the background segment already says it. Attention phrases start "Needs". */
export const STATES: Readonly<Record<string, Entry>> = {
  idle: '',
  'foreground-active': { thinking: 'Thinking', responding: 'Replying' },
  'tool-running': TOOLS,
  'permission-checking': 'Checking permission',
  compacting: 'Compacting',
  'api-retrying': 'Retrying request',
  'workflow-running': '',
  'background-running': '',
  'monitor-watching': '',
  'request-pending': { permission: 'Needs approval', 'ask-question': 'Needs an answer', 'exit-plan-approval': 'Needs plan review' },
  'login-required': 'Needs a login',
  'browser-login-request': 'Needs a login',
  'elicitation-url': 'Needs a link opened',
  'elicitation-form': 'Needs an answer',
  'browser-site-request': 'Needs site access'
}

/** The adapter's finite cues. `accepted-*` aren't here: they read as the kinds added (`added`). */
export const NOTICES: Readonly<Record<string, Entry>> = {
  success: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  'not-run': "Didn't run",
  'tool-failed': 'A step failed',
  'tool-stopped': 'A step stopped',
  'tool-not-run': "A step didn't run",
  budget: 'Hit budget limit',
  'max-turns': 'Hit turn limit',
  early: 'Ended early',
  'rate-limit-rejected': 'Rate limited',
  'compaction-failed': 'Compaction failed',
  'surface-shown': 'Shown in Clui',
  'surface-prepared': 'Ready, not shown',
  'surface-deferred': 'Shows on session open',
  'surface-pane-closed': 'Ready, pane closed',
  'surface-unavailable': 'Pane unavailable',
  'monitor-ended': 'Monitor ended',
  'monitor-ended-unknown': 'Monitor not running',
  'monitor-failed': 'Monitor failed',
  'monitor-stopped': 'Monitor stopped',
  'monitor-wake': 'Monitor event',
  'monitor-wake-unattributed': 'Monitor event, source unclear',
  'background-success': 'Background work done',
  'background-failed': 'Background work failed',
  'background-stopped': 'Background work stopped',
  'background-ended-unknown': 'Background status unknown',
  'workflow-success': 'Workflow done',
  'workflow-failed': 'Workflow failed',
  'workflow-stopped': 'Workflow stopped',
  'workflow-started': 'Started a workflow',
  'process-ended': 'Session ended',
  'process-ended-unknown': 'Session lost',
  'process-failed': 'Session failed',
  'process-error': 'Session error',
  'prompt-not-run': "Prompt didn't run",
  'agent-launched': 'Started an agent',
  'peer-message-received': 'Message received',
  'task-list-changed': 'Tasks updated',
  'mode-changed': { 'enter-plan': 'Plan mode on', 'exit-plan': 'Plan mode off' }
}

/** For an attention semantic with no phrase of its own, so attention always reads as attention. */
export const NEEDS_YOU = 'Needs you'

/** Turn ends, and session and background terminals: the notices main speaks. Everything else stays unspoken. */
export const SPOKEN: ReadonlySet<string> = new Set([
  'success', 'failed', 'stopped', 'not-run', 'budget', 'max-turns', 'early', 'rate-limit-rejected', 'prompt-not-run',
  'compaction-failed', 'process-ended', 'process-ended-unknown', 'process-failed', 'process-error', 'monitor-ended',
  'monitor-ended-unknown', 'monitor-failed', 'monitor-stopped', 'monitor-wake', 'monitor-wake-unattributed',
  'background-success', 'background-failed', 'background-stopped', 'background-ended-unknown', 'workflow-success',
  'workflow-failed', 'workflow-stopped', 'accepted-file', 'accepted-image', 'accepted-folder'
])

/** Visible segments per companion size: attention and work first, so they never lose to a count. */
export const SEGMENTS: Record<CompanionSize, number> = { s: 1, m: 2, l: 3 }

type Cue = { semantic: string; action: string }

const lookup = (t: Readonly<Record<string, Entry>>, c: Cue): string | undefined => {
  const e = Object.hasOwn(t, c.semantic) ? t[c.semantic] : undefined
  return typeof e === 'string' || e === undefined ? e : Object.hasOwn(e, c.action) ? e[c.action] : undefined
}

/** The kinds a drop added, as the adapter words them, over every drop notice showing. */
const added = (u: Snapshot): string =>
  `Added: ${[...new Set(u.notices.filter((n) => n.semantic.startsWith('accepted-')).map((n) => n.semantic.slice(9)))].join(', ')}`

/** The phrase for a primary or a notice; undefined for a semantic the tables don't know. */
export const phraseOf = (c: Cue, u: Snapshot): string | undefined =>
  c.semantic.startsWith('accepted-') ? added(u) : (lookup(STATES, c) ?? lookup(NOTICES, c))

function state(u: Snapshot): string {
  const p = phraseOf(u.primary, u) ?? ''
  if (!u.attentionCount) return p
  const needs = p.startsWith('Needs') ? p : NEEDS_YOU
  return u.attentionCount > 1 ? `${needs} (${u.attentionCount})` : needs
}

/** State, the newest notice that isn't already the state, then background: empty and duplicate segments dropped. */
export function segments(u: Snapshot): string[] {
  const s = state(u)
  const notice = u.notices.map((n) => phraseOf(n, u)).find((p) => !!p && p !== s) ?? ''
  const bg = u.monitors.length ? `Watching (${u.monitors.length})` : u.backgroundCount ? `Background work (${u.backgroundCount})` : ''
  return [...new Set([s, notice, bg])].filter(Boolean)
}

/** The label drawn with at most `max` segments, joined as the adapter joins its own. Empty clears it. */
export const label = (u: Snapshot, max: number): string => segments(u).slice(0, max).join(' · ')

export type Utterance = { phrase: string; attention: boolean }

/**
 * What to speak from each new snapshot: a new attention episode's state segment, else the newest new notice main
 * speaks. Every episode is heard once, spoken or not, so a notice that came in with an attention stays unsaid.
 */
export function hearer(): (u: Snapshot) => Utterance | null {
  const heard = new Set<string>()
  const fresh = (episode: string): boolean => {
    if (heard.has(episode)) return false
    heard.add(episode)
    if (heard.size > 512) heard.delete(heard.values().next().value!)
    return true
  }
  return (u) => {
    let notice: string | undefined
    for (const n of u.notices) if (fresh(n.episode) && SPOKEN.has(n.semantic)) notice ??= phraseOf(n, u)
    if (u.primary.owner === 'attention' && fresh(u.primary.episode)) return { phrase: state(u), attention: true }
    return notice ? { phrase: notice, attention: false } : null
  }
}

/**
 * The label drawn from each snapshot, speaking what `hearer` picks on the way. `hold` freezes it for a dismiss, at what
 * it last drew or blank, and silent either way until `release`.
 */
export function teller(speak: (u: Utterance) => void): { words(u: Snapshot | null, max: number): string; hold(keep: boolean): void; release(): void } {
  const hear = hearer()
  let drawn = ''
  let held: string | null = null
  return {
    words(u, max) {
      if (held !== null) return held
      if (!u) return (drawn = '')
      const said = hear(u)
      if (said) speak(said)
      return (drawn = label(u, max))
    },
    hold(keep) {
      held = keep ? drawn : ''
    },
    release() {
      held = null
    }
  }
}

const leaves = (t: Readonly<Record<string, Entry>>): string[] => Object.values(t).flatMap((e) => (typeof e === 'string' ? [e] : Object.values(e)))
const WORDS: ReadonlySet<string> = new Set([...leaves(STATES), ...leaves(NOTICES), NEEDS_YOU].filter(Boolean))

/** A phrase this table can produce as one segment, which is all the pet may send main to speak. */
export function isPhrase(v: unknown): v is string {
  if (typeof v !== 'string') return false
  if (/^Added: (file|image|folder)(, (file|image|folder)){0,2}$/.test(v)) return true
  const base = v.replace(/ \([1-9]\d{0,3}\)$/, '')
  return WORDS.has(base) && (base === v || base.startsWith('Needs'))
}
