const duration = phase => phase.durationsMs.reduce((a,b)=>a+b,0);
export function phaseIndex(phase, elapsed) {
  let time = phase.playback === 'loop' ? elapsed % duration(phase) : elapsed;
  let index = 0;
  while (index < phase.frames.length-1 && time >= phase.durationsMs[index]) time -= phase.durationsMs[index++];
  return index;
}
const once = (frames, durationsMs) => ({frames,durationsMs,playback:'once'});
const isReceipt = id => ['drop-file','drop-image','drop-folder'].includes(id);

export function cleanupFor(manifest, id, phaseName, elapsed, reason) {
  const action = manifest.actions[id];
  const phase = action.phases[phaseName];
  const index = phaseIndex(phase,elapsed);
  const current = phase.frames[index];
  if (phaseName === 'exit') return once(phase.frames.slice(index),phase.durationsMs.slice(index));
  const policy = manifest.reviewTransitionPolicy?.[id];
  const interruptionPaths = policy?.interruptionPaths;
  if (interruptionPaths) {
    if (reason === 'complete' && action.kind === 'event') {
      const frames = phase.frames.slice(index);
      const durations = phase.durationsMs.slice(index);
      if (phaseName === 'entry') {
        frames.push(...action.phases.sample.frames);
        durations.push(...action.phases.sample.durationsMs);
      }
      return once(frames, durations);
    }
    const frames = interruptionPaths[phaseName][index];
    const frameMs = manifest.reviewTransitionPolicy[id].cleanupFrameMs ?? 80;
    const durations = policy.interruptionDurationsMs?.[reason]?.[phaseName]?.[index];
    if (durations && (!Array.isArray(durations) || durations.length !== frames.length ||
        durations.some(ms => !Number.isInteger(ms) || ms < 20 || ms % 10 !== 0))) {
      throw new RangeError('Invalid interruption durations');
    }
    return once(frames, durations ? durations.slice() : frames.map(() => frameMs));
  }
  if (isReceipt(id)) {
    if (phaseName === 'entry') {
      if (reason === 'complete') {
        const tail=phase.frames.slice(index);
        const sample=action.phases.sample;
        return once([...tail,...sample.frames],[...tail.map(()=>60),...sample.durationsMs]);
      }
      const frames=phase.frames.slice(0,index+1).reverse();
      return once(frames,frames.map(()=>80));
    }
    const frames=phase.frames.slice(index);
    return once(frames,frames.map(()=>80));
  }
  if (['browser','drop-hover','read-document','read-book','read-scroll','write-edit','tool-search','generic-tool'].includes(id) || manifest.reviewTransitionPolicy?.[id]?.reversibleSetup) {
    if (phaseName === 'entry') {
      const frames = phase.frames.slice(0,index+1).reverse();
      return once(frames,frames.map(()=>80));
    }
    const exit = action.phases.exit;
    return once([current,...exit.frames.slice(1)],exit.durationsMs.slice());
  }
  if (id === 'compaction') {
    const exit = action.phases.exit;
    if (phaseName === 'entry') {
      const glowing = current.source === 'compaction' && current.index === 5;
      if (reason !== 'complete' && !glowing) {
        const frames = phase.frames.slice(0,index+1).reverse();
        return once(frames,frames.map(()=>80));
      }
      if (reason === 'complete') {
        const tail = phase.frames.slice(index);
        return once([...tail,...exit.frames],[...tail.map(()=>60),...exit.durationsMs]);
      }
    }
    return once([current,...exit.frames],reason === 'complete' ? [60,...exit.durationsMs] : [60,...exit.frames.map(()=>80)]);
  }
  if (id === 'hatch') {
    const frames = phase.frames.slice(index);
    return once(frames,frames.map(()=>80));
  }
  if (id === 'picked-up' && reason === 'interrupt') return action.phases.exit;
  return null;
}

