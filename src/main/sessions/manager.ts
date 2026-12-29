/**
 * Owns all live `ClaudeSession`s, keyed by an app-local handle id (assigned before
 * the CLI's own session id is known). Routes each session's DomainEvents to a sink
 * (the IPC bridge), tagged with the handle so the renderer can demux.
 */
import { ClaudeSession, type ClaudeSessionOptions } from '../cli/session'
import type { DomainEvent, ElicitationResponse } from '../../shared/events'
import type { AttentionOutcome, DispatchResult, McpSignInResult, ModeChangeResult, ModelSwitchResult, PermissionVerdict, UsageResult } from '../../shared/ipc'
import type { FileChangeSummary } from '../../shared/changes'
import { ChangeLedger, type PublishFn, type SegmentView } from '../surfaces/ledger'
import { readTasks } from './tasks'
import { fact } from '../stream'
import { closeShadow, openShadow } from '../pet/shadow'

/** Stamps `event` where it sends it, so the stamp keeps the order of what main sends. */
export type EventSink = (handleId: string, event: DomainEvent, generation: number) => void

/** Re-read the task list this long after task-mutating activity settles. Trailing
 *  debounce collapses a burst of tool events into one disk read; the terminal
 *  `result` event guarantees a final read of the turn's end state. */
const TASK_READ_DEBOUNCE_MS = 250

/** Events that flow right after the CLI writes/updates a task file on disk, so a
 *  re-read after them reflects the live list without an fs.watch or a poll. */
function mutatesTasks(type: DomainEvent['type']): boolean {
  return (
    type === 'tool-result' ||
    type === 'turn-complete' ||
    type === 'result' ||
    type === 'session-init'
  )
}

export class SessionManager {
  private readonly sessions = new Map<string, ClaudeSession>()
  /** Pending debounced task-read timer per handle (trailing debounce). */
  private readonly taskTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Last emitted task snapshot per handle (serialized), to skip no-op re-emits. */
  private readonly lastTaskSnapshot = new Map<string, string>()
  /** Monotonic per-handle read sequence: an in-flight read that finishes after a newer
   *  one started is dropped, so a slow stale snapshot can't overwrite the newer state. */
  private readonly taskReadSeq = new Map<string, number>()

  private readonly ledger: ChangeLedger
  private readonly cwds = new Map<string, string>()
  /** Side handle to its parent's. */
  private readonly parents = new Map<string, string>()

  private readonly sink: EventSink

  constructor(sink: EventSink, publishChanges: PublishFn) {
    this.sink = sink
    this.ledger = new ChangeLedger(publishChanges)
  }

  /** `parent`: the main handle a side was forked from. */
  start(handleId: string, opts: ClaudeSessionOptions, parent?: string): void {
    const session = new ClaudeSession(opts)
    this.cwds.set(handleId, opts.cwd)
    // A resume keeps its id, so its ledger key is known now. A fork or a new session goes by its
    // handle until init names the session; a fork's inherited history is the source's transcript.
    this.ledger.attach(handleId, opts.resumeSessionId && !opts.fork ? opts.resumeSessionId : handleId)
    // A side has no changes of its own, and the replay would re-read the parent's transcript.
    if (opts.resumeSessionId && !opts.ephemeral && !opts.side) void this.ledger.replay(handleId, opts.resumeSessionId)
    session.on('wire', (raw) => this.ledger.wire(handleId, raw))
    session.on('event', (e) => {
      if (e.type === 'session-init' && e.sessionId) this.ledger.rekey(handleId, e.sessionId)
      this.sink(handleId, e, session.getGeneration())
      if (mutatesTasks(e.type)) this.scheduleTaskRead(handleId, session)
    })
    session.on('fact', (f) => fact({ ...f, handle: handleId, generation: session.getGeneration() }))
    session.on('exit', () => {
      this.leaveParent(handleId)
      this.close(handleId, session, true)
    })
    this.sessions.set(handleId, session)
    // Quick can't be pinned.
    if (!opts.ephemeral) openShadow(handleId)
    // A spawn can fail synchronously, and the side's exit must come after its membership.
    if (parent) {
      this.parents.set(handleId, parent)
      fact({ type: 'side-added', parent, side: handleId })
    }
    session.start()
  }

