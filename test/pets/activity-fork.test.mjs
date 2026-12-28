// Boundary: src/pet/lib/activity.mjs, the behaviour it adds to the upstream adapter (its divergence note).
import test from 'node:test';
import assert from 'node:assert/strict';
import {PetActivityAdapter} from '../../src/pet/lib/activity.mjs';

function setup(handles=['main']) {
  const clock={t:0},a=new PetActivityAdapter({now:()=>clock.t});let seq=0;
  for(const h of handles)a.openSession(h);
  const emit=(event,{handleId='main',turnId=a.sessions.get(handleId).turnId,eventId=++seq}={})=>
    a.ingest({handleId,turnId,eventId,event});
  return {a,clock,emit,skip:n=>{seq+=n;},next:()=>++seq};
}
// Task episodes end in the adapter's own serial, so two adapters agree on everything but that number.
const canon=snap=>JSON.parse(JSON.stringify(snap).replace(/\/(background\/[^/"]+|cue)\/\d+"/g,'/$1/#"'));
const restored=(from,handles=['main'],clock={t:from.clock.t})=>{
  const b=new PetActivityAdapter({now:()=>clock.t});
  for(const h of handles)b.restore(h,from.a.exportState(h),{mode:'init'});
  b.select(handles[0],handles.slice(1));
  return b;
};

function busySession() {
  const t=setup();t.a.beginTurn('main','u1');
  t.emit({type:'tool-use-start',id:'b1',name:'Bash'});
  t.emit({type:'tool-use-start',id:'ag',name:'Agent'});t.emit({type:'tool-use-stop',id:'ag',input:{run_in_background:true}});
  t.emit({type:'tool-use-start',id:'m1',name:'Monitor'});
  t.emit({type:'bg-task-started',taskId:'mon',toolUseId:'m1',taskType:'monitor_ws',runId:'r1'});
  t.emit({type:'result',isError:false,fromTaskNotification:true});
  t.emit({type:'bg-task-started',taskId:'old',taskType:'local_bash',runId:'r1'});
  t.emit({type:'bg-task-notification',taskId:'old',runId:'r1',status:'completed'});
  t.emit({type:'workflow-started',taskId:'wf',name:'w',description:''});
  t.emit({type:'task-list',tasks:[{id:'1',status:'pending'}]});
  t.emit({type:'permission-check',toolUseId:'b1',checking:true});
  t.emit({type:'permission-request',requestId:'p',toolName:'Bash',toolUseId:'b1'});
  t.emit({type:'elicitation-request',requestId:'el',request:{mode:'url'}});
  t.a.browserEvent({handleId:'main',event:{type:'site-request',requestId:'site',tab:2},eventId:t.next()});
  t.a.browserEvent({handleId:'main',event:{type:'login-request',requestId:'login',tab:3},eventId:t.next()});
  t.emit({type:'api-retry',attempt:1,maxRetries:3,delayMs:300,status:529});
  t.emit({type:'compact-status',state:'running'});
  t.emit({type:'text-delta',text:'x'});
  t.emit({type:'api-retry',attempt:2,maxRetries:3,delayMs:300,status:529});
  t.clock.t=5000;t.a.snapshot();
  return t;
}

test('exportState round-trips through restore and both continue alike',()=>{
  const live=busySession(),b=restored(live);
  assert.deepEqual(b.exportState('main'),live.a.exportState('main'));
  assert.deepEqual(canon(b.snapshot()),canon(live.a.snapshot()));
  const state=live.a.exportState('main');
  assert.deepEqual(state.requests.map(r=>r.kind),['permission','elicitation','browser-site','browser-login']);
  assert.deepEqual(state.requests.map(r=>[r.toolUseId,r.mode,r.tab]),[['b1',undefined,undefined],[undefined,'url',undefined],[undefined,undefined,2],[undefined,undefined,3]]);
  assert.deepEqual(state.background.find(x=>x.taskId==='wf').seenRunIds,[]);
  assert.equal(state.turn.stream,'responding');
  for(const event of [
    {type:'bg-task-started',taskId:'old',taskType:'local_bash',runId:'r1'},
    {type:'permission-cancel',requestId:'p'},
    {type:'task-list',tasks:[{id:'1',status:'pending'}]},
    {type:'tool-use-start',id:'b1',name:'Bash'},
    {type:'tool-result',toolUseId:'ag',isError:true},
    {type:'bg-task-notification',taskId:'mon',runId:'r1',status:'killed'},
    {type:'result',isError:false}
  ]){
    const eventId=live.next(),turnId='u1';
    assert.equal(b.ingest({handleId:'main',turnId,eventId,event}),live.a.ingest({handleId:'main',turnId,eventId,event}),event.type);
    assert.deepEqual(canon(b.snapshot()),canon(live.a.snapshot()),event.type);
  }
  assert.equal(b.sessions.get('main').background.get('old').status,'completed');
});

test('resync keeps tombstones, seen ids, the drawn task episode and the notices showing',()=>{
  const t=setup();t.a.beginTurn('main','u1');
  t.emit({type:'bg-task-started',taskId:'old',taskType:'local_bash',runId:'r1'});
  t.emit({type:'bg-task-notification',taskId:'old',runId:'r1',status:'completed'});
  t.emit({type:'bg-task-started',taskId:'run',taskType:'local_bash',runId:'r1'});
  const drawn=t.a.sessions.get('main').background.get('run').episode,notice=t.a.snapshot().primary.episode;
  const lossy={...t.a.exportState('main')};lossy.background=lossy.background.filter(x=>x.taskId!=='old');

  t.a.restore('main',lossy,{mode:'resync'});
  assert.equal(t.a.sessions.get('main').background.get('run').episode,drawn);
  assert.equal(t.a.snapshot().primary.episode,notice);
  t.emit({type:'bg-task-started',taskId:'old',taskType:'local_bash',runId:'r1'});
  assert.equal(t.a.snapshot().backgroundCount,1);

  const fresh=new PetActivityAdapter({now:()=>0});fresh.restore('main',lossy,{mode:'init'});
  fresh.ingest({handleId:'main',turnId:'u1',eventId:99,event:{type:'bg-task-started',taskId:'old',taskType:'local_bash',runId:'r1'}});
  assert.equal(fresh.snapshot().backgroundCount,2);

  assert.throws(()=>t.a.restore('main',{...lossy,generation:1},{mode:'resync'}));
  assert.throws(()=>fresh.restore('side',lossy,{mode:'resync'}));
});

test('retireTurn ends only the last dispatch, never cues and is idempotent',()=>{
  const t=setup();t.a.beginTurn('main','u1');t.emit({type:'tool-use-start',id:'b',name:'Bash'});
  t.a.beginTurn('main','u2');t.emit({type:'tool-use-start',id:'c',name:'Bash'});
  assert.equal(t.a.retireTurn('main','u2'),true);
  assert.equal(t.a.sessions.get('main').turnId,'u1');assert.equal(t.a.snapshot().primary.action,'bash');
  t.a.beginTurn('main','u3');assert.equal(t.a.retireTurn('main','u1'),true);
  assert.equal(t.a.sessions.get('main').turnId,'u3');
  t.emit({type:'tool-use-start',id:'d',name:'Bash'});const episode=t.a.sessions.get('main').tools.get('d').episode;
  assert.equal(t.a.retireTurn('main','u3'),true);
  assert.equal(t.a.endings.get(episode),'cancel');
  assert.equal(t.a.snapshot().primary.action,'idle');assert.equal(t.a.snapshot().notices.length,0);
  assert.equal(t.a.retireTurn('main','u3'),false);assert.equal(t.a.retireTurn('nobody','u3'),false);
  assert.equal(t.a.sessions.get('main').turnId,'u3');
});

test('A retire applied before its result leaves exactly one outcome cue',()=>{
  const t=setup();t.a.beginTurn('main','u1');t.a.retireTurn('main','u1');
  t.emit({type:'result',isError:false});
  assert.deepEqual(t.a.snapshot().notices.map(n=>n.semantic),['success']);
});

test('reopenTurn: unknown and open uuids are no-ops, another open dispatch keeps the turn, none open takes it',()=>{
  const t=setup();t.a.beginTurn('main','u1');
  assert.equal(t.a.reopenTurn('main','stranger'),false);assert.equal(t.a.reopenTurn('main','u1'),false);
  assert.deepEqual(t.a.sessions.get('main').open,['u1']);

  t.a.beginTurn('main','u2');t.a.retireTurn('main','u1');t.emit({type:'tool-use-start',id:'b',name:'Bash'});
  assert.equal(t.a.reopenTurn('main','u1'),true);
  const s=t.a.sessions.get('main');
  assert.deepEqual(s.open,['u2','u1']);assert.equal(s.turnId,'u2');assert.ok(s.tools.has('b'));assert.equal(s.busy,true);

  t.a.retireTurn('main','u2');t.a.retireTurn('main','u1');assert.equal(s.busy,false);
  t.emit({type:'tool-use-start',id:'wake',name:'Bash'});
  assert.equal(t.a.reopenTurn('main','u1'),true);
  assert.deepEqual(s.open,['u1']);assert.equal(s.turnId,'u1');assert.equal(s.busy,true);assert.equal(s.tools.size,0);
});

test('known keeps the newest 512 uuids',()=>{
  const t=setup();
  for(let i=0;i<600;i++){t.a.beginTurn('main',`u${i}`);t.a.retireTurn('main',`u${i}`);}
  const s=t.a.sessions.get('main');
  assert.equal(s.known.size,512);assert.equal(s.known.has('u87'),false);assert.equal(s.known.has('u88'),true);
  assert.equal(t.a.reopenTurn('main','u0'),false);assert.equal(t.a.reopenTurn('main','u599'),true);
  assert.equal(t.a.exportState('main').known.length,512);
});

test('A quiet result skips only the outcome cue',()=>{
  const t=setup();t.a.beginTurn('main','u1');t.emit({type:'tool-use-start',id:'b',name:'Bash'});
  t.emit({type:'result',isError:false,quiet:true});
  assert.equal(t.a.sessions.get('main').tools.size,0);assert.equal(t.a.snapshot().primary.action,'idle');
  assert.equal(t.a.snapshot().notices.length,0);

  const local=setup();local.a.beginTurn('main','u1');
  local.emit({type:'result',isError:false,quiet:true,localCommand:true});
  assert.equal(local.a.snapshot().primary.action,'thinking');
  local.a.retireTurn('main','u1');
  assert.equal(local.a.snapshot().primary.action,'idle');assert.equal(local.a.snapshot().notices.length,0);
});

test('A side restored mid-pin orders its older request before one the pet already holds',()=>{
  const shadow=setup(['side']);shadow.skip(3);
  shadow.emit({type:'permission-request',requestId:'side-ask',toolName:'AskUserQuestion'},{handleId:'side'});
  assert.equal(shadow.a.exportState('side').requests[0].seq,4);

  const pet=new PetActivityAdapter({now:()=>0});pet.openSession('main');
  pet.ingest({handleId:'main',eventId:5,event:{type:'permission-request',requestId:'main-ask',toolName:'Bash'}});
  pet.restore('side',shadow.a.exportState('side'),{mode:'init'});pet.select('main',['side']);
  assert.equal(pet.snapshot().primary.handleId,'side');

  const reference=new PetActivityAdapter({now:()=>0});reference.openSession('main');reference.openSession('side');
  reference.select('main',['side']);
  reference.ingest({handleId:'side',eventId:4,event:{type:'permission-request',requestId:'side-ask',toolName:'AskUserQuestion'}});
  reference.ingest({handleId:'main',eventId:5,event:{type:'permission-request',requestId:'main-ask',toolName:'Bash'}});
  assert.deepEqual(pet.snapshot(),reference.snapshot());
});

test('A cue never ties with the next event: the newer retry beats the launch cue, live and across a resync',()=>{
  const t=setup();t.a.beginTurn('main','u1');
  t.emit({type:'tool-use-start',id:'ag',name:'Agent'});t.emit({type:'tool-use-stop',id:'ag',input:{}});
  assert.equal(t.a.snapshot().primary.action,'launch-agent-fg');
  t.emit({type:'api-retry',attempt:1,maxRetries:3,delayMs:300,status:529});
  assert.equal(t.a.snapshot().primary.action,'retry');
  t.a.restore('main',t.a.exportState('main'),{mode:'resync'});
  assert.equal(t.a.snapshot().primary.action,'retry','the kept cue against the restored retry');
});

test('ingest prunes expired pulses without a snapshot',()=>{
  const t=setup();t.a.beginTurn('main','u1');t.emit({type:'result',isError:true});
  const s=t.a.sessions.get('main'),[pulse]=s.pulses.values();
  t.clock.t=1399;t.emit({type:'context-usage'});assert.equal(s.pulses.size,1);
  t.clock.t=1400;t.emit({type:'context-usage'});
  assert.equal(s.pulses.size,0);assert.equal(t.a.endings.get(pulse.episode),'complete');
});

test('revokeMonitorStop makes a later kill read as ended, not stopped',()=>{
  const t=setup();t.a.beginTurn('main','u1');
  t.emit({type:'bg-task-started',taskId:'mon',taskType:'monitor_ws',runId:'r1'});
  assert.equal(t.a.monitorStoppedByUser('main','mon'),true);assert.equal(t.a.revokeMonitorStop('main','mon'),true);
  assert.equal(t.a.revokeMonitorStop('main','nope'),false);assert.equal(t.a.revokeMonitorStop('main','mon',{generation:1}),false);
  t.emit({type:'bg-task-notification',taskId:'mon',runId:'r1',status:'killed'});
  assert.deepEqual(t.a.snapshot().notices.map(n=>n.semantic),['monitor-ended']);
});

test('eventId is the integer seq: browser events dedupe on it and anything else throws',()=>{
  const t=setup();const event={type:'site-request',requestId:'site',tab:1};
  assert.equal(t.a.browserEvent({handleId:'main',event,eventId:7}),true);
  assert.equal(t.a.browserEvent({handleId:'main',event,eventId:7}),false);
  assert.equal(t.a.exportState('main').requests[0].seq,7);
  assert.throws(()=>t.a.browserEvent({handleId:'main',event,eventId:'e8'}),TypeError);
  assert.throws(()=>t.emit({type:'context-usage'},{eventId:0}),TypeError);
});

test("a tool's outcome cues tool-*, apart from the turn's, with upstream's pose",()=>{
  for(const [extra,semantic,action] of [[{isError:true},'tool-failed','blocked'],[{isError:false,stopped:true},'tool-stopped','stopped'],
    [{isError:true,notRun:'unchecked'},'tool-not-run','blocked']]){
    const t=setup();t.a.beginTurn('main','u1');
    t.emit({type:'tool-use-start',id:'g',name:'Grep'});t.emit({type:'tool-result',toolUseId:'g',...extra});
    assert.deepEqual(t.a.snapshot().notices.map(n=>[n.semantic,n.action]),[[semantic,action]],semantic);
  }
  const t=setup();t.a.beginTurn('main','u1');t.emit({type:'result',isError:true});
  assert.deepEqual(t.a.snapshot().notices.map(n=>n.semantic),['failed'],"the turn's own outcome keeps its semantic");
});
