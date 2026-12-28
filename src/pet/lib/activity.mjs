// Clui's fork of src/pet/vendor/upstream/activity-adapter-v1.mjs
// (sha256 e65517f3194671398b4abeeaf9ac1cfeaf7bd212a670cd1888231bf0bdcad4e3). Divergences:
// - eventId is main's global seq, a positive integer. Entries record it as `seq`. ingest raises serial to
//   seq*SUB before anything takes ++serial, and restore orders entries at seq*SUB, so restored and forwarded
//   entries share one order and a cue never ties with the next event's entry.
// - exportState(handle) and restore(handle, state, {mode}); resync keeps tombstones, seen ids, the drawn task
//   episode and the notices showing.
// - Several open dispatches: beginTurn records the uuid; retireTurn ends one and never cues; reopenTurn re-opens
//   a known retired uuid. `known` holds the generation's accepted uuids, bounded like `seen`.
// - A result with `quiet` skips only its outcome cue.
// - ingest prunes the session's expired pulses, which upstream does only in snapshot().
// - revokeMonitorStop undoes monitorStoppedByUser when the stop didn't happen.
// - browserEvent takes eventId.
// - suspend() and resume(at) apply main's sleep facts to pulse leases, which a renderer's clock can't: it stops
//   across sleep. No lease runs out in between.
// - Clui DomainEvent types upstream doesn't list are ignored in ./feature-routing-clui.json.
// - A tool's own outcome cues `tool-failed`, `tool-stopped` or `tool-not-run`, with the pose upstream gives it, so
//   the pet's words never read a failed step as the turn failing (specs/M9-phrases.md). Upstream reuses the turn's.
import {TransitionPlayer} from '../vendor/upstream/transition-player-v2.mjs';

export const DOMAIN_EVENTS = Object.freeze([
  'session-init','slash-commands','model-efforts','reconnected','session-ready','message-start','text-delta',
  'thinking-delta','thinking-tokens','compact-status','compact-boundary','tool-use-start','tool-use-input-delta',
  'tool-use-stop','tool-result','permission-check','rate-limit','turn-complete','workflow-started','workflow-progress',
  'workflow-ended','agent-usage','subagent-message','subagent-tool','subagent-tool-result','subagent-nested','result',
  'peer-pending','peer-message','peer-lifecycle-end','permission-request','cli-message','elicitation-request',
  'permission-cancel','permission-mode-changed','context-usage','bg-task-started','bg-task-updated',
  'bg-task-notification','bg-tasks-changed','task-list','error','api-retry','process-exit','mod-status','mod-toast',
  'mod-log','mod-status-reset'
]);
const TURN_EVENTS=new Set(['message-start','text-delta','thinking-delta','thinking-tokens','tool-use-start',
  'tool-use-input-delta','tool-use-stop','tool-result','permission-check','compact-status','compact-boundary',
  'turn-complete','api-retry']);
const ENDS_RETRY=new Set(['message-start','text-delta','thinking-delta','thinking-tokens','tool-use-start',
  'tool-use-input-delta','tool-use-stop','turn-complete','context-usage','process-exit']);
const TOOL_ACTIONS={Read:'read-document',WebFetch:'read-scroll',WebSearch:'content-search',Glob:'file-search',
  Grep:'content-search',Write:'write-edit',Edit:'write-edit',NotebookEdit:'write-edit',Bash:'bash',
  ToolSearch:'tool-search',Skill:'skill',TodoWrite:'tasks',TaskCreate:'tasks',TaskUpdate:'tasks',TaskList:'tasks',
  TaskGet:'tasks',CronCreate:'schedule',CronDelete:'schedule',CronList:'schedule',ScheduleWakeup:'schedule',
  EnterWorktree:'worktree',ExitWorktree:'worktree',EnterPlanMode:'enter-plan',ExitPlanMode:'exit-plan',
  SendMessage:'send-message',Workflow:'workflow',Monitor:'surface-inspect'};
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const id=x=>typeof x==='string'&&x.length>0;
const object=x=>x&&typeof x==='object'?x:{};
const surfaceName=n=>n==='mcp__clui-surface__surface_open';
// ponytail: an event raising SUB or more cues and entries bleeds into the next seq's orders; widen SUB if a
// bg-tasks-changed ever ends that many tasks at once.
const SUB=1024;
const pose=r=>r.kind==='permission'?[attentionAction(r.toolName),r.toolName==='BrowserLogin'?'login-required':'request-pending']
  :r.kind==='elicitation'?['ask-question',r.mode==='url'?'elicitation-url':'elicitation-form']
  :r.kind==='browser-site'?['permission','browser-site-request']:['login','browser-login-request'];
