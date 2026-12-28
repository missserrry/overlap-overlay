// Authoritative observation clocks, not update/receipt clocks. The same
// primitive underlies old timing and each source-specific live domain.
const {sessionKey}=require('./progress');
const {readOwnTelemetry,bool}=require('./own-telemetry');
const {performance}=require('node:perf_hooks');
const STALE_MS=1000;
const actual=(n)=>Number.isFinite(n);
class ObservationClock{
  constructor(allocateGeneration=null){this.seq=0;this.generation=0;this.allocateGeneration=allocateGeneration;this.clear();}
  clear(){this.key=null;this.last=null;this.ready=false;this.expired=false;this.dead=null;}
  tombstone(now=performance.now(),force=false){
    if(force||!this.dead){this.generation=this.allocateGeneration?this.allocateGeneration():this.generation+1;this.dead={generation:this.generation,seq:++this.seq,at:now};}
    return{generation:this.dead.generation,seq:this.dead.seq,ageMs:Math.max(now-this.dead.at,0)};
  }
  observe(key,stamp,now=performance.now(),{valid=true,sourceAt=now,timeIndex=stamp?.length-1,maxGap=2}={}){
    if(!valid||!key||!stamp?.length||!stamp.every(actual)){
      const reset=this.key!=null,dead=this.dead;this.clear();this.dead=dead;return{fresh:false,reset,reason:'invalid-source',barrier:this.tombstone(now,reset)};
    }
    const old=this.last;
    const rewind=old&&stamp.some((x,i)=>x<old.stamp[i]);
    const accept=(first,reset,reason)=>{
      if(first){this.generation=this.allocateGeneration?this.allocateGeneration():this.generation+1;this.expired=false;}
      this.key=key;this.dead=null;this.last={stamp:stamp.slice(),at:Math.min(now,sourceAt),seq:++this.seq};this.ready=!first;
      const frame={generation:this.generation,seq:this.seq,ageMs:Math.max(now-this.last.at,0)};
      return{fresh:!first,first,isNew:!first,reset,valid:true,reason,frame:first?null:frame,observation:frame,barrier:first?frame:null,at:this.last.at};
    };
    if(key!==this.key||!old||rewind)return accept(true,old!=null,'awaiting-new-frame');
    const age=now-old.at,advance=stamp.every((x,i)=>x>old.stamp[i]);
    if(advance){
      const sourceGap=timeIndex!=null&&stamp[timeIndex]-old.stamp[timeIndex]>maxGap;
      const reset=age>=STALE_MS||sourceGap||!this.ready&&this.expired;
      this.expired=false;
      return accept(reset,reset,reset?'input-gap':null);
    }
    if(age>=STALE_MS){
      const reset=this.ready;this.ready=false;this.expired=true;
      return{fresh:false,reset,valid:true,reason:'stale-source',at:old.at,barrier:this.tombstone(now,reset)};
    }
    const sameTime=stamp.every((x,i)=>x===old.stamp[i]);
    return{fresh:this.ready,isNew:false,sameTime,valid:true,reason:sameTime?'duplicate-frame':'clock-mismatch',
      frame:this.ready?{generation:this.generation,seq:old.seq,ageMs:Math.max(age,0)}:null,barrier:this.ready?null:{generation:this.generation,seq:old.seq,ageMs:Math.max(age,0)},at:old.at};
  }
}
// Compatibility: independent timing model tests and older callers use the
// identical primitive. Production routes use SourceFreshness, not a second
// separate timing clock.
class TimingFreshness extends ObservationClock{
  observe(snap,race,now=performance.now()){
    const v=snap?.vars||{},ref=race?.ref;
    const valid=snap?.connected===true&&race&&['iracing','demo'].includes(snap.source)&&
      Number.isFinite(v.SessionTime)&&Number.isSafeInteger(snap.tick)&&Number.isInteger(v.PlayerCarIdx)&&
      v.PlayerCarIdx>=0&&ref?.carIdx===v.PlayerCarIdx&&!v.IsReplayPlaying&&!v.IsInGarage&&bool(v.IsOnTrack)!==false;
    const key=valid?JSON.stringify([sessionKey(snap),v.PlayerCarIdx,ref?.userId,ref?.name,ref?.carId,ref?.number]):null;
    return super.observe(key,[snap?.tick,v.SessionTime],now,{valid});
  }
}
function ownerFor(snap){
  const v=snap?.vars||{},i=v.PlayerCarIdx;
  if(!Number.isSafeInteger(i)||i<0)return null;
  const list=snap.session?.DriverInfo?.Drivers;
  if(!Array.isArray(list))return null;
  const matches=list.filter(d=>d.CarIdx===i&&bool(d.IsSpectator)!==true&&bool(d.CarIsPaceCar)!==true);
  if(matches.length!==1)return null;
  const d=matches[0];
  return {carIdx:i,userId:d.DriverUserID??d.UserID??null,name:d.UserName??null,
    carId:d.CarPath??d.CarID??null,nativeCarId:d.CarID??null,number:d.CarNumber??null};
}
class SourceFreshness{
  constructor(){
    // One monotonically ordered epoch space per server, even when a channel
    // changes from native own to LMU joint. Lower generations are always old.
    this.generation=0;this.source=null;const next=()=>++this.generation;
    this.scoring=new ObservationClock(next);this.own=new ObservationClock(next);this.joint=new ObservationClock(next);this.ownScalars=null;
  }
  clear(){this.scoring.clear();this.own.clear();this.joint.clear();this.ownScalars=null;this.source=null;}
  observe(snap,now=performance.now()){
    const v=snap?.vars||{},source=snap?.source,connected=snap?.connected===true&&!!snap.session;
    const sourceChanged=this.source!=null&&source!==this.source;this.source=source;
    const native=source==='iracing'||source==='demo',lmu=source==='lmu';
    const meta=snap?.sourceTiming;
    const fieldValid=connected&&(native&&Number.isSafeInteger(snap.tick)&&actual(v.SessionTime)||
      lmu&&meta?.inRealtime===true&&meta.phase!==9&&actual(meta.scoringET));
    const key=connected?sessionKey(snap):null;
    const fieldStamp=lmu?[meta?.scoringET]:[snap?.tick,v.SessionTime];
    const scoring=this.scoring.observe(key,fieldStamp,now,{valid:fieldValid});
    if(sourceChanged&&!scoring.valid){scoring.barrier=this.scoring.tombstone(now,true);scoring.reset=true;}
    const owner=ownerFor(snap),own=readOwnTelemetry({vars:v,ref:owner});
    const live=connected&&owner&&bool(v.IsReplayPlaying)!==true&&bool(v.IsInGarage)!==true&&
      !(v.PlayerCarTowTime>0)&&own.onTrack!==false&&own.surface!==-1&&(own.onTrack===true||own.surface!=null&&own.surface>=0);
    const ownValid=!!(live&&(native&&fieldValid||
      lmu&&meta?.inRealtime===true&&meta.phase!==9&&meta.ownMatched===true&&meta.garage===false&&
      Number.isSafeInteger(meta.vehicleId)&&meta.vehicleId>=0&&actual(meta.ownET)));
    const ownKey=ownValid?JSON.stringify([key,owner,lmu?meta.vehicleId:null]):null;
    const ownStamp=lmu?[meta?.ownET]:fieldStamp;
    // A same native physics stamp may contain an asynchronous stock-array
    // catch-up; ignore those arrays. Contradictory authoritative own scalars
    // are not a fresh observation, and must not keep old Fuel/Pit advice.
    const raw={p:own.scalar.p?own.p:undefined,lap:own.scalar.rawLap?own.rawLap:undefined,
      completed:own.scalar.completed?own.completed:undefined,pit:own.scalar.pit?own.pit:undefined,
      surface:own.scalar.surface?own.surface:undefined,fuel:Object.hasOwn(v,'FuelLevel')?Number.isFinite(v.FuelLevel)&&v.FuelLevel>=0?v.FuelLevel:null:undefined};
    const old=this.own.last,before=this.ownScalars;
    const same=native&&ownValid&&this.own.key===ownKey&&old&&ownStamp[1]===old.stamp[1];
    const conflict=(a,b)=>a!==undefined&&b!==undefined&&(a==null||b==null?a!==b:
      typeof a==='number'&&typeof b==='number'?(!Number.isFinite(a)||!Number.isFinite(b)||Math.abs(a-b)>1e-8):a!==b);
    const badCounter=(a,b)=>a!==undefined&&b!==undefined&&(a==null||b==null?a!==b:
      Math.abs(a-b)>1||a!==b&&before.p>.2&&before.p<.8);
    let player;
    if(same&&before&&(['p','fuel','pit','surface'].some(k=>conflict(raw[k],before[k]))||badCounter(raw.lap,before.lap)||badCounter(raw.completed,before.completed))){
      this.own.clear();this.ownScalars=null;player={fresh:false,reset:true,reason:'contradictory-own-scalar',barrier:this.own.tombstone(now,true)};
    }else{
      player=this.own.observe(ownKey,ownStamp,now,{valid:ownValid});
      if(player.first||player.isNew)this.ownScalars=raw;
      else if(!ownValid)this.ownScalars=null;
    }
    if(sourceChanged&&!player.valid){player.barrier=this.own.tombstone(now,true);player.reset=true;}
    let joint=player;
    if(lmu){
      // A joint model needs both accepted observations to advance since the
      // previous joint publication. A slower scoring source is not starved by
      // faster own telemetry; age is the older of the consumed observations.
      const sc=this.scoring.last,pl=this.own.last;
      const good=scoring.valid===true&&player.valid===true&&sc&&pl&&now-sc.at<STALE_MS&&now-pl.at<STALE_MS;
      const stamp=good?[sc.seq,pl.seq]:[];
      const k=good?JSON.stringify([ownKey,this.scoring.generation,this.own.generation]):null;
      joint=this.joint.observe(k,stamp,now,{valid:!!good,timeIndex:null,sourceAt:good?Math.min(sc.at,pl.at):now});
      if(joint.frame&&joint.frame.ageMs>=STALE_MS){
        this.joint.clear();joint={fresh:false,reset:true,reason:'stale-joint-input',barrier:this.joint.tombstone(now,true)};
      }
      if(sourceChanged&&!joint.valid){joint.barrier=this.joint.tombstone(now,true);joint.reset=true;}
    }else this.joint.clear();
    return{scoring,own:player,joint,owner,source};
  }
}
module.exports={ObservationClock,TimingFreshness,SourceFreshness,STALE_MS,ownerFor};
