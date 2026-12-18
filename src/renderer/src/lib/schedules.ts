import type { SavedSchedule } from '../../../shared/events'
import type { SessionSchedule } from '../store'

const CADENCES: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^\*\/(\d+) \* \* \* \*$/, (m) => `every ${m[1]} min`],
  [/^\d+ \* \* \* \*$/, () => 'hourly'],
  [/^\d+ \d+ \* \* \*$/, () => 'daily'],
  [/^\d+ \d+ \* \* \d$/, () => 'weekly'],
  [/^\d+ \d+ \d+ \* \*$/, () => 'monthly']
]

/** A plain word for the simple cron shapes, null for anything else. Never a clock time: local cron math has
 *  disagreed with the CLI's own next run by 30 minutes. */
export function cadenceOf(cron: string): string | null {
  const c = cron.trim().split(/\s+/).join(' ')
  for (const [re, word] of CADENCES) {
    const m = c.match(re)
    if (m) return word(m)
  }
  return null
}

/** The pill's count: live session schedules plus this session's saved ones. Other sessions' never count. */
export const scheduledCount = (schedules: SessionSchedule[], mine: SavedSchedule[]): number =>
  schedules.filter((x) => !x.ended).length + mine.length
