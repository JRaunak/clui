import { isLive, type AgentListRow, type RunState } from './agents'

/** Rows that pass `top` ahead of the rest, `head` rows leading them. Each group keeps the input's order. */
export function topFirst<T>(rows: readonly T[], top: (r: T) => boolean, head: (r: T) => boolean = () => false): T[] {
  const up = rows.filter(top)
  return [...up.filter(head), ...up.filter((r) => !head(r)), ...rows.filter((r) => !top(r))]
}

/** Queued isn't live but hasn't ended, so it sorts with the running rows. */
export const open = (s: RunState): boolean => isLive(s) || s === 'queued'

export const unfinished = (r: AgentListRow): boolean => open(r.status.state)

/** The list's top level: unfinished over finished, needs-you leading. Children keep launch order under their parent. */
export const agentOrder = (rows: readonly AgentListRow[]): AgentListRow[] => topFirst(rows, unfinished, (r) => r.status.state === 'needs')
