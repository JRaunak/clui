// Boundary: the pet's words (src/shared/pet-label.ts) over the adapter fork's real snapshots, main's speech gate
// (src/main/pet/speech.ts), and the label colours in pet.css (specs/M9-phrases.md).
import { readFileSync } from 'node:fs'
import { PetActivityAdapter, type Snapshot } from '../src/pet/lib/activity.mjs'
import { hearer, isPhrase, label, NOTICES, phraseOf, segments, SPOKEN, STATES, teller } from '../src/shared/pet-label.ts'
import { speech, type Said } from '../src/main/pet/speech.ts'
import { contrast } from '../src/renderer/src/lib/mermaid.ts'
import { equal, ok } from './support/harness.mjs'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')

function pet() {
  let now = 0
  let seq = 0
  const a = new PetActivityAdapter({ now: () => now })
  a.openSession('main')
  a.beginTurn('main', 'u1')
  const emit = (event: any): boolean => a.ingest({ handleId: 'main', turnId: 'u1', eventId: ++seq, event })
  return { a, emit, at: (ms: number) => void (now = ms), snap: (): Snapshot => a.snapshot() }
}

// Every semantic the fork can produce has a phrase or an explicit empty. The scan reads each expression the fork puts in
// a semantic slot (a `semantic:` value, cue's fourth argument, pose's second element), so a new literal or a new
// dynamic form fails here until it's worded.
{
  const src = read('../src/pet/lib/activity.mjs')
  const exprs: string[] = [...src.matchAll(/semantic:([^,}]+)/g)].map((m) => m[1])
  for (const m of src.matchAll(/this\.cue\(/g)) {
    let depth = 1
    let i = m.index! + m[0].length
    const args = ['']
    for (; depth; i++) {
      const c = src[i]
      if (c === '(') depth++
      if (c === ')' && !--depth) break
      if (c === ',' && depth === 1) args.push('')
      else args[args.length - 1] += c
    }
    exprs.push(args[3])
  }
  const pose = src.match(/const pose=.*\n.*\n.*\n/)![0]
  exprs.push(...[...pose.matchAll(/\[[^[\]]*?,([^\]]+)\]/g)].map((m) => m[1]))

  // The dynamic forms, as the fork can fill them.
  const EXPAND: Record<string, string[]> = {
    o: ['success', 'failed', 'stopped', 'not-run', 'budget', 'max-turns', 'early'],
    'tool-${outcome}': ['tool-failed', 'tool-stopped', 'tool-not-run'],
    'monitor-${o}': ['monitor-failed', 'monitor-stopped', 'monitor-ended'],
    'background-${o}': ['background-failed', 'background-stopped', 'background-success'],
    'workflow-${o}': ['workflow-failed', 'workflow-stopped', 'workflow-success'],
    'surface-${outcome}': ['surface-shown', 'surface-prepared', 'surface-deferred', 'surface-pane-closed', 'surface-unavailable'],
    'accepted-${kind}': ['accepted-file', 'accepted-image', 'accepted-folder']
  }
  const semantics = new Set<string>()
  for (const e of exprs) {
    const x = e.trim()
    if (/^\w+\.semantic$/.test(x)) continue
    const forms = [...x.matchAll(/`([a-z-]+\$\{\w+\})`/g)].map((m) => m[1])
    if (/^\w+$/.test(x)) forms.push(x)
    for (const f of forms) {
      ok(Object.hasOwn(EXPAND, f), `phrases: the fork's semantic form ${f} has a known expansion`)
      for (const s of EXPAND[f] ?? []) semantics.add(s)
    }
    for (const m of x.matchAll(/(?<!===)'([a-z]+(?:-[a-z]+)*)'/g)) semantics.add(m[1])
  }
  ok(semantics.size > 50, `phrases: the scan found the fork's semantics (${semantics.size})`)

  const tools = src.slice(src.indexOf('const TOOL_ACTIONS='), src.indexOf('const own=')) + src.slice(src.indexOf('export function actionForTool'), src.indexOf('export function attentionAction'))
  const ACTIONS: Record<string, string[]> = {
    'tool-running': [...new Set([...tools.matchAll(/(?<!===)'([a-z]+(?:-[a-z]+)*)'/g)].map((m) => m[1]))],
    'foreground-active': ['thinking', 'responding'],
    'request-pending': ['permission', 'ask-question', 'exit-plan-approval'],
    'mode-changed': ['enter-plan', 'exit-plan']
  }
  ok(ACTIONS['tool-running'].includes('bash') && ACTIONS['tool-running'].includes('generic-tool'), 'phrases: the scan found the tool actions')
  const u = pet().snap()
  for (const s of semantics) {
    const e = Object.hasOwn(STATES, s) ? STATES[s] : Object.hasOwn(NOTICES, s) ? NOTICES[s] : undefined
    if (s.startsWith('accepted-')) continue
    ok(e !== undefined, `phrases: ${s} has a phrase or an explicit empty`)
    if (typeof e !== 'object') continue
    ok(Object.hasOwn(ACTIONS, s), `phrases: ${s}'s actions are listed here`)
    for (const act of ACTIONS[s] ?? []) ok(!!phraseOf({ semantic: s, action: act }, u), `phrases: ${s} ${act} has a phrase`)
  }
  for (const s of ['idle', 'workflow-running', 'background-running', 'monitor-watching']) equal(STATES[s], '', `phrases: ${s} is an explicit empty`)
  for (const s of [...SPOKEN]) ok(semantics.has(s), `phrases: spoken ${s} is a semantic the fork produces`)

  // No trailing ellipsis, which would read as truncation, and no dashes.
  const all = [...Object.values(STATES), ...Object.values(NOTICES)].flatMap((e) => (typeof e === 'string' ? [e] : Object.values(e))).filter(Boolean)
  ok(all.every((p) => !/(\.\.\.|…|[-–—])/.test(p) && p[0] === p[0].toUpperCase()), 'phrases: sentence case, no ellipsis or dash')
}

