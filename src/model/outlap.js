// Круг выезда: от наблюдаемого выезда с питлейна до следующего физического пересечения S/F.
// Счётчик кругов может обновиться позже координат, поэтому один его скачок не снимает OUT.
const { trackLengthM } = require('./common');
const {identityKey,pitStatus}=require('./route-status');
const {lapNumber}=require('./own-telemetry');
class OutLapTracker {
  constructor(log) { this.log=typeof log==='function'?log:null;this.key=null;this.time=null;this.cars=new Map(); }
  emit(event,car,reason,extra={}) {
    try { this.log?.('[table-status] '+JSON.stringify({v:1,event,reason,session:this.key,t:this.time,
      carIdx:car?.carIdx,number:car?.number,lap:car?.lap,pct:car?.lapDistPct,pit:car?.onPitRoad,...extra})); } catch { /* диагностика не влияет на модель */ }
  }
  reset(reason='reset') {
    for(const state of this.cars.values())if(state.out)this.emit('out-ended',state.car,reason);
    this.cars.clear();this.key=null;this.time=null;
  }
  update(snap,cars) {
    for(const c of cars)c.isOutLap=false;
    const v=snap.vars||{},w=snap.session?.WeekendInfo||{},t=v.SessionTime;
    if(!Number.isFinite(t)||v.IsReplayPlaying){this.reset(v.IsReplayPlaying?'replay':'invalid-time');return;}
    const key=JSON.stringify([snap.source,w.SessionID,w.SubSessionID,v.SessionNum,w.TrackName,w.TrackConfigName]);
    if(this.key!==key)this.reset('session-changed');
    else if(this.time!=null&&(t<this.time||t-this.time>3))this.reset(t<this.time?'time-rewind':'telemetry-gap');
    this.key=key;this.time=t;
    const length=trackLengthM({trackLength:w.TrackLength});
    const seen=new Set();
    for(const c of cars){
      seen.add(c.carIdx);let prev=this.cars.get(c.carIdx);const p=c.lapDistPct,owner=identityKey(c),pit=pitStatus(c);
      if(prev&&prev.owner!==owner){if(prev.out)this.emit('out-ended',c,'identity-changed');prev=null;this.cars.delete(c.carIdx);}
      if(!c.inWorld||!Number.isFinite(p)||p<0||p>=1||lapNumber(c.lap)==null||lapNumber(Object.hasOwn(c,'rawLap')?c.rawLap:c.lap)==null||pit==null||Object.hasOwn(c,'trackSurface')&&(c.trackSurface==null||c.trackSurface===-1||pit===false&&c.trackSurface===1)){
        if(prev?.out)this.emit('out-ended',c,'car-unavailable');
        this.cars.delete(c.carIdx);continue;
      }
      let out=prev?.out||false;
      if(prev){
        const d=p-prev.p,wrap=prev.p>.8&&p<.2,step=wrap?d+1:d;
        const dt=Math.max(t-prev.t,0),maxStep=length>0?Math.min(.1,(160*dt+2)/length):.1;
        const jump=step<-.01||step>maxStep||c.lap<prev.lap||c.lap-prev.lap>1;
        if(jump){if(out)this.emit('out-ended',c,'progress-jump',{previousPct:prev.p,previousLap:prev.lap,dt,step,maxStep});out=false;}
        else if(pit===true){if(out)this.emit('out-ended',c,'pit-reentry');out=false;}
        else if(prev.pit===true&&pit===false){out=true;this.emit('out-started',c,'pit-exit');}
        else if(out&&wrap){out=false;this.emit('out-ended',c,'finish-line');}
      }
      c.isOutLap=out;
      this.cars.set(c.carIdx,{owner,t,p,lap:c.lap,pit,out,car:c});
    }
    for(const [idx,state]of this.cars)if(!seen.has(idx)){
      if(state.out)this.emit('out-ended',state.car,'car-removed');this.cars.delete(idx);
    }
  }
}
module.exports={OutLapTracker};
