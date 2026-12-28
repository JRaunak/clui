// Boundary: the pet renderer's decode scheduler (src/renderer/pet/decode.ts). The decoder is fake and settles only
// when a test says so, so completions land late and out of order; bitmaps record whether they were closed.
import { readFileSync } from 'node:fs'
import { decodedSourceBytes } from '../src/pet/vendor/upstream/roster-renderer-v1.mjs'
import { TransitionPlayer } from '../src/pet/vendor/upstream/transition-player-v2.mjs'
import { CAP, follower, reach, strips } from '../src/renderer/pet/decode.ts'
import { equal, ok } from './support/harness.mjs'

const manifest = JSON.parse(readFileSync(new URL('./fixtures/pets/packages/clud-runtime-q100-pets57-v2/manifest.json', import.meta.url), 'utf8'))
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

type Bmp = { url: string; closed: boolean; close(): void }

function setup(cap = 10) {
  const pending = new Map<string, { ok: (b: Bmp) => void; fail: () => void }>()
  const bitmaps: Bmp[] = []
  const done: string[] = []
  const s = strips<Bmp>({
    cap,
    decode: ({ url }) =>
      new Promise((ok, fail) => {
        pending.set(url, { ok, fail })
      }),
    done: (url, good) => done.push(`${url}:${good ? 'ok' : 'failed'}`)
  })
  async function land(url: string, good = true): Promise<Bmp | null> {
    const p = pending.get(url)!
    pending.delete(url)
    if (!good) {
      p.fail()
      await tick()
      return null
    }
    const b: Bmp = { url, closed: false, close: () => void (b.closed = true) }
    bitmaps.push(b)
    p.ok(b)
    await tick()
    return b
  }
  const use = (): string => {
    const u = s.usage()
    return `${u.resident}+${u.reserved}`
  }
  return { s, pending, bitmaps, done, land, use }
}
const strip = (url: string, bytes: number) => ({ url, bytes })

// Rapid switches with completions landing late: every byte stays accounted for, stale results free theirs.
{
  const t = setup()
  ok(t.s.want([strip('a', 3), strip('b', 3)]), 'switch: first pick admitted')
  equal([...t.pending.keys()].join(), 'a,b', 'switch: both decode, reserved first')
  equal(t.use(), '0+6', 'switch: reserved before any decode lands')
  ok(t.s.want([strip('c', 3)]), 'switch: second pick admitted')
  equal(t.use(), '0+9', 'switch: running decodes still count, c queued')
  equal(t.pending.size, 2, 'switch: never more than 2 decodes')
  ok(t.s.want([strip('d', 3)]), 'switch: third pick admitted')
  equal(t.use(), '0+9', 'switch: c dropped from the queue undecoded, d reserved')
  const a = await t.land('a')
  ok(a!.closed, 'switch: a stale completion is closed')
  equal(t.use(), '0+6', 'switch: and its reservation released')
  ok(t.pending.has('d') && !t.pending.has('c'), 'switch: the freed slot goes to d, never c')
  const b = await t.land('b')
  ok(b!.closed && t.use() === '0+3', 'switch: second stale completion closed and released')
  const d = await t.land('d')
  ok(!d!.closed && t.s.get('d') === d, 'switch: the wanted strip is resident')
  equal(t.use(), '3+0', 'switch: resident counted, nothing reserved')
  equal(t.done.join(), 'd:ok', 'switch: done fired only for the wanted strip')
  equal(t.s.get('a'), undefined, 'switch: nothing stale is resident')

  // A swap: the old avatar stays pinned beside the new working set. If they don't fit together, nothing changes.
  ok(!t.s.want([strip('d', 3), strip('big', 8)]), 'swap: admission fails over the cap')
  ok(t.s.get('d') === d && !d!.closed && t.use() === '3+0' && t.pending.size === 0, 'swap: the old avatar is untouched')
  ok(t.s.want([strip('d', 3), strip('e', 4)]), 'swap: a set that fits beside the old one is admitted')
  await t.land('e')
  equal(t.use(), '7+0', 'swap: both avatars resident')

  // The old avatar's dismiss releases its pins, and its strips close at once instead of staying cached.
  ok(t.s.want([strip('e', 4), strip('f', 3)]), 'release: d unpinned, f admitted')
  ok(d!.closed && t.s.get('d') === undefined, 'release: an unwanted resident is closed even with room to spare')
  equal(t.use(), '4+3', 'release: accounting after release')
  ok(t.s.want([strip('e', 4), strip('f', 3), strip('g', 3)]), 'release: g fits in d\'s room')

  // Pinned strips are never evicted, even when that fails the admission.
  await t.land('f')
  await t.land('g')
  ok(!t.s.want([strip('e', 4), strip('f', 3), strip('g', 3), strip('h', 1)]), 'pin: no room without evicting a pinned strip')
  ok(t.bitmaps.every((x) => !x.closed || ['a', 'b', 'd'].includes(x.url)), 'pin: nothing pinned was closed')

  // A failed decode releases its reservation and reports.
  ok(t.s.want([strip('e', 4), strip('h', 2)]), 'fail: admitted after f and g unpinned')
  await t.land('h', false)
  ok(t.done.includes('h:failed') && t.s.get('h') === undefined, 'fail: reported, nothing resident')
  equal(t.use(), '4+0', 'fail: its reservation released, f and g closed')

  // Teardown closes every resident, and a decode landing after it closes too, silently.
  ok(t.s.want([strip('e', 4), strip('i', 2)]), 'teardown: one more decode running')
  const before = t.done.length
  t.s.close()
  ok(t.bitmaps.filter((x) => x.url !== 'i').every((x) => x.closed), 'teardown: every resident closed')
  const i = await t.land('i')
  ok(i!.closed && t.done.length === before, 'teardown: a late completion is closed and fires nothing')
  ok(!t.s.want([strip('j', 1)]), 'teardown: no admissions after')
}

