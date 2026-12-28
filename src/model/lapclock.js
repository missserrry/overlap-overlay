// Local observed lap/sector timing. Never join native deltas to an unrelated lap.
const { trackLengthM } = require('./common');
const { LapTimingLog } = require('./laptiminglog');
const { sectorBounds, indexOf, advance, crossings, validPct, lapNumber } = require('./sector-timing');
const MODES = ['best','last','optimal','session'];
const LOCAL = ['best','last','optimal'];
const MAX_TRACE_POINTS = 32768; // per full observed lap; long stationary periods coalesce
const EPS = 1e-10;
const finite = x => Number.isFinite(x) ? x : null;
const positive = x => Number.isFinite(x) && x>0 ? x : null;
const knownBool = x => x===true || x===false || x===0 || x===1;
const trueBool = x => x===true || x===1;
const diff = (xs,ref) => xs.map((x,i) => Number.isFinite(x)&&Number.isFinite(ref?.[i])?x-ref[i]:null);
const nulls = n => Array(n).fill(null);
const modes = v => Object.fromEntries(MODES.map(m=>[m,v]));
const idle = () => ({active:false,sectors:0,sectorAvailable:false});
const own = (v,k,fallback) => Object.hasOwn(v,k)?v[k]:fallback;
function sessionDelta(v) {
  return trueBool(v.LapDeltaToSessionBestLap_OK)?finite(v.LapDeltaToSessionBestLap):null;
}
function sdkBase(v) {
  const best=positive(v.LapBestLapTime), lap=lapNumber(v.LapBestLap);
  return best!=null&&lap!=null ? JSON.stringify([best,lap]) : null;
}
function flagsOf(race) {
  const v=race.vars||{}, r=race.ref;
  const surface=own(v,'PlayerTrackSurface',v.CarIdxTrackSurface?.[r.carIdx]??r.trackSurface);
  const pit=own(v,'OnPitRoad',r.pitKnown===false?null:r.onPitRoad);
  const inc=lapNumber(v.PlayerCarMyIncidentCount);
  const tow=positive(v.PlayerCarTowTime);
  const f={pit:trueBool(pit)||surface===1||surface===2,off:surface===0,
    out:!!r.isOutLap,tow:!!tow,reverse:Number.isFinite(v.Gear)&&v.Gear<0,
    known: trueBool(v.IsOnTrack)&&Number.isInteger(surface)&&surface>=0&&surface<=3&&knownBool(pit)&&inc!=null,
    inc};
  f.dirty=f.pit||f.off||f.out||f.tow||f.reverse;
  return f;
}
const quality=f=>f.dirty?'dirty':f.known?'clean':'unknown';
function mergeQuality(a,b) {return a==='dirty'||b==='dirty'?'dirty':a==='unknown'||b==='unknown'||a==='unmeasured'||b==='unmeasured'?'unknown':'clean';}
// A knot stores arrival and departure at a distance. Waiting at the same p
// is represented by two times in that knot, not thousands of duplicate points.
function addKnot(trace,p,t) {
  const last=trace.at(-1);
  if(last&&Math.abs(last[0]-p)<=EPS){last[2]=Math.max(last[2],t);return false;}
  if(last&&p<last[0])return false;
  trace.push([p,t,t]);return true;
}
function elapsedAt(trace,p) {
  if(!Array.isArray(trace)||!trace.length||!Number.isFinite(p)||p<trace[0][0]-EPS||p>trace.at(-1)[0]+EPS)return null;
  let lo=0,hi=trace.length-1;
  while(lo<hi){const mid=(lo+hi)>>1;if(trace[mid][0]<p-EPS)lo=mid+1;else hi=mid;}
  const b=trace[lo];
  if(Math.abs(b[0]-p)<=EPS)return b[1];
  if(lo===0)return null;
  const a=trace[lo-1], x=(p-a[0])/(b[0]-a[0]);
  return a[2]+x*(b[1]-a[2]);
}
function refSectorElapsed(ref,i,p) {return elapsedAt(ref?.trace?.[i],p);}
function refLapElapsed(ref,i,p) {
  const elapsed=refSectorElapsed(ref,i,p);
  if(elapsed==null||!ref.sectors.slice(0,i).every(Number.isFinite))return null;
  return ref.sectors.slice(0,i).reduce((a,b)=>a+b,0)+elapsed;
}
// Nonenumerable profiles stay in process; never place them in JSON/log/history.
// The SDK current-lap timer can reset shortly before/after the physical line.
// The physical progress crossing stays authoritative. A disagreement is
// tolerated only as one bounded, explicitly corroborated transition.
const TIMER_WINDOW = .5; // advancing SessionTime, not repeated WS packets
const TIMER_CLOSE = .5;
function timerValue(x){return Number.isFinite(x)&&x>=0?x:null;}
function timerNearLimit(length){
  return Math.min(.02,length>0?(150*TIMER_WINDOW+2)/length:.005);
}
function plausibleCounters(oldLap,rawLap,completed){
  return (rawLap===oldLap||rawLap===oldLap+1)&&
    (completed==null||completed===oldLap-1||completed===oldLap);
}
function newTimer(x,elapsed){
  return x!=null&&elapsed>=-EPS&&x<=Math.max(0,elapsed)+TIMER_WINDOW+EPS&&Math.abs(x-elapsed)<=TIMER_WINDOW+EPS;
}
function oldTimer(x,before,dt){
  return x!=null&&before!=null&&before>3&&x>TIMER_CLOSE&&Math.abs(x-before-dt)<=Math.max(.5,dt*2);
}
function timerStep(pending,{prev,a,t,rawLap,completed,current,lap,length}){
  if(a.kind!=='forward')return{pending:null,suppressNative:false};
  const old=timerValue(prev.sdkCurrent),cur=timerValue(current),near=timerNearLimit(length);
  const line=a.wrap?crossings(prev,a,[0]).find(b=>b.line):null;
  const ordinaryBreak=!a.wrap&&old!=null&&cur!=null&&Math.abs(cur-old-a.dt)>Math.max(.5,a.dt*2);
  const reject=reason=>({pending:null,break:true,reason,suppressNative:true});
  if(pending){
    if(t-pending.at>TIMER_WINDOW+EPS)return reject('sdk-lap-timer-transition-expired');
    if(!plausibleCounters(pending.oldLap,rawLap,completed))return reject('sdk-lap-timer-counter-mismatch');
    if(pending.kind==='early'){
      if(line){
        // Early reset must be followed by actual valid physical wrap and a
        // new-lap timer compatible with that line; no guessed finish timestamp.
        if(a.p>near||!newTimer(cur,t-line.time))return reject('sdk-lap-timer-wrap-unconfirmed');
        return{pending:null,suppressNative:true,earlyResolved:true,oldOfficial:pending.oldOfficial};
      }
      if(a.p<1-near||!newTimer(cur,t-pending.at))return reject('sdk-lap-timer-transition-mismatch');
      return{pending,suppressNative:true};
    }
    // A real physical wrap has already closed the old locally measured lap.
    // The following lap remains provisional until the SDK timer resets.
    if(a.wrap||a.p>near)return reject('sdk-lap-timer-transition-mismatch');
    if(newTimer(cur,t-pending.at))return{pending:null,suppressNative:true,lateResolved:true};
    if(oldTimer(cur,pending.oldTimer,t-pending.oldAt))return{pending,suppressNative:true};
    return reject('sdk-lap-timer-transition-mismatch');
  }
  if(ordinaryBreak){
    if(a.step>0&&!a.jitter&&a.p>=1-near&&old>3&&cur<=TIMER_WINDOW&&cur<old&&
      plausibleCounters(lap,rawLap,completed)){
      return{pending:{kind:'early',at:t,oldLap:lap,oldOfficial:prev.officialLast},suppressNative:true,opened:'early'};
    }
    return reject('sdk-lap-timer-reset');
  }
  if(line&&cur!=null&&!newTimer(cur,t-line.time)){
    if(t-line.time<=TIMER_WINDOW+EPS&&a.p<=near&&oldTimer(cur,old,a.dt)&&plausibleCounters(lap,rawLap,completed)){
      return{pending:{kind:'late',at:line.time,oldLap:lap,oldAt:prev.t,oldTimer:old},suppressNative:true,opened:'late'};
    }
    return reject('sdk-lap-timer-wrap-unconfirmed');
  }
  return{pending:null,suppressNative:false};
}

