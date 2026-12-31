/**
 * The pet window's lifecycle (ARCHITECTURE "Windows and input", "Teardown"; E7): creation behind a token, the relay's
 * transport, and teardown on every path that would leave the pet showing state nothing feeds any more.
 */
import { app, BrowserWindow, screen, type Point, type Rectangle, type WebContents } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stageOriginForGround } from '../../pet/vendor/upstream/roster-renderer-v1.mjs'
import type { Frame } from '../../pet/vendor/upstream/transition-player-v2.mjs'
import { COMPANION_NOMINAL as NOMINAL, type CompanionSize } from '../../shared/settings'
import { PetChannels } from '../../shared/pet-ipc'
import type { PetPopOut, PetRefusal } from '../../shared/ipc'
import band from '../../pet/derived/alpha-band.json' with { type: 'json' }
import art from '../../pet/derived/token-art.json' with { type: 'json' }
import { getSettingsSync } from '../settings/store'
import { petAssets } from './assets'
import { connect, cut, pin, pinned, pinnedHandle, ready, reset, type Ground } from './relay'
import { has } from './shadow'
import { petContents, setPetContents } from './window'

const MARGIN = 24
/** Under the art: a 4 px gap, the 22 px label pill, 2 px below it (specs/M9-phrases.md §3; the pill is pet.css's). */
const LABEL_BAND = 28
/** The highest idle sole pet-band.test.ts allows. The lowest feet sit there, so their window reaches furthest down. */
const SOLE_MIN = 352
/** A token outlasts its drop until the pet shows, or this long (specs/M11-drag.md §5). */
const HANDOFF_MS = 12_000

/** The window's height at nominal `n`: the stage from row 64 to the art's lowest row, then the label band. */
const height = (n: number): number => Math.ceil(((band.bottom - 64) * n) / 256) + LABEL_BAND

/** The drag token's image and its place on the 512-unit stage, `[x, y, width, height]` (scripts/pets-tokens.mjs):
 *  `draw` where the image's cell draws, `box` what shows of it. */
export type TokenArt = { src: string; cell: number[]; draw: number[]; box: number[] }

let win: BrowserWindow | null = null
/** What the window shows and where its feet stand, held for the window's life so every pose shares one floor. */
let scene: { avatar: string; size: CompanionSize; ground: Ground } | null = null
/** Each avatar's name, idle sole line in stage units and package directory, from the verified bundle's registry. */
let roster = new Map<string, { name: string; sole: number; dir: string }>()
let hooks = false
let loaded = false
/** Bumped by every teardown, so a creation that started before one never shows a window. */
let token = 0
/** Whether a session is Quick, which never pins (set by startPet). */
let quick: (handle: string) => boolean = () => false

type Drag = {
  handle: string
  /** Settles once the token window exists, false when the drag can't have one. */
  started: Promise<boolean>
  win: BrowserWindow | null
  geo: { art: TokenArt; sole: number; n: number } | null
  drawn: boolean
  outside: boolean
  pointer: Point | null
  at: Landing | null
  /** Set at the drop: the bound's cancel, the token waiting on the pet. */
  handoff: (() => void) | null
}
/** The drag-out in progress and its token window (ARCHITECTURE "Drag token"), or the token waiting on its pet. */
let drag: Drag | null = null

/**
 * A reload or real navigation after the first load. The initial load fires its own `did-start-navigation` first, and
 * `will-navigate` misses both `reload()` and a `loadFile` from main (evidence/1.1-window.md).
 */
export function onReload(wc: WebContents, fn: () => void): void {
  wc.once('did-finish-load', () =>
    wc.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument) fn()
    })
  )
}

/** Ends the drag and destroys its token, on every path that ends one. */
export function destroyToken(): void {
  const d = drag
  drag = null
  d?.handoff?.()
  if (d?.win && !d.win.isDestroyed()) d.win.destroy()
}

/**
 * Idempotent. Cancels a pending creation, unpins with no dismiss, and destroys the window and the drag token. With
 * `keepDrag`, a drag still in the pointer's hands survives: it doesn't need this pet, and its drop opens a new one.
 */
