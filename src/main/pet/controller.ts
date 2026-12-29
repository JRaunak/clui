/**
 * The pet window's lifecycle (ARCHITECTURE "Windows and input", "Teardown"; E7): creation behind a token, the relay's
 * transport, and teardown on every path that would leave the pet showing state nothing feeds any more.
 */
import { BrowserWindow, screen, type Rectangle, type WebContents } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stageOriginForGround } from '../../pet/vendor/upstream/roster-renderer-v1.mjs'
import type { Frame } from '../../pet/vendor/upstream/transition-player-v2.mjs'
import { COMPANION_NOMINAL as NOMINAL, type CompanionSize } from '../../shared/settings'
import { PetChannels } from '../../shared/pet-ipc'
import band from '../../pet/derived/alpha-band.json' with { type: 'json' }
import { getSettingsSync } from '../settings/store'
import { petAssets } from './assets'
import { connect, pinned, pinnedHandle, ready, reset, type Ground } from './relay'
import { petContents, setPetContents } from './window'

const MARGIN = 24
/** Under the art: a 4 px gap, the 22 px label pill, 2 px below it (specs/M9-phrases.md §3; the pill is pet.css's). */
const LABEL_BAND = 28
/** The highest idle sole pet-band.test.ts allows. The lowest feet sit there, so their window reaches furthest down. */
const SOLE_MIN = 352

/** The window's height at nominal `n`: the stage from row 64 to the art's lowest row, then the label band. */
const height = (n: number): number => Math.ceil(((band.bottom - 64) * n) / 256) + LABEL_BAND

let win: BrowserWindow | null = null
/** What the window shows and where its feet stand, held for the window's life so every pose shares one floor. */
let scene: { avatar: string; size: CompanionSize; ground: Ground } | null = null
/** Each avatar's name and idle sole line in stage units, from the verified bundle's registry. */
let roster = new Map<string, { name: string; sole: number }>()
let hooks = false
let loaded = false
/** Bumped by every teardown, so a creation that started before one never shows a window. */
let token = 0
// ponytail: nothing creates the drag token until M11 (drag-out); its teardown paths are wired now.
let dragToken: BrowserWindow | null = null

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

export function destroyToken(): void {
  const w = dragToken
  dragToken = null
  if (w && !w.isDestroyed()) w.destroy()
}

/** Idempotent. Cancels a pending creation, unpins with no dismiss, and destroys the window and the drag token. */
export function destroyPet(): void {
  token++
  const w = win
  win = null
  scene = null
  loaded = false
  setPetContents(null)
  reset()
  destroyToken()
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

async function readRoster(root: string): Promise<typeof roster> {
  const read = async <T>(p: string): Promise<T> => JSON.parse(await readFile(join(root, 'bundle', p), 'utf8'))
  const lock = await read<{ registry: string }>('bundle-lock.json')
  const registry = await read<{ avatars: { id: string; name: string; idleSoleY: number }[] }>(lock.registry)
  return new Map(registry.avatars.map((a) => [a.id, { name: a.name, sole: a.idleSoleY }]))
}

async function create(t: number, ground: Ground | null): Promise<void> {
  const assets = await petAssets()
  if (t !== token) return
  if (assets.state !== 'valid') return destroyPet()
  roster = await readRoster(assets.root).catch(() => new Map())
  if (t !== token) return
  const { avatar: id, size } = getSettingsSync().companion
  const avatar = roster.has(id) ? id : 'clud'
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
 * The relay's window for `pinId`: a new one, or this one after its dismiss, hidden and moved to `ground` for the
 * hatch (D4). It shows at the page's `ready`.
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
  if (pinned() === pinId) win?.showInactive()
}

/** Who's speaking: the avatar showing and the session it's pinned to; null with no pet. */
export function petVoice(): { name: string; handle: string } | null {
  const name = scene && roster.get(scene.avatar)?.name
  const handle = pinnedHandle()
  return name && handle ? { name, handle } : null
}

/** At app ready. */
export function startPet(): void {
  connect({ send: (m) => petContents()?.send(PetChannels.activity, m), open: openPet, close: destroyPet })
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
