// iRacing native CarLeftRight is categorical occupancy, not relative 2D
// position. Do not attach a guessed vehicle identity, class or body overlap.
const {trackLengthM}=require('./common');
const {ownContext,sideOccupancy,field,projection}=require('./proximity');
const CAR_LENGTH=4.6; // generic length for explicitly approximate longitudinal gap only
const SIDE_ZONE=9,MAX_RANGE=45;
const slots=count=>Array.from({length:count??0},()=>({spotterOnly:true,d:null}));
function buildRadar(race){
  const own=ownContext(race),side=sideOccupancy(own),{left,right}=side.sideSignal;
  const supported=own.source==='iracing'||own.source==='demo';
  const base={carLength:CAR_LENGTH,left:slots(left),right:slots(right),front:null,rear:null,
    ...side,active:false,available:false,uncertain:true,longitudinalKnown:false};
  if(!own.live||!supported)return{...base,left:[],right:[],spotter:false,sideSignal:{left:null,right:null},sideState:supported?'unknown':'unsupported'};
  const length=trackLengthM(race),longitudinal=own.route&&own.p!=null&&length>0;
  const f=field(race,own),near=[];
  if(longitudinal)for(const car of f.cars){const x=projection(race,own,car);if(x&&Number.isFinite(x.distanceM)&&Math.abs(x.distanceM)<=MAX_RANGE)near.push({car,d:x.distanceM});}
  const count=(left??0)+(right??0);
  // Every candidate in the ambiguity band could account for the qualitative
  // side count. Never pick an arbitrary closest N and portray the rest as
  // separate cars. If the count is unaccounted for, suppress all ambiguous
  // longitudinal symbols rather than showing the same rival twice.
  const nearSide=near.filter(x=>Math.abs(x.d)<=SIDE_ZONE),accounted=count===0||nearSide.length>=count&&!f.uncertain;
  const candidates=count===0?near:accounted?near.filter(x=>Math.abs(x.d)>SIDE_ZONE):[];
  const shape=x=>x?{idx:x.car.carIdx,d:x.d,color:x.car.classColor,estimated:true}:null;
  const front=shape(candidates.filter(x=>x.d>1e-8).sort((a,b)=>a.d-b.d)[0]);
  const rear=shape(candidates.filter(x=>x.d< -1e-8).sort((a,b)=>b.d-a.d)[0]);
  const uncertain=!side.spotter||!longitudinal||f.uncertain||!accounted||candidates.some(x=>Math.abs(x.d)<=1e-8);
  return{...base,front,rear,active:!!(count||front||rear),available:side.spotter||longitudinal&&(!f.uncertain||near.length>0),
    uncertain,longitudinalKnown:longitudinal&&!f.uncertain&&accounted,reason:uncertain?'incomplete-surroundings':null};
}
function buildRadarBars(race){
  const own=ownContext(race),side=sideOccupancy(own),{left,right}=side.sideSignal;
  return{...side,left:slots(left),right:slots(right),active:!!((left??0)+(right??0)),
    available:side.spotter,uncertain:!side.spotter,reason:side.spotter?null:side.sideState};
}
module.exports={buildRadar,buildRadarBars,CAR_LENGTH};
