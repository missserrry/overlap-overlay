// Модели оверлеев режима «Тренировка»: «Торможение» (до зоны и итог зоны) и «Тормоз и руль» (график с эталоном «по прописям»).
// Эталон (src/model/training.js) приносит главный процесс. Пока вы едете, ряды вашего круга пишутся на ту же сетку 1 м, что и у эталона:
// по ним зона оценивается сразу после поворота, а график показывает ваш след поверх эталонной кривой.
// Запись общая для обоих оверлеев (advance), чтобы работал любой из них по отдельности.
// Всё важное пишется в лог со строкой «[training]»: по ней друг может прислать отчёт («Если что-то сломалось» в настройках).
const { trackLengthM } = require('./common');
const {readOwnTelemetry,routeKnown,bool}=require('./own-telemetry');
const {performance}=require('node:perf_hooks');
const { comparisonGroups, compareGroup, earlyResult, STEP, makeGrid, blockRange, writeCell, referenceCompatibility } = require('./training');

const MAX_FILL = 60;     // больше этого между двумя кадрами — телепорт (боксы, перезапуск), ряд не тянем
const KPH = 3.6;
const RESULT_DWELL_S=1, FRESH_MS=1000, EPS=1e-8;
const KEYS = ['speed', 'brk', 'thr', 'steer'];

// ---------- лог ----------
let sink = { info: () => {}, debug: () => {} };
function setLog(s) { sink = { info: s?.info || (() => {}), debug: s?.debug || (() => {}) }; }
const info = (m) => { try { sink.info(`[training] ${m}`); } catch { /* лог не должен ломать модель */ } };
const debug = (m) => { try { sink.debug(`[training] ${m}`); } catch { /* то же */ } };
const f0 = (n) => (Number.isFinite(n) ? n.toFixed(0) : '—');
const fs1 = (n) => (Number.isFinite(n) ? `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(0)}` : '—');

// ---------- запись круга ----------
let rec = null;          // состояние записи для текущего эталона
let frameKey = null, frameOut = null;   // один расчёт на кадр сервера, даже если подписаны оба оверлея
let lastStatus = '';
let sourceStamp=null,frameRef=null,generation=0;

function maxAbs(a) { let m = 0; for (let i = 0; i < (a?.length||0); i++) if(Number.isFinite(a[i]))m=Math.max(m,Math.abs(a[i])); return m; }

function fresh(ref,key) {
  const r = {
    ref,key,lapNo:0,last:-1,lastD:null,lastVals:null,lastTime:null,logicalLap:null,lastCompleted:null,mismatchAt:null,
    groups:comparisonGroups(ref),nextGroup:0,nextItem:0,used:new Set(),
    grid: makeGrid(ref.n),
    done: new Set(),     // зоны, уже оценённые на этом круге
    // One id is finalized once per observed lap. Delivery is separate from association.
    refSteerMax: Math.max(90, Math.ceil(maxAbs(ref.steer) / 30) * 30),
  };
  resetDelivery(r);newLapStats(r);
  return r;
}

// Results are ordered by stable (generation, seq) and physical observed lap.
// Do not consume multiple entries in one model frame. Keep the whole current
// and previous lap archive, plus any older unshown entries. Queue size is
// bounded by at least two full reference laps; pathological old backlog is
// explicitly counted instead of silently vanishing (all emitted in batches).
function resetDelivery(r){
  r.resultGeneration=++generation;r.resultSeq=0;r.resultFrameSeq=0;
  r.results=new Map();r.pending=[];r.resultBatch=[];r.currentResult=null;
  r.shownAt=null;r.expiredResults=0;
}
function publishResult(r,t){
  const maxPending=Math.max(32,2*r.ref.zones.length);
  if(!r.currentResult||r.pending.length&&t-r.shownAt>=RESULT_DWELL_S-EPS){
    if(r.pending.length){r.currentResult=r.pending.shift();r.shownAt=t;}
  }
  if(r.pending.length>maxPending){
    // With at most one result per zone per lap, anything over two full laps'
    // capacity necessarily belongs to older laps. It has already been
    // exposed in resultBatch; explicitly report only the unshown expiry.
    const extra=r.pending.length-maxPending;
    r.pending.splice(0,extra);r.expiredResults+=extra;
  }
  const retained=new Set(r.pending.map(x=>x.seq));
  if(r.currentResult)retained.add(r.currentResult.seq);
  r.results.forEach((entry,k)=>{
    if(entry.lapNo<r.lapNo-1&&!retained.has(k))r.results.delete(k);
  });
  r.resultFrameSeq++;
}
function resultView(r,e){
  const invalid=e.missed||e.unknown;
  return {id:e.id,generation:e.generation,seq:e.seq,lapNo:e.lapNo,
    lapOffset:r.lapNo-e.lapNo,previousLap:e.lapNo<r.lapNo,
    missed:e.missed,unknown:!!e.unknown,
    startDelta:e.startDelta??null,
    entrySpeedDelta:invalid?null:e.entrySpeedDelta*KPH,
    minSpeedDelta:invalid?null:e.minSpeedDelta*KPH,
    peakDelta:invalid?null:e.peakDelta};
}

