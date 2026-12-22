import { agentOrder, open, topFirst } from '../src/renderer/src/lib/runOrder.ts'
import { equal } from './support/harness.mjs'

// agentRows hands the list newest launch first; the list lifts unfinished rows over finished ones.
const row = (id: string, state: string, children: any[] = []): any => ({ id, status: { state }, children })
const ids = (rows: any[]): string => rows.map((r) => r.id).join()

// Newest first: f3, f2 finished, n1 needs you, q1 queued, f1 failed, r1 the earliest launch, still running.
const kids = [row('k1', 'done'), row('k2', 'running'), row('k3', 'failed')]
const tree = [row('f3', 'done'), row('f2', 'stopped', kids), row('n1', 'needs'), row('q1', 'queued'), row('f1', 'failed'), row('r1', 'background')]
const out = agentOrder(tree)
equal(ids(out), 'n1,q1,r1,f3,f2,f1', 'order: needs you leads, then unfinished newest first, then finished newest first')
equal(ids(out.find((r) => r.id === 'f2').children), 'k1,k2,k3', 'order: children keep launch order under their parent')
equal(ids(agentOrder([row('a', 'done'), row('b', 'interrupted')])), 'a,b', 'order: all finished keeps newest first')
equal(ids(topFirst([row('w3', 'done'), row('w2', 'running'), row('w1', 'stopping')], (r) => r.status.state !== 'done')), 'w2,w1,w3', 'order: workflows lift live runs, newest first')
equal(ids(topFirst([row('w3', 'done'), row('w2', 'queued'), row('w1', 'needs')], (r) => open(r.status.state), (r) => r.status.state === 'needs')), 'w1,w2,w3', 'order: a queued workflow stays above Finished, needs you leads')
