// Multi-class projection: time to catch along a confirmed common route, not
// the existing gap or a collision verdict. Even measured rates are forecasts.
const {trackLengthM}=require('./common');
const {ownContext,field,projection,measuredSpeed,usablePace}=require('./proximity');
const knownClass=id=>Number.isSafeInteger(id)&&id>0;
function buildTraffic(race){
  const own=ownContext(race),ref=own.ref,length=trackLengthM(race);
  if(!own.live||!own.route||own.p==null||!(race.classes?.size>=2)||!knownClass(ref?.classId))return{active:false,available:false,reason:'unknown-route'};
  const lapOf=c=>[c.classEstLap,c.bestLap,c.lastLap].map(n=>usablePace(n,length)).find(n=>n!=null)??null;
  const myLap=lapOf(ref),ownSpeed=Math.abs(ref.lapDistPct-own.p)<=1e-8?measuredSpeed(ref.trackSpeed):null,f=field(race,own);
  let behind=null,ahead=null,uncertain=f.uncertain;
  for(const c of f.cars){
    if(!knownClass(c.classId)){uncertain=true;continue;}if(c.classId===ref.classId)continue;
    const x=projection(race,own,c);if(!x){uncertain=true;continue;}
    const speed=measuredSpeed(c.trackSpeed),measured=length>0&&ownSpeed!=null&&speed!=null;
    const lap=lapOf(c);
    const rate=measured?(speed-ownSpeed)/length:lap!=null&&myLap!=null?1/lap-1/myLap:null;
    if(!Number.isFinite(rate)){uncertain=true;continue;}
    const d=x.fraction;
    if(Math.abs(d)<=1e-9)continue;
    if(Math.abs(Math.abs(d)-.5)<=1e-9){uncertain=true;continue;} // no unique near direction at half a lap
    if(d<0&&rate>1e-9){const eta=-d/rate;if(Number.isFinite(eta)&&(!behind||eta<behind.eta))behind=pack(c,eta,-d,length,measured);}
    if(d>0&&rate< -1e-9){const eta=d/-rate;if(Number.isFinite(eta)&&(!ahead||eta<ahead.eta))ahead=pack(c,eta,d,length,measured);}
  }
  return{active:true,available:true,uncertain,behind,ahead};
}
function pack(c,eta,d,length,measured){
  const distanceM=length>0?d*length:null;
  return{className:c.className,color:c.classColor,number:c.number,eta,gap:distanceM,distanceM,estimated:true,method:measured?'closing-rate':'lap-pace'};
}
module.exports={buildTraffic};
