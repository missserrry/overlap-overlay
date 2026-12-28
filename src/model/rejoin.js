// Rejoin forecasts arrival at the player's projected track location. A
// qualitative native side report is independently occupied, not a time gap.
const {trackLengthM}=require('./common');
const {ProgressTracker,lapPace}=require('./progress');
const {ownContext,sideOccupancy,field,projection,measuredSpeed,usablePace}=require('./proximity');
const MAX_BEHIND=30,MAX_CARS=3;
const fallback=new ProgressTracker();
function buildRejoin(race){
  const own=ownContext(race),v=own.vars,len=trackLengthM(race),side=sideOccupancy(own);
  if(!own.live||race.kind==='race'&&!(v.SessionState>=4)){fallback.reset();return{active:false};}
  const occupied=side.sideState==='occupied';
  const speed=Number.isFinite(v.Speed)&&v.Speed>=0?v.Speed*3.6:null;
  const onTrack=own.pit!==true&&own.surface!==1;
  const base={active:true,available:true,close:occupied,...side,speed,onTrack,cars:[],uncertain:true,longitudinalUncertain:true};
  if(own.pit===true||own.surface===1||!own.rejoinRoute||own.p==null||!(len>0))return base;
  let entries=race.cars||[],ref=own.ref;
  if(!race.progressTracker&&Number.isFinite(v.SessionTime)){
    entries=entries.map(c=>c.carIdx===own.player?{...c,lapDistPct:own.p,inWorld:true,positionKnown:true,trackSurface:own.surface,onPitRoad:own.pit,pitKnown:true}:{...c});
    fallback.update({source:own.source,vars:v,session:{WeekendInfo:{SubSessionID:race.fuelSessionKey,TrackName:race.trackKey,TrackLength:race.trackLength}}},entries);
    ref=entries.find(c=>c.carIdx===own.player)||ref;
  }
  // A true zero physical velocity is zero longitudinal velocity. A positive
  // raw Speed has no direction, so a warm signed track slope is preferred.
  const measured=Math.abs(ref.lapDistPct-own.p)<=1e-8?measuredSpeed(ref.trackSpeed):null;
  const ownV=speed===0?0:measured??(speed!=null&&v.Gear!==-1?speed/3.6:null);
  const ownMeasured=own.route&&(measured!=null||speed===0);
  const f=field({...race,cars:entries},own);let close=occupied,longitudinalUncertain=f.uncertain||ownV==null||!own.route;
  const sideCount=(side.sideSignal.left??0)+(side.sideSignal.right??0);
  const observedSideCandidates=sideCount?f.cars.filter(c=>{const x=projection(race,own,c);return x&&Number.isFinite(x.distanceM)&&Math.abs(x.distanceM)<=9;}).length:0;
  if(sideCount&&(observedSideCandidates<sideCount||f.uncertain))return {...base,uncertain:true};
  const cars=[];
  for(const c of f.cars){
    const x=projection(race,own,c);if(!x||!Number.isFinite(x.distanceM)){longitudinalUncertain=true;continue;}
    const d=x.distanceM;
    if(sideCount&&Math.abs(d)<=9)continue; // native occupied, identity/position not known
    if(Math.abs(d)<1){close=true;continue;}
    const actual=measuredSpeed(c.trackSpeed);
    if(d>=0){if(actual==null||actual<0)longitudinalUncertain=true;continue;}
    const pace=usablePace(lapPace(c),len),rivalV=actual??(pace==null?null:len/pace);
    if(rivalV==null||ownV==null){longitudinalUncertain=true;continue;}
    const method=actual==null?'lap-pace':!own.route?'off-track-projection':!ownMeasured?'speed-magnitude':'closing-rate';
    const reliable=method==='closing-rate';
    const closing=rivalV-ownV;
    if(!reliable)longitudinalUncertain=true; // class pace cannot certify non-approach
    if(closing<=1e-6)continue;
    const time=-d/closing;
    if(!Number.isFinite(time)||time>MAX_BEHIND)continue;
    cars.push({number:c.number,name:c.name,color:c.classColor,dist:Math.round(-d),distanceM:-d,time,speed:rivalV*3.6,
      estimated:true,method,rateMeasured:reliable});
  }
  cars.sort((a,b)=>a.time-b.time);
  const selected=cars.slice(0,MAX_CARS),firstMeasured=cars.find(c=>c.rateMeasured);
  if(firstMeasured&&!selected.includes(firstMeasured)){selected[selected.length-1]=firstMeasured;selected.sort((a,b)=>a.time-b.time);}
  const uncertain=longitudinalUncertain||side.sideState==='unknown'||side.sideState==='unsupported';
  return{...base,close,uncertain,longitudinalUncertain,cars:selected};
}
module.exports={buildRejoin};
