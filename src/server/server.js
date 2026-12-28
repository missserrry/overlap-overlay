// Сервер телеметрии: читает iRacing (или демо), считает модели и раздаёт их по WebSocket.
//   HTTP:  http://127.0.0.1:<port>/relative/   /standings/   — страницы оверлеев (работают и в OBS/браузере)
//   WS:    ws://127.0.0.1:<port>/ws/relative   /ws/standings   /ws/weather   /ws/digiflag   /ws/radar   /ws/dash   /ws/sectors   /ws/laps   /ws/rejoin   /ws/fuel   /ws/pitlimit   /ws/traffic   /ws/forecast   /ws/radarbars   /ws/brakezone   /ws/braketrace
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { IRacingSdk } = require('../telemetry/irsdk');
const { LmuSdk } = require('../telemetry/lmu');
const { DemoSource } = require('../telemetry/demo');
const { TELEMETRY_VARS, simContext, driverIndex } = require('../model/common');
const { buildRaceState,interruptFieldObservations } = require('../model/race');
const { PitProgressTracker } = require('../model/pitprogress');
const { ProgressTracker,sessionKey } = require('../model/progress');
const { buildRelative } = require('../model/relative');
const { buildStandings } = require('../model/standings');
const { buildInfo } = require('../model/info');
const { buildWeather } = require('../model/weather');
const {extractWeather,redactWeather}=require('../model/weather-data');
const { buildFlags } = require('../model/flags');
const { buildRadar, buildRadarBars } = require('../model/radar');
const { buildDash } = require('../model/dash');
const { buildSectors } = require('../model/sectors');
const { buildLaps } = require('../model/laps');
const { LapClock } = require('../model/lapclock');
const { SourceFreshness,STALE_MS } = require('../model/timing-freshness');
const {performance}=require('node:perf_hooks');
const {readOwnTelemetry}=require('../model/own-telemetry');
const {identityKey}=require('../model/route-status');
const {redactTable,redactTableOwn}=require('../../overlays/common/table-freshness.js');
const { OutLapTracker } = require('../model/outlap');
const { buildRejoin } = require('../model/rejoin');
const { FuelTracker, setFuelStore } = require('../model/fuel');
const { buildPit,PitTracker } = require('../model/pitlimit');
const { buildTraffic } = require('../model/traffic');
const { buildBrakeZone, buildBrakeTrace, advanceTraining,resetBrakeZone,setLog: setTrainingLog } = require('../model/brakezone');
const { ForecastTracker } = require('../model/forecast');

const ROOT = path.resolve(__dirname, '..', '..');
const STATIC_DIRS = {
  '/fonts/': path.join(ROOT, 'node_modules', '@fontsource', 'montserrat', 'files'),
  '/vendor/inter/': path.join(ROOT, 'node_modules', '@fontsource-variable', 'inter', 'files'),
  '/vendor/mono/': path.join(ROOT, 'node_modules', '@fontsource', 'jetbrains-mono', 'files'),
  '/vendor/icons/': path.join(ROOT, 'node_modules', 'lucide-static', 'icons'),
  '/vendor/three/': path.join(ROOT, 'node_modules', 'three', 'build'),
  '/': path.join(ROOT, 'overlays'),
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.glb': 'model/gltf-binary',
};

const CHANNELS = {
  relative: (race, opts) => ({ ...buildRelative(race, opts.relative), info: buildInfo(race) }),
  standings: (race, opts) => ({ ...buildStandings(race, opts.standings), info: buildInfo(race) }),
  weather: (race) => buildWeather(race),
  digiflag: (race) => buildFlags(race),
  radar: (race) => buildRadar(race),
  radarbars: (race) => buildRadarBars(race),
  dash: (race) => ({ ...buildDash(race), info: buildInfo(race) }),
  sectors: (race) => buildSectors(race),
  laps: (race) => buildLaps(race),
  rejoin: (race) => buildRejoin(race),
  fuel: (race) => race.fuelFrame,
  pitlimit: (race) => buildPit(race),
  traffic: (race) => buildTraffic(race),
  brakezone: (race, opts) => buildBrakeZone(race, opts.trainingRef),
  braketrace: (race, opts) => buildBrakeTrace(race, opts.trainingRef),
  forecast: (race, opts, fc) => fc.frame(),
};