export function destroyPet(keepDrag = false): void {
  token++
  const w = win
  win = null
  scene = null
  loaded = false
  setPetContents(null)
  reset()
  if (!keepDrag || drag?.handoff) destroyToken()
  if (w && !w.isDestroyed()) w.destroy()
}

/** Back inside the work area of the display it overlaps most, after a display goes or a work area shrinks. */
function keepOnScreen(): void {
  if (!win || win.isDestroyed()) return
  const b = win.getBounds()
  const a = screen.getDisplayMatching(b).workArea
  const x = Math.min(Math.max(b.x, a.x), a.x + a.width - b.width)
  const y = Math.min(Math.max(b.y, a.y), a.y + a.height - b.height)
  if (x === b.x && y === b.y) return
  win.setPosition(x, y)
  // A later re-place starts from where the pet stands.
  if (scene) scene = { ...scene, ground: groundOf({ ...b, x, y }, sole(scene.avatar), NOMINAL[scene.size]) }
}

/**
 * The window starts at the stage's row 64 (specs/M8-look.md) and holds the art and the label band under it, placed so
 * the avatar's idle sole lands on `floorY`. Its size is fixed per size, label or none. At all three sizes 64 units is a
 * whole number of px.
 */
export function bounds(ground: Ground, sole: number, n: number): Rectangle {
  const o = stageOriginForGround(ground, sole, n)
  return { x: Math.round(o.x), y: Math.round(o.y) + n / 4, width: 2 * n, height: height(n) }
}

/** The feet of a window at `r`, which `bounds` places back at `r`. */
export function groundOf(r: Rectangle, sole: number, n: number): Ground {
  const o = stageOriginForGround({ centerX: 0, floorY: 0 }, sole, n)
  return { centerX: r.x - o.x, floorY: r.y - n / 4 - o.y }
}

const sole = (avatar: string): number => roster.get(avatar)!.sole

/** The avatar a new window draws for the setting `id`. */
const avatarFor = (id: string): string => (roster.has(id) ? id : 'clud')

export type Landing = { ground: Ground; pet: Rectangle; token: Rectangle }

/**
 * Where everything lands for landing point `p` (specs/M11-drag.md §4): the token box's center on `p`, the pet window
 * that would hatch there, and the token's window, the box widened to whole points on the pet's stage. Both windows sit
 * on whole points from one stage origin, so the token draws its cell where frame 0 will, pixel for pixel.
 */
export function landing(t: TokenArt, p: Point, sole: number, n: number): Landing {
  const s = n / 256
  const [bx, by, bw, bh] = t.box
  const ground = { centerX: p.x + (256 - bx - bw / 2) * s, floorY: p.y + (sole - by - bh / 2) * s }
  const pet = bounds(ground, sole, n)
  const x = Math.floor(bx * s)
  const y = Math.floor(by * s)
  const token = { x: pet.x + x, y: pet.y - n / 4 + y, width: Math.ceil((bx + bw) * s) - x, height: Math.ceil((by + bh) * s) - y }
  return { ground, pet, token }
}

/** Where the pet's stage origin sits in the token's window, in px; `landing` places the window this far in. */
export function tokenStage(t: TokenArt, n: number): Point {
  const s = n / 256
  return { x: -Math.floor(t.box[0] * s), y: -Math.floor(t.box[1] * s) }
}

/** `pointer` moved as little as keeps the pet window that `landing` puts there inside work area `a`. */
export function clampLanding(t: TokenArt, pointer: Point, sole: number, n: number, a: Rectangle): Point {
  const s = n / 256
  const [bx, by, bw, bh] = t.box
  const cx = (bx + bw / 2) * s
  const cy = (by + bh / 2) * s
  // The stage origin sits `cx`, `cy` before the point; its range has whole-point ends, so `bounds`'s rounding stays in.
  const x = Math.min(Math.max(pointer.x, a.x + cx), a.x + a.width - 2 * n + cx)
  const y = Math.min(Math.max(pointer.y, a.y - n / 4 + cy), a.y + a.height - height(n) - n / 4 + cy)
  return { x, y }
}

