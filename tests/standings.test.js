const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DemoSource } = require('../src/telemetry/demo');
const { buildRaceState } = require('../src/model/race');
const { buildStandings } = require('../src/model/standings');
const { buildRelative } = require('../src/model/relative');
const { F } = require('../src/model/flags');
const { createOverlay, createLayout } = require('../src/main/layouts');
const { LayoutState } = require('../src/main/state');

// Execute the production selection functions without requiring a browser DOM.
const source = fs.readFileSync(path.join(__dirname, '../overlays/standings/standings.js'), 'utf8');
function grab(name) {
  const start = source.indexOf(`function ${name}(`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(name);
}
const { sliceClasses, aroundPlayer } = new Function(`let windowCfg = { min: 3, max: null }; ${grab('sliceClasses')} ${grab('aroundPlayer')} return { sliceClasses, aroundPlayer };`)();
function snapshot() { return { ...new DemoSource().read(), source: 'demo' }; }

test('garage retains player class; replay and Relative follow camera', () => {
  const snap = snapshot();
  const player = snap.vars.PlayerCarIdx;
  let race = buildRaceState(snap);
  const other = race.cars.find((c) => c.classId !== race.cars.find((x) => x.isPlayer).classId);
  snap.vars.CarIdxTrackSurface[player] = -1;
  snap.vars.CamCarIdx = other.carIdx;
  race = buildRaceState(snap);
  assert.equal(race.ref.carIdx, other.carIdx);
  assert.equal(race.cars.find((c) => c.isPlayer).carIdx, player);
  let model = buildStandings(race);
  assert.equal(model.classes.find((c) => c.isMine).rows.find((r) => r.isFocused).carIdx, player);
  assert.equal(buildRelative(race).rows.find((r) => r.isPlayer).carIdx, other.carIdx);
  snap.vars.IsReplayPlaying = true;
  model = buildStandings(buildRaceState(snap));
  assert.equal(model.classes.find((c) => c.isMine).rows.find((r) => r.isFocused).carIdx, other.carIdx);
  assert.equal(model.classes.flatMap((c) => c.rows).filter((r) => r.isPlayer).length, 1);
});

test('spectator follows camera and missing reference distributes spare rows', () => {
  const snap = snapshot();
  snap.vars.PlayerCarIdx = -1;
  const model = buildStandings(buildRaceState(snap));
  assert.equal(model.classes.flatMap((c) => c.rows).filter((r) => r.isFocused).length, 1);
  const rows = (n) => Array.from({ length: n }, () => ({}));
  const shown = sliceClasses({ multiClass: true, classes: [{ rows: rows(2) }, { rows: rows(16) }] }, 19);
  assert.deepEqual(shown.map((c) => c.rows.length), [2, 15]);
});

test('new session with repeated version replaces driver names; same ID reconnect also refreshes YAML', () => {
  const snap = snapshot();
  const player = snap.vars.PlayerCarIdx;
  buildRaceState(snap);
  const next = structuredClone(snap);
  next.session.WeekendInfo.SubSessionID = 987654;
  next.session.DriverInfo.Drivers.find((d) => d.CarIdx === player).UserName = 'New driver';
  assert.equal(buildRaceState(next).cars.find((c) => c.carIdx === player).name, 'New driver');
  const reconnect = structuredClone(next);
  reconnect.session.DriverInfo.Drivers.find((d) => d.CarIdx === player).UserName = 'Changed driver';
  assert.equal(buildRaceState(reconnect).cars.find((c) => c.carIdx === player).name, 'Changed driver');
});

test('status masks only car flags, clears immediately, tolerates missing LMU variable', () => {
  const snap = snapshot();
  const p = snap.vars.PlayerCarIdx;
  snap.vars.CarIdxSessionFlags[p] = F.black | F.furled | F.repair | F.disqualify | F.yellow;
  let rows = buildStandings(buildRaceState(snap)).classes.flatMap((c) => c.rows);
  assert.deepEqual(rows.find((r) => r.carIdx === p).status, { black: true, furled: true, repair: true, dq: true });
  assert.ok(rows.every((r) => r.className));
  snap.vars.CarIdxSessionFlags[p] = F.yellow | F.green;
  assert.ok(Object.values(buildRaceState(snap).cars.find((c) => c.carIdx === p).status).every((s) => !s));
  delete snap.vars.CarIdxSessionFlags;
  assert.ok(buildRaceState(snap).cars.every(c=>c.status===null),'missing native status is unknown, not affirmative clear');
});

test('row budget never overflows or loses focused car across multiclass grids', () => {
  for (const sizes of [[20], [6,16], [6,16,4], [8,8,8,8]]) {
    for (let ci = 0; ci < sizes.length; ci++) {
      for (let pos = 0; pos < sizes[ci]; pos++) {
        const classes = sizes.map((n, i) => ({ isMine: i === ci, rows: Array.from({ length: n }, (_, j) => ({ position: j + 1, isFocused: i === ci && j === pos })) }));
        for (let budget = 1; budget <= 40; budget++) {
          const shown = sliceClasses({ multiClass: sizes.length > 1, classes }, budget).flatMap((c) => c.rows).filter((r) => !r.separator);
          assert.ok(shown.length <= budget, `${sizes}, ${ci}, ${pos}, ${budget}`);
          assert.equal(shown.filter((r) => r.isFocused).length, 1);
        }
      }
    }
  }
});

test('small focused window is contiguous; omitted positions have an accurate count', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ position: i + 1, isFocused: i === 12 }));
  for (let n = 1; n <= 4; n++) {
    const shown = aroundPlayer(rows, n);
    assert.equal(shown.length, n);
    assert.ok(shown.every((r) => !r.separator));
    assert.ok(shown.some((r) => r.isFocused));
    assert.equal(shown.at(-1).position - shown[0].position, n - 1);
  }
  const shown = aroundPlayer(rows, 8);
  const i = shown.findIndex((r) => r.separator);
  assert.ok(i > 0);
  assert.equal(shown[i].hidden, shown[i + 1].position - shown[i - 1].position - 1);
});

test('status setting defaults to on and persists independently of row settings', () => {
  assert.equal(createOverlay('standings').statusBadges, true);
  const layout = createLayout('Test', [createOverlay('standings')]);
  const o = layout.overlays.find((x) => x.type === 'standings');
  const state = new LayoutState({ layouts: [layout], activeLayoutId: layout.id, save() {} }, () => {});
  state.apply({ type: 'overlay.update', layoutId: layout.id, overlayId: o.id, patch: { statusBadges: false } });
  assert.equal(o.statusBadges, false);
  state.apply({ type: 'overlay.update', layoutId: layout.id, overlayId: o.id, patch: { standings: { min: 2, max: 5 } } });
  assert.equal(o.statusBadges, false);
  assert.deepEqual(o.standings, { min: 2, max: 5 });
});
