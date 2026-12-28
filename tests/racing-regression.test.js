const {makeReceiver,makeTableReceiver,packets}=require('./source-receiver-fixture.cjs');
// Racing model regressions. All telemetry is synthetic; no game, network or disk fixtures are required.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRaceState } = require('../src/model/race');
const { buildRelative } = require('../src/model/relative');
const { buildRejoin } = require('../src/model/rejoin');
const { LmuSdk } = require('../src/telemetry/lmu');

let nextSessionId = 900001;
function raceFixture({ pace = 90, multiclass = false, sectors = [0, .3, .6], refIdx = 0, count = 2, driverOrder = null } = {}) {
  const id = nextSessionId++;
  const vals = (value) => Array(count).fill(value);
  const positions = Array.from({ length: count }, (_, i) => i + 1);
  const drivers = (driverOrder || positions.map((_, i) => i)).map((CarIdx) => ({
    CarIdx, UserName: ['Leader', 'Follower', 'Measured'][CarIdx], CarNumber: String(CarIdx + 10),
    CarClassID: multiclass ? CarIdx + 1 : 1,
    CarClassShortName: multiclass ? ['HYPER', 'GT3', 'LMP2'][CarIdx] : 'GT3',
    CarClassEstLapTime: pace ? pace + (multiclass ? CarIdx * 25 : 0) : 0,
    CarClassColor: '0xffffff', CarClassRelSpeed: 100 - CarIdx, IRating: 1500,
  }));
  const session = {
    WeekendInfo: { SessionID: id, SubSessionID: id, TrackLength: '4 km', TrackName: 'qa-track' },
    SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: 'Race' }] },
    SplitTimeInfo: { Sectors: sectors.map((SectorStartPct) => ({ SectorStartPct })) },
    DriverInfo: { DriverCarIdx: refIdx, Drivers: drivers },
  };
  function frame(t, pcts, { laps = vals(2), speed = 10, state = 4,
      surface = vals(3), pit = vals(false), last = vals(pace || -1), sdkPositions = positions } = {}) {
    const vars = {
      SessionNum: 0, SessionTime: t, SessionState: state, SessionTimeRemain: 600,
      SessionLapsTotal: 10, PlayerCarIdx: refIdx, CamCarIdx: refIdx,
      IsOnTrack: true, Speed: speed,
      CarIdxLapDistPct: pcts, CarIdxLap: laps,
      CarIdxLapCompleted: laps.map((lap) => lap - 1),
      CarIdxTrackSurface: surface, CarIdxOnPitRoad: pit,
      CarIdxBestLapTime: vals(pace || -1), CarIdxLastLapTime: last,
      CarIdxPosition: sdkPositions, CarIdxClassPosition: multiclass ? vals(1) : sdkPositions,
    };
    return buildRaceState({ connected: true, source: 'iracing',
      tick: Math.round(t * 1000), sessionVersion: 1, session, vars });
  }
  return { frame };
}

function relativeTo(race, carIdx) {
  const row = buildRelative(race).rows.find((c) => c.carIdx === carIdx);
  assert.ok(row, 'Expected valid neighbouring car in Relative');
  return row;
}
function near(actual, expected, tolerance = .001) {
  assert.ok(Number.isFinite(actual), 'Expected finite numeric value, got ' + actual);
  assert.ok(Math.abs(actual - expected) <= tolerance,
    'Expected ' + expected + ' +/- ' + tolerance + ', got ' + actual);
}

function slowSegment(refIdx, multiclass = false) {
  const { frame } = raceFixture({ refIdx, multiclass });
  let race;
  // 10 m/s; leader and follower are 40 m apart. At t=100 the leader
  // passes 200 m; at t=104 the follower reaches that same track point.
  // Their class-average laps are much faster than the slow segment.
  for (let q = -4; q <= 16; q++) {
    const s = q / 4;
    race = frame(100 + s, [.05 + s * 10 / 4000, .04 + s * 10 / 4000]);
    buildRelative(race);
  }
  return race;
}

test('Relative behind: measured passage interval is 4 s at 40 m, not 0.9 s average-lap estimate', () => {
  const row = relativeTo(slowSegment(0), 1);
  assert.equal(row.behind, true);
  near(row.gap, 4, .05);
  near(row.distanceM, 40);
  assert.equal(row.estimated, false);
});

