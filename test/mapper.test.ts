// Boundary: the wire→DomainEvent mapper.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EventMapper, providerMessage } from '../src/main/cli/event-mapper.ts'
import { equal, ok } from './support/harness.mjs'
import { withoutMcpAdvice } from '../src/shared/events.ts'

const feed = (m: EventMapper, envs: unknown[]): any[] => envs.flatMap((e) => m.map(e))

// failure after progress text surfaces; already-shown error de-dups
{
  const m = new EventMapper()
  const evs = feed(m, [
    { type: 'stream_event', event: { type: 'message_start' } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'working…' } } },
    { type: 'result', is_error: true, result: 'API Error 500', session_id: 's' }
  ])
  ok(evs.some((e) => e.type === 'error'), 'mapper: failure after progress surfaces an error')
  const m2 = new EventMapper()
  const evs2 = feed(m2, [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'API Error: no response' }] } },
    { type: 'result', is_error: true, result: 'API Error: no response', session_id: 's' }
  ])
  ok(!evs2.some((e) => e.type === 'error'), 'mapper: error already shown as text is not duplicated')
}

// a background result does not consume the foreground interrupt
{
  const m = new EventMapper()
  m.markInterrupted()
  const bg = feed(m, [{ type: 'result', is_error: true, result: 'bg', origin: { kind: 'task-notification' }, session_id: 's' }])
  ok(!bg.some((e) => e.type === 'error'), 'mapper: bg result does not red-banner')
  const fg = feed(m, [{ type: 'result', is_error: true, result: 'x', session_id: 's' }])
  ok(!fg.some((e) => e.type === 'error'), 'mapper: interrupt still suppresses the foreground result')
}

// malformed shapes never throw
{
  const m = new EventMapper()
  ok(m.map(null).length === 0, 'mapper: null → []')
  ok(m.map({ type: 'assistant', message: { content: 'text' } }).length === 0, 'mapper: string content → no throw')
  ok(
    m.map({ type: 'system', subtype: 'background_tasks_changed', tasks: {} }).some((e) => e.type === 'bg-tasks-changed'),
    'mapper: non-array tasks → no throw'
  )
}

// usage dedup on the full tuple, not rounded percent
{
  const m = new EventMapper()
  const a = feed(m, [{ type: 'assistant', message: { content: [], usage: { input_tokens: 20000 } } }])
  const b = feed(m, [{ type: 'assistant', message: { content: [], usage: { input_tokens: 20001 } } }])
  ok(a.some((e) => e.type === 'context-usage'), 'mapper: first usage emitted')
  ok(b.some((e) => e.type === 'context-usage' && e.usedTokens === 20001), 'mapper: different tokens at same % not deduped')
  const c = feed(m, [{ type: 'assistant', message: { content: [], usage: { input_tokens: 20001 } } }])
  ok(!c.some((e) => e.type === 'context-usage'), 'mapper: identical tuple deduped')
  const d = feed(m, [{ type: 'assistant', message: { content: [], usage: { input_tokens: 3, cache_read_input_tokens: 21289, cache_creation_input_tokens: 680 } } }])
  ok(d.some((e) => e.type === 'context-usage' && e.cacheRead === 21289 && e.cacheWrite === 680), "mapper: usage carries the request's own cache split")
}

// 'stopped' is terminal
{
  const m = new EventMapper()
  feed(m, [{ type: 'system', subtype: 'task_started', task_id: 't1', task_type: 'local_bash', description: 'x' }])
  feed(m, [{ type: 'system', subtype: 'task_notification', task_id: 't1', status: 'stopped' }])
  const changed = m.map({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 't1', task_type: 'local_bash' }] })
  const ids = (changed.find((e) => e.type === 'bg-tasks-changed') as any)?.taskIds ?? []
  ok(!ids.includes('t1'), "mapper: 'stopped' task removed from tracked set")
}

// can_use_tool decision reason fields are forwarded
{
  const m = new EventMapper()
  const [e] = m.map({
    type: 'control_request',
    request_id: 'r1',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      input: { command: 'rm -rf "$(echo x)"' },
      decision_reason: 'Dangerous rm operation',
      decision_reason_type: 'safetyCheck',
      blocked_path: '/tmp/x'
    }
  }) as any[]
  ok(
    e?.decisionReason === 'Dangerous rm operation' && e.decisionReasonType === 'safetyCheck' && e.blockedPath === '/tmp/x',
    'mapper: permission decision reason forwarded'
  )
}

// an MCP elicitation control_request becomes an elicitation-request
{
  const m = new EventMapper()
  const schema = { type: 'object', properties: { name: { type: 'string' } } }
  const [url] = m.map({
    type: 'control_request',
    request_id: 'el1',
    request: { subtype: 'elicitation', mcp_server_name: 'stub', message: 'Sign in', mode: 'url', url: 'https://example.com/auth', elicitation_id: 'x1' }
  }) as any[]
  ok(
    url?.type === 'elicitation-request' && url.requestId === 'el1' && url.request.serverName === 'stub' &&
      url.request.mode === 'url' && url.request.url === 'https://example.com/auth' && url.request.elicitationId === 'x1',
    'mapper: url elicitation forwarded'
  )
  const [form] = m.map({ type: 'control_request', request_id: 'el2', request: { subtype: 'elicitation', mcp_server_name: 'stub', message: 'Who?', requested_schema: schema } }) as any[]
  ok(form?.request.mode === 'form' && form.request.requestedSchema === schema, 'mapper: elicitation without a mode is a form, schema passed through')
  ok(m.map({ type: 'control_request', request: { subtype: 'elicitation' } }).length === 0, 'mapper: elicitation without a request_id is dropped')
}

// thinking_tokens heartbeats are throttled to one per 500ms
{
  const m = new EventMapper()
  const beat = (n: number): unknown => ({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: n, estimated_tokens_delta: 5 })
  const evs = feed(m, [beat(10), beat(20), beat(30)])
  const t = evs.filter((e) => e.type === 'thinking-tokens')
  ok(t.length === 1 && t[0].estimated === 10, 'mapper: thinking_tokens throttled')
}

// compaction: status → running/done, boundary → marker + context drop
{
  const m = new EventMapper()
  const running = m.map({ type: 'system', subtype: 'status', status: 'compacting' }) as any[]
  const done = m.map({ type: 'system', subtype: 'status', status: null, compact_result: 'success' }) as any[]
  const boundary = m.map({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 24266, post_tokens: 5087 }
  }) as any[]
  ok(running[0]?.type === 'compact-status' && running[0].state === 'running', 'mapper: compacting status')
  ok(done[0]?.state === 'done', 'mapper: compact_result success → done')
  ok(
    boundary.some((e) => e.type === 'compact-boundary' && e.preTokens === 24266 && e.postTokens === 5087) &&
      boundary.some((e) => e.type === 'context-usage' && e.usedTokens === 5087),
    'mapper: compact_boundary → marker + context drop'
  )
}

// system/api_retry → a foreground api-retry; a subagent's or bg turn's retry maps to nothing
{
  const retry = { type: 'system', subtype: 'api_retry', attempt: 3, max_retries: 10, retry_delay_ms: 11200, error_status: 403 }
  const evs = new EventMapper().map(retry) as any[]
  ok(
    evs.length === 1 &&
      JSON.stringify(evs[0]) === JSON.stringify({ type: 'api-retry', attempt: 3, maxRetries: 10, delayMs: 11200, status: 403 }),
    'mapper: api_retry → api-retry'
  )
  ok((new EventMapper().map({ ...retry, error_status: null }) as any[])[0]?.status === null, 'mapper: api_retry without HTTP status → null')
  ok(new EventMapper().map({ ...retry, parent_tool_use_id: 't1' }).length === 0, 'mapper: subagent api_retry → none')
  ok(new EventMapper().map({ ...retry, origin: { kind: 'task-notification' } }).length === 0, 'mapper: bg-turn api_retry → none')
}

// The live Sonnet 5.5 403 (CLI 2.1.284 tags it remedy:refresh_command) reads as model access
{
  const { readFileSync } = await import('node:fs')
  const envs = readFileSync(new URL('./fixtures/sonnet55-403.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const m = new EventMapper()
  m.map({ type: 'system', subtype: 'init', model: 'global.anthropic.claude-sonnet-5-5', session_id: 's' })
  const evs = feed(m, envs)
  const errors = evs.filter((e) => e.type === 'error')
  ok(evs.filter((e) => e.type === 'api-retry').length === 10, 'mapper: fixture yields ten api-retry events')
  ok(!evs.some((e) => e.type === 'text-delta'), 'mapper: a classified API error never renders its raw text')
  ok(
    errors.length === 1 && errors[0].message.startsWith("Sonnet 5.5 isn't enabled on your AWS account"),
    'mapper: the Sonnet 5.5 403 is a model-access error'
  )
  ok(!errors.some((e) => /authentication failed|claude_aws_auth_local|credentials/i.test(e.message)), 'mapper: model-access copy never names the refresh path')
  const unnamed = new EventMapper()
  const e2 = feed(unnamed, envs).find((e) => e.type === 'error')
  ok(e2?.message.startsWith("This model isn't enabled"), 'mapper: model-access copy without a known model')
}

// No credentials (live 2.1.330): the CLI's copy sends the user to /login, which Clui hides
{
  const { readFileSync } = await import('node:fs')
  const envs = readFileSync(new URL('./fixtures/not-logged-in.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  const m = new EventMapper()
  m.map({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's' })
  const evs = feed(m, envs)
  const errors = evs.filter((e) => e.type === 'error')
  ok(
    errors.length === 1 &&
      errors[0].message ===
        "You're not signed in to Claude. Run claude auth login in a terminal, or export your Bedrock or Vertex variables from your shell profile, then start a new session.",
    'mapper: a missing login reads as Clui sign-in copy'
  )
  ok(!evs.some((e) => e.type === 'text-delta' && e.text.includes('Not logged in')), 'mapper: the raw /login text never renders')
  const other = feed(new EventMapper(), [
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Invalid API key · Fix external API key' }] },
      error: 'authentication_failed',
      is_api_error_message: true
    },
    { type: 'result', is_error: true, api_error_status: null, result: 'Invalid API key · Fix external API key', session_id: 's' }
  ])
  ok(
    !other.some((e) => e.type === 'error' && e.message.startsWith("You're not signed in")) &&
      other.some((e) => e.type === 'text-delta' && e.text === 'Invalid API key · Fix external API key'),
    'mapper: another authentication_failed keeps the CLI text'
  )
}

// A switched model is the one named; the next turn starts clean
{
  const m = new EventMapper()
  m.map({ type: 'system', subtype: 'init', model: 'claude-opus-5-5[1m]', session_id: 's' })
  m.setModel('global.anthropic.claude-sonnet-5-5')
  const evs = feed(m, [
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'AWS authentication failed · run `x` and retry · API Error: 403 Your AWS Marketplace subscription failed.' }] },
      is_api_error_message: true,
      api_error_status: 403,
      api_error: 'provider_credentials',
      api_error_params: { provider: 'bedrock', remedy: 'refresh_command' }
    },
    { type: 'result', is_error: true, api_error_status: 403, result: 'x', session_id: 's' },
    { type: 'result', is_error: true, result: 'API Error 500', session_id: 's' }
  ])
  const errors = evs.filter((e) => e.type === 'error')
  ok(errors[0]?.message.startsWith('Sonnet 5.5 '), 'mapper: setModel names the switched model')
  ok(errors[1]?.message === 'API Error 500', 'mapper: the API error does not leak into the next turn')
}