function newLapStats(r) {
  r.stats = { frames: 0, sumStep: 0, maxStep: 0, jumps: 0, steerMax: 0, brkMax: 0, startD: null, zones: 0, missed: 0, unknown:0, started: Date.now() };
}

function describeRef(ref) {
  info(`эталон подключён: «${ref.track}», ${ref.car}, круг ${ref.time?.toFixed?.(3) ?? '—'} с, длина ${f0(ref.length)} м, зон торможения ${ref.zones.length}, руль эталона до ±${f0(maxAbs(ref.steer))}°`);
  for (const z of ref.zones) info(`  Т${z.id}: ${f0(z.start)}–${f0(z.end)} м, пик ${z.peak.toFixed(2)}, вход ${f0(z.entrySpeed * KPH)} км/ч, апекс ${f0(z.minSpeed * KPH)} км/ч`);
}

function lapSummary(r) {
  const s = r.stats;
  if (s.frames < 20) return;
  const start = s.startD > 60 ? `, круг начат с ${f0(s.startD)} м (неполный)` : '';
  info(`круг ${r.lapNo} завершён: кадров ${s.frames} за ${((Date.now() - s.started) / 1000).toFixed(0)} с, шаг по дистанции ср. ${(s.sumStep / Math.max(1, s.frames - 1)).toFixed(1)} м, макс. ${f0(s.maxStep)} м, скачков ${s.jumps}; зон оценено ${s.zones} (не тормозил ${s.missed}) из ${r.ref.zones.length}; тормоз до ${s.brkMax.toFixed(2)}, руль до ±${f0(s.steerMax)}° (у эталона ±${f0(maxAbs(r.ref.steer))}°)${start}`);
}

function record(r, d, vals, t) {
  const g=r.grid,st=r.stats;
  const i=Math.min(g.n-1,Math.max(0,Math.round(d/STEP))),dt=r.lastTime==null?null:t-r.lastTime;
  st.frames++;
  if(Number.isFinite(vals.brk))st.brkMax=Math.max(st.brkMax,vals.brk);
  if(Number.isFinite(vals.steer))st.steerMax=Math.max(st.steerMax,Math.abs(vals.steer));
  if(st.startD==null)st.startD=d;
  if(r.lastD!=null&&d<r.lastD)return; // small backwards noise: keep one physical pass
  const step=r.lastD==null?null:d-r.lastD;
  if(step>0&&step<=MAX_FILL&&r.lastVals&&dt>0&&dt<=1.5){
    st.sumStep+=step;st.maxStep=Math.max(st.maxStep,step);
    for(let k=Math.max(0,Math.ceil(r.lastD/STEP));k<=Math.min(g.n-1,Math.floor(d/STEP));k++){
      const f=(k*STEP-r.lastD)/step,values={};
      for(const key of KEYS){const a=r.lastVals[key],b=vals[key];values[key]=Number.isFinite(a)&&Number.isFinite(b)?a+(b-a)*f:NaN;}
      writeCell(g,k,values);
    }
  }else if(step>MAX_FILL||step!=null&&!(dt>0&&dt<=1.5)){
    if(step>MAX_FILL)st.jumps++;
    blockRange(g,r.lastD+STEP,d);
  }
  writeCell(g,i,vals);
  r.last=i;r.lastD=d;r.lastVals=vals;r.lastTime=t;
}
function finishGroups(r,through,final=false) {
  const save=res=>{
    if(r.done.has(res.id))return;
    r.done.add(res.id);const entry={...res,generation:r.resultGeneration,seq:++r.resultSeq,lapNo:r.lapNo};
    r.results.set(entry.seq,entry);r.pending.push(entry);r.resultBatch.push(entry);
    if(!res.unknown&&!res.missed)r.used.add(res.start/STEP);
    if(res.unknown){r.stats.unknown++;debug('zone '+res.id+': unavailable or ambiguous association');}
    else if(res.missed){r.stats.missed++;debug('zone '+res.id+': no separately observed braking');}
    else{r.stats.zones++;debug('zone '+res.id+': observed delta '+fs1(res.startDelta));}
  };
  while(r.nextGroup<r.groups.length){
    const whole=r.groups[r.nextGroup],group={...whole,items:whole.items.slice(r.nextItem)};
    if(!group.items.length){r.nextGroup++;r.nextItem=0;continue;}
    if(final&&through<group.items[0].to)break;
    if(!final&&through<group.readyAt){
      const res=earlyResult(r.ref,r.grid,group,{through,used:r.used});
      if(!res)break;
      save(res);r.nextItem++;continue;
    }
    const results=compareGroup(r.ref,r.grid,group,{through,final,used:r.used});
    if(!results){
      const res=earlyResult(r.ref,r.grid,group,{through,used:r.used});
      if(!res)break;
      save(res);r.nextItem++;continue;
    }
    for(const res of results)save(res);
    r.nextGroup++;r.nextItem=0;
  }
}

