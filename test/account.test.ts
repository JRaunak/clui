// The Account section's parser: a present limit that fails a check drops every limit.
import { readFileSync } from 'node:fs'
import { hasPlanLimits, parseLimits, planLabel, type AccountFacts } from '../src/shared/account.ts'
import { equal, ok } from './support/harness.mjs'

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))

// Captured live on Bedrock, CLI 2.1.353.
const bedrock = fixture('account-bedrock-2.1.353.json')
equal(parseLimits(bedrock.get_usage), null, 'account: Bedrock reports no plan limits')
equal(planLabel({ provider: bedrock.initialize.account.apiProvider }), 'Amazon Bedrock', 'account: Bedrock plan label')

// SYNTHETIC: built from the Agent SDK 0.3.353 types, not captured from the wire. Replace it with a real
// subscription capture once one exists.
const synthetic = fixture('account-usage-SYNTHETIC.json')
const usage = synthetic.get_usage
const withLimits = (patch: Record<string, unknown>) => ({ ...usage, rate_limits: { ...usage.rate_limits, ...patch } })

{
  const r = parseLimits(usage)
  equal(r?.windows.map((w) => w.key).join(), 'five_hour,seven_day,seven_day_opus,seven_day_sonnet,seven_day_oauth_apps,model', 'account: every window, model last')
  equal(r?.windows[0]?.utilization, 42, 'account: utilization kept, utilization_precise ignored')
  equal(r?.windows[0]?.resetsAt, Date.parse('2026-12-20T18:00:00.000Z'), 'account: resets_at becomes epoch ms')
  equal(r?.windows[1]?.resetsAt, Date.parse('2026-12-24T09:00:00Z'), 'account: an offset ISO date parses')
  const sonnet = r?.windows.find((w) => w.key === 'seven_day_sonnet')
  ok(sonnet?.utilization === null && sonnet.resetsAt === null, 'account: null utilization and reset stay null')
  const model = r?.windows.find((w) => w.key === 'model')
  ok(model?.label === 'Fable' && model.utilization === 63, 'account: a model_scoped window carries its label')
  ok(r?.extra?.enabled === true && r.extra.usedMinor === 1234 && r.extra.limitMinor === 5000 && r.extra.currency === 'USD', 'account: extra usage in minor units')
}

equal(parseLimits(withLimits({ five_hour: undefined }))?.windows.some((w) => w.key === 'five_hour'), false, 'account: an absent window is omitted')
equal(parseLimits(withLimits({ five_hour: null }))?.windows.length, 5, 'account: a null window is omitted')
equal(parseLimits(withLimits({ model_scoped: [], extra_usage: null }))?.extra, null, 'account: no extra usage reads null')

const five = usage.rate_limits.five_hour
equal(parseLimits(withLimits({ five_hour: { ...five, utilization: 150 } })), null, 'account: utilization 150 rejects every limit')
equal(parseLimits(withLimits({ five_hour: { ...five, utilization: -1 } })), null, 'account: negative utilization rejects')
equal(parseLimits(withLimits({ seven_day: { ...five, utilization: '42' } })), null, 'account: a string utilization rejects')
equal(parseLimits(withLimits({ seven_day: { resets_at: null } })), null, 'account: a missing utilization rejects')
equal(parseLimits(withLimits({ seven_day: { ...five, resets_at: 'soon' } })), null, 'account: a bad date rejects')
equal(parseLimits(withLimits({ seven_day: { ...five, resets_at: 'Dec 24 2026' } })), null, 'account: a non-ISO date rejects')
equal(parseLimits(withLimits({ seven_day: 42 })), null, 'account: a non-object window rejects')
equal(parseLimits(withLimits({ model_scoped: [{ ...five, display_name: '' }] })), null, 'account: an empty display_name rejects')
equal(parseLimits(withLimits({ model_scoped: {} })), null, 'account: a non-array model_scoped rejects')
equal(parseLimits(withLimits({ extra_usage: { ...usage.rate_limits.extra_usage, used_credits: '12' } })), null, 'account: malformed extra usage rejects')
equal(parseLimits({ ...usage, rate_limits_available: false }), null, 'account: limits unavailable reads null')
equal(parseLimits({ ...usage, rate_limits: [] }), null, 'account: a non-object rate_limits reads null')

const plans: [AccountFacts, string][] = [
  [{ provider: 'firstParty', subscriptionType: 'pro' }, 'Claude Pro'],
  [{ provider: 'firstParty', subscriptionType: 'max' }, 'Claude Max'],
  [{ provider: 'firstParty', subscriptionType: 'team' }, 'Claude Team'],
  [{ provider: 'firstParty', subscriptionType: 'enterprise' }, 'Claude Enterprise'],
  [{ provider: 'firstParty', subscriptionType: 'ultra' }, 'Claude Ultra'],
  [{ provider: 'firstParty' }, 'Claude API'],
  [{ provider: 'bedrock' }, 'Amazon Bedrock'],
  [{ provider: 'mantle' }, 'Amazon Bedrock'],
  [{ provider: 'vertex' }, 'Google Vertex AI'],
  [{ provider: 'foundry' }, 'Microsoft Foundry'],
  [{ provider: 'anthropicAws' }, 'Claude Platform on AWS'],
  [{ provider: 'anthropicGoogleCloud' }, 'Claude on Google Cloud'],
  [{ provider: 'gateway' }, 'Organization gateway'],
  [{ provider: 'someNewCloud' }, 'someNewCloud'],
  [{ provider: 'toString' }, 'toString']
]
for (const [facts, label] of plans) equal(planLabel(facts), label, `account: plan label for ${facts.subscriptionType ?? facts.provider}`)
ok(hasPlanLimits({ provider: 'firstParty', subscriptionType: 'pro' }) && !hasPlanLimits({ provider: 'firstParty' }), 'account: plan limits follow subscriptionType')
