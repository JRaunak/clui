import assert from 'node:assert/strict';
import {sourcePlacement,drawRosterFrame,decodedSourceBytes,spawnPlacement,stageOriginForGround,validateStillMap,reducedMotionFrame} from './roster-renderer-v1.mjs';

assert.deepEqual(sourcePlacement({cell:[256,256]},112),{x:56,y:56,width:112,height:112,canvasSize:224});
assert.deepEqual(sourcePlacement({cell:[512,512]},112),{x:0,y:0,width:224,height:224,canvasSize:224});
assert.equal(sourcePlacement({cell:[512,512]},84).canvasSize,168);
assert.equal(sourcePlacement({cell:[512,512]},140).canvasSize,280);
assert.equal(decodedSourceBytes({cell:[512,512],frames:6}),6291456);
assert.equal(decodedSourceBytes({cell:[256,256],frames:6}),1572864);
for(const size of [84,112,140])for(const soleY of [374,371,364,365,356,361,372]){
  const p=stageOriginForGround({centerX:500,floorY:600},soleY,size);
  assert.equal(p.y+soleY*size/256,600);
  assert.equal(p.x+p.width/2,500);
}
assert.equal(stageOriginForGround({centerX:500,floorY:600},356).y-stageOriginForGround({centerX:500,floorY:600},374).y,7.875);
assert.throws(()=>stageOriginForGround({centerX:0,floorY:0},513),/Invalid/);
const calls=[];
const ctx={canvas:{width:448,height:448},setTransform:(...args)=>calls.push(['transform',...args]),clearRect:(...args)=>calls.push(['clear',...args]),drawImage:(...args)=>calls.push(['draw',...args])};
drawRosterFrame(ctx,'image',{cell:[256,256],frames:6},3,112,2);
assert.deepEqual(calls,[['transform',1,0,0,1,0,0],['clear',0,0,448,448],['transform',2,0,0,2,0,0],['draw','image',768,0,256,256,56,56,112,112]]);
assert.equal(ctx.imageSmoothingEnabled,false);
assert.deepEqual(spawnPlacement({nominalSizeBase:256,size:[32,24],tokenHotspot:[16,12],sceneHotspot:[256,400],sceneCell:[512,512],action:'hatch'},[100,200],128),{
  token:{x:92,y:194,width:16,height:12},scene:{x:-28,y:0,width:256,height:256},action:'hatch'});
assert.throws(()=>sourcePlacement({cell:[512,512]},0),/Invalid/);
const manifest={actions:{idle:{}},sources:{idle:{frames:1}},reviewTransitionPolicy:{dismiss:{terminalFrame:{source:'empty',index:0}}}};
const entry={manifestSha256:'abc',visuallyVerified:true,actions:{idle:{frame:{source:'idle',index:0}}}};
assert.equal(validateStillMap(manifest,entry,'abc','visually-reviewed'),true);
assert.throws(()=>validateStillMap(manifest,entry,'other','visually-reviewed'),/mismatch/);
assert.throws(()=>validateStillMap(manifest,{manifestSha256:'abc',visuallyVerified:true,actions:{}},'abc','visually-reviewed'),/Incomplete/);
assert.throws(()=>validateStillMap(manifest,{...entry,visuallyVerified:false},'abc','visually-reviewed'),/not visually reviewed/);
assert.throws(()=>validateStillMap(manifest,entry,'abc','pending-visual-review'),/not visually reviewed/);
assert.deepEqual(reducedMotionFrame({id:'idle',manifest,dismissed:false},entry),{source:'idle',index:0});
assert.deepEqual(reducedMotionFrame({id:'idle',manifest,dismissed:true},entry),{source:'empty',index:0});
console.log('PASS: mixed-cell geometry, DPR, alpha clearing, source rectangles, decoded bytes, token hotspots, measured floor placement and reviewed reduced-motion contracts.');
