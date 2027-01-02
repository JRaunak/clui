// Boundary: the pet renderer's clock (src/renderer/pet/clock.ts) and host arbiter (arbiter.ts) driving the adapter
// fork and the vendored player on real manifests. Time and timers are fake; `draws` is everything the clock asked the
// canvas to draw. M1.6's arbiter checks for the rows that exist (hatch, swap, dismiss) live here.
import { readFileSync } from 'node:fs'
import { PetActivityAdapter, PetActivityPlayer } from '../src/pet/lib/activity.mjs'
import { arbiter, type Arbiter } from '../src/renderer/pet/arbiter.ts'
import { startClock, type Clock, type Stills } from '../src/renderer/pet/clock.ts'
import { label } from '../src/shared/pet-label.ts'
import { equal, ok } from './support/harness.mjs'

const json = (path: string): any => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const manifest = json('./fixtures/pets/packages/clud-runtime-q100-pets57-v2/manifest.json')
const claudia = json('./fixtures/pets/packages/claudia-runtime-q100-pets-v2-selected-v1/manifest.json')
const stills: Stills = json('../src/pet/vendor/upstream/reduced-motion-map.json').avatars.clud

let now = 0
let timers: { at: number; fn: () => void }[] = []
let fired = 0
const timer = (fn: () => void, ms: number): (() => void) => {
  const t = { at: now + ms, fn }
  timers.push(t)
  return () => {
    timers = timers.filter((x) => x !== t)
  }
}
function advance(ms: number): void {
  const end = now + ms
  for (;;) {
    const t = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
    if (!t) break
    timers = timers.filter((x) => x !== t)
    now = t.at
    fired++
    t.fn()
  }
  now = end
}

const arbiterOf = arbiter

function pet({ outcomeMs = 1400, reduced = false, arbiter = false } = {}) {
  now = 0
  timers = []
  fired = 0
  const a = new PetActivityAdapter({ now: () => now, outcomeMs })
  a.openSession('main', { generation: 1 })
  let seq = 0
  const turn = (): void => a.beginTurn('main', 'u1')
  const emit = (event: any): boolean => a.ingest({ handleId: 'main', generation: 1, turnId: 'u1', eventId: ++seq, event })
  let player: PetActivityPlayer
  const src: Arbiter | null = arbiter ? arbiterOf(a, () => player.player) : null
  const draws: { source: string; index: number; label: string; action: string }[] = []
  let gone = 0
  const start = (m: any): Clock => {
    player = new PetActivityPlayer(m, src ?? a)
    return startClock({
      player,
      adapter: a,
      now: () => now,
      timer,
      stills: reduced ? stills : null,
      label: (s) => label(s, 3),
      draw: (f, label) => draws.push({ source: f.source, index: f.index, label, action: player.player.id }),
      dismissed: () => void gone++
    })
  }
  const t = {
    a,
    turn,
    emit,
    src,
    draws,
    clock: start(manifest),
    get player() {
      return player
    },
    /** How many times the clock reported a finished dismiss. */
    get gone() {
      return gone
    },
    /** What the player would be given now; the arbiter's own check, as the next update makes it. */
    presented: () => src!.snapshot(now).primary,
    /** The page's swap: a new player on the same adapter and arbiter, and its hatch. */
    swap(m: any) {
      t.clock.stop()
      src!.request('swap')
      t.clock = start(m)
    }
  }
  return t
}

// A static hold with no end: the permission's entry plays out, then nothing draws until the notice's deadline.
{
  const t = pet({ outcomeMs: 5000 })
  t.turn()
  t.emit({ type: 'tool-use-start', id: 'b1', name: 'Bash' })
  t.emit({ type: 'permission-request', requestId: 'r1', toolName: 'Bash', toolUseId: 'b2' })
  t.emit({ type: 'tool-result', toolUseId: 'b1', isError: true })
  t.clock.poke()
  advance(2000)
  equal(t.player.player.phaseName, 'hold', 'hold: the permission settled into its static hold')
  const held = t.draws.length
  ok(held > 2, 'hold: the entry animated')
  equal(t.draws.at(-1)?.label, 'Needs approval · A step failed', 'hold: the failed step shows beside the ask')
  equal(timers.length, 1, 'hold: one wake pending')
  equal(timers[0]?.at, 5000, 'hold: and it is the notice deadline, not a frame')
  advance(2999)
  equal(t.draws.length, held, 'hold: nothing drew between deadlines')
  advance(1)
  equal(t.draws.length, held + 1, 'hold: the deadline drew once')
  equal(t.draws.at(-1)?.label, 'Needs approval', 'hold: with the notice gone')
  equal(timers.length, 0, 'hold: then no wake at all')
  advance(60_000)
  equal(t.draws.length, held + 1, 'hold: and nothing more draws')
  t.clock.stop()
}

