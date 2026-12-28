// Сводное состояние гонки на один тик: список машин с позициями, отрывами и дельтами iRating.
// Используется и Relative, и Standings, чтобы считать всё один раз.
const {
  driverIndex, currentSession, sessionKind, parseSessionTime, referenceCar, strengthOfField, tireNames, tireInfo, trackLengthM,
} = require('./common');
const { estimateIratingDeltas } = require('./irating');
const { F } = require('./flags');
const { OutLapTracker } = require('./outlap');
const defaultOutLaps = new OutLapTracker();
const { ProgressTracker, passage, validPct, sessionKey,absoluteProgress } = require('./progress');
const {identityKey}=require('./route-status');
const {bool,flagBits,lapNumber}=require('./own-telemetry');
const rank=x=>Number.isSafeInteger(x)&&x>0?x:null;
const nonnegative=x=>Number.isFinite(x)&&x>=0?x:null;
const positive=x=>Number.isFinite(x)&&x>0?x:null;
const { sectorBounds, advance: sectorAdvance, crossings: sectorCrossings } = require('./sector-timing');
const defaultProgress = new ProgressTracker();

let driverCache = { version: -1, drivers: new Map(), tires: new Map() };
// Стартовая решётка гонки: позиции в классе на старте. Берём из результатов квалификации, а если её не было —
// запоминаем позиции до зелёного флага (SessionState < 4) и замораживаем на старте.
let grid = { key: null, map: new Map(), frozen: false };

// Пит-стопы соперников: время на питлейне (въезд → выезд) и круг, на котором заехал. Считаем по смене CarIdxOnPitRoad.
// Если пилот уже стоял в боксах, когда мы его впервые увидели (старт из боксов, подключились посреди стопа), этот стоп не считаем:
// не знаем, когда он заехал.
let pits = { key: null, time: null, cars: new Map() };
const MIN_PIT_SEC = 2, MAX_PIT_GAP = 3;
function trackPits(snap, cars) {
  const { vars } = snap;
  const key = sessionKey(snap);
  const t = vars.SessionTime;
  if (!Number.isFinite(t) || vars.IsReplayPlaying) { pits = {key:null,time:null,cars:new Map()}; return; }
  if (pits.key !== key || pits.time != null && t < pits.time) pits = { key, time:null, cars: new Map() };
  const broken = pits.time != null && t - pits.time > MAX_PIT_GAP;
  pits.time = t;
  const seen = new Set();
  for (const c of cars) {
    seen.add(c.carIdx);
    const owner=identityKey(c);
    let s = pits.cars.get(c.carIdx);
    if (!s || s.owner !== owner) {
      s = { owner, on:false, valid:false, observed:false, t0:0, lap0:0, last:null, stops:0 };
      pits.cars.set(c.carIdx,s);
      // Demo only; never pretend the history of a live car is known at join.
      if (snap.source === 'demo' && c.carIdx % 3 === 1 && c.lap > 3) { s.last = { lap: c.lap - 2 - (c.carIdx % 4), time: 22 + (c.carIdx % 9) * 1.7 }; s.stops = 1; }
    }
    const known=c.inWorld === true && c.pitKnown !== false && typeof c.onPitRoad === 'boolean' && Number.isSafeInteger(c.lap) && c.lap >= 0;
    if (broken || !known) { s.on=false; s.valid=false; s.observed=false; }
    if (known) {
      const on=c.onPitRoad;
      if (!s.on && on) { s.on=true; s.valid=s.observed; s.t0=t; s.lap0=c.lap; }
      else if (s.on && !on) {
        if (s.valid && t-s.t0 >= MIN_PIT_SEC) { s.last={lap:s.lap0,time:t-s.t0}; s.stops++; }
        s.on=false; s.valid=false;
      }
      s.observed=true;
    }
    c.lastPit=s.last;
    c.pitStops=s.stops;
  }
  for(const [idx,s] of pits.cars) if(!seen.has(idx)) {
    // A vanished vehicle has no confirmed pit exit. Keep only the prior completed tally.
    s.on=false;s.valid=false;s.observed=false;
  }
}

