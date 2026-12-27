/**
 * The pet window's lifecycle (ARCHITECTURE "Windows and input", "Teardown"; E7): creation behind a token, the relay's
 * transport, and teardown on every path that would leave the pet showing state nothing feeds any more.
 */
import { BrowserWindow, screen, type Rectangle, type WebContents } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stageOriginForGround } from '../../pet/vendor/upstream/roster-renderer-v1.mjs'
import type { Frame } from '../../pet/vendor/upstream/transition-player-v2.mjs'
import type { CompanionSize } from '../../shared/settings'
import { PetChannels } from '../../shared/pet-ipc'
import { getSettingsSync } from '../settings/store'
import { petAssets } from './assets'
import { connect, pin, pinned, ready, unpin } from './relay'
import { petContents, setPetContents } from './window'

// D14's S/M/L nominal sizes; the stage is 512 units at nominal/256 CSS px per unit.
const NOMINAL = { s: 84, m: 112, l: 140 } as const
const MARGIN = 24

type Ground = { centerX: number; floorY: number }

let win: BrowserWindow | null = null
/** What the window shows and where its feet stand, held for the window's life so every pose shares one floor. */
let scene: { avatar: string; size: CompanionSize; ground: Ground } | null = null
/** Each avatar's idle sole line in stage units, from the verified bundle's registry. */
let soles = new Map<string, number>()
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

/** Idempotent. Cancels a pending creation, unpins, and destroys the window and the drag token. */
export function destroyPet(): void {
  token++
  const w = win
  win = null
  scene = null
  loaded = false
  setPetContents(null)
  unpin()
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
  if (x !== b.x || y !== b.y) win.setPosition(x, y)
}

/**
 * The window is the stage's rows 64 to 448, which every frame of every avatar draws inside (specs/M8-look.md), placed
 * so the avatar's idle sole lands on `floorY`. At all three sizes 64 units is a whole number of px.
 */
function bounds(avatar: string, size: CompanionSize, ground: Ground): Rectangle {
  const n = NOMINAL[size]
  const o = stageOriginForGround(ground, soles.get(avatar)!, n)
  return { x: Math.round(o.x), y: Math.round(o.y) + n / 4, width: 2 * n, height: (3 * n) / 2 }
}

async function readSoles(root: string): Promise<Map<string, number>> {
  const read = async <T>(p: string): Promise<T> => JSON.parse(await readFile(join(root, 'bundle', p), 'utf8'))
  const lock = await read<{ registry: string }>('bundle-lock.json')
  const registry = await read<{ avatars: { id: string; idleSoleY: number }[] }>(lock.registry)
  return new Map(registry.avatars.map((a) => [a.id, a.idleSoleY]))
}

async function create(t: number): Promise<void> {
  const assets = await petAssets()
  if (t !== token) return
  if (assets.state !== 'valid') return destroyPet()
  soles = await readSoles(assets.root).catch(() => new Map())
  if (t !== token) return
  const { avatar: id, size } = getSettingsSync().companion
  const avatar = soles.has(id) ? id : 'clud'
  if (!soles.has(avatar)) return destroyPet()
  const n = NOMINAL[size]
  // ponytail: feet at the bottom right of the cursor's display; M11 sets the ground where the drag-out drops (D5).
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const ground = { centerX: a.x + a.width - MARGIN - n, floorY: a.y + a.height - Math.round((96 * n) / 256) }
  const w = new BrowserWindow({
    ...bounds(avatar, size, ground),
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
  scene = { avatar, size, ground }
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
 * Pins `handle` and opens the pet for it, creating the window if there's none. Null for a handle with no shadow, and
 * the current pin stays. With the pet up, the relay re-pins in place (D4) and the page's `ready` is a no-op.
 */
export function pinPet(handle: string): string | null {
  const id = pin(handle)
  if (!id) return null
  if (!win) void create(++token)
  else if (loaded) win.webContents.send(PetChannels.pin, id)
  return id
}

/** The page is up for `pinId`: the relay exports and forwards from here, and the pet shows once it has its pin. */
export function petReady(pinId: string): void {
  ready(pinId)
  const id = pinned()
  // The seed found the parent gone and unpinned: nothing would ever feed this window.
  if (!id) return destroyPet()
  if (id === pinId) win?.showInactive()
}

/** At app ready. */
export function startPet(): void {
  connect({ send: (m) => petContents()?.send(PetChannels.activity, m), lost: destroyPet })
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
    scene: scene && { ...scene, idleSoleY: soles.get(scene.avatar) ?? null }
  }
}

/** Under CLUI_TEST_HOOKS only, before any pet opens: the page then installs `__cluiPetTest`. */
export function petTestHooks(): void {
  hooks = true
}

/**
 * The probe's driver: has the page play `action` on `avatar` at `size`, or draw one `frame` as authored, then moves
 * the window to that avatar and size on the same ground. The page sizes its canvas itself, so it goes first: a
 * failed admission leaves the window and scene as they were. Resolves to the page's draw state, or null with no pet
 * or an unknown avatar.
 */
export async function petPlay(o: { avatar: string; size: CompanionSize; action?: string; frame?: Frame }): Promise<unknown> {
  const w = win
  if (!hooks || !w || w.isDestroyed() || !scene || !soles.has(o.avatar) || !Object.hasOwn(NOMINAL, o.size)) return null
  const play = { avatar: o.avatar, n: NOMINAL[o.size], action: o.action ?? 'idle', frame: o.frame }
  const r: { ok: boolean } = await w.webContents.executeJavaScript(`__cluiPetTest.play(${JSON.stringify(play)})`)
  if (r.ok && w === win && scene) {
    scene = { ...scene, avatar: o.avatar, size: o.size }
    w.setBounds(bounds(o.avatar, o.size, scene.ground))
  }
  return r
}
