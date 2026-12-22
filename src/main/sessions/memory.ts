import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { lineCount } from '../../shared/changes'
import { MEMORY_MAX_BYTES, MEMORY_MAX_LINES, type DomainEvent } from '../../shared/events'
import type { ClaudeSessionOptions } from '../cli/session'

export type MemoryOver = Omit<Extract<DomainEvent, { type: 'memory-over' }>, 'type'>

/** Side chats and forks get no advisory: it belongs to the session they branch from. */
export const advisesMemory = (opts: Pick<ClaudeSessionOptions, 'fork' | 'side'> | null): boolean => !!opts && !opts.fork && !opts.side

/** The auto memory's MEMORY.md, when the CLI loads only part of it and the user hasn't closed this version's advisory. */
export async function memoryOver(dir: string, dismissed: Record<string, string>): Promise<MemoryOver | null> {
  const path = join(dir, 'MEMORY.md')
  const s = await stat(path).catch(() => null)
  if (!s?.isFile()) return null
  const sig = `${s.size}:${s.mtimeMs}`
  if (dismissed[path] === sig) return null
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text === null) return null
  const lines = lineCount(text)
  return lines > MEMORY_MAX_LINES || s.size > MEMORY_MAX_BYTES ? { path, lines, bytes: s.size, sig } : null
}