// Field and own observations have different clocks in LMU. Build this local
// own view exclusively from accepted snapshots; never change cached field cars.
const OWN_FIELDS=['PlayerCarIdx','CamCarIdx','IsOnTrack','IsInGarage','IsReplayPlaying','Gear','RPM','Speed','Throttle','Brake','Clutch','SteeringWheelAngle','BrakeABSactive','EngineWarnings','ShiftIndicatorPct','FuelLevel','FuelLevelPct','OilTemp','WaterTemp','dcBrakeBias','PlayerCarTowTime','PlayerCarMyIncidentCount','LapDistPct','Lap','LapCompleted','PlayerTrackSurface','OnPitRoad','LapCurrentLapTime','LapBestLapTime','LapLastLapTime','LapDeltaToBestLap','LapDeltaToBestLap_OK'];
function ownView(ownSnap,fieldSnap,fieldRace,domain,fieldAvailable){
  const v=ownSnap.vars||{},p=v.PlayerCarIdx;
  const actual=driverIndex(ownSnap.session).get(p);
  if(!actual)return null;
  let vars=v;
  if(ownSnap.source==='lmu'){
    vars={...(fieldSnap?.vars||{})};
    for(const k of OWN_FIELDS){if(Object.hasOwn(v,k))vars[k]=v[k];else delete vars[k];}
    // Field clock is still the accepted scoring clock, not the own elapsed stamp.
    if(!fieldSnap)vars.SessionTime=null;
  }
  const candidate=fieldRace?.cars?.find(c=>c.carIdx===p&&c.carId===actual.carId&&c.userId===actual.userId&&c.vehicleId===actual.vehicleId&&c.nativeCarId===actual.nativeCarId&&c.name===actual.name);
  const own=readOwnTelemetry({vars,ref:actual});
  const ref={...(candidate||actual),inWorld:true,positionKnown:own.p!=null,
    lapDistPct:own.p??-1,lap:own.rawLap??-1,rawLap:own.rawLap,lapCompleted:own.completed,
    totalDist:own.rawLap!=null&&own.p!=null?own.rawLap+own.p:null,
    trackSurface:own.surface,onPitRoad:own.pit,pitKnown:own.pit!=null};
  if(!fieldAvailable){ref.classPos=null;ref.overallPos=null;ref.livePos=null;ref.trackSpeed=null;}
  else if(!candidate?.positionKnown){ref.classPos=Number.isSafeInteger(candidate?.liveClassPos)&&candidate.liveClassPos>0?candidate.liveClassPos:null;ref.overallPos=Number.isSafeInteger(candidate?.livePos)&&candidate.livePos>0?candidate.livePos:null;}
  const w=ownSnap.session?.WeekendInfo||{};
  const cars=(fieldRace?.cars||[]).map(c=>c.carIdx===p?ref:c);if(!cars.some(c=>c.carIdx===p))cars.push(ref);
  return {...(fieldRace||{}),source:ownSnap.source,demo:ownSnap.source==='demo',vars,ref,refIdx:p,
    cars,classes:fieldRace?.classes||new Map(),
    driverInfo:ownSnap.session?.DriverInfo,trackLength:w.TrackLength,trackKey:(w.TrackName||w.TrackDisplayName||'')+'|'+(w.TrackConfigName||''),
    trackIdentity:{source:ownSnap.source,trackId:String(w.TrackName||w.TrackID||'').trim(),trackConfig:String(w.TrackConfigName||'').trim(),known:(ownSnap.source==='iracing'||ownSnap.source==='demo')&&!!(w.TrackName||w.TrackID)},
    fuelSessionKey:JSON.stringify([ownSnap.source,w.SessionID,w.SubSessionID,vars.SessionNum]),
    sourceObservation:{...domain.observation,at:domain.at}};
}
const staleData=reason=>({active:false,available:false,stale:true,reason:reason||'stale-source'});

