const test = require('node:test');
const assert = require('node:assert/strict');
const { PitProgressTracker } = require('../src/model/pitprogress');
const { buildRaceState } = require('../src/model/race');
const { DemoSource } = require('../src/telemetry/demo');
const { LayoutState } = require('../src/main/state');
const { createLayout } = require('../src/main/layouts');
const { load } = require('../src/main/config');
const fs = require('node:fs');
const path = require('node:path');

function rig() {
  const events = [];
  const tracker = new PitProgressTracker((s) => events.push(JSON.parse(s.slice('[pit-freeze] '.length))));
  const snap = { source: 'iracing', session: { WeekendInfo: { TrackLength: '5 km', SubSessionID: 1, SessionID: 2, TrackName: 'test' } }, vars: { SessionNum: 0, SessionState: 4, SessionTime: 0, IsReplayPlaying: false } };
  const frame = (t, changes = {}, enabled = true) => {
    snap.vars.SessionTime = t;
    const car = { carIdx: 0, number: '12', classId: 1, lap: 3, lapDistPct: 0.4, totalDist: 3.4, inWorld: true, onPitRoad: true, livePos: 5, liveClassPos: 5, ...changes };
    tracker.update(snap, [car], 'race', enabled);
    return car;
  };
  const stop = () => { let car; for (let i = 0; i <= 12; i++) car = frame(i / 10); return car; };
  return { events, tracker, snap, frame, stop };
}

test('off leaves raw model untouched and never freezes', () => {
  const r = rig();
  for (let i = 0; i < 60; i++) assert.equal(r.frame(i / 10, { totalDist: i % 2 ? 4.4 : 3.4 }, false).raceDist, undefined);
  assert.deepEqual(r.events.map((e) => e.event), ['mode']);
  assert.equal(r.events[0].enabled, false);
});

test('stopping needs one second; moving on pit road does not freeze', () => {
  const r = rig();
  for (let i = 0; i < 10; i++) assert.equal(r.frame(i / 10).raceDist, undefined);
  assert.equal(r.frame(1.01).raceDist, 3.4);
  assert.equal(r.events.filter((e) => e.event === 'freeze').length, 1);
  const moving = rig();
  for (let i = 0; i < 100; i++) {
    const pct = .4 + i * .0004; // 20 m/s
    assert.equal(moving.frame(i / 10, { lapDistPct: pct, totalDist: 3 + pct }).raceDist, undefined);
  }
  assert.equal(moving.events.some((e) => e.event === 'freeze'), false);
});

test('stationary jitter and lap counter glitch hold race progress but preserve physical telemetry', () => {
  const r = rig(); r.stop();
  const car = r.frame(1.3, { lap: 4, lapDistPct: .40003, totalDist: 4.40003 });
  assert.equal(car.raceDist, 3.4);
  assert.equal(car.totalDist, 4.40003);
  assert.equal(car.lap, 4);
  assert.equal(car.lapDistPct, .40003);
  r.tracker.afterRace(r.snap, [{ ...car, classPos: 7, overallPos: 10, gap: { type: 'time', value: 12 }, int: { type: 'time', value: 2 } }]);
  const order = r.events.find((e) => e.event === 'order');
  assert.equal(order.classPos, 7); assert.equal(order.effective, 3.4); assert.equal(order.sdkClassPos, 5);
});

test('resume requires movement beyond 2m for 0.25 seconds; exit releases immediately', () => {
  const r = rig(); r.stop();
  assert.equal(r.frame(1.3, { lapDistPct: .4002, totalDist: 3.4002 }).raceDist, 3.4);
  assert.equal(r.frame(1.4, { lapDistPct: .4005, totalDist: 3.4005 }).raceDist, 3.4);
  assert.equal(r.frame(1.7, { lapDistPct: .401, totalDist: 3.401 }).raceDist, undefined);
  assert.ok(r.events.some((e) => e.event === 'release' && e.reason === 'moving' && e.heldSeconds > 0));
  const exited = rig(); exited.stop();
  assert.equal(exited.frame(1.3, { onPitRoad: false }).raceDist, undefined);
  assert.ok(exited.events.some((e) => e.reason === 'pit-exit'));
});

test('wrap across finish line resumes normally; teleport clears stale anchor', () => {
  const r = rig();
  for (let i = 0; i <= 12; i++) r.frame(i / 10, { lapDistPct: .9999, totalDist: 3.9999 });
  assert.equal(r.frame(1.3, { lapDistPct: .0006, lap: 4, totalDist: 4.0006 }).raceDist, 3.9999);
  assert.equal(r.frame(1.6, { lapDistPct: .001, lap: 4, totalDist: 4.001 }).raceDist, undefined);
  const jump = rig(); jump.stop();
  assert.equal(jump.frame(1.3, { lapDistPct: .7, totalDist: 3.7 }).raceDist, undefined);
  assert.ok(jump.events.some((e) => e.reason === 'progress-jump'));
});

test('settings, session changes, replay, lost data and time jumps reset safely', () => {
  for (const reason of ['off', 'session', 'replay', 'gap', 'rewind', 'missing', 'disconnect']) {
    const r = rig(); r.stop();
    let car;
    if (reason === 'off') car = r.frame(1.3, {}, false);
    if (reason === 'session') { r.snap.session.WeekendInfo.SubSessionID++; car = r.frame(1.3); }
    if (reason === 'replay') { r.snap.vars.IsReplayPlaying = true; car = r.frame(1.3); }
    if (reason === 'gap') car = r.frame(5);
    if (reason === 'rewind') car = r.frame(.5);
    if (reason === 'missing') car = r.frame(1.3, { inWorld: false });
    if (reason === 'disconnect') r.tracker.reset('disconnected');
    assert.equal(car?.raceDist, undefined, reason);
    assert.ok(r.events.some((e) => e.event === 'release'), reason);
  }
});

