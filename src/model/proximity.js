// Shared proximity validity. Native side occupancy and projected track
// distance are independent observations; neither proves physical clearance.
const {readOwnTelemetry,bool}=require('./own-telemetry');
const {validPct,signedArc}=require('./progress');
const {trackLengthM}=require('./common');
const {pitStatus,rivalRoute}=require('./route-status');
const NATIVE=new Set(['iracing','demo']);
const SIDES={1:[0,0],2:[1,0],3:[0,1],4:[1,1],5:[2,0],6:[0,2]};
function sourceOf(race){
  if(race?.source)return race.source;
  try{const a=JSON.parse(race?.fuelSessionKey);if(Array.isArray(a))return a[0];}catch{}
  return null;
}
function ownContext(race){
  const v=race?.vars||{},source=sourceOf(race),o=readOwnTelemetry(race),ref=race?.ref;
  const live=!!(ref&&o.car&&o.player===ref.carIdx&&['iracing','demo','lmu'].includes(source)&&
    bool(v.IsReplayPlaying)!==true&&bool(v.IsInGarage)!==true&&!(v.PlayerCarTowTime>0)&&o.surface!==-1&&
    o.onTrack!==false&&(o.onTrack===true||o.surface!=null&&o.surface>=0));
  const route=live&&o.surface===3&&o.pit===false;
  const rejoinRoute=live&&(o.surface===0||o.surface===3)&&o.pit===false;
  return {...o,source,live,route,rejoinRoute,ref,vars:v};
}
function sideOccupancy(own){
  const code=own.vars?.CarLeftRight;
  const supported=NATIVE.has(own.source),counts=own.live&&supported&&Number.isInteger(code)?SIDES[code]:null;
  const known=Array.isArray(counts),left=known?counts[0]:null,right=known?counts[1]:null;
  return{spotter:known,sideSignal:{left,right},sideState:known?(left+right?'occupied':'clear'):supported?'unknown':'unsupported'};
}
// Raw native slots may exist before their roster description arrives. Do not
// attach an invented name, route or identity to that observation.
function unlistedActive(race,own){
  const v=own.vars,known=new Set((race?.cars||[]).map(c=>c.carIdx));known.add(own.player);
  const a=v.CarIdxTrackSurface||[],p=v.CarIdxLapDistPct||[],pit=v.CarIdxOnPitRoad||[];
  for(let i=0;i<Math.max(a.length||0,p.length||0);i++){
    if(known.has(i)||a[i]===-1||a[i]===1||bool(pit[i])===true)continue;
    if(Number.isInteger(a[i])&&a[i]>=0&&a[i]<=3||validPct(p[i]))return true;
  }
  return false;
}
function field(race,own){
  const cars=[];let uncertain=unlistedActive(race,own);
  for(const c of race?.cars||[]){
    if(c===own.ref||c.carIdx===own.player)continue;
    const route=rivalRoute(c);
    if(route==='unknown')uncertain=true;
    else if(route==='track')cars.push(c);
  }
  return{cars,uncertain};
}
function projection(race,own,c){
  const length=trackLengthM(race);
  if(own.p==null||!validPct(c.lapDistPct))return null;
  const fraction=signedArc(c.lapDistPct-own.p);
  if(!Number.isFinite(fraction))return null;
  return{fraction,distanceM:length>0?fraction*length:null};
}
const measuredSpeed=v=>Number.isFinite(v)&&Math.abs(v)<=150?v:null;
function usablePace(pace,len){return Number.isFinite(pace)&&pace>0&&(!(len>0)||len/pace<=150)?pace:null;}
module.exports={sourceOf,ownContext,sideOccupancy,pitStatus,rivalRoute,field,projection,measuredSpeed,usablePace};
