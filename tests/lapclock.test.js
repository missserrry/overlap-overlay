const test = require('node:test');
const assert = require('node:assert/strict');
const { LapClock } = require('../src/model/lapclock');
const { buildSectors } = require('../src/model/sectors');
const { buildLaps } = require('../src/model/laps');
const { DemoSource } = require('../src/telemetry/demo');
const { buildRaceState } = require('../src/model/race');
const near = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const sum = (xs) => xs.reduce((a,b) => a+b,0);
function input(t, options = {}) {
  const local = t % 90, pct = local / 90;
  return { kind:'race', fuelSessionKey:'iracing:123:456:0', trackKey:'test', trackLength:'5 km',
    sectorsInfo: [0,1/3,2/3].map(SectorStartPct => ({SectorStartPct})),
    classes:new Map(), ref:{carIdx:0,inWorld:true,lap:Math.floor(t/90)+1,classId:1,lapDistPct:pct,onPitRoad:false,...options.ref},
    vars: { PlayerCarIdx:0, SessionNum:0, SessionTime:t, LapCurrentLapTime:local,
      LapBestLapTime:90, LapBestLap:1, LapLastLapTime:90,
      LapDeltaToBestLap:0,LapDeltaToBestLap_OK:true,
      LapDeltaToSessionLastlLap:0,LapDeltaToSessionLastlLap_OK:true,
      LapDeltaToOptimalLap:0,LapDeltaToOptimalLap_OK:true,
      LapDeltaToSessionBestLap:2*pct,LapDeltaToSessionBestLap_OK:true,
      CarIdxTrackSurface:[3],PlayerCarMyIncidentCount:0,IsOnTrack:true,...options.vars } };
}
function run(clock, from, to, extra = () => ({})) {
  let result;
  for (let i = Math.round(from*10); i <= Math.round(to*10); i++) result = clock.tick(input(i/10, extra(i/10)));
  return result;
}
function model(c, race) { race.lapClock = c; return { sectors:buildSectors(race), laps:buildLaps(race) }; }

test('complete measured laps preserve S3; native session delta does not extrapolate across wrap', () => {
  const c = new LapClock(), s = run(c,0,180);
  assert.deepEqual(s.last.sectors,[30,30,30]); near(sum(s.last.sectors),s.last.time);
  near(s.last.deltas.session[0],2/3,1e-5); near(s.last.deltas.session[1],2/3,1e-5); assert.equal(s.last.deltas.session[2],null);
  const {sectors} = model(s,input(180));
  assert.equal(sectors.grace,true); assert.equal(sectors.prevTimes[2],30);
  near(sectors.refs.session.prev[0],2/3,1e-5); near(sectors.refs.session.prev[1],2/3,1e-5); assert.equal(sectors.refs.session.prev[2],null);
  assert.ok(sectors.refs.best.prev.every(x=>x===0));
});

test('reference remains fixed while sectors improve and prev retains comparison to old lap', () => {
  const c = new LapClock(); run(c,0,90);
  let s;
  for(let i=1;i<=894;i++) {
    const local=i/10, p=local/89.4, t=90+local;
    const r=input(t,{ref:{lapDistPct:Math.min(p,.999999),lap:2},vars:{LapCurrentLapTime:local,LapDeltaToBestLap:local-90*p}});
    s=c.tick(r);
    if (i===310) { near(s.refs.best[0],30); near(s.refs.optimal[0],30); }
  }
  const r=input(179.5,{ref:{lapDistPct:.1/90,lap:3},vars:{LapCurrentLapTime:.1,LapBestLapTime:89.4,LapBestLap:2,LapLastLapTime:89.4}});
  s=c.tick(r);
  near(s.last.time,89.4,.001);
  const delta=buildSectors({...r,lapClock:s}).refs.best.prev;
  near(sum(delta),s.last.time-90,1e-7);
  assert.ok(delta.every(x=>x<0));
});