// An IAM explicit deny on one model (shape captured live on 2.1.289, identifiers replaced) is model access, not an expired sign-in.
{
  const text =
    'AWS authentication failed · run `claude_aws_auth_local` and retry · if credentials are current, check AWS permissions and model access · API Error: 403 {"Message":"User: arn:aws:sts::123456789012:assumed-role/example-role/user@example.com is not authorized to perform: bedrock:InvokeModelWithResponseStream on resource: arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-fable-5-1 with an explicit deny in an identity-based policy"}'
  const m = new EventMapper()
  m.map({ type: 'system', subtype: 'init', model: 'us.anthropic.claude-fable-5-1', session_id: 's' })
  const errors = feed(m, [
    { type: 'assistant', message: { content: [{ type: 'text', text }] }, is_api_error_message: true, api_error_status: 403, api_error: 'provider_credentials', api_error_params: { provider: 'bedrock', remedy: 'refresh_command' } },
    { type: 'result', is_error: true, api_error_status: 403, result: text, session_id: 's' }
  ]).filter((e) => e.type === 'error')
  ok(errors.length === 1 && errors[0].message.startsWith("Fable 5.1 isn't enabled on your AWS account"), 'mapper: an IAM explicit deny is a model-access error')
}

// remedy:refresh_command without model-access text → the sign-in copy with the CLI's command.
// The CLI's own template says "check AWS permissions and model access", which must not count.
{
  const text =
    'AWS authentication failed · run `claude_aws_auth_local` and retry · if credentials are current, check AWS permissions and model access · API Error: 403 The security token included in the request is expired'
  for (const status of [401, 403]) {
    const evs = feed(new EventMapper(), [
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text }] },
        is_api_error_message: true,
        api_error_status: status,
        api_error: 'provider_credentials',
        api_error_params: { provider: 'bedrock', remedy: 'refresh_command' }
      },
      { type: 'result', is_error: true, api_error_status: status, result: text, session_id: 's' }
    ])
    const errors = evs.filter((e) => e.type === 'error')
    ok(
      errors.length === 1 &&
        errors[0].message === 'Your AWS sign-in has expired. Run claude_aws_auth_local in a terminal, then send your message again.',
      `mapper: ${status} refresh_command → sign-in copy`
    )
  }
  const noCmd = feed(new EventMapper(), [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'expired' }] }, is_api_error_message: true, api_error_params: { remedy: 'refresh_command' } },
    { type: 'result', is_error: true, result: 'expired', session_id: 's' }
  ]).find((e) => e.type === 'error')
  ok(noCmd?.message.includes('Run your AWS sign-in command in a terminal'), 'mapper: sign-in copy without a known command')
}

// The provider message starts at the last API Error marker, with or without the model the CLI names (2.1.337)
{
  const notFound = 'API Error (claude-bogus-xyz-1): 400 The provided model identifier is invalid. Run --model to pick a different model.'
  equal(providerMessage(notFound), notFound, 'mapper: a parenthesized marker is found')
  const expired =
    'AWS authentication failed · run `claude_aws_auth_local` and retry · if credentials are current, check AWS permissions and model access · API Error: 403 The security token included in the request is expired'
  equal(providerMessage(expired), 'API Error: 403 The security token included in the request is expired', 'mapper: the plain marker slices as before')
  equal(providerMessage('API Error: 500 retrying · API Error (claude-x): 400 bad model'), 'API Error (claude-x): 400 bad model', 'mapper: the last marker wins')
  equal(providerMessage('no marker here'), 'no marker here', 'mapper: text without a marker is kept whole')
}

// A parenthesized expired-credentials 403 is a sign-in error; the CLI's "model access" wording must not count
{
  const text =
    'AWS authentication failed · run `claude_aws_auth_local` and retry · if credentials are current, check AWS permissions and model access · API Error (us.anthropic.claude-fable-5-1): 403 The security token included in the request is expired'
  const errors = feed(new EventMapper(), [
    { type: 'assistant', message: { content: [{ type: 'text', text }] }, is_api_error_message: true, api_error_status: 403, api_error: 'provider_credentials', api_error_params: { provider: 'bedrock', remedy: 'refresh_command' } },
    { type: 'result', is_error: true, api_error_status: 403, result: text, session_id: 's' }
  ]).filter((e) => e.type === 'error')
  ok(
    errors.length === 1 &&
      errors[0].message === 'Your AWS sign-in has expired. Run claude_aws_auth_local in a terminal, then send your message again.',
    'mapper: a parenthesized 403 expired token → sign-in copy'
  )
}

// remedy:model_access classifies on its own
{
  const err = feed(new EventMapper(), [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'denied' }] }, is_api_error_message: true, api_error_status: 400, api_error_params: { remedy: 'model_access' } },
    { type: 'result', is_error: true, result: 'denied', session_id: 's' }
  ]).find((e) => e.type === 'error')
  ok(err?.message.startsWith("This model isn't enabled"), 'mapper: remedy model_access → model-access copy')
}

// A 403 'provider_credentials' result is a model-access error even with no error text on the stream
{
  const err = feed(new EventMapper(), [
    { type: 'result', is_error: true, api_error_status: 403, api_error: 'provider_credentials', result: 'API Error: 403', session_id: 's' }
  ]).find((e) => e.type === 'error')
  ok(err?.message.includes("isn't enabled on your AWS account"), 'mapper: 403 provider_credentials → model-access copy')
}

// An unclassified API error maps exactly as the same envelopes without the api-error fields
{
  const assistant = { type: 'assistant', message: { content: [{ type: 'text', text: 'API Error: PDF too large' }] } }
  const result = { type: 'result', is_error: true, api_error_status: 400, result: 'API Error: PDF too large', session_id: 's' }
  const tagged = feed(new EventMapper(), [
    { ...assistant, is_api_error_message: true, api_error_status: 400, api_error: 'pdf_too_large', api_error_params: {} },
    result
  ])
  const plain = feed(new EventMapper(), [assistant, result])
  ok(JSON.stringify(tagged) === JSON.stringify(plain), 'mapper: unclassified API error output is unchanged')
}

// Stop while a Bedrock credential_process hangs: the CLI ends the turn with a synthetic API-error snapshot
// and an errored result, shaped as the 2.1.329 audit recorded them. It reads as stopped, with no bubble and no box.
{
  const envs = [
    { type: 'system', subtype: 'init', model: 'us.anthropic.claude-sonnet-4-6', session_id: 's' },
    {
      type: 'assistant',
      message: { id: 'm1', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'remote-cancel' }], usage: { input_tokens: 0, output_tokens: 0 } },
      is_api_error_message: true,
      session_id: 's'
    },
    { type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'model_error', result: 'remote-cancel', session_id: 's' }
  ]
  const m = new EventMapper()
  m.markInterrupted()
  const out = feed(m, envs)
  ok(!out.some((e) => e.type === 'message-start' || e.type === 'text-delta' || e.type === 'error'), 'mapper: a Stop during a pending request shows no API-error bubble or box')
  equal(out.find((e) => e.type === 'result')?.endReason?.kind, 'stopped', 'mapper: a Stop during a pending request reads as stopped')
  const plain = feed(new EventMapper(), envs)
  ok(plain.some((e) => e.type === 'text-delta' && e.text === 'remote-cancel'), 'mapper: without a Stop the same API error still shows its text')
}

// Copy carries no dash, en dash or ellipsis
{
  const copies = [
    "Sonnet 5.5 isn't enabled on your AWS account in this region. Switch to another model, or ask your AWS admin to enable it in Amazon Bedrock.",
    'Your AWS sign-in has expired. Run your AWS sign-in command in a terminal, then send your message again.'
  ]
  const m = new EventMapper()
  m.map({ type: 'system', subtype: 'init', model: 'global.anthropic.claude-sonnet-5-5', session_id: 's' })
  const got = feed(m, [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Marketplace' }] }, is_api_error_message: true, api_error_status: 403 },
    { type: 'result', is_error: true, result: 'x', session_id: 's' }
  ]).find((e) => e.type === 'error')
  ok(got?.message === copies[0], 'mapper: model-access copy is exact')
  ok(!copies.some((c) => /[–—…]/.test(c)), 'mapper: error copy has no dashes or ellipsis')
}

// The window is a guess from the model id until a result reports it; only then is it measured.
{
  const m = new EventMapper()
  m.map({ type: 'system', subtype: 'init', model: 'us.anthropic.claude-sonnet-4-6', session_id: 's' })
  const before = feed(m, [{ type: 'assistant', message: { content: [], usage: { input_tokens: 5000 } } }]).find((e) => e.type === 'context-usage')
  const after = feed(m, [{ type: 'result', result: 'ok', session_id: 's', modelUsage: { 'us.anthropic.claude-sonnet-4-6': { contextWindow: 1_000_000 } } }]).find((e) => e.type === 'context-usage')
  ok(before?.type === 'context-usage' && !before.measured && before.contextWindow === 200_000, 'mapper: a window from the model id is not measured')
  ok(after?.type === 'context-usage' && after.measured && after.contextWindow === 1_000_000, 'mapper: a result-reported window is measured')
}

// Spawned at [1m], the CLI echoes the base id; the window still comes from the spawned id.
{
  const m = new EventMapper('claude-opus-5-5[1m]')
  m.map({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's' })
  const seen = feed(m, [{ type: 'assistant', message: { content: [], usage: { input_tokens: 5000 } } }]).find((e) => e.type === 'context-usage')
  ok(seen?.type === 'context-usage' && seen.contextWindow === 1_000_000, 'mapper: a base-id echo of a [1m] spawn keeps the 1M window')
}

// Resume: the CLI's meta note of where it saved images isn't a user message; a peer message (also meta) still is.
{
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readTranscriptAtPath } = await import('../src/main/sessions/transcript.ts')
  const dir = mkdtempSync(join(tmpdir(), 'clui-tx-'))
  const file = join(dir, 's.jsonl')
  const rec = (o: object): string => JSON.stringify({ sessionId: 's', cwd: dir, ...o })
  writeFileSync(file, [
    rec({ type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/' } }, { type: 'text', text: 'what are these?' }] } }),
    rec({ type: 'user', uuid: 'u2', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: '[Image: source: /tmp/x/images/8.jpg][Image: source: /tmp/x/images/9.jpg]' }] } }),
    rec({ type: 'user', uuid: 'u3', isMeta: true, message: { role: 'user', content: '<cross-session-message from-name="peer">hi</cross-session-message>' } }),
    // Verbatim shape from a 2.1.322 transcript: logged before a background agent's task-notification.
    rec({ type: 'user', uuid: 'u4', isMeta: true, message: { role: 'user', content: '<system-reminder>\n<tools-used-before-summary>Read</tools-used-before-summary>\n</system-reminder>' } }),
    // Verbatim from a 2.1.332 transcript, after a reply with no visible text.
    rec({ type: 'user', uuid: 'u5', isMeta: true, turnCompanion: true, ownNote: true, message: { role: 'user', content: '[Your previous response had no visible output. Please continue and produce a user-visible response.]' } })
  ].join('\n') + '\n')
  const { messages } = await readTranscriptAtPath(file)
  ok(!messages.some((m) => m.text.includes('no visible output')), "resume: the CLI's own nudge is not a bubble")
  ok(!messages.some((m) => m.text.includes('[Image: source:')), 'resume: the CLI image-source note is not a bubble')
  ok(!messages.some((m) => m.text.includes('<system-reminder>')), 'resume: a meta system-reminder is not a bubble')
  ok(messages.some((m) => m.text === 'what are these?'), 'resume: the real message stays')
  ok(messages.length === 2, 'resume: the peer message still renders', `${messages.length}`)
}