  /** An explicit stop emits no exit, so stop, stopAll and the exit listener all end here. */
  private close(handleId: string, s: ClaudeSession, exit: boolean): void {
    this.sessions.delete(handleId)
    fact({ type: 'handle-closed', handle: handleId, generation: s.getGeneration(), exit })
    closeShadow(handleId)
    this.cleanupHandle(handleId)
  }

  /** At the stop request, since the renderer drops a side without waiting for its exit, or else at the exit. */
  private leaveParent(handleId: string): void {
    const parent = this.parents.get(handleId)
    if (parent) fact({ type: 'side-removed', parent, side: handleId })
  }

  sidesOf(parent: string): string[] {
    return [...this.parents].flatMap(([side, p]) => (p === parent ? [side] : []))
  }

  /** The handle's live process generation, or 0 when it has none. */
  generationOf(handleId: string): number {
    return this.sessions.get(handleId)?.getGeneration() ?? 0
  }

  /** Drop all per-handle bookkeeping. Called from BOTH natural exit and explicit stop
   *  (an explicit stop suppresses the exit event, so without this its timers/snapshots
   *  would leak). */
  private cleanupHandle(handleId: string): void {
    const t = this.taskTimers.get(handleId)
    if (t) clearTimeout(t)
    this.taskTimers.delete(handleId)
    this.lastTaskSnapshot.delete(handleId)
    this.taskReadSeq.delete(handleId)
    this.cwds.delete(handleId)
    this.parents.delete(handleId)
    this.ledger.detach(handleId)
  }

  /** The live session's working directory; null once it's gone. */
  cwd(handleId: string): string | null {
    return this.cwds.get(handleId) ?? null
  }

  /** The handle's Claude changes; null once its session is gone. */
  changes(handleId: string): Promise<FileChangeSummary[] | null> {
    return this.ledger.changes(handleId)
  }

  /** One file's ledger segments, for its diff; null once the session is gone or the path isn't Claude's. */
  segments(handleId: string, path: string): Promise<SegmentView[] | null> {
    return this.ledger.segments(handleId, path)
  }

  /** Trailing-debounced re-read of the session's on-disk task list, emitting a
   *  `task-list` event only when the snapshot actually changed. */
  private scheduleTaskRead(handleId: string, session: ClaudeSession): void {
    const existing = this.taskTimers.get(handleId)
    if (existing) clearTimeout(existing)
    this.taskTimers.set(
      handleId,
      setTimeout(() => {
        this.taskTimers.delete(handleId)
        const sessionId = session.getSessionId()
        if (!sessionId) return
        const seq = (this.taskReadSeq.get(handleId) ?? 0) + 1
        this.taskReadSeq.set(handleId, seq)
        void readTasks(sessionId)
          .then((tasks) => {
            if (!this.sessions.has(handleId)) return // session closed while reading
            if (this.taskReadSeq.get(handleId) !== seq) return // a newer read superseded this
            const snapshot = JSON.stringify(tasks)
            if (snapshot === this.lastTaskSnapshot.get(handleId)) return
            this.lastTaskSnapshot.set(handleId, snapshot)
            this.sink(handleId, { type: 'task-list', tasks }, session.getGeneration())
          })
          .catch(() => {}) // a transient unreadable task file must not reject unhandled
      }, TASK_READ_DEBOUNCE_MS)
    )
  }

  send(handleId: string, now: boolean, prepare: Parameters<ClaudeSession['send']>[1]): Promise<DispatchResult> {
    const s = this.sessions.get(handleId)
    // Throw (rather than silently no-op) so a send to a stopped/evicted session rejects
    // through IPC and the renderer can roll back its optimistic busy state.
    if (!s) throw new Error('This session is no longer running.')
    return s.send(now, prepare)
  }

  interrupt(handleId: string): void {
    this.sessions.get(handleId)?.interrupt()
  }

