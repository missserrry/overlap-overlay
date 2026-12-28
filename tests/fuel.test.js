const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildFuel, setFuelStore } = require('../src/model/fuel');

const TANK = 60;
const LAP_S = 90;
const HZ = 2;  // 0.5s coherent samples; a 22.5s gap cannot prove a complete lap.

function makeRace(key, over = {}) {
  const r = {
    kind: 'race', source:'iracing',
    demo: true, // no persistent history; not the synthetic cycling-flag demo source
    fuelSessionKey: key, refIdx: 0,
    trackKey: 'Test Track|Full', trackLength:'4 km',
    trackIdentity:{source:'iracing',trackId:'Test Track',trackConfig:'Full',known:true},
    sessionName: 'RACE',
    vars: {
      PlayerCarIdx: 0, SessionNum:0, SessionTime: 0, SessionTimeRemain: -1, SessionTimeTotal: -1,
      SessionState: 4, SessionFlags: 4, CarIdxSessionFlags:[4], IsOnTrack:true, Speed: 4000/LAP_S,
      FuelLevel: TANK, FuelLevelPct: 1, CarIdxTrackSurface:[3], CarIdxLapDistPct:[0], CarIdxLap:[1], CarIdxLapCompleted:[0], CarIdxOnPitRoad:[false], PlayerCarMyIncidentCount:0,
      PitSvFuel: 0, PitSvFlags: 0, DisplayUnits: 1, PlayerCarTowTime: 0,
    },
    ref: { carIdx: 0, carId:7,inWorld: true, lap: 1,rawLap:1,lapCompleted:0,lapDistPct: 0, onPitRoad: false, trackSurface:3,totalDist: 1,overallPos:1,lastLap: LAP_S, bestLap: LAP_S, classEstLap: LAP_S },
    driverInfo: {
      DriverCarIdx: 0, DriverCarFuelMaxLtr: String(TANK), DriverCarMaxFuelPct: '1.000',
      Drivers: [{ CarIdx: 0, CarID: 7, CarScreenName: 'Test GT3' }],
    },
    session: { lapsTotal: 20,total:null },
  };
  Object.assign(r,over);r.cars=[r.ref];return r;
}

function advance(race, time, fuel, {onPit=false,flags=4,own=flags,state=4}={}){
  const k=Math.round(time*HZ),lap=1+Math.floor(k/(LAP_S*HZ)),f=k%(LAP_S*HZ)/(LAP_S*HZ);
  Object.assign(race.ref,{lap,rawLap:lap,lapCompleted:lap-1,lapDistPct:f,totalDist:lap+f,onPitRoad:onPit,trackSurface:onPit?2:3});
  const total=race.vars.SessionTimeTotal;
  Object.assign(race.vars,{SessionTime:time,SessionTimeRemain:total>0?Math.max(0,total-time):-1,
    SessionState:state,SessionFlags:flags,CarIdxSessionFlags:[own],Speed:onPit?15:4000/LAP_S,CarIdxTrackSurface:[onPit?2:3],
    CarIdxLapDistPct:[f],CarIdxLap:[lap],CarIdxLapCompleted:[lap-1],CarIdxOnPitRoad:[onPit],
    FuelLevel:fuel,FuelLevelPct:fuel/TANK});
  return buildFuel(race);
}

/** Наблюдаемые полные круги с физическими пересечениями S/F. Первый
 * стартовый круг не входит в статистику, так как его начало не наблюдалось. */
