import { spawn } from 'node:child_process'
import type { CompactProbe } from '../../shared/settings'

/** About 3s warm; a cold first start runs longer. */
const PROBE_TIMEOUT_MS = 20000

/**
 * The window from `/autocompact`'s first line: "Auto-compact window for Opus 5.5: auto (400k tokens)",
 * "...: 1m tokens (from settings)", or a bare "...: auto" for the model's full window. Any other shape
 * makes no claim, since the CLI may word a state this doesn't know (auto-compact switched off, say).
 */
export function parseAutoCompact(stdout: string): CompactProbe | null {
  let res: { is_error?: unknown; result?: unknown }
  try {
    res = JSON.parse(stdout)
  } catch {
    return null
  }
  if (res?.is_error || typeof res?.result !== 'string') return null
  const value = /^Auto-compact window for .+?: (.+)$/.exec(res.result.split('\n')[0] ?? '')?.[1]
  if (!value) return null
  const fromSettings = /\(from settings\)/i.test(value)
  const n = /(\d+(?:\.\d+)?)([km])\b/i.exec(value)
  if (n) return { window: Math.round(Number(n[1]) * (n[2].toLowerCase() === 'm' ? 1_000_000 : 1000)), fromSettings }
  return /^auto\b/i.test(value) ? { window: 'full', fromSettings } : null
}

const cache = new Map<string, Promise<CompactProbe | null>>()

/**
 * Asks the CLI which auto-compact window a session would get, under the spawn's own binary, env, cwd and
 * pin, so project settings and env overrides count. Headless and persists nothing. Kept for the life of
 * the process; a failure is dropped so the next ask retries.
 */
export function probeAutoCompact(o: { cli: string; env: NodeJS.ProcessEnv; cwd: string; model: string; pin: number | null }): Promise<CompactProbe | null> {
  const key = JSON.stringify([o.model, o.cwd, o.pin])
  const hit = cache.get(key)
  if (hit) return hit
  const args = ['-p', '/autocompact', '--no-session-persistence', '--model', o.model, '--output-format', 'json']
  if (o.pin) args.push('--settings', JSON.stringify({ autoCompactWindow: o.pin }))
  const run = new Promise<CompactProbe | null>((resolve) => {
    const child = spawn(o.cli, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    const timer = setTimeout(() => child.kill(), PROBE_TIMEOUT_MS)
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? parseAutoCompact(out) : null)
    })
  }).then((v) => {
    if (v === null) cache.delete(key)
    return v
  })
  cache.set(key, run)
  return run
}