// Every attention the fork can raise reads "Needs ...", seen or heard.
{
  const t = pet()
  for (const toolName of ['Bash', 'AskUserQuestion', 'ExitPlanMode', 'BrowserLogin', 'McpElicitation']) t.emit({ type: 'permission-request', requestId: toolName, toolName, toolUseId: `t-${toolName}`, input: {} })
  for (const mode of ['url', 'form']) t.emit({ type: 'elicitation-request', requestId: mode, request: { mode } })
  for (const type of ['site-request', 'login-request'] as const) t.a.browserEvent({ handleId: 'main', eventId: 100 + type.length, event: { type, requestId: type, tab: 1 } as any })
  const s = t.a.sessions.get('main') as any
  for (const c of s.attention.values()) {
    const p = phraseOf(c, t.snap())
    ok(!!p?.startsWith('Needs'), `attention: ${c.semantic} ${c.action} reads ${p}`)
  }
}

// Composition.
{
  const t = pet()
  t.emit({ type: 'tool-use-start', id: 'b', name: 'Bash' })
  equal(label(t.snap(), 3), 'Running a command', 'compose: a running tool')
  t.emit({ type: 'tool-use-start', id: 'g', name: 'Grep' })
  t.emit({ type: 'tool-result', toolUseId: 'g', isError: true })
  t.emit({ type: 'tool-use-start', id: 'm1', name: 'Monitor' })
  t.emit({ type: 'bg-task-started', taskId: 'mon', toolUseId: 'm1', taskType: 'monitor_ws', runId: 'r1' })
  t.emit({ type: 'permission-request', requestId: 'p1', toolName: 'Bash', toolUseId: 'b', input: {} })
  const u = t.snap()
  equal(label(u, 1), 'Needs approval', 'compose: S draws the attention alone')
  equal(label(u, 2), 'Needs approval · A step failed', 'compose: M adds the notice')
  equal(label(u, 3), 'Needs approval · A step failed · Watching (1)', 'compose: L adds the background')
  t.emit({ type: 'permission-request', requestId: 'p2', toolName: 'Bash', toolUseId: 'b', input: {} })
  equal(segments(t.snap())[0], 'Needs approval (2)', 'compose: the count past one')
  const odd = { ...u, primary: { ...u.primary, semantic: 'brand-new-ask', action: 'permission' } }
  equal(segments(odd)[0], 'Needs you', 'compose: an attention semantic with no phrase still reads as attention')
}
{
  const t = pet()
  t.emit({ type: 'result', isError: false })
  equal(label(t.snap(), 3), 'Done', 'compose: a notice that won primary appears once')
  t.at(1400)
  equal(label(t.snap(), 3), '', 'compose: idle with nothing else clears the label')
  t.emit({ type: 'bg-task-started', taskId: 'bg', taskType: 'local_bash', runId: 'r1' })
  t.at(1500)
  equal(label(t.snap(), 3), 'Background work (1)', 'compose: background alone')
  ok(t.a.acknowledgeInsertion({ handleId: 'main', dropId: 'd', items: [{ id: 'f', kind: 'file' }, { id: 'i', kind: 'image' }] }), 'compose: the drop is acknowledged')
  equal(label(t.snap(), 3), 'Added: image, file · Background work (1)', 'compose: a drop reads its kinds once, newest first as the adapter has them')
}

