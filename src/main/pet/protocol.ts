/**
 * `clui-pet:`, the installed pets tree read-only (ARCHITECTURE "Resource loading"): host `bundle` serves the verified
 * bundle's manifests and strips, host `thumbs` its thumbnails. The allowlist and the pet CSP are the boundary, so no
 * CORS header is sent.
 */
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { NOFOLLOW_ANY, within } from '../surfaces/files'
import { capPath } from '../surfaces/protocol'

const TYPES: Record<string, Record<string, string>> = {
  bundle: { '.json': 'application/json', '.webp': 'image/webp' },
  thumbs: { '.png': 'image/png' }
}

const status = (n: number): Response => new Response(null, { status: n })

/** `tree` is the verified install's directory, or null when it isn't valid. */
export function petAssetServer(tree: () => Promise<string | null>): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== 'GET') return status(405)
    if (NOFOLLOW_ANY === undefined) return status(404)
    const url = new URL(req.url)
    const types = Object.hasOwn(TYPES, url.hostname) ? TYPES[url.hostname] : null
    const segs = capPath(url.pathname)
    const type = types && segs ? types[extname(segs[segs.length - 1])] : undefined
    const dir = type && (await tree())
    if (!types || !segs || !type || !dir) return status(404)
    try {
      const base = await realpath(join(dir, url.hostname))
      const path = await realpath(join(base, ...segs))
      // Again on the resolved path: a symlink can lead out of the tree, or to a file of another type.
      if (!within(base, path) || types[extname(path)] !== type) return status(404)
      // NOFOLLOW_ANY: an ancestor swapped for a symlink after the realpath can't redirect the read. NONBLOCK: a FIFO
      // opens at once, for the isFile check to refuse.
      const fh = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | NOFOLLOW_ANY)
      try {
        if (!(await fh.stat()).isFile()) return status(404)
        return new Response(await fh.readFile(), { headers: { 'content-type': type, 'x-content-type-options': 'nosniff' } })
      } finally {
        await fh.close()
      }
    } catch {
      return status(404)
    }
  }
}