function recordWithTrace(rec,trace) {
  Object.defineProperty(rec,'trace',{value:trace,enumerable:false});
  return rec;
}
function withoutTrace(rec){return rec?{...rec}:null;}

class LapClock {
  constructor(log){this.diag=new LapTimingLog(log);this.reset('initialize');}
  reset(reason='manual-reset'){
    this.diag.reset(reason);this.key=null;this.prev=null;this.cache=null;this.signature=null;
    this.best=null;this.last=null;this.previous=null;this.history=[];this.secBest=[];this.secProfiles=[];
    this.prediction=null;this.predictionAt=-Infinity;this.pendingOfficial=null;
    this.mismatchAt=null;this.timerTransition=null;this.waitingAtLine=false;this.finishSeen=false;this.finishUncertain=false;this.finishClosed=false;this.wasRunning=false;
  }
  interrupt(reason='interrupted'){
    this.diag.inactive(reason);this.prev=null;this.last=null;this.previous=null;this.pendingOfficial=null;this.timerTransition=null;this.waitingAtLine=false;
    this.prediction=null;this.signature=null;this.cache=idle();return this.cache;
  }
  setGeometry(starts){this.sectorAvailable=starts!==null;this.starts=starts||[0];this.secBest=nulls(this.starts.length);this.secProfiles=nulls(this.starts.length);}
  start(lap,start,full,flags,sdk=null,estimated=false){
    this.lap=lap;this.lapStart=start;this.idx=0;this.entry=start;this.startedAtLine=full;this.entryValid=full;this.waitingAtLine=false;
    this.valid=full;this.dirty=flags.dirty;this.pit=flags.pit||flags.out;this.unknown=!flags.known;
    this.times=nulls(this.starts.length);this.clean=Array(this.starts.length).fill(false);
    this.quality=Array(this.starts.length).fill('unmeasured');this.off=Array(this.starts.length).fill(0);
    this.estimated=!!estimated;this.sectorEstimated=Array(this.starts.length).fill(false);this.entryEstimated=!!estimated;
    this.quality[0]=full?quality(flags):'unmeasured';this.clean[0]=full&&this.quality[0]==='clean';
    this.trace=this.starts.map(()=>[]);this.traceCount=0;this.traceComplete=full;
    if(full)this.append(0,0,start);
    const opt=this.secBest.slice();
    this.refs={best:this.best,last:this.last?.clean?this.last:null,
      optimal:recordWithTrace({sectors:opt,time:opt.every(Number.isFinite)?opt.reduce((a,b)=>a+b,0):null},this.secProfiles.slice())};
    this.sdkReference=sdk;this.entryDelta=modes(null);this.bad={...modes(!full),session:!full||!sdk};
    // A native cumulative delta may be used for a sector only with a
    // valid same-reference baseline. Never create an old-lap endpoint at S/F.
    this.sessionDeltas=nulls(this.starts.length);this.prediction=null;this.predictionAt=-Infinity;
  }
  append(i,p,t){
    if(!this.traceComplete||!Number.isFinite(this.entry)||!Number.isFinite(t))return;
    if(this.traceCount>=MAX_TRACE_POINTS){
      this.traceComplete=false;this.trace=this.starts.map(()=>[]);return;
    }
    if(addKnot(this.trace[i],p,Math.max(0,t-this.entry)))this.traceCount++;
  }
  anchor(race,t,p,lap,flags,delta,base,allowLine,trustTimer=true){
    this.timerTransition=null;
    const current=trustTimer?finite(race.vars.LapCurrentLapTime):null;
    const lapTime=current!=null&&current>=0?current:null;
    // Exact independent line/timer sample is usable; near-line attachment
    // or an estimated current timer in the middle never invents observed coverage.
    const line=allowLine&&lap>=1&&p<=EPS&&lapTime!=null&&lapTime<=EPS&&!flags.tow&&!flags.reverse;
    this.start(lap,lapTime==null?null:t-lapTime,line,flags,base,false);
    this.waitingAtLine=allowLine&&p<=EPS&&lapTime!=null&&lapTime<=EPS;
    this.idx=indexOf(p,this.starts);
    if(!line){this.entry=null;this.entryValid=false;this.quality[this.idx]='unmeasured';this.bad.session=!base||delta==null;}
    else if(delta!=null&&base&&Math.abs(delta)<=.05){this.entryDelta.session=delta;this.bad.session=false;}
    else this.bad.session=!base||delta==null;
    this.diag.startLap(this,flags,'anchor');
  }
  updateQuality(flags, prev, dt){
    const incident=flags.inc!=null&&prev.flags.inc!=null&&flags.inc>prev.flags.inc;
    const reset=flags.inc==null||prev.flags.inc==null||flags.inc<prev.flags.inc;
    const q=incident||flags.dirty||prev.flags.dirty?'dirty':reset||!flags.known||!prev.flags.known?'unknown':'clean';
    this.dirty ||= q==='dirty';this.unknown ||= q==='unknown';this.pit ||= flags.pit||flags.out;
    this.quality[this.idx]=mergeQuality(this.quality[this.idx],q);
    this.clean[this.idx]=this.entryValid&&this.quality[this.idx]==='clean';
    this.diag.markDirty(flags,incident,this);
    return q;
  }
  close(t,p,at,estimated){
    const i=this.idx;
    this.times[i]=this.entryValid&&this.entry!=null&&t>this.entry?t-this.entry:null;
    if(this.times[i]==null)this.quality[i]='unmeasured';
    this.clean[i]=this.times[i]!=null&&this.quality[i]==='clean';
    this.sectorEstimated[i]=this.times[i]!=null&&(this.entryEstimated||estimated);
    if(this.times[i]!=null)this.append(i,p,t);
    if (!this.bad.session&&at!=null&&Number.isFinite(this.entryDelta.session))
      this.sessionDeltas[i]=at-this.entryDelta.session;
    this.diag.emit('sector-complete',{lap:this.lap,sector:i+1,begin:this.entry,end:t,time:this.times[i],
      clean:this.clean[i],quality:this.quality[i],estimated:this.sectorEstimated[i],off:this.off[i],valid:this.valid,
      entryValid:this.entryValid,entryDelta:this.entryDelta,exitDelta:{...modes(null),session:at},
      refs:Object.fromEntries(LOCAL.map(m=>[m,this.refs[m]?.sectors[i]??null])),input:this.diag.input});
  }
  finish(t,oldSdk,boundaryUncertainty,previous){
    if(!this.startedAtLine||!this.valid||this.lapStart==null||!this.times.every(Number.isFinite)){
      this.diag.emit('lap-discarded',{reason:'incomplete-observation',end:t,startedAtLine:this.startedAtLine,times:this.times.slice()},true);
      return;
    }
    const clean=!this.dirty&&!this.unknown&&!this.finishUncertain&&this.clean.every(Boolean);
    const rec=recordWithTrace({lap:this.lap,time:t-this.lapStart,sectors:this.times.slice(),clean,complete:true,
      quality:clean?'clean':this.dirty?'dirty':'unknown',sectorClean:this.clean.slice(),sectorQuality:this.quality.slice(),
      sectorEstimated:this.sectorEstimated.slice(),estimated:this.estimated||this.sectorEstimated.some(Boolean),
      off:this.off.slice(),officialTime:null,
      deltas:{best:diff(this.times,this.refs.best?.sectors),last:diff(this.times,this.refs.last?.sectors),
        optimal:diff(this.times,this.refs.optimal.sectors),session:this.bad.session?nulls(this.starts.length):this.sessionDeltas.slice()}},
      this.traceComplete?this.trace:null);
    const previousBest=this.best?{lap:this.best.lap,time:this.best.time}:null;
    this.previous=this.last;this.last=rec;
    this.history.unshift(withoutTrace(rec));this.history.length=Math.min(30,this.history.length);
    // Keep references only from complete clean observed laps. Native split
    // tool and race-control best can differ; this is deliberately local.
    if(clean&&rec.trace){
      if(!this.best||rec.time<this.best.time)this.best=rec;
      for(let i=0;i<rec.sectors.length;i++)if(this.secBest[i]==null||rec.sectors[i]<this.secBest[i]){
        this.secBest[i]=rec.sectors[i];this.secProfiles[i]=rec.trace[i];
      }
    }
    this.pendingOfficial={lap:rec.lap,time:rec.time,at:t,old:previous.officialLast,
      tolerance:Math.max(.03,Math.min(.25,boundaryUncertainty+.03))};
    const sum=rec.sectors.reduce((a,b)=>a+b,0);
    this.diag.emit('lap-complete',{...rec,begin:this.lapStart,end:t,valid:this.valid,startedAtLine:this.startedAtLine,
      dirty:this.dirty,pit:this.pit,references:Object.fromEntries(LOCAL.map(m=>[m,this.refs[m]?{lap:this.refs[m].lap,time:this.refs[m].time}:null])),
      sectorSum:sum,sumError:sum-rec.time,previousBest,bestAccepted:this.best===rec,lastAccepted:true,
      lastPrediction:this.prediction,input:this.diag.input});
  }
  confirmOfficial(v,t,ref){
    const p=this.pendingOfficial;
    if(!p||!this.last||this.last.lap!==p.lap)return;
    if(t-p.at>5){this.pendingOfficial=null;return;}
    const complete=lapNumber(own(v,'LapCompleted',ref.lapCompleted)), official=positive(v.LapLastLapTime);
    // A changed official result with corroborating completed-lap counter and
    // compatible observed time. Equal/unchanged scalar could be old; keep local estimate.
    if(complete!==p.lap||official==null||official===p.old||Math.abs(official-p.time)>p.tolerance)return;
    const before=this.last;
    this.last=recordWithTrace({...before,officialTime:official},before.trace);
    if(this.best===before)this.best=this.last;
    if(this.history[0]?.lap===p.lap)this.history[0]={...this.history[0],officialTime:official};
    this.pendingOfficial=null;
  }
  tick(race){
    if(!race){this.reset('no-race');return idle();}
    const v=race.vars||{},ref=race.ref;
    const geometry=sectorBounds(race.sectorsInfo);
    const driver=(race.driverInfo?.Drivers||[]).find(d=>d.CarIdx===v.PlayerCarIdx);
    const key=JSON.stringify([race.source||null,!!race.demo,race.fuelSessionKey,race.kind,race.trackKey,v.SessionNum,
      v.PlayerCarIdx,driver?.UserID??ref?.userId,ref?.name,ref?.carId,ref?.number,ref?.classId,geometry]);
    if(key!==this.key){this.reset('session-changed');this.key=key;this.setGeometry(geometry);}
    this.diag.begin(race,geometry??[]);
    this.diag.observe(race);
    const p=own(v,'LapDistPct',ref?.lapDistPct);
    const rawLap=lapNumber(own(v,'Lap',ref?.rawLap??ref?.lap));
    const t=finite(v.SessionTime);
    const prestart=race.kind==='race'&&Number.isFinite(v.SessionState)&&v.SessionState<4;
    const cooldown=race.kind==='race'&&!race.demo&&race.source!=='demo'&&v.SessionState===6;
    if(prestart&&this.finishSeen){this.reset('race-restart');this.key=key;this.setGeometry(geometry);}
    if(cooldown)this.finishClosed=true;
    if(this.finishClosed){
      this.timerTransition=null;
      // No cooldown samples or new references; retain the completed record so
      // a genuinely associated delayed official result can still be reconciled.
      if(ref&&ref.carIdx===v.PlayerCarIdx&&t!=null&&!trueBool(v.IsReplayPlaying))this.confirmOfficial(v,t,ref);
      this.diag.inactive('finished-or-cooldown');this.prev=null;
      return this.cache=idle();
    }
    const verifiedOwn=!!ref&&Object.hasOwn(v,'LapDistPct')&&validPct(v.LapDistPct)&&trueBool(v.IsOnTrack)&&
      Number.isInteger(v.PlayerTrackSurface)&&v.PlayerTrackSurface>=0&&v.PlayerTrackSurface<=3;
    const active=(!!ref?.inWorld||verifiedOwn)&&Number.isInteger(v.PlayerCarIdx)&&v.PlayerCarIdx>=0&&ref.carIdx===v.PlayerCarIdx&&
      !trueBool(v.IsReplayPlaying)&&!trueBool(v.IsInGarage)&&v.IsOnTrack!==false&&v.IsOnTrack!==0&&!prestart&&!this.finishClosed&&
      t!=null&&rawLap!=null&&validPct(p);
    if(!active){
      const reason=!ref?'no-reference-car':!ref.inWorld?'car-unavailable':ref.carIdx!==v.PlayerCarIdx?'camera-car':
        trueBool(v.IsReplayPlaying)?'replay':trueBool(v.IsInGarage)?'garage':prestart?'pre-start':this.finishClosed?'finished-or-cooldown':
        v.IsOnTrack===false||v.IsOnTrack===0?'no-player-physics':'invalid-time-or-progress';
      return this.interrupt(reason);
    }
    const flags=flagsOf(race),delta=sessionDelta(v),base=sdkBase(v),sdkCurrent=finite(v.LapCurrentLapTime);
    const signature=JSON.stringify([key,t,p,rawLap,flags,delta,base,v.LapLastLapTime,v.LapCompleted,v.LapCurrentLapTime]);
    if(signature===this.signature)return this.cache;
    this.signature=signature;
    let prev=this.prev;
    const globalFinish=race.kind==='race'&&!race.demo&&race.source!=='demo'&&((Number.isFinite(v.SessionFlags)&&(v.SessionFlags&1)!==0)||v.SessionState===5);
    if(globalFinish&&!this.finishSeen){this.finishSeen=true;this.finishUncertain=!this.wasRunning||!prev;}
    if(!globalFinish&&!this.finishSeen&&v.SessionState===4)this.wasRunning=true;
    if(prev&&t<prev.t){
      this.reset('time-rewind');this.key=key;this.setGeometry(geometry);this.signature=signature;
      this.diag.begin(race,geometry??[]);prev=null;
    }
    if(prev&&t===prev.t){
      // Duplicate physics: not another timing sample, and never move the
      // previous accepted p even if raw counters/arrays arrived in another order.
      const dirty=flags.dirty||flags.inc!=null&&prev.flags.inc!=null&&flags.inc>prev.flags.inc;
      if(dirty||!flags.known){this.updateQuality(flags,prev,0);return this.cache=this.snapshot(race,prev.delta);}
      return this.cache;
    }
    let accepted=p;
    if(!prev){
      this.anchor(race,t,p,rawLap,flags,delta,base,true);
    }else{
      // A grid/line waiting plateau is not a timed first sector. Observe a
      // credible timer start while still at the line, instead of counting
      // the seconds before the lap timer actually starts.
      if(this.waitingAtLine&&prev.p<=EPS && p<=EPS && sdkCurrent===0 && prev.sdkCurrent===0){
        const line=rawLap>=1;
        this.start(rawLap,t,line,flags,base,false);
        this.waitingAtLine=true;
        this.entryDelta.session=base&&delta!=null&&Math.abs(delta)<=.05?delta:null;
        this.bad.session=!base||delta==null;
        this.prev={t,p,rawLap,flags,delta,base,sdkCurrent,officialLast:positive(v.LapLastLapTime)};
        return this.cache=this.snapshot(race,delta);
      }
      if(prev.p<=EPS && p>EPS && prev.sdkCurrent===0 && rawLap>=1 && sdkCurrent!=null&&sdkCurrent>0&&sdkCurrent<=t-prev.t+EPS&&!this.startedAtLine){
        const line=t-sdkCurrent;
        this.start(rawLap,line,true,prev.flags,prev.base,line!==prev.t);
        this.entryDelta.session=prev.base&&prev.delta!=null&&Math.abs(prev.delta)<=.05?prev.delta:null;
        this.bad.session=!prev.base||prev.delta==null;this.diag.startLap(this,prev.flags,'timed-start');
        prev={...prev,t:line};
      }
      const length=trackLengthM(race),a=advance(prev,p,t,length);
      if(p>EPS||sdkCurrent>0)this.waitingAtLine=false;
      const timer=timerStep(this.timerTransition,{prev,a,t,rawLap,completed:lapNumber(own(v,'LapCompleted',ref.lapCompleted)),
        current:sdkCurrent,lap:this.lap,length});
      this.timerTransition=timer.pending;
      if(timer.opened||timer.earlyResolved||timer.lateResolved)this.diag.emit('timer-transition',{
        phase:timer.opened|| (timer.earlyResolved?'early-resolved':'late-resolved'),lap:this.lap,p,t,sdkCurrent});
      const timerBreak=timer.break===true;
      const mismatch=a.kind==='forward'&&rawLap!==this.lap+(a.wrap?1:0);
      if(mismatch)this.mismatchAt??=t;else this.mismatchAt=null;
      if(a.kind==='break'||timerBreak||this.mismatchAt!=null&&t-this.mismatchAt>5||flags.tow||flags.reverse||Math.abs(rawLap-prev.rawLap)>1||
        Math.abs(rawLap-this.lap-(a.wrap?1:0))>1){
        this.diag.emit('timing-break',{reason:timerBreak?timer.reason:a.reason||'progress-jump',previous:{t:prev.t,p:prev.p,rawLap:prev.rawLap},
          current:this.diag.input,dt:a.dt,step:a.step,maxStep:a.maxStep,wrap:a.wrap},true);
        this.mismatchAt=null;this.anchor(race,t,p,rawLap,flags,delta,base,false,!timerBreak);
      }else if(a.kind==='forward'){
        accepted=a.p;
        const q=this.updateQuality(flags,prev,a.dt);
        if(timer.suppressNative)this.entryDelta.session=null;
        if(timer.lateResolved){this.sdkReference=base;this.bad.session=!base||delta==null;}
        // Missing OK/reference changes invalidate native session comparison,
        // not our measured local times/profiles.
        if(!timer.suppressNative&&!a.wrap&&!this.bad.session&&(base!==this.sdkReference||delta==null||prev.delta==null||
          Math.abs(delta-prev.delta)>Math.max(.15,a.dt*2))){
          const why=base!==this.sdkReference?'sdk-session-reference-changed':delta==null||prev.delta==null?'delta-not-valid':'delta-jump';
          this.bad.session=true;
          this.diag.emit('reference-invalidated',{mode:'session',reason:why,before:prev.delta,after:delta,dt:a.dt},true);
        }
        let segmentStart=prev.t;
        for(const b of crossings(prev,a,this.starts)){
          if(flags.off||prev.flags.off)this.off[this.idx]+=Math.max(0,b.time-segmentStart);
          // All comparisons at a boundary are interpolated only within the
          // very same SDK reference. The wrap is never extrapolated from old rates.
          const estimate=b.f>EPS&&b.f<1-EPS;
          let at=null;
          if(!timer.suppressNative&&!this.bad.session&&base===this.sdkReference&&prev.base===this.sdkReference&&prev.delta!=null&&delta!=null&&!a.wrap)
            at=prev.delta+b.f*(delta-prev.delta);
          else if(!timer.suppressNative&&b.line&&!this.bad.session&&prev.p===1&&prev.base===this.sdkReference&&prev.delta!=null)at=prev.delta;
          this.close(b.time,b.line?1:b.p%1,at,estimate);
          if(b.line){
            this.finish(b.time,at,a.dt,timer.earlyResolved?{...prev,officialLast:timer.oldOfficial}:prev);
            if(this.finishSeen){
              // First defensibly observed wrap under an already observed
              // checkered ends timing. No cooldown reference is learned even
              // if the raw completed-lap counter arrives late. We do not
              // claim an official result from this physical crossing alone.
              this.finishClosed=true;
            }
            const nextLap=this.lap+1;
            // Do not carry arbitrary dirty *history* into next lap, but an
            // ambiguous dirty interval spanning S/F cannot qualify as clean.
            const nf={...flags,dirty:q==='dirty',known:q==='clean'&&flags.known};
            this.start(nextLap,b.time,true,nf,base,estimate);
            // Exact new-line native sample only; otherwise first native sector
            // has no observed zero/entry and is unavailable. Later splits
            // can still establish a same-reference baseline independently.
            this.bad.session=!base||delta==null;this.entryDelta.session=!timer.suppressNative&&!this.bad.session&&b.f>=1-EPS&&Math.abs(delta)<=.05?delta:null;
            this.diag.startLap(this,nf,'finish-line');
          }else if(b.idx===this.idx+1){
            this.idx=b.idx;this.entry=b.time;this.entryValid=true;this.entryEstimated=estimate;
            this.quality[this.idx]=q;this.clean[this.idx]=q==='clean';
            this.entryDelta.session=at;
            this.append(this.idx,b.p%1,b.time);
          }else{
            // A contradictory boundary cannot create an extra sector.
            this.valid=false;this.traceComplete=false;this.entryValid=false;
          }
          segmentStart=b.time;
        }
        if(flags.off||prev.flags.off)this.off[this.idx]+=Math.max(0,t-segmentStart);
        this.append(this.idx,accepted,t);
      }
    }
    this.prev={t,p:accepted,rawLap,flags,delta,base,sdkCurrent,officialLast:positive(v.LapLastLapTime)};
    this.confirmOfficial(v,t,ref);
    return this.cache=this.snapshot(race,delta);
  }
  snapshot(race,native){
    const v=race.vars,t=this.prev.t,p=this.prev.p;
    const lapTime=this.lapStart==null?null:Math.max(0,t-this.lapStart);
    const sectorTime=this.entryValid&&this.entry!=null?Math.max(0,t-this.entry):null;
    const live=modes(null), liveOk=modes(false);
    if(sectorTime!=null){
      for(const m of LOCAL){
        const e=refSectorElapsed(this.refs[m],this.idx,p);
        if(e!=null){live[m]=sectorTime-e;liveOk[m]=true;}
      }
      if(!this.timerTransition&&!this.bad.session&&native!=null&&Number.isFinite(this.entryDelta.session)){
        live.session=native-this.entryDelta.session;liveOk.session=true;
      }
    }
    const ref=this.refs.best;
    const e=refLapElapsed(ref,this.idx,p);
    const ready=!this.timerTransition&&!this.finishClosed&&this.valid&&this.startedAtLine&&lapTime!=null&&lapTime>3&&e!=null&&ref?.time>0;
    if(!ready||ref.time+lapTime-e<=0)this.prediction=null;
    else if(!this.prediction||t-this.predictionAt>=.1){
      this.prediction={value:ref.time+lapTime-e,base:ref.time,delta:lapTime-e,dirty:this.dirty||this.unknown,
        source:'observed-best',estimated:true};this.predictionAt=t;
    }
    const starts=this.sectorAvailable?this.starts.slice():[];
    const result={active:true,sectorAvailable:this.sectorAvailable,sectors:starts.length,starts,
      idx:this.idx,fill:Math.min(1,Math.max(0,(p-this.starts[this.idx])/((this.starts[this.idx+1]??1)-this.starts[this.idx]))),
      lapNo:this.lap,timerPending:this.timerTransition?.kind??null,lapTime,lapTimeSource:this.startedAtLine?'observed':lapTime==null?null:'sdk-estimate',
      sectorTime,sectorTimeEstimated:this.entryEstimated,cur:this.times.slice(),clean:this.clean.slice(),quality:this.quality.slice(),
      sectorEstimated:this.sectorEstimated.slice(),off:this.off.slice(),dirty:this.dirty,pit:this.pit,valid:this.valid,
      last:withoutTrace(this.last),prev:withoutTrace(this.previous),best:withoutTrace(this.best),secBest:this.sectorAvailable?this.secBest.slice():[],
      refs:Object.fromEntries(LOCAL.map(m=>[m,this.refs[m]?.sectors??null])),
      optimal:this.sectorAvailable&&this.secBest.every(Number.isFinite)?this.secBest.reduce((a,b)=>a+b,0):null,
      referenceTimes:Object.fromEntries(LOCAL.map(m=>[m,this.sectorAvailable?this.refs[m]?.time??null:null])),
      session:this.bad.session?null:this.sessionDeltas.slice(),live,liveOk,delta:{...modes(null),session:native},
      predict:this.prediction?{...this.prediction}:null,history:this.history.slice(0,10)};
    const reason=this.timerTransition?'awaiting-timer-transition':!this.valid?'invalid-lap':lapTime==null?'unknown-lap-time':lapTime<=3?'lap-start-grace':
      !ref?'no-observed-reference':e==null?'reference-coverage-missing':!this.prediction?'non-positive-prediction':'shown';
    this.diag.frame(this,result,reason);
    return result;
  }
}
const defaultClock=new LapClock();
module.exports={LapClock,tick:race=>defaultClock.tick(race),reset:()=>defaultClock.reset(),diff,elapsedAt};