// История кругов и секторов каждой машины: время круга по его номеру, время каждого из первых трёх секторов по номеру круга.
// Нужна, чтобы сравнивать пилотов «по прохождению»: дельта считается по одному и тому же кругу (и сектору), а не по текущему положению
// на трассе, поэтому не бегает вживую. Круги и секторы с заездом на питлейн в историю не попадают (пустое значение).
// Времена секторов считаем сами: iRacing не отдаёт чужие сектора — берём момент пересечения границы (по CarIdxLapDistPct, с интерполяцией
// между двумя тиками) из SplitTimeInfo.Sectors.
let timing = { key: null, cars: new Map() };
const KEEP_LAPS_HIST = 8, MAX_SECTORS = 64;
const absoluteProgressForTiming=c=>lapNumber(Object.hasOwn(c,'rawLap')?c.rawLap:c.lap);
function trimHist(map) { while (map.size > KEEP_LAPS_HIST) map.delete(Math.min(...map.keys())); }
function trackTiming(snap, cars, sectorsInfo) {
  const t = snap.vars.SessionTime, starts=sectorBounds(sectorsInfo)||[], key=JSON.stringify([sessionKey(snap),starts]);
  if (!Number.isFinite(t)) { timing = { key: null, cars: new Map() }; return; }
  if (timing.key !== key || t < timing.t || t - timing.t > 10) timing = { key, cars: new Map() };
  timing.t = t;
  const seen = new Set(cars.map((c) => c.carIdx));
  for (const i of timing.cars.keys()) if (!seen.has(i)) timing.cars.delete(i);
  const length=trackLengthM({trackLength:snap.session?.WeekendInfo?.TrackLength});
  for (const c of cars) {
    const owner = identityKey(c);
    let s = timing.cars.get(c.carIdx);
    if (!s || s.owner !== owner) {
      s = { owner, laps: new Map(), secs: new Map(), dirty: new Set(), lap: null, last: null, pend: null, wait: null, prev: null, enter: null };
      timing.cars.set(c.carIdx, s);
      // демо: как будто гонка идёт давно — несколько кругов и секторов уже в истории, дельты видны сразу, а не после первых кругов
      if (snap.source === 'demo' && c.lastLap > 0 && c.lap > 3) {
        for (let k = 1; k <= 3; k++) {
          const lap = c.lap - k;
          s.laps.set(lap, c.lastLap * (1 + 0.004 * Math.sin(c.carIdx * 1.7 + lap)));
          s.secs.set(lap, starts.map((st, i) => c.lastLap * ((starts[i + 1] ?? 1) - st) * (1 + 0.012 * Math.sin(c.carIdx * 2.3 + i * 1.1 + lap))));
        }
        s.secDone = { idx: Math.min(2, starts.length - 1), n: Math.min(3, starts.length) };
      }
    }
    c.timing = s;
    s.count = starts.length;
    for (const lap of s.dirty) if (lap < c.lap - KEEP_LAPS_HIST) s.dirty.delete(lap);
    const invalidateObservation=()=>{s.prev=null;s.enter=null;s.pend=null;s.wait=null;s.waitAt=null;s.pendAt=null;s.lastCross=null;s.cross=null;s.resolvedEqual=null;s.timingLap=null;s.timingMismatchAt=null;};
    if (!c.inWorld || !validPct(c.lapDistPct) || absoluteProgressForTiming(c)==null) {
      invalidateObservation(); s.lap=c.lap; s.lastCompleted=c.lapCompleted; s.last=c.lastLap; s.seen=true; continue;
    }
    const timingDirty=c.onPitRoad||c.pitKnown===false||c.trackSurface===null||[0,1,2].includes(c.trackSurface);
    if (timingDirty) { s.dirty.add(c.lap); if (s.enter) {s.enter.dirty=true;s.dirty.add(s.enter.lap);} }

    // Associate the official last-lap result with a confirmed finish crossing or
    // completed-lap counter. The same 90.000 twice is not a new scalar value;
    // a full, uninterrupted physical lap can corroborate an unchanged result.
    const p=c.lapDistPct,prev=s.prev,dt=prev?t-prev.t:0;
    let physicalCross=false,a=prev?sectorAdvance(prev,p,t,length):null;
    const mismatch=prev&&s.timingLap!=null&&Number.isSafeInteger(c.lap)&&c.lap!==s.timingLap+(a?.wrap?1:0);
    if(mismatch)s.timingMismatchAt??=t;else s.timingMismatchAt=null;
    if(a?.kind==='break'||s.timingMismatchAt!=null&&t-s.timingMismatchAt>5||prev&&Number.isSafeInteger(c.lap)&&Number.isSafeInteger(s.lap)&&Math.abs(c.lap-s.lap)>1||
      prev&&s.timingLap!=null&&Number.isSafeInteger(c.lap)&&Math.abs(c.lap-s.timingLap-(a?.wrap?1:0))>1){
      invalidateObservation();a=null;
    }
    if(s.timingLap==null&&Number.isSafeInteger(c.lap)&&c.lap>=0)s.timingLap=c.lap;
    const boundaries=a?.kind==='forward'?sectorCrossings(prev,a,starts.length?starts:[0]):[];
    const line=boundaries.find(b=>b.line);
    if(line){
      const at=line.time,lapNum=s.timingLap??(Number.isSafeInteger(s.lap)&&s.lap>=0?s.lap:null);
      const duration=s.lastCross!=null?at-s.lastCross:null;
      s.cross={lap:lapNum,at,duration,tolerance:Math.max(.05,Math.min(.25,dt*.25))};
      s.lastCross=at;physicalCross=true;
    }
    const counterIncrement=Number.isSafeInteger(c.lapCompleted)&&Number.isSafeInteger(s.lastCompleted)&&c.lapCompleted===s.lastCompleted+1;
    const lapIncrement=Number.isSafeInteger(c.lap)&&Number.isSafeInteger(s.lap)&&c.lap===s.lap+1;
    const completed=lapIncrement?c.lap-1:counterIncrement?c.lapCompleted:null;
    const recentCross=s.cross&&t-s.cross.at<=5&&s.cross.lap===completed;
    const recordLap=(lap,time,usedEqual=false)=>{
      if(!Number.isSafeInteger(lap)||lap<0||!Number.isFinite(time)||time<=0)return;
      s.laps.set(lap,s.dirty.has(lap)?null:time);trimHist(s.laps);
      if(usedEqual)s.resolvedEqual={lap,at:t};
      s.pend=null;s.pendAt=null;s.wait=null;s.waitAt=null;
    };
    if(completed!=null&&(recentCross||counterIncrement)){
      s.pend=completed;s.pendAt=t;s.resolvedEqual=null;
      if(Number.isFinite(s.wait)&&s.waitAt!=null&&t-s.waitAt<=5)recordLap(s.pend,s.wait);
    }
    if (!s.seen) { s.seen=true;s.last=c.lastLap; }
    else if (Number.isFinite(c.lastLap)&&c.lastLap>0&&c.lastLap!==s.last) {
      if(s.pend!=null&&s.pendAt!=null&&t-s.pendAt<=5)recordLap(s.pend,c.lastLap);
      else if(s.resolvedEqual&&t-s.resolvedEqual.at<=5){s.laps.set(s.resolvedEqual.lap,s.dirty.has(s.resolvedEqual.lap)?null:c.lastLap);s.resolvedEqual=null;}
      else if(p<.1||p>.9||physicalCross){s.wait=c.lastLap;s.waitAt=t;}
      s.last=c.lastLap;
    }
    if(s.pend!=null&&s.cross?.lap===s.pend&&t-s.cross.at>=.5&&t-s.cross.at<=5&&
      Number.isFinite(c.lastLap)&&c.lastLap>0&&Number.isFinite(s.cross.duration)&&
      Math.abs(c.lastLap-s.cross.duration)<=s.cross.tolerance&&
      (!Number.isInteger(c.lapCompleted)||c.lapCompleted>=s.pend))recordLap(s.pend,c.lastLap,true);
    if(s.pendAt!=null&&t-s.pendAt>5){s.pend=null;s.pendAt=null;}
    if(s.waitAt!=null&&t-s.waitAt>5){s.wait=null;s.waitAt=null;}
    if(s.resolvedEqual&&t-s.resolvedEqual.at>5)s.resolvedEqual=null;
    s.lastCompleted=c.lapCompleted;

    // --- сектора: the same boundary parser and monotone progress as LapClock.
    // Process physical boundaries in travel order; repeated p and duplicate
    // raw lap updates cannot close an extra sector. A counter-only increment is
    // evidence for official last-lap result, not a sector crossing.
    for(const b of boundaries){
      const j=b.idx;
      if(starts.length>1&&s.enter&&s.enter.sector===(j+starts.length-1)%starts.length){
        const idx=s.enter.sector;
        if(idx<MAX_SECTORS&&b.time>s.enter.t){
          const row=s.secs.get(s.enter.lap)||Array(starts.length).fill(null);
          row[idx]=s.enter.dirty||timingDirty||prev?.dirty?null:b.time-s.enter.t;
          s.secs.set(s.enter.lap,row);trimHist(s.secs);
          s.secDone={idx,n:(s.secDone?.n??0)+1};
        }
      }
      if(b.line&&s.timingLap!=null)s.timingLap++;
      if(starts.length>1&&s.timingLap!=null)s.enter={sector:j,t:b.time,lap:s.timingLap,dirty:!!(timingDirty||prev?.dirty)};
    }
    if(a?.kind!=='duplicate')s.prev={p:a?.kind==='forward'?a.p:p,t,dirty:timingDirty};
    s.lap=c.lap;
  }
}