function startServer(options = {}) {
  const opts = {
    port: 8900,
    rateHz: 15,
    demo: 'auto', // 'auto' — демо, пока iRacing не в сессии; 'on' — всегда демо; 'off' — только живые данные
    relative: {},
    standings: {},
    ...options,
  };

  setTrainingLog({ info: opts.log, debug: opts.debug });   // строки «[training]» в лог приложения
  const pitProgress = new PitProgressTracker(opts.log || console.log);
  const progressTracker = new ProgressTracker();
  const ownProgressTracker=new ProgressTracker();
  const lapClock = new LapClock(opts.log || console.log);
  const freshness=new SourceFreshness();resetBrakeZone();
  const outLapTracker = new OutLapTracker(opts.log || console.log);
  const sdk = new IRacingSdk();
  const lmu = new LmuSdk();
  setFuelStore(opts.fuelStateFile || null);
  const fuelTracker = new FuelTracker();
  const forecastTracker = new ForecastTracker();
  let demo = null;
  let lastOpenAttempt = 0, lastLmuAttempt = 0;
  const listeners = new Set();
  const sessionListeners = new Set(); // новый сессионный YAML живого iRacing (для загрузки ливрей)
  let lastSessionVersion = -1;
  let lastSession = null;

  const server = http.createServer((req, res) => {
    try { serveStatic(req, res); } catch (e) { console.error('[server] http:', e); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  // Клиенты только присылают подключение; кадры от них не нужны, поэтому лимит размера маленький
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const clients = new Map(Object.keys(CHANNELS).map((k) => [k, new Set()]));

  server.on('upgrade', (req, socket, head) => {
    const name = (req.url || '').split('?')[0].replace(/^\/ws\//, '');
    if (!clients.has(name)) return socket.destroy();
    // Чужая веб-страница не должна читать телеметрию через браузер: пускаем без Origin (OBS, скрипты),
    // свои страницы (тот же хост, localhost, file://) и больше никого
    if (!originAllowed(req)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', (e) => debug(`[server] канал ${name}: ошибка сокета: ${e.message}`));
      clients.get(name).add(ws);
      debug(`[server] канал ${name}: страница подключилась (${clients.get(name).size})`);
      if(lastMessages[name]){
        const m=JSON.parse(lastMessages[name]);
        const lag=Math.max(0,performance.now()-lastMessageAt[name]);
        if(m.barrier)m.barrier.ageMs+=lag;
        if(m.historyFrame){m.historyFrame.ageMs+=lag;if(m.historyFrame.ageMs>=3000){delete m.historyFrame;m.data=null;}}
        if(m.frame){m.frame.ageMs+=lag;if(m.frame.ageMs>=STALE_MS){const old=m.frame;delete m.frame;m.barrier=old;if((name==='relative'||name==='standings')&&old.ageMs<3000){m.historyFrame=old;m.data=redactTable(m.data);}else m.data=staleData('stale-source');}}
        if(m.data?.weatherFrame){m.data.weatherFrame.ageMs+=lag;if(m.data.weatherFrame.ageMs>=STALE_MS){m.data.weatherFrame=null;m.data.weather=null;m.data.info=redactWeather(m.data.info);}}
        if(m.data?.fieldFrame){m.data.fieldFrame.ageMs+=lag;if(m.data.fieldFrame.ageMs>=STALE_MS){m.data.fieldBarrier=m.data.fieldFrame;m.data.fieldFrame=null;m.data.fieldAvailable=false;m.data.classPos=null;m.data.info=null;}}
        ws.send(JSON.stringify(m));
      }
      ws.on('close', () => { clients.get(name).delete(ws); debug(`[server] канал ${name}: страница отключилась (${clients.get(name).size})`); });
    });
  });

  const lastMessages = {},lastMessageAt={};
  let status = { source: 'none', connected: false };

  // Здоровье каналов (по одному на оверлей): сколько страниц подключено, когда последний раз данные ушли без ошибки,
  // какая была последняя ошибка модели. Идёт в отчёт и в сторожа главного процесса.
  const debug = opts.debug || (() => {});
  const health = new Map(Object.keys(CHANNELS).map((k) => [k, { errors: 0, failing: false, lastError: '', lastOkAt: 0 }]));
  function markOk(name) {
    const h = health.get(name);
    h.lastOkAt = Date.now();
    if (h.failing) { h.failing = false; console.log(`[server] канал ${name}: снова работает`); }
  }
  function markError(name, e) {
    const h = health.get(name);
    h.errors++;
    h.lastError = String(e?.message || e);
    if (!h.failing) { h.failing = true; console.error(`[server] канал ${name}: ошибка модели, оверлей не обновляется: ${e?.stack || e}`); }
  }

  // переоткрываем общую память не чаще раза в 2 с, если игра ещё не запускалась
  function readIracing() {
    if (!(sdk.ptr || Date.now() - lastOpenAttempt > 2000)) return null;
    lastOpenAttempt = Date.now();
    try {
      return sdk.read(TELEMETRY_VARS);
    } catch (e) {
      console.warn('[irsdk] read failed:', e.message);
      sdk.close();
      return null;
    }
  }
  function readLmu() {
    if (!(lmu.ptr || Date.now() - lastLmuAttempt > 2000)) return null;
    lastLmuAttempt = Date.now();
    try {
      return lmu.read();
    } catch (e) {
      console.warn('[lmu] read failed:', e.message);
      lmu.close();
      return null;
    }
  }

  function readSnapshot() {
    let snap = null;
    if (opts.demo !== 'on') {
      // сначала источник выбранной игры, потом другой: если запущена только одна игра, находится именно она
      const order = (typeof opts.game === 'function' ? opts.game() : opts.game) === 'lmu'
        ? [['lmu', readLmu], ['iracing', readIracing]] : [['iracing', readIracing], ['lmu', readLmu]];
      for (const [source, read] of order) {
        const got = read();
        if (got?.connected && got.session) { snap = { ...got, source }; break; }
      }
    }
    if (snap) {
      const sKey = `${snap.source}:${snap.sessionVersion}`;
      if (sKey !== lastSessionVersion) {
        lastSessionVersion = sKey;
        lastSession = { session: snap.session, loadNumTextures: !!snap.vars.LoadNumTextures };
        for (const fn of sessionListeners) {
          try { fn(snap.session, !!snap.vars.LoadNumTextures); } catch (e) { console.error('[server] session listener:', e); }
        }
      }
      return snap;
    }
    if (opts.demo === 'on' || opts.demo === 'auto') {
      demo = demo || new DemoSource();
      return { ...demo.read(), source: 'demo' };
    }
    return { connected: false, source: 'none' };
  }

  // Пролаг интернета: на мгновение пропадают и ваша машина, и остальные пилоты (или сим отдаёт пустое состояние). Чтобы оверлеи
  // не мигали, на HOLD_MS замираем на последнем нормальном кадре; если провал затянулся — показываем как есть.
  const HOLD_MS=3000;
  let fieldSnap=null,fieldRace=null,ownSnap=null,ownRace=null,lastFieldAt=-Infinity,lastFieldStamp=null,lastFieldSource=null;
  let fuelFrame=null,fieldWeather=null,fieldData=new Map(),liveData=new Map();
  const pitTracker=new PitTracker();
  const accepted=d=>d?.first||d?.isNew;
  const historyNames=new Set(['relative','standings']);
  const tableNames=new Set(['relative','standings']);
  const scoreNames=new Set(['digiflag','weather','forecast']);
  const ownNames=['dash','fuel','sectors','laps','pitlimit','brakezone','braketrace','radar','radarbars'];
  const jointNames=['rejoin','traffic'];
  const clearOwn=reason=>{
    ownProgressTracker.reset();
    lapClock.interrupt(reason);fuelTracker.interrupt();resetBrakeZone();pitTracker.reset();
    ownSnap=null;ownRace=null;fuelFrame=null;for(const n of ownNames)liveData.delete(n);
  };
  const clearField=reason=>{
    progressTracker.reset();pitProgress.reset(reason);outLapTracker.reset(reason);interruptFieldObservations();
    fieldSnap=null;fieldRace=null;fieldWeather=null;for(const n of scoreNames)liveData.delete(n);
    try{forecastTracker.update({connected:false});}catch{}
  };
  const buildLive=(name,domain,race,fn)=>{
    try{
      const data=fn?fn():CHANNELS[name](race,opts,forecastTracker);
      liveData.set(name,{data,generation:domain.observation.generation,seq:domain.observation.seq});markOk(name);
    }catch(e){liveData.delete(name);markError(name,e);}
  };
  const cached=(name,domain)=>{
    const c=liveData.get(name),f=domain?.frame;
    return f&&c&&f.generation===c.generation&&f.seq===c.seq?c.data:null;
  };
  function tick() {
    const snap=readSnapshot(),wall=performance.now(),now=Date.now();
    const domains=freshness.observe(snap,wall),score=domains.scoring,own=domains.own,joint=domains.joint;
    const native=snap.source==='iracing'||snap.source==='demo';
    if(snap.source!=='none'&&lastFieldSource!=null&&lastFieldSource!==snap.source){fieldData=new Map();lastFieldStamp=null;lastFieldAt=-Infinity;}
    if(score.reset)clearField(score.reason);
    if(own.reset)clearOwn(own.reason);
    if(joint.reset)for(const n of jointNames)liveData.delete(n);
    if(accepted(score)){
      fieldSnap=snap;fieldData=new Map();lastFieldStamp=null;
      if(score.fresh){lastFieldAt=score.at;lastFieldStamp={...score.frame};lastFieldSource=snap.source;}
      fieldWeather=extractWeather(snap.vars,snap.source);
      try{
        fieldRace=buildRaceState(snap,{pitProgress,progressTracker,outLapTracker,freezePitProgress:typeof opts.freezePitProgress==='function'?opts.freezePitProgress()===true:opts.freezePitProgress===true});
        fieldRace.weather=fieldWeather;
      }catch(e){fieldRace=null;console.error('[server] field model:',e);}
      // Global flag source does not depend on a reference/player car.
      buildLive('digiflag',score,{vars:snap.vars});
      buildLive('weather',score,{vars:snap.vars,source:snap.source,kind:fieldRace?.kind,weather:fieldWeather});
      try{forecastTracker.update(snap,fieldWeather);buildLive('forecast',score,null,()=>forecastTracker.frame());}
      catch(e){liveData.delete('forecast');markError('forecast',e);}
    }
    if(accepted(own)){
      ownSnap=snap;ownRace=ownView(ownSnap,fieldSnap,fieldRace,own,score.fresh);
      if(ownRace){
        if(native){
          // Native own scalar progression has a distinct canonical path.
          // Field table timing still uses the accepted scoring arrays.
          ownProgressTracker.update(ownSnap,[ownRace.ref]);
          try{lapClock.tick(ownRace);ownRace.lapClock=lapClock.cache??{active:false};}catch(e){lapClock.interrupt('model-error');ownRace.lapClock={active:false};}
          try{fuelFrame=fuelTracker.tick(ownRace);}catch(e){fuelTracker.interrupt();fuelFrame=null;markError('fuel',e);}
          ownRace.fuelFrame=fuelFrame;
          buildLive('fuel',own,ownRace,()=>fuelFrame);
          buildLive('sectors',own,ownRace);buildLive('laps',own,ownRace);
          buildLive('pitlimit',own,ownRace,()=>pitTracker.tick(ownRace,own.at));
          buildLive('radar',own,ownRace);buildLive('radarbars',own,ownRace);
        }
        try{advanceTraining(ownRace,opts.trainingRef);}catch(e){resetBrakeZone();markError('brakezone',e);}
        buildLive('brakezone',own,ownRace);buildLive('braketrace',own,ownRace);
        buildLive('dash',own,ownRace,()=>{
          const d=buildDash(ownRace);
          return {...d,fieldAvailable:score.fresh&&!!fieldRace,info:score.fresh&&fieldRace?buildInfo({...fieldRace,vars:ownRace.vars,ref:ownRace.ref,fuelFrame:native?fuelFrame:null}):null};
        });
      }
    }
    if(accepted(joint)){
      const r=native?ownRace:ownSnap&&fieldSnap?ownView(ownSnap,fieldSnap,fieldRace,joint,score.fresh):null;
      if(r){
        if(!native){
          try{fuelFrame=fuelTracker.tick(r);}catch(e){fuelTracker.interrupt();fuelFrame=null;}
        }
        for(const n of jointNames)buildLive(n,joint,r);
      }
    }
    const canonicalOwn=native&&own.fresh&&score.fresh&&ownRace&&ownSnap===fieldSnap;
    const jointOwn=!native&&joint.fresh&&own.fresh&&score.fresh&&ownSnap&&fieldSnap;
    const freshFuel=canonicalOwn?fuelFrame:null;
    // Build the live Relative reference from the actual own accepted scalar
    // stream, and keep field timing/ranking untouched. Delegate measured
    // passage to the correct tracker at the same actual source timestamp.
    let relativeView=fieldRace,infoView=fieldRace;
    if(fieldRace){
      const common={...fieldRace,ownAvailable:false,fieldAvailable:score.fresh,fuelFrame:null};
      relativeView=infoView=common;
      if(canonicalOwn){
        const ref=ownRace.ref,track={headway:(car,fraction,t)=>car.carIdx===ref.carIdx&&identityKey(car)===identityKey(ref)?ownProgressTracker.headway(car,fraction,t):progressTracker.headway(car,fraction,t)};
        infoView={...common,ref,refIdx:ref.carIdx,cars:ownRace.cars,vars:ownRace.vars,ownAvailable:true,fuelFrame:freshFuel};
        relativeView={...infoView,progressTracker:track,canonicalOwn:true};
      }else if(jointOwn){
        const ref=fieldRace.cars.find(c=>c.carIdx===fieldRace.vars?.PlayerCarIdx);
        if(ref&&ownRace?.ref&&identityKey(ref)===identityKey(ownRace.ref)){
          const merged=ownView(ownSnap,fieldSnap,fieldRace,joint,score.fresh);
          if(merged){infoView={...common,ref:merged.ref,vars:merged.vars,ownAvailable:true};relativeView={...common,ownAvailable:true};}
        }
      }
    }
    const fieldInfo=score.fresh&&infoView?buildInfo(infoView):null;
    const next={source:snap.source,connected:!!snap.connected,stale:!score.fresh&&!own.fresh,...(snap.connected&&snap.session?simContext(snap):{})};
    if(JSON.stringify(next)!==JSON.stringify(status)){
      status=next;console.log('[server] '+JSON.stringify(status));listeners.forEach(fn=>fn(status));
    }
    for(const [name,build] of Object.entries(CHANNELS)){
      const subs=clients.get(name);
      if(!subs.size){delete lastMessages[name];delete lastMessageAt[name];continue;}
      let data=null,domain=null,historyFrame=null,packetSource=snap.source;
      try{
        if(historyNames.has(name)){
          domain=score;
          if(score.fresh&&fieldRace){
            if(!fieldData.has(name)){
              let m;
              if(name==='relative')m={...buildRelative(relativeView,opts.relative),info:fieldInfo,ownAvailable:relativeView.ownAvailable===true,canonicalOwn:relativeView.canonicalOwn===true};
              else if(name==='standings')m={...buildStandings(fieldRace,opts.standings),info:fieldInfo,ownAvailable:infoView.ownAvailable===true};
              fieldData.set(name,m);markOk(name);
            }
            data=fieldData.get(name);
            if(tableNames.has(name)&&data?.ownAvailable===true&&!(canonicalOwn||jointOwn))data=redactTableOwn(data);
          }else if(lastFieldStamp&&wall-lastFieldAt<HOLD_MS&&fieldData.has(name)){
            const held=fieldData.get(name);data=tableNames.has(name)?redactTable(held):{...held,stale:true};
            historyFrame={...lastFieldStamp,ageMs:Math.max(wall-lastFieldAt,0)};packetSource=lastFieldSource;
          }
        }else{
          domain=scoreNames.has(name)?score:jointNames.includes(name)?joint:own;
          if(snap.source==='lmu'&&['fuel','pitlimit','sectors','laps','radar','radarbars'].includes(name))data={active:false,available:false,reason:'unsupported-source'};
          else if(!domain.fresh)data=staleData(domain.reason);
          else{
            data=cached(name,domain)??staleData('model-unavailable');
            if(name==='dash'&&data?.active){
              if(!score.fresh||!fieldInfo)data={...data,fieldAvailable:false,classPos:null,info:null,weather:null,weatherFrame:null,fieldFrame:null,fieldBarrier:score.barrier??null};
              else data={...data,fieldAvailable:true,classPos:fieldInfo.classPos,info:fieldInfo,weather:fieldWeather,weatherFrame:score.frame,fieldFrame:score.frame,fieldBarrier:null};
            }
          }
        }
        if(name==='dash'&&!domain?.fresh&&data)data={...data,fieldAvailable:false,info:null,fieldFrame:score.fresh?score.frame:null,fieldBarrier:score.barrier??null};
        const msg=JSON.stringify({type:'model',source:packetSource,...(domain?.fresh&&domain.frame?{frame:domain.frame}:domain?.barrier?{barrier:domain.barrier}:{}),...(historyFrame?{historyFrame}:{}),data});
        lastMessages[name]=msg;lastMessageAt[name]=wall;
        for(const ws of subs)if(ws.readyState===1)ws.send(msg);
      }catch(e){
        markError(name,e);const msg=JSON.stringify({type:'model',source:snap.source,...(domain?.fresh&&domain.frame?{barrier:domain.frame}:domain?.barrier?{barrier:domain.barrier}:{}),data:staleData('model-error')});
        lastMessages[name]=msg;lastMessageAt[name]=wall;for(const ws of subs)if(ws.readyState===1)ws.send(msg);
      }
    }
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => {
      const timer = setInterval(tick, Math.round(1000 / opts.rateHz));
      console.log(`[server] http://127.0.0.1:${server.address().port}/  (demo=${opts.demo})`);
      resolve({
        port: server.address().port,
        get status() { return status; },
        onStatus(fn) { listeners.add(fn); },
        onSession(fn) { sessionListeners.add(fn); },
        get lastSession() { return lastSession; },
        health() {
          const now = Date.now();
          return Object.fromEntries([...health].map(([k, h]) => [k, {
            clients: clients.get(k).size, errors: h.errors, failing: h.failing, lastError: h.lastError,
            okAgo: h.lastOkAt ? Math.round((now - h.lastOkAt) / 1000) : null,
          }]));
        },
        setDemo(mode) { opts.demo = mode; },
        setTrainingRef(ref) { opts.trainingRef=ref;resetBrakeZone();liveData.delete('brakezone');liveData.delete('braketrace'); },   // эталон режима «Тренировка» (src/model/training.js)
        get demoMode() { return opts.demo; },
        lmuDiag() { return lmu.diag || null; },
        close() { freshness.clear();resetBrakeZone();pitTracker.reset();interruptFieldObservations();fuelTracker.reset(); progressTracker.reset(); pitProgress.reset('server-stopped'); lapClock.reset('server-stopped'); outLapTracker.reset('server-stopped'); clearInterval(timer); wss.close(); server.close(); sdk.close(); lmu.close(); },
      });
    });
  });
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return true;
  try {
    const u = new URL(origin);
    if (u.protocol === 'file:') return true;
    if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return true;
    return u.host === req.headers.host;
  } catch { return false; }
}

function serveStatic(req, res) {
  let url;
  try {
    url = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch { res.writeHead(400); return res.end('bad request'); }
  if (url.includes('\0')) { res.writeHead(400); return res.end('bad request'); }
  if (url.endsWith('/')) url += 'index.html';
  for (const [prefix, dir] of Object.entries(STATIC_DIRS)) {
    if (!url.startsWith(prefix)) continue;
    const file = path.join(dir, url.slice(prefix.length));
    const rel = path.relative(dir, file);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) break;
    return fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  res.writeHead(404); res.end('not found');
}

module.exports = { startServer };
