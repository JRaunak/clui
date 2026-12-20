import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from 'react'
import { hasPlanLimits, planLabel, type AccountRead, type AccountWindow, type ExtraUsage } from '../../../../shared/account'
import { nextReadAt, readDue, type LastRead } from '../../lib/accountRefresh'
import { resetPhrase } from '../../store'
import { Button } from '../Button'
import { IconWarn } from '../Icon'
import { FieldError } from '../LoginFields'
import { Group } from './shared'

type Good = Extract<AccountRead, { ok: true }>

// Settings unmounts on close. The last good read outlives it so a reopen renders at once, and the sequence spans
// mounts so a read started by a closed Settings can't land over a newer one.
let cache: Good | null = null
let seq = 0

const LABELS: Record<Exclude<AccountWindow['key'], 'model'>, string> = {
  five_hour: '5-hour',
  seven_day: 'Weekly',
  seven_day_opus: 'Weekly, Opus',
  seven_day_sonnet: 'Weekly, Sonnet',
  seven_day_oauth_apps: 'Weekly, OAuth apps'
}

const ESTIMATES = 'Turn costs in Clui are list-price estimates.'
const cloud = (who: string): string => `${who} bills this usage. Clui can't read your spend or quota. ${ESTIMATES}`
const BILLING = new Map([
  ['firstParty', `Anthropic bills this usage to your API account. Clui can't read your credit balance. ${ESTIMATES}`],
  ['bedrock', cloud('AWS')],
  ['mantle', cloud('AWS')],
  ['anthropicAws', cloud('AWS')],
  ['vertex', cloud('Google Cloud')],
  ['anthropicGoogleCloud', cloud('Google Cloud')],
  ['foundry', cloud('Microsoft Azure')],
  ['gateway', `Your organization's gateway handles billing and limits. Ask your admin about spend and quotas. ${ESTIMATES}`]
])

const TIME = { hour: 'numeric', minute: '2-digit' } as const

function clock(at: number): string {
  const today = new Date(at).toDateString() === new Date().toDateString()
  return new Intl.DateTimeFormat(undefined, today ? TIME : { ...TIME, month: 'short', day: 'numeric' }).format(at)
}

export function AccountSection({ active }: { active: boolean }): JSX.Element {
  const [good, setGood] = useState(cache)
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [slow, setSlow] = useState(false)
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const inFlight = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const failId = useId()

  const live = active && visible
  const limits = good && hasPlanLimits(good.facts) && (good.limits?.windows.length || good.limits?.extra) ? good.limits : null
  const resets = limits ? limits.windows.flatMap((w) => (w.resetsAt === null ? [] : [w.resetsAt])) : null
  const last: LastRead | null = failedAt !== null ? { at: failedAt, failed: true, resets } : good && { at: good.readAt, failed: false, resets }

  const read = async (): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    const n = ++seq
    setBusy(true)
    const r = await window.clui.readAccount().catch((e: unknown): AccountRead => ({ ok: false, error: String(e), readAt: Date.now() }))
    inFlight.current = false
    setBusy(false)
    if (n !== seq) return
    if (!r.ok) return setFailedAt(r.readAt)
    cache = r
    setGood(r)
    setFailedAt(null)
  }

  useEffect(() => {
    const onChange = (): void => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  useEffect(() => {
    if (live && readDue(last, Date.now(), 'open')) void read()
  }, [live])

  const next = live && !busy ? nextReadAt(last) : null
  useEffect(() => {
    if (next === null) return
    const t = setTimeout(() => void read(), next - Date.now())
    return () => clearTimeout(t)
  }, [next])

  useEffect(() => {
    if (!live) return
    const onFocus = (): void => {
      if (readDue(last, Date.now(), 'focus')) void read()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [live, good, failedAt])

  // A passed reset changes its row's copy before the read that follows it lands.
  const nextReset = live && resets ? Math.min(...resets.filter((r) => r > Date.now())) : Infinity
  useEffect(() => {
    if (nextReset === Infinity) return
    const t = setTimeout(rerender, nextReset - Date.now())
    return () => clearTimeout(t)
  }, [nextReset])

  const waiting = busy && !good && failedAt === null
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setSlow(true), 400)
    return () => {
      clearTimeout(t)
      setSlow(false)
    }
  }, [waiting])

  // The row unmounts while the retry is out, so focus moves first; a repeat failure remounts the alert and announces.
  const retry = (): void => {
    setFailedAt(null)
    ;(document.getElementById('settings-group-limits') ?? root.current)?.focus()
    void read()
  }

  const failure = failedAt !== null && (
    <div className="flex items-center justify-between gap-4">
      <FieldError
        id={failId}
        text={
          !good
            ? "Couldn't read your account. Clui will try again on its own."
            : limits
              ? `Couldn't update usage. These figures are from ${clock(good.readAt)}. Clui will try again on its own.`
              : `Couldn't update your account. The details above are from ${clock(good.readAt)}. Clui will try again on its own.`
        }
      />
      <Button variant="control" size="sm" className="shrink-0 whitespace-nowrap" onClick={retry}>
        Try again
      </Button>
    </div>
  )

  if (!good) {
    return (
      <div ref={root} tabIndex={-1} aria-busy={busy} className="flex flex-col gap-7 focus-visible:outline-none">
        {failure || (waiting && slow && <p className="text-meta text-dim">Loading account…</p>)}
      </div>
    )
  }

  const { facts } = good
  const aws = facts.provider === 'bedrock' || facts.provider === 'mantle'
  return (
    <div ref={root} tabIndex={-1} aria-busy={busy} className="flex flex-col gap-7 focus-visible:outline-none">
      <dl className="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-2.5 text-ui">
        {facts.email && <Fact term="Email">{facts.email}</Fact>}
        {facts.organization && <Fact term="Organization">{facts.organization}</Fact>}
        <Fact term="Plan">{planLabel(facts)}</Fact>
        {aws && facts.awsAccount && (
          <Fact term="AWS account" mono>
            {facts.awsAccount}
          </Fact>
        )}
        {aws && facts.region && (
          <Fact term="Region" mono>
            {facts.region}
          </Fact>
        )}
      </dl>
      {limits ? (
        <Group
          id="settings-group-limits"
          label="Plan limits"
          aside={failedAt === null && <span className="text-meta tabular-nums text-dim">{busy ? 'Updating…' : `Updated ${clock(good.readAt)}`}</span>}
        >
          {failure}
          {!!limits.windows.length && (
            <ul className="flex flex-col gap-4">
              {limits.windows.map((w) => (
                <Limit key={`${w.key}:${w.label ?? ''}`} w={w} />
              ))}
            </ul>
          )}
          {limits.extra && <Extra extra={limits.extra} />}
        </Group>
      ) : (
        <>
          {failure}
          <p className="max-w-[60ch] text-ui text-dim">
            {hasPlanLimits(facts)
              ? good.rejected
                ? "Claude Code reported plan limits in a form Clui doesn't recognize, so they're hidden."
                : "Claude Code didn't report plan limits for this account."
              : (BILLING.get(facts.provider ?? '') ?? "Clui can't read usage for this provider.")}
          </p>
        </>
      )}
    </div>
  )
}