// Reduced motion switched live: one still, then no frame wakes; motion back animates again.
{
  const t = pet()
  advance(1700)
  const moving = t.draws.length
  ok(moving >= 6, 'reduce: idle animates at its frame boundaries')
  equal(t.draws.at(-1)?.index, 1, 'reduce: on an idle frame other than the still')
  t.clock.reduce(stills)
  equal(t.draws.length, moving + 1, 'reduce: switching draws once')
  equal(`${t.draws.at(-1)?.source}/${t.draws.at(-1)?.index}`, `${stills.actions.idle.frame.source}/${stills.actions.idle.frame.index}`, 'reduce: the idle still')
  equal(timers.length, 0, 'reduce: idle loops with no wake pending')
  advance(10_000)
  equal(t.draws.length, moving + 1, 'reduce: nothing draws while still')
  t.clock.reduce(null)
  equal(timers.length, 1, 'reduce: motion back schedules the next frame')
  advance(1440)
  ok(t.draws.length >= moving + 7, 'reduce: and animates')
  t.clock.stop()
}

// Reduced motion: hatch completes on its own sample end, with no event, poke or frame wake. Petting has no arbiter
// row until M13; its reduced-motion check comes with it.
{
  const t = pet({ reduced: true, arbiter: true })
  const still = (id: string): string => `${stills.actions[id].frame.source}/${stills.actions[id].frame.index}`
  const seen = (): string[] => t.draws.map((d) => `${d.source}/${d.index}`)
  fired = 0
  const from = t.draws.length
  t.src!.request('hatch')
  t.clock.poke()
  equal(t.player.player.id, 'hatch', 'reduced hatch: playing')
  advance(1779)
  equal(t.player.player.id, 'hatch', 'reduced hatch: not done before its sample ends')
  advance(1)
  equal(t.player.player.id, 'idle', 'reduced hatch: done at its sample end')
  equal(t.presented().action, 'idle', 'reduced hatch: and no longer presented')
  equal(fired, 1, 'reduced hatch: in one wake')
  ok(seen().slice(from).every((f) => f === still('hatch') || f === still('idle')), 'reduced hatch: drew only its still and idle\'s')
  equal(timers.length, 0, 'reduced hatch: no wake after')
  t.clock.stop()
}

// A finite host action ending over work goes straight to the work: no idle frame between (M1.6 hatch>idle>bash).
{
  const t = pet({ arbiter: true })
  t.src!.request('hatch')
  t.clock.poke()
  t.turn()
  t.emit({ type: 'tool-use-start', id: 'b1', name: 'Bash' })
  t.clock.poke()
  const from = t.draws.findIndex((d) => d.action === 'hatch')
  advance(1780)
  equal(t.player.player.id, 'bash', 'hatch>bash: the wake that ends hatch already starts bash')
  advance(1220)
  const after = t.draws.slice(from).map((d) => d.action)
  ok(from >= 0 && after.includes('bash'), 'hatch>bash: hatch drew, then bash')
  ok(!after.includes('idle'), `hatch>bash: no idle frame between (${[...new Set(after)].join('>')})`)
  t.clock.stop()
}

// Work and attention arriving during a hatch wait for it, while underlying follows them; then the attention, with no
// idle frame between (M1.6).
{
  const t = pet({ arbiter: true })
  t.src!.request('hatch')
  t.clock.poke()
  t.turn()
  t.emit({ type: 'tool-use-start', id: 'b1', name: 'Bash' })
  t.emit({ type: 'permission-request', requestId: 'r1', toolName: 'Bash', toolUseId: 'b2' })
  t.clock.poke()
  const from = t.draws.length
  advance(1000)
  equal(t.player.player.id, 'hatch', 'hatch over attention: the hatch keeps playing')
  equal(t.src!.underlying?.primary.owner, 'attention', 'hatch over attention: underlying is the permission meanwhile')
  advance(780)
  equal(t.player.player.id, t.src!.underlying?.primary.action, 'hatch over attention: then the permission')
  ok(!t.draws.slice(from).some((d) => d.action === 'idle'), 'hatch over attention: no idle frame between')
  t.clock.stop()
}

