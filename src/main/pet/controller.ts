/**
 * The pet window's lifecycle (ARCHITECTURE "Windows and input", "Teardown"; E7): creation behind a token, the relay's
 * transport, and teardown on every path that would leave the pet showing state nothing feeds any more.
 */
import { BrowserWindow, screen, type WebContents } from 'electron'
import { join } from 'node:path'
import { PetChannels } from '../../shared/pet-ipc'
import { getSettingsSync } from '../settings/store'
import { petAssets } from './assets'
import { connect, pin, pinned, ready, unpin } from './relay'
import { petContents, setPetContents } from './window'

// D14's S/M/L nominal sizes; the window is the 512-unit stage at that scale.
const NOMINAL = { s: 84, m: 112, l: 140 } as const
const MARGIN = 24

let win: BrowserWindow | null = null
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

async function create(t: number): Promise<void> {
  const assets = await petAssets()
  if (t !== token) return
  if (assets.state !== 'valid') return destroyPet()
  const size = (512 * NOMINAL[getSettingsSync().companion.size]) / 256
  // ponytail: bottom-right of the cursor's display; M11 places it where the drag-out drops.
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const w = new BrowserWindow({
    x: a.x + a.width - size - MARGIN,
    y: a.y + a.height - size - MARGIN,
    width: size,
    height: size,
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
  const dev = process.env['ELECTRON_RENDERER_URL']
  const load = dev ? wc.loadURL(`${dev}/pet.html`) : wc.loadFile(join(__dirname, '../renderer/pet.html'))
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
export const petState = (): { window: number | null; pinId: string | null; shown: boolean } => ({
  window: win && !win.isDestroyed() ? win.id : null,
  pinId: pinned(),
  shown: !!win && !win.isDestroyed() && win.isVisible()
})
