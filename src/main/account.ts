/**
 * Who the CLI is signed in as, for the Settings Account section. A live session answers without starting a process,
 * and the account doesn't depend on which session asks; with none running, the model list's token-free probe stands in.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parseLimits, type AccountFacts, type AccountRead } from '../shared/account'
import { loginShellAuthEnv } from './cli/shell-env'
import { awsEnv, probeCli, resolveAws } from './models/list'
import { awsTarget, readCliSettings } from './settings/cli-settings'
import type { SessionManager } from './sessions/manager'

const execFileP = promisify(execFile)

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** Keyed by profile. Only a hit is kept, so an expired sign-in is asked again on the next read. */
const awsAccounts = new Map<string, string>()

/** The account's alias, else its id. */
async function awsAccount(env: NodeJS.ProcessEnv, profile: string | undefined): Promise<string | undefined> {
  const key = profile ?? ''
  const hit = awsAccounts.get(key)
  if (hit) return hit
  const aws = await resolveAws()
  const ask = (args: string[]): Promise<string> =>
    execFileP(aws, [...args, '--output', 'text'], { env, timeout: 5000, encoding: 'utf8' }).then(
      (r) => r.stdout.trim(),
      () => ''
    )
  // `--output text` prints None for an account with no alias.
  const alias = await ask(['iam', 'list-account-aliases', '--query', 'AccountAliases[0]'])
  const id = alias && alias !== 'None' ? alias : await ask(['sts', 'get-caller-identity', '--query', 'Account'])
  if (!id || id === 'None') return undefined
  awsAccounts.set(key, id)
  return id
}

async function probeAccount(authEnv: Record<string, string>): Promise<{ account: unknown; usage: unknown } | null> {
  const replies = await probeCli(authEnv, [{ subtype: 'initialize' }, { subtype: 'get_usage', skip_behaviors: true }])
  return replies?.[0] ? { account: replies[0].account, usage: replies[1] } : null
}

export async function readAccount(manager: SessionManager): Promise<AccountRead> {
  try {
    const setup = Promise.all([readCliSettings(), loginShellAuthEnv()])
    const raw = (await manager.readAccount()) ?? (await probeAccount((await setup)[1]))
    if (!raw) return { ok: false, error: 'The CLI did not answer.', readAt: Date.now() }
    const account = (raw.account ?? {}) as Record<string, unknown>
    const usage = (raw.usage ?? {}) as Record<string, unknown>
    const facts: AccountFacts = { provider: str(account.apiProvider) ?? null }
    const email = str(account.email)
    const organization = str(account.organization)
    const subscriptionType = str(account.subscriptionType) ?? str(usage.subscription_type)
    if (email) facts.email = email
    if (organization) facts.organization = organization
    if (subscriptionType) facts.subscriptionType = subscriptionType
    if (facts.provider === 'bedrock' || facts.provider === 'mantle') {
      const [cli, authEnv] = await setup
      const shell = { ...process.env, ...authEnv }
      const { profile, region } = awsTarget(cli, shell)
      if (region) facts.region = region
      const id = await awsAccount(awsEnv(shell, profile), profile).catch(() => undefined)
      if (id) facts.awsAccount = id
    }
    const limits = parseLimits(raw.usage)
    return { ok: true, facts, limits, ...(!limits && usage.rate_limits_available === true ? { rejected: true as const } : {}), readAt: Date.now() }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), readAt: Date.now() }
  }
}