test('off-track and incidents preserve elapsed time, mark lastDirty, and cannot replace clean best', () => {
  for(const scenario of ['off','incident','pit']) {
    const c=new LapClock(); run(c,0,90);
    const s=run(c,90.1,180,t=> t>=130&&t<=132 ? scenario==='off' ? {vars:{CarIdxTrackSurface:[0]}} : scenario==='pit' ? {ref:{onPitRoad:true},vars:{CarIdxTrackSurface:[1]}} : {vars:{PlayerCarMyIncidentCount:1}} : {});
    near(s.last.time,90); near(sum(s.last.sectors),90);
    assert.equal(s.last.clean,false); assert.equal(s.best.lap,1);
    const m=buildLaps({...input(180),lapClock:s}); assert.equal(m.lastDirty,true); near(m.last,90);
    assert.equal(s.refs.last,null); // dirty lap does not become a sector reference
  }
});

test('first sample on dirty surface is dirty; initial partial lap does not become a result or best', () => {
  const c=new LapClock();
  let s=c.tick(input(0,{vars:{CarIdxTrackSurface:[0]}})); assert.equal(s.dirty,true);
  const partial=new LapClock(); s=run(partial,45,90);
  assert.equal(s.last,null); assert.equal(s.best,null);
  assert.equal(buildLaps({...input(90),lapClock:s}).lastDirty,null);
  s=run(partial,90.1,180); assert.ok(s.last.complete); assert.ok(s.last.clean);
});

test('missing _OK never invents a predicted delta; times still complete at sector boundaries', () => {
  const c=new LapClock(); let s=run(c,0,45,()=>({vars:{LapDeltaToBestLap_OK:false,LapDeltaToSessionBestLap_OK:false}}));
  assert.equal(s.predict,null); near(s.cur[0],30);
  s=run(c,45.1,90,()=>({vars:{LapDeltaToBestLap_OK:undefined}}));
  assert.equal(s.predict,null); assert.deepEqual(s.last.sectors,[30,30,30]);
});

test('prediction requires local observed reference, still throttles and never mixes native deltas', () => {
  const c=new LapClock(); let s=run(c,0,3); assert.equal(s.predict,null);
  s=c.tick(input(3.1,{vars:{LapDeltaToBestLap:.25}})); assert.equal(s.predict,null);
  run(c,3.2,90);
  const slower=t=>input(t,{ref:{lapDistPct:(t-90)/95},vars:{LapDeltaToBestLap:50,LapDeltaToBestLap_OK:false}});
  for(let i=901;i<=930;i++)s=c.tick(slower(i/10));assert.equal(s.predict,null);
  s=c.tick(slower(93.1)); near(s.predict.value,90+3.1*(1-90/95)); assert.equal(s.predict.source,'observed-best');
  const held=s.predict.value;s=c.tick(slower(93.15));near(s.predict.value,held);
  s=c.tick(slower(93.3));near(s.predict.value,90+3.3*(1-90/95));
  s=c.tick(input(93.4,{vars:{LapCurrentLapTime:0}}));assert.equal(s.predict,null);
});

test('live local best and optimal use stable observed profiles; changed native ref invalidates session only', () => {
  const c=new LapClock(); run(c,0,90);
  let s=run(c,90.1,95);
  near(s.live.best,0);near(s.live.optimal,0);near(s.sectorTime,5);
  s=c.tick(input(95.1,{vars:{LapBestLap:5}}));near(s.live.best,0);assert.equal(s.live.session,null);
  s=c.tick(input(95.2,{vars:{LapBestLapTime:88}}));near(s.live.best,0);near(s.live.optimal,0);assert.equal(s.live.session,null);
});

test('mode-specific rebase blanks session only; measured times and best comparisons remain usable', () => {
  const c=new LapClock(); run(c,0,90);
  let s=run(c,90.1,135,t=>({vars:{LapDeltaToSessionBestLap:(2*(t%90)/90)+(t>=130?-1:0)}}));
  assert.equal(s.session,null); assert.equal(s.live.session,null); assert.equal(s.live.best,0);
  near(s.cur[0],30);
});

test('teleport, near-line reset and gaps do not create fake lap records', () => {
  for(const kind of ['teleport','near-line','gap']) {
    const c=new LapClock(); run(c,0,89.9);
    let r;
    if(kind==='teleport') r=input(90,{ref:{lapDistPct:.5}});
    if(kind==='near-line') r=input(89.91,{ref:{lapDistPct:.02}});
    if(kind==='gap') r=input(95);
    const s=c.tick(r);
    assert.equal(s.last,null,kind);
    assert.ok(!s.valid || !s.history.length,kind);
  }
});

