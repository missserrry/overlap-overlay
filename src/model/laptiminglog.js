// Диагностика времени круга. Не меняет расчёт и не пишет каждый physics-кадр.
const round = (value) => typeof value === 'number' ? (Number.isFinite(value) ? Number(value.toFixed(6)) : null) : value;
class LapTimingLog {
  constructor(log) {
    this.log = typeof log === 'function' ? log : null;
    this.generation = 0; this.session = null; this.trace = []; this.state = null;
    this.windowAt = Date.now(); this.count = 0; this.dropped = 0;
  }
  emit(event, data = {}, withTrace = false, force = false) {
    if (!this.log || !this.session) return;
    try {
      const now = Date.now();
      if (now - this.windowAt >= 60000 || now < this.windowAt) { this.windowAt = now; this.count = 0; }
      if (!force && this.count >= 120) { this.dropped++; return; }
      this.count++;
      const row = { v:1, session:this.session, event, t:this.input?.t, lap:this.input?.lap,
        ...data, ...(withTrace ? {trace:this.trace.slice(-(withTrace===true ? 8 : withTrace))} : {}),
        ...(this.dropped ? {droppedSinceLast:this.dropped} : {}) };
      this.dropped = 0;
      this.log('[lap-timing] ' + JSON.stringify(row, (key, value) => round(value)));
    } catch { /* Ошибка записи лога не должна менять телеметрию. */ }
  }
  begin(race, starts) {
    if (!this.log || this.session) return;
    this.session = `${Date.now().toString(36)}-${++this.generation}`;
    this.trace = []; this.state = null; this.statusAt = -Infinity; this.sampleAt = -Infinity;
    this.statusChanges = 0; this.frameCount = 0; this.reasonCounts = {}; this.sdkLast = null; this.dirtyReasons = new Set();
    this.observe(race);
    let source = race.demo ? 'demo' : null;
    try { source = JSON.parse(race.fuelSessionKey)[0]; } catch { /* автономный стенд без ключа */ }
    this.emit('session-start', { algorithm:2, source,sectorGeometry:starts.length?'sdk':'unavailable',
      sessionKey:race.fuelSessionKey, track:race.trackKey, trackLength:race.trackLength,
      sessionNum:race.vars?.SessionNum, player:race.vars?.PlayerCarIdx, starts,
      limits:{sampleSeconds:10,traceSeconds:2,eventsPerMinute:120,predictMinSeconds:3,predictMaxHz:10} });
  }
  observe(race) {
    if (!this.log) return;
    const v = race?.vars || {}, ref = race?.ref;
    const names = { overallBest:'LapDeltaToBestLap', session:'LapDeltaToSessionBestLap', overallOptimal:'LapDeltaToOptimalLap',
      last:v.LapDeltaToSessionLastlLap != null ? 'LapDeltaToSessionLastlLap' : 'LapDeltaToSessionLastLap' };
    this.input = {t:v.SessionTime,p:Object.hasOwn(v,'LapDistPct')?v.LapDistPct:ref?.lapDistPct,lap:Object.hasOwn(v,'Lap')?v.Lap:ref?.lap,car:ref?.carIdx,
      current:v.LapCurrentLapTime,best:v.LapBestLapTime,bestLap:v.LapBestLap,last:v.LapLastLapTime,
      delta:Object.fromEntries(Object.entries(names).map(([m,k])=>[m,v[k] ?? null])),
      ok:Object.fromEntries(Object.entries(names).map(([m,k])=>[m,v[k+'_OK'] ?? null])),
      surface:v.CarIdxTrackSurface?.[ref?.carIdx],pit:ref?.onPitRoad,inc:v.PlayerCarMyIncidentCount,
      onTrack:v.IsOnTrack,replay:v.IsReplayPlaying,garage:v.IsInGarage};
    const t = this.input.t;
    const tail = this.trace.at(-1);
    if (Number.isFinite(t) && (!tail || t < tail.t || t-tail.t >= .25)) {
      this.trace.push(this.input); this.trace = this.trace.filter(x=>t-x.t<=2).slice(-9);
    }
  }
  reset(reason) {
    this.emit('reset',{reason,lastState:this.state,lastInput:this.input},true,true);
    this.session = null; this.trace = []; this.state = null;
  }
  inactive(reason) {
    if (this.state !== 'inactive:'+reason) this.emit('inactive',{reason,input:this.input},true);
    this.state = 'inactive:'+reason;
  }
  startLap(clock, flags, reason) {
    this.dirtyReasons = new Set();
    const refs = Object.fromEntries(Object.entries(clock.refs).map(([mode, ref])=>[mode,ref ? {lap:ref.lap,time:ref.time,sectors:ref.sectors} : null]));
    this.emit('lap-start',{reason,lap:clock.lap,lapStart:clock.lapStart,startedAtLine:clock.startedAtLine,
      sector:clock.idx+1,dirty:clock.dirty,pit:clock.pit,flags,refs,input:this.input});
    this.markDirty(flags,false,clock);
  }
  markDirty(flags, incident, clock) {
    for (const [reason,active] of [['off-track',flags.off],['pit-road',flags.pit],['incident',incident]]) {
      if (!active || this.dirtyReasons?.has(reason)) continue;
      this.dirtyReasons ??= new Set(); this.dirtyReasons.add(reason);
      this.emit('dirty',{reason,lap:clock.lap,sector:clock.idx+1,input:this.input},true);
    }
  }
  frame(clock, result, predictionReason) {
    if (!this.log || !result.active) return;
    this.frameCount++;
    this.reasonCounts[predictionReason] = (this.reasonCounts[predictionReason] || 0)+1;
    const t = this.input.t;
    const liveReasons = {};
    for (const mode of ['best','last','optimal','session']) {
      liveReasons[mode]=result.live[mode]!=null?(mode==='session'?'sdk-session-approximate':'local-observed'):
        mode==='session'?(clock.bad.session?'reference-invalidated':result.delta.session==null?'delta-not-valid':'boundary-delta-missing'):
        !clock.refs[mode]?.trace?'no-measured-reference':'reference-coverage-missing';
    }
    const state = JSON.stringify([predictionReason,liveReasons]);
    const changed = state !== this.state;
    if (changed) this.statusChanges++;
    const periodic = t-this.sampleAt >= 10;
    if (periodic || changed && t-this.statusAt >= 1) {
      this.emit(periodic ? 'sample' : 'display-state',{
        lap:clock.lap,sector:clock.idx+1,predictionReason,predict:result.predict,
        current:result.lapTime,sdkCurrent:this.input.current,
        currentDifference:result.lapTime != null && Number.isFinite(this.input.current) && this.input.current>=0 ? result.lapTime-this.input.current : null,
        sectorTime:result.sectorTime,liveReasons,delta:result.delta,bad:clock.bad,
        dirty:result.dirty,valid:result.valid,lastDirty:result.last ? !result.last.clean : null,
        stateChanges:this.statusChanges,frames:this.frameCount,predictionFrames:this.reasonCounts,input:periodic ? this.input : undefined,
      },changed && !periodic ? 3 : false);
      this.state=state; this.statusAt=t; this.statusChanges=0; this.frameCount=0;
      this.reasonCounts={};
      if (periodic) this.sampleAt=t;
    }
    if (this.sdkLast != null && this.input.last !== this.sdkLast) {
      this.emit('sdk-last-updated',{previous:this.sdkLast,sdkLast:this.input.last,measuredLap:result.last?.lap,
        measuredLast:result.last?.time,lastClean:result.last?.clean,
        difference:result.last && Number.isFinite(this.input.last) && this.input.last>0 ? result.last.time-this.input.last : null,
        lapAssociation:'unconfirmed',input:this.input});
    }
    this.sdkLast=this.input.last;
  }
}
module.exports = { LapTimingLog };