function drive(key, { laps = 5, usage = 3, over = {}, pitLap = null, refuel = 40, storeFile=null } = {}) {
  setFuelStore(storeFile);
  const race = makeRace(key, over);
  let fuel=TANK,model=advance(race,0,fuel),refilled=false;
  for(let k=1;k<=laps*LAP_S*HZ;k++){
    const l=1+Math.floor(k/(LAP_S*HZ)),f=k%(LAP_S*HZ)/(LAP_S*HZ);
    fuel-=usage/(LAP_S*HZ);
    const onPit=l===pitLap&&f>.3&&f<.9;
    if(onPit&&f>=.6&&!refilled){fuel=Math.min(TANK,fuel+refuel);refilled=true;}
    model=advance(race,k/HZ,fuel,{onPit});
  }
  return {race,model,fuel,time:laps*LAP_S};
}
function continueDriving(race,time,fuel,seconds,patch=()=>({}),usage=3){
  let model;
  for(let k=1;k<=seconds*HZ;k++){
    fuel-=usage/(LAP_S*HZ);model=advance(race,time+k/HZ,fuel,patch(k/HZ));
  }
  return {model,fuel,time:time+seconds};
}
const near=(actual,expected)=>assert.ok(Number.isFinite(actual)&&Math.abs(actual-expected)<1e-6,`${actual} ≠ ${expected}`);

test('гонка по кругам: остаток считается по наблюдаемому кругу лидера', () => {
  const { model } = drive('laps-basic', { laps: 5 });
  assert.equal(model.remBy, 'laps');
  assert.equal(model.remLaps, 15);
  assert.equal(model.perLap.toFixed(3), '3.000');
  assert.equal(model.usage.avg3.toFixed(3), '3.000');
});

test('гонка по кругам: круговой игрок финиширует на своей линии после лидера, а не обязан проехать все 20', () => {
  const { race } = drive('laps-down', { laps: 4 });
  race.ref.overallPos=2;
  const leader={...race.ref,carIdx:1,overallPos:1,lap:race.ref.lap+1,rawLap:race.ref.rawLap+1,lapCompleted:race.ref.lapCompleted+1,
    totalDist:race.ref.totalDist+1,timing:{laps:new Map([[2,90],[3,90],[4,90]])}};
  race.cars=[race.ref,leader];
  const m=buildFuel(race);
  assert.equal(m.remLaps,15); // leader starts lap6, player lap5; equal pace, one lap down at finish
  assert.equal(m.distanceEstimated,true);
});

test('финишный флаг: до следующей действительной своей линии остаётся только текущий круг', () => {
  const { race,time,fuel } = drive('finish', { laps: 4 });
  const {model:m}=continueDriving(race,time,fuel,36,s=>({flags:s===36?1:4,own:4}));
  assert.equal(m.finishState,'closing');
  assert.equal(m.remBy, 'finish');
  assert.equal(m.remLaps.toFixed(2), '0.60');
  assert.equal(m.targetReserve,0);
  assert.equal(m.advice,false);
});

test('таймовая гонка: считается по SessionTimeRemain и среднему кругу', () => {
  const vars=makeRace('placeholder').vars;
  const { race,time,fuel } = drive('timed', { laps: 5, over: { vars:{...vars,SessionTimeTotal:1095,SessionTimeRemain:1095},session:{lapsTotal:null,total:1095} } });
  const {model:m}=continueDriving(race,time,fuel,45);
  assert.equal(m.remBy, 'time');
  // 600 секунд осталось, до ближайшей линии 45, затем ещё 7 полных кругов.
  assert.equal(m.remLaps.toFixed(2), '7.50');
});

test('практика: остаток — план из настроек, а не конец сессии', () => {
  const { race } = drive('practice', { laps: 3, over: { kind: 'practice' } });
  const m = buildFuel(race, { planLaps: 12 });
  assert.equal(m.remBy, 'plan');
  assert.equal(m.remLaps, 12);
});

test('уверенность растёт при чистых кругах, но пользовательский резерв не меняется скрыто', () => {
  const one = drive('margin-1', { laps: 2 }).model;
  assert.equal(one.samples,1);
  assert.equal(one.confidence, 'low');assert.equal(one.status,'estimate');assert.equal(one.advice,false);
  near(one.targetReserve,1.5);
  const four = drive('margin-4', { laps: 5 }).model;
  assert.equal(four.samples,4);
  assert.equal(four.confidence, 'medium');near(four.targetReserve,1.5);
});