const bound=(set,max=512)=>{while(set.size>max)set.delete(set.keys().next().value);};
export function actionForTool(name,input={}) {
  if(name==='Agent'||name==='Task')return input.run_in_background===true?'launch-agent':'wait-mixed';
  if(name==='TaskOutput'||name==='BashOutput')return input.block===false?'tasks':'wait-mixed';
  if(name==='mcp__clui-surface__surface_state')return 'surface-inspect';
  if(surfaceName(name))return 'surface-inspect';
  if(name==='mcp__clui-surface__change_read')return 'diff';
  if(name.startsWith('mcp__clui-browser__'))return 'browser';
  if(own(TOOL_ACTIONS,name))return TOOL_ACTIONS[name];
  return name.startsWith('mcp__')?'mcp':'generic-tool';
}
export function attentionAction(toolName) {
  return ({AskUserQuestion:'ask-question',ExitPlanMode:'exit-plan-approval',BrowserLogin:'login',
    McpElicitation:'ask-question'})[toolName]??'permission';
}
export function outcomeOf(event) {
  if(event.notRun||event.endReason?.kind==='unchecked')return 'not-run';
  if(event.stopped||['stopped','cut'].includes(event.endReason?.kind))return 'stopped';
  if(event.isError||event.endReason?.kind==='failed')return 'failed';
  if(['max-turns','budget','early'].includes(event.endReason?.kind))return event.endReason.kind;
  return 'success';
}
const outcomeAction=k=>k==='success'?'success':k==='stopped'?'stopped':'blocked';
const terminal=s=>['completed','done','failed','error','killed','stopped','cancelled','canceled'].includes(s);
const failed=s=>s==='failed'||s==='error';
const stopped=s=>['killed','stopped','cancelled','canceled'].includes(s);
const LABELS={'not-run':'Not run',failed:'Failed',stopped:'Stopped',success:'Completed',budget:'Budget limit reached',
  'max-turns':'Turn limit reached',early:'Ended early','rate-limit-rejected':'Rate limit reached','compaction-failed':'Compaction failed',
  'surface-shown':'Shown','surface-prepared':'Prepared; not shown','surface-deferred':'Deferred until session is active',
  'surface-pane-closed':'Prepared; pane closed','surface-unavailable':'Surface unavailable','monitor-ended':'Monitor ended',
  'monitor-ended-unknown':'Monitor no longer running','monitor-failed':'Monitor failed','monitor-stopped':'Monitor stopped',
  'monitor-wake':'Monitor event received','monitor-wake-unattributed':'Monitor event received; source uncertain',
  'background-failed':'Background work failed','background-stopped':'Background work stopped','background-success':'Background work completed',
  'background-ended-unknown':'Background work no longer running; status unknown',
  'workflow-failed':'Workflow failed','workflow-stopped':'Workflow stopped','workflow-success':'Workflow completed',
  'process-failed':'Process failed','process-ended':'Process ended','process-ended-unknown':'Process ended; status unknown',
  'prompt-not-run':'Prompt did not run','process-error':'Process error'};

/** Feed only the result of actual draft insertion. No filenames or bytes leave this helper. */
export function acceptedDropReceipt({handleId,dropId,inputs=[],results=[],attemptedAttachments=[],beforeAttachments=[],afterAttachments=[],alive=false}) {
  if(!alive||!id(handleId)||!id(dropId))return null;
  const items=[];
  results.forEach((r,i)=>{
    const input=inputs[i];
    if(r?.status!=='added'||!id(r.id)||!input)return;
    const kind=input.kind==='folder'||(input.kind==='path'&&input.target==='folder')?'folder':input.kind==='image'?'image':'file';
    items.push({id:r.id,kind});
  });
  const before=new Set(beforeAttachments.map(a=>a.id)),after=new Set(afterAttachments.map(a=>a.id));
  for(const a of attemptedAttachments)if(id(a.id)&&!before.has(a.id)&&after.has(a.id))items.push({id:a.id,kind:a.kind==='image'?'image':'file'});
  const unique=[...new Map(items.map(i=>[i.id,i])).values()];
  return unique.length?{handleId,dropId,items:unique}:null;
}