test('Relative ahead: same-point passage interval is symmetric and class-independent', () => {
  const row = relativeTo(slowSegment(1, true), 0);
  assert.equal(row.behind, false);
  near(row.gap, 4, .05);
  near(row.distanceM, 40);
  assert.equal(row.estimated, false);
});

test('Relative cold start with real lap pace: seconds are explicitly estimated, distance is in metres', () => {
  const { frame } = raceFixture();
  const row = relativeTo(frame(100, [.1, .09]), 1);
  assert.ok(Number.isFinite(row.gap) && row.gap > 0);
  assert.equal(row.estimated, true);
  near(row.distanceM, 40);
});

test('Relative cold start without lap pace: unknown gap is null, not a fictional 100-second lap', () => {
  const { frame } = raceFixture({ pace: null });
  const row = relativeTo(frame(100, [.1, .09]), 1);
  assert.equal(row.gap, null);
  assert.equal(row.estimated, false);
  near(row.distanceM, 40);
});

test('Delayed lap counter at start/finish does not invert live positions or invent a lap deficit', () => {
  const { frame } = raceFixture();
  for (const [t, pcts, laps] of [
    [100, [.9995, .9985], [2, 2]],
    [100.1, [.0005, .9995], [2, 2]], // player's position wrapped before its lap counter
    [100.15, [.0008, .9998], [3, 2]],
  ]) {
    const race = frame(t, pcts, { laps, speed: 40 });
    assert.equal(race.ref.overallPos, 1, 'Overall position at t=' + t);
    assert.equal(race.ref.classPos, 1, 'Class position at t=' + t);
    const rear = race.cars.find((c) => c.carIdx === 1);
    assert.equal(rear.classPos, 2);
    assert.notEqual(rear.gap.type, 'laps');
    const row = relativeTo(race, 1);
    assert.equal(row.behind, true);
    assert.equal(Math.abs(row.lapDiff), 0, 'No invented +1L at t=' + t);
    assert.equal(row.lapState, 'same');
  }
});

test('Rejoin detects longitudinal overlap 0.4 m on either side of a stopped car, including start/finish', () => {
  for (const [me, other] of [[.5, .5001], [.5, .4999], [.99995, .00005], [.00005, .99995]]) {
    const { frame } = raceFixture();
    buildRejoin(frame(99, [me, other], { state: 3, speed: 0 }), 99000);
    const result = buildRejoin(frame(100, [me, other], { speed: 0 }), 100000);
    assert.equal(result.active, true);
    assert.equal(result.close, true, 'Overlap must not show CLEAR at ' + me + '/' + other);
  }
});

test('Rejoin: a moving car behind at same confirmed speed is not an approaching collision', () => {
  const { frame } = raceFixture();
  buildRejoin(frame(99, [.5, .49], { state: 3, speed: 10 }), 99000);
  let result;
  for (let q = 0; q <= 20; q++) {
    const s = q / 4;
    result = buildRejoin(frame(100 + s, [.5 + s * 10 / 4000, .49 + s * 10 / 4000], { speed: 10 }),
      (100 + s) * 1000);
  }
  assert.equal(result.active, true);
  assert.equal(result.close, false);
  assert.equal(result.cars.length, 0);
});

test('Rejoin: a stationary ref has arrival time 4 s for a car 40 m behind at 10 m/s', () => {
  const { frame } = raceFixture();
  buildRejoin(frame(99, [.5, .4775], { state: 3, speed: 0 }), 99000);
  let result;
  for (let q = 0; q <= 20; q++) {
    const s = q / 4;
    result = buildRejoin(frame(100 + s, [.5, .4775 + s * 10 / 4000], { speed: 0 }),
      (100 + s) * 1000);
  }
  assert.equal(result.active, true);
  assert.equal(result.close, false);
  assert.equal(result.cars.length, 1);
  assert.equal(result.cars[0].dist, 40);
  near(result.cars[0].time, 4, .05);
});

test('A repeated telemetry tick preserves an in-progress sector and its completed time', () => {
  const { frame } = raceFixture();
  frame(100, [.275, .27]);
  let race;
  for (let q = 1; q <= 5; q++) {
    race = frame(100 + q, [.275 + q * .01, .27 + q * .01]);
  } // cross sector start .3 at 102.5
  frame(105, [.325, .32]); // exact duplicate packet, not backwards motion
  for (let q = 1; q <= 30; q++) {
    race = frame(105 + q, [.325 + q * .01, .32 + q * .01]);
  }
  // cross sector end .6 at 132.5; completed sector 1 is 30 s
  const timing = race.ref.timing;
  assert.equal(timing.secDone?.idx, 1);
  assert.equal(timing.secDone?.n, 1);
  near(timing.secs.get(2)?.[1], 30);
});

