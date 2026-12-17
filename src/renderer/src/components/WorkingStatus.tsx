/** The foreground "working" line: the bead that carries the Lumen, a label, and an elapsed timer. The label is a
 *  randomized verb, "Thinking" with a live token estimate, "N agents running" while tools run in parallel,
 *  "Compacting context…", or "No response yet" once the API has sent the turn nothing for a minute. That one shows
 *  even under the task puck, whose activeForm would claim work that isn't happening. It lives at the transcript tail
 *  where the next output appears, and is absent during background work.
 *  The verb rotates every few seconds so a long turn never reads as frozen. When the task puck is present, the verb
 *  is dropped because the puck's in_progress activeForm already narrates the work; the compacting label still shows. */
import { useEffect, useState } from 'react'
import { useActive, useSession } from '../store'
import { Lumen } from './Lumen'
import { runningCountOf, useLumenSite } from '../lib/lumen'
import { randomWorkingVerb } from '../lib/workingVerbs'
import { fmtTokens } from '../lib/formatTokens'
import { formatElapsed } from '../lib/turnEnd'

/** The CLI itself waits 5 minutes for a first byte before it retries; a minute of that silence is worth saying. A
 *  resumed very large context can legitimately take this long, which the hint's wording still describes truly. */
const STALL_MS = 60_000

export function WorkingStatus({ taskMerged = false, afterPrompt = false }: { taskMerged?: boolean; afterPrompt?: boolean }): JSX.Element {
  // Elapsed derives from the turn's start timestamp in the slice, not component mount, so switching sessions
  // or entering a detail view doesn't reset a live turn's timer, and each queued turn restarts it.
  const startMs = useActive((s) => s?.turnStartMs ?? null)
  const thinkingTokens = useActive((s) => s?.thinkingTokens ?? null)
  const compacting = useActive((s) => s?.compacting ?? false)
  const parallel = useActive((s) => runningCountOf(s).n)
  const agents = useActive((s) => runningCountOf(s).agents)
  const handleId = useActive((s) => s?.handleId ?? null)
  // Open tools, gates, compaction and a retry Notice each explain the silence themselves.
  const quietSince = useActive((s) => (s?.busy && !s.compacting && !s.apiRetry && !s.pendingPermissions.length && !runningCountOf(s).n ? s.streamMs : null))
  const [stalled, setStalled] = useState(() => quietSince !== null && Date.now() - quietSince >= STALL_MS)
  useEffect(() => {
    const wait = quietSince === null ? null : quietSince + STALL_MS - Date.now()
    setStalled(wait !== null && wait <= 0)
    if (wait === null || wait <= 0 || !handleId) return
    const t = setTimeout(() => {
      setStalled(true)
      useSession.getState().announceStatus(handleId, 'No response from the API yet.')
    }, wait)
    return () => clearTimeout(t)
  }, [quietSince, handleId])
  const count = parallel >= 2 ? `${parallel} ${agents ? 'agents' : 'tools'} running` : null
  // The tail lights while text or thinking streams, or while tools run in parallel; one running tool's own bead takes the light.
  const lit = useLumenSite()?.kind === 'tail'
  const [elapsed, setElapsed] = useState(() => (startMs ? Math.floor((Date.now() - startMs) / 1000) : 0))
  const [verb, setVerb] = useState(randomWorkingVerb)
  useEffect(() => {
    const base = startMs ?? Date.now()
    setElapsed(Math.floor((Date.now() - base) / 1000))
    setVerb(randomWorkingVerb())
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - base) / 1000)), 1000)
    // Rotate the verb periodically, offset from the 1s tick so they don't align.
    const rotate = setInterval(() => setVerb(randomWorkingVerb()), 4200)
    return () => {
      clearInterval(tick)
      clearInterval(rotate)
    }
  }, [startMs])
  return (
    <span className={`flex items-center gap-2 text-label ${afterPrompt ? 'mt-6' : ''}`} data-ui="working-status">
      {/* mr-1 keeps the first glyph 16px from the bead's centre, clear of the light's 11px reach. */}
      <span className="relative mr-1 flex h-2 w-2 shrink-0" role="status" aria-label="Working">
        {/* The light goes first so the bead, the later positioned sibling, paints over its additive blend. */}
        <Lumen lit={lit} />
        <span className={`relative h-2 w-2 rounded-full ${lit ? 'bg-accent' : 'bg-faint'}`} aria-hidden="true" />
      </span>
      {compacting ? (
        <span className="text-content">Compacting context…</span>
      ) : stalled ? (
        <span className="font-medium text-content">No response yet</span>
      ) : (
        !taskMerged && (
          <span className="font-medium text-content">{count ?? (thinkingTokens !== null ? 'Thinking' : `${verb}…`)}</span>
        )
      )}
      {!compacting && !stalled && !count && thinkingTokens !== null && (
        <span aria-hidden="true" className="font-mono tabular-nums text-dim">
          <span className="inline-block min-w-[6ch] text-right">~{fmtTokens(thinkingTokens)}</span>{' '}
          {thinkingTokens === 1 ? 'token' : 'tokens'}
        </span>
      )}
      <span className="font-mono tabular-nums text-dim">{formatElapsed(elapsed * 1000)}</span>
    </span>
  )
}

