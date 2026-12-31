/**
 * The pet page: one avatar drawn 1:1 on device pixels on the 512 stage (specs/M8-look.md), and its state label in the
 * band under the art (specs/M9-phrases.md). Main sizes and places the window and names the avatar and nominal size in
 * the query. The first frame is on the canvas before the page answers `ready`, so the window never shows empty; assets
 * that fail to load or validate close it instead.
 */
import { PetActivityAdapter, PetActivityPlayer, type Snapshot } from '../../pet/lib/activity.mjs'
import { decodedSourceBytes, drawRosterFrame, validateStillMap, type StillEntry } from '../../pet/vendor/upstream/roster-renderer-v1.mjs'
import type { Frame, Manifest, Source } from '../../pet/vendor/upstream/transition-player-v2.mjs'
import type { PetApi } from '../../shared/pet-ipc'
import { NEEDS_YOU, SEGMENTS, segments, STATES, teller } from '../../shared/pet-label'
import { COMPANION_NOMINAL, COMPANION_SIZES } from '../../shared/settings'
import { arbiter } from './arbiter'
import { startClock, type Clock } from './clock'
import { follower, reach, strips, type Strip } from './decode'
import { relay } from './relay'

declare global {
  interface Window {
    pet: PetApi
  }
}

type Avatar = { id: string; m: Manifest; dir: string; stills: StillEntry }
/** With neither `action` nor `frame`, a swap to `avatar` at `n` through the arbiter, as settings will make (M17). */
type Play = { avatar: string; n: number; action?: string; frame?: Frame }
/** A strip to decode, all its cells or with `only` one; the two are keyed apart so they never share a slot. */
type Sheet = Strip & { src: string; source: Source; only?: number }
type Cells = { cells: ImageBitmap[]; close(): void }

const BUNDLE = 'clui-pet://bundle/'

