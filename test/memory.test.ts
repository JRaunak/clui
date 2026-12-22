// Boundary: the MEMORY.md advisory fires exactly past the CLI's load limits (2.1.354: 200 lines, 25,000 bytes),
// stays closed for the version the user dismissed, and never fires on a side chat or a fork.
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { advisesMemory, memoryOver } from '../src/main/sessions/memory.ts'
import { lineCount as countLines } from '../src/shared/changes.ts'
import { EventMapper } from '../src/main/cli/event-mapper.ts'
import { memoryCopy } from '../src/renderer/src/store.ts'
import { equal, ok } from './support/harness.mjs'

const dir = mkdtempSync(join(tmpdir(), 'clui-memory-'))
const path = join(dir, 'MEMORY.md')
const write = (text: string): void => writeFileSync(path, text)
const lines = (n: number): string => 'x\n'.repeat(n)

equal(countLines(''), 0, 'memory: an empty file has no lines')
equal(countLines('a\nb'), 2, 'memory: a last line without a newline counts')
equal(countLines('a\nb\n'), 2, 'memory: a trailing newline adds no line')

write(lines(200))
equal(await memoryOver(`${dir}/`, {}), null, 'memory: 200 lines loads whole')
write(lines(201))
const over = await memoryOver(`${dir}/`, {})
ok(over?.path === path && over.lines === 201 && over.bytes === 402, 'memory: 201 lines is over, read through the trailing-slash folder')

write('x'.repeat(25_000))
equal(await memoryOver(dir, {}), null, 'memory: 25,000 bytes loads whole')
write('x'.repeat(25_001))
equal((await memoryOver(dir, {}))?.bytes, 25_001, 'memory: 25,001 bytes is over')

const at = (await memoryOver(dir, {}))!
equal(await memoryOver(dir, { [path]: at.sig }), null, 'memory: the dismissed version stays closed')
utimesSync(path, new Date(), new Date(Date.now() + 5_000))
ok(!!(await memoryOver(dir, { [path]: at.sig })), 'memory: a changed file re-arms the advisory')
rmSync(path)
equal(await memoryOver(dir, {}), null, 'memory: no MEMORY.md, no advisory')
rmSync(dir, { recursive: true })

ok(advisesMemory({}), 'memory: a plain session gets the advisory')
ok(!advisesMemory({ side: { hook: '/h' } }), 'memory: a side chat gets none')
ok(!advisesMemory({ fork: true }), 'memory: a fork gets none')
ok(!advisesMemory(null), 'memory: a gone session gets none')

const init = (memory_paths: unknown) =>
  new EventMapper().map({ type: 'system', subtype: 'init', session_id: 's', memory_paths } as never).find((e) => e.type === 'session-init')
equal((init({ auto: '/c/projects/p/memory/' }) as { autoMemory: string | null }).autoMemory, '/c/projects/p/memory/', 'memory: init carries the auto folder')
equal((init(null) as { autoMemory: string | null }).autoMemory, null, 'memory: auto memory off reads as null')
equal((init({ auto: 'relative/' }) as { autoMemory: string | null }).autoMemory, null, 'memory: a relative folder is refused')

const sig = '1:1'
equal(
  memoryCopy({ path, lines: 1234, bytes: 9_000, sig }),
  "MEMORY.md, this project's auto memory, is 1,234 lines. Only the first 200 lines load into a session, so the rest isn't in this one.",
  'memory copy: over lines'
)
equal(
  memoryCopy({ path, lines: 150, bytes: 25_001, sig }),
  "MEMORY.md, this project's auto memory, is 24.5 KB. Only the first 24.4 KB loads into a session, so the rest isn't in this one.",
  'memory copy: a file one byte over never reads as the cap'
)
equal(
  memoryCopy({ path, lines: 150, bytes: 25_088, sig }),
  "MEMORY.md, this project's auto memory, is 24.5 KB. Only the first 24.4 KB loads into a session, so the rest isn't in this one.",
  'memory copy: over bytes, in the CLI units'
)
equal(
  memoryCopy({ path, lines: 300, bytes: 30_720, sig }),
  "MEMORY.md, this project's auto memory, is 300 lines and 30.0 KB. Only the first 200 lines and 24.4 KB load into a session, so the rest isn't in this one.",
  'memory copy: over both'
)
ok(![1234, 150, 300].some((n) => /[–—]/.test(memoryCopy({ path, lines: n, bytes: 30_000, sig }))), 'memory copy: no dashes')