function buildRaceState(snap, opts = {}) {
  const { vars, session } = snap;
  // Версия YAML может повториться после реконнекта. Учитываем сессию и сам объект YAML,
  // чтобы не оставить старый состав даже при переподключении в ту же сессию.
  const dKey = JSON.stringify([snap.source, session?.WeekendInfo?.SessionID, session?.WeekendInfo?.SubSessionID, vars.SessionNum, snap.sessionVersion]);
  if (driverCache.version !== dKey || driverCache.session !== session) {
    driverCache = { version: dKey, session, drivers: driverIndex(session), tires: tireNames(session) };
  }
  const drivers = driverCache.drivers;
  const sess = currentSession(session, vars.SessionNum);
  const kind = sessionKind(sess);
  const refIdx = referenceCar(vars);

  // Результаты из YAML (обновляются раз в несколько секунд) — запасной источник позиций
  const results = new Map();
  for (const r of sess?.ResultsPositions || []) results.set(r.CarIdx, r);

  const pct = vars.CarIdxLapDistPct || [];
  const cars = [];
  for (const d of drivers.values()) {
    const i = d.carIdx;
    const rawSurface=vars.CarIdxTrackSurface?.[i];
    const surface=Number.isInteger(rawSurface)&&rawSurface>=-1&&rawSurface<=3?rawSurface:null;
    const p = pct[i] ?? -1;
    const res = results.get(i);
    const best = vars.CarIdxBestLapTime?.[i] ?? -1;
    cars.push({
      ...d,
      inWorld: surface != null && surface !== -1 && validPct(p),
      // Preserve source validity separately; an on-track car with no position is unknown, not absent.
      trackSurface: surface,
      positionKnown: validPct(p),
      lapDistPct: p,
      lap: vars.CarIdxLap?.[i] ?? -1,
      rawLap: Number.isInteger(vars.CarIdxLap?.[i]) ? vars.CarIdxLap[i] : null,
      lapCompleted: Number.isInteger(vars.CarIdxLapCompleted?.[i]) && vars.CarIdxLapCompleted[i] >= 0 ? vars.CarIdxLapCompleted[i] : null,
      totalDist: (vars.CarIdxLap?.[i] ?? 0) + (validPct(p) ? p : 0),
      estTime: vars.CarIdxEstTime?.[i] ?? 0,
      f2Time: nonnegative(vars.CarIdxF2Time?.[i]),
      onPitRoad: bool(vars.CarIdxOnPitRoad?.[i]),
      pitKnown: bool(vars.CarIdxOnPitRoad?.[i])!=null,
      bestLap: positive(best)??positive(res?.FastestTime),
      lastLap: positive(vars.CarIdxLastLapTime?.[i]),
      livePos: rank(vars.CarIdxPosition?.[i]),
      liveClassPos: rank(vars.CarIdxClassPosition?.[i]),
      resultsClassPos: Number.isSafeInteger(res?.ClassPosition)&&res.ClassPosition>=0?res.ClassPosition+1:null,
      resultsLapsComplete: res?.LapsComplete ?? null,
      isPlayer: i === vars.PlayerCarIdx,
      isCamera: i === refIdx,
      status: flagBits(vars.CarIdxSessionFlags?.[i])==null?null:{
        black: !!((vars.CarIdxSessionFlags?.[i] ?? 0) & F.black),
        furled: !!((vars.CarIdxSessionFlags?.[i] ?? 0) & F.furled),
        repair: !!((vars.CarIdxSessionFlags?.[i] ?? 0) & F.repair),
        dq: !!((vars.CarIdxSessionFlags?.[i] ?? 0) & F.disqualify),
      },
      tire: tireInfo(vars.CarIdxTireCompound?.[i], driverCache.tires),
    });
  }

  const progressTracker = opts.progressTracker ?? defaultProgress;
  progressTracker.update(snap, cars);
  opts.pitProgress?.update(snap, cars, kind, opts.freezePitProgress);

  // Классы: позиции внутри класса, лидер, SOF, оценка iRating
  const classes = new Map();
  for (const c of cars) {
    if (!classes.has(c.classId)) {
      classes.set(c.classId, {
        id: c.classId, name: c.className, color: c.classColor, relSpeed: c.classRelSpeed,
        estLap: c.classEstLap, cars: [],
      });
    }
    classes.get(c.classId).cars.push(c);
  }

  // В гонке после старта порядок считаем «вживую» по пройденной дистанции (круги + доля круга): позиции iRacing
  // (CarIdxPosition, CarIdxClassPosition) и время отрыва (CarIdxF2Time) обновляются только при пересечении линии.
  const live = kind === 'race' && (vars.SessionState ?? 0) >= 4;
  const eventType=String(session?.WeekendInfo?.EventType??'').trim().toLowerCase();
  const rated=(snap.source==='iracing'||snap.source==='demo')&&live&&bool(session?.WeekendInfo?.Official)===true&&(!eventType||eventType==='race')&&bool(session?.WeekendInfo?.TeamRacing)!==true&&!vars.IsReplayPlaying;
  const roster=(session?.DriverInfo?.Drivers||[]).filter(d=>bool(d.CarIsPaceCar)!==true&&bool(d.IsSpectator)!==true);
  const rosterValid=roster.every(d=>Number.isSafeInteger(d.CarIdx)&&d.CarIdx>=0)&&new Set(roster.map(d=>d.CarIdx)).size===roster.length;

  for (const cls of classes.values()) {
    const sorted = live ? liveRaceOrder(cls.cars, (c) => c.liveClassPos || c.resultsClassPos)
      : [...cls.cars].sort((a, b) => classOrder(a, b, kind));
    assignPositions(sorted,c=>kind==='race'?c.liveClassPos??c.resultsClassPos:c.resultsClassPos??c.liveClassPos,'classPos',live);
    if(kind!=='race'&&!sorted.some(c=>c.classPos!=null)&&sorted.every(c=>c.bestLap!=null))sorted.forEach((c,i)=>{c.classPos=i+1;c.classPosSource='observed-best-lap';});
    cls.cars = sorted;
    cls.leader = sorted.find(c=>c.classPos===1)??null;
    const completeRatings=rosterValid&&sorted.every(c=>!c.isAI&&c.classId!=null);
    cls.sof = completeRatings?strengthOfField(sorted.map(c=>c.irating)):null;
    cls.sofEstimated=cls.sof!=null;
    cls.fastest = sorted.reduce((m, c) => (c.bestLap && (!m || c.bestLap < m) ? c.bestLap : m), null);

    if(rated&&completeRatings&&completeRanks(sorted,c=>c.liveClassPos)){
      const deltas=estimateIratingDeltas(sorted.map(c=>({carIdx:c.carIdx,irating:c.irating,position:c.classPos})));
      for(const c of sorted){c.iratingDelta=deltas.get(c.carIdx)??null;c.iratingEstimated=c.iratingDelta!=null;c.iratingEligibility=c.iratingEstimated?'official-session-ranked-unverified':null;}
    }
    sorted.forEach((c, i) => {
      c.gap = gapToLeader(c, cls.leader, kind, live, progressTracker, vars.SessionTime);
      c.int = gapToLeader(c, c.classPos===1?c:sorted.find(x=>x.classPos===c.classPos-1), kind, live, progressTracker, vars.SessionTime); // интервал — тот же расчёт, но до машины впереди
    });
  }

  // общая позиция (для «P7» в подвале): тоже по дистанции, если порядок живой
  const overall = live ? liveRaceOrder(cars, (c) => c.livePos) : [...cars].sort((a, b) => (a.livePos || 999) - (b.livePos || 999));
  assignPositions(overall,c=>c.livePos,'overallPos',live);

  updateGrid(snap, kind, cars);
  trackPits(snap, cars);
  (opts.outLapTracker ?? defaultOutLaps).update(snap, cars);
  trackTiming(snap, cars, snap.session?.SplitTimeInfo?.Sectors);
  for (const c of cars) {
    const start = kind === 'race' ? grid.map.get(c.carIdx) : null;
    c.posChange = start?.owner===identityKey(c)&&c.classPos!=null?start.rank-c.classPos:null; // > 0 — отыграл позиции
  }
  opts.pitProgress?.afterRace(snap, cars);

  const ref = cars.find((c) => c.carIdx === refIdx) || null;
  const totalTime = parseSessionTime(sess?.SessionTime) ?? (vars.SessionTimeTotal > 0 ? vars.SessionTimeTotal : null);
  const clock = raceClock(snap, kind, totalTime);
  const incidentLimit = parseInt(session?.WeekendInfo?.WeekendOptions?.IncidentLimit, 10);

  return {
    kind,
    demo: snap.source === 'demo',
    source: snap.source,
    fuelSessionKey: JSON.stringify([snap.source, session?.WeekendInfo?.SessionID, session?.WeekendInfo?.SubSessionID, vars.SessionNum]),
    sessionName: String(sess?.SessionName || sess?.SessionType || '').toUpperCase(),
    cars, classes, ref, refIdx, vars, progressTracker,
    trackLength: session?.WeekendInfo?.TrackLength,
    trackKey: `${session?.WeekendInfo?.TrackName || session?.WeekendInfo?.TrackDisplayName || ''}|${session?.WeekendInfo?.TrackConfigName ?? ''}`,
    trackIdentity: { source: snap.source, trackId: String(session?.WeekendInfo?.TrackName || session?.WeekendInfo?.TrackID || '').trim(),
      trackConfig: String(session?.WeekendInfo?.TrackConfigName || '').trim(),
      known: (snap.source === 'iracing' || snap.source === 'demo') && !!(session?.WeekendInfo?.TrackName || session?.WeekendInfo?.TrackID) },
    pitSpeedLimit: session?.WeekendInfo?.TrackPitSpeedLimit,
    driverInfo: session?.DriverInfo,
    sectorsInfo: session?.SplitTimeInfo?.Sectors,
    multiClass: classes.size > 1,
    sof: rosterValid&&cars.every(c=>!c.isAI)?strengthOfField(cars.map(c=>c.irating)):null,
    sofEstimated: true,
    session: {
      elapsed: clock.elapsed,
      remain: Number.isFinite(vars.SessionTimeRemain)&&vars.SessionTimeRemain >= 0 && vars.SessionTimeRemain < 604800 ? vars.SessionTimeRemain : null,
      total: clock.total,
      lapsTotal: Number.isSafeInteger(vars.SessionLapsTotal)&&vars.SessionLapsTotal > 0 && vars.SessionLapsTotal < 32767 ? vars.SessionLapsTotal : null,
    },
    incidents: lapNumber(vars.PlayerCarMyIncidentCount),
    incidentLimit: Number.isFinite(incidentLimit) ? incidentLimit : null,
  };
}