// What the pet tells main to speak: each episode once, attention over notices, never a tool's own outcome.
{
  const t = pet()
  const hear = hearer()
  t.emit({ type: 'tool-use-start', id: 'g', name: 'Grep' })
  equal(hear(t.snap()), null, 'hear: a tool phrase is never spoken')
  t.emit({ type: 'tool-result', toolUseId: 'g', isError: true })
  equal(hear(t.snap()), null, "hear: a tool's failure is never spoken")
  t.emit({ type: 'permission-request', requestId: 'p1', toolName: 'Bash', toolUseId: 'x', input: {} })
  equal(JSON.stringify(hear(t.snap())), JSON.stringify({ phrase: 'Needs approval', attention: true }), 'hear: a new attention is spoken')
  equal(hear(t.snap()), null, 'hear: the same attention episode is spoken once')
  t.a.resolveAttention('main', 'p1')
  t.emit({ type: 'result', isError: false })
  equal(hear(t.snap())?.phrase, 'Done', 'hear: the turn end is spoken')
  equal(hear(t.snap()), null, 'hear: and only once')
  t.at(2000)
  t.a.beginTurn('main', 'u2')
  t.a.ingest({ handleId: 'main', turnId: 'u2', eventId: 50, event: { type: 'result', isError: false } as any })
  equal(hear(t.snap())?.phrase, 'Done', 'hear: a second Done is a new episode, spoken again')
  t.a.ingest({ handleId: 'main', turnId: 'u2', eventId: 51, event: { type: 'permission-mode-changed', mode: 'plan' } as any })
  equal(hear(t.snap()), null, 'hear: a mode change is never spoken')
}
{
  const t = pet()
  const hear = hearer()
  t.emit({ type: 'result', isError: false })
  t.emit({ type: 'permission-request', requestId: 'p1', toolName: 'Bash', toolUseId: 'x', input: {} })
  equal(hear(t.snap())?.attention, true, 'hear: an attention arriving with a notice wins')
  equal(hear(t.snap()), null, 'hear: the notice it beat stays unsaid')
}

// A dismiss's hold: kept, the last label stays while the state under it empties; blank, nothing shows and a spoken
// notice that lands meanwhile stays unsaid. A release goes back to the state and its speech.
{
  const t = pet()
  const said: string[] = []
  const tell = teller((u) => void said.push(u.phrase))
  t.emit({ type: 'result', isError: false })
  equal(tell.words(t.snap(), 1), 'Done', 'tell: the label, spoken on the way')
  tell.hold(true)
  t.a.closeSession('main')
  equal(tell.words(t.snap(), 1), 'Done', 'tell: kept through a hold while the state empties')
  equal(tell.words(null, 1), 'Done', 'tell: and with no state at all')
  tell.release()
  const u = pet()
  u.emit({ type: 'tool-use-start', id: 'g', name: 'Grep' })
  ok(!!tell.words(u.snap(), 1), 'tell: released, it draws the state again')
  tell.hold(false)
  u.emit({ type: 'result', isError: false })
  equal(tell.words(u.snap(), 1), '', 'tell: a blank hold draws nothing')
  equal(said.join(), 'Done', 'tell: and speaks nothing')
  tell.release()
  equal(tell.words(u.snap(), 1), 'Done', 'tell: released, the state shows again')
}

