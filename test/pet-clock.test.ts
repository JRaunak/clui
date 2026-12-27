// Boundary: the pet renderer's clock (src/renderer/pet/clock.ts) driving the adapter fork and the vendored player on
// clud's real manifest. Time and timers are fake; `draws` is everything the clock asked the canvas to draw.
import { readFileSync } from 'node:fs'
import { PetActivityAdapter, PetActivityPlayer } from '../src/pet/lib/activity.mjs'
import { startClock, type Stills } from '../src/renderer/pet/clock.ts'
import { equal, ok } from './support/harness.mjs'

const json = (path: string): any => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const manifest = json('./fixtures/pets/packages/clud-runtime-q100-pets57-v2/manifest.json')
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

/** Stands in for M9's arbiter: one host candidate, done once the player has been on it and moved off. */
function host(a: PetActivityAdapter) {
  let want: { action: string; episode: string } | null = null
  let seen = false
  let n = 0
  const src = {
    tp: null as any,
    now: () => now,
    endings: a.endings,
    request(action: string) {
      want = { action, episode: `host/${action}/${++n}` }
      seen = false
    },
    busy: () => !!want,
    snapshot(at: number) {
      const u = a.snapshot(at)
      if (want) {
        const on = src.tp.episode === want.episode || src.tp.pending?.episode === want.episode
        if (on) seen = true
        else if (seen) want = null
      }
      return want ? { ...u, primary: { ...u.primary, ...want, owner: 'notice' } } : u
    }
  }
  return src
}

function pet({ outcomeMs = 1400, reduced = false, arbiter = false } = {}) {
  now = 0
  timers = []
  fired = 0
  const a = new PetActivityAdapter({ now: () => now, outcomeMs })
  a.openSession('main', { generation: 1 })
  let seq = 0
  const turn = (): void => a.beginTurn('main', 'u1')
  const emit = (event: any): boolean => a.ingest({ handleId: 'main', generation: 1, turnId: 'u1', eventId: ++seq, event })
  const src = arbiter ? host(a) : null
  const player = new PetActivityPlayer(manifest, src ?? a)
  if (src) src.tp = player.player
  const draws: { source: string; index: number; label: string; action: string }[] = []
  const clock = startClock({
    player,
    adapter: a,
    now: () => now,
    timer,
    stills: reduced ? stills : null,
    label: (s) => s.statusLabel,
    draw: (f, label) => draws.push({ source: f.source, index: f.index, label, action: player.player.id })
  })
  return { a, turn, emit, src, player, draws, clock }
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
  equal(t.draws.at(-1)?.label, 'Failed', 'hold: the failed notice is showing')
  equal(timers.length, 1, 'hold: one wake pending')
  equal(timers[0]?.at, 5000, 'hold: and it is the notice deadline, not a frame')
  advance(2999)
  equal(t.draws.length, held, 'hold: nothing drew between deadlines')
  advance(1)
  equal(t.draws.length, held + 1, 'hold: the deadline drew once')
  equal(t.draws.at(-1)?.label, '', 'hold: with the notice gone')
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

// Reduced motion: hatch and petting complete on their own sample ends, with no event, poke or frame wake.
{
  const t = pet({ reduced: true, arbiter: true })
  const still = (id: string): string => `${stills.actions[id].frame.source}/${stills.actions[id].frame.index}`
  const seen = (): string[] => t.draws.map((d) => `${d.source}/${d.index}`)
  for (const [action, ms] of [['hatch', 1780], ['petting', 1780]] as const) {
    fired = 0
    const from = t.draws.length
    t.src!.request(action)
    t.clock.poke()
    equal(t.player.player.id, action, `reduced ${action}: playing`)
    advance(ms - 1)
    ok(t.src!.busy(), `reduced ${action}: not done before its sample ends`)
    advance(1)
    ok(!t.src!.busy() && t.player.player.id === 'idle', `reduced ${action}: done at its sample end`)
    equal(fired, 1, `reduced ${action}: in one wake`)
    ok(seen().slice(from).every((f) => f === still(action) || f === still('idle')), `reduced ${action}: drew only its still and idle's`)
    equal(timers.length, 0, `reduced ${action}: no wake after`)
  }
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

// A long sleep with the renderer's clock stopped (M1.10): the notice showing at suspend never shows after resume.
{
  const t = pet()
  t.turn()
  t.emit({ type: 'result', isError: false })
  t.clock.poke()
  advance(500)
  equal(t.draws.at(-1)?.label, 'Completed', 'sleep: the notice shows')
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
  equal(t.draws.at(-1)?.label, 'Completed', 'buffered: shown at resume')
  advance(1399)
  equal(t.draws.at(-1)?.label, 'Completed', 'buffered: for its whole lease')
  advance(1)
  equal(t.draws.at(-1)?.label, '', 'buffered: and gone when the lease restarted at resume ends')
  t.clock.stop()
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