function status(s) {
  if (s === lastStatus) return;
  info(`состояние: ${lastStatus || '—'} → ${s}`);
  lastStatus = s;
}

// Один шаг: записать кадр, оценить пройденные зоны. Возвращает { active:false, reason } или { active:true, r, d, vals, v }.
function advance(race, ref) {
  if (frameKey === race && frameRef===ref && frameOut) return frameOut;
  frameKey = race;frameRef=ref;
  frameOut = step(race, ref);
  return frameOut;
}

function step(race, ref) {
  const v=race.vars||{},own=readOwnTelemetry(race),me=own.car;
  const inactive=(reason,extra={},keepStamp=false)=>{rec=null;if(!keepStamp)sourceStamp=null;status(reason);return{active:false,reason,...extra};};
  if(!ref)return inactive('noref');
  if(!me||bool(v.IsReplayPlaying)===true||bool(v.IsInGarage)===true||v.PlayerCarTowTime>0||Number.isFinite(v.Gear)&&v.Gear<0)return inactive('idle');
  const mismatch=referenceCompatibility({...race,ref:me},ref);
  if(mismatch)return inactive(mismatch,{refTrack:ref.track,refLength:ref.length});
  if(!routeKnown(own)||own.surface!==3||own.pit!==false)return inactive('data');
  const len=trackLengthM(race);
  if(!(len>0)||Math.abs(len-ref.length)/ref.length>.015)return inactive('track',{refTrack:ref.track,refLength:ref.length,length:len||null});
  const pct=own.p,t=v.SessionTime;
  if(pct==null||own.rawLap==null||!Number.isFinite(t))return inactive('data');
  const key=JSON.stringify([race.source,race.fuelSessionKey,race.trackIdentity,me.carIdx,me.userId,me.name,me.number,me.carId,!!v.IsReplayPlaying]);
  // Only an advancing source clock is fresh. This Training-specific guard
  // also prevents a paused repeated frame from draining or rearming results;
  // the future common freshness contract can subsume this stamp.
  const managed=race.sourceObservation!=null;
  const now=managed?race.sourceObservation.at:performance.now(),sameIdentity=sourceStamp?.key===key&&sourceStamp.ref===ref;
  const duplicate=sameIdentity&&t===sourceStamp.t;
  if(!managed&&duplicate&&now-sourceStamp.at>=FRESH_MS)return inactive('stale',{},true);
  if(!sameIdentity||t<sourceStamp.t||!managed&&!duplicate&&now-sourceStamp.at>=FRESH_MS)rec=null;
  if(!duplicate)sourceStamp={key,ref,t,at:now};
  const d=pct*ref.length;
  if(duplicate){
    // An invalid or contradictory same-time sample cannot restart the queue.
    if(!rec?.lastVals||rec.ref!==ref||rec.key!==key)return inactive('data',{},true);
    if(Math.abs(d-rec.lastD)>.5)return inactive('data',{},true);
    return{active:true,r:rec,d:rec.lastD,vals:rec.lastVals,v};
  }
  if(!rec||rec.ref!==ref||rec.key!==key||rec.lastTime!=null&&(t<rec.lastTime||t-rec.lastTime>1.5)){
    rec=fresh(ref,key);describeRef(ref);
  }
  rec.resultBatch=[];
  const old=rec.lastD,dt=rec.lastTime!=null?t-rec.lastTime:null;
  const wrap=old!=null&&old>ref.length*.9&&d<ref.length*.1;
  const step=old==null?0:d-old+(wrap?ref.length:0);
  // Longitudinal progress cannot exceed a conservative endpoint speed bound
  // plus large acceleration/measurement tolerance. Speed is magnitude, not
  // inferred track velocity; absence keeps only the absolute physical bound.
  const speeds=rec.lastVals&&Number.isFinite(rec.lastVals.speed)&&Number.isFinite(v.Speed)&&rec.lastVals.speed>=0&&v.Speed>=0;
  const speedBound=speeds&&dt>0?Math.max(rec.lastVals.speed,v.Speed)*dt+20*dt*dt+2:Infinity;
  let reset=old!=null&&(!(dt>0&&dt<=1.5)||step<-.5||step>Math.min(MAX_FILL,150*dt+2,speedBound));
  if(old!=null&&!reset){
    const expected=(rec.logicalLap??own.rawLap)+(wrap?1:0);
    const early=own.rawLap===expected+1&&pct>.9,late=own.rawLap===expected-1&&(wrap||rec.mismatchAt!=null);
    if(own.rawLap===expected)rec.mismatchAt=null;
    else if(early||late)rec.mismatchAt??=t;
    else reset=true;
    if(rec.mismatchAt!=null&&t-rec.mismatchAt>5)reset=true;
    if(own.completed!=null&&rec.lastCompleted!=null&&(own.completed<rec.lastCompleted||own.completed-rec.lastCompleted>1))reset=true;
    rec.logicalLap=expected;
  }
  if(reset){rec=fresh(ref,key);rec.logicalLap=own.rawLap;}
  else if(old==null)rec.logicalLap=own.rawLap;
  if(!reset&&old!=null&&d<old-ref.length/2){
    // Only an observed forward line crossing can complete the previous lap.
    const wrap=ref.length-old+d;
    if(old>ref.length*.9&&d<ref.length*.1&&wrap>=0&&wrap<=Math.min(MAX_FILL,150*dt+2)&&rec.lastTime!=null&&t>rec.lastTime){
      finishGroups(rec,rec.last,true);lapSummary(rec);rec.lapNo++;
      rec.grid=makeGrid(ref.n);rec.done=new Set();rec.nextGroup=0;rec.nextItem=0;rec.used=new Set();rec.last=-1;rec.lastD=null;rec.lastVals=null;newLapStats(rec);
    }else rec=fresh(ref,key);
  }else if(!reset&&old!=null&&d<old-.5){
    // Reversal/teleport invalidates the observed course, not a brake result.
    rec=fresh(ref,key);
  }
  const pedal=x=>Number.isFinite(x)&&x>=-.02&&x<=1.02?Math.max(0,Math.min(1,x)):NaN;
  const vals={speed:Number.isFinite(v.Speed)&&v.Speed>=0?v.Speed:NaN,brk:pedal(v.Brake),thr:pedal(v.Throttle),steer:Number.isFinite(v.SteeringWheelAngle)?v.SteeringWheelAngle*180/Math.PI:NaN};
  if(!Number.isFinite(vals.speed)||!Number.isFinite(vals.brk)){
    if(rec.lastD!=null)blockRange(rec.grid,Math.min(rec.lastD,d),Math.max(rec.lastD,d));
    // Do not continue displaying or draining a result on missing physics.
    resetDelivery(rec);rec.last=-1;rec.lastD=null;rec.lastVals=null;rec.lastTime=t;status('data');return{active:false,reason:'data'};
  }
  status('works');
  rec.lastCompleted=own.completed;
  record(rec,d,vals,t);
  finishGroups(rec,rec.last);
  publishResult(rec,t);
  return{active:true,r:rec,d,vals,v};
}