test('replay, garage, camera and reconnect invalidate partial timing; session switch and rewind clear records', () => {
  for(const kind of ['replay','garage','camera','missing','no-physics']) {
    const c=new LapClock(); run(c,0,100);
    const r=input(100.1, kind==='replay'?{vars:{IsReplayPlaying:true}}:kind==='garage'?{vars:{IsInGarage:true}}:kind==='camera'?{ref:{carIdx:1}}:kind==='no-physics'?{vars:{IsOnTrack:false}}:{ref:{inWorld:false}});
    assert.equal(c.tick(r).active,false);
    const s=c.tick(input(105)); assert.equal(s.last,null); assert.equal(s.sectorTime,null);
  }
  const c=new LapClock(); run(c,0,100);
  assert.equal(c.tick({...input(100.1),fuelSessionKey:'another event'}).best,null);
  run(c,0,100); assert.equal(c.tick(input(1)).best,null);
});

test('duplicate snapshots are idempotent; two packets with same time do not eat a finish crossing', () => {
  const c=new LapClock(); const r=input(0), first=c.tick(r); assert.equal(c.tick(r),first);
  run(c,.1,89.9);
  c.tick(input(89.9,{ref:{lapDistPct:0,lap:2},vars:{LapCurrentLapTime:0}}));
  assert.equal(c.tick(input(90.1)).last.sectors[2],30);
});

test('invalid geometry stays unknown; valid multiple boundaries timed independently', () => {
  const c=new LapClock();
  const bad=[-.1,0,0,.001,.002,.5,1,2,NaN].map(SectorStartPct=>({SectorStartPct}));
  let s=c.tick({...input(0),sectorsInfo:bad});assert.equal(s.sectorAvailable,false);assert.deepEqual(s.starts,[]);
  const info=[0,.001,.002,.5].map(SectorStartPct=>({SectorStartPct}));
  c.tick({...input(0),sectorsInfo:info});
  s=c.tick({...input(.3),sectorsInfo:info});
  assert.deepEqual(s.starts,[0,.001,.002,.5]);
  near(s.cur[0],.09); near(s.cur[1],.09); near(s.sectorTime,.12);
});

test('real demo has coherent player lap progress and a complete measured sector sum', () => {
  const original=Date.now; let now=1700000000000; Date.now=()=>now;
  try {
    const demo=new DemoSource(), c=new LapClock(); let s;
    for(let i=0;i<5000;i++) {
      now+=100;
      const snap={...demo.read(),source:'demo'}; const r=buildRaceState(snap); s=c.tick(r);
      near(snap.vars.LapBestLapTime+snap.vars.LapDeltaToBestLap,demo.player.lapTime-(1-r.ref.lapDistPct)*(demo.player.lapTime-snap.vars.LapBestLapTime),1e-8);
      if(s.last) { near(sum(s.last.sectors),s.last.time,1e-7); break; }
    }
    assert.ok(s.last);
  } finally { Date.now=original; }
});

test('server ticks lap timing with no overlay subscriptions', async () => {
  const { startServer } = require('../src/server/server');
  const original = LapClock.prototype.tick;
  let calls = 0;
  const diagnosticLines = [];
  LapClock.prototype.tick = function(race) { calls++; return original.call(this,race); };
  let server;
  try {
    server = await startServer({port:0,demo:'on',rateHz:60,log:(line)=>diagnosticLines.push(line)});
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.ok(calls>=2, `calls=${calls}`);
    assert.ok(diagnosticLines.some(line=>line.startsWith('[lap-timing] ')));
  } finally {
    server?.close(); LapClock.prototype.tick=original;
  }
});

test('missing current-lap timer does not invent a zero-based lap in the middle of the track', () => {
  const c=new LapClock();
  const s=c.tick(input(45,{vars:{LapCurrentLapTime:-1}}));
  assert.equal(s.lapTime,null); assert.equal(s.predict,null); assert.equal(s.sectorTime,null);
});
