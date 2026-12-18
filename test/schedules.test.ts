import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSavedSchedules } from '../src/main/sessions/saved-schedules.ts'
import { cadenceOf, scheduledCount } from '../src/renderer/src/lib/schedules.ts'
import { equal, ok } from './support/harness.mjs'

// The project file splits by creator, drops what it can't show, and reads as nothing when absent or broken.
{
  const cwd = mkdtempSync(join(tmpdir(), 'clui-saved-'))
  const file = (body: string): void => writeFileSync(join(cwd, '.claude', 'scheduled_tasks.json'), body)
  const ids = async (sid: string | null): Promise<string> => {
    const r = await readSavedSchedules(cwd, sid)
    return `${r.mine.map((j) => j.id).join()}|${r.others.map((j) => j.id).join()}`
  }
  equal(await ids('s1'), '|', 'saved: no .claude dir reads as nothing')
  mkdirSync(join(cwd, '.claude'))
  equal(await ids('s1'), '|', 'saved: a missing file reads as nothing')
  file('{"tasks":[')
  equal(await ids('s1'), '|', 'saved: bad JSON reads as nothing')
  file('null')
  equal(await ids('s1'), '|', 'saved: a null body reads as nothing')
  const job = (id: string, over: object = {}): object => ({ id, cron: '0 9 * * *', prompt: `p-${id}`, createdAt: 1797512550515, recurring: true, maxAgeMs: 1, createdByPid: 2, createdUnderSignIn: true, ...over })
  file(
    JSON.stringify({
      tasks: [
        job('a', { createdBySessionId: 's1' }),
        job('b', { createdBySessionId: 's2' }),
        job('c'),
        job('d', { createdBySessionId: 's1', cron: undefined }),
        job('e', { prompt: 7 }),
        { cron: '* * * * *', prompt: 'no id' },
        null,
        job('f', { createdBySessionId: 's1', recurring: false, createdAt: 'nope' })
      ]
    })
  )
  equal(await ids('s1'), 'a,f|b,c', "saved: this session's jobs are mine; another's or an unnamed creator's are others; partial entries drop")
  equal(await ids(null), '|a,b,c,f', 'saved: with no session id nothing is mine')
  const r = await readSavedSchedules(cwd, 's1')
  equal(JSON.stringify(r.mine[0]), JSON.stringify({ id: 'a', prompt: 'p-a', cron: '0 9 * * *', recurring: true, createdAt: 1797512550515 }), 'saved: only the shown fields survive')
  ok(r.mine[1].recurring === false && !('createdAt' in r.mine[1]), 'saved: a one-shot keeps recurring false; an unparseable createdAt is dropped')
  rmSync(cwd, { recursive: true, force: true })
}

// Cadence names only the simple shapes and never a time.
{
  const cases: [string, string | null][] = [
    ['*/5 * * * *', 'every 5 min'],
    ['7 * * * *', 'hourly'],
    ['30 9 * * *', 'daily'],
    ['30 9 * * 1', 'weekly'],
    ['30 9 15 * *', 'monthly'],
    ['30  9 * *  *', 'daily'],
    ['30 9 * * 1-5', null],
    ['30 9 * * 1,3', null],
    ['0 9 1 1 *', null],
    ['*/5 9 * * *', null],
    ['@daily', null]
  ]
  for (const [cron, want] of cases) equal(cadenceOf(cron), want, `cadence: ${cron}`)
}

// The pill counts live schedules and this session's saved ones, never ended ones or other sessions'.
{
  const sched = (id: string, ended?: true): any => ({ id, prompt: id, schedule: '* * * * *', recurring: true, nextFireAt: 1, ...(ended ? { ended } : {}) })
  const saved = (id: string): any => ({ id, prompt: id, cron: '* * * * *', recurring: true })
  equal(scheduledCount([sched('a'), sched('b', true)], [saved('m')]), 2, 'pill: live plus mine, ended excluded')
  equal(scheduledCount([], []), 0, 'pill: nothing scheduled counts zero')
}
