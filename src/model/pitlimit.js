// A GO requires an observed own live, forward, continuous TRUE -> FALSE pit
// transition. Unknown flags, tow/replay, stall/garage and unobserved jumps
// cannot prove an exit. Presentation expiry uses genuine observation time.
const {performance}=require('node:perf_hooks');
const {readOwnTelemetry,routeKnown,bool,flagBits}=require('./own-telemetry');
const {trackLengthM}=require('./common');
const STALL=1,APPROACH=2,TRACK=3,MAX_GAP=1.5;
function limitKph(text){
  const m=String(text??'').trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(kph|km\/h|mph)$/i);
  if(!m)return null;
  const n=Number(m[1]);return Number.isFinite(n)&&n>0?n*(m[2].toLowerCase()==='mph'?1.609344:1):null;
}
class PitTracker{
  constructor(){this.reset();}
  reset(){this.key=null;this.prev=null;this.exit=null;this.exitLane=false;this.cache=null;}
  tick(race,now=performance.now()){
    const v=race?.vars||{},own=readOwnTelemetry(race),ref=own.car,t=v.SessionTime;
    const valid=ref&&routeKnown(own)&&own.surface!==STALL&&own.onTrack===true&&
      bool(v.IsReplayPlaying)!==true&&bool(v.IsInGarage)!==true&&!(v.PlayerCarTowTime>0)&&
      !(Number.isFinite(v.Gear)&&v.Gear<0)&&Number.isFinite(t);
    if(!valid){this.reset();return {active:false,available:false,reason:'unknown-pit-route'};}
    const key=JSON.stringify([race.source,race.fuelSessionKey,race.kind,race.trackIdentity,own.player,ref.userId,ref.name,ref.number,ref.carId]);
    const speed=Number.isFinite(v.Speed)&&v.Speed>=0?v.Speed*3.6:null,limit=limitKph(race.pitSpeedLimit),bits=flagBits(v.EngineWarnings);
    const prev=this.prev,dt=prev?t-prev.t:null;
    if(prev&&key===this.key&&dt===0){
      if(prev.pit!==own.pit||prev.surface!==own.surface||own.p!=null&&prev.p!=null&&Math.abs(own.p-prev.p)>1e-8){
        this.reset();return{active:false,available:false,reason:'contradictory-pit-frame'};
      }
      return this.cache;
    }
    const length=trackLengthM(race);
    const wrap=prev?.p>.8&&own.p!=null&&own.p<.2;
    const step=prev?.p!=null&&own.p!=null?own.p-prev.p+(wrap?1:0):null;
    const speedBound=prev&&Number.isFinite(prev.speed)&&Number.isFinite(speed)&&dt>0?Math.max(prev.speed,speed)/3.6*dt+20*dt*dt+2:Infinity;
    const continuous=prev&&key===this.key&&dt>0&&dt<=MAX_GAP&&now>=prev.at&&now-prev.at<1000&&
      length>0&&step!=null&&step>=0&&step*length<=Math.min(150*dt+2,speedBound)&&
      (own.rawLap==null||prev.rawLap==null||Math.abs(own.rawLap-prev.rawLap)<=1)&&
      (own.completed==null||prev.completed==null||Math.abs(own.completed-prev.completed)<=1);
    if(!continuous){this.exit=null;this.exitLane=false;}
    if(continuous&&step>0&&speed>0&&prev.pit===true&&own.pit===false&&
      (prev.surface===APPROACH||prev.surface===TRACK)&&(own.surface===TRACK||own.surface===APPROACH)){
      this.exit={t,at:now};this.exitLane=true;
    }
    if(own.pit===true||own.surface!==TRACK&&own.surface!==APPROACH){this.exit=null;this.exitLane=false;}
    if(own.surface!==APPROACH)this.exitLane=false;
    const sinceExit=this.exit?Math.max((t-this.exit.t)*1000,now-this.exit.at):null;
    let mode='hidden';
    if(own.pit===true||own.surface===APPROACH&&!this.exitLane)mode='limit';
    else if(sinceExit!=null&&sinceExit<30000&&(own.surface===TRACK||this.exitLane))mode='exit';
    if(sinceExit!=null&&sinceExit>=30000){this.exit=null;this.exitLane=false;}
    this.key=key;this.prev={t,at:now,speed,p:own.p,rawLap:own.rawLap,completed:own.completed,pit:own.pit,surface:own.surface};
    this.cache={active:true,available:true,mode,speed,limit,limiter:bits==null?null:(bits&0x10)!==0,
      overSpeed:speed!=null&&limit!=null?speed-limit:null,imperial:v.DisplayUnits===0,sinceExit};
    return this.cache;
  }
}
const defaultTracker=new PitTracker();
function buildPit(race,now){return defaultTracker.tick(race,now);}
function resetPit(){defaultTracker.reset();}
module.exports={PitTracker,buildPit,resetPit,limitKph};