// Часы гонки. SessionTime идёт с начала сессии (с сетки и круга прогрева), а длина в описании сессии может включать то же лишнее время:
// выходило «16 из 122 мин» вместо «16 из 120». Остаток (SessionTimeRemain) стартует с зелёного флага и честный: длину гонки берём как остаток
// перед зелёным, прошло = длина − остаток. Если оверлей запущен посреди гонки, зелёного не видели — считаем как раньше.
let rclock = { key: null, total: null, last: null };
function raceClock(snap, kind, totalTime) {
  const { vars, session } = snap;
  const plain = { elapsed:Number.isFinite(vars.SessionTime)?vars.SessionTime:null,total:totalTime };
  if (kind !== 'race') return plain;
  const key = `${snap.source}|${session?.WeekendInfo?.SubSessionID ?? 0}|${vars.SessionNum}`;
  if (rclock.key !== key) rclock = { key, total: null, last: null };
  const remain = vars.SessionTimeRemain;
  if (!(remain >= 0 && remain < 604800)) return plain;
  const state = vars.SessionState ?? 0;
  if (rclock.total == null) {
    if (state >= 1 && state <= 3) rclock.last = remain;               // до зелёного остаток равен длине гонки
    else if (state === 4 && rclock.last != null && remain >= rclock.last - 5) rclock.total = Math.max(rclock.last, remain);
    if (rclock.total == null) return state >= 1 && state <= 3 && rclock.last != null ? { elapsed: 0, total: rclock.last } : plain;
  }
  return { elapsed: Math.max(rclock.total - remain, 0), total: rclock.total };
}

