// Shared HUD finish-distance presentation. FuelTracker remains the sole
// observed personal-finish latch and uses the same pure projection as any
// fallback from a verified running session. Fuel endurance is NOT race distance.
const {readOwnTelemetry,bool,flagBits,lapNumber}=require('./own-telemetry');
const {identityKey}=require('./route-status');
const {remainingLaps,paceOf}=require('./fuel');
const totalLimit=x=>Number.isSafeInteger(x)&&x>0&&x<32767?x:null;
const distance=x=>Number.isFinite(x)&&x>=0?x:null;
// Pure callers get the same authoritative own scalar phase as server live
// Relative/HF, while server explicitly supplies accepted canonical history.
function canonicalOwnView(race){
  if(race.canonicalOwn||race.ownAvailable===false||!['iracing','demo'].includes(race.source))return race;
  const v=race.vars||{},own=readOwnTelemetry(race),c=own.car;
  if(!c||own.p==null||own.onTrack===false||own.surface==null||own.surface<0||bool(v.IsReplayPlaying)===true||bool(v.IsInGarage)===true||v.PlayerCarTowTime>0)return race;
  if(race.ref===c&&c.lapDistPct===own.p&&(c.rawLap??c.lap)===own.rawLap&&c.trackSurface===own.surface&&c.onPitRoad===own.pit)return race;
  const sameProgress=c.lapDistPct===own.p&&(c.rawLap??c.lap)===own.rawLap;
  const lap=sameProgress?c.lap:own.rawLap;
  const ref={...c,inWorld:true,positionKnown:true,lapDistPct:own.p,lap:lap??-1,rawLap:own.rawLap,lapCompleted:own.completed,totalDist:lap!=null&&lap>=0?lap+own.p:null,
    trackSurface:own.surface,onPitRoad:own.pit,pitKnown:own.pit!=null};
  if(!sameProgress){delete ref.raceDist;ref.trackSpeed=null;ref.lapReconciled=false;}
  return{...race,ref,refIdx:ref.carIdx,cars:(race.cars||[]).map(x=>x.carIdx===ref.carIdx?ref:x)};
}
function ownHud(race){
  const v=race.vars||{},own=readOwnTelemetry(race),native=['iracing','demo'].includes(race.source),actual=!!own.car&&own.player===race.ref?.carIdx;
  const live=actual&&bool(v.IsReplayPlaying)!==true&&bool(v.IsInGarage)!==true&&!(v.PlayerCarTowTime>0)&&own.onTrack!==false&&own.surface!==-1;
  const ownFresh=live&&race.ownAvailable!==false&&(own.onTrack===true||own.surface!=null&&own.surface>=0);
  return {own,ownFresh,native,actual,live};
}
function matchedFuel(race,frame,hud=ownHud(race)){
  const {own,ownFresh,native}=hud,o=frame?.observation;
  return ownFresh&&native&&frame?.available===true&&frame.active!==false&&frame.stale!==true&&o&&
    o.source===race.source&&o.session===race.fuelSessionKey&&o.player===own.player&&o.identity===identityKey(own.car)&&
    o.time===race.vars?.SessionTime&&Number.isFinite(o.p)&&own.p===o.p?frame:null;
}
function finishInfo(race,frame=race.fuelFrame,hud=ownHud(race)){
  const {own,ownFresh,native,actual,live}=hud,v=race.vars||{},ref=race.ref,limit=totalLimit(race.session?.lapsTotal),fuel=matchedFuel(race,frame,hud);
  const observedLap=lapNumber(fuel?.observation?.logicalLap),rawLap=own.rawLap;
  // LMU lap/phase are actual scoring fields. They can support a scheduled
  // count even when own instrument clock is absent; not Fuel/finish advice.
  const scoringOwn=actual&&race.source==='lmu'&&race.fieldAvailable!==false&&own.surface!=null&&own.surface>=0&&bool(v.IsReplayPlaying)!==true;
  const scheduleOwn=(actual&&live&&ownFresh||scoringOwn)&&own.p!=null&&rawLap!=null;
  const coherent=rawLap!=null&&(own.completed==null||rawLap===own.completed+1||rawLap===0&&own.completed===0);
  const bridge=ref?.lapReconciled===true&&ref.rawLap===rawLap&&ref.lapDistPct===own.p&&lapNumber(ref.lap)!=null&&(own.completed==null||ref.lap===own.completed+1);
  const ownLap=scheduleOwn?(observedLap??(coherent?rawLap:bridge?ref.lap:null)):null;
  const lap=ownLap??(ref&&!actual?lapNumber(ref.rawLap??ref.lap):actual&&bool(v.IsReplayPlaying)===true?lapNumber(ref?.rawLap??ref?.lap):null);
  let lapsEstimate=limit==null?null:{value:limit,exact:true,by:'schedule'},lapsLeft=null,remBy=null,distanceReliable=false,distanceEstimated=false,finishState=null,completedLaps=null;
  let scheduleRem=limit!=null&&ownLap>=1&&ownLap<=limit?limit-(ownLap-1):null;
  const flags=native?(race.source==='demo'?0:flagBits(v.SessionFlags)):null;
  const running=Number.isSafeInteger(v.SessionState)&&v.SessionState===4&&(race.source==='lmu'||flags!=null&&!(flags&1));
  if(fuel&&fuel.finishState==='finished'){
    lapsLeft=0;remBy='finished';distanceReliable=true;finishState='finished';scheduleRem=0;
    // The raw started-lap ordinal advances at the finish line. Preserve it
    // separately, but display the completed race distance, not a cooldown lap.
    completedLaps=observedLap>=1?observedLap-1:null;
  }else if(fuel&&fuel.finishState==='closing'){
    lapsLeft=distance(fuel.remLaps);remBy=fuel.remBy;distanceReliable=fuel.distanceReliable===true;distanceEstimated=fuel.distanceEstimated===true||!distanceReliable;finishState='closing';
  }else if(fuel&&fuel.finishState==='uncertain'){
    finishState='uncertain';
  }else if(fuel&&running&&race.kind==='race'){
    lapsLeft=distance(fuel.remLaps);if(lapsLeft===0)lapsLeft=null;
    if(lapsLeft!=null){remBy=fuel.remBy;distanceReliable=fuel.distanceReliable===true;distanceEstimated=fuel.distanceEstimated===true||!distanceReliable;finishState='racing';}
  }else if(scheduleOwn&&running&&race.kind==='race'&&ownLap>=1){
    const p=own.p,lap=ownLap,canonical={...own.car,lap,rawLap,lapDistPct:p,totalDist:lap+p,inWorld:true,positionKnown:true};
    // Without a personal finish observation, a schedule-only value may be
    // useful during running, but zero never proves a completed driver's race.
    if(native&&ownFresh&&flags!=null){
      const view={...race,ref:canonical,cars:(race.cars||[]).map(c=>c.carIdx===canonical.carIdx?canonical:c)};
      const ownPace=paceOf(canonical);
      const r=remainingLaps(view,{logicalLap:lap,finishState:'racing'},p,ownPace,flags);
      // A time projection without actual own and overall leader pace/phase
      // is only a speculative Fuel fallback. With no Fuel observation, HUD
      // can instead show a known schedule or explicit unknown.
      const leader=view.cars.find(c=>c.overallPos===1&&c.inWorld===true&&c.positionKnown!==false&&Number.isFinite(c.lapDistPct)&&c.lapDistPct>=0&&c.lapDistPct<=1&&lapNumber(Object.hasOwn(c,'rawLap')?c.rawLap:c.lap)!=null)
        ??(view.cars.length===1&&view.cars[0].carIdx===canonical.carIdx?canonical:null);
      const timedPace=ownPace.time!=null&&leader!=null&&paceOf(leader).time!=null;
      if(distance(r.laps)>0&&(r.by!=='time'||timedPace)){
        lapsLeft=r.laps;
        const scheduled=limit!=null?limit-(lap-1)-p:null;
        remBy=r.by==='laps'&&scheduled!=null&&Math.abs(r.laps-scheduled)<1e-8?'schedule':r.by;
        distanceEstimated=true;finishState='racing';
      }
    }
    if(lapsLeft==null&&limit!=null){const scheduled=limit-(lap-1)-p;if(scheduled>0){lapsLeft=scheduled;remBy='schedule';distanceEstimated=true;finishState='racing';}}
  }
  // A timed total is the own completed distance plus remaining distance to a
  // valid own line, never started-lap ordinal plus remaining clock/pace.
  if(limit==null&&finishState==='finished'&&completedLaps!=null)lapsEstimate={value:completedLaps,exact:true,by:'finished'};
  else if(limit==null&&lapsLeft!=null&&ownLap>=1&&own.p!=null){
    const projected=(ownLap-1)+own.p+lapsLeft;
    if(Number.isFinite(projected)&&projected>0)lapsEstimate={value:projected,exact:false,by:remBy};
  }
  return{lap,completedLaps,lapsEstimate,lapsLeft,scheduleRem,remBy,distanceReliable,distanceEstimated,finishState};
}
module.exports={canonicalOwnView,ownHud,matchedFuel,finishInfo};
