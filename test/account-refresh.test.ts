// When the Settings Account section reads again: on open, on refocus, and on its own timers.
import { nextReadAt, readDue } from '../src/renderer/src/lib/accountRefresh.ts'
import { equal } from './support/harness.mjs'

const MIN = 60_000
const at = 1_000_000_000_000
const plan = (resets: number[] = []) => ({ at, failed: false, resets })
const api = { at, failed: false, resets: null }
const failed = { at, failed: true, resets: [at + MIN] }

equal(readDue(null, at, 'open'), true, 'refresh: the first open reads')
equal(readDue(null, at, 'focus'), false, 'refresh: refocus before any read waits for the open')
equal(readDue(plan(), at + MIN - 1, 'open'), false, 'refresh: an open under 60s after a read keeps it')
equal(readDue(plan(), at + MIN, 'open'), true, 'refresh: an open 60s after a read reads')
equal(readDue(api, at + 10 * MIN, 'open'), true, 'refresh: an API account reads on open')
equal(readDue(api, at + 10 * MIN, 'focus'), false, 'refresh: an API account never reads on refocus')
equal(readDue(plan(), at + MIN - 1, 'focus'), false, 'refresh: refocus under 60s keeps the read')
equal(readDue(plan(), at + MIN, 'focus'), true, 'refresh: refocus after 60s reads')
equal(readDue(failed, at + 30_000, 'open'), false, 'refresh: an open right after a failure waits out the floor')
equal(readDue(failed, at + MIN, 'open'), true, 'refresh: an open a minute after a failure reads')
equal(readDue(failed, at + 14 * MIN, 'focus'), false, 'refresh: a failure holds refocus for 15 min')
equal(readDue(failed, at + 15 * MIN, 'focus'), true, 'refresh: a failure retries after 15 min')

equal(nextReadAt(null), null, 'refresh: no timer before the first read')
equal(nextReadAt(api), null, 'refresh: no timer without plan limits')
equal(nextReadAt(plan()), at + 5 * MIN, 'refresh: plan limits read every 5 min')
equal(nextReadAt(plan([at + 10_000, at + 2 * MIN])), at + 15_000, 'refresh: 5s after the earliest reset, under the 60s floor')
equal(nextReadAt(plan([at + 20 * MIN])), at + 5 * MIN, 'refresh: a far reset waits for the 5-min read')
equal(nextReadAt(plan([at - 5_000, at + 2 * MIN])), at + 2 * MIN + 5_000, 'refresh: a reset the last read already saw is skipped')
equal(nextReadAt(plan([at - 2_000])), at + 3_000, 'refresh: a read inside the 5s after a reset still rereads')
equal(nextReadAt(failed), at + 15 * MIN, 'refresh: a failure retries after 15 min, resets or not')
equal(nextReadAt({ ...failed, resets: null }), at + 15 * MIN, 'refresh: an API account failure retries too')