async function readRoster(root: string): Promise<typeof roster> {
  const read = async <T>(p: string): Promise<T> => JSON.parse(await readFile(join(root, 'bundle', p), 'utf8'))
  const lock = await read<{ registry: string }>('bundle-lock.json')
  const registry = await read<{ avatars: { id: string; name: string; idleSoleY: number; package: string }[] }>(lock.registry)
  return new Map(registry.avatars.map((a) => [a.id, { name: a.name, sole: a.idleSoleY, dir: a.package }]))
}

async function create(t: number, ground: Ground | null): Promise<void> {
  const assets = await petAssets()
  if (t !== token) return
  if (assets.state !== 'valid') return destroyPet()
  roster = await readRoster(assets.root).catch(() => new Map())
  if (t !== token) return
  const { avatar: id, size } = getSettingsSync().companion
  const avatar = avatarFor(id)
  if (!roster.has(avatar)) return destroyPet()
  const n = NOMINAL[size]
  // ponytail: with no ground given, the bottom right of the cursor's display; D5 says the display holding Clui (M12).
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  // As high as keeps the window's bottom inside the work area for the lowest-standing avatar.
  const floorY = a.y + a.height - Math.ceil(height(n) - ((SOLE_MIN - 64) * n) / 256)
  const feet = ground ?? { centerX: a.x + a.width - MARGIN - n, floorY }
  const w = new BrowserWindow({
    ...bounds(feet, sole(avatar), n),
    type: 'panel',
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/pet.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  w.excludedFromShownWindowsMenu = true
  w.setAlwaysOnTop(true, 'floating')
  // Without skipTransformProcessType, Clui loses its Dock icon and Cmd-Tab entry for the rest of the run (M1.1).
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  win = w
  scene = { avatar, size, ground: feet }
  keepOnScreen()
  const wc = w.webContents
  setPetContents(wc)
  // The page never navigates and opens nothing. A reload fires neither handler, so onReload tears it down.
  wc.on('will-frame-navigate', (e) => e.preventDefault())
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.on('closed', () => w === win && destroyPet())
  wc.on('render-process-gone', () => w === win && destroyPet())
  onReload(wc, () => w === win && destroyPet())
  wc.once('did-finish-load', () => {
    if (w !== win) return
    const id = pinned()
    if (!id) return destroyPet()
    loaded = true
    wc.send(PetChannels.pin, id)
  })
  // The page draws this avatar at this size; `hooks` installs the probe's driver in it (petTestHooks).
  const query: Record<string, string> = { avatar, n: String(n), ...(hooks ? { hooks: '1' } : {}) }
  const dev = process.env['ELECTRON_RENDERER_URL']
  const load = dev ? wc.loadURL(`${dev}/pet.html?${new URLSearchParams(query)}`) : wc.loadFile(join(__dirname, '../renderer/pet.html'), { query })
  load.catch(() => w === win && destroyPet())
}

/**
 * The relay's window for `pinId`: a new one, or this one after its dismiss or cut, hidden and moved to `ground` for
 * the hatch (D4). It shows at the page's `ready`, which a reused page sends once the hatch's first frame is drawn.
 */
function openPet(pinId: string, ground: Ground | null): void {
  if (!win) return void create(++token, ground)
  win.hide()
  if (ground && scene) {
    scene = { ...scene, ground }
    win.setBounds(bounds(ground, sole(scene.avatar), NOMINAL[scene.size]))
    keepOnScreen()
  }
  if (loaded) win.webContents.send(PetChannels.pin, pinId)
}

/** The page is up for `pinId`: the relay exports and forwards from here, and the pet shows once it has its pin. */
export function petReady(pinId: string): void {
  ready(pinId)
  // A seed that found the parent gone has closed the window; a stale pin's ready shows nothing.
  if (pinned() !== pinId || !win) return
  win.showInactive()
  // Frame 0 replaces the dropped token in the same tick.
  if (drag?.handoff) destroyToken()
}

/** Why `handle` can't pop out now, or null. Main asks at begin and at drop, since the renderer's view can be stale. */
async function refusal(handle: string): Promise<PetRefusal | null> {
  if (!getSettingsSync().companion.enabled || (await petAssets()).state !== 'valid') return 'off'
  if (has(handle)) return null
  return quick(handle) ? 'quick' : 'dormant'
}

/** Shows the token where it lands while the pointer is outside Clui or it waits on its pet, once its page has drawn. */
function placeToken(d: Drag): void {
  const w = d.win
  if (!w || w.isDestroyed()) return
  if (d.at) w.setBounds(d.at.token)
  const show = d.drawn && !!d.at && (d.outside || !!d.handoff)
  if (show && !w.isVisible()) w.showInactive()
  else if (!show && w.isVisible()) w.hide()
}

/** Follows the pointer, clamped to the work area of the display nearest it (specs/M11-drag.md §4). */
function aim(d: Drag): void {
  if (!d.geo || !d.pointer) return
  const { art: t, sole, n } = d.geo
  const a = screen.getDisplayNearestPoint({ x: Math.round(d.pointer.x), y: Math.round(d.pointer.y) }).workArea
  d.at = landing(t, clampLanding(t, d.pointer, sole, n, a), sole, n)
  placeToken(d)
}

/** The hidden token for the avatar that would hatch: the pet up's, re-pinned in place, or a new window's. */
async function startToken(d: Drag): Promise<boolean> {
  const assets = await petAssets()
  if (!roster.size) roster = await readRoster(assets.root).catch(() => new Map())
  if (d !== drag) return false
  const c = getSettingsSync().companion
  const avatar = scene?.avatar ?? avatarFor(c.avatar)
  const t: TokenArt | undefined = (art.tokens as Record<string, TokenArt>)[avatar]
  const r = roster.get(avatar)
  if (!t || !r) return false
  const n = NOMINAL[scene?.size ?? c.size]
  d.geo = { art: t, sole: r.sole, n }
  const { token } = landing(t, d.pointer ?? screen.getCursorScreenPoint(), r.sole, n)
  const w = new BrowserWindow({
    ...token,
    type: 'panel',
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  w.excludedFromShownWindowsMenu = true
  w.setIgnoreMouseEvents(true)
  w.setAlwaysOnTop(true, 'floating', 1)
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  d.win = w
  const wc = w.webContents
  wc.on('will-frame-navigate', (e) => e.preventDefault())
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.on('closed', () => d === drag && destroyToken())
  wc.on('render-process-gone', () => d === drag && destroyToken())
  // `drawn` is the page's own promise; a token that never draws stays hidden, and the drag still pins.
  wc.once('did-finish-load', () =>
    wc.executeJavaScript('drawn').then(
      () => {
        if (d !== drag) return
        d.drawn = true
        placeToken(d)
      },
      () => {}
    )
  )
  const at = tokenStage(t, n)
  const query = { src: `clui-pet://bundle/${r.dir}/${t.src}`, cw: String(t.cell[0]), ch: String(t.cell[1]), draw: t.draw.join(), n: String(n), x: String(at.x), y: String(at.y) }
  const dev = process.env['ELECTRON_RENDERER_URL']
  const load = dev ? wc.loadURL(`${dev}/token.html?${new URLSearchParams(query)}`) : wc.loadFile(join(__dirname, '../renderer/token.html'), { query })
  load.catch(() => {})
  aim(d)
  return true
}

/** A drag-out starts at the row's threshold: null and a hidden token, or why the session can't pop out. */
export async function dragBegin(handle: string): Promise<PetRefusal | null> {
  destroyToken()
  const no = refusal(handle)
  // A drop that comes before the token exists waits on `started`.
  const started = no.then((r) => !r && d === drag && startToken(d))
  const d: Drag = { handle, started, win: null, geo: null, drawn: false, outside: false, pointer: null, at: null, handoff: null }
  drag = d
  const r = await no
  if (r && d === drag) destroyToken()
  return r
}

/** The pointer at screen point `p`. */
export function dragMove(p: Point): void {
  if (!drag || drag.handoff) return
  drag.pointer = p
  aim(drag)
}

/** The pointer left Clui's window, or came back. */
export function dragOutside(outside: boolean): void {
  if (!drag || drag.handoff) return
  drag.outside = outside
  placeToken(drag)
}

/**
 * Released outside Clui at `p`: cuts the pet up and pins with the feet where the token stands, and the token stays
 * until the pet shows.
 * `ended` when the session lost its process meanwhile, `cancelled` with no drag or the companion now off.
 */
export async function dragDrop(p: Point): Promise<PetPopOut> {
  const d = drag
  if (!d || d.handoff) return 'cancelled'
  d.pointer = p
  const started = await d.started
  const no = await refusal(d.handle)
  if (d !== drag) return 'cancelled'
  aim(d)
  if (no || !started || !d.at || !cut(d.handle, d.at.ground)) {
    destroyToken()
    return no === 'off' || !started ? 'cancelled' : 'ended'
  }
  const bound = setTimeout(() => d === drag && destroyToken(), HANDOFF_MS)
  d.handoff = () => clearTimeout(bound)
  placeToken(d)
  return 'pinned'
}

/** The row menu's pop out: pinned at the default spot (specs/M11-drag.md §8). */
export async function popOut(handle: string): Promise<PetPopOut> {
  const no = await refusal(handle)
  if (no) return no === 'off' ? 'cancelled' : 'ended'
  return pin(handle) ? 'pinned' : 'ended'
}

/** For the driver's probe: the token's window and where it lands. */
export function tokenState() {
  const w = drag?.win && !drag.win.isDestroyed() ? drag.win : null
  return { handle: drag?.handle ?? null, drawn: !!drag?.drawn, shown: !!w?.isVisible(), bounds: w?.getBounds() ?? null, at: drag?.at ?? null, handoff: !!drag?.handoff }
}

/** Who's speaking: the avatar showing and the session it's pinned to; null with no pet. */
export function petVoice(): { name: string; handle: string } | null {
  const name = scene && roster.get(scene.avatar)?.name
  const handle = pinnedHandle()
  return name && handle ? { name, handle } : null
}

/** At app ready. `isQuick` says whether a session is Quick, for the pop out's refusal. */
export function startPet(isQuick: (handle: string) => boolean): void {
  quick = isQuick
  connect({ send: (m) => petContents()?.send(PetChannels.activity, m), open: openPet, close: () => destroyPet(true) })
  // Cmd-Tab or another app coming forward cancels a drag-out, whatever the renderer heard (ARCHITECTURE "Drag-out").
  app.on('did-resign-active', destroyToken)
  screen.on('display-removed', () => {
    destroyToken()
    keepOnScreen()
  })
  screen.on('display-metrics-changed', keepOnScreen)
}

/** For the driver's probe. */
export function petState() {
  const w = win && !win.isDestroyed() ? win : null
  return {
    window: w?.id ?? null,
    pinId: pinned(),
    shown: !!w?.isVisible(),
    hasShadow: w?.hasShadow() ?? null,
    bounds: w?.getBounds() ?? null,
    scene: scene && { ...scene, idleSoleY: roster.get(scene.avatar)?.sole ?? null }
  }
}

/** Under CLUI_TEST_HOOKS only, before any pet opens: the page then installs `__cluiPetTest`. */
export function petTestHooks(): void {
  hooks = true
}

/**
 * The probe's driver: has the page play `action` on `avatar` at `size`, draw one `frame` as authored, or with neither
 * swap to that avatar as settings will (M17), then moves the window to that avatar and size on the same ground. The page sizes its canvas itself, so it goes first: a
 * failed admission leaves the window and scene as they were. Resolves to the page's draw state, or null with no pet
 * or an unknown avatar.
 */
export async function petPlay(o: { avatar: string; size: CompanionSize; action?: string; frame?: Frame }): Promise<unknown> {
  const w = win
  if (!hooks || !w || w.isDestroyed() || !scene || !roster.has(o.avatar) || !Object.hasOwn(NOMINAL, o.size)) return null
  const play = { avatar: o.avatar, n: NOMINAL[o.size], action: o.action, frame: o.frame }
  const r: { ok: boolean } = await w.webContents.executeJavaScript(`__cluiPetTest.play(${JSON.stringify(play)})`)
  if (r.ok && w === win && scene) {
    scene = { ...scene, avatar: o.avatar, size: o.size }
    w.setBounds(bounds(scene.ground, sole(o.avatar), NOMINAL[o.size]))
  }
  return r
}
