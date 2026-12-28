// Fuel observations: one stream for Fuel Calculator and every info footer.
// Rates are measured between observed forward S/F crossings, not raw lap-counter
// edges. Keep predictions separate from measured samples and from display options.
const { trackLengthM } = require('./common');
const { readOwnTelemetry, routeKnown, flagBits } = require('./own-telemetry');
const {identityKey}=require('./route-status');
const { planFuel } = require('../../overlays/common/fuel-planner.js');
const KEEP_LAPS=50, KEEP_HIST=10, L_PER_GAL=3.785411784;
const MAX_GAP=2, STOPPED=3, TIME_MIN=5, EPS=1e-8;
const CHECKERED=0x1, WHITE=0x2, RED=0x10, CAUTION=0x4000, CAUTION_WAVING=0x8000, BLACK=0x10000, FURLED=0x80000;
const DIRTY_FLAGS=RED|CAUTION|CAUTION_WAVING|BLACK|FURLED;
const num=x=>Number.isFinite(x)?x:null;
const positive=x=>Number.isFinite(x)&&x>0?x:null;
const nonnegative=x=>Number.isFinite(x)&&x>=0?x:null;
const pct=x=>Number.isFinite(x)&&x>=0&&x<=1?x:null;
const integer=x=>Number.isSafeInteger(x)&&x>=0?x:null;
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const median=a=>{const s=a.slice().sort((x,y)=>x-y),n=s.length;return n?n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2:null;};
const boundedTime=x=>Number.isFinite(x)&&x>TIME_MIN&&x<=7200?x:null;
const fuelSample=l=>l&&positive(l.used)!=null&&l.used>.001&&l.used<=500&&boundedTime(l.time)!=null?{used:l.used,time:l.time}:null;
const text=x=>typeof x==='string'&&x.trim()?x.trim():null;
const driverIdentity=d=>d?.DriverUserID??d?.UserID??d?.UserName??null;
const raceSource=r=>{
  if(r?.source)return r.source;
  try {const k=JSON.parse(r.fuelSessionKey);if(['iracing','lmu','demo'].includes(k?.[0]))return k[0];}catch{}
  return r?.demo?'demo':'iracing';
};
function readHistory(v){
  const laps=(Array.isArray(v)?v:Array.isArray(v?.laps)?v.laps:[]).slice(-KEEP_HIST).map(fuelSample).filter(Boolean);
  return {laps,qmax:positive(v?.qmax)!=null&&v.qmax<=500?v.qmax:null};
}
let store={file:null,data:Object.create(null)};
function loadStore(file){
  store={file,data:Object.create(null)};
  if(!file)return;
  try{
    const raw=JSON.parse(require('fs').readFileSync(file,'utf8'));
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return;
    for(const [key,val] of Object.entries(raw).slice(-200))store.data[key]=readHistory(val);
  }catch{/* Unknown/missing history never blocks current fuel readings. */}
}
function persist(){
  if(!store.file)return;
  const fs=require('node:fs'),tmp=store.file+'.'+process.pid+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(store.data));fs.renameSync(tmp,store.file);}catch{/* keep old file and current samples intact */}
}
function appendStore(key,lap,q=false){
  if(!key)return;
  const rec=store.data[key]??(store.data[key]={laps:[],qmax:null});
  rec.laps.push({used:lap.used,time:lap.time});rec.laps=rec.laps.slice(-KEEP_HIST);
  if(q)rec.qmax=Math.max(rec.qmax??0,lap.used);
  const keys=Object.keys(store.data);while(keys.length>200)delete store.data[keys.shift()];
  persist();
}
function stats(laps){
  const used=laps.map(x=>positive(x.used)).filter(x=>x!=null);
  if(!used.length)return null;
  const recent=n=>mean(used.slice(-n));
  return {avg:mean(used),avg3:recent(3),l5:recent(5),l10:recent(10),max:Math.max(...used),min:Math.min(...used),last:used.at(-1)};
}
function stableRecent(laps){
  const a=laps.slice(-3).map(l=>l.used);
  const avg=mean(a);
  return a.length>=3&&avg>0&&(Math.max(...a)-Math.min(...a))/avg<=.12;
}
function identity(race,source,driver){
  const k=race.trackIdentity;
  const legacy=typeof race.trackKey==='string'&&race.trackKey.split('|')[0].trim()?race.trackKey:null;
  const track=k?.known===true&&k.source===source&&k.trackId!=null?[k.trackId,k.trackConfig??'']:
    !k&&source==='iracing'&&legacy?[legacy.split('|')[0],legacy.split('|').slice(1).join('|')]:null;
  const car=race.ref?.carId||driver?.CarPath||driver?.CarID||text(driver?.CarScreenName);
  const key=source==='iracing'&&!race.demo&&track&&car!=null?'v2:'+JSON.stringify([source,track,car]):null;
  return {key,legacy:key&&legacy&&text(driver?.CarScreenName)?legacy+'|'+driver.CarScreenName:null,
    track:track??race.trackIdentity??race.trackKey,car};
}
function historic(id){
  // Old records use track+model label and can still be displayed as provisional.
  // Never use an ambiguous/cross-simulator legacy key as a verified sample.
  return readHistory((id.key&&store.data[id.key])||(id.legacy&&store.data[id.legacy]));
}
function fresh(key,id){
  const h=historic(id);
  return {key,id,prev:null,anchor:null,go:null,lastEst:null,logicalLap:null,lapMismatchAt:null,
    laps:[],history:h.laps,qmax:h.qmax,finishState:'racing',lastTime:null,runningSeen:false,finishSeen:false,
    dataBreak:false,pendingFinishWrap:null,lastCross:null,blockedTime:null};
}
function flagsOf(race,source){
  const v=race.vars||{};
  // Demo deliberately cycles all flag icons every few seconds, including white
  // and checkered. They are not a real race state or driving quality indicator.
  return source==='demo'?0:(flagBits(v.SessionFlags)??0);
}
function tankOf(race,fuel){
  const v=race.vars,di=race.driverInfo||{};
  const max=positive(parseFloat(di.DriverCarFuelMaxLtr)),limit=positive(parseFloat(di.DriverCarMaxFuelPct));
  let tank=max!=null&&limit!=null&&limit<=1?max*limit:null;
  if(tank==null&&pct(v.FuelLevelPct)>0&&fuel>0)tank=fuel/v.FuelLevelPct;
  return positive(tank)!=null&&tank<=1000&&fuel<=tank+.05?tank:null;
}
function paceOf(car){
  if(!car)return {time:null,reliable:false};
  const recorded=car.timing?.laps instanceof Map?[...car.timing.laps.values()].map(boundedTime).filter(x=>x!=null).slice(-5):[];
  // A single bad lap can be a stop/tow. Median recent observed times, filtered
  // within 20%; otherwise use a labelled fallback, not an exact finish time.
  const typical=median(recorded);
  const accepted=recorded.filter(x=>Math.abs(x-typical)<=typical*.2);
  if(accepted.length){const time=mean(accepted);return {time,reliable:accepted.length>=2&&(Math.max(...accepted)-Math.min(...accepted))/time<=.15};}
  return {time:[car.lastLap,car.bestLap,car.classEstLap].map(boundedTime).find(x=>x!=null)??null,reliable:false};
}
function crossingsAtOrAfter(seconds,phase,pace){
  if(nonnegative(seconds)==null||pct(phase)==null||positive(pace)==null)return null;
  const toLine=1-phase;
  // The native LapDistPct is float32, so its phase quantization alone can
  // move an exactly predicted line by a few millionths of a second. Avoid
  // an entire extra predicted lap on that representational boundary only.
  // 1e-7 lap ~= one float32 phase ULP; real offsets beyond it still count.
  const extra=Math.max(0,Math.ceil((seconds-toLine*pace)/pace-1e-7));
  const result=toLine+extra;
  return result<=1000?result:null;
}
// Overall winner's projected finish time sets the player's earliest valid finish
// crossing. Race duration is never inferred from how much fuel is in the tank.
function remainingLaps(race,st,p,ownPace,flags){
  if(st.finishState==='finished')return {laps:0,by:'finished',reliable:true,estimated:false};
  if(st.finishState==='closing')return {laps:1-p,by:'finish',reliable:true,estimated:false};
  if(st.finishState==='uncertain')return {laps:null,by:'finish',reliable:false,estimated:false};
  if(race.kind!=='race')return {laps:null,by:'plan',reliable:true,estimated:false};
  const ref=race.ref, v=race.vars, lap=st.logicalLap;
  const total=positive(race.session?.lapsTotal);
  const validTotal=Number.isInteger(total)&&total<32767?total:null;
  const timer=nonnegative(v.SessionTimeRemain);
  const timeLimit=positive(v.SessionTimeTotal)??positive(race.session?.total);
  const timed=timer!=null&&timer<172800&&timeLimit!=null&&timeLimit<172800;
  const field=(race.cars||[]).map(c=>c.carIdx===ref.carIdx?ref:c);
  const knownLeader=field.find(c=>c.overallPos===1&&c.inWorld&&pct(c.lapDistPct)!=null&&integer(c.lap)!=null)
    ??(ref.overallPos===1?ref:null);
  const leader=knownLeader??(field.length===1&&field[0].carIdx===ref.carIdx?ref:null);
  const selfLead=leader?.carIdx===ref.carIdx;
  const leadPace=selfLead?ownPace:paceOf(leader);
  const leadPhase=leader?selfLead?p:pct(leader.lapDistPct):null;
  const leadLap=leader?selfLead?lap:integer(leader.lap):null;
  const ownLeft=validTotal!=null&&lap>=1?validTotal-(lap-1)-p:null;
  const leadLeft=validTotal!=null&&leadLap>=1&&leadPhase!=null?validTotal-(leadLap-1)-leadPhase:null;
  const estimates=[];
  if(validTotal!=null){
    if(selfLead&&ownLeft!=null&&ownLeft>0)estimates.push({laps:ownLeft,by:'laps',reliable:true,estimated:false});
    else if(leadLeft!=null&&leadLeft>=0&&leadPace.time!=null&&ownPace.time!=null){
      const laps=crossingsAtOrAfter(leadLeft*leadPace.time,p,ownPace.time);
      if(laps!=null)estimates.push({laps:ownLeft>0?Math.min(laps,ownLeft):laps,by:'laps',reliable:leadPace.reliable&&ownPace.reliable,estimated:true});
    }else if(ownLeft!=null&&ownLeft>0)estimates.push({laps:ownLeft,by:'laps',reliable:false,estimated:true});
  }
  if(timed){
    // If leader timing is missing, a projection using player pace is only a
    // provisional assumption. Timer zero is valid, not an unknown duration.
    const leadTime=leadPace.time??ownPace.time;
    const leadDist=crossingsAtOrAfter(timer,leadPhase??p,leadTime);
    const finishTime=leadDist!=null?leadDist*leadTime:null;
    const laps=crossingsAtOrAfter(finishTime,p,ownPace.time);
    if(laps!=null)estimates.push({laps,by:'time',reliable:!!leader&&leadPace.reliable&&ownPace.reliable,estimated:true});
  }
  // White is the overall leader's last lap: it is not necessarily the player's
  // current lap. A caution/GWC may change the result, so never latch on white.
  if((flags&WHITE)&&leader&&!(flags&(CAUTION|CAUTION_WAVING|RED))&&leadPhase!=null){
    const t=(1-leadPhase)*leadPace.time;
    const laps=selfLead?1-p:leadPace.time!=null?crossingsAtOrAfter(t,p,ownPace.time):null;
    if(laps!=null)estimates.push({laps,by:'white',reliable:leadPace.reliable&&ownPace.reliable,estimated:true});
  }
  if(!estimates.length)return {laps:null,by:null,reliable:false,estimated:false};
  const result=estimates.sort((a,b)=>a.laps-b.laps)[0];
  // When either bound is unknown/unreliable, the shorter one is an estimate,
  // not proof of actual race distance.
  if(validTotal!=null&&timed&&estimates.length<2)result.reliable=false;
  return result;
}
function qualityOf(race,own,source,flags,formation){
  const v=race.vars,ref=race.ref;
  const known=routeKnown(own)&&own.incident!=null&&
    (source==='demo'||flagBits(v.SessionFlags)!=null)&&!formation;
  const personal=source==='demo'?0:(flagBits(v.CarIdxSessionFlags?.[ref.carIdx])??0);
  const dirty=!known||formation||own.pit===true||own.surface!==3||!(num(v.Speed)>=STOPPED)||
    (flags&DIRTY_FLAGS)!==0||(personal&(BLACK|FURLED|RED|CAUTION|CAUTION_WAVING))!==0||
    num(v.PlayerCarTowTime)>0||v.IsInGarage===true||v.IsInGarage===1||
    Number.isFinite(v.Gear)&&v.Gear<0;
  return {known,dirty};
}
function validRef(race,own){
  const v=race?.vars||{},ref=own.car;
  // A stale/missing stock CarIdx surface can make the general overlay choose
  // a camera car. Own physics is still usable only with explicit own live
  // evidence; never associate it with that camera or a spectator/replay.
  const ownership=race.ref?.carIdx===own.player||
    own.onTrack===true&&(own.scalar.p||own.cached===true)&&own.surface!=null&&own.surface>=0;
  const world=own.onTrack===true||own.surface!=null&&own.surface>=0;
  return ref&&ownership&&world&&own.surface!==-1&&own.onTrack!==false&&
    !v.IsReplayPlaying&&!(v.IsInGarage===true||v.IsInGarage===1)&&
    nonnegative(v.FuelLevel)!=null&&nonnegative(v.SessionTime)!=null&&
    own.p!=null&&own.rawLap!=null;
}
// Asynchronous scoring arrays cannot rewrite an observation at an unchanged
// physical timestamp. Explicit contradictory scalar progress/fuel is a real
// data break; modest native counter catch-up at the line is not a new crossing.
function sameTimeOwn(own,prev,fuel){
  if(!Number.isFinite(fuel)||Math.abs(fuel-prev.fuel)>EPS||
    own.scalar.p&&(own.p==null||Math.abs(own.p-prev.p)>EPS))return null;
  const impossible=(name,old)=>own.scalar[name]&&
    (own[name]==null||old!=null&&(Math.abs(own[name]-old)>1||
      own[name]!==old&&prev.p>.2&&prev.p<.8));
  if(impossible('rawLap',prev.rawLap)||
    own.scalar.completed&&own.completed!=null&&prev.completed!=null&&impossible('completed',prev.completed))return null;
  return {...own,cached:true,p:prev.p,rawLap:prev.rawLap,completed:own.scalar.completed&&own.completed==null?null:prev.completed,
    surface:own.scalar.surface?own.surface:prev.surface,
    pit:own.scalar.pit?own.pit:prev.pit};
}

