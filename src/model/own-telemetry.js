// Authoritative own-car SDK scalar telemetry. The CarIdx arrays are an
// independently updated scoring/field view, not a second own physics clock.
// An explicitly present invalid scalar is unknown, never repaired with stale
// scoring data or defaults. Only genuinely supplied, valid array entries can
// stand in for absent scalar variables.
const numericPct=x=>Number.isFinite(x)&&x>=0&&x<=1?x:null;
const lapNumber=x=>Number.isSafeInteger(x)&&x>=0?x:null;
const trackSurface=x=>Number.isInteger(x)&&x>=-1&&x<=3?x:null;
const bool=x=>x===true||x===1?true:x===false||x===0?false:null;
const flagBits=x=>Number.isInteger(x)&&x>=-0x80000000&&x<=0xffffffff?x>>>0:null;
function readOwnTelemetry(race){
  const v=race?.vars||{},player=lapNumber(v.PlayerCarIdx);
  const car=player==null?null:race.ref?.carIdx===player?race.ref:
    race.cars?.find(c=>c.carIdx===player)??null;
  const scalar={};
  const get=(name,field,array,validate)=>{
    scalar[name]=Object.hasOwn(v,field);
    const value=scalar[name]?v[field]:player!=null?v[array]?.[player]:undefined;
    return validate(value);
  };
  return {player,car,scalar,
    p:get('p','LapDistPct','CarIdxLapDistPct',numericPct),
    rawLap:get('rawLap','Lap','CarIdxLap',lapNumber),
    completed:get('completed','LapCompleted','CarIdxLapCompleted',lapNumber),
    surface:get('surface','PlayerTrackSurface','CarIdxTrackSurface',trackSurface),
    pit:get('pit','OnPitRoad','CarIdxOnPitRoad',bool),
    onTrack:bool(v.IsOnTrack),incident:lapNumber(v.PlayerCarMyIncidentCount)};
}
function routeKnown(own){
  return own.onTrack===true&&own.surface!=null&&own.surface>=0&&own.pit!=null;
}
module.exports={readOwnTelemetry,routeKnown,bool,lapNumber,flagBits};