async function json<T>(path: string): Promise<T> {
  const r = await fetch(BUNDLE + path)
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

const roster = (async () => {
  const lock = await json<{ registry: string }>('bundle-lock.json')
  const registry = await json<{ avatars: { id: string; manifest: string; manifestSha256: string }[]; reducedMotion: { path: string } }>(lock.registry)
  const map = await json<{ status: string; avatars: Record<string, StillEntry> }>(registry.reducedMotion.path)
  return { registry, map }
})()

const avatars = new Map<string, Promise<Avatar>>()

async function load(id: string): Promise<Avatar> {
  const { registry, map } = await roster
  const e = registry.avatars.find((a) => a.id === id)
  if (!e) throw new Error(`unknown avatar ${id}`)
  const m = await json<Manifest>(e.manifest)
  const stills = map.avatars[id]
  // An invalid still map is invalid assets: no draw, and never a fallback to animating.
  validateStillMap(m, stills, e.manifestSha256, map.status)
  return { id, m, dir: e.manifest.slice(0, e.manifest.lastIndexOf('/') + 1), stills }
}

function avatar(id: string): Promise<Avatar> {
  let a = avatars.get(id)
  if (!a) avatars.set(id, (a = load(id)))
  return a
}

const url = (a: Avatar, source: string): string => BUNDLE + a.dir + a.m.sources[source].src

function cellOf(a: Avatar, f: Frame): Sheet {
  const source = a.m.sources[f.source]
  const src = url(a, f.source)
  return { url: `${src}#${f.index}`, src, bytes: decodedSourceBytes({ ...source, frames: 1 }), source, only: f.index }
}

/** What `actions` can show; under reduced motion only their still cells, as nothing else is drawn. */
function stripsOf(a: Avatar, actions: string[]): Sheet[] {
  if (reduced.matches) {
    const frames = actions.map((x) => a.stills.actions[x].frame)
    if (actions.includes('dismiss')) frames.push(a.m.reviewTransitionPolicy.dismiss.terminalFrame)
    return [...new Map(frames.map((f) => [`${f.source}#${f.index}`, cellOf(a, f)])).values()]
  }
  const ids = new Set(actions.flatMap((x) => [...reach(a.m, x), a.stills.actions[x].frame.source]))
  return [...ids].map((id) => ({ url: url(a, id), src: url(a, id), bytes: decodedSourceBytes(a.m.sources[id]), source: a.m.sources[id] }))
}

/**
 * One bitmap per cell, or only `s.only`, cut from the decoded strip, which closes before this resolves. Drawing from a
 * whole strip held about twice its size in the renderer and its full width on the GPU (M8.5 state C, +181 MB; cut into
 * cells, +125 MB).
 */
// ponytail: the whole strip lives uncounted while it's cut (2 decodes at most, 21 MiB each); reserve it too if the cap ever binds.
async function cut(s: Sheet): Promise<Cells> {
  const strip = await createImageBitmap(await (await fetch(s.src)).blob())
  const [w, h] = s.source.cell
  const cells: ImageBitmap[] = []
  try {
    for (let i = 0; i < s.source.frames; i++) if (s.only === undefined || s.only === i) cells[i] = await createImageBitmap(strip, i * w, 0, w, h)
  } catch (e) {
    cells.forEach((c) => c.close())
    throw e
  } finally {
    strip.close()
  }
  return { cells, close: () => cells.forEach((c) => c.close()) }
}

const canvas = document.querySelector('canvas')!
const pill = document.querySelector<HTMLElement>('.label')!
const phrase = pill.querySelector<HTMLElement>('.phrase')!
const count = pill.querySelector<HTMLElement>('.count')!
const ctx = canvas.getContext('2d', { alpha: true })!
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

let scene: { a: Avatar; n: number } | null = null
let clock: Clock | null = null
let player: PetActivityPlayer | null = null
/** The pinned sessions, which outlive a swap of the player. */
const adapter = new PetActivityAdapter()
const arb = arbiter(adapter, () => player?.player ?? null)
let pinnedStrips: Sheet[] = []
let busy = 0
let shown: Frame | null = null
let painted = false
let dpr = devicePixelRatio
let fitted = ''
let draws = 0
let shows = 0
/** Between main's suspend and resume facts, so a clock started then starts asleep too. */
let asleep = false
/** Answers main's unpin once the dismiss has played. */
let leave: (() => void) | null = null
const tell = teller((s) => window.pet.announce(s.phrase, s.attention))

const waiting = new Map<string, ((ok: boolean) => void)[]>()

const cache = strips<Cells, Sheet>({
  decode: cut,
  done: (u, ok) => {
    for (const r of waiting.get(u) ?? []) r(ok)
    waiting.delete(u)
    paint()
    clock?.poke()
  }
})

/** Admits `list` and resolves once every strip in it is resident; false keeps what's showing. */
function admit(list: Sheet[]): Promise<boolean> {
  const urls = new Set(list.map((s) => s.url))
  // A strip a newer admission dropped never lands for this one.
  for (const [u, rs] of waiting) {
    if (urls.has(u)) continue
    for (const r of rs) r(false)
    waiting.delete(u)
  }
  if (!cache.want(list)) return Promise.resolve(false)
  const landed = list.map((s) =>
    cache.get(s.url) ? true : new Promise<boolean>((r) => waiting.set(s.url, [...(waiting.get(s.url) ?? []), r]))
  )
  return Promise.all(landed).then((oks) => oks.every(Boolean))
}

/** Backing store at device pixels; the canvas is the whole stage, its top 64 units above the window. */
function fit(n: number): void {
  const key = `${n}@${dpr}`
  if (key === fitted) return
  fitted = key
  canvas.width = canvas.height = 2 * n * dpr
  canvas.style.width = canvas.style.height = `${2 * n}px`
  canvas.style.top = `${-n / 4}px`
}

/** Draws `shown` once its cell is resident. Called again after a decode lands, it draws only what it hasn't. */
function paint(): void {
  if (!scene || !shown || painted) return
  const src = url(scene.a, shown.source)
  const cell = (cache.get(src) ?? cache.get(`${src}#${shown.index}`))?.cells[shown.index]
  if (!cell) return
  // Resizing clears the canvas, so it waits for a cell to draw at once; until then the last frame stays.
  fit(scene.n)
  // A one-frame source with the strip's cell keeps the vendored placement, which depends only on the cell.
  drawRosterFrame(ctx, cell, { ...scene.a.m.sources[shown.source], frames: 1 }, 0, scene.n, dpr)
  painted = true
  draws++
}

/** A trailing count gets its own span, so at S the ellipsis takes the phrase and the count stays readable. */
function caption(text: string): void {
  const at = text.search(/ \(\d+\)$/)
  phrase.textContent = at < 0 ? text : text.slice(0, at)
  count.textContent = at < 0 ? '' : text.slice(at)
  pill.hidden = !text
}

function present(f: Frame): void {
  shown = f
  painted = false
  repin()
  paint()
}

const pins = follower((actions) => {
  if (!scene) return false
  const next = stripsOf(scene.a, actions)
  if (!cache.want(next)) return false
  pinnedStrips = next
  return true
})

/**
 * Pins what the player can still reach, once no show is admitting. `force` re-picks the set when the player hasn't
 * moved: after a show, and on a reduced-motion change, where going back to motion leaves the still on the canvas until
 * the strips it needs land.
 */
function repin(force = false): void {
  const p = player?.player
  if (busy || !p) return
  pins.follow(p, force)
}

async function show(o: Play): Promise<boolean> {
  busy++
  try {
    return (await place(o)) && painted
  } finally {
    busy--
    repin(true)
  }
}

async function place(o: Play): Promise<boolean> {
  const t = ++shows
  const a = await avatar(o.avatar)
  const p = player?.player
  const same = !o.frame && !!p && scene?.a === a && scene.n === o.n
  if (same && !o.action) return true
  // Whatever can still play from here stays pinned. A swap hatches, then hands to the work under it.
  const live = same && p ? pins.live(p) : []
  const plays = o.action ? [o.action] : ['hatch', arb.underlying?.primary.action ?? 'idle']
  const next = o.frame ? [cellOf(a, o.frame)] : stripsOf(a, [...new Set([...live, ...plays, 'idle'])])
  // A swap admits the new set while the old one stays pinned.
  if (!(await admit([...pinnedStrips, ...next])) || t !== shows) return false
  cache.want(next)
  pinnedStrips = next
  if (same && p && clock && o.action) {
    p.start(o.action)
    clock.poke()
    return true
  }
  // The page loads for a pin, so its first player hatches it; every later one is a swap.
  const host = player ? 'swap' : 'hatch'
  clock?.stop()
  clock = player = null
  pins.reset(plays)
  scene = { a, n: o.n }
  if (o.frame) {
    present(o.frame)
    return true
  }
  player = new PetActivityPlayer(a.m, arb)
  if (!o.action) arb.request(host)
  // The first update moves the player onto the presented episode, which would interrupt an action started before.
  player.update(0)
  if (o.action && o.action !== 'idle') player.player.start(o.action)
  const max = SEGMENTS[COMPANION_SIZES.find((k) => COMPANION_NOMINAL[k] === o.n) ?? 's']
  clock = startClock({
    player,
    adapter,
    now: () => performance.now(),
    label: () => tell.words(arb.underlying, max),
    draw: (f, l) => {
      // The dismiss ends on an empty cell, and the label goes with the art.
      const end = a.m.reviewTransitionPolicy.dismiss.terminalFrame
      caption(f.source === end.source && f.index === end.index ? '' : l)
      present(f)
    },
    dismissed: () => {
      const done = leave
      leave = null
      done?.()
    },
    stills: reduced.matches ? a.stills : null,
    asleep
  })
  return true
}

reduced.addEventListener('change', () => {
  clock?.reduce(reduced.matches && scene ? scene.a.stills : null)
  repin(true)
})

function watchDpr(): void {
  matchMedia(`(resolution: ${dpr}dppx)`).addEventListener(
    'change',
    () => {
      dpr = devicePixelRatio
      painted = false
      paint()
      watchDpr()
    },
    { once: true }
  )
}
watchDpr()

const q = new URLSearchParams(location.search)
const first = show({ avatar: q.get('avatar') ?? '', n: Number(q.get('n')) })
  .catch(() => false)
  .then((ok) => {
    if (!ok) window.close()
    return ok
  })

if (q.has('hooks')) {
  const state = () => ({ draws, last: painted ? shown : null, dpr, n: scene?.n ?? null, avatar: scene?.a.id ?? null, reduced: reduced.matches })
  const brief = (u: Snapshot) => ({
    primary: { action: u.primary.action, semantic: u.primary.semantic, owner: u.primary.owner },
    attention: u.attentionCount,
    notices: u.notices.map((x) => x.semantic),
    label: segments(u).join(' · ')
  })
  // Every change of the underlying state, as the player read it, so a probe polling over IPC misses no short state.
  let trail: ReturnType<typeof brief>[] = []
  // And every action the player went through, so a dismiss then a hatch can be told apart from a hatch alone.
  let poses: string[] = []
  const read = arb.snapshot
  arb.snapshot = (at) => {
    const s = read(at)
    const b = brief(arb.underlying!)
    if (JSON.stringify(b) !== JSON.stringify(trail.at(-1))) trail = [...trail.slice(-499), b]
    const id = player?.player.id
    if (id && id !== poses.at(-1)) poses = [...poses.slice(-99), id]
    return s
  }
  Object.assign(window, {
    __cluiPetTest: {
      play: async (o: Play) => ({ ok: await show(o), ...state() }),
      usage: () => cache.usage(),
      state,
      live: () => ({
        underlying: arb.underlying && brief(arb.underlying),
        presented: player?.player.id ?? null,
        sessions: [...adapter.sessions.keys()],
        generations: Object.fromEntries([...adapter.sessions].map(([h, x]) => [h, x.generation]))
      }),
      poses: (clear = false) => {
        const t = poses
        if (clear) poses = []
        return t
      },
      /** Every state and attention phrase the label can draw, for the fit check at S. */
      phrases: () => [...new Set([...Object.values(STATES).flatMap((e) => (typeof e === 'string' ? [e] : Object.values(e))), NEEDS_YOU])].filter(Boolean),
      /** Draws `text` in the label when given, and reads the pill back. The widths are the phrase's, where the ellipsis falls. */
      pill: (text?: string) => {
        if (text !== undefined) caption(text)
        const r = pill.getBoundingClientRect()
        const c = getComputedStyle(pill)
        return {
          text: pill.hidden ? null : pill.textContent,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          inner: [innerWidth, innerHeight],
          scrollWidth: phrase.scrollWidth,
          clientWidth: phrase.clientWidth,
          contentRight: r.right - parseFloat(c.paddingRight) - parseFloat(c.borderRightWidth),
          countRight: count.textContent ? count.getBoundingClientRect().right : null,
          style: { color: c.color, background: c.backgroundColor, shadow: c.boxShadow, weight: c.fontWeight, transition: c.transitionDuration, animation: c.animationName }
        }
      },
      trail: (clear = false) => {
        const t = trail
        if (clear) trail = []
        return t
      }
    }
  })
}

relay(window.pet, first, {
  adapter,
  repinned: () => {
    tell.release()
    arb.request('hatch')
  },
  // A dead CLI's outcome stays up while the pet goes; a close or the companion off says nothing more.
  dismiss: (reason, done) => {
    leave = done
    tell.hold(reason === 'exit')
    arb.request('dismiss')
  },
  suspend: () => {
    asleep = true
    if (clock) clock.suspend()
    else adapter.suspend()
  },
  resume: () => {
    asleep = false
    if (clock) clock.resume()
    else adapter.resume()
  },
  // The pose up and anything it held go as they stand; the hatch is the page's first one again.
  cut: () => {
    if (!scene) return Promise.resolve(false)
    tell.release()
    arb.clear()
    clock?.stop()
    clock = player = null
    pinnedStrips = []
    const hatched = show({ avatar: scene.a.id, n: scene.n })
    const t = shows
    // A newer show supersedes this one; a cut that fails on its own leaves nothing to show, as a first show's does.
    return hatched.then((ok) => {
      if (!ok && t === shows) window.close()
      return ok
    })
  },
  applied: () => clock?.poke()
})