// A swap replaces the player and keeps the session: the new avatar hatches, then the work under it resumes.
{
  const t = pet({ arbiter: true })
  t.turn()
  t.emit({ type: 'tool-use-start', id: 'b1', name: 'Bash' })
  t.clock.poke()
  advance(500)
  equal(t.player.player.id, 'bash', 'swap: bash before')
  t.swap(claudia)
  equal(t.player.player.manifest.avatarId, 'claudia', 'swap: the new avatar plays')
  equal(t.player.player.id, 'hatch', 'swap: and hatches')
  equal(t.src!.underlying?.primary.action, 'bash', 'swap: over the same session state')
  const from = t.draws.length
  for (let i = 0; i < 400 && t.player.player.id === 'hatch'; i++) advance(20)
  equal(t.player.player.id, 'bash', 'swap: then bash resumes')
  ok(!t.draws.slice(from).some((d) => d.action === 'idle'), 'swap: with no idle frame between')
  t.clock.stop()
}

// Dismiss outranks every other row and cuts in over work; done, it holds the terminal frame and is reported once, and
// only the next pin's hatch ends it.
{
  const t = pet({ arbiter: true })
  const terminal = manifest.reviewTransitionPolicy.dismiss.terminalFrame
  t.turn()
  t.emit({ type: 'tool-use-start', id: 'b1', name: 'Bash' })
  t.clock.poke()
  advance(500)
  equal(t.player.player.id, 'bash', 'dismiss: bash before')
  t.src!.request('dismiss')
  t.clock.poke()
  t.src!.request('hatch')
  t.src!.request('swap')
  equal(t.presented().action, 'dismiss', 'dismiss: a hatch or swap asked meanwhile is refused')
  for (let i = 0; i < 400 && !t.gone; i++) advance(20)
  equal(t.gone, 1, 'dismiss: reported done')
  ok(t.draws.some((d) => d.action === 'dismiss'), 'dismiss: it played')
  equal(`${t.draws.at(-1)?.source}/${t.draws.at(-1)?.index}`, `${terminal.source}/${terminal.index}`, 'dismiss: and the terminal frame shows')
  const n = t.draws.length
  advance(10_000)
  equal(t.gone, 1, 'dismiss: reported once')
  ok(t.presented().action === 'dismiss' && t.draws.length === n, 'dismiss: never done on its own, nothing else drawn')
  t.src!.request('hatch')
  t.clock.poke()
  equal(t.player.player.id, 'hatch', 'dismiss: the next pin hatches over it')
  t.clock.stop()
}

// Reduced motion: dismiss completes on its sample end with no event, poke or frame wake, and shows the terminal frame.
{
  const t = pet({ reduced: true, arbiter: true })
  const d = manifest.actions.dismiss.phases
  const total = [...d.entry.durationsMs, ...d.sample.durationsMs].reduce((x: number, y: number) => x + y, 0)
  const terminal = manifest.reviewTransitionPolicy.dismiss.terminalFrame
  fired = 0
  t.src!.request('dismiss')
  t.clock.poke()
  equal(t.player.player.id, 'dismiss', 'reduced dismiss: playing')
  advance(total - 1)
  equal(t.gone, 0, 'reduced dismiss: not done before its sample ends')
  advance(1)
  equal(t.gone, 1, 'reduced dismiss: done at its sample end')
  equal(fired, 2, 'reduced dismiss: in two wakes, its entry end and its sample end')
  equal(`${t.draws.at(-1)?.source}/${t.draws.at(-1)?.index}`, `${terminal.source}/${terminal.index}`, 'reduced dismiss: the terminal frame shows')
  equal(timers.length, 0, 'reduced dismiss: no wake after')
  t.clock.stop()
}