// Resume: a Stop's marker record marks the message before it stopped and never renders.
{
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readTranscriptAtPath } = await import('../src/main/sessions/transcript.ts')
  const dir = mkdtempSync(join(tmpdir(), 'clui-tx-'))
  const rec = (o: object): string => JSON.stringify({ sessionId: 's', cwd: dir, ...o })
  const read = async (name: string, lines: object[]) => {
    const file = join(dir, name)
    writeFileSync(file, lines.map(rec).join('\n') + '\n')
    return (await readTranscriptAtPath(file)).messages
  }
  // Verbatim marker shape from a 2.1.337 transcript.
  const marker = { type: 'user', uuid: 'm', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }
  const prompt = (text: string) => ({ type: 'user', uuid: text, message: { role: 'user', content: text } })
  let ms = await read('pre.jsonl', [prompt('hi'), marker])
  ok(ms.length === 1 && ms[0].role === 'user' && ms[0].stopped && ms[0].durationMs === undefined, 'resume: a Stop before the reply marks the prompt, no marker bubble')
  ms = await read('mid.jsonl', [
    prompt('hi'),
    { type: 'assistant', uuid: 'a', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    { type: 'user', uuid: 'r', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] } },
    marker,
    { type: 'system', subtype: 'turn_duration', durationMs: 4000 }
  ])
  ok(ms.length === 2 && !ms[0].stopped && ms[1].stopped && ms[1].durationMs === 4000, 'resume: a Stop mid-reply marks the reply, and its duration lands there')
  ms = await read('pre-dur.jsonl', [prompt('a'), { type: 'assistant', uuid: 'a', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }, prompt('b'), marker, { type: 'system', subtype: 'turn_duration', durationMs: 300 }])
  ok(ms[1].durationMs === undefined && ms[2].stopped && ms[2].durationMs === 300, "resume: a reply-less stop's duration never lands on the previous reply")
  ms = await read('woken.jsonl', [
    prompt('build'),
    { type: 'assistant', uuid: 'a', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 'tb', name: 'Bash', input: { command: 'make', run_in_background: true } }] } },
    { type: 'user', uuid: 'r', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tb', content: 'Command running in background with ID: b1' }] } },
    { type: 'assistant', uuid: 'a2', message: { id: 'msg_2', role: 'assistant', content: [{ type: 'text', text: 'Started.' }] } },
    { type: 'user', uuid: 'n', message: { role: 'user', content: '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>tb</tool-use-id>\n<status>completed</status>\n</task-notification>' } },
    marker
  ])
  ok(!ms.some((m) => m.stopped), 'resume: a woken turn stopped before its reply leaves the finished reply before it alone')
  ms = await read('tool.jsonl', [prompt('hi'), { ...marker, message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }])
  ok(ms.length === 1 && ms[0].stopped, 'resume: the tool-use variant of the marker reads the same')
  ms = await read('skip.jsonl', [
    prompt('hi'),
    { type: 'assistant', uuid: 'a', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: {} }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    {
      type: 'user',
      uuid: 'r',
      toolDenialKind: 'cancelled',
      toolLeftForMove: true,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: '[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]' }] }
    }
  ])
  ok(ms[1].tools[1].notRun === 'skipped' && ms[1].tools[1].isError && !ms[1].tools[0].notRun, 'resume: a call skipped for a question reopens as not run')
  const bash = { type: 'assistant', uuid: 'a', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }
  const denied = (kind: string, content: string) => ({ type: 'user', uuid: 'r', toolDenialKind: kind, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content }] } })
  ms = await read('ended.jsonl', [
    prompt('hi'),
    bash,
    denied('interrupted', "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown.]"),
    { type: 'assistant', uuid: 's', message: { id: 'msg_2', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } }
  ])
  ok(ms.length === 2 && ms[1].tools[0].result === undefined && !ms[1].tools[0].isError, 'resume: a call a killed process died under keeps no result, so it reopens as ended, and the synthetic reply drops')
  const rejected = "The user doesn't want to proceed with this tool use. The tool use was rejected."
  ms = await read('stop-tool.jsonl', [prompt('hi'), bash, denied('user-rejected', rejected)])
  ok(ms[1].tools[0].result === rejected && ms[1].tools[0].isError, "resume: a Stop's rejected result stays")
  ms = await read('api-error.jsonl', [prompt('hi'), { type: 'assistant', uuid: 'e', message: { id: 'msg_3', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 500' }] } }])
  ok(ms.length === 2 && ms[1].text === 'API Error: 500', 'resume: a synthetic API error record still renders')
  ms = await read('prose.jsonl', [prompt('why did it say [Request interrupted by user] there?')])
  ok(ms.length === 1 && !ms[0].stopped && ms[0].text.includes('[Request interrupted by user]'), 'resume: the marker inside prose is untouched')
  // 2.1.337 writes a failed /compact as stderr inside a local_command record.
  ms = await read('stderr.jsonl', [prompt('/compact'), { type: 'system', subtype: 'local_command', uuid: 'lc', content: '<local-command-stderr>Error: No messages to compact</local-command-stderr>' }])
  equal(ms.at(-1)?.text, 'Error: No messages to compact', "resume: a failed command's stderr reads as its text, not raw XML")
  ms = await read('stdout.jsonl', [{ type: 'system', subtype: 'local_command', uuid: 'lc', content: '<local-command-stdout>Total cost: $1</local-command-stdout>' }])
  equal(ms.at(-1)?.text, 'Total cost: $1', 'resume: stdout still unwraps')
  // 2.1.351 writes the live remedy beside toolUseResult.
  const mcp = { type: 'assistant', uuid: 'a', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'mcp__srv__get', input: {} }] } }
  const authText = 'MCP server "srv" needs you to sign in again (run /mcp to re-authenticate)'
  const failed = (remedy: object) => ({
    type: 'user',
    uuid: 'r',
    toolUseResult: `Error: ${authText}`,
    toolResultRemedy: remedy,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: authText }] }
  })
  ms = await read('needs-auth.jsonl', [prompt('hi'), mcp, failed({ kind: 'mcp_needs_auth', servers: ['srv'], sign_in: 'only' })])
  equal(JSON.stringify(ms[1].tools[0].needsAuth), '{"server":"srv","only":false}', 'resume: a needs-auth result offers the Sign in, keeping its own words')
  equal(ms[1].tools[0].result, authText, 'resume: the needs-auth text is untouched')
  ms = await read('other-remedy.jsonl', [prompt('hi'), mcp, failed({ kind: 'advice_to_claude' })])
  ok(!ms[1].tools[0].needsAuth, 'resume: another remedy offers no sign-in')
  // 2.1.353 saves the live parts beside toolUseResult, and the typed /context counts on its local_command record.
  const agent = { type: 'assistant', uuid: 'ag', message: { id: 'msg_4', role: 'assistant', content: [{ type: 'tool_use', id: 'ag1', name: 'Agent', input: { prompt: 'Look' } }] } }
  const handBack = (o: object) => ({ type: 'user', uuid: 'agr', ...o, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ag1', content: [{ type: 'text', text: 'pre  Done.\nagentId: x' }] }] } })
  const parts = [{ kind: 'wording', length: 3 }, { kind: 'report', length: 8 }, { kind: 'other', length: 1 }, { kind: 'wording', length: 10 }]
  ms = await read('parts.jsonl', [prompt('hi'), agent, handBack({ toolResultParts: parts })])
  equal(JSON.stringify(ms[1].tools[0].resultParts), JSON.stringify(parts), 'resume: an Agent result keeps its parts')
  ms = await read('no-parts.jsonl', [prompt('hi'), agent, handBack({ toolResultParts: [{ kind: 'report', length: '8' }] })])
  ok(!ms[1].tools[0].resultParts, 'resume: malformed parts are dropped')
  const usage = JSON.parse(readFileSync(new URL('./fixtures/context-usage-2.1.353.json', import.meta.url), 'utf8'))
  ms = await read('context.jsonl', [{ type: 'system', subtype: 'local_command', uuid: 'cx', content: '<local-command-stdout>## Context Usage</local-command-stdout>', commandRun: { command: 'context', args: '' }, contextUsage: usage }])
  ok(ms.at(-1)?.contextUsage?.raw_max_tokens === 400000 && !('skills' in (ms.at(-1)?.contextUsage ?? {})), 'resume: /context keeps its typed counts, without the skills list')
}

// A fork's transcript opens with the parent's Agent call and the CLI's fork instructions; the pane shows the directive.
{
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readAgentTranscriptByToolUseId } = await import('../src/main/sessions/transcript.ts')
  const home = mkdtempSync(join(tmpdir(), 'clui-fork-'))
  const dir = join(home, 'projects', 'p', 's', 'subagents')
  mkdirSync(dir, { recursive: true })
  const rec = (o: object): string => JSON.stringify({ isSidechain: true, sessionId: 's', agentId: 'f1', ...o })
  writeFileSync(join(dir, 'agent-f1.meta.json'), JSON.stringify({ agentType: 'fork', isFork: true, toolUseId: 'tu-fork' }))
  writeFileSync(join(dir, 'agent-f1.jsonl'), [
    JSON.stringify({ type: 'fork-context-ref', agentId: 'f1', parentSessionId: 's' }),
    rec({ type: 'assistant', uuid: 'a0', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-fork', name: 'Agent', input: { prompt: 'Tidy it' } }] } }),
    rec({ type: 'user', uuid: 'u0', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-fork', content: 'placeholder' }, { type: 'text', text: '<fork-boilerplate>\nYou are a worker fork.\n</fork-boilerplate>\n\nYour directive: Tidy it' }] } }),
    rec({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } })
  ].join('\n') + '\n')
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = home
  const { messages } = await readAgentTranscriptByToolUseId('tu-fork')
  if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prev
  ok(messages.length === 2 && messages[0].role === 'user' && messages[0].text === 'Tidy it' && messages[1].text === 'Done.', 'resume: a fork transcript shows its directive, not the inherited call', JSON.stringify(messages.map((m) => m.text)))
}

// Resume: an Agent call learns whether it ran in the background, when its notice came and how long it ran; the agent's
// own read reports whether its file exists and what its sidecar says.
{
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readTranscriptAtPath, readAgentTranscriptByToolUseId } = await import('../src/main/sessions/transcript.ts')
  const home = mkdtempSync(join(tmpdir(), 'clui-agents-'))
  const dir = join(home, 'projects', 'p', 's', 'subagents')
  mkdirSync(dir, { recursive: true })
  const rec = (o: object): string => JSON.stringify({ sessionId: 's', ...o })
  const call = (id: string, description: string): string => rec({ type: 'assistant', uuid: `a-${id}`, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { description } }] } })
  const result = (id: string, toolUseResult: object): string => rec({ type: 'user', uuid: `r-${id}`, toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
  const main = join(home, 'projects', 'p', 's.jsonl')
  writeFileSync(main, [
    call('tu-bg', 'Background one'),
    result('tu-bg', { isAsync: true, status: 'async_launched', agentId: 'abg' }),
    call('tu-fg', 'Foreground one'),
    result('tu-fg', { status: 'completed', totalDurationMs: 4200, totalToolUseCount: 14, resolvedModel: 'claude-haiku-4-5-20251001' }),
    rec({ type: 'user', uuid: 'n1', message: { role: 'user', content: '<task-notification>\n<task-id>abg</task-id>\n<tool-use-id>tu-bg</tool-use-id>\n<status>completed</status>\n<usage><subagent_tokens>9</subagent_tokens><tool_uses>20</tool_uses><duration_ms>9100</duration_ms></usage>\n</task-notification>' } })
  ].join('\n') + '\n')
  const { messages } = await readTranscriptAtPath(main)
  const tools = messages.flatMap((m) => m.tools)
  const bg = tools.find((t) => t.id === 'tu-bg')
  const fg = tools.find((t) => t.id === 'tu-fg')
  ok(bg?.background === true && bg.notifiedAt === messages.length && bg.durationMs === 9100 && bg.toolUses === 20, 'resume: a bg Agent call gets background, its notice point, its duration and its tool calls', JSON.stringify(bg))
  ok(!fg?.background && fg?.durationMs === 4200 && fg.toolUses === 14 && fg.resolvedModel === 'claude-haiku-4-5-20251001' && fg.notifiedAt === undefined, 'resume: a fg Agent call gets its total duration, tool calls and model', JSON.stringify(fg))
  ok(!messages.some((m) => m.text.includes('task-notification')), 'resume: the notice is still not a bubble')
  writeFileSync(join(dir, 'agent-abg.meta.json'), JSON.stringify({ toolUseId: 'tu-bg', requestShape: 'background', finished: true }))
  writeFileSync(join(dir, 'agent-abg.jsonl'), rec({ type: 'assistant', uuid: 'x', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }) + '\n')
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = home
  const hit = await readAgentTranscriptByToolUseId('tu-bg')
  const miss = await readAgentTranscriptByToolUseId('tu-none')
  if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prev
  ok(hit.found && JSON.stringify(hit.agentMeta) === JSON.stringify({ shape: 'background', finished: true }), 'agent read: found, with the sidecar outcome', JSON.stringify(hit.agentMeta))
  ok(!miss.found && miss.agentMeta === null, 'agent read: no file anywhere is not found')
}

// Resume: background notices (shapes from CLI 2.1.334) caption the reply they woke, and a Monitor's give its wakes and end.
{
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readTranscriptAtPath } = await import('../src/main/sessions/transcript.ts')
  const dir = mkdtempSync(join(tmpdir(), 'clui-woken-'))
  const file = join(dir, 's.jsonl')
  let n = 0
  const rec = (o: object): string => JSON.stringify({ sessionId: 's', uuid: `e${n++}`, ...o })
  const call = (id: string, name: string, input: object): string => rec({ type: 'assistant', message: { role: 'assistant', id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] } })
  const result = (id: string, text: string): string => rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })
  const reply = (id: string, text: string): string => rec({ type: 'assistant', message: { role: 'assistant', id, content: [{ type: 'thinking', thinking: 'hm' }] } }) + '\n' + rec({ type: 'assistant', message: { role: 'assistant', id, content: [{ type: 'text', text }] } })
  const prompt = (text: string): string => rec({ type: 'user', message: { role: 'user', content: text } })
  const notice = (body: string): string => rec({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n${body}\n</task-notification>` } })
  const ws = (event: string): string => notice(`<task-id>s8a06xq4s</task-id>\n<summary>Monitor event: "local ticks"</summary>\n<event>${event}</event>`)
  writeFileSync(file, [
    prompt('watch'),
    call('tu-ws', 'Monitor', { description: 'local ticks' }),
    result('tu-ws', 'Monitor started (task s8a06xq4s, expires in 2m unless the source ends first; you will be notified)'),
    reply('r0', 'Armed.'),
    ws('tick 1'),
    reply('r1', 'ok'),
    ws('tick 2'),
    reply('r2', 'ok'),
    ws('[Monitor stopped]'),
    reply('r3', 'Ended.'),
    call('tu-cmd', 'Monitor', { description: 'cmd fail', command: 'exit 3' }),
    result('tu-cmd', 'Monitor started (task b40yt42zg, expires in 1m unless the source ends first; you will be notified)'),
    notice('<task-id>b40yt42zg</task-id>\n<tool-use-id>tu-cmd</tool-use-id>\n<output-file>/tmp/b40yt42zg.output</output-file>\n<status>failed</status>\n<summary>Monitor "cmd fail" script failed (exit 3)</summary>'),
    reply('r4', 'ok'),
    call('tu-ws2', 'Monitor', { description: 'server ticks' }),
    result('tu-ws2', 'Monitor started (task sle2mdbvt, expires in 2m unless the source ends first; you will be notified)'),
    call('tu-sh', 'Bash', { description: 'Build it', command: 'make', run_in_background: true }),
    result('tu-sh', 'Command running in background with ID: bx1'),
    call('tu-sh2', 'Bash', { description: 'Test it', command: 'make test', run_in_background: true }),
    result('tu-sh2', 'Command running in background with ID: bx2'),
    notice('<task-id>bx1</task-id>\n<tool-use-id>tu-sh</tool-use-id>\n<status>completed</status>\n<summary>Background command "Build it" completed (exit code 0)</summary>'),
    reply('r5', 'Built.'),
    notice('<task-id>bx2</task-id>\n<tool-use-id>tu-sh2</tool-use-id>\n<status>failed</status>\n<summary>Background command "Test it" failed</summary>'),
    notice('<task-id>sle2mdbvt</task-id>\n<summary>Monitor event: "server ticks"</summary>\n<event>tick 1</event>'),
    reply('r6', 'Both.'),
    notice('<task-id>bx1</task-id>\n<tool-use-id>tu-sh</tool-use-id>\n<status>completed</status>'),
    prompt('hello'),
    reply('r7', 'Hi.')
  ].join('\n') + '\n')
  const { messages } = await readTranscriptAtPath(file)
  const tools = messages.flatMap((m) => m.tools)
  const capOf = (text: string, nth = 0): string => JSON.stringify(messages.filter((m) => m.text === text)[nth]?.wokenBy ?? null)
  const wsCall = tools.find((t) => t.id === 'tu-ws')
  const cmd = tools.find((t) => t.id === 'tu-cmd')
  equal(JSON.stringify([wsCall?.wakes, wsCall?.monitorEnd]), '[2,"completed"]', 'woken disk: a ws Monitor counts its tick wakes and ends completed on a stop')
  equal(JSON.stringify([cmd?.wakes, cmd?.monitorEnd]), '[0,"failed"]', 'woken disk: a failed command Monitor tied by tool-use id has no wakes')
  const running = JSON.stringify([{ kind: 'monitor', status: 'running', id: 'tu-ws', description: 'local ticks' }])
  equal(`${capOf('ok')}|${capOf('ok', 1)}`, `${running}|${running}`, 'woken disk: each tick reply is captioned as a running monitor wake')
  equal(capOf('Ended.'), JSON.stringify([{ kind: 'monitor', status: 'completed', id: 'tu-ws', description: 'local ticks' }]), 'woken disk: the end reply is captioned completed')
  equal(capOf('Built.'), JSON.stringify([{ kind: 'command', status: 'completed', description: 'Build it' }]), 'woken disk: a bg Bash end captions its reply')
  equal(capOf('Both.'), JSON.stringify([{ kind: 'command', status: 'failed', description: 'Test it' }, { kind: 'monitor', status: 'running', id: 'tu-ws2', description: 'server ticks' }]), 'woken disk: two notices before one reply caption it once, together')
  equal(capOf('Hi.'), 'null', 'woken disk: a reply to the user after a notice is not woken')
  ok(messages.every((m) => !m.wokenBy || (m.thinking === 'hm' && m.text)), 'woken disk: each caption sits on its whole reply, thinking and text in one')
  equal(messages.filter((m) => m.wokenBy).length, 6, 'woken disk: six woken replies')
  ok(!messages.some((m) => m.text.includes('task-notification')), 'woken disk: no notice is a bubble')
}

// Resume: the CLI writes one reply's blocks as separate entries under one message id (CLI 2.1.337); they read as one reply.
{
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readTranscript } = await import('../src/main/sessions/transcript.ts')
  const { recordTurnUsage } = await import('../src/main/sessions/usage.ts')
  const home = mkdtempSync(join(tmpdir(), 'clui-merge-'))
  mkdirSync(join(home, 'projects', 'p'), { recursive: true })
  let n = 0
  const rec = (o: object): string => JSON.stringify({ sessionId: 'sm', uuid: `e${n++}`, ...o })
  const part = (id: string, block: object): string => rec({ type: 'assistant', message: { role: 'assistant', id, content: [block] } })
  const result = (id: string, text: string): string => rec({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } })
  const prompt = (text: string): string => rec({ type: 'user', message: { role: 'user', content: text } })
  const read = (id: string): object => ({ type: 'tool_use', id, name: 'Read', input: { file_path: `/x/${id}` } })
  writeFileSync(join(home, 'projects', 'p', 'sm.jsonl'), [
    prompt('hi'),
    part('m1', { type: 'thinking', thinking: 'hm' }),
    part('m1', { type: 'text', text: 'ok' }),
    prompt('read three'),
    part('m2', { type: 'thinking', thinking: 'three reads' }),
    part('m2', read('t1')),
    part('m2', read('t2')),
    result('t1', 'one'),
    result('t2', 'two'),
    part('m2', read('t3')),
    result('t3', 'three'),
    part('m3', { type: 'text', text: 'All read.' }),
    part('m4', { type: 'text', text: 'Before.' }),
    prompt('stray'),
    part('m4', { type: 'text', text: 'After.' }),
    prompt('watch'),
    part('m5', { type: 'tool_use', id: 'tu-sh', name: 'Bash', input: { description: 'Build it', command: 'make', run_in_background: true } }),
    result('tu-sh', 'Command running in background with ID: bx1'),
    rec({ type: 'user', message: { role: 'user', content: '<task-notification>\n<task-id>bx1</task-id>\n<tool-use-id>tu-sh</tool-use-id>\n<status>completed</status>\n</task-notification>' } }),
    part('m6', { type: 'thinking', thinking: 'built' }),
    part('m6', { type: 'text', text: 'Built.' }),
    part('m7', { type: 'text', text: 'Checking.' }),
    part('m7', read('t4')),
    result('t4', 'four'),
    part('m7', { type: 'text', text: 'Done.' })
  ].join('\n') + '\n')
  const usage = { inputTokens: 7, outputTokens: 3, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, thinkingTokens: 0, models: [] }
  await recordTurnUsage('sm', 'm2', usage)
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = home
  const { messages } = await readTranscript('sm')
  if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prev
  const shape = messages.map((m) => [m.role, m.thinking, m.text, m.tools.map((t) => `${t.id}=${t.result}`).join(',')].join('|'))
  equal(JSON.stringify(shape), JSON.stringify([
    'user||hi|',
    'assistant|hm|ok|',
    'user||read three|',
    'assistant|three reads||t1=one,t2=two,t3=three',
    'assistant||All read.|',
    'assistant||Before.|',
    'user||stray|',
    'assistant||After.|',
    'user||watch|',
    'assistant|||tu-sh=Command running in background with ID: bx1',
    'assistant|built|Built.|',
    'assistant||Checking.|t4=four',
    'assistant||Done.|'
  ]), 'merge disk: one id is one reply across tool results; a new id, a pushed prompt or text after its tools starts another')
  equal(messages[1].id, 'h-1-e1', 'merge disk: the merged reply keeps its first entry id')
  equal(JSON.stringify(messages[3].usage), JSON.stringify(usage), 'merge disk: the turn usage lands on the merged reply')
  equal(JSON.stringify(messages.map((m) => m.wokenBy ?? null).filter(Boolean)), JSON.stringify([[{ kind: 'command', status: 'completed', description: 'Build it' }]]), 'merge disk: the caption sits once, on the woken reply')
  ok(!!messages[10].wokenBy, 'merge disk: the woken reply is the merged one')
}

// SendMessage on disk (test/fixtures/sendmessage, CLI 2.1.331): main's message reaches the agent as an isMeta
// `coordinator` record, read as a coordinator entry in delivery order. A resume's notice names the SendMessage, which
// is no Agent call, so only the first run stamps the Agent.
{
  const { mkdtempSync, mkdirSync, copyFileSync, readFileSync: read, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { readTranscriptAtPath, readAgentTranscriptByToolUseId } = await import('../src/main/sessions/transcript.ts')
  const { entriesOf } = await import('../src/renderer/src/lib/agents.ts')
  const fx = (f: string): URL => new URL(`./fixtures/sendmessage/${f}`, import.meta.url)
  const home = mkdtempSync(join(tmpdir(), 'clui-send-'))
  const dir = join(home, 'projects', 'p', 's', 'subagents')
  mkdirSync(dir, { recursive: true })
  copyFileSync(fx('subagent.meta.json'), join(dir, 'agent-a346a162ba7618e7e.meta.json'))
  copyFileSync(fx('subagent.jsonl'), join(dir, 'agent-a346a162ba7618e7e.jsonl'))
  const reworded = read(fx('subagent.jsonl'), 'utf8').replace('The coordinator sent a message while you were working:', 'The coordinator says:')
  writeFileSync(join(dir, 'agent-b2.meta.json'), JSON.stringify({ toolUseId: 'tu-b2' }))
  writeFileSync(join(dir, 'agent-b2.jsonl'), reworded)
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = home
  const sub = await readAgentTranscriptByToolUseId('toolu_bdrk_01HjJsSWv8obUaMYrUUKZHuq')
  const alt = await readAgentTranscriptByToolUseId('tu-b2')
  if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = prev
  const coord = sub.messages.filter((m) => m.coordinator)
  equal(JSON.stringify(coord.map((m) => m.text)), JSON.stringify(['Also include the word BANANA in your reply.', 'Now reply with the word CHERRY.']), 'send disk: two coordinator messages, wrapper stripped')
  ok(!sub.messages.some((m) => m.text.includes('The coordinator sent')), 'send disk: the CLI wrapper shows nowhere')
  const altCoord = alt.messages.filter((m) => m.coordinator)
  ok(altCoord.length === 2 && altCoord[0].text.startsWith('The coordinator says:\nAlso include the word BANANA') && altCoord[0].text.endsWith('current task.'), 'send disk: a reworded wrapper keeps the full text', JSON.stringify(altCoord[0]?.text))
  const entries = entriesOf(sub.messages)
  const banana = entries.findIndex((e) => e.kind === 'coordinator' && e.text.includes('BANANA'))
  const before = entries.findIndex((e) => e.kind === 'text' && e.text.startsWith('All three'))
  ok(before >= 0 && banana > before && entries.filter((e) => e.kind === 'coordinator').length === 2, 'send disk: entries keep delivery order, BANANA after the first report', `${before} ${banana}`)

  const { messages } = await readTranscriptAtPath(fileURLToPath(fx('main.jsonl')))
  const tools = messages.flatMap((m) => m.tools)
  const agent = tools.find((t) => t.name === 'Agent')
  const sends = tools.filter((t) => t.name === 'SendMessage')
  ok(agent?.notifiedAt !== undefined, 'send disk: the Agent keeps its first notice', JSON.stringify(agent?.notifiedAt))
  ok(sends.length === 2 && sends.every((t) => t.notifiedAt === undefined && typeof t.result === 'string' && t.result.startsWith('{"success":true')), 'send disk: no SendMessage is stamped, each keeps its JSON result', JSON.stringify(sends.map((t) => [t.notifiedAt, t.result?.slice(0, 20)])))
}

// A background agent's notice carries its running time summed over every run (test/fixtures/sendmessage, CLI 2.1.331).
{
  const wire = readFileSync(new URL('./fixtures/sendmessage/wire.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const notes = feed(new EventMapper(), wire).filter((e) => e.type === 'bg-task-notification')
  equal(JSON.stringify(notes.map((e) => e.durationMs)), '[3259,5250,11961]', 'mapper: each agent notice carries the cumulative duration')
}

// A subagent's SendMessage to main arrives as a peer result naming its task (live 2.1.331); a peer session's names none.
{
  const peer = (origin: Record<string, unknown>): any => feed(new EventMapper(), [{ type: 'result', session_id: 's', origin: { kind: 'peer', ...origin } }]).find((e) => e.type === 'peer-message')
  const sub = peer({ from: 'a7cbb5d9bf18f15cd', senderTaskId: 'a7cbb5d9bf18f15cd', name: 'general-purpose', body: 'QUESTION-FROM-ASKER' })
  ok(sub?.senderTaskId === 'a7cbb5d9bf18f15cd' && sub.name === 'general-purpose' && sub.from === 'general-purpose' && sub.body === 'QUESTION-FROM-ASKER', 'mapper: a subagent peer message keeps its sender task and type', JSON.stringify(sub))
  ok(peer({ from: 'other-ab12', name: 'other', body: 'hi' })?.senderTaskId === undefined, 'mapper: a peer session names no sender task')
}

// Plugin UI messages: sanitized in main, deduped by uuid, routed by subtype.
{
  const m = new EventMapper()
  const ui = (subtype: string, over: Record<string, unknown>): any[] =>
    m.map({ type: 'system', subtype, plugin: 'my-mod', session_id: 's', ...over })
  const [log] = ui('ui_log', {
    uuid: 'u1',
    text: 'a\r\nb\t\u001b[31mred\u001b[0m \u001b]8;;javascript:alert(1)\u0007link\u001b]8;;\u0007 \u001b]0;title\u001b\\x\u0007‮evil⁦​z﻿'
  })
  ok(log?.type === 'mod-log' && log.text === 'a\nb\tred link xevilz', `mapper: ui_log text is stripped to plain text (${JSON.stringify(log?.text)})`)
  ok(ui('ui_log', { uuid: 'u1', text: 'again' }).length === 0, 'mapper: a repeated uuid is dropped')
  const [named] = m.map({ type: 'system', subtype: 'ui_log', plugin: '‮\u001b[1m  \n', text: 'x' })
  ok(named?.plugin === 'unnamed', 'mapper: a plugin name that strips to nothing reads unnamed')
  const [long] = m.map({ type: 'system', subtype: 'ui_log', plugin: 'p'.repeat(60), text: 'x' })
  ok(long?.plugin.length === 40, 'mapper: plugin name is capped at 40')
  const [st] = ui('ui_status', { text: 'building' })
  ok(st?.type === 'mod-status' && st.text === 'building', 'mapper: ui_status carries its text')
  ok(ui('ui_status', { text: null })[0]?.text === null && ui('ui_status', { text: '' })[0]?.text === null, 'mapper: null or empty status clears')
  ok(ui('ui_status', { text: 3 }).length === 0, 'mapper: a non-string status is ignored')
  const [t] = ui('ui_toast', { text: 'done', timeout_ms: 9000 })
  ok(t?.type === 'mod-toast' && t.timeoutMs === 9000, 'mapper: ui_toast keeps timeout_ms')
  ok(ui('ui_toast', { text: 'x' })[0]?.timeoutMs === 4000, 'mapper: missing timeout_ms defaults to 4000')
  ok(ui('ui_toast', { text: '\u001b[0m' }).length === 0, 'mapper: a toast that strips to nothing is dropped')
}

// A result names the uuids it answered, which is how the user's turn end is found.
{
  const m = new EventMapper()
  m.trackSent('u1', false)
  const [bg] = feed(m, [{ type: 'result', origin: { kind: 'task-notification' }, user_message_uuids: ['u1'], session_id: 's' }])
  ok(bg.answersUser === true, 'mapper: a woken result that took the user message in answers the user')
  m.trackSent('u2', false)
  m.trackSent('s1', true)
  const [first] = feed(m, [{ type: 'result', user_message_uuids: ['u2'], session_id: 's' }])
  ok(first.sendNowPending === true, 'mapper: an unanswered Send now marks the result as not the end')
  const [second] = feed(m, [{ type: 'result', user_message_uuids: ['s1'], session_id: 's' }])
  ok(second.sendNowPending === false && second.answersUser, 'mapper: the sent message\'s own result ends it')
  ok(feed(m, [{ type: 'command_lifecycle', command_uuid: 's1', state: 'started' }]).length === 0, 'mapper: Clui\'s own lifecycle frames are not a peer\'s')
  ok(feed(m, [{ type: 'command_lifecycle', command_uuid: 'other', state: 'started' }])[0]?.type === 'peer-pending', 'mapper: a foreign lifecycle still opens a peer placeholder')
  ok(feed(m, [{ type: 'command_lifecycle', command_uuid: 'cron', state: 'started', wakeup_source: 'schedule_wakeup' }]).length === 0, 'mapper: a scheduled turn opens no peer placeholder')
}

// terminal_reason: limits and stops are notes, errors keep the box.
{
  const one = (env: Record<string, unknown>, stop = false): any[] => {
    const m = new EventMapper()
    if (stop) m.markInterrupted()
    return feed(m, [{ type: 'result', session_id: 's', ...env }])
  }
  const lim = one({ subtype: 'error_max_turns', is_error: true, terminal_reason: 'max_turns', errors: ['Reached maximum number of turns (1)'] })
  ok(lim[0].endReason?.kind === 'max-turns' && lim[0].endReason.limit === 1 && !lim.some((e) => e.type === 'error'), 'mapper: a turn limit is a note, not an error')
  const stopped = one({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' }, true)
  ok(stopped[0].endReason?.kind === 'stopped' && !stopped.some((e) => e.type === 'error'), 'mapper: a Stop reads as stopped by you')
  const budget = one({ subtype: 'error_max_budget_usd', is_error: true, terminal_reason: 'budget_exhausted', errors: ['Reached maximum budget ($0.5)'] })
  ok(budget[0].endReason?.kind === 'budget' && budget[0].endReason.limit === 0.5 && !budget.some((e) => e.type === 'error'), 'mapper: a budget limit is a note')
  const failed = one({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'model_error', result: 'boom' })
  ok(failed[0].endReason?.kind === 'failed' && failed.some((e) => e.type === 'error'), 'mapper: an error keeps the red box')
  const unknownErr = one({ is_error: true, terminal_reason: 'brand_new_failure', result: 'x' })
  ok(unknownErr.some((e) => e.type === 'error'), 'mapper: an unknown reason on an error stays an error')
  const early = one({ is_error: false, terminal_reason: 'brand_new_stop' })
  ok(early[0].endReason?.kind === 'early' && early[0].endReason.reason === 'brand_new_stop', 'mapper: an unknown non-error reason is an early stop')
  ok(one({ terminal_reason: 'completed', duration_ms: 1234 })[0].durationMs === 1234 && !one({ terminal_reason: 'completed' })[0].endReason, 'mapper: a completed turn carries its duration and no reason')
  const local = one({ local_command: 'usage', num_turns: 0, model_usage_since_last_result: { m: { costUSD: 0 } }, total_cost_usd: 0 })
  ok(local[0].usage === undefined, 'mapper: a local command has no per-turn usage')
  const priced = one({ model_usage_since_last_result: { m: { costUSD: 0.1, costBasis: 'list' } }, total_cost_usd: 0.1 })
  ok(priced[0].usage?.models[0]?.costBasis === 'list', 'mapper: costBasis rides on the turn usage')
  const woken = one({ origin: { kind: 'task-notification' }, model_usage_since_last_result: { m: { costUSD: 0.2 } }, total_cost_usd: 0.2 })
  ok(woken[0].usage?.costUSD === 0.2, 'mapper: a woken turn gets its own usage')
  // A resumed process's second result (2.1.311 capture): modelUsage carries the session's total, the since field this turn.
  const resumed = one({
    modelUsage: { h: { costUSD: 0.04565, outputTokens: 149, cacheReadInputTokens: 82247 } },
    model_usage_since_last_result: { h: { costUSD: 0.00432, outputTokens: 38, cacheReadInputTokens: 28278 } },
    total_cost_usd: 0.04565
  })
  ok(resumed[0].usage?.costUSD === 0.00432 && resumed[0].usage.outputTokens === 38 && resumed[0].usage.cacheReadInputTokens === 28278, 'mapper: turn usage is the since-last-result slice, not the total')
}

// Auto mode: the check heartbeat, and a call it held back without running.
{
  const m = new EventMapper()
  const [c] = feed(m, [{ type: 'system', subtype: 'permission_check_status', tool_use_id: 't', status: 'checking' }])
  ok(c?.type === 'permission-check' && c.checking, 'mapper: permission_check_status checking')
  ok(!feed(m, [{ type: 'system', subtype: 'permission_check_status', tool_use_id: 't', status: 'done' }])[0].checking, 'mapper: permission_check_status done')
  const tr = (kind: string): any => feed(m, [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'x' }] }, tool_result_meta: [{ id: 't', non_execution_kind: kind }] }])[0]
  ok(tr('automode-unavailable').notRun === 'unchecked', 'mapper: a classifier no-answer is not run')
  ok(!tr('automode-blocked').notRun && !tr('user-rejected').notRun, 'mapper: a refusal is still a failure')
}

// 2.1.345: a reply that also holds AskUserQuestion skips its other calls, which never ran.
{
  const skip = {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: '[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]' }] },
    tool_result_meta: [{ id: 't', non_execution_kind: 'cancelled' }]
  }
  const [r] = feed(new EventMapper(), [skip])
  ok(r.notRun === 'skipped' && !r.stopped, 'mapper: a call skipped for a question is not run')
  const m = new EventMapper()
  m.markInterrupted()
  const [s] = feed(m, [skip])
  ok(s.stopped && !s.notRun, "mapper: a cancelled call during Clui's own stop stays stopped")
  const [c] = feed(new EventMapper(), [{ ...skip, message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'x' }] } }])
  ok(!c.notRun && !c.stopped && c.isError, 'mapper: any other cancelled call is still a failure')
}

// An oversized first message crosses the threshold with nothing to summarize (live 2.1.346).
{
  const m = new EventMapper()
  const [f] = m.map({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'too_few_groups' }) as any[]
  ok(f?.type === 'compact-status' && f.state === 'failed' && f.error === 'too_few_groups', 'mapper: compact_error rides on the failure')
  const [g] = m.map({ type: 'system', subtype: 'status', status: null, compact_result: 'failed' }) as any[]
  ok(g.state === 'failed' && !('error' in g), 'mapper: a failure without a code carries none')
}

// Bedrock region mismatch (seen live): the CLI's copy offers a --model flag a GUI user has no use for.
{
  const text = 'API Error (us.anthropic.claude-haiku-5-5): 400 The provided model identifier is invalid. Your Bedrock inference profiles list this model as eu.anthropic.claude-haiku-5-5. To use it, run --model eu.anthropic.claude-haiku-5-5.'
  const run = (body: string, model = 'us.anthropic.claude-haiku-5-5'): any[] => {
    const m = new EventMapper()
    m.map({ type: 'system', subtype: 'init', model, session_id: 's' })
    return feed(m, [
      { type: 'assistant', is_api_error_message: true, api_error_status: 400, error: 'model_not_found', message: { model: '<synthetic>', content: [{ type: 'text', text: body }] } },
      { type: 'result', subtype: 'success', is_error: true, api_error_status: 400, result: body, session_id: 's' }
    ])
  }
  const evs = run(text)
  const errors = evs.filter((e) => e.type === 'error')
  equal(
    errors.map((e) => e.message).join('|'),
    "Haiku 5.5 isn't offered in this AWS region. Choose a model in the model picker, then send your message again. Bedrock suggests eu.anthropic.claude-haiku-5-5.",
    'mapper: a region mismatch points at the model picker'
  )
  ok(!evs.some((e) => e.type === 'text-delta'), 'mapper: the --model copy never renders')
}

// rate_limit_event
{
  const m = new EventMapper()
  const [r] = feed(m, [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 100, rateLimitType: 'five_hour', isUsingOverage: true } }])
  ok(r?.type === 'rate-limit' && r.info.status === 'rejected' && r.info.extraUsage && r.info.window === 'five_hour' && r.info.resetsAt === 100, 'mapper: rate_limit_event maps')
  ok(feed(m, [{ type: 'rate_limit_event', rate_limit_info: { status: 'weird' } }]).length === 0, 'mapper: an unknown limit status is dropped')
}

// A foreground shell isn't background work until it's moved there.
{
  const m = new EventMapper()
  ok(feed(m, [{ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu', task_type: 'local_bash', is_backgrounded: false, description: 'Sleep' }]).length === 0, 'mapper: a foreground shell gets no tray handle')
  const moved = feed(m, [{ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { is_backgrounded: true } }])
  ok(moved[0]?.type === 'bg-task-started' && moved[0].taskType === 'local_bash' && moved[0].description === 'Sleep', 'mapper: a shell moved to the background joins the tray')
  ok(feed(m, [{ type: 'system', subtype: 'task_started', task_id: 'b2', task_type: 'local_bash', is_backgrounded: true }])[0]?.type === 'bg-task-started', 'mapper: a background shell joins the tray')
}

// A WebSocket Monitor (CLI 2.1.334 stream) is background work from its start to its stop.
{
  const m = new EventMapper()
  const sys = { type: 'system', run_id: '0mx75qdsy-92b5418e', session_id: '4291c624-a301-4ae2-8ae8-98b0a6825197' }
  const [started] = feed(m, [{ ...sys, subtype: 'task_started', task_id: 's1uaai7r5', tool_use_id: 'toolu_bdrk_01CptHmHF5GiinLMR1V2LaXC', description: 'local ticks', task_type: 'monitor_ws' }])
  ok(started?.type === 'bg-task-started' && started.taskType === 'monitor_ws' && started.toolUseId === 'toolu_bdrk_01CptHmHF5GiinLMR1V2LaXC' && started.description === 'local ticks', 'mapper: a ws monitor joins the tray')
  const [updated] = feed(m, [{ ...sys, subtype: 'task_updated', task_id: 's1uaai7r5', patch: { status: 'killed', end_time: 1796278329416 } }])
  ok(updated?.type === 'bg-task-updated' && updated.status === 'killed', 'mapper: a ws monitor kill comes through')
  const [note] = feed(m, [{ ...sys, subtype: 'task_notification', task_id: 's1uaai7r5', tool_use_id: 'toolu_bdrk_01CptHmHF5GiinLMR1V2LaXC', status: 'stopped', summary: 'local ticks' }])
  ok(note?.type === 'bg-task-notification' && note.status === 'stopped' && note.summary === 'local ticks', 'mapper: a ws monitor stop comes through')
  equal(feed(m, [{ ...sys, subtype: 'task_updated', task_id: 's1uaai7r5', patch: { status: 'killed' } }]).length, 0, 'mapper: a stopped ws monitor leaves the tray')
}

// Send now: the turn it cuts reads 'cut', and its interrupted tool reads stopped.
{
  const m = new EventMapper()
  m.trackSent('u1', false)
  m.trackSent('n1', true)
  const [tr] = feed(m, [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'x' }] }, tool_result_meta: [{ id: 't', non_execution_kind: 'user-rejected' }] }])
  ok(tr.stopped === true, 'mapper: a tool a Send now cut reads stopped')
  const out = feed(m, [{ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools', user_message_uuids: ['u1'], session_id: 's' }])
  ok(out[0].endReason?.kind === 'cut' && out[0].sendNowPending && !out.some((e: any) => e.type === 'error'), 'mapper: the cut turn reads cut, with no red box')
  const plain = new EventMapper()
  const [denied] = feed(plain, [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'x' }] }, tool_result_meta: [{ id: 't', non_execution_kind: 'user-rejected' }] }])
  ok(!denied.stopped, 'mapper: a refused permission with no interrupt out is not stopped')
}

// The raw tool result (whole-file texts and patches) is the ledger's, never the renderer's.
{
  const raw = readFileSync(new URL('./fixtures/ledger/s0-6.stream.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const texts = raw.flatMap((e) => [e.tool_use_result?.originalFile, e.tool_use_result?.original_file, e.tool_use_result?.updated_file]).filter((t) => typeof t === 'string')
  const out = JSON.stringify(feed(new EventMapper(), raw))
  ok(texts.length === 5 && !/originalFile|original_file|updated_file|structuredPatch/.test(out), 'mapper: tool_use_result fields never reach a DomainEvent')
  ok(texts.every((t) => !out.includes(JSON.stringify(t).slice(1, -1))), 'mapper: no whole-file text reaches a DomainEvent')
}

// denials join their permission_denied event or the gate by tool_use_id, and the join resets per turn
{
  const m = new EventMapper()
  const denied = (id: string, type: string, reason?: string) => ({
    type: 'system',
    subtype: 'permission_denied',
    tool_name: 'Bash',
    tool_use_id: id,
    decision_reason_type: type,
    ...(reason ? { decision_reason: reason } : {}),
    message: 'model-facing text'
  })
  const gate = (req: string, id: string) => ({ type: 'control_request', request_id: req, request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: id, input: {} } })
  const result = (ids: string[], extra: object = {}) => ({
    type: 'result',
    session_id: 's',
    permission_denials: ids.map((id) => ({ tool_name: 'Bash', tool_use_id: id, tool_input: { command: id } })),
    ...extra
  })
  const evs = feed(m, [
    denied('t1', 'safetyCheck', 'Dangerous rm operation on mounted drive path: /Volumes/x'),
    denied('t2', 'subcommandResults'),
    denied('t3', 'classifier'),
    denied('t4', 'hook'),
    denied('t5', 'somethingNew'),
    gate('r1', 't6'),
    gate('r2', 't7'),
    { type: 'control_cancel_request', request_id: 'r2' },
    gate('r3', 't9'),
    denied('t9', 'safetyCheck'),
    result(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'])
  ])
  const d = evs.find((e) => e.type === 'result')?.denials ?? []
  const by = Object.fromEntries(d.map((x: any) => [x.input.command, x]))
  equal(by.t1.source, 'safety', 'mapper: safetyCheck → safety')
  equal(by.t1.reason, 'Dangerous rm operation on mounted drive path: /Volumes/x', 'mapper: decision_reason carried verbatim')
  equal(by.t2.source, 'rule', 'mapper: subcommandResults → rule')
  ok(!('reason' in by.t2), 'mapper: no decision_reason → no reason, never the model-facing message')
  equal(by.t3.source, 'classifier', 'mapper: classifier → classifier')
  equal(by.t4.source, 'rule', 'mapper: hook → rule')
  equal(by.t5.source, 'rule', 'mapper: unknown decision_reason_type → rule')
  equal(by.t6.source, 'you', 'mapper: gated call denied with no event → you')
  ok(!('source' in by.t7), 'mapper: a withdrawn gate is not the user denying')
  ok(!('source' in by.t8), 'mapper: no event and no gate → unattributed')
  equal(by.t9.source, 'safety', 'mapper: an event outranks the gate')
  ok(d.every((x: any) => !JSON.stringify(x).includes('model-facing')), 'mapper: message field never reaches a denial')

  const next = feed(m, [result(['t1', 't6'])]).find((e) => e.type === 'result')?.denials ?? []
  ok(next.every((x: any) => !('source' in x)), 'mapper: the join clears at the owned result')

  const m2 = new EventMapper()
  feed(m2, [denied('b1', 'safetyCheck'), result([], { origin: { kind: 'task-notification' } })])
  const after = feed(m2, [result(['b1'])]).find((e) => e.type === 'result')?.denials ?? []
  equal(after[0]?.source, 'safety', "mapper: a bg result doesn't wipe the user turn's join")
}

// Auto mode couldn't check a call (2.1.337 schema, unseen live): the denial carries its code or the
// result's auto_mode_unchecked, and the rewritten success-but-error result ends 'unchecked', not 'failed'.
{
  const { noticeGroup } = await import('../src/renderer/src/lib/denialNotice.ts')
  const codes = ['auto_mode_no_check_in_session', 'auto_mode_stop_no_check_in_session', 'auto_mode_stop_no_result_for_calls', 'auto_mode_stop_no_verdict']
  const m = new EventMapper()
  const evs = feed(m, [
    ...codes.map((code, i) => ({ type: 'system', subtype: 'permission_denied', tool_use_id: `c${i}`, decision_reason_type: 'classifier', decision_reason_code: code })),
    { type: 'system', subtype: 'permission_denied', tool_use_id: 'j', decision_reason_type: 'classifier', decision_reason: 'Looks destructive' },
    {
      type: 'result',
      subtype: 'success',
      is_error: true,
      session_id: 's',
      result: "Here's what I did.",
      errors: ['Auto mode could not check some actions Claude tried, so they did not run: Bash. Try again. [auto_mode_unchecked]'],
      permission_denials: [
        ...codes.map((_, i) => ({ tool_name: 'Bash', tool_use_id: `c${i}`, tool_input: { command: `c${i}` } })),
        { tool_name: 'Bash', tool_use_id: 'j', tool_input: { command: 'j' } },
        { tool_name: 'Bash', tool_use_id: 'u', tool_input: { command: 'u' }, auto_mode_unchecked: 'no_verdict' },
        { tool_name: 'Bash', tool_use_id: 'x', tool_input: { command: 'x' }, auto_mode_unchecked: 'bogus' }
      ]
    }
  ])
  const res = evs.find((e) => e.type === 'result')
  const by = Object.fromEntries(res.denials.map((x: any) => [x.input.command, x]))
  ok(codes.every((code, i) => by[`c${i}`].code === code && noticeGroup(by[`c${i}`]) === 'unchecked'), 'mapper: every auto_mode code groups as unchecked, never classifier')
  ok(by.j.source === 'classifier' && !by.j.code && noticeGroup(by.j) === 'classifier' && by.j.reason === 'Looks destructive', 'mapper: a judged classifier denial is unchanged')
  ok(by.u.unchecked === 'no_verdict' && noticeGroup(by.u) === 'unchecked', "mapper: the result's auto_mode_unchecked joins the denial")
  ok(!('unchecked' in by.x), 'mapper: an unknown auto_mode_unchecked value is dropped')
  equal(JSON.stringify(res.endReason), JSON.stringify({ kind: 'unchecked', count: 1, detail: 'Auto mode could not check some actions Claude tried, so they did not run: Bash. Try again.' }), 'mapper: the rewritten result ends unchecked with its count and detail')
  ok(!evs.some((e) => e.type === 'error'), 'mapper: an unchecked end gets no red box')

  const tagOnly = feed(new EventMapper(), [{ type: 'result', subtype: 'success', is_error: true, session_id: 's', errors: ['x [auto_mode_unchecked]'] }])
  equal(JSON.stringify(tagOnly[0].endReason), JSON.stringify({ kind: 'unchecked', count: 0, detail: 'x' }), 'mapper: the tag alone ends unchecked with count 0')
  const stopped = feed(new EventMapper(), [{ type: 'result', subtype: 'error_during_execution', is_error: true, stopped_by_permission_check: true, session_id: 's', errors: ['x [auto_mode_unchecked]'], permission_denials: [{ tool_name: 'Bash', tool_use_id: 'b', auto_mode_unchecked: 'no_check_in_session' }] }])
  equal(JSON.stringify(stopped[0].endReason), JSON.stringify({ kind: 'unchecked', count: 1, detail: 'x' }), 'mapper: a turn stopped at an unrunnable check ends unchecked too')
  const halted = feed(new EventMapper(), [{ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 's', errors: ['x [auto_mode_unchecked]'] }])
  ok(halted[0].endReason?.kind !== 'unchecked', 'mapper: an execution error without the permission-check flag is not unchecked')
  const plain = feed(new EventMapper(), [{ type: 'result', subtype: 'success', is_error: true, session_id: 's', result: 'boom', errors: ['boom'] }])
  ok(plain[0].endReason?.kind === 'failed' && plain.some((e) => e.type === 'error'), 'mapper: a plain is_error result still fails')

  const [gate] = feed(new EventMapper(), [{ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, decision_reason_code: 'org_ask_ceiling' } }])
  equal(gate.decisionReasonCode, 'org_ask_ceiling', 'mapper: can_use_tool carries decision_reason_code')
}

// init's mcp_servers (shape verified on 2.1.319) reaches session-init as name + status; junk entries drop.
{
  const m = new EventMapper()
  const [init] = m.map({
    type: 'system',
    subtype: 'init',
    session_id: 's',
    mcp_servers: [{ name: 'clui-surface', status: 'connected', source: 'dynamic' }, { name: 3 }, null]
  } as any) as any[]
  equal(JSON.stringify(init.mcpServers), JSON.stringify([{ name: 'clui-surface', status: 'connected' }]), 'mapper: init carries the live MCP servers')
  equal((m.map({ type: 'system', subtype: 'init', session_id: 's' }) as any[])[0].mcpServers.length, 0, 'mapper: no mcp_servers, empty list')
}

// The live command list (initialize response and commands_changed, shape verified on 2.1.331) keeps builtin and
// plugin; malformed entries drop.
{
  const { normalizeSlashCommands } = await import('../src/shared/events.ts')
  const raw = [
    { name: 'compact', description: 'Free context', argumentHint: '', builtin: true },
    { name: 'ship', description: 'Ship it (project)', argumentHint: '<msg>' },
    { name: 'handoff', description: 'Toggle handoff', argumentHint: '[10-90 | now]', plugin: 'handoff', aliases: ['l', 3] },
    { name: 'probeplug:plugskill', description: '(probeplug) Plugin probe skill', argumentHint: '', aliases: ['plugskill'] },
    { name: 7 },
    null,
    'x'
  ]
  const cmds = normalizeSlashCommands(raw)
  equal(cmds.map((c) => c.name).join(','), 'compact,ship,handoff,probeplug:plugskill', 'commands: malformed entries drop')
  equal(cmds[0].builtin, true, 'commands: builtin kept')
  equal(cmds[1].builtin, false, 'commands: a skill is not builtin')
  equal(cmds[2].plugin, 'handoff', 'commands: plugin kept')
  equal(cmds[3].plugin, undefined, 'commands: a plugin command without the field has none')
  equal(cmds[3].description, '(probeplug) Plugin probe skill', 'commands: the normalizer leaves the description whole')
  equal(JSON.stringify(cmds[2].aliases), '["l"]', 'commands: non-string aliases drop')
  equal(normalizeSlashCommands({}).length, 0, 'commands: a non-array is empty')

  const m = new EventMapper()
  const evs = m.map({ type: 'system', subtype: 'commands_changed', commands: raw, session_id: 's', uuid: 'u' }) as any[]
  equal(evs.length, 1, 'mapper: commands_changed maps to one event')
  equal(evs[0].type, 'slash-commands', 'mapper: commands_changed is a slash-commands event')
  equal(JSON.stringify(evs[0].commands), JSON.stringify(cmds), 'mapper: commands_changed uses the shared normalizer')
  equal((m.map({ type: 'system', subtype: 'commands_changed', commands: [] }) as any[]).length, 0, 'mapper: an empty commands_changed is dropped')
}

// Workflows: an agent's figures pass through once it's done, a running one has only its start and model; a gate from
// a workflow agent names it by agent id, one from a known subagent keeps its tool call.
{
  const m = new EventMapper()
  feed(m, [{ type: 'system', subtype: 'task_started', task_id: 'w1', tool_use_id: 'tu-w', task_type: 'local_workflow', workflow_name: 'review' }])
  const progress = (it: object): any =>
    feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'w1', workflow_progress: [{ type: 'workflow_phase', index: 1, title: 'Map' }, { type: 'workflow_agent', index: 1, phaseIndex: 1, label: 'Map reads', agentId: 'a1', ...it }] }])[0]
  const done = progress({ state: 'done', tokens: 41000, durationMs: 70000, startedAt: 5, toolCalls: 3, model: 'm', agentType: 'Explore' })
  const a = done?.agents[0]
  ok(done?.phases[0]?.title === 'Map' && !('tokens' in a) && a.durationMs === 70000 && a.startedAt === 5 && a.toolCalls === 3 && a.model === 'm' && a.agentType === 'Explore', 'mapper: a done workflow agent carries its figures, never its tokens', JSON.stringify(a))
  const run = progress({ state: 'start', startedAt: 9, model: 'm' })?.agents[0]
  ok(run?.startedAt === 9 && run.model === 'm' && run.toolCalls === undefined && run.durationMs === undefined, 'mapper: a running workflow agent has no tool calls or duration yet', JSON.stringify(run))
  const ended = feed(m, [{ type: 'system', subtype: 'task_notification', task_id: 'w1', status: 'completed', summary: 'Dynamic workflow "review" completed' }])[0]
  ok(ended?.type === 'workflow-ended' && ended.summary === 'Dynamic workflow "review" completed', 'mapper: a workflow end carries its summary')

  const gate = (agent_id: string): any => m.map({ type: 'control_request', request_id: `r-${agent_id}`, request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-b', agent_id, input: {} } })[0]
  const wfAsk = gate('a1')
  ok(wfAsk?.agentId === 'a1' && wfAsk.agentToolUseId === undefined, 'mapper: a workflow agent gate names its agent id')
  feed(m, [{ type: 'system', subtype: 'task_started', task_id: 'sub1', tool_use_id: 'tu-sub', task_type: 'local_agent', description: 'Probe' }])
  const subAsk = gate('sub1')
  ok(subAsk?.agentToolUseId === 'tu-sub' && subAsk.agentId === undefined, 'mapper: a subagent gate keeps its Agent tool call')
}

// A subagent's task_progress carries its tool calls so far under its launching call, never its tokens; a workflow's
// still maps to its tree.
{
  const m = new EventMapper()
  feed(m, [
    { type: 'system', subtype: 'task_started', task_id: 'sub1', tool_use_id: 'tu-sub', task_type: 'local_agent', description: 'Probe' },
    { type: 'system', subtype: 'task_started', task_id: 'w1', tool_use_id: 'tu-w', task_type: 'local_workflow', workflow_name: 'review' }
  ])
  const usage = feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1', usage: { total_tokens: 12346, tool_uses: 2, duration_ms: 3710 } }])
  ok(usage.length === 1 && usage[0].type === 'agent-usage' && usage[0].toolUseId === 'tu-sub' && usage[0].toolUses === 2 && !('tokens' in usage[0]), 'mapper: a subagent task_progress emits agent-usage for its launching call', JSON.stringify(usage))
  ok(feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1' }]).length === 0, 'mapper: a subagent task_progress with no usage emits nothing')
  ok(feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1', usage: { total_tokens: 7 } }]).length === 0, 'mapper: a subagent task_progress with only tokens emits nothing')
  const result = (tool_use_result: unknown): any =>
    feed(m, [{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-sub', content: 'done' }] }, tool_use_result }])[0]
  ok(result({ status: 'completed', totalTokens: 13584, totalToolUseCount: 14 })?.toolUses === 14, "mapper: an Agent call's result carries its tool calls")
  ok(!('toolUses' in result('plain text')) && !('toolUses' in result(null)), 'mapper: a result without a count carries none')
  ok(result({ status: 'completed', resolvedModel: 'claude-haiku-4-5-20251001' })?.resolvedModel === 'claude-haiku-4-5-20251001' && !('resolvedModel' in result({ resolvedModel: '' })), "mapper: an Agent call's result names the model it ran on")
  const wf = feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'w1', usage: { total_tokens: 9 }, workflow_progress: [{ type: 'workflow_phase', index: 1, title: 'Map' }] }])
  ok(wf.length === 1 && wf[0].type === 'workflow-progress' && !('totalTokens' in wf[0]), 'mapper: a workflow task_progress still emits only workflow-progress, without tokens', JSON.stringify(wf))
  const step = feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1', tool_use_id: 'tu-sub', description: '  Running   Run first\n command \u2014 then \u2013 more ', subagent_type: 'general-purpose', usage: { total_tokens: 12707, tool_uses: 1, duration_ms: 1573 }, last_tool_name: 'Bash' }])
  ok(step.length === 1 && step[0].type === 'agent-usage' && step[0].toolUses === 1 && step[0].activity === 'Running Run first command - then - more', 'mapper: a step carries its description, whitespace collapsed and dashes plain', JSON.stringify(step))
  const bare = feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1', description: 'Reading files' }])
  ok(bare.length === 1 && bare[0].type === 'agent-usage' && bare[0].toolUses === undefined && bare[0].activity === 'Reading files', 'mapper: a step with no usage still carries its description', JSON.stringify(bare))
  const blank = feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1', description: ' \n ', usage: { total_tokens: 5, tool_uses: 0 } }])
  ok(blank.length === 1 && blank[0].type === 'agent-usage' && blank[0].activity === undefined && blank[0].toolUses === 0, 'mapper: a blank description carries no activity, and a recorded 0 still counts', JSON.stringify(blank))
  const long = feed(m, [{ type: 'system', subtype: 'task_progress', task_id: 'sub1', description: 'x'.repeat(400) }])
  ok(long[0]?.type === 'agent-usage' && long[0].activity?.length === 300, 'mapper: an activity is capped at 300 chars')
}

// optional API features off: /clear becomes a new session, the level rides along, plain-mode stays unmapped
{
  const m = new EventMapper()
  const [off] = m.map({ type: 'system', subtype: 'informational', level: 'warning', content: 'Optional API features are off after a refused request. /clear turns them back on.' })
  equal(JSON.stringify(off), JSON.stringify({ type: 'cli-message', blocked: false, text: 'Optional API features are off after a refused request. A new session turns them back on.', level: 'warning', remedy: 'new-session' }), 'mapper: plain-mode informational offers a new session')
  const [other] = m.map({ type: 'system', subtype: 'informational', level: 'warning', content: 'Something else.' })
  equal(JSON.stringify(other), JSON.stringify({ type: 'cli-message', blocked: false, text: 'Something else.', level: 'warning' }), 'mapper: an unmatched warning keeps its text and level')
  const [info] = m.map({ type: 'system', subtype: 'informational', level: 'info', content: 'Stop says: hi' })
  ok(!('level' in info) && !('remedy' in info), 'mapper: a non-warning informational carries no level')
  equal(m.map({ type: 'system', subtype: 'notification', key: 'plain-mode', color: 'warning' }).length, 0, 'mapper: plain-mode notification stays unmapped')
}

// 2.1.351: a call that failed on an MCP server's sign-in names the server in tool_result_meta's remedy.
{
  const text = 'MCP server "srv" needs you to sign in again (run /mcp to re-authenticate)'
  const tr = (meta: object): any =>
    feed(new EventMapper(), [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: text }] }, tool_result_meta: [{ id: 't', ...meta }] }])[0]
  const remedy = { kind: 'mcp_needs_auth', servers: ['srv'], sign_in: 'only' }
  equal(JSON.stringify(tr({ mcp_error_source: 'user_auth', remedy }).needsAuth), '{"server":"srv","only":true}', 'mapper: needs-auth remedy names the server')
  equal(tr({ remedy, rewritten_by_plugin: true }).needsAuth.only, false, "mapper: a plugin's rewrite takes back the leave to word it")
  equal(tr({ remedy: { ...remedy, sign_in: 'also' } }).needsAuth.only, false, 'mapper: a result saying more keeps its words')
  ok(!tr({ remedy: { kind: 'mcp_disabled', servers: ['srv'] } }).needsAuth, 'mapper: another remedy offers no sign-in')
  ok(!tr({ remedy: { kind: 'mcp_needs_auth', servers: [] } }).needsAuth, 'mapper: a remedy naming no server offers none')
  equal(tr({ remedy }).content, text, 'mapper: the result text is untouched')
  equal(withoutMcpAdvice(text), 'MCP server "srv" needs you to sign in again.', 'mcp advice: the /mcp pointer is cut and the sentence closed')
  equal(withoutMcpAdvice('Token refused.'), 'Token refused.', 'mcp advice: other text is kept')
}

// A turn the CLI started leaves no Clui uuid, so its init or a peer's `started` marks it running until its end.
{
  const m = new EventMapper()
  feed(m, [{ type: 'system', subtype: 'init', session_id: 's', model: 'x' }])
  ok(m.turnRunning() && !m.hasOpenTurn(), "mapper: a woken turn's init runs a turn that isn't Clui's")
  feed(m, [{ type: 'result', subtype: 'success', result: 'ok', origin: { kind: 'task-notification' } }])
  ok(!m.turnRunning(), "mapper: the woken turn's result ends it")
  feed(m, [{ type: 'command_lifecycle', command_uuid: 'p', state: 'started' }])
  ok(m.turnRunning() && !m.hasOpenTurn(), "mapper: a peer command's start runs a turn")
  feed(m, [{ type: 'command_lifecycle', command_uuid: 'p', state: 'completed' }])
  ok(!m.turnRunning(), "mapper: the peer command's end ends it without a result")
  m.trackSent('u', false)
  feed(m, [{ type: 'command_lifecycle', command_uuid: 'u', state: 'started' }, { type: 'command_lifecycle', command_uuid: 'u', state: 'cancelled' }])
  ok(!m.hasOpenTurn() && !m.turnRunning(), "mapper: Clui's own lifecycle frames don't count as a CLI turn")
}

// Any task in the CLI's snapshot counts as running, tray-tracked or not.
{
  const m = new EventMapper()
  ok(!m.backgroundRunning(), 'mapper: no snapshot, nothing in flight')
  feed(m, [{ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'mon', task_type: 'monitor' }] }])
  ok(m.backgroundRunning() && !m.turnRunning(), 'mapper: an untracked Monitor in the snapshot is in flight')
  feed(m, [{ type: 'system', subtype: 'background_tasks_changed', tasks: [] }])
  ok(!m.backgroundRunning(), 'mapper: an empty snapshot clears it')
}

// 2.1.353: the /context envelope's typed counts ride its text; an Agent result's parts ride its tool-result.
{
  const usage = JSON.parse(readFileSync(new URL('./fixtures/context-usage-2.1.353.json', import.meta.url), 'utf8'))
  const evs = feed(new EventMapper(), [
    { type: 'assistant', context_usage: usage, local_command_run: { command: 'context', args: '' }, message: { id: 'm1', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: '## Context Usage' }] } }
  ])
  const delta = evs.find((e) => e.type === 'text-delta')
  ok(delta?.contextUsage?.total_tokens === 19416 && delta.contextUsage.categories.length === 7, 'mapper: /context text carries context_usage')
  ok(!('skills' in delta.contextUsage), 'mapper: the skills list stays in main')
  const plain = feed(new EventMapper(), [{ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'hi' }] } }]).find((e) => e.type === 'text-delta')
  ok(!('contextUsage' in plain), 'mapper: other text carries none')

  const text = `${'w'.repeat(475)}  Found it.\n  - a\n${'f'.repeat(195)}`
  const parts = [{ kind: 'note', length: 0 }, { kind: 'wording', length: 475 }, { kind: 'report', length: 17 }, { kind: 'other', length: 0 }, { kind: 'wording', length: 195 }]
  const result = (meta: object) =>
    feed(new EventMapper(), [{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text }] }] }, tool_result_meta: [{ id: 't', ...meta }] }])[0]
  equal(JSON.stringify(result({ parts }).resultParts), JSON.stringify(parts), 'mapper: tool_result_meta parts reach the tool-result')
  ok(!('resultParts' in result({})), 'mapper: no parts, no resultParts')
  ok(!('resultParts' in result({ parts: [{ kind: 'report' }] })), 'mapper: a part without a length drops them all')
}

// 2.1.353 askWhenAutoModeCannotCheck: a can_use_tool marked auto_mode_unchecked. The field name is unverified on the wire.
{
  const gate = (extra: object) => feed(new EventMapper(), [{ type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, ...extra } }])[0]
  equal(gate({ auto_mode_unchecked: 'no_check_in_session' }).autoModeUnchecked, true, 'mapper: a marked can_use_tool is unchecked')
  equal(gate({ auto_mode_unchecked: true }).autoModeUnchecked, true, 'mapper: a boolean marker counts')
  ok(!('autoModeUnchecked' in gate({ auto_mode_unchecked: false })) && !('autoModeUnchecked' in gate({})) && !('autoModeUnchecked' in gate({ auto_mode_unchecked: null })), 'mapper: false, null or absent is no marker')
}

// system/model_fallback, trimmed from a live 2.1.354 Bedrock stream: two turns Haiku 4.5 took for a denied Opus 5.6,
// then a switch to Haiku 5.5, which answers itself.
{
  const opus = 'us.anthropic.claude-opus-5-6'
  const haiku45 = 'claude-haiku-4-5-20251001'
  const haiku45Usage = { inputTokens: 10, outputTokens: 41, cacheReadInputTokens: 0, cacheCreationInputTokens: 17287, costUSD: 0.02, contextWindow: 200000, canonicalModel: 'claude-haiku-4-5' }
  const fellBackTurn = (id: string): unknown[] => [
    { type: 'system', subtype: 'init', model: opus, session_id: 's', cwd: '/tmp/x', tools: [], mcp_servers: [] },
    { type: 'system', subtype: 'model_fallback', trigger: 'permission_denied', original_model: opus, fallback_model: haiku45, content: 'Switched to Haiku 4.5 because Opus 5.6 is not available · context window 1M → 200K tokens', session_id: 's' },
    { type: 'assistant', message: { model: 'anthropic.claude-haiku-4-5-20251001-v1:0', id, role: 'assistant', content: [{ type: 'text', text: 'one' }], usage: { input_tokens: 10, cache_creation_input_tokens: 17287, cache_read_input_tokens: 0 } }, session_id: 's' },
    { type: 'result', subtype: 'success', is_error: false, result: 'one', session_id: 's', modelUsage: { [haiku45]: haiku45Usage }, model_usage_since_last_result: { [haiku45]: haiku45Usage } }
  ]
  const m = new EventMapper(opus)
  const first = feed(m, fellBackTurn('m1'))
  const fb = first.filter((e) => e.type === 'model-fallback')
  equal(JSON.stringify(fb), JSON.stringify([{ type: 'model-fallback', model: haiku45, original: opus, trigger: 'permission_denied' }]), 'mapper: model_fallback names the answering model and its trigger')
  ok(first.filter((e) => e.type === 'context-usage').every((e) => e.contextWindow === 200000), "mapper: the answering model's window, not the chosen one's")
  equal(first.find((e) => e.type === 'result')?.fellBack, true, 'mapper: the result says the fallback answered')
  ok(feed(m, fellBackTurn('m2')).some((e) => e.type === 'model-fallback'), 'mapper: every fallback turn reports it')
  m.setModel('claude-haiku-5-5')
  const third = feed(m, [
    { type: 'system', subtype: 'init', model: 'claude-haiku-5-5', session_id: 's', cwd: '/tmp/x', tools: [], mcp_servers: [] },
    { type: 'assistant', message: { model: 'claude-haiku-5-5', id: 'm3', role: 'assistant', content: [{ type: 'text', text: 'three' }], usage: { input_tokens: 2, cache_creation_input_tokens: 23248, cache_read_input_tokens: 0 } }, session_id: 's' },
    { type: 'result', subtype: 'success', is_error: false, result: 'three', session_id: 's', modelUsage: { [haiku45]: haiku45Usage, 'claude-haiku-5-5': { ...haiku45Usage, contextWindow: 1000000, canonicalModel: 'claude-haiku-5-5' } } }
  ])
  const end = third.find((e) => e.type === 'result')
  ok(!third.some((e) => e.type === 'model-fallback') && !('fellBack' in end), 'mapper: a turn the chosen model answers has no fallback')
  equal(third.findLast((e) => e.type === 'context-usage')?.contextWindow, 1000000, "mapper: the window comes from the answering model's modelUsage entry, not the first")
  ok(!feed(new EventMapper(opus), [{ type: 'system', subtype: 'model_fallback', parent_tool_use_id: 't', fallback_model: haiku45 }]).length, "mapper: a subagent's fallback isn't the session's")
}