const SCORING_SIZE = 560, VEHICLE_SIZE = 584, TELEMETRY_SIZE = 1888;
const player = { id: 73, name: 'Test player', number: 73, dist: 500, place: 1, rpm: 7777, fuel: 37, gear: 4, speed: 40 };
const rival = { id: 41, name: 'Test rival', number: 41, dist: 460, place: 2, rpm: 3333, fuel: 83, gear: 2, speed: 28 };
function lmuFrame(sdk, scoring, telemetry, { playerTelIdx = telemetry.findIndex((c) => c.id === player.id), isPlayerKnown = true, t = 100, wetness = 0 } = {}) {
  // LMU's public shared memory layout; these buffers are only synthetic.
  const sc = Buffer.alloc(SCORING_SIZE);
  sc.write('QA Circuit', 0);
  sc.writeInt32LE(10, 64);
  sc.writeDoubleLE(t, 68);
  sc.writeDoubleLE(1000, 76);
  sc.writeInt32LE(10, 84);
  sc.writeDoubleLE(4000, 88);
  sc.writeInt32LE(scoring.length, 104);
  sc.writeUInt8(5, 108);
  sc.writeUInt8(1, 115);
  sc.writeDoubleLE(wetness, 332);
  const veh = Buffer.alloc(VEHICLE_SIZE * scoring.length);
  scoring.forEach((car, i) => {
    const o = i * VEHICLE_SIZE;
    veh.writeInt32LE(car.id, o);
    veh.write(car.name, o + 4);
    veh.write('QA Team #' + car.number + ':WEC', o + 36);
    veh.writeInt16LE(1, o + 100);
    veh.writeDoubleLE(car.dist, o + 104);
    veh.writeDoubleLE(90, o + 144);
    veh.writeDoubleLE(90, o + 168);
    veh.writeUInt8(isPlayerKnown && car.id === player.id ? 1 : 0, o + 196);
    veh.writeUInt8(car.place, o + 199);
    veh.write('GT3', o + 200);
    veh.writeDoubleLE(90, o + 472);
  });
  const tel = Buffer.alloc(TELEMETRY_SIZE * telemetry.length);
  telemetry.forEach((car, i) => {
    const o = i * TELEMETRY_SIZE;
    tel.writeInt32LE(car.id, o);
    tel.writeDoubleLE(t, o + 12);
    tel.writeDoubleLE(t - 20, o + 24);
    tel.writeDoubleLE(car.speed, o + 184);
    tel.writeInt32LE(car.gear, o + 352);
    tel.writeDoubleLE(car.rpm, o + 356);
    tel.writeDoubleLE(car.fuel, o + 524);
    tel.writeDoubleLE(9000, o + 532);
  });
  return sdk.build(sc, veh, scoring.length, tel, telemetry.length, playerTelIdx, 'QA Circuit', t);
}
function getDriver(frame, name) {
  const d = frame.session.DriverInfo.Drivers.find((x) => x.UserName === name);
  assert.ok(d, 'Scoring driver missing: ' + name);
  return d;
}

test('LMU reads player instruments from the matching telemetry car, not the scoring array index', () => {
  const a = lmuFrame(new LmuSdk(), [rival, player], [player, rival]);
  const d = getDriver(a, player.name);
  assert.equal(a.vars.PlayerCarIdx, d.CarIdx);
  assert.equal(a.vars.RPM, player.rpm);
  assert.equal(a.vars.FuelLevel, player.fuel);
  assert.equal(a.vars.Gear, player.gear);
  near(a.vars.Speed, player.speed);
});

test('LMU cannot read another car\'s instruments if player telemetry is absent', () => {
  const a = lmuFrame(new LmuSdk(), [player, rival], [rival], { playerTelIdx: -1 });
  assert.equal(a.vars.PlayerCarIdx, getDriver(a, player.name).CarIdx);
  for (const key of ['RPM', 'FuelLevel', 'Gear', 'Speed']) {
    assert.ok(a.vars[key] == null, key + ' must be unknown with no player telemetry');
  }
});

