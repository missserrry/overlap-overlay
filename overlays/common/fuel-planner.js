// One pure fuel plan in litres/laps, used by server and per-window renderer.
// No state, wall clock, display rounding or live game commands.
export const FUEL_DEFAULTS = {strategy:'avg3',margin:.5,planLaps:10};
const STRATEGIES = new Set(['avg3','l10','l5','avg','max','min','last']);
const EPS=1e-8;
const finite=(x)=>Number.isFinite(x)?x:null;
const nonnegative=(x)=>Number.isFinite(x)&&x>=0?x:null;
const positive=(x)=>Number.isFinite(x)&&x>0?x:null;
const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
const deficit=(need,fuel)=>Math.max(need-fuel,0)<=EPS?0:need-fuel;
export function normalizeFuelPlan(settings={}){
  return {
    strategy:STRATEGIES.has(settings.strategy)?settings.strategy:FUEL_DEFAULTS.strategy,
    margin:clamp(Math.round((finite(settings.margin)??FUEL_DEFAULTS.margin)*2)/2,0,3),
    planLaps:clamp(Math.round(finite(settings.planLaps)??FUEL_DEFAULTS.planLaps),1,60),
  };
}
function idealStops(need,fuel,tank,reserve){
  const add=deficit(need,fuel);
  if(!add)return 0;
  if(tank==null||reserve>tank+EPS)return null;
  return Math.ceil(Math.max(0,add-EPS)/tank);
}
// Conditional line-only model, NOT actual pit entry. A stop at each allowed
// crossing is possible in this model; fill to capacity at the latest reachable
// crossing to minimize count. No crossing at/after the finish can refuel the race.
function lineStops(distance,rate,fuel,tank,reserve,toLine,forceFirst=false){
  if(distance==null||fuel==null)return null;
  if(distance===0&&reserve===0)return 0;
  if(rate==null)return null;
  if(!deficit(distance*rate+reserve,fuel))return 0;
  if(tank==null||reserve>tank+EPS||toLine==null||toLine<=0||toLine>=distance-EPS)return null;
  const lastN=Math.ceil(distance-toLine-EPS)-1;
  if(lastN<0||lastN>1000)return null;
  let at=0, next=0, remaining=fuel, count=0;
  while(deficit((distance-at)*rate+reserve,remaining)>0){
    // Crossing index and furthest reachable from last stop.
    const last=Math.min(lastN,Math.floor(at+remaining/rate-toLine+EPS));
    const i=forceFirst&&count===0?next:last;
    if(i<next||i>last)return null;
    at=toLine+i; remaining=tank; next=i+1; count++;
  }
  return count;
}
export function planFuel(frame={},settings={}){
  const opts=normalizeFuelPlan(settings);
  const fuel=nonnegative(frame.fuel), capacity=positive(frame.tank);
  const tank=capacity!=null&&fuel!=null&&fuel<=capacity+0.05?capacity:null;
  const rate=positive(frame.usage?.[opts.strategy])??positive(frame.perLap);
  const finishState=['closing','finished','uncertain'].includes(frame.finishState)?frame.finishState:'racing';
  const finished=finishState==='finished';
  const closing=finishState==='closing';
  const uncertain=finishState==='uncertain';
  const planned=!finished&&!closing&&!uncertain&&['practice','qualify','other'].includes(frame.kind);
  const distance=finished?0:uncertain?null:planned?opts.planLaps:nonnegative(frame.remLaps);
  const fraction=nonnegative(frame.lapPct), p=fraction!=null&&fraction<=1?fraction:null;
  const toLine=p!=null?1-p:null;
  const stale=frame.stale===true||frame.available===false||frame.active===false;
  const usable=!stale&&fuel!=null;
  // A rate measured over at least three consistent own full laps is useful for
  // a recommendation; history/partial/current changing conditions remain estimates.
  const confident=usable&&frame.source==='laps'&&frame.samples>=3&&!frame.unstable&&
    frame.rateReliable!==false&&(planned||frame.distanceReliable===true||closing)&&!uncertain;
  const estimated=!finished&&rate!=null&&(frame.distanceEstimated===true||!confident);
  const physicalNeed=usable?(finished?0:rate!=null&&distance!=null?distance*rate:null):null;
  const endBalance=physicalNeed!=null?fuel-physicalNeed:null;
  const physicalShortfall=physicalNeed!=null?deficit(physicalNeed,fuel):null;
  const targetReserve=physicalNeed!=null?(closing||finished?0:opts.margin*rate):null;
  const reserveShortfall=targetReserve!=null?deficit(targetReserve,Math.max(0,endBalance)):null;
  const targetNeed=physicalNeed!=null?physicalNeed+targetReserve:null;
  const targetAdditional=targetNeed!=null?deficit(targetNeed,fuel):null;
  const lapsOfFuel=usable&&rate!=null?fuel/rate:null;
  const fuelToLine=usable&&rate!=null&&toLine!=null&&!finished?toLine*rate:finished?0:null;
  const nextLineReachable=fuelToLine!=null&&usable?fuel+EPS>=fuelToLine:null;
  const roomNow=usable&&tank!=null?Math.max(tank-fuel,0):null;
  const fitsNow=targetAdditional===0?true:targetAdditional!=null&&roomNow!=null?targetAdditional<=roomNow+EPS:null;
  const ifAddNow=targetAdditional!=null&&roomNow!=null?Math.min(targetAdditional,roomNow):null;
  const physicalStopsMinimum=physicalNeed!=null?idealStops(physicalNeed,fuel,tank,0):null;
  const stopsMinimumIdeal=targetNeed!=null?idealStops(targetNeed,fuel,tank,targetReserve):null;
  const stopsIfNextLine=targetNeed!=null?lineStops(distance,rate,fuel,tank,targetReserve,toLine,true):null;
  const stopsAtLines=targetNeed!=null?lineStops(distance,rate,fuel,tank,targetReserve,toLine):null;
  const physicalStopsAtLines=physicalNeed!=null?lineStops(distance,rate,fuel,tank,0,toLine):null;
  const canFinish=physicalShortfall!=null?physicalShortfall===0:null;
  const canMeetReserve=targetAdditional!=null?targetAdditional===0:null;
  const physicalStatus=physicalShortfall==null?'unknown':physicalShortfall>0?'shortfall':reserveShortfall>0?'reserve_only':'enough';
  const status=!usable?'unknown':finished?'finished':uncertain?'unknown':rate==null?'learning':distance==null?'unknown':!confident?'estimate':physicalStatus;
  const lowActual=usable&&(tank!=null&&fuel/tank<.02||rate!=null&&fuel<=EPS);
  // Measured deficit does not establish pit entry or legality. After checkered,
  // keep physical balance only; do not generate pit/save directives.
  const advice=confident&&!closing&&!finished&&!uncertain&&distance>0;
  const targetUsage=advice&&distance+opts.margin>0?fuel/(distance+opts.margin):null;
  const savingPerLap=targetUsage!=null?Math.max(rate-targetUsage,0):null;
  const liveDelta=targetUsage!=null&&nonnegative(frame.lapUsed)!=null&&p!=null?frame.lapUsed-targetUsage*p:null;
  const pitSelected=nonnegative(frame.pitSelected);
  const pitAdd=usable&&frame.pitEnabled===true&&pitSelected!=null&&roomNow!=null?Math.min(pitSelected,roomNow):null;
  const pitPhysicalShortfall=advice&&pitAdd!=null&&physicalShortfall!=null?deficit(physicalShortfall,pitAdd):null;
  const pitReserveShortfall=advice&&pitAdd!=null&&targetAdditional!=null?deficit(targetAdditional,pitAdd):null;
  return {
    ...opts, fuel,tank,perLap:rate,finishState,planned,remLaps:distance,estimated,confident,status,physicalStatus,lowActual,
    physicalNeed,physicalShortfall,endBalance,targetReserve,reserveShortfall,targetNeed,targetAdditional,canFinish,canMeetReserve,
    lapsOfFuel,toLineLaps:toLine,fuelToLine,nextLineReachable,roomNow,fitsNow,ifAddNow,
    physicalStopsMinimum,stopsMinimumIdeal,stopsIfNextLine,stopsAtLines,physicalStopsAtLines,
    advice,targetUsage,savingPerLap,liveDelta,pitAdd,pitPhysicalShortfall,pitReserveShortfall,
    // Legacy aliases are physical shortage/requirement, never a hidden buffer.
    fuelToFinish:physicalNeed,fuelToAdd:physicalShortfall,fuelAtFinish:endBalance,stopsRemaining:physicalStopsAtLines,
  };
}