function updateGrid(snap, kind, cars) {
  const { vars, session } = snap;
  if (kind !== 'race') return;
  const key = JSON.stringify([snap.source,session?.WeekendInfo?.SessionID,session?.WeekendInfo?.SubSessionID,vars.SessionNum]);
  if (grid.key !== key) {
    grid = { key, map: new Map(), frozen: false };
    const q = session?.QualifyResultsInfo?.Results;
    if (Array.isArray(q) && q.length) {
      // ClassPosition в YAML — с нуля
      for(const r of q){const c=cars.find(c=>c.carIdx===r.CarIdx);if(c&&Number.isSafeInteger(r.ClassPosition)&&r.ClassPosition>=0)grid.map.set(r.CarIdx,{rank:r.ClassPosition+1,owner:identityKey(c)});}
      grid.frozen = grid.map.size > 0;
    }
  }
  if (grid.frozen) return;
  if (vars.SessionState >= 4) { grid.frozen = true; return; }
  for(const c of cars)if(c.classPos&&c.liveClassPos)grid.map.set(c.carIdx,{rank:c.classPos,owner:identityKey(c)});
}

// Порядок внутри класса: живая позиция в гонке, иначе результаты, иначе лучший круг
const raceDistance=car=>absoluteProgress(car,{held:true});
const hasObservedDistance=c=>c.inWorld===true&&raceDistance(c)!=null;
function completeRanks(cars,rankOf){const ranks=cars.map(rankOf);return ranks.every(r=>rank(r)!=null&&r<=cars.length)&&new Set(ranks).size===cars.length;}
function assignPositions(sorted,rankOf,field,live){
  const ranks=new Map();for(const c of sorted){const r=rank(rankOf(c));if(r!=null&&r<=sorted.length)ranks.set(r,(ranks.get(r)||0)+1);}
  const valid=c=>{const r=rank(rankOf(c));return ranks.get(r)===1?r:null;};
  // In a race, observed progress and uniquely reserved official slots give a
  // coherent order. An unclassified/missing competitor is not assigned a rank
  // just because its fallback list index happens to be known.
  const coherent=live&&sorted.every(c=>hasObservedDistance(c)||valid(c)!=null);
  for(const [i,c] of sorted.entries()){
    c[field]=coherent?i+1:valid(c);
    c[field+'Source']=coherent?(hasObservedDistance(c)?'observed-order':'official-slot'):valid(c)!=null?'official':null;
    c[field+'Official']=valid(c);
  }
}
// A pairwise choice of "live if both present, otherwise official" is not
// transitive: A can outrank C on the track, C outrank B and B outrank A on paper.
// Reserve valid official slots for unavailable cars, then fill the other slots
// by observed progress. No official slot is invented for an unclassified car.
function liveRaceOrder(cars, rankOf) {
  const pos = (c) => { const p = rankOf(c); return Number.isInteger(p) && p > 0 ? p : Infinity; };
  const ranked = (a, b) => pos(a) - pos(b) || a.carIdx - b.carIdx;
  const active = [], absent = [];
  for (const c of cars) (hasObservedDistance(c) ? active : absent).push(c);
  active.sort((a, b) => raceDistance(b) - raceDistance(a) || ranked(a, b));
  absent.sort(ranked);
  const slots = new Array(cars.length), unresolved = [];
  for (const c of absent) {
    const i = pos(c) - 1;
    if (i < slots.length && !slots[i]) slots[i] = c;
    else unresolved.push(c); // missing, conflicting, or now outside the current field
  }
  const movingThenUnknown = active.concat(unresolved);
  let next = 0;
  for (let i = 0; i < slots.length; i++) if (!slots[i]) slots[i] = movingThenUnknown[next++];
  return slots;
}
function classOrder(a, b, kind) {
  const pa = kind === 'race' ? (a.liveClassPos || a.resultsClassPos) : (a.resultsClassPos || 0);
  const pb = kind === 'race' ? (b.liveClassPos || b.resultsClassPos) : (b.resultsClassPos || 0);
  if (pa && pb) return pa - pb;
  if (pa) return -1;
  if (pb) return 1;
  if (a.bestLap && b.bestLap) return a.bestLap - b.bestLap;
  if (a.bestLap) return -1;
  if (b.bestLap) return 1;
  return (absoluteProgress(b)??-Infinity)-(absoluteProgress(a)??-Infinity)||a.carIdx-b.carIdx;
}