// ---------- оверлей «Торможение» ----------
function buildBrakeZone(race, ref) {
  const a = advance(race, ref);
  if (!a.active) return a;
  const { r, d, vals, v } = a;

  // где мы: внутри зоны эталона, либо ближайшая впереди (после финиша — с начала трассы)
  let inZone = null, next = null, best = Infinity;
  for (const z of ref.zones) {
    if (d >= z.start && d <= z.end) { inZone = z; continue; }
    let ahead = z.start - d;
    if (ahead < 0) ahead += ref.length;
    if (ahead < best) { best = ahead; next = { z, ahead }; }
  }
  const show = inZone ? { z: inZone, ahead: 0 } : next;
  const zinfo = (z) => ({ id: z.id, entrySpeed: z.entrySpeed * KPH, minSpeed: z.minSpeed * KPH, peak: z.peak, length: z.end - z.start });
  const last=r.currentResult?resultView(r,r.currentResult):null;
  return {
    active: true,
    dist: d,
    speed: vals.speed * KPH,
    brake: vals.brk,
    imperial: v.DisplayUnits === 0,
    count: ref.zones.length,
    zone: show ? { ...zinfo(show.z), ahead: show.ahead, inside: !!inZone } : null,
    last,
    resultFrame:{generation:r.resultGeneration,seq:r.resultFrameSeq,sourceTime:sourceStamp?.t},
    resultBatch:r.resultBatch.map(e=>resultView(r,e)),
    results:[...r.results.values()].map(e=>resultView(r,e)),
    pendingResults:r.pending.length,expiredResults:r.expiredResults,

    refTime: ref.time,
  };
}