function Fact({ term, mono, children }: { term: string; mono?: boolean; children: ReactNode }): JSX.Element {
  return (
    <>
      <dt className="text-dim">{term}</dt>
      <dd className={`m-0 min-w-0 text-content [overflow-wrap:anywhere] ${mono ? 'font-mono text-xs' : ''}`}>{children}</dd>
    </>
  )
}

function Limit({ w }: { w: AccountWindow }): JSX.Element {
  const label = w.key === 'model' ? `Weekly, ${w.label}` : LABELS[w.key]
  // Floored so 99.6 never reads as 100.
  const pct = w.utilization === null ? null : Math.floor(w.utilization)
  const passed = w.resetsAt !== null && w.resetsAt <= Date.now()
  const bar = pct !== null && !passed ? pct : null
  const value =
    pct === null ? (
      'Not reported'
    ) : w.resetsAt === null ? (
      `${pct}% used`
    ) : passed ? (
      `Reset ${resetPhrase(w.resetsAt / 1000, false)}`
    ) : (
      <>
        {pct}% used<span aria-hidden="true"> · </span>Resets {resetPhrase(w.resetsAt / 1000, false)}
      </>
    )
  return (
    <li>
      <div className={`flex items-baseline justify-between gap-3 ${bar === null ? '' : 'mb-1.5'}`}>
        <span className="flex items-baseline gap-2">
          <span className="text-ui font-semibold text-content">{label}</span>
          {bar !== null && bar >= 90 && (
            <span className="inline-flex items-baseline gap-1 text-meta font-semibold text-warn">
              <IconWarn className="h-3.5 w-3.5 shrink-0 self-center" />
              {bar >= 100 ? 'Limit reached' : 'Near limit'}
            </span>
          )}
        </span>
        <span className="text-meta tabular-nums text-dim">{value}</span>
      </div>
      {bar !== null && (
        <div aria-hidden="true" className="h-1 w-full overflow-hidden rounded-full bg-border-strong">
          <div className={`h-full rounded-full ${bar >= 90 ? 'bg-warn' : 'bg-dim'}`} style={{ width: `${bar}%` }} />
        </div>
      )}
    </li>
  )
}

/** Null for a currency Intl doesn't know: a figure in a guessed currency is worse than none. */
function money(minor: number, currency: string | null): string | null {
  if (!currency) return null
  try {
    const f = new Intl.NumberFormat(undefined, { style: 'currency', currency })
    return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2))
  } catch {
    return null
  }
}

function Extra({ extra }: { extra: ExtraUsage }): JSX.Element {
  const used = extra.usedMinor === null ? null : money(extra.usedMinor, extra.currency)
  const limit = extra.limitMinor === null ? null : money(extra.limitMinor, extra.currency)
  const value = !extra.enabled ? 'Off' : used === null ? 'Not reported' : limit === null ? `${used} used this month` : `${used} of ${limit} used this month`
  return (
    <div className="flex justify-between gap-3 border-t border-border pt-3.5 text-ui">
      <span className="font-semibold text-content">Extra usage</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}