// A finite notice expires at its deadline with nothing else happening.
{
  const t = pet({ arbiter: true })
  t.turn()
  t.emit({ type: 'result', isError: false })
  t.clock.poke()
  equal(t.src!.underlying?.notices.map((n) => n.semantic).join(), 'success', 'notice: showing')
  fired = 0
  advance(1400)
  equal(t.src!.underlying?.notices.length, 0, 'notice: gone at its deadline with no event')
  equal(t.draws.at(-1)?.label, '', 'notice: and its words with it')
  ok(fired > 0, 'notice: on the clock alone')
  t.clock.stop()
}

// A permission with no background work keeps the attention presented, and its words come from attentionCount: the
// adapter's statusLabel is empty for it.
{
  const t = pet({ arbiter: true })
  t.turn()
  t.emit({ type: 'permission-request', requestId: 'r1', toolName: 'Bash', toolUseId: 'b1' })
  t.clock.poke()
  advance(30_000)
  const u = t.src!.underlying!
  ok(u.attentionCount === 1 && u.backgroundCount === 0 && u.statusLabel === '', 'attention: one ask, no background, no status label')
  equal(t.presented().owner, 'attention', 'attention: still presented')
  equal(t.player.player.id, u.primary.action, 'attention: and playing')
  t.clock.stop()
}

// A long sleep with the renderer's clock stopped (M1.10): the notice showing at suspend never shows after resume.
{
  const t = pet()
  t.turn()
  t.emit({ type: 'result', isError: false })
  t.clock.poke()
  advance(500)
  equal(t.draws.at(-1)?.label, 'Done', 'sleep: the notice shows')
  t.clock.suspend()
  const end = t.player.player.phase().durationsMs.reduce((x, y) => x + y, 0)
  ok(timers.length === 1 && timers[0]!.at === now + end - t.player.player.elapsed, 'sleep: only the sample end stays scheduled')
  const from = t.draws.length
  advance(1)
  t.clock.resume()
  ok(t.draws.length > from, 'sleep: resume drew')
  ok(t.draws.slice(from).every((d) => d.label === ''), 'sleep: nothing after resume carries the old notice')
  equal(t.a.snapshot().notices.length, 0, 'sleep: the notice ended')
  ok(!timers.some((x) => x.at === 1400), 'sleep: no wake waits on its old deadline')
  t.clock.stop()
}

// A notice cued between suspend and resume isn't spent unseen, even if the renderer's clock ran meanwhile.
{
  const t = pet()
  t.clock.suspend()
  advance(100)
  t.turn()
  t.emit({ type: 'result', isError: false })
  t.clock.poke()
  advance(1500)
  equal(t.a.snapshot().notices.length, 1, 'buffered: its lease held while asleep')
  t.clock.resume()
  equal(t.draws.at(-1)?.label, 'Done', 'buffered: shown at resume')
  advance(1399)
  equal(t.draws.at(-1)?.label, 'Done', 'buffered: for its whole lease')
  advance(1)
  equal(t.draws.at(-1)?.label, '', 'buffered: and gone when the lease restarted at resume ends')
  t.clock.stop()
}

// A clock started between main's suspend and resume facts (an avatar swap) starts asleep: the lease that ran out
// before the suspend stays unpruned until resume, and an awake clock would wake on it every 0 ms.
{
  const t = pet()
  t.turn()
  t.emit({ type: 'result', isError: false })
  t.clock.poke()
  t.clock.suspend()
  advance(5000)
  t.clock.stop()
  timers = []
  const c = startClock({ player: new PetActivityPlayer(manifest, t.a), adapter: t.a, now: () => now, timer, label: (s) => label(s, 3), draw: () => {}, asleep: true })
  ok(timers.length > 0 && timers.every((x) => x.at > now), 'asleep: a clock started suspended never wakes on the spent lease')
  c.resume()
  equal(t.a.snapshot().notices.length, 0, 'asleep: resume ends the notice showing at suspend')
  c.stop()
}

// Teardown cancels the pending wake and later pokes do nothing.
{
  const t = pet()
  ok(timers.length === 1, 'stop: a frame wake is pending')
  t.clock.stop()
  equal(timers.length, 0, 'stop: cancelled')
  const n = t.draws.length
  t.clock.poke()
  advance(5000)
  equal(t.draws.length, n, 'stop: nothing draws after')
}