// ---------- оверлей «Тормоз и руль» ----------
const BACK = 100, FWD = 300, TSTEP = 2;   // окно графика: 100 м позади и 300 м впереди, точка через 2 м

function buildBrakeTrace(race, ref) {
  const a = advance(race, ref);
  if (!a.active) return a;
  const { r, d, vals } = a;
  const n = (BACK + FWD) / TSTEP + 1;
  const L = ref.length, g = r.grid;
  const refBrk = new Array(n), refSteer = new Array(n), myBrk = new Array(n), mySteer = new Array(n);
  for (let k = 0; k < n; k++) {
    const dist = d - BACK + k * TSTEP;
    const ri = Math.min(ref.n - 1, Math.max(0, Math.round((((dist % L) + L) % L) / STEP)));
    refBrk[k] = Number.isFinite(ref.brk[ri]) ? +ref.brk[ri].toFixed(3) : null;
    refSteer[k] = Number.isFinite(ref.steer[ri]) ? Math.round(ref.steer[ri]) : null;
    // ваш след — только пройденное на этом круге
    const gi = Math.floor(dist / STEP);
    const mine = dist >= 0 && dist <= d && gi < g.n;
    myBrk[k] = mine && Number.isFinite(g.brk[gi]) ? +g.brk[gi].toFixed(3) : null;
    mySteer[k] = mine && Number.isFinite(g.steer[gi]) ? Math.round(g.steer[gi]) : null;
  }
  // зоны эталона в окне — полосами; круг замкнут, поэтому проверяем и соседний оборот
  const zones = [];
  for (const z of ref.zones) for (const off of [-L, 0, L]) {
    const from = z.start + off - d, to = z.end + off - d;
    if (to > -BACK && from < FWD) zones.push([Math.max(-BACK, from), Math.min(FWD, to)]);
  }
  return {
    active: true, back: BACK, fwd: FWD, step: TSTEP,
    refBrk, myBrk, refSteer, mySteer, zones,
    steerMax: r.refSteerMax,
    brake: vals.brk, steer: Number.isFinite(vals.steer)?vals.steer:null,
    refBrakeNow: Number.isFinite(ref.brk[Math.min(ref.n-1,Math.round(d/STEP))])?ref.brk[Math.min(ref.n-1,Math.round(d/STEP))]:null,
    refSteerNow: Number.isFinite(ref.steer[Math.min(ref.n-1,Math.round(d/STEP))])?ref.steer[Math.min(ref.n-1,Math.round(d/STEP))]:null,
  };
}

// Новый эталон — записанный круг больше не к месту
function resetBrakeZone() { rec=null;frameKey=null;frameRef=null;frameOut=null;sourceStamp=null;lastStatus=''; }

module.exports = { buildBrakeZone, buildBrakeTrace, advanceTraining:advance, resetBrakeZone, setLog };