/** Normalizes Clui events; snapshots contain identifiers and semantics, never transcript or tool arguments. */
export class PetActivityAdapter {
  constructor({now=()=>performance.now(),outcomeMs=1400}={}) {
    if(!Number.isFinite(outcomeMs)||outcomeMs<100)throw new RangeError('outcomeMs must be at least 100');
    this.now=now;this.outcomeMs=outcomeMs;this.sessions=new Map();this.selected=null;this.related=new Set();this.serial=0;this.endings=new Map();this.asleep=null;
  }
  openSession(handleId,{generation=0}={}) {
    if(!id(handleId)||!Number.isInteger(generation))throw new TypeError('Session id and integer generation required');
    this.sessions.set(handleId,{handleId,generation,turnId:null,busy:false,stream:'thinking',tools:new Map(),
      attention:new Map(),background:new Map(),pulses:new Map(),seen:new Set(),knownTools:new Map(),checking:new Set(),retry:null,compact:false,host:null,open:[],known:new Set()});
    if(this.selected===null)this.selected=handleId;
  }
  closeSession(handleId){this.sessions.delete(handleId);this.related.delete(handleId);if(this.selected===handleId)this.selected=null;}
  select(handleId,relatedHandles=[]) {
    if(handleId!==null&&!this.sessions.has(handleId))throw new Error('Unknown selected session');
    this.selected=handleId;this.related=new Set(relatedHandles.filter(h=>h!==handleId&&this.sessions.has(h)));
  }
  beginTurn(handleId,turnId) {
    const s=this.sessions.get(handleId);if(!s||!id(turnId))throw new Error('Session and turn id required');
    if(!s.open.includes(turnId))s.open.push(turnId);
    s.known.add(turnId);bound(s.known);
    if(s.turnId===turnId)return;
    for(const t of s.tools.values())this.end(t.episode,'cancel');
    s.tools.clear();s.checking.clear();s.retry=null;s.compact=false;s.turnId=turnId;s.busy=true;s.stream='thinking';
  }
  // The result owns the outcome cue, and a retire may land before it.
  retireTurn(handleId,turnId) {
    const s=this.sessions.get(handleId),i=s?.open.indexOf(turnId)??-1;if(i<0)return false;
    s.open.splice(i,1);
    if(s.open.length){s.turnId=s.open.at(-1);return true;}
    if(s.busy){
      for(const t of s.tools.values())this.end(t.episode,'cancel');
      s.tools.clear();s.checking.clear();s.retry=null;s.compact=false;s.busy=false;s.stream='thinking';
    }
    return true;
  }
  reopenTurn(handleId,turnId) {
    const s=this.sessions.get(handleId);if(!s?.known.has(turnId)||s.open.includes(turnId))return false;
    if(s.open.length){s.open.push(turnId);return true;}
    // A put-back usually re-opens the turn that just retired, which beginTurn would take as already begun.
    s.turnId=null;this.beginTurn(handleId,turnId);return true;
  }
  end(episode,reason='complete') {
    if(!episode)return;this.endings.set(episode,reason);
    if(this.endings.size>512)this.endings.delete(this.endings.keys().next().value);
  }
  remember(s,key){
    if(s.seen.has(key))return false;
    s.seen.add(key);if(s.seen.size>512)s.seen.delete(s.seen.values().next().value);return true;
  }
  cue(s,key,action,semantic,{ms=this.outcomeMs,priority=50}={}) {
    if(!this.remember(s,key))return;
    s.pulses.set(key,{action,semantic,episode:`${s.handleId}/${s.generation}/cue/${++this.serial}`,owner:'notice',
      handleId:s.handleId,priority,ms,expiresAt:this.now()+ms,order:this.serial});
  }
  attention(s,requestId,source) {
    if(!id(requestId)||s.attention.has(requestId))return;
    const [action,semantic]=pose(source);
    s.attention.set(requestId,{action,semantic,episode:`${s.handleId}/${s.generation}/attention/${requestId}`,
      owner:'attention',handleId:s.handleId,priority:100,order:++this.serial,source});
  }
  resolveAttention(handleId,requestId,{generation=0,cancelled=false}={}) {
    const s=this.sessions.get(handleId);if(!s||s.generation!==generation)return false;
    const a=s.attention.get(requestId);if(!a)return false;
    this.end(a.episode,cancelled?'cancel':'complete');s.attention.delete(requestId);return true;
  }
  stamp(s,eventId) {
    if(eventId===undefined)return true;
    if(!Number.isInteger(eventId)||eventId<1)throw new TypeError('eventId must be the positive integer seq');
    if(!this.remember(s,`event/${eventId}`))return false;
    this.serial=Math.max(this.serial,eventId*SUB);return true;
  }
  prune(s,at) {
    if(this.asleep!==null)return;
    for(const [key,p] of s.pulses)if(p.expiresAt<=at){this.end(p.episode);s.pulses.delete(key);}
  }
  ingest({handleId,generation=0,turnId,event,eventId}) {
    const s=this.sessions.get(handleId),e=event;
    if(!s||s.generation!==generation||!e||!DOMAIN_EVENTS.includes(e.type))return false;
    const userResult=e.type==='result'&&((!e.fromTaskNotification&&!e.fromPeer)||e.answersUser);
    if((TURN_EVENTS.has(e.type)||userResult)&&(!id(turnId)||turnId!==s.turnId))return false;
    if(!this.stamp(s,eventId))return false;
    this.prune(s,this.now());
    if(ENDS_RETRY.has(e.type))s.retry=null;
    const key=`${s.turnId??'session'}/${e.type}/${eventId??e.toolUseId??e.id??e.taskId??e.requestId??''}`;
    switch(e.type) {
      case 'message-start':s.retry=null;break;
      case 'thinking-delta':case 'thinking-tokens':s.stream='thinking';s.retry=null;break;
      case 'text-delta':s.stream='responding';s.retry=null;break;
      case 'tool-use-start': {
        if(!id(e.id)||s.tools.has(e.id))break;
        const name=typeof e.name==='string'?e.name:'';
        s.knownTools.set(e.id,name);if(s.knownTools.size>512)s.knownTools.delete(s.knownTools.keys().next().value);
        s.tools.set(e.id,{name,action:actionForTool(name),episode:`${handleId}/${generation}/tool/${e.id}`,
          owner:'operation',semantic:'tool-running',handleId,priority:70,order:++this.serial,turnId:s.turnId,seq:eventId,background:false,block:true});break;
      }
      case 'tool-use-stop': {
        const t=s.tools.get(e.id);if(!t)break;
        const input=object(e.input);t.action=actionForTool(t.name,input);t.background=input.run_in_background===true;t.block=input.block!==false;
        if(['Agent','Task'].includes(t.name))this.cue(s,`launch/${e.id}`,input.run_in_background===true?'launch-agent':'launch-agent-fg','agent-launched',{priority:75});
        break;
      }
      case 'tool-result': {
        const t=s.tools.get(e.toolUseId);if(!t)break;
        const outcome=outcomeOf(e);
        s.tools.delete(e.toolUseId);s.checking.delete(e.toolUseId);this.end(t.episode,outcome==='success'?'complete':'cancel');
        if(outcome!=='success')this.cue(s,key,outcomeAction(outcome),`tool-${outcome}`);
        break;
      }
      case 'permission-check':e.checking?s.checking.add(e.toolUseId):s.checking.delete(e.toolUseId);break;
      case 'permission-request':s.checking.delete(e.toolUseId);this.attention(s,e.requestId,{kind:'permission',toolName:e.toolName,toolUseId:e.toolUseId,seq:eventId});break;
      case 'elicitation-request':this.attention(s,e.requestId,{kind:'elicitation',mode:e.request?.mode==='url'?'url':'form',seq:eventId});break;
      case 'permission-cancel':this.resolveAttention(handleId,e.requestId,{generation,cancelled:true});break;
      case 'compact-status':
        s.compact=e.state==='running';
        if(e.state==='failed')this.cue(s,key,'blocked','compaction-failed');
        if(e.state!=='running')this.end(`${handleId}/${generation}/compact/${s.turnId}`,e.state==='failed'?'cancel':'complete');break;
      case 'compact-boundary':s.compact=false;this.end(`${handleId}/${generation}/compact/${s.turnId}`);break;
      case 'api-retry':s.retry={action:'retry',semantic:'api-retrying',episode:`${handleId}/${generation}/retry/${s.turnId}`,
        owner:'operation',handleId,priority:75,order:++this.serial,seq:eventId};break;
      case 'rate-limit':
        if(e.info?.status==='rejected'&&!e.info.extraUsage)this.cue(s,key,'blocked','rate-limit-rejected');
        break;
      case 'result': {
        if(e.fromTaskNotification&&!e.wokenRunId) {
          const candidates=[...s.background.values()].filter(t=>t.monitor&&t.status==='running');
          if(candidates.length){for(const t of candidates){t.wakes++;t.sharedWake=candidates.length>1;}
            this.cue(s,key,'receive-message',candidates.length>1?'monitor-wake-unattributed':'monitor-wake',{priority:45});}
        }
        if(userResult&&!e.localCommand){
          for(const t of s.tools.values())this.end(t.episode,outcomeOf(e)==='success'?'complete':'cancel');
          s.tools.clear();s.checking.clear();s.retry=null;s.compact=false;
          s.busy=!!e.sendNowPending;s.stream='thinking';
          if(!e.sendNowPending&&!e.quiet){const o=outcomeOf(e);this.cue(s,key,outcomeAction(o),o);}
        }
        break;
      }
      case 'bg-task-started': {
        // A task ID without a new run ID cannot prove a restart after a terminal event.
        const old=s.background.get(e.taskId);if(old&&(!e.runId||old.runId===e.runId||old.seenRunIds?.has(e.runId)))break;
        const seenRunIds=old?.seenRunIds??new Set();if(e.runId)seenRunIds.add(e.runId);
        const t=s.tools.get(e.toolUseId),monitor=e.taskType==='monitor_ws'||s.knownTools.get(e.toolUseId)==='Monitor';
        s.checking.delete(e.toolUseId);
        if(t){s.tools.delete(e.toolUseId);this.end(t.episode);}
        if(old?.status==='running')this.end(old.episode,'cancel');
        s.background.set(e.taskId,{taskId:e.taskId,runId:e.runId,seenRunIds,monitor,status:'running',wakes:0,sharedWake:false,byUser:false,
          action:monitor?'surface-inspect':'tasks',semantic:monitor?'monitor-watching':'background-running',
          episode:`${handleId}/${generation}/background/${e.taskId}/${++this.serial}`,owner:'background',handleId,priority:10,order:this.serial,seq:eventId});break;
      }
      case 'bg-task-updated':case 'bg-task-notification': {
        const t=s.background.get(e.taskId);if(!t||!terminal(e.status)||t.status!=='running')break;
        if(e.runId&&t.runId&&e.runId!==t.runId)break;
        t.status=e.status;this.end(t.episode,t.byUser?'cancel':'complete');
        const o=failed(e.status)?'failed':stopped(e.status)&&(!t.monitor||t.byUser)?'stopped':t.monitor?'ended':'success';
        this.cue(s,`task-end/${t.episode}`,o==='ended'?'stopped':outcomeAction(o),t.monitor?`monitor-${o}`:`background-${o}`,{priority:45});break;
      }
      case 'bg-tasks-changed':
        for(const t of s.background.values())if(t.status==='running'&&!e.taskIds?.includes(t.taskId)){
          t.status='ended-unknown';this.end(t.episode);this.cue(s,`task-end/${t.episode}`,'stopped',t.monitor?'monitor-ended-unknown':'background-ended-unknown',{priority:45});}
        break;
      case 'workflow-started':if(s.background.has(e.taskId))break;this.cue(s,key,'workflow','workflow-started',{priority:45});
        s.background.set(e.taskId,{taskId:e.taskId,monitor:false,status:'running',action:'tasks',semantic:'workflow-running',
          episode:`${handleId}/${generation}/workflow/${e.taskId}`,owner:'background',handleId,priority:10,order:++this.serial,seq:eventId});break;
      case 'workflow-ended': {
        const t=s.background.get(e.taskId);if(!t||t.status!=='running')break;t.status=e.status??'completed';this.end(t.episode);
        const o=failed(t.status)?'failed':stopped(t.status)?'stopped':'success';this.cue(s,key,outcomeAction(o),`workflow-${o}`,{priority:45});break;
      }
      case 'peer-message':this.cue(s,key,'receive-message','peer-message-received',{priority:45});break;
      case 'task-list': {
        const stamp=JSON.stringify((e.tasks??[]).map(t=>[t.id,t.status]));
        if(stamp!==s.taskStamp){s.taskStamp=stamp;if(e.tasks?.length)this.cue(s,key+stamp,'tasks','task-list-changed',{priority:40});}break;
      }
      case 'permission-mode-changed':this.cue(s,key+e.mode,e.mode==='plan'?'enter-plan':'exit-plan','mode-changed',{priority:40});break;
      case 'cli-message':if(e.blocked){s.busy=false;this.cue(s,key,'blocked','prompt-not-run');}break;
      case 'error':if(e.severity!=='info')this.cue(s,key,'blocked','process-error');break;
      case 'process-exit': {
        s.busy=false;for(const t of s.tools.values())this.end(t.episode,'cancel');s.tools.clear();s.checking.clear();s.retry=null;s.compact=false;
        for(const a of s.attention.values())this.end(a.episode,'cancel');s.attention.clear();
        for(const t of s.background.values())if(t.status==='running'){t.status='ended-unknown';this.end(t.episode);}
        this.cue(s,key,e.code===null||e.code===0?'stopped':'blocked',e.code===null?'process-ended-unknown':e.code===0?'process-ended':'process-failed');break;
      }
      // Definitions without pet state changes remain explicit in feature-routing-v1.json.
      default:break;
    }
    return true;
  }
  monitorStoppedByUser(handleId,taskId,{generation=0}={}) {
    const s=this.sessions.get(handleId),t=s?.background.get(taskId);
    if(!t||s.generation!==generation)return false;t.byUser=true;return true;
  }
  revokeMonitorStop(handleId,taskId,{generation=0}={}) {
    const s=this.sessions.get(handleId),t=s?.background.get(taskId);
    if(!t||s.generation!==generation)return false;t.byUser=false;return true;
  }
  // Fed in stream order, so every pulse an entry before the suspend fact cued has an order at or below the mark.
  // Those were showing when the machine slept and end; the rest came in while asleep and get their whole lease,
  // which is why prune waits for resume.
  suspend(){this.asleep??=this.serial;}
  resume(at=this.now()) {
    if(this.asleep===null)return;
    for(const s of this.sessions.values())for(const [key,p] of s.pulses){
      if(p.order<=this.asleep){this.end(p.episode);s.pulses.delete(key);}else p.expiresAt=at+p.ms;
    }
    this.asleep=null;
  }
  exportState(handleId) {
    const s=this.sessions.get(handleId);if(!s)throw new Error('Unknown session');
    return {generation:s.generation,
      turn:{open:[...s.open],turnId:s.turnId,busy:s.busy,stream:s.stream,retry:s.retry?.seq??null,compact:s.compact},
      known:[...s.known],
      tools:[...s.tools].map(([toolUseId,t])=>({id:toolUseId,name:t.name,background:t.background,block:t.block,seq:t.seq})),
      knownTools:[...s.knownTools],checks:[...s.checking],
      requests:[...s.attention].map(([requestId,a])=>({requestId,...a.source})),
      background:[...s.background.values()].map(t=>({taskId:t.taskId,kind:t.semantic==='workflow-running'?'workflow':'task',
        runId:t.runId,seenRunIds:[...t.seenRunIds??[]],status:t.status,monitor:t.monitor,byUser:!!t.byUser,
        wakes:t.wakes??0,sharedWake:!!t.sharedWake,seq:t.seq})),
      taskStamp:s.taskStamp===undefined?null:JSON.parse(s.taskStamp)};
  }
  restore(handleId,state,{mode='init'}={}) {
    const prev=this.sessions.get(handleId),{generation,turn}=state;
    if(mode==='resync'){if(prev?.generation!==generation)throw new Error('Resync needs the open session at the same generation');}
    else if(mode!=='init')throw new TypeError('mode must be init or resync');
    this.openSession(handleId,{generation});
    const s=this.sessions.get(handleId),order=seq=>seq*SUB;
    Object.assign(s,{open:[...turn.open],known:new Set(state.known),turnId:turn.turnId,busy:turn.busy,stream:turn.stream,compact:turn.compact,
      knownTools:new Map(state.knownTools),checking:new Set(state.checks),taskStamp:state.taskStamp===null?undefined:JSON.stringify(state.taskStamp)});
    if(turn.retry!==null)s.retry={action:'retry',semantic:'api-retrying',episode:`${handleId}/${generation}/retry/${s.turnId}`,
      owner:'operation',handleId,priority:75,order:order(turn.retry),seq:turn.retry};
    for(const t of state.tools)s.tools.set(t.id,{name:t.name,action:actionForTool(t.name,{run_in_background:t.background,block:t.block}),
      episode:`${handleId}/${generation}/tool/${t.id}`,owner:'operation',semantic:'tool-running',handleId,priority:70,order:order(t.seq),
      turnId:s.turnId,seq:t.seq,background:t.background,block:t.block});
    for(const {requestId,...source} of state.requests){
      const [action,semantic]=pose(source);
      s.attention.set(requestId,{action,semantic,episode:`${handleId}/${generation}/attention/${requestId}`,owner:'attention',
        handleId,priority:100,order:order(source.seq),source});
    }
    for(const b of state.background){
      const workflow=b.kind==='workflow',old=mode==='resync'&&prev.background.get(b.taskId);
      const episode=old&&old.runId===b.runId&&old.status===b.status?old.episode
        :workflow?`${handleId}/${generation}/workflow/${b.taskId}`:`${handleId}/${generation}/background/${b.taskId}/${++this.serial}`;
      s.background.set(b.taskId,workflow
        ?{taskId:b.taskId,monitor:false,status:b.status,action:'tasks',semantic:'workflow-running',episode,owner:'background',
          handleId,priority:10,order:order(b.seq),seq:b.seq}
        :{taskId:b.taskId,runId:b.runId,seenRunIds:new Set(b.seenRunIds),monitor:b.monitor,status:b.status,wakes:b.wakes,
          sharedWake:b.sharedWake,byUser:b.byUser,action:b.monitor?'surface-inspect':'tasks',
          semantic:b.monitor?'monitor-watching':'background-running',episode,owner:'background',handleId,priority:10,
          order:order(b.seq),seq:b.seq});
    }
    const seqs=[turn.retry??0,...state.tools.map(t=>t.seq),...state.requests.map(r=>r.seq),...state.background.map(b=>b.seq)];
    this.serial=Math.max(this.serial,order(Math.max(...seqs)));
    if(mode==='resync'){
      s.seen=prev.seen;s.pulses=prev.pulses;s.taskStamp??=prev.taskStamp;
      s.known=new Set([...prev.known,...s.known]);bound(s.known);
      s.knownTools=new Map([...prev.knownTools,...s.knownTools]);bound(s.knownTools);
      for(const [taskId,old] of prev.background){
        const t=s.background.get(taskId);
        if(!t){if(old.status!=='running')s.background.set(taskId,old);}
        else if(old.seenRunIds)for(const r of old.seenRunIds)t.seenRunIds.add(r);
      }
    }
  }
  browserEvent({handleId,generation=0,event,eventId}) {
    const s=this.sessions.get(handleId);if(!s||s.generation!==generation)return false;
    if(!['site-request','login-request'].includes(event.type)||!this.stamp(s,eventId))return false;
    this.attention(s,event.requestId,{kind:event.type==='site-request'?'browser-site':'browser-login',tab:event.tab,seq:eventId});
    return true;
  }
  surfaceReply({handleId,generation=0,turnId,requestId,reply,kind='file',artifact='document'}) {
    const s=this.sessions.get(handleId);if(!s||s.generation!==generation||s.turnId!==turnId||!id(requestId))return false;
    const outcome=reply?.outcome;
    if(!['shown','prepared','deferred','pane-closed','unavailable'].includes(outcome))return false;
    const prep={document:'prepare-document',visual:'prepare-visual',sheet:'prepare-sheet',preview:'prepare-preview'}[artifact]??'prepare-document';
    const action=outcome==='shown'?(kind==='diff'?'diff':'present'):outcome==='unavailable'?'blocked':prep;
    this.cue(s,`surface/${requestId}`,action,`surface-${outcome}`,{priority:45});return true;
  }
  acknowledgeInsertion(receipt,{generation=0}={}) {
    const s=this.sessions.get(receipt?.handleId);if(!s||s.generation!==generation||!id(receipt.dropId)||!receipt.items?.length)return false;
    let changed=false;
    for(const kind of ['file','image','folder'])if(receipt.items.some(i=>id(i.id)&&i.kind===kind)&&!s.seen.has(`drop/${receipt.dropId}/${kind}`)){
      this.cue(s,`drop/${receipt.dropId}/${kind}`,`drop-${kind}`,`accepted-${kind}`,{priority:85});changed=true;}
    return changed;
  }
  snapshot(at=this.now()) {
    const visible=[this.selected,...this.related].map(h=>this.sessions.get(h)).filter(Boolean),selected=this.sessions.get(this.selected);
    for(const s of this.sessions.values())this.prune(s,at);
    const candidates=visible.flatMap(s=>[...s.attention.values()]);
    if(selected){
      candidates.push(...selected.pulses.values(),...selected.tools.values());
      if(selected.retry)candidates.push(selected.retry);
      if(selected.compact)candidates.push({action:'compaction',semantic:'compacting',episode:`${selected.handleId}/${selected.generation}/compact/${selected.turnId}`,owner:'operation',handleId:selected.handleId,priority:80,order:0});
      if(selected.checking.size)candidates.push({action:'permission-check',semantic:'permission-checking',episode:`${selected.handleId}/${selected.generation}/checking/${[...selected.checking].sort().join(',')}`,owner:'operation',handleId:selected.handleId,priority:90,order:0});
      if(selected.busy)candidates.push({action:selected.stream,semantic:'foreground-active',episode:`${selected.handleId}/${selected.generation}/turn/${selected.turnId}/${selected.stream}`,owner:'turn',handleId:selected.handleId,priority:30,order:0});
      candidates.push(...[...selected.background.values()].filter(t=>t.status==='running'));
    }
    candidates.sort((a,b)=>b.priority-a.priority||(a.owner==='attention'?a.order-b.order:b.order-a.order));
    const background=visible.flatMap(s=>[...s.background.values()].filter(t=>t.status==='running'));
    const monitors=background.filter(t=>t.monitor);
    const primary=candidates[0]??{action:'idle',semantic:'idle',episode:`idle/${this.selected}`,owner:'idle',handleId:this.selected};
    const notices=visible.flatMap(s=>[...s.pulses.values()]).sort((a,b)=>b.order-a.order);
    const accepted=[...new Set(notices.filter(p=>p.semantic.startsWith('accepted-')).map(p=>p.semantic.slice(9)))];
    const noticeLabel=accepted.length?`Added: ${accepted.join(', ')}`:notices.map(p=>LABELS[p.semantic]).find(Boolean)??'';
    const backgroundLabel=monitors.length?`Watching (${monitors.length})`:background.length?`Background work (${background.length})`:'';
    return {primary:{action:primary.action,semantic:primary.semantic,episode:primary.episode,owner:primary.owner,handleId:primary.handleId},
      monitors:monitors.map(t=>({taskId:t.taskId,handleId:t.handleId,wakes:t.wakes,sharedWake:t.sharedWake})),
      backgroundCount:background.length,attentionCount:visible.reduce((n,s)=>n+s.attention.size,0),
      notices:notices.map(p=>({action:p.action,semantic:p.semantic,episode:p.episode,expiresAt:p.expiresAt})),
      statusLabel:[noticeLabel,backgroundLabel].filter(Boolean).join(' · '),
      nextDeadline:Math.min(...visible.flatMap(s=>[...s.pulses.values()].map(p=>p.expiresAt)),Infinity)};
  }
}

/** Pull after events/deadlines with monotonic deltas. Retain consecutive primary playheads;
 * priority preemption cleans up visible props, so returning operations restart setup. */
export class PetActivityPlayer {
  constructor(manifest,adapter){this.player=new TransitionPlayer(manifest);this.adapter=adapter;this.current=null;}
  update(deltaMs=0,at=this.adapter.now()) {
    const state=this.adapter.snapshot(at),next=state.primary;
    if(this.current?.episode!==next.episode||this.current?.action!==next.action){
      const reason=this.adapter.endings.get(this.current?.episode);
      if(reason)this.player.finish(reason,this.current.episode);
      this.player.start(next.action,next.episode);this.current=next;
    }
    this.player.advance(deltaMs);
    if(['operation','background'].includes(next.owner)&&this.player.manifest.actions[next.action].kind==='event'&&
        this.player.id==='idle'&&!this.player.cleanup&&!this.player.pending){
      this.player.start('generic-tool',next.episode);
    }
    return {...state,frame:this.player.frame(),dismissed:this.player.dismissed};
  }
}