test('logging is throttled and includes context without verbose mode', () => {
  const r = rig();
  for (let i = 0; i < 600; i++) r.frame(i / 10);
  assert.ok(r.events.length < 20);
  const e = r.events.find((x) => x.event === 'sample');
  assert.equal(e.subSessionId, 1); assert.equal(e.carIdx, 0); assert.equal(e.raw, 3.4); assert.equal(e.effective, 3.4);
  assert.ok(e.heldSeconds >= 5);
});

test('race positions and gaps use held progress; rivals still pass; off matches old mode', () => {
  const snap = { ...new DemoSource().read(), source: 'demo' };
  const race = buildRaceState(snap);
  const cls = [...race.classes.values()].find((c) => c.cars.length > 2);
  const a = cls.cars[0].carIdx, b = cls.cars[1].carIdx;
  for (const c of cls.cars) { snap.vars.CarIdxLap[c.carIdx] = 3; snap.vars.CarIdxLapCompleted[c.carIdx] = 2; snap.vars.CarIdxLapDistPct[c.carIdx] = .1; }
  snap.vars.CarIdxLapDistPct[a] = .4; snap.vars.CarIdxOnPitRoad[a] = true;
  snap.vars.CarIdxLapDistPct[b] = .39;
  const events = [], tracker = new PitProgressTracker((s) => events.push(s));
  const opts = { pitProgress: tracker, freezePitProgress: true };
  for (let i = 0; i <= 12; i++) { snap.vars.SessionTime = i / 10; buildRaceState(snap, opts); }
  snap.vars.SessionTime = 1.3;
  snap.vars.CarIdxLap[a] = 4; // bad lap update for parked car
  snap.vars.CarIdxLapDistPct[b] = .41; // rival passes while parked
  const frozen = buildRaceState(snap, opts);
  assert.equal(frozen.cars.find((c) => c.carIdx === b).classPos, 1);
  assert.equal(frozen.cars.find((c) => c.carIdx === a).classPos, 2);
  assert.equal(frozen.cars.find((c) => c.carIdx === a).gap.type, 'time');
  const off = buildRaceState(snap, { ...opts, freezePitProgress: false });
  const original = buildRaceState(snap);
  assert.deepEqual(off.cars.map((c) => [c.carIdx, c.classPos, c.overallPos, c.gap, c.int]), original.cars.map((c) => [c.carIdx, c.classPos, c.overallPos, c.gap, c.int]));
  assert.equal(off.cars.find((c) => c.carIdx === a).classPos, 1);
});

test('pre-race, practice, missing length never freeze', () => {
  for (const variant of ['practice', 'pre-race', 'length']) {
    const r = rig();
    if (variant === 'pre-race') r.snap.vars.SessionState = 3;
    if (variant === 'length') delete r.snap.session.WeekendInfo.TrackLength;
    for (let i = 0; i < 20; i++) {
      r.snap.vars.SessionTime = i / 10;
      const car = { carIdx: 0, inWorld: true, onPitRoad: true, lap: 3, lapDistPct: .4, totalDist: 3.4 };
      r.tracker.update(r.snap, [car], variant === 'practice' ? 'practice' : 'race', true);
      assert.equal(car.raceDist, undefined);
    }
  }
});

test('global option defaults off, validates boolean and persists across restart', () => {
  const base = path.join(__dirname, '../node_modules/.cache');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'overlap-pit-config-'));
  const cfg = load(dir);
  assert.equal(cfg.freezePitProgress, false);
  const state = new LayoutState(cfg, () => {});
  state.apply({ type: 'app.set', freezePitProgress: true }); cfg.flush();
  assert.equal(load(dir).freezePitProgress, true);
  state.apply({ type: 'app.set', freezePitProgress: 'false' });
  assert.equal(cfg.freezePitProgress, true);
  state.apply({ type: 'app.set', freezePitProgress: false }); cfg.flush();
  assert.equal(load(dir).freezePitProgress, false);
  const empty = new LayoutState({ layouts: [createLayout('test')], save() {} }, () => {});
  assert.equal(empty.snapshot().cfg.freezePitProgress, undefined); // old config is interpreted as off by UI/server
});


test('diagnostic report retains pit events even after ordinary log tail is displaced', () => {
  const base = path.join(__dirname, '../node_modules/.cache');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'overlap-pit-report-'));
  const logger = require('../src/main/logger');
  logger.init(dir);
  logger.setVerbose(false);
  const tracker = new PitProgressTracker((s) => logger.write('INFO', s));
  const r = rig();
  for (let i = 0; i < 13; i++) {
    r.snap.vars.SessionTime = i / 10;
    tracker.update(r.snap, [{ carIdx: 0, inWorld: true, onPitRoad: true, lap: 3, lapDistPct: .4, totalDist: 3.4 }], 'race', true);
  }
  for (let i = 0; i < 450; i++) logger.write('INFO', `unrelated message ${i}`);
  const report = logger.buildReport({ app: { getVersion: () => 'test' }, screen: { getAllDisplays: () => [] }, cfg: { layouts: [], freezePitProgress: true } });
  const section = report.split('=== Заморозка прогресса в боксах (эксперимент) ===')[1].split('=== Последние строки лога ===')[0];
  assert.match(section, /Настройка: включена/);
  assert.match(section, /"event":"freeze"/);
  assert.match(section, /"effective":3.4/);
  assert.ok(!report.split('=== Последние строки лога ===')[1].includes('[pit-freeze]'));
});