  /** The intent is stamped here, never by the renderer, and revoked when the stop fails in the same process. */
  async stopTask(handleId: string, taskId: string): Promise<boolean> {
    const s = this.sessions.get(handleId)
    if (!s) return false
    const generation = s.getGeneration()
    fact({ type: 'stop-intent', handle: handleId, generation, taskId })
    const stopped = await s.stopTask(taskId)
    // A respawn or close since then took the intent with its process.
    if (!stopped && this.sessions.get(handleId) === s && s.getGeneration() === generation) fact({ type: 'stop-revoked', handle: handleId, generation, taskId })
    return stopped
  }

  backgroundTask(handleId: string, toolUseId: string): Promise<boolean> {
    return this.sessions.get(handleId)?.backgroundTask(toolUseId) ?? Promise.resolve(false)
  }

  getUsage(handleId: string): Promise<UsageResult> {
    return this.sessions.get(handleId)?.getUsage() ?? Promise.resolve({ ok: false })
  }

  /** The first live session's account read, or null when none answers. */
  async readAccount(): Promise<{ account: unknown; usage: unknown } | null> {
    for (const s of this.sessions.values()) {
      const r = await s.readAccount()
      if (r) return r
    }
    return null
  }

  mcpSignIn(handleId: string, server: string, open: (url: string) => Promise<void>): Promise<McpSignInResult> {
    return this.sessions.get(handleId)?.mcpSignIn(server, open) ?? Promise.resolve({ ok: false, error: 'This session is no longer running.' })
  }

  setPermissionMode(handleId: string, mode: string): Promise<ModeChangeResult> {
    return this.sessions.get(handleId)?.setPermissionMode(mode) ?? Promise.resolve({ ok: false })
  }

  setModel(handleId: string, model: string, fallbackModel?: string): Promise<ModelSwitchResult> {
    return this.sessions.get(handleId)?.setModel(model, fallbackModel) ?? Promise.resolve({ ok: false })
  }

  setEffort(handleId: string, effort: string): Promise<void> {
    return this.sessions.get(handleId)?.setEffort(effort) ?? Promise.resolve()
  }

  applyEffortNow(handleId: string): void {
    this.sessions.get(handleId)?.applyEffortNow()
  }

  /** Push a discovery-name change onto a running session via `/rename` (no-op if not live). */
  injectRename(handleId: string, name: string): void {
    this.sessions.get(handleId)?.injectRename(name)
  }

  setUltracode(handleId: string, on: boolean): Promise<boolean> {
    return this.sessions.get(handleId)?.setUltracode(on) ?? Promise.resolve(false)
  }

  optionsOf(handleId: string): ClaudeSessionOptions | null {
    return this.sessions.get(handleId)?.options() ?? null
  }

  sessionIdOf(handleId: string): string | null {
    return this.sessions.get(handleId)?.getSessionId() ?? null
  }

  respondPermission(handleId: string, verdict: PermissionVerdict): AttentionOutcome {
    const { requestId } = verdict
    const answer = verdict.behavior === 'allow'
      ? { behavior: 'allow' as const, updatedInput: verdict.updatedInput }
      : { behavior: 'deny' as const, message: verdict.message }
    return this.answered(handleId, { requestId, outcome: this.sessions.get(handleId)?.respondPermission(requestId, answer) ?? 'gone' })
  }

  respondElicitation(handleId: string, requestId: string, response: ElicitationResponse): AttentionOutcome {
    return this.answered(handleId, { requestId, outcome: this.sessions.get(handleId)?.respondElicitation(requestId, response) ?? 'gone' })
  }

  private answered(handleId: string, o: AttentionOutcome): AttentionOutcome {
    fact({ type: 'attention-outcome', handle: handleId, generation: this.generationOf(handleId), ...o })
    return o
  }

  stop(handleId: string): void {
    const s = this.sessions.get(handleId)
    if (!s) return
    this.leaveParent(handleId)
    s.stop()
    this.close(handleId, s, false)
  }

  /** Kill everything (called on app quit / window close). */
  stopAll(): void {
    for (const handleId of [...this.sessions.keys()]) this.stop(handleId)
  }
}
