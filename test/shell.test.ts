// Boundary: the sidebar status vocabulary. One pure mapping drives every row mark and line 2, so its
// priority order and its handling of backgrounded tools are pinned here.
import { STALL_MS, sessionStatusOf, statusKey, statusText } from '../src/renderer/src/lib/sessionStatus.ts'
import { equal } from './support/harness.mjs'

const slice = (p: Record<string, unknown>): never =>
  ({ pendingPermissions: [], lastError: null, busy: false, compacting: false, thinkingTokens: null, messages: [], streamMs: null, apiRetry: null, ...p }) as never
const tool = (id: string, extra: Record<string, unknown> = {}): unknown => ({ id, name: 'Bash', input: { command: 'npm test\nnpm run lint' }, ...extra })
const asst = (tools: unknown[]): unknown => ({ id: 'a', role: 'assistant', text: '', thinking: '', tools, blocks: [] })

equal(sessionStatusOf(slice({}), 0).kind, 'idle', 'status: nothing happening is idle')
equal(sessionStatusOf(slice({ busy: true }), 0).lead, 'Responding', 'status: streaming text with no tool')
equal(sessionStatusOf(slice({ busy: true, thinkingTokens: 1200 }), 0).lead, 'Thinking', 'status: thinking')
equal(sessionStatusOf(slice({ compacting: true }), 0).lead, 'Compacting', 'status: compacting')
{
  const st = sessionStatusOf(slice({ busy: true, messages: [asst([tool('t1', { result: 'ok' }), tool('t2')])] }), 0)
  equal(`${st.kind} ${st.lead} ${st.rest}`, 'working Bash npm test', 'status: the running tool and the first line of its command')
}
equal(
  sessionStatusOf(slice({ busy: true, messages: [asst([tool('bg', { input: { command: 'x', run_in_background: true } })])] }), 0).lead,
  'Responding',
  'status: a backgrounded tool is not the work'
)
equal(
  sessionStatusOf(slice({ busy: true, messages: [asst([{ id: 'ag', name: 'Task', input: { description: 'Explore auth' } }])] }), 0).rest,
  'Explore auth',
  'status: an agent shows its description'
)
{
  const st = sessionStatusOf(slice({ busy: true, lastError: 'boom', pendingPermissions: [{ requestId: 'r', toolName: 'Write', input: {} }, { requestId: 's', toolName: 'Bash', input: {} }] }), 0)
  equal(`${st.kind} ${st.rest} ${st.count}`, 'needs Allow Write 2', 'status: needs you outranks failed and working')
}
equal(sessionStatusOf(slice({ busy: true, lastError: 'boom' }), 0).kind, 'failed', 'status: failed outranks working')
equal(statusText(sessionStatusOf(slice({ pendingPermissions: [{ requestId: 'r', toolName: 'Write', displayName: 'Write', input: {} }] }), 0)), 'Needs you: Allow Write', 'status: sentence form')
const gate = (toolName: string) => statusText(sessionStatusOf(slice({ pendingPermissions: [{ requestId: 'r', toolName, displayName: 'github.com', input: {} }] }), 0))
equal(gate('BrowserLogin'), 'Needs you: Sign in to github.com', 'status: a login request reads as a sign-in')
equal(gate('BrowserSite'), 'Needs you: Allow github.com', 'status: a site request reads as an approval')
equal(statusKey(slice({}), 0), 'idle|Idle||0', 'status: key is a stable primitive')
equal(sessionStatusOf(slice({ busy: true, streamMs: 0 }), STALL_MS - 1).lead, 'Responding', 'status: a quiet turn under the threshold still responds')
equal(sessionStatusOf(slice({ busy: true, streamMs: 0 }), STALL_MS).lead, 'No response yet', 'status: a minute of API silence is a stall')
equal(sessionStatusOf(slice({ busy: true, streamMs: 0, messages: [asst([tool('t1')])] }), STALL_MS).lead, 'Bash', 'status: an open tool explains the silence')
equal(sessionStatusOf(slice({ busy: true, streamMs: 0, apiRetry: { attempt: 1 } }), STALL_MS).lead, 'Responding', 'status: a retry notice explains the silence')