// Main's gate: one a second, the newest held, attention never displaced by a notice, nothing while Clui is behind.
{
  let now = 0
  let focused = true
  const timers: { at: number; fn: () => void }[] = []
  const sent: string[] = []
  const say = speech({ focused: () => focused, send: (s) => void sent.push(s.text), now: () => now, timer: (fn, ms) => void timers.push({ at: now + ms, fn }) })
  const run = (ms: number): void => {
    now = ms
    for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) if (t.at <= ms) t.fn()
      else timers.push(t)
  }
  const u = (text: string, attention = false): Said => ({ text, handle: 'h', attention })
  say(u('Clud: Done'))
  equal(sent.join('|'), 'Clud: Done', 'gate: the first goes at once')
  now = 200
  say(u('Clud: Session ended'))
  now = 300
  say(u('Clud: Monitor event'))
  run(999)
  equal(sent.length, 1, 'gate: nothing more inside the second')
  run(1000)
  equal(sent.join('|'), 'Clud: Done|Clud: Monitor event', 'gate: the newest pending goes when the second ends')
  now = 1100
  say(u('Clud: Needs approval', true))
  now = 1200
  say(u('Clud: Done'))
  run(2000)
  equal(sent.at(-1), 'Clud: Needs approval', 'gate: a notice never displaces a held attention')
  now = 2100
  say(u('Clud: Done'))
  now = 2200
  say(u('Clud: Needs an answer', true))
  run(3000)
  equal(sent.at(-1), 'Clud: Needs an answer', 'gate: an attention displaces a held notice')
  const n = sent.length
  focused = false
  run(5000)
  say(u('Clud: Done'))
  equal(sent.length, n, 'gate: dropped while Clui is behind')
  focused = true
  run(6000)
  equal(sent.length, n, 'gate: and never queued for the refocus')
  say(u('Clud: Done'))
  now = 6100
  say(u('Clud: Failed'))
  focused = false
  run(7000)
  equal(sent.length, n + 1, 'gate: one held when Clui went behind is dropped')
}

// The validator main runs on every phrase the pet sends.
{
  for (const p of ['Done', 'Needs approval', 'Needs approval (3)', 'Needs you (2)', 'Added: file, image', 'Monitor event, source unclear']) ok(isPhrase(p), `phrase: ${p} passes`)
  for (const p of ['', 'rm -rf ~', 'Done (2)', 'Needs approval (0)', 'Needs approval (01)', 'Added: secret.txt', 'Added: file, ', 'Needs a login\n', 7, null, ['Done']]) ok(!isPhrase(p), `phrase: ${JSON.stringify(p)} is refused`)
}

// pet.css: the label's colours reach 4.5:1 in both appearances, and the hairline under prefers-contrast is the ink.
{
  const css = read('../src/renderer/pet.css')
  const vars = (block: string): Record<string, string> => Object.fromEntries([...block.matchAll(/--pet-label-(\w+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]))
  const light = vars(css.slice(css.indexOf(':root'), css.indexOf('@media (prefers-color-scheme: dark)')))
  const dark = { ...light, ...vars(css.slice(css.indexOf('@media (prefers-color-scheme: dark)'), css.indexOf('.label {'))) }
  ok(!!light.bg && !!light.ink && light.bg !== dark.bg && light.ink !== dark.ink, 'contrast: dark declares its own label colours')
  for (const [name, v] of [['light', light], ['dark', dark]] as const)
    ok(contrast(v.ink, v.bg) >= 4.5, `contrast: ${name} label text ${v.ink} on ${v.bg} is ${contrast(v.ink, v.bg).toFixed(2)}:1`)
  ok(/prefers-contrast: more\)\s*\{\s*\.label\s*\{[^}]*inset 0 0 0 1px var\(--pet-label-ink\)/.test(css), 'contrast: more contrast draws the hairline in the ink')
  ok(!/transition|animation/.test(css), 'motion: pet.css animates nothing')
}
