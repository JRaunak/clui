// Upstream integration/activity-adapter-v1.test.mjs (source archive, sha256
// 1a3cc8c0cc8de626eddb767f2923a6ad4c5bf5b68438b7686b812158c5d18d4e), run against the fork. Its edits: imports point
// at the repo, eventIds are integer seqs, reduced motion walks the selection instead of every registry avatar (offline
// holds two packages), and coverage reads Clui's events.ts with src/pet/lib/feature-routing-clui.json's ignored types.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {PetActivityAdapter,PetActivityPlayer,acceptedDropReceipt,actionForTool,DOMAIN_EVENTS,outcomeOf} from '../../src/pet/lib/activity.mjs';
import {cleanupFor} from '../../src/pet/vendor/upstream/transition-player-v2.mjs';
import {reducedMotionFrame} from '../../src/pet/vendor/upstream/roster-renderer-v1.mjs';
const registry=JSON.parse(readFileSync(resolve(process.env.CLUI_PET_REGISTRY||'references/runtime-roster.json')));
const selection=process.env.CLUI_PET_PACKAGE_SELECTION
  ?JSON.parse(readFileSync(resolve(process.env.CLUI_PET_PACKAGE_SELECTION)))
  :{packages:Object.fromEntries(registry.avatars.map(a=>[a.id,a.package]))};
const manifest=JSON.parse(readFileSync(resolve(selection.packages.clud,'manifest.json')));
function setup(){let now=0,seq=0;const adapter=new PetActivityAdapter({now:()=>now});adapter.openSession('main');adapter.beginTurn('main','turn1');
  return {a:adapter,emit:(event,extra={})=>adapter.ingest({handleId:'main',turnId:'turn1',eventId:++seq,event,...extra}),
    time:ms=>{now=ms;return adapter.snapshot();},state:()=>adapter.snapshot()};}