test('LMU scoring reorder preserves vehicle identities instead of swapping all per-car history', () => {
  const sdk = new LmuSdk();
  const a = lmuFrame(sdk, [rival, player], [player, rival]);
  const b = lmuFrame(sdk, [player, rival], [rival, player], { t: 101 });
  for (const car of [player, rival]) {
    const old = getDriver(a, car.name);
    const current = getDriver(b, car.name);
    assert.equal(current.CarIdx, old.CarIdx, 'Stable carIdx for ' + car.name);
    near(b.vars.CarIdxLapDistPct[current.CarIdx], car.dist / 4000);
  }
  assert.equal(b.vars.RPM, player.rpm);
  assert.equal(b.vars.PlayerCarIdx, getDriver(b, player.name).CarIdx);
});

test('LMU player fallback uses vehicle ID when scoring player flag is temporarily unavailable', () => {
  const a = lmuFrame(new LmuSdk(), [rival, player], [player, rival], { isPlayerKnown: false });
  assert.equal(a.vars.PlayerCarIdx, getDriver(a, player.name).CarIdx);
  assert.equal(a.vars.RPM, player.rpm);
});


test('LMU preserves the player slot when an opponent leaves scoring/telemetry', () => {
  const sdk = new LmuSdk();
  const a = lmuFrame(sdk, [rival, player], [player, rival]);
  const b = lmuFrame(sdk, [player], [player], { t: 101 });
  assert.equal(getDriver(b, player.name).CarIdx, getDriver(a, player.name).CarIdx);
  assert.equal(b.vars.PlayerCarIdx, getDriver(a, player.name).CarIdx);
  assert.equal(b.vars.RPM, player.rpm);
  assert.ok(!b.session.DriverInfo.Drivers.some((d) => d.UserName === rival.name));
});

test('Rejoin cold start with unknown car speed cannot claim CLEAR', () => {
  const { frame } = raceFixture({ pace: null });
  buildRejoin(frame(99, [.5, .49], { speed: 0, state: 3 }), 99000);
  const m = buildRejoin(frame(100, [.5, .49], { speed: 0 }), 100000);
  assert.equal(m.active, true);
  assert.equal(m.uncertain, true);
  assert.equal(m.cars.length, 0);
});

test('Rejoin keeps a known approaching car visible alongside an unmeasured one', () => {
  const { frame } = raceFixture({ pace: null, count: 3 });
  buildRejoin(frame(99, [.5, .48, .4775], { speed: 0, state: 3, surface: [3, -1, 3] }), 99000);
  let result;
  for (let q = 0; q <= 20; q++) {
    const s = q / 4, p = .48 + s * 10 / 4000; // 30 m gap at t=105
    const race = frame(100 + s, [.5, .48, p], { speed: 0, surface: [3, q < 20 ? -1 : 3, 3] });
    result = buildRejoin(race, (100 + s) * 1000);
  }
  assert.equal(result.uncertain, true);
  const known = result.cars.find((c) => c.name === 'Measured');
  assert.ok(known, 'Known approaching car must not disappear');
  near(known.time, 3, .05);
});

// Evaluate the actual browser scripts with a small DOM/transport harness. This
// covers the formatting and status logic, not layout measurements or CSS.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const noOp = () => {};
function runOverlay(relativePath, extra = {}) {
  const file = path.join(__dirname, '../overlays', relativePath);
  const code = fs.readFileSync(file, 'utf8')
    .replace(/^\s*import[^\n]+$/gm, '')
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, '')
    .replace(/\bexport\s+(?=(const|let|function|class)\b)/g, '');
  const context = vm.createContext({ getDesign:()=> 'classic', onDesignChange(){}, ...extra });
  vm.runInContext(code, context, { filename: file });
  return context;
}
function domNode() {
  return { className: '', innerHTML: '', classList: { add: noOp, remove: noOp, toggle: noOp },
    style: { setProperty: noOp }, offsetWidth: 0, offsetHeight: 0 };
}
const visibleText = (html) => html.replace(/<[^>]*>/g, '').trim();

test('Relative renders unknown, zero, measured and estimated seconds distinctly; metres never replace seconds', () => {
  const ctx = runOverlay('common/columns.js', { fmtIrating: noOp, esc: (s) => String(s ?? '') });
  const cellHtml = vm.runInContext('cellHtml', ctx);
  const cell = (gap, estimated = false) => visibleText(cellHtml('gap',
    { gap, estimated, distanceM: 40, lapDiff: 0 }, { overlay: 'relative', lapLabel: true }));
  assert.match(cell(null), /^[\u2013\u2014-]$/);
  assert.match(cell(0), /^0\.0\s*[s\u0441]$/);
  assert.match(cell(1.26), /^1\.3\s*[s\u0441]$/);
  assert.match(cell(1.26, true), /^(?:\u2248|~)\s*1\.3\s*[s\u0441]$/);
});