export class TransitionPlayer {
  constructor(manifest) {
    this.manifest=manifest;
    this.serial=0;
    this.activate('idle',++this.serial);
  }
  activate(id,episode) {
    this.id=id; this.episode=episode; this.elapsed=0; this.cleanup=null; this.pending=null;
    this.dismissed=false; this.dismissOnCompletion=false;
    this.phaseName=this.manifest.actions[id].phases.entry?'entry':'sample';
  }
  phase() {return this.cleanup || this.manifest.actions[this.id].phases[this.phaseName];}
  frame() {
    if(this.dismissed)return this.manifest.reviewTransitionPolicy.dismiss.terminalFrame;
    const p=this.phase();return p.frames[phaseIndex(p,this.elapsed)];
  }
  start(id,episode=++this.serial) {
    if (!this.manifest.actions[id]) throw new Error(`Unknown action ${id}`);
    if (this.id===id && this.episode===episode) return;
    this.dismissOnCompletion=false;
    if (isReceipt(id) && this.id==='drop-hover' && !this.cleanup && ['entry','hold'].includes(this.phaseName)) {
      const phaseName=this.phaseName,elapsed=this.elapsed;
      this.activate(id,episode);
      if (phaseName==='hold') this.phaseName='sample';
      else this.elapsed=elapsed;
      return;
    }
    const pending={id,episode};
    if (this.cleanup) {this.pending=pending;return;}
    const cleanup=cleanupFor(this.manifest,this.id,this.phaseName,this.elapsed,'interrupt');
    if (cleanup) {this.cleanup=cleanup;this.pending=pending;this.elapsed=0;return;}
    this.activate(id,episode);
  }
  acknowledgeDrop(id,hoverEpisode,receiptEpisode=++this.serial) {
    if (!isReceipt(id) || !this.manifest.actions[id]) return false;
    if (this.cleanup && this.pending?.id==='drop-hover' && this.pending.episode===hoverEpisode) {
      this.pending={id,episode:receiptEpisode};
      return true;
    }
    if (this.id!=='drop-hover' ||
        this.episode!==hoverEpisode || this.cleanup || !['entry','hold'].includes(this.phaseName)) return false;
    this.start(id,receiptEpisode);
    return true;
  }
  finish(reason,episode=this.episode) {
    if (this.pending && episode===this.pending.episode) {
      const action=this.manifest.actions[this.pending.id];
      this.pending={id:reason==='cancel'?action.onCancel:'idle',episode:++this.serial};
      return;
    }
    if (episode!==this.episode || this.cleanup || this.id==='idle' || this.id==='stopped') return;
    const action=this.manifest.actions[this.id];
    const target=reason==='cancel'?action.onCancel:'idle';
    const cleanup=cleanupFor(this.manifest,this.id,this.phaseName,this.elapsed,reason);
    if (cleanup) {
      this.dismissOnCompletion=this.id==='dismiss' && reason==='complete';
      this.cleanup=cleanup;this.pending={id:target,episode:++this.serial};this.elapsed=0;
    } else if (reason==='complete' && action.phases.exit) {this.phaseName='exit';this.elapsed=0;}
    else this.activate(target,++this.serial);
  }
  advance(ms) {
    this.elapsed+=Math.max(0,ms);
    while (this.phase().playback==='once' && this.elapsed>=duration(this.phase())) {
      const extra=this.elapsed-duration(this.phase());
      const dismissed=this.id==='dismiss' && (this.cleanup?this.dismissOnCompletion:this.phaseName==='sample');
      if (this.cleanup) {const next=this.pending;this.activate(next.id,next.episode);}
      else if (this.phaseName==='entry' && this.manifest.actions[this.id].phases.hold) this.phaseName='hold';
      else if (this.phaseName==='entry' && this.manifest.actions[this.id].phases.sample) this.phaseName='sample';
      else this.activate('idle',++this.serial);
      if(dismissed && this.id==='idle')this.dismissed=true;
      this.elapsed=extra;
    }
  }
}