// A stale decode wanted again before it lands becomes resident instead of being closed.
{
  const t = setup()
  t.s.want([strip('a', 3)])
  t.s.want([strip('b', 3)])
  t.s.want([strip('a', 3), strip('b', 3)])
  equal(t.use(), '0+6', 'rewant: a reserved once')
  const a = await t.land('a')
  ok(!a!.closed && t.s.get('a') === a, 'rewant: resident')
}

// Pins cover cleanup: an action reaches sources only its interruption paths name, and dismiss its terminal frame.
{
  ok(reach(manifest, 'tasks').includes('tasks-cleanup'), 'reach: tasks pins tasks-cleanup')
  ok(reach(manifest, 'receive-message').includes('send-message'), 'reach: receive-message pins send-message')
  ok(reach(manifest, 'dismiss').includes(manifest.reviewTransitionPolicy.dismiss.terminalFrame.source), 'reach: dismiss pins its terminal frame')
  const bytes = (id: string): number => reach(manifest, id).reduce((n, s) => n + decodedSourceBytes(manifest.sources[s]), 0)
  const worst = Math.max(...Object.keys(manifest.actions).map(bytes))
  ok(worst < CAP / 2, `reach: clud's largest action set (${(worst / 2 ** 20).toFixed(1)} MiB) fits twice under the cap`)
}

// The probe's state C: browser, idle, browser again, through the pinning the page does on every frame and show. Once
// both are resident, a round decodes nothing; closing browser on reaching idle re-decoded it every round (+437 MB).
{
  const decoded: string[] = []
  const s = strips<Bmp>({ decode: async ({ url }) => (decoded.push(url), { url, closed: false, close() {} }), done: () => {} })
  const pin = (actions: string[]): boolean => s.want([...new Set(actions.flatMap((x) => reach(manifest, x)))].map((id) => strip(id, decodedSourceBytes(manifest.sources[id]))))
  const pins = follower(pin)
  const p = new TransitionPlayer(manifest)
  pins.reset(['idle'])
  const show = (action: string): void => {
    pin([...pins.live(p), action, 'idle'])
    p.start(action)
    pins.follow(p, true)
  }
  const run = async (ms: number): Promise<void> => {
    for (let t = 0; t < ms; t += 100) {
      p.advance(100)
      pins.follow(p)
      await tick()
    }
  }
  const round = async (): Promise<void> => {
    show('browser')
    await run(1500)
    show('idle')
    await run(3200)
  }
  await round()
  equal(p.id, 'idle', 'churn: the round ends on idle')
  const first = decoded.length
  ok(decoded.includes('browser'), 'churn: the first round decodes browser')
  for (let i = 0; i < 3; i++) await round()
  equal(decoded.slice(first).join(), '', 'churn: later rounds decode nothing')
}
