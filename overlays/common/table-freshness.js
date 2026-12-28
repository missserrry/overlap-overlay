// Relative/Standings consume one ordered scoring stream. Historic rows are
// explicitly non-live after 1s, never retained past 3s from the actual source
// observation; duplicate receipt or settings changes cannot restart this clock.
const STALE=1000,HOLD=3000;
const ownFields=['incidents','lap','completedLaps','lapsLeft','scheduleRem','remBy','distanceReliable','distanceEstimated','finishState','delta','deltaReference','fuel','oil','water','brakeBias'];
export function redactOwnInfo(info){
  if(!info)return info;const o={...info};for(const k of ownFields)o[k]=null;
  if(o.lapsEstimate?.exact!==true)o.lapsEstimate=null;
  return o;
}
function historicRow(r){return{...r,position:r.officialPosition??null,positionSource:r.officialPosition!=null?'historical-official':null,posChange:null,
  gap:null,int:null,estimated:false,distanceM:null,gapObservedAt:null,frontCrossedAt:null,lapDiff:null,lapState:'unknown',iratingDelta:null,iratingEstimated:false,
  status:null,isOutLap:false,onPitRoad:null,inWorld:null,tire:null,lapDelta:null,secDelta:null};}
export function redactTable(data){
  if(!data)return null;
  const info=data.info?Object.fromEntries(Object.keys(data.info).map(k=>[k,k==='weatherFresh'?false:null])):null;
  return{...data,stale:true,ownAvailable:false,info:info?{...info,stale:true}:null,sof:null,incidents:null,incidentLimit:null,session:null,lap:null,completedLaps:null,lapsEstimate:null,lapsLeft:null,classPos:null,secInfo:null,
    ...(data.rows?{rows:data.rows.map(historicRow)}:{}),...(data.classes?{classes:data.classes.map(c=>({...c,sof:null,sofEstimated:false,rows:c.rows.map(historicRow)}))}:{})};
}
export function redactTableOwn(data){
  if(!data)return data;
  const m={...data,ownAvailable:false,info:redactOwnInfo(data.info),incidents:null,lap:null,completedLaps:null,lapsLeft:null,scheduleRem:null,finishState:null};
  if(data.canonicalOwn===true&&data.rows)m.rows=data.rows.map(r=>({...r,gap:null,distanceM:null,gapObservedAt:null,frontCrossedAt:null,lapDiff:null,lapState:'unknown',estimated:false}));
  return m;
}
export function tableReceiver(onModel,{now=()=>performance.now(),timeout=STALE,hold=HOLD}={}){
  let generation=null,seq=null,model=null,lastAt=null,source=null,historyStamp=null;
  const valid=f=>Number.isSafeInteger(f?.generation)&&Number.isSafeInteger(f?.seq)&&Number.isFinite(f.ageMs)&&f.ageMs>=0;
  const lower=f=>generation!=null&&(f.generation<generation||f.generation===generation&&f.seq<seq);
  const same=f=>generation===f.generation&&seq===f.seq;
  function emit(m){if(model===m)return;model=m;onModel(m);}
  function clear(){lastAt=null;historyStamp=null;source=null;emit(null);}
  function expire(at=now()){
    if(lastAt==null)return;const age=at-lastAt;
    if(age>=hold)clear();else if(age>=timeout&&model&&!model.stale)emit(redactTable(model));
  }
  function historical(data,stamp,src,clock){
    if(!data?.stale||!valid(stamp)||stamp.ageMs>=hold)return false;
    const h=stamp.generation+':'+stamp.seq;
    if(historyStamp===h&&source===src&&lastAt!=null)lastAt=Math.min(lastAt,clock-stamp.ageMs);
    else{if(model&&source!==src)return false;lastAt=clock-stamp.ageMs;historyStamp=h;source=src;}
    emit(redactTable(data));expire(clock);return true;
  }
  function push(msg){
    const clock=now(),data=msg?.data,f=msg?.frame,b=msg?.barrier,src=msg?.source??source;
    if(valid(b)){
      if(lower(b))return;const duplicate=same(b);generation=b.generation;seq=b.seq;
      if(duplicate){if(model?.stale&&valid(msg.historyFrame)&&historyStamp===msg.historyFrame.generation+':'+msg.historyFrame.seq&&source===src)lastAt=Math.min(lastAt,clock-msg.historyFrame.ageMs);expire(clock);return;}
      if(!historical(data,msg.historyFrame,src,clock))clear();return;
    }
    if(!valid(f)){
      if(data==null&&msg?.source==null){generation=null;seq=null;if(model&&!model.stale)emit(redactTable(model));expire(clock);return;}
      if(data?.stale&&model){if(!model.stale)emit(redactTable(model));expire(clock);return;}
      clear();return;
    }
    if(lower(f))return;
    if(same(f)){
      if(lastAt!=null)lastAt=Math.min(lastAt,clock-f.ageMs);
      if(model&&!model.stale){if(data?.stale)emit(redactTable(model));else if(data?.ownAvailable===false&&model.ownAvailable!==false)emit(redactTableOwn(model));}
      expire(clock);return;
    }
    if(generation!=null&&f.generation!==generation)clear();
    generation=f.generation;seq=f.seq;
    if(!data){clear();return;}
    if(f.ageMs>=hold){clear();return;}
    const h=f.generation+':'+f.seq;source=src;historyStamp=h;lastAt=clock-f.ageMs;
    if(data.stale||f.ageMs>=timeout){emit(redactTable(data));expire(clock);return;}
    emit(data);expire(clock);
  }
  return{push,expire};
}