test('Relative threat does not flash for unavailable seconds, but still flashes for a nearby measured lap-ahead opponent', () => {
  const node = domNode();
  const ctx = runOverlay('relative/relative.js', {
    setupPage: noOp, document: { getElementById: () => node, body: node },tableReceiver:makeTableReceiver(),setInterval:noOp,
    buildLevels: () => [{ cols: ['gap'] }], currentColumns: () => ['gap'],
    initHf: () => ({}), createFitter: () => ({ invalidate: noOp, fit: noOp }),
    onColumns: noOp, onColumnsChange: noOp, setColumns: noOp, onRelChange: noOp,
    onSizesChange: noOp, onLicModeChange: noOp, onDecimalsChange: noOp,
    setSizes: noOp, setLicMode: noOp, setDecimals: noOp, sizesKey: noOp,
    connect: noOp, cellHtml: () => '', fitBar: noOp, rowScale: noOp, renderBar: noOp,
  });
  const rowHtml = vm.runInContext('rowHtml', ctx);
  const render = (gap) => rowHtml({ gap, lapState: 'ahead', behind: true }, { kind: 'race' },
    { cols: ['gap'] }, false);
  assert.doesNotMatch(render(null), /\bthreat\b/);
  assert.match(render(2), /\bthreat\b/);
});

test('Rejoin DOM: unknown status is not CLEAR; an imminent known car remains visible even with uncertainty', () => {
  const root = domNode();
  let deliver;const packet=packets();
  runOverlay('rejoin/rejoin.js', {timingReceiver:makeReceiver(),
    setupPage: () => new URLSearchParams('force=1'),
    document: { getElementById: () => root }, window: { addEventListener: noOp },
    onRejoinChange: noOp, clearTimeout: noOp, setTimeout: noOp, setInterval: noOp, performance: { now: () => 0 },
    connect: (channel, next) => { assert.equal(channel, 'rejoin'); deliver = next; },
  });
  assert.equal(typeof deliver, 'function');
  const base = { active: true, onTrack: true, speed: 0, close: false };
  deliver(packet({ ...base, uncertain: true, cars: [] }));
  assert.doesNotMatch(root.className, /\bsafe\b/);
  assert.doesNotMatch(root.innerHTML, /\bCLEAR\b/);
  deliver(packet({ ...base, uncertain: true,
    cars: [{ name: 'Measured', number: '12', color: '#ffffff', time: 1.5, dist: 15, estimated:true,rateMeasured:true,method:'closing-rate' }] }));
  assert.match(root.className, /\bdanger\b/);
  assert.match(root.innerHTML, /Measured/);
  assert.match(root.innerHTML, /1\.5/);
  deliver(packet({ ...base, uncertain: false, cars: [] }));
  assert.match(root.className, /\bsafe\b/);
});


test('Standings order with an officially P2 disconnected car is stable across all driver list permutations', () => {
  for (const driverOrder of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const { frame } = raceFixture({ count: 3, driverOrder });
    // Fresh physical ordering for cars 0 and 2, despite stale SDK positions.
    // Car 1 is absent and stays at its official P2 (no physical data).
    const race = frame(100, [.6, -1, .4], { surface: [3, -1, 3], sdkPositions: [3, 2, 1] });
    assert.deepEqual(race.classes.get(1).cars.map(c => c.carIdx), [0, 1, 2],
      'Class order changed with DriverInfo order '+driverOrder);
    assert.deepEqual([...race.cars].sort((a,b)=>a.overallPos-b.overallPos).map(c=>c.carIdx), [0, 1, 2],
      'Overall order changed with DriverInfo order '+driverOrder);
  }
});

test('LMU wetness normalizes dry to 1, extreme wet to 7, and invalid input to Unknown (0)', () => {
  for (const [wetness, expected] of [[0,1],[.5,4],[1,7],[NaN,0],[-.1,0],[1.1,0]]) {
    const { vars } = lmuFrame(new LmuSdk(), [player, rival], [player, rival], { wetness });
    assert.equal(vars.TrackWetness, expected, 'LMU raw wetness '+wetness);
  }
});