function monitor(t,id='m1',task='task1',run='run1'){
  t.emit({type:'tool-use-start',id,name:'Monitor'});t.emit({type:'tool-use-stop',id,input:{description:'private description'}});
  t.emit({type:'bg-task-started',taskId:task,toolUseId:id,taskType:'monitor_ws',runId:run,description:'private description'});
}
test('Monitor survives launch result and user result without implying foreground wait',()=>{
  const t=setup();monitor(t);t.emit({type:'tool-result',toolUseId:'m1',content:'running',isError:false});
  t.emit({type:'result',sessionId:'cli',isError:false,result:'done'});t.time(1600);
  assert.equal(t.state().primary.action,'surface-inspect');assert.equal(t.state().primary.semantic,'monitor-watching');
  assert.equal(t.state().statusLabel,'Watching (1)');assert.equal(t.state().backgroundCount,1);
});
test('Monitor wake is a secondary cue during active tool work and cannot finish user turn',()=>{
  const t=setup();monitor(t);t.emit({type:'tool-use-start',id:'b1',name:'Bash'});
  t.emit({type:'result',sessionId:'cli',isError:false,result:'private text',fromTaskNotification:true});
  assert.equal(t.state().primary.action,'bash');assert.equal(t.state().monitors[0].wakes,1);
  assert.match(t.state().statusLabel,/Monitor event received.*Watching/);assert.ok(!JSON.stringify(t.state()).includes('private'));
});
test('Multiple possible Monitor wake sources are explicitly uncertain',()=>{
  const t=setup();monitor(t);monitor(t,'m2','task2','run2');t.emit({type:'result',isError:false,fromTaskNotification:true});
  assert.equal(t.state().monitors.length,2);assert.ok(t.state().monitors.every(m=>m.sharedWake));
  assert.match(t.state().statusLabel,/source uncertain/);
});
test('Monitor normal end, user stop and failure are distinct and deduplicated',()=>{
  for(const [status,byUser,semantic] of [['killed',false,'monitor-ended'],['killed',true,'monitor-stopped'],['failed',false,'monitor-failed']]){
    const t=setup();monitor(t);if(byUser)t.a.monitorStoppedByUser('main','task1');
    t.emit({type:'bg-task-updated',taskId:'task1',status});t.emit({type:'bg-task-notification',taskId:'task1',runId:'run1',status});
    assert.equal(t.state().monitors.length,0);assert.equal(t.state().notices.filter(n=>n.semantic===semantic).length,1);
  }
});
test('Stale Monitor notification run cannot end a resumed run',()=>{
  const t=setup();monitor(t);t.emit({type:'bg-task-started',taskId:'task1',toolUseId:'m1',taskType:'monitor_ws',runId:'run2',description:''});
  t.emit({type:'bg-task-notification',taskId:'task1',status:'completed',runId:'run1'});
  assert.equal(t.state().monitors.length,1);
});
test('Delayed starts cannot resurrect a terminal task with the same or missing run ID',()=>{
  for(const runId of ['run1',undefined]){
    const t=setup();monitor(t);t.emit({type:'bg-task-notification',taskId:'task1',status:'completed',runId:'run1'});
    t.emit({type:'bg-task-started',taskId:'task1',toolUseId:'m1',taskType:'monitor_ws',runId,description:''});
    assert.equal(t.state().monitors.length,0);assert.equal(t.a.sessions.get('main').background.get('task1').status,'completed');
  }
});
test('Superseded run starts cannot replace the current run or resurrect an older one',()=>{
  for(const terminalBeforeRestart of [false,true]){
    const t=setup();monitor(t);
    const oldEpisode=t.a.sessions.get('main').background.get('task1').episode;
    if(terminalBeforeRestart)t.emit({type:'bg-task-notification',taskId:'task1',runId:'run1',status:'completed'});
    t.emit({type:'bg-task-started',taskId:'task1',taskType:'monitor_ws',runId:'run2'});
    const episode=t.a.sessions.get('main').background.get('task1').episode;
    assert.ok(t.a.endings.has(oldEpisode));
    t.emit({type:'bg-task-started',taskId:'task1',taskType:'monitor_ws',runId:'run1'});
    assert.equal(t.a.sessions.get('main').background.get('task1').runId,'run2');
    assert.equal(t.a.sessions.get('main').background.get('task1').episode,episode);
    t.emit({type:'bg-task-notification',taskId:'task1',runId:'run1',status:'failed'});
    assert.equal(t.state().monitors.length,1);
    t.emit({type:'bg-task-notification',taskId:'task1',runId:'run2',status:'completed'});
    t.emit({type:'bg-task-started',taskId:'task1',taskType:'monitor_ws',runId:'run1'});
    assert.equal(t.state().monitors.length,0);
    t.emit({type:'bg-task-started',taskId:'task1',taskType:'monitor_ws',runId:'run3'});
    assert.equal(t.state().monitors.length,1);
    assert.equal(t.a.sessions.get('main').background.get('task1').runId,'run3');
  }
});
test('Background promotion releases automatic checking before its launch result',()=>{
  for(const name of ['Monitor','Bash','Agent']){
    const t=setup();t.emit({type:'tool-use-start',id:'launch',name});
    t.emit({type:'permission-check',toolUseId:'launch',checking:true});
    assert.equal(t.state().primary.action,'permission-check');
    t.emit({type:'bg-task-started',taskId:'task1',toolUseId:'launch',taskType:name==='Monitor'?'monitor_ws':'local_bash',runId:'run1'});
    assert.equal(t.a.sessions.get('main').checking.size,0);
    t.emit({type:'tool-result',toolUseId:'launch',isError:false});
    assert.notEqual(t.state().primary.action,'permission-check');
    assert.equal(t.state().backgroundCount,1);
  }
});
test('Background snapshot disappearance is unknown end, not success',()=>{
  const t=setup();monitor(t);t.emit({type:'bg-tasks-changed',taskIds:[]});
  assert.equal(t.state().monitors.length,0);assert.ok(t.state().notices.some(n=>n.semantic==='monitor-ended-unknown'));
});
test('Monitor shell task is recognized even when its launch result arrived first',()=>{
  const t=setup();t.emit({type:'tool-use-start',id:'m',name:'Monitor'});
  t.emit({type:'tool-result',toolUseId:'m',isError:false,content:'launched'});
  t.emit({type:'bg-task-started',taskId:'t',toolUseId:'m',taskType:'local_bash',runId:'r',description:''});
  assert.equal(t.state().monitors.length,1);
});
test('Background and workflow failure/stop labels survive concurrent Monitor and attention',()=>{
  for(const workflow of [false,true])for(const [status,label] of [['failed','failed'],['killed','stopped'],['completed','completed']]){
    const t=setup();monitor(t);t.emit({type:'permission-request',requestId:'r',toolName:'AskUserQuestion'});
    if(workflow){t.emit({type:'workflow-started',taskId:'w',name:'w',description:''});t.emit({type:'workflow-ended',taskId:'w',status});}
    else{t.emit({type:'bg-task-started',taskId:'b',taskType:'local_bash',description:''});t.emit({type:'bg-task-notification',taskId:'b',status});}
    assert.equal(t.state().primary.action,'ask-question');assert.match(t.state().statusLabel,new RegExp(`${workflow?'Workflow':'Background work'} ${label}.*Watching`));
  }
});
test('Terminal outcomes are distinct finite cues without attention ownership',()=>{
  for(const [extra,semantic] of [[{isError:true},'failed'],[{notRun:true},'not-run'],[{stopped:true},'stopped'],
    [{endReason:{kind:'budget'}},'budget'],[{endReason:{kind:'max-turns'}},'max-turns'],[{endReason:{kind:'early'}},'early'],
    [{endReason:{kind:'unchecked',count:1}},'not-run']]){
    const t=setup();t.emit({type:'result',isError:false,...extra});assert.equal(t.state().primary.semantic,semantic);
    assert.equal(t.state().primary.owner,'notice');assert.equal(t.state().attentionCount,0);assert.equal(t.time(1500).primary.action,'idle');
  }
});
test('Process exit clears permission checking before its terminal notice and stays idle after expiry',()=>{
  for(const [code,action,semantic] of [[1,'blocked','process-failed'],[0,'stopped','process-ended'],[null,'stopped','process-ended-unknown']]){
    const t=setup();t.emit({type:'tool-use-start',id:'checking-tool',name:'Bash'});
    t.emit({type:'permission-check',toolUseId:'checking-tool',checking:true});
    assert.equal(t.state().primary.action,'permission-check');
    t.emit({type:'process-exit',code});
    assert.equal(t.state().primary.action,action);assert.equal(t.state().primary.semantic,semantic);
    assert.equal(t.a.sessions.get('main').checking.size,0);assert.equal(t.a.sessions.get('main').tools.size,0);
    assert.equal(t.time(5000).primary.action,'idle');assert.equal(t.state().statusLabel,'');
  }
});
test('notRun outranks isError and never means dangerous or unsafe',()=>assert.equal(outcomeOf({notRun:true,isError:true}),'not-run'));
test('Reference-player bridge releases a failure hold after its finite notice lease',()=>{
  const t=setup();const p=new PetActivityPlayer(manifest,t.a);t.emit({type:'result',isError:true});p.update(1000);
  assert.equal(p.player.id,'blocked');t.time(1600);p.update(5000);assert.equal(p.player.id,'idle');assert.equal(p.player.cleanup,null);
});
test('Early failed/not-run event tools take reached-stage cancellation, not the success tail',()=>{
  for(const [name,action] of [['EnterWorktree','worktree'],['EnterPlanMode','enter-plan']])for(const disposition of [{isError:true},{isError:false,notRun:true}]){
    const t=setup(),bridge=new PetActivityPlayer(manifest,t.a);t.emit({type:'tool-use-start',id:'operation',name});bridge.update(100);
    const episode=bridge.current.episode;
    const expected=cleanupFor(manifest,action,bridge.player.phaseName,bridge.player.elapsed,'cancel');
    assert.ok(expected);t.emit({type:'tool-result',toolUseId:'operation',content:'',...disposition});bridge.update(0);
    assert.equal(t.a.endings.get(episode),'cancel');assert.deepEqual(bridge.player.cleanup.frames,expected.frames);
  }
});
test('API retry persists until a real progress/result event; warning and extra usage do not block',()=>{
  const t=setup();t.emit({type:'api-retry',attempt:1,maxRetries:4,delayMs:300,status:429});t.time(9000);assert.equal(t.state().primary.action,'retry');
  t.emit({type:'rate-limit',info:{status:'allowed_warning',extraUsage:false}});assert.equal(t.state().primary.action,'retry');
  t.emit({type:'rate-limit',info:{status:'rejected',extraUsage:true}});assert.ok(!t.state().notices.some(n=>n.semantic==='rate-limit-rejected'));
  t.emit({type:'text-delta',text:'ok'});assert.equal(t.state().primary.action,'responding');
  t.emit({type:'rate-limit',info:{status:'rejected',extraUsage:false}});assert.match(t.state().statusLabel,/Rate limit/);
});
test('Tool streaming and message boundaries clear retry as in the Clui host',()=>{
  for(const event of [{type:'tool-use-start',id:'shell',name:'Bash'},
    {type:'tool-use-input-delta',id:'shell',delta:'{}'},{type:'tool-use-stop',id:'shell',input:{}},
    {type:'turn-complete',stopReason:'tool_use'},{type:'context-usage'}]){
    const t=setup();t.emit({type:'tool-use-start',id:'shell',name:'Bash'});
    t.emit({type:'api-retry',attempt:1,maxRetries:3,delayMs:300,status:429});
    assert.equal(t.state().primary.action,'retry');t.emit(event);
    assert.equal(t.a.sessions.get('main').retry,null);assert.equal(t.state().primary.action,'bash');
  }
  const t=setup();t.emit({type:'api-retry',attempt:1,maxRetries:3,delayMs:300,status:429});
  assert.equal(t.emit({type:'tool-use-start',id:'stale',name:'Bash'},{turnId:'old'}),false);
  assert.equal(t.state().primary.action,'retry');
});
test('Compaction failure produces failure semantics instead of success',()=>{
  const t=setup();t.emit({type:'compact-status',state:'running'});assert.equal(t.state().primary.action,'compaction');
  t.emit({type:'compact-status',state:'failed'});assert.equal(t.state().primary.semantic,'compaction-failed');
});
test('Peer/background results cannot release user work unless answersUser says so',()=>{
  const t=setup();t.emit({type:'tool-use-start',id:'b',name:'Bash'});
  t.emit({type:'result',isError:false,fromPeer:true});assert.equal(t.state().primary.action,'bash');
  t.emit({type:'result',isError:false,fromPeer:true,answersUser:true});assert.equal(t.state().primary.action,'success');
});
test('Send now pending keeps foreground busy and never celebrates the cut turn',()=>{
  const t=setup();t.emit({type:'result',isError:false,sendNowPending:true,endReason:{kind:'cut'}});
  assert.equal(t.state().primary.action,'thinking');assert.equal(t.state().notices.length,0);
});
test('Turn and session generation correlation reject stale events',()=>{
  const t=setup();t.a.beginTurn('main','turn2');assert.equal(t.emit({type:'result',isError:false}),false);
  assert.equal(t.state().primary.action,'thinking');t.a.openSession('main',{generation:1});
  assert.equal(t.emit({type:'permission-request',requestId:'p',toolName:'Bash'}),false);
});
test('MCP elicitation retains attention across the initiating tool result',()=>{
  for(const mode of ['url','form']){const t=setup();t.emit({type:'tool-use-start',id:'m',name:'mcp__server__tool'});
    t.emit({type:'elicitation-request',requestId:'r',request:{serverName:'private',message:'private',mode,url:'private'}});
    t.emit({type:'tool-result',toolUseId:'m',isError:false,content:'WAITING'});t.time(9000);
    assert.equal(t.state().primary.action,'ask-question');assert.equal(t.state().primary.semantic,`elicitation-${mode}`);
    assert.equal(t.a.resolveAttention('main','wrong'),false);assert.equal(t.state().attentionCount,1);
    t.a.resolveAttention('main','r');assert.equal(t.state().attentionCount,0);}
});
test('User result clears foreground operations while retaining unresolved attention and Monitor',()=>{
  const t=setup();monitor(t);t.emit({type:'tool-use-start',id:'b',name:'Bash'});
  t.emit({type:'permission-request',requestId:'r',toolName:'AskUserQuestion'});
  t.emit({type:'result',isError:true});assert.equal(t.a.sessions.get('main').tools.size,0);
  assert.equal(t.state().primary.action,'ask-question');assert.equal(t.state().monitors.length,1);
  t.time(2000);assert.equal(t.state().attentionCount,1);
});
test('Foreground Agent launch changes into sustained wait until the actual result',()=>{
  const t=setup();t.emit({type:'tool-use-start',id:'a',name:'Agent'});t.emit({type:'tool-use-stop',id:'a',input:{run_in_background:false}});
  assert.equal(t.state().primary.action,'launch-agent-fg');assert.equal(t.time(2000).primary.action,'wait-mixed');
  t.emit({type:'tool-result',toolUseId:'a',isError:false,content:'done'});assert.equal(t.state().primary.action,'thinking');
});
test('Question, plan, site, login and generic permissions route by request type',()=>{
  for(const [toolName,action] of [['AskUserQuestion','ask-question'],['ExitPlanMode','exit-plan-approval'],['BrowserSite','permission'],['BrowserLogin','login'],['Bash','permission']]){
    const t=setup();t.emit({type:'permission-request',requestId:'r',toolName,input:{}});assert.equal(t.state().primary.action,action);
    t.emit({type:'permission-cancel',requestId:'r'});assert.equal(t.state().attentionCount,0);}
});
test('Related side-session attention has priority; unrelated attention stays outside scope',()=>{
  const t=setup();t.a.openSession('side');t.a.openSession('other');t.a.select('main',['side']);
  t.emit({type:'permission-request',requestId:'x',toolName:'BrowserLogin'},{handleId:'other'});assert.equal(t.state().primary.action,'thinking');
  t.emit({type:'permission-request',requestId:'x',toolName:'AskUserQuestion'},{handleId:'side'});assert.equal(t.state().primary.action,'ask-question');
  assert.equal(t.state().primary.handleId,'side');t.a.resolveAttention('side','x');assert.equal(t.state().primary.action,'thinking');
});
test('Browser requests survive WAITING and resolve only by matching request',()=>{
  const t=setup();t.a.browserEvent({handleId:'main',event:{type:'login-request',requestId:'login',request:{},tab:3}});
  t.emit({type:'tool-use-start',id:'b',name:'mcp__clui-browser__navigate'});t.emit({type:'tool-result',toolUseId:'b',content:'WAITING',isError:false});
  assert.equal(t.state().primary.action,'login');t.a.resolveAttention('main','login');assert.equal(t.state().attentionCount,0);
});
test('Surface replies distinguish shown from prepared/deferred/closed/unavailable',()=>{
  for(const [outcome,action] of [['shown','present'],['prepared','prepare-sheet'],['deferred','prepare-sheet'],['pane-closed','prepare-sheet'],['unavailable','blocked']]){
    const t=setup();assert.equal(t.a.surfaceReply({handleId:'main',turnId:'turn1',requestId:'r',reply:{outcome},artifact:'sheet'}),true);
    assert.equal(t.state().primary.action,action);assert.equal(t.state().primary.semantic,`surface-${outcome}`);
    assert.ok(!t.state().notices.some(n=>n.action==='sheet'));}
});
test('Surface metadata never implies content read/edit; unknown/stale reply rejected',()=>{
  assert.equal(actionForTool('mcp__clui-surface__surface_state'),'surface-inspect');
  assert.equal(actionForTool('mcp__clui-surface__surface_open',{kind:'file'}),'surface-inspect');
  const t=setup();assert.equal(t.a.surfaceReply({handleId:'main',turnId:'old',requestId:'r',reply:{outcome:'shown'}}),false);
  assert.equal(t.a.surfaceReply({handleId:'main',turnId:'turn1',requestId:'r',reply:{outcome:'invented'}}),false);
});
test('Drop evidence rejects duplicates/caps/refusals/dead sessions and false attach booleans',()=>{
  for(const status of ['duplicate','cap','invalid','budget'])assert.equal(acceptedDropReceipt({handleId:'main',dropId:'d',alive:true,inputs:[{kind:'file'}],results:[{status,id:'r1'}]}),null);
  assert.equal(acceptedDropReceipt({handleId:'main',dropId:'d',alive:false,inputs:[{kind:'file'}],results:[{status:'added',id:'r1'}]}),null);
  const t=setup();assert.equal(t.a.acknowledgeInsertion(true),false);assert.equal(t.a.acknowledgeInsertion(null),false);
});
test('Mixed actual insertions acknowledge each accepted kind without sending or duplicating',()=>{
  const receipt=acceptedDropReceipt({handleId:'main',dropId:'d',alive:true,inputs:[{kind:'file'},{kind:'path',target:'folder'},{kind:'file'}],
    results:[{status:'added',id:'r1'},{status:'added',id:'r2'},{status:'duplicate',id:'r3'}],
    attemptedAttachments:[{id:'i1',kind:'image'},{id:'failed',kind:'image'}],beforeAttachments:[],afterAttachments:[{id:'i1',kind:'image'}]});
  assert.deepEqual(receipt.items,[{id:'r1',kind:'file'},{id:'r2',kind:'folder'},{id:'i1',kind:'image'}]);
  const t=setup();assert.equal(t.a.acknowledgeInsertion(receipt),true);assert.equal(t.a.acknowledgeInsertion(receipt),false);
  assert.deepEqual(new Set(t.state().notices.map(n=>n.action)),new Set(['drop-file','drop-image','drop-folder']));
  assert.match(t.state().statusLabel,/Added:/);assert.ok(!JSON.stringify(t.state()).includes('send-message'));
});
test('Late drop remains bound to originating session after selection changes',()=>{
  const t=setup();t.a.openSession('other');t.a.select('other');const r=acceptedDropReceipt({handleId:'main',dropId:'d',alive:true,inputs:[{kind:'file'}],results:[{status:'added',id:'r'}]});
  t.a.acknowledgeInsertion(r);assert.equal(t.state().primary.action,'idle');t.a.select('main');assert.equal(t.state().primary.action,'drop-file');
});
test('Foreground and background agent/output actions remain distinct',()=>{
  assert.equal(actionForTool('Agent',{run_in_background:true}),'launch-agent');assert.equal(actionForTool('Agent',{}),'wait-mixed');
  assert.equal(actionForTool('TaskOutput',{block:false}),'tasks');assert.equal(actionForTool('TaskOutput',{}),'wait-mixed');
  assert.equal(actionForTool('Unrecognized'),'generic-tool');assert.equal(actionForTool('mcp__a__b'),'mcp');
});
test('Current coverage enumerates every DomainEvent variant and every manifest action',()=>{
  const source=readFileSync(new URL('../../src/shared/events.ts',import.meta.url),'utf8').split('export type DomainEvent =')[1].split('export type CliMessage')[0];
  const actual=[...source.matchAll(/type: '([^']+)'/g)].map(m=>m[1]);
  const routing=JSON.parse(readFileSync(new URL('../../src/pet/vendor/upstream/feature-routing-v1.json',import.meta.url)));
  const ignored=JSON.parse(readFileSync(new URL('../../src/pet/lib/feature-routing-clui.json',import.meta.url))).domainEvents;
  assert.deepEqual(actual.filter(t=>!DOMAIN_EVENTS.includes(t)&&ignored[t]?.classification!=='explicit-no-op'),[],'routed or ignored');
  assert.deepEqual(Object.keys(ignored).filter(t=>!actual.includes(t)||DOMAIN_EVENTS.includes(t)),[],'addendum names only unrouted Clui types');
  assert.deepEqual(new Set(Object.keys(routing.domainEvents)),new Set(DOMAIN_EVENTS));
  assert.deepEqual(new Set(Object.keys(routing.actions)),new Set(Object.keys(manifest.actions)));
});
test('Repeated episode updates retain playhead; all12 packages release finite failure and return to Monitor',()=>{
  for(const [avatar,path] of Object.entries(selection.packages)){
    const pack=JSON.parse(readFileSync(resolve(path,'manifest.json')));
    const t=setup(),bridge=new PetActivityPlayer(pack,t.a);monitor(t);t.emit({type:'result',isError:true});
    bridge.update(300);const before=bridge.player.elapsed;bridge.update(100);assert.ok(bridge.player.elapsed>=before,avatar);
    t.time(2000);bridge.update(20000);assert.equal(bridge.player.id,'surface-inspect',avatar);
    assert.equal(bridge.player.phaseName,'hold',avatar);assert.equal(bridge.player.cleanup,null,avatar);
    const r=bridge.player.frame();assert.ok(pack.sources[r.source]&&r.index<pack.sources[r.source].frames,avatar);
  }
});
test('All12 packages sustain finite foreground and background work after the initial cue',()=>{
  for(const [avatar,path] of Object.entries(selection.packages))for(const background of [false,true]){
    const pack=JSON.parse(readFileSync(resolve(path,'manifest.json')));
    const t=setup(),bridge=new PetActivityPlayer(pack,t.a);
    if(background){
      t.emit({type:'bg-task-started',taskId:'task',runId:'run',taskType:'local_bash'});
      t.emit({type:'result',isError:false});t.time(2000);
    }else t.emit({type:'tool-use-start',id:'operation',name:'EnterWorktree'});
    bridge.update(0);const episode=bridge.current.episode;
    assert.equal(bridge.player.id,background?'tasks':'worktree',avatar);
    bridge.update(20000);
    assert.equal(bridge.player.id,'generic-tool',avatar);assert.equal(bridge.player.episode,episode,avatar);
    bridge.update(20000);assert.equal(bridge.player.phaseName,'hold',avatar);
    t.emit({type:'tool-result',toolUseId:'stale-operation',isError:false});bridge.update(100);
    assert.equal(bridge.player.id,'generic-tool',avatar);
    if(background)t.emit({type:'bg-task-notification',taskId:'task',runId:'run',status:'failed'});
    else t.emit({type:'tool-result',toolUseId:'operation',isError:true});
    bridge.update(0);assert.ok(bridge.player.cleanup,avatar);assert.equal(bridge.player.pending.id,'blocked',avatar);
    bridge.update(20000);assert.equal(bridge.player.id,'blocked',avatar);
    t.time(4000);bridge.update(20000);assert.equal(bridge.player.id,background?'idle':'thinking',avatar);
  }
});
test('Sustained fallback never replaces attention, pending cleanup, or a terminal notice',()=>{
  const t=setup(),bridge=new PetActivityPlayer(manifest,t.a);
  t.emit({type:'tool-use-start',id:'shell',name:'Bash'});bridge.update(20000);
  t.emit({type:'tool-use-start',id:'operation',name:'EnterWorktree'});bridge.update(0);
  assert.equal(bridge.player.id,'bash');assert.equal(bridge.player.pending.id,'worktree');
  bridge.update(0);assert.equal(bridge.player.pending.id,'worktree');
  t.emit({type:'permission-request',requestId:'question',toolName:'AskUserQuestion'});bridge.update(20000);
  assert.equal(bridge.player.id,'ask-question');
  t.emit({type:'tool-result',toolUseId:'operation',isError:false});bridge.update(0);
  t.a.resolveAttention('main','question');bridge.update(20000);assert.equal(bridge.player.id,'bash');
  t.emit({type:'tool-result',toolUseId:'shell',isError:false});t.emit({type:'result',isError:false});bridge.update(20000);
  assert.equal(bridge.current.owner,'notice');assert.equal(bridge.player.id,'idle');
  bridge.update(0);assert.equal(bridge.player.id,'idle');
});
test('Attention can interrupt sustained fallback without completing its owner',()=>{
  const t=setup(),bridge=new PetActivityPlayer(manifest,t.a);
  t.emit({type:'tool-use-start',id:'operation',name:'EnterWorktree'});bridge.update(20000);bridge.update(20000);
  assert.equal(bridge.player.id,'generic-tool');const episode=bridge.current.episode;
  t.emit({type:'permission-request',requestId:'question',toolName:'AskUserQuestion'});bridge.update(20000);
  assert.equal(bridge.player.id,'ask-question');assert.ok(!t.a.endings.has(episode));
  t.a.resolveAttention('main','question');bridge.update(0);
  assert.equal(bridge.player.pending.id,'worktree');assert.equal(bridge.player.pending.episode,episode);
  bridge.update(20000);assert.equal(bridge.player.id,'generic-tool');assert.equal(bridge.player.episode,episode);
  t.emit({type:'tool-result',toolUseId:'operation',isError:false});bridge.update(20000);
  assert.equal(bridge.player.id,'thinking');assert.equal(t.a.endings.get(episode),'complete');
});
test('Reduced motion follows the sustained presentation while retaining original activity semantics',()=>{
  const stills=JSON.parse(readFileSync(resolve(registry.reducedMotion.path)));
  for(const [avatar,path] of Object.entries(selection.packages)){
    const pack=JSON.parse(readFileSync(resolve(path,'manifest.json')));
    const t=setup(),bridge=new PetActivityPlayer(pack,t.a);
    t.emit({type:'tool-use-start',id:'operation',name:'EnterWorktree'});const view=bridge.update(20000);
    assert.equal(view.primary.action,'worktree',avatar);
    assert.equal(bridge.player.id,'generic-tool',avatar);
    assert.deepEqual(reducedMotionFrame(bridge.player,stills.avatars[avatar]),stills.avatars[avatar].actions['generic-tool'].frame,avatar);
  }
});
test('Priority attention cleans up props and an ongoing tool returns through fresh setup',()=>{
  const t=setup(),bridge=new PetActivityPlayer(manifest,t.a);t.emit({type:'tool-use-start',id:'bash1',name:'Bash'});bridge.update(20000);
  assert.equal(bridge.player.phaseName,'hold');const toolEpisode=bridge.current.episode;
  const teardown=cleanupFor(manifest,'bash',bridge.player.phaseName,bridge.player.elapsed,'interrupt');
  t.emit({type:'permission-request',requestId:'question',toolName:'AskUserQuestion'});bridge.update(0);
  assert.deepEqual(bridge.player.cleanup.frames,teardown.frames);
  assert.ok(t.a.sessions.get('main').tools.has('bash1'));assert.ok(!t.a.endings.has(toolEpisode));
  bridge.update(20000);assert.equal(bridge.player.id,'ask-question');assert.equal(bridge.player.phaseName,'hold');
  const attentionCleanup=cleanupFor(manifest,'ask-question',bridge.player.phaseName,bridge.player.elapsed,'complete');
  t.a.resolveAttention('main','question');bridge.update(0);
  assert.deepEqual(bridge.player.cleanup.frames,attentionCleanup.frames);
  const cleanupDuration=bridge.player.cleanup.durationsMs.reduce((a,b)=>a+b,0);bridge.update(cleanupDuration);
  assert.equal(bridge.player.id,'bash');assert.equal(bridge.player.episode,toolEpisode);
  assert.equal(bridge.player.phaseName,'entry');assert.equal(bridge.player.elapsed,0);
  assert.deepEqual(bridge.player.frame(),manifest.actions.bash.phases.entry.frames[0]);
  assert.ok(!t.a.endings.has(toolEpisode));
});
test('A tool result during attention prevents its old operation from resuming',()=>{
  for(const reachAttentionHold of [false,true]){
    const t=setup(),bridge=new PetActivityPlayer(manifest,t.a);t.emit({type:'tool-use-start',id:'bash1',name:'Bash'});bridge.update(20000);
    t.emit({type:'permission-request',requestId:'question',toolName:'AskUserQuestion'});bridge.update(0);
    if(reachAttentionHold)bridge.update(20000);
    t.emit({type:'tool-result',toolUseId:'bash1',isError:false,content:'done'});bridge.update(0);
    assert.equal(t.state().attentionCount,1);assert.ok(!t.a.sessions.get('main').tools.has('bash1'));
    t.a.resolveAttention('main','question');bridge.update(20000);
    assert.equal(bridge.player.id,'thinking');assert.notEqual(bridge.current.action,'bash');
    assert.ok(!bridge.player.pending||bridge.player.pending.id!=='bash');
  }
});
test('Finite notices clear their visible and accessibility status label after expiry',()=>{
  const t=setup();t.emit({type:'result',isError:true});assert.equal(t.state().statusLabel,'Failed');
  assert.equal(t.time(1500).statusLabel,'');
});
test('Replay event IDs do not duplicate monitor wakes and dedupe memory stays bounded',()=>{
  const t=setup();monitor(t);const event={type:'result',fromTaskNotification:true,isError:false};
  assert.equal(t.emit(event,{eventId:1000}),true);assert.equal(t.emit(event,{eventId:1000}),false);assert.equal(t.state().monitors[0].wakes,1);
  for(let i=0;i<700;i++)t.emit({type:'thinking-tokens',estimated:i});assert.ok(t.a.sessions.get('main').seen.size<=512);
});