// Отрыв: в гонке — по дистанции (живой), иначе по лучшему кругу.
// Время до лидера/машины впереди = недостающая доля круга × темп этой машины; на круг и больше — «+N кругов».
function gapToLeader(car, leader, kind, live = false, tracker, now) {
  const none={type:'none'};
  if(!leader||car.classPos==null)return none;
  if(car===leader)return{type:'leader'};
  if(kind==='race'){
    const a=absoluteProgress(leader,{held:live}),b=absoluteProgress(car,{held:live});
    if(a==null||b==null)return none;
    const delta=a-b;if(delta< -1e-8)return none;
    const lapsDown=Math.floor(Math.max(delta,0));
    if(lapsDown>=1)return{type:'laps',value:lapsDown};
    if(live&&car.inWorld&&leader.inWorld){
      const held=a!==leader.totalDist||b!==car.totalDist;
      const {gap,estimated}=passage(held?null:tracker,leader,car,Math.max(delta,0),now);
      return gap==null?none:{type:'time',value:gap,estimated,observedAt:Number.isFinite(now)?now:null,crossedAt:!estimated&&Number.isFinite(now)?now-gap:null};
    }
    if(car.f2Time==null||leader.f2Time==null)return none;
    const t=car.f2Time-leader.f2Time;
    return t>0?{type:'time',value:t}:none;
  }
  if(car.bestLap&&leader.bestLap)return{type:'time',value:car.bestLap-leader.bestLap};
  return none;
}

// A wall-clock source interruption is an unobserved trajectory even if the
// simulator clock resumes only a few milliseconds later. Retain confirmed
// histories, never finish the old in-progress sector or pit interval.
function interruptFieldObservations(){
  for(const s of pits.cars.values()){s.on=false;s.valid=false;s.observed=false;}
  for(const s of timing.cars.values())Object.assign(s,{prev:null,enter:null,pend:null,wait:null,waitAt:null,pendAt:null,lastCross:null,cross:null,resolvedEqual:null,timingLap:null,timingMismatchAt:null,lap:null,lastCompleted:null,last:null,seen:false});
}
module.exports = { buildRaceState, trackPits, trackTiming, interruptFieldObservations };