test('физическое топливо до финиша = круги × расход; пользовательский запас отдельно', () => {
  const { model } = drive('finish-fuel', { laps: 5 });
  const expected = model.remLaps * model.perLap;
  near(model.fuelToFinish,expected);
  near(model.fuelToAdd,Math.max(expected - model.fuel, 0));
  near(model.targetAdditional,Math.max(expected+model.targetReserve-model.fuel,0));
  assert.equal(model.canFinish, model.fuel >= expected);
});

test('остановки: физический нижний предел и условные остановки на линии отделены от запаса', () => {
  const { model:m } = drive('stops', { laps: 5, over:{session:{lapsTotal:40,total:null}} });
  near(m.fuelToFinish-m.fuel,60); // 35×3 − 45 = 60
  assert.equal(m.physicalStopsMinimum,1);
  assert.equal(m.physicalStopsAtLines,1);
  assert.equal(m.stopsRemaining,1);
  assert.equal(m.stopsMinimumIdeal,2); // reserve extends the target by 1.5 L
});

test('жёлтый флаг и пит-лейн не попадают в средний расход', () => {
  const { model } = drive('dirty', { laps: 6, pitLap: 3 });
  // 6 кругов, стартовый и пит-стоп не наблюдались чистыми → 4.
  assert.equal(model.samples, 4);
  assert.equal(model.perLap.toFixed(3), '3.000');
  const {race,time,fuel}=drive('yellow', {laps:4});
  const {model:m}=continueDriving(race,time,fuel,90,s=>({flags:s>30&&s<60?0x4000:4}));
  assert.equal(m.samples,3);near(m.perLap,3);
});

test('долив в боксах не ломает расход следующего круга', () => {
  const { model } = drive('refuel', { laps: 6, pitLap: 4 });
  assert.equal(model.source, 'laps');
  assert.ok(Math.abs(model.perLap - 3) < 0.02, `perLap=${model.perLap}`);
});

test('история прошлой сессии является предварительной до первого собственного чистого круга', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'overlap-fuel-legacy-qa-')),file=path.join(dir,'fuel.json');
  const key = 'Test Track|Full|Test GT3';
  fs.writeFileSync(file, JSON.stringify({ [key]: { laps: Array.from({ length: 10 }, () => ({ used: 2.4, time: LAP_S })), qmax: null } }));
  t.after(()=>{setFuelStore(null);fs.unlinkSync(file);fs.rmdirSync(dir);});
  const {race,model:first,time,fuel}=drive('history',{laps:1,over:{demo:false},storeFile:file});
  assert.equal(first.source, 'history');
  assert.equal(first.perLap.toFixed(2), '2.40');
  assert.equal(first.status,'estimate');assert.equal(first.summary.perLap,null);
  const {model:later}=continueDriving(race,time,fuel,3*LAP_S);
  assert.equal(later.source, 'laps');
  assert.equal(later.perLap.toFixed(3), '3.000');
  assert.equal(later.usage.l10.toFixed(3), '3.000');
});

test('статус топлива по проценту бака', () => {
  setFuelStore(null);
  const at=fuel=>{const r=makeRace('status-'+fuel);return advance(r,0,fuel).fuelStatus;};
  assert.equal(at(42), 'safe');
  assert.equal(at(24), 'caution');
  assert.equal(at(3), 'danger');
});

test('режим финиша включается по своей линии, обнуляет остаток дистанции и совет о доливе', () => {
  const { race,time,fuel } = drive('finish-mode', { laps: 4 });
  const {model:m}=continueDriving(race,time,fuel,90,s=>({flags:s>=45?1:4,own:s===90?1:4,state:s===90?5:4}));
  assert.equal(m.finishMode, true);
  assert.equal(m.finishState,'finished');
  assert.equal(m.status,'finished');
  assert.equal(m.remLaps,0);
  assert.equal(m.fuelToAdd,0);
  assert.equal(m.targetReserve,0);
  assert.equal(m.advice,false);
});

