const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRejoin } = require('../src/model/rejoin');

function race(kind = 'race', state = 4) {
  const ref = { carIdx: 0, inWorld: true, lapDistPct: .5, trackSurface:3,onPitRoad:false,pitKnown:true,lap:2 };
  const behind = { carIdx: 1, inWorld: true, lapDistPct: .49, classEstLap: 100,trackSurface:3,onPitRoad:false,pitKnown:true,lap:2 };
  return { source:'iracing',kind, trackLength: '5 km', refIdx: 0, ref, cars: [ref, behind],
    vars: { PlayerCarIdx: 0, SessionState: state, IsOnTrack: true, Speed: 0,LapDistPct:.5,PlayerTrackSurface:3,OnPitRoad:false,CarLeftRight:1 } };
}

function step(r,ms){r.vars.SessionTime=ms/1000;return buildRejoin(r);}

test('rejoin is hidden throughout grid and formation, then resumes at race start', () => {
  const r = race();
  for (const state of [undefined, 0, 1, 2, 3]) {
    r.vars.SessionState = state;
    for (let i = 0; i < 6; i++) assert.deepEqual(step(r, i * 100), { active: false });
  }
  r.vars.SessionState = 4;
  const m = step(r, 1000);
  assert.equal(m.active, true);
  assert.equal(m.cars.length, 1);
  assert.equal(m.cars[0].dist, 50);
});

test('returning to grid clears old stationary speed samples before restart', () => {
  const r = race();
  for (let i = 0; i < 8; i++) step(r, 2000 + i * 100);
  assert.equal(step(r, 2900).cars.length, 0);
  r.vars.SessionState = 3;
  assert.equal(step(r, 3000).active, false);
  r.vars.SessionState = 4;
  assert.equal(step(r, 3100).cars.length, 1);
});

test('practice and qualifying still allow rejoin while stopped', () => {
  for (const kind of ['practice', 'qualify']) {
    const m = step(race(kind, 2), 4000);
    assert.equal(m.active, true);
    assert.equal(m.onTrack, true);
    assert.equal(m.speed, 0);
  }
});
