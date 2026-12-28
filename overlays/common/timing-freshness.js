// Only accepted source observations advance a receiver's clock. Paint,
// duplicate WS traffic, settings and resize do not create physics samples.
export function timingReceiver(onModel,{now=()=>performance.now(),timeout=1000,acceptInactive=false,acceptUnavailableActive=false,onDuplicate}={}){
  let lastAt=null,generation=null,seq=null,model=null,statusKey=null;
  function clear(reset=false,status=null){
    lastAt=null;if(reset){generation=null;seq=null;}
    const key=status?String(status.reason||'')+':'+!!status.stale:null;
    if(model!==null||key!==statusKey){model=null;statusKey=key;onModel(null,null,status);}
  }
  function push(msg){
    const data=msg?.data,f=msg?.frame,barrier=msg?.barrier,clock=now();
    const validStamp=f=>Number.isSafeInteger(f?.generation)&&Number.isSafeInteger(f?.seq)&&Number.isFinite(f.ageMs)&&f.ageMs>=0;
    if(validStamp(barrier)){
      if(generation!=null&&(barrier.generation<generation||barrier.generation===generation&&barrier.seq<seq))return;
      generation=barrier.generation;seq=barrier.seq;clear(false,{stale:true,reason:data?.reason||'source-barrier'});return;
    }
    if(data==null){clear(msg?.source==null,{stale:true,reason:'disconnected'});return;}
    const stamp=validStamp(f);
    if(!stamp){clear(false,data.active===false||data.stale?data:{stale:true,reason:'missing-frame'});return;}
    if(generation!=null&&(f.generation<generation||f.generation===generation&&f.seq<seq))return;
    if(generation===f.generation&&seq===f.seq){
      if(data.stale===true||data.available===false&&!(acceptUnavailableActive&&data.active===true)||!acceptInactive&&data.active===false){clear(false,data);return;}
      if(lastAt!=null)lastAt=Math.min(lastAt,clock-f.ageMs);
      expire(clock);
      if(model!==null)onDuplicate?.(data,{observedAt:lastAt,generation,seq});
      return;
    }
    if(generation!=null&&f.generation!==generation)clear(false,{stale:true,reason:'generation-change'});
    generation=f.generation;seq=f.seq;
    if(f.ageMs>=timeout||data.stale===true||data.available===false&&!(acceptUnavailableActive&&data.active===true)||!acceptInactive&&data.active===false){
      clear(false,f.ageMs>=timeout?{stale:true,reason:'stale'}:data);return;
    }
    lastAt=clock-f.ageMs;model=data;statusKey=null;
    onModel(data,{observedAt:lastAt,generation,seq});
  }
  function expire(clock=now()){
    if(lastAt!=null&&clock-lastAt>=timeout)clear(false,{stale:true,reason:'stale'});
  }
  return{push,expire};
}