function finishOf(st,globalFinish,validCrossing,continuous,recentLeaderCross=false){
  if(st.finishState==='finished')return;
  if(!globalFinish&&!st.finishSeen){st.runningSeen=true;return;}
  if(globalFinish&&!st.finishSeen){
    st.finishSeen=true;
    // A cold attach in checkered has no proof whether the player's crossing
    // already occurred. On a continuous live transition, count the next *valid*
    // forward crossing, including one in this observed transition interval.
    st.finishState=st.runningSeen&&continuous?(recentLeaderCross?'finished':'closing'):'uncertain';
  }
  if(st.finishSeen&&validCrossing&&(st.finishState==='closing'||st.finishState==='uncertain')){
    st.finishState='finished';
  }
}
function invalidate(st){
  st.anchor=null;st.go=null;st.lastEst=null;st.prev=null;st.logicalLap=null;st.lapMismatchAt=null;
  st.dataBreak=true;st.pendingFinishWrap=null;st.lastCross=null;
  if(st.finishState==='closing')st.finishState='uncertain';
}
function fuelStatus(fuel,tank,rate){
  const fraction=tank>0?fuel/tank:null;
  if(fuel<=EPS||fraction!=null&&fraction<.3||rate>0&&fuel/rate<3)return 'danger';
  if(fraction==null||fraction<.6)return 'caution';
  return 'safe';
}
class FuelTracker{
  constructor(){this.st=null;}
  reset(){this.st=null;}
  interrupt(){if(this.st)invalidate(this.st);}
  tick(race,settings={}){
    if(!race){this.interrupt();return {active:false,available:false,reason:'no-data',summary:null};}
    const v=race.vars||{},source=raceSource(race);
    let own=readOwnTelemetry(race);
    const driver=Array.isArray(race.driverInfo?.Drivers)?race.driverInfo.Drivers.find(d=>d.CarIdx===own.player):null;
    const sourceRace=race;
    // Local view only: no mutation to the shared race/player or table models.
    const realCar=own.car;
    const identityRace={...race,ref:realCar};
    const id=identity(identityRace,source,driver);
    const key=JSON.stringify([source,race.fuelSessionKey,race.kind,v.SessionNum,own.player,id.track,id.car,
      driverIdentity(driver)??realCar?.userId??realCar?.name??null,realCar?.number??null]);
    const now=num(v.SessionTime);
    if(!this.st||this.st.key!==key||(now!=null&&this.st.lastTime!=null&&now<this.st.lastTime))this.st=fresh(key,id);
    const st=this.st;
    const unknown=reason=>({active:false,available:false,reason,finishState:st.finishState,summary:null});
    if(now!=null&&st.blockedTime===now)return unknown('contradictory-player-telemetry');
    if(st.blockedTime!=null&&now>st.blockedTime)st.blockedTime=null;
    const fuel=v.FuelLevel;
    if(st.prev&&now===st.prev.t){
      const current=sameTimeOwn(own,st.prev,fuel);
      if(!current){this.interrupt();st.blockedTime=now;return unknown('contradictory-player-telemetry');}
      own=current;
    }
    if(!validRef(sourceRace,own)){
      this.interrupt();
      if(now!=null){st.blockedTime=now;st.lastTime=now;}
      return unknown('no-player-telemetry');
    }
    const p=own.p,lap=own.rawLap;
    const ref={...realCar,inWorld:true,lapDistPct:p,lap,rawLap:lap,lapCompleted:own.completed,
      trackSurface:own.surface,onPitRoad:own.pit,pitKnown:own.pit!=null};
    race={...race,ref};
    const tank=tankOf(race,fuel);

    const flags=flagsOf(race,source),state=num(v.SessionState);
    const formation=race.kind==='race'&&(state==null||state<4);
    // SessionState is global, not proof the player has finished.
    const globalFinish=race.kind==='race'&&source!=='demo'&&!formation&&((flags&CHECKERED)!==0||state===5||state===6);
    // Same-session restart from checkered back to grid resets the latch/history
    // samples; normal a momentary green flag in cooldown does not.
    if(st.finishSeen&&state!=null&&state>=1&&state<=3&&lap<=1&&st.logicalLap>lap&&now!==st.lastTime){
      this.st=fresh(key,id);return this.tick(sourceRace,settings);
    }
    const recentLeaderCross=st.lastCross?.leader===true&&ref.overallPos===1&&now-st.lastCross.t>=0&&now-st.lastCross.t<=MAX_GAP;
    const {known:qualityKnown,dirty}=qualityOf(race,own,source,flags,formation);
    const incident=own.incident,tow=positive(v.PlayerCarTowTime)!=null;
    const rawLap=own.rawLap,completed=own.completed;
    let prev=st.prev,dt=prev?now-prev.t:null,continuous=!!prev&&dt>0&&dt<=MAX_GAP;
    let wrap=false,cross=false,step=null;
    if(continuous){
      wrap=prev.p>.8&&p<.2;
      step=p-prev.p+(wrap?1:0);
      const length=trackLengthM(race);
      const maxStep=Math.min(.12,length>0?(150*dt+5)/length:.12*dt+.005);
      if(step < -.0001||step>maxStep||Math.abs(rawLap-prev.rawLap)>1||
        (completed!=null&&prev.completed!=null&&Math.abs(completed-prev.completed)>1)||tow||prev.tow)continuous=false;
    }
    if(prev&&dt===0){
      // Duplicate physics timestamp: no crossing or sample. Contradictory inputs
      // invalidate the open lap instead of consuming it twice.
      if(Math.abs(p-prev.p)>EPS||Math.abs(fuel-prev.fuel)>EPS){
        invalidate(st);prev=null;
      }else{
        if(st.anchor&&(dirty||(incident!=null&&prev.incident!=null&&incident!==prev.incident)))st.anchor.dirty=true;
        if(dirty){prev.dirty=true;st.go=null;st.lastEst=null;}
        if(globalFinish&&!st.finishSeen)finishOf(st,true,false,st.runningSeen,recentLeaderCross);
      }
    }else{
      if(!continuous){
        if(prev)invalidate(st);
        st.logicalLap=lap;
      }else{
        const expected=(st.logicalLap??prev.lap)+(wrap?1:0);
        const agrees=rawLap===expected||lap===expected;
        const early=rawLap===expected+1&&p>.9;
        const delayed=rawLap===expected-1&&(wrap||st.lapMismatchAt!=null);
        if(agrees)st.lapMismatchAt=null;
        else if(early||delayed)st.lapMismatchAt??=now;
        if(!agrees&&(!(early||delayed)||now-st.lapMismatchAt>5)){
          invalidate(st);continuous=false;st.logicalLap=lap;
        }else{
          st.logicalLap=expected;
          if(wrap&&rawLap===expected-1)st.lapMismatchAt??=now;
          // Actual forward wrap, no pit/tow/garage teleport; track surface can
          // be valid off-track at the line, but do not count a pit-lane wrap as
          // a personal finish without an observed official increment.
          const prevSurface=prev.surface;
          const surface=own.surface;
          const officialCross=completed!=null&&prev.completed!=null&&completed===prev.completed+1;
          cross=wrap&&step>=0&&((prev.pit===false&&own.pit===false&&(surface===3||surface===0)&&(prevSurface===3||prevSurface===0))||officialCross);
        }
      }
      const invalidInterval=!continuous||dirty||prev?.dirty||(incident!=null&&prev?.incident!=null&&incident!==prev.incident)||
        prev&&fuel>prev.fuel+.01;
      if(st.anchor&&invalidInterval)st.anchor.dirty=true;
      if(st.go&&invalidInterval){st.go=null;st.lastEst=null;}
      const beforeFinish=st.finishState;
      finishOf(st,globalFinish,cross,continuous,recentLeaderCross);
      if(st.finishSeen&&st.finishState!=='finished'&&continuous&&wrap&&!cross){
        st.finishState='uncertain';
        st.pendingFinishWrap=prev.completed!=null?{t:now,completed:prev.completed}:null;
      }
      const pending=st.pendingFinishWrap;
      if(pending&&now-pending.t<=5&&continuous&&completed===pending.completed+1){
        st.finishState='finished';st.pendingFinishWrap=null;
      }else if(pending&&now-pending.t>5)st.pendingFinishWrap=null;
      if(continuous&&wrap){
        const k=step>EPS?Math.max(0,Math.min(1,(1-prev.p)/step)):0;
        const crossingTime=prev.t+k*dt;
        const crossingFuel=prev.fuel+k*(fuel-prev.fuel);
        if(cross)st.lastCross={t:crossingTime,leader:ref.overallPos===1};
        const a=st.anchor;
        // Only a fully observed lap can enter live or persistent statistics.
        // Never learn cool-down laps and never learn an uncertain finish segment.
        if(a&&!a.dirty&&!invalidInterval&&cross&&beforeFinish!=='finished'&&beforeFinish!=='uncertain'&&st.logicalLap===a.lap+1){
          const sample=fuelSample({used:a.fuel-crossingFuel,time:crossingTime-a.t});
          if(sample&&sample.used<=(tank??500)+EPS){
            st.laps.push(sample);st.laps=st.laps.slice(-KEEP_LAPS);
            const q=race.kind==='qualify'||/qual/i.test(race.sessionName||'');
            if(q)st.qmax=Math.max(st.qmax??0,sample.used);
            appendStore(id.key,sample,q);
          }
        }
        st.anchor=cross&&st.finishState==='racing'?{t:crossingTime,fuel:crossingFuel,lap:st.logicalLap,dirty:!!invalidInterval}:null;
        st.go=null;if(st.anchor&&!st.anchor.dirty)st.go={t:crossingTime,fuel:crossingFuel,p:0};
        if(st.anchor&&!st.anchor.dirty)st.dataBreak=false;
      }
      if(!st.go&&!dirty&&st.finishState==='racing')st.go={t:now,fuel,p};
      const g=st.go;
      if(g&&p-g.p>=.35&&now-g.t>TIME_MIN&&fuel<g.fuel-.05){
        const perLap=(g.fuel-fuel)/(p-g.p),lapTime=(now-g.t)/(p-g.p);
        if(positive(perLap)!=null&&perLap<=(tank??500)&&boundedTime(lapTime)!=null)st.lastEst={perLap,lapTime};
      }
      st.prev={t:now,p,lap,rawLap,completed,fuel,dirty,incident,tow,pit:own.pit,
        surface:own.surface};
      st.lastTime=now;
    }
    const ownStats=stats(st.laps),history=stats(st.history);
    const sourceRate=ownStats?'laps':history?'history':positive(st.qmax)!=null?'qualify':st.lastEst?'estimate':null;
    const usage=ownStats??history;
    const perLap=usage?.avg3??(sourceRate==='qualify'?st.qmax:st.lastEst?.perLap??null);
    const time=mean(st.laps.slice(-5).map(x=>x.time))??mean(st.history.slice(-5).map(x=>x.time))??st.lastEst?.lapTime??paceOf(ref).time;
    const recentTimes=st.laps.slice(-3).map(x=>x.time),avgTime=mean(recentTimes);
    const ownPace={time,reliable:recentTimes.length>=3&&avgTime>0&&(Math.max(...recentTimes)-Math.min(...recentTimes))/avgTime<=.15&&!st.dataBreak};
    const remaining=remainingLaps(race,st,p,ownPace,flags);
    const unstable=!!ownStats&&st.laps.length>=3&&!stableRecent(st.laps);
    const samples=st.laps.length;
    const confidence=samples>=8&&!unstable?'high':samples>=3&&!unstable?'medium':samples>0?'low':'very-low';
    const pitSelected=nonnegative(v.PitSvFuel);
    const pitEnabled=num(v.PitSvFlags)!=null?(v.PitSvFlags&16)!==0:null;
    const lapUsed=st.anchor&&!st.anchor.dirty&&st.anchor.lap===st.logicalLap?nonnegative(st.anchor.fuel-fuel):null;
    const summary={level:fuel,perLap:ownStats?.avg3??null,laps:ownStats?.avg3>0?fuel/ownStats.avg3:null,samples,source:ownStats?'laps':null,
      estimated:!ownStats||samples<3||unstable||st.dataBreak||!qualityKnown,confidence};
    const input={active:source!=='lmu',available:true,summary,kind:race.kind,simSource:source,fuel,tank,imperial:v.DisplayUnits===0,lapPct:p,
      observation:{source,session:race.fuelSessionKey,player:own.player,identity:identityKey(realCar),time:now,logicalLap:st.logicalLap,p},
      perLap,usage,source:sourceRate,samples,estimatedUsage:history?.avg3??null,maxQualify:st.qmax,lapTime:time,lapUsed,
      confidence,unstable,observationKnown:qualityKnown,rateReliable:!st.dataBreak&&(st.finishState==='closing'?routeKnown(own):qualityKnown),remLaps:remaining.laps,remBy:remaining.by,distanceReliable:remaining.reliable&&(st.finishState!=='closing'||routeKnown(own)),
      distanceEstimated:remaining.estimated||st.finishState==='closing'&&!routeKnown(own),finishState:st.finishState,finishMode:st.finishState==='finished',
      pitSelected,pitEnabled,onPitRoad:own.pit,fuelStatus:fuelStatus(fuel,tank,perLap)};
    const plan=planFuel(source==='lmu'?{...input,active:false}:input,settings);
    return {...input,...plan,plan,summary,active:input.active,available:true,
      remBy:input.remBy,source:sourceRate,samples,confidence,finishMode:input.finishMode,
      margin:plan.targetReserve,pitServiceFuel:plan.pitAdd,target:plan.targetUsage};
  }
}
const defaultTracker=new FuelTracker();
function setFuelStore(file){loadStore(file);defaultTracker.reset();}
function buildFuel(race,settings){return defaultTracker.tick(race,settings);}
module.exports={FuelTracker,buildFuel,setFuelStore,L_PER_GAL,KEEP_LAPS,remainingLaps,crossingsAtOrAfter,paceOf};
