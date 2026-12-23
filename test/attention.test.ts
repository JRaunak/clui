// Boundary: an attention answer reports whether its owner took it. `accepted` = written to the live child or taken by
// the browser, `failed` = still answerable, `gone` = no owner or no such pending request, and nothing is sent.
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from './support/electron-stub.mjs'
import { SessionManager } from '../src/main/sessions/manager.ts'
import { BrowserManager } from '../src/main/browser/manager.ts'
import { equal, ok } from './support/harness.mjs'

const spawns = (): any[] => (globalThis as any).__spawns__ || []
const outcome = (r: { outcome: string }): string => r.outcome
const ask = (c: any, id: string, subtype: string): void =>
  c.stdout.emit('data', JSON.stringify({ type: 'control_request', request_id: id, request: subtype === 'can_use_tool' ? { subtype, tool_name: 'Bash', input: {} } : { subtype, mcp_server_name: 's', message: 'Sign in', mode: 'url', url: 'https://example.com' } }) + '\n')
const answered = (c: any, id: string): number =>
  c.stdin.writes.filter((w: string) => JSON.parse(w).response?.request_id === id).length

// Permission and elicitation share the path, so each runs the same cases.
for (const [kind, subtype] of [['permission', 'can_use_tool'], ['elicitation', 'elicitation']] as const) {
  ;(globalThis as any).__spawns__ = []
  const m = new SessionManager(() => {}, () => {})
  m.start('h', { cliPath: 'claude', cwd: '/tmp', gated: true })
  const c = spawns()[0]
  const respond = (id: string, handle = 'h'): { requestId: string; outcome: string } =>
    kind === 'permission'
      ? m.respondPermission(handle, { requestId: id, behavior: 'allow', updatedInput: {} })
      : m.respondElicitation(handle, id, { action: 'accept' })

  equal(JSON.stringify(respond('x', 'nope')), '{"requestId":"x","outcome":"gone"}', `${kind}: no session is gone`)
  equal(outcome(respond('never')), 'gone', `${kind}: an id the CLI never asked is gone`)
  equal(answered(c, 'never'), 0, `${kind}: an unknown id sends nothing`)

  ask(c, 'a', subtype)
  equal(outcome(respond('a')), 'accepted', `${kind}: a live answer is accepted`)
  equal(outcome(respond('a')), 'gone', `${kind}: a second answer to the same id is gone`)
  equal(answered(c, 'a'), 1, `${kind}: the second answer writes nothing`)

  ask(c, 'b', subtype)
  const write = c.stdin.write
  c.stdin.write = () => {
    throw new Error('EPIPE')
  }
  equal(outcome(respond('b')), 'failed', `${kind}: a write that throws fails`)
  c.stdin.write = write
  equal(outcome(respond('b')), 'accepted', `${kind}: a failed answer can be retried`)

  ask(c, 'w', subtype)
  c.stdout.emit('data', JSON.stringify({ type: 'control_cancel_request', request_id: 'w' }) + '\n')
  equal(outcome(respond('w')), 'gone', `${kind}: a request the CLI withdrew is gone`)
  equal(answered(c, 'w'), 0, `${kind}: a withdrawn request is never answered`)

  ask(c, 'd', subtype)
  c.stdin.end()
  equal(outcome(respond('d')), 'gone', `${kind}: an ended stdin is gone`)
  m.stopAll()
}

const sent: any[] = []
const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (_c: string, _h: string, e: any) => sent.push(e) } }
const b = new BrowserManager(() => win as any, () => '#000', () => 1)
const nextAsk = (): string => sent.at(-1).requestId

// BrowserSite. Its Gate is raised from a tool call's navigation, which needs a live page, so the test raises it directly.
{
  const site = (s: string): string => (b as any).ask('h', 1, `h\nsite\n${s}`, s, (requestId: string) => ({ type: 'site-request', requestId })).requestId
  equal(outcome(await b.siteVerdict('nope', 'br-0', true)), 'gone', 'site: no such ask is gone')

  const blocked = join(app.getPath('userData'), 'browser-sites.json')
  await rm(blocked, { force: true })
  await mkdir(join(blocked, 'x'), { recursive: true })
  const id = site('fail.example')
  equal(outcome(await b.siteVerdict('h', id, true)), 'failed', "site: an approval that can't persist fails")
  await rm(blocked, { recursive: true })
  equal(outcome(await b.siteVerdict('h', id, true)), 'accepted', 'site: the failed ask is still answerable')
  ok('fail.example' in JSON.parse(await readFile(blocked, 'utf8').catch(() => '{}')), 'site: the retry writes the approval to disk')
  equal(outcome(await b.siteVerdict('h', id, true)), 'gone', 'site: a second answer is gone')

  const deny = site('deny.example')
  const [first, second] = await Promise.all([b.siteVerdict('h', deny, false), b.siteVerdict('h', deny, false)])
  ok(outcome(first) === 'accepted' && outcome(second) === 'gone', 'site: a concurrent duplicate is gone')
}

// BrowserLogin through the tool call's own gate.
{
  await rm(join(app.getPath('userData'), 'browser-vault.bin'), { force: true })
  const call = b.loginGate('h', 1, 'login.example', [])
  const id = nextAsk()
  equal(outcome(await b.loginVerdict('h', id, { action: 'save', username: ' ', password: 'pw' })), 'failed', 'login: a save that throws fails')
  equal(JSON.stringify(await call), '{"action":"failed"}', 'login: the waiting tool call hears the save failed')
  equal(outcome(await b.loginVerdict('h', id, { action: 'save', username: 'me', password: 'pw' })), 'accepted', 'login: the failed ask is still answerable')
  equal(outcome(await b.loginVerdict('h', id, { action: 'decline' })), 'gone', 'login: a second answer before pickup is gone')
  equal((await b.loginGate('h', 1, 'login.example', []) as any).action, 'fill', "login: the tool call's retry picks up the saved login")
  ok(!b.pendingLogin('h', 'login.example'), 'login: pickup clears the ask')
  equal(outcome(await b.loginVerdict('h', id, { action: 'decline' })), 'gone', 'login: an answer after pickup is gone')

  const decline = b.loginGate('h', 1, 'other.example', ['a', 'b'])
  equal(outcome(await b.loginVerdict('h', nextAsk(), { action: 'decline' })), 'accepted', 'login: a decline is accepted')
  equal((await decline as any).action, 'decline', 'login: the tool call hears the decline')
  equal(outcome(await b.loginVerdict('nope', 'br-0', { action: 'decline' })), 'gone', 'login: no such ask is gone')
}
