/**
 * Read a project's durable schedules from `<cwd>/.claude/scheduled_tasks.json` (2.1.351). Read-only: the CLI owns the
 * file and its sibling `.lock`. A missing or malformed file, or an entry without id, cron and prompt, reads as nothing.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SavedSchedule, SavedSchedules } from '../../shared/events'

export async function readSavedSchedules(cwd: string, sessionId: string | null): Promise<SavedSchedules> {
  const out: SavedSchedules = { mine: [], others: [] }
  let tasks: unknown
  try {
    tasks = (JSON.parse(await readFile(join(cwd, '.claude', 'scheduled_tasks.json'), 'utf8')) as { tasks?: unknown } | null)?.tasks
  } catch {
    return out
  }
  if (!Array.isArray(tasks)) return out
  for (const t of tasks as (Record<string, unknown> | null)[]) {
    if (!t || typeof t.id !== 'string' || typeof t.cron !== 'string' || typeof t.prompt !== 'string') continue
    const at = typeof t.createdAt === 'number' ? t.createdAt : Date.parse(String(t.createdAt))
    const job: SavedSchedule = { id: t.id, prompt: t.prompt, cron: t.cron, recurring: t.recurring !== false, ...(Number.isFinite(at) ? { createdAt: at } : {}) }
    ;(sessionId && t.createdBySessionId === sessionId ? out.mine : out.others).push(job)
  }
  return out
}
