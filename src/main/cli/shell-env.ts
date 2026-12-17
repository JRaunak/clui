/**
 * Resolve the user's LOGIN-SHELL environment so a Finder/app-drawer-launched Clui
 * spawns `claude` with the same auth context a terminal launch would have.
 *
 * WHY: macOS GUI apps inherit a minimal environment, none of the shell's exported
 * vars (`~/.zshrc`/`~/.zprofile`). The `claude` CLI authenticates from env: either
 * Bedrock (`CLAUDE_CODE_USE_BEDROCK` + `AWS_PROFILE`/`AWS_REGION`/creds), Vertex
 * (`CLAUDE_CODE_USE_VERTEX` + `GOOGLE_*`), or a direct key (`ANTHROPIC_API_KEY` /
 * `ANTHROPIC_AUTH_TOKEN`). Launched from Finder, none of those reach the spawned CLI
 * → it falls back to OAuth and reports "Not logged in · run /login" in every session.
 * `detect.ts` already resolves the CLI *path* through a login shell for the same
 * class of reason; this does the same for the auth *env*.
 *
 * Approach: run the login shell, have it emit its env as JSON, and keep only the
 * auth-relevant keys plus PATH. Curated, not wholesale, on purpose: blindly overlaying
 * the shell's entire env onto the Electron process could clobber Electron/Node-critical
 * vars. Best-effort (a failure yields {} → the CLI behaves exactly as it does today).
 *
 * Not cached. What's forwarded is a static profile POINTER + provider flags
 * (`AWS_PROFILE`/`AWS_REGION`/`CLAUDE_CODE_USE_BEDROCK`), never the hourly token: the SDK
 * resolves and refreshes the token from `~/.aws/sso/cache/` at call time, so a cached env
 * would even survive an `aws sso login`. It stays uncached only because the login-shell
 * call is negligible against session-start's CLI spawn+handshake.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileP = promisify(execFile)

/** Unique marker bracketing the env JSON so shell-rc brace noise can't confuse the parse. */
const SENTINEL = '__CLUI_ENV_7f3a9c__'

/** Env-key prefixes that carry `claude` auth/provider config, provider-agnostic. */
const AUTH_PREFIXES = ['ANTHROPIC_', 'AWS_', 'CLAUDE_CODE_', 'GOOGLE_', 'GCLOUD_', 'CLOUD_ML_']
/**
 * Exact keys outside those prefixes worth carrying (region/provider togglers), plus PATH.
 * PATH matters because a Finder-launched app gets `/usr/bin:/bin`, which has no
 * `/opt/homebrew/bin`, so `aws` isn't found and the model list silently falls back to the
 * bundled one. Same class of problem `detect.ts` solves for `claude` by asking the shell.
 */
const AUTH_EXACT = new Set([
  'AWS_REGION',
  'AWS_DEFAULT_REGION',
  'AWS_PROFILE',
  'BEDROCK_REGION',
  'PATH',
  // Proxy + custom-CA vars: a corp machine routes the CLI's HTTPS through these, and a
  // Finder launch would otherwise drop them (AWS_CA_BUNDLE already rides the AWS_ prefix;
  // NODE_EXTRA_CA_CERTS / SSL_CERT_FILE / the proxy vars do not).
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'NODE_EXTRA_CA_CERTS',
  'NODE_USE_SYSTEM_CA',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  // Timeouts a user raises for a slow proxy, gateway, command or MCP server; outside the CLAUDE_CODE_ prefix.
  'API_TIMEOUT_MS',
  'BASH_DEFAULT_TIMEOUT_MS',
  'BASH_MAX_TIMEOUT_MS',
  'BASH_DEFAULT_BACKGROUND_TIMEOUT_MS',
  'MCP_TIMEOUT',
  'MCP_TOOL_TIMEOUT',
  'CLAUDE_STREAM_IDLE_TIMEOUT_MS',
  'CLAUDE_ENABLE_STREAM_WATCHDOG',
  'CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS',
  'CLAUDE_SLOW_FIRST_BYTE_MS',
  'CLAUDE_ENABLE_BYTE_WATCHDOG'
])
/**
 * Claude keys that are per-session RUNTIME markers, not auth. These must NOT be
 * forwarded, or the spawned CLI would think it's a child/continuation of whatever
 * session set them (only present when Clui itself is launched from inside a Claude
 * Code session; harmless for a normal Finder launch, but wrong to pass through).
 */
const RUNTIME_MARKERS = new Set([
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS',
  // The parent's 3P default-model probe result; a child that inherits it skips its own seeding.
  'CLAUDE_CODE_3P_PROBE_WROTE_HAIKU_DEFAULT',
  'CLAUDE_CODE_3P_PROBE_WROTE_OPUS_DEFAULT',
  'CLAUDE_CODE_3P_PROBE_WROTE_SONNET_DEFAULT',
  'CLAUDE_CODE_3P_SEEDED_OPUS_DEFAULT',
  'CLAUDE_CODE_3P_SEEDED_SONNET_DEFAULT',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDECODE'
])

function isAuthKey(key: string): boolean {
  if (RUNTIME_MARKERS.has(key)) return false
  return AUTH_EXACT.has(key) || AUTH_PREFIXES.some((p) => key.startsWith(p))
}

/**
 * Remove Claude runtime/session markers from a fully-merged child environment. The auth
 * overlay already excludes them, but the child env is built by spreading `process.env`
 * first, so a Clui launched from INSIDE a Claude Code session would otherwise leak its
 * own markers into the supposedly-independent child. Apply this to the final env.
 */
export function stripRuntimeMarkers(
  env: Record<string, string | undefined>
): Record<string, string | undefined> {
  const out = { ...env }
  for (const k of RUNTIME_MARKERS) delete out[k]
  return out
}

/**
 * The auth-relevant subset of the user's login-shell environment, to merge OVER
 * `process.env` when spawning the CLI. Empty object if the shell can't be read (the
 * CLI then behaves as it does when launched from a terminal without those vars).
 * Not cached (see the module note above).
 */
export async function loginShellAuthEnv(): Promise<Record<string, string>> {
  const shell = process.env.SHELL || '/bin/zsh'
  try {
    // -l login + -i interactive so profile AND rc are sourced (matches detect.ts). Have
    // the shell hand its env to node and emit JSON, which works across shells and is safe for
    // values containing newlines/`=` (BSD `printenv` has no `-0`, and delimiter-splitting
    // a raw env dump is fragile; JSON.stringify(process.env) sidesteps both).
    const { stdout } = await execFileP(
      shell,
      ['-lic', `node -e "process.stdout.write('${SENTINEL}'+JSON.stringify(process.env)+'${SENTINEL}')"`],
      { timeout: 5000, encoding: 'utf8', maxBuffer: 1024 * 1024 }
    )
    // rc output can contain braces, so bracket the JSON with a unique sentinel and slice
    // between the two markers rather than guessing the outermost `{`…`}`.
    const a = stdout.indexOf(SENTINEL)
    const b = stdout.indexOf(SENTINEL, a + SENTINEL.length)
    if (a < 0 || b <= a) throw new Error('no env json')
    const full = JSON.parse(stdout.slice(a + SENTINEL.length, b)) as Record<string, string>
    const out: Record<string, string> = {}
    for (const [key, val] of Object.entries(full)) {
      if (isAuthKey(key) && typeof val === 'string') out[key] = val
    }
    return out
  } catch {
    return {}
  }
}
