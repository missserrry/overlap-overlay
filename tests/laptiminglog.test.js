const test=require('node:test');
const assert=require('node:assert/strict');
const {LapClock}=require('../src/model/lapclock');
const fs=require('node:fs'),path=require('node:path');
function input(t,vars={},ref={}) {
 const local=t%90;
 return {demo:false,fuelSessionKey:JSON.stringify(['iracing',111,222,0]),kind:'race',trackKey:'test|gp',trackLength:'5 km',
  sectorsInfo:[0,1/3,2/3].map(SectorStartPct=>({SectorStartPct})),
  ref:{carIdx:0,inWorld:true,lap:Math.floor(t/90)+1,lapDistPct:local/90,classId:1,onPitRoad:false,...ref},
  vars:{PlayerCarIdx:0,SessionNum:0,SessionTime:t,LapCurrentLapTime:local,LapBestLapTime:90,LapBestLap:1,LapLastLapTime:90,
   LapDeltaToBestLap:0,LapDeltaToBestLap_OK:true,LapDeltaToSessionLastlLap:0,LapDeltaToSessionLastlLap_OK:true,
   LapDeltaToSessionBestLap:local/90,LapDeltaToSessionBestLap_OK:true,LapDeltaToOptimalLap:0,LapDeltaToOptimalLap_OK:true,
   CarIdxTrackSurface:[3],PlayerCarMyIncidentCount:0,IsOnTrack:true,...vars}};
}
function rig(){const events=[],clock=new LapClock(line=>{assert.ok(line.startsWith('[lap-timing] '));events.push(JSON.parse(line.slice('[lap-timing] '.length)));});return {events,clock};}
function run(clock,from,to,fn=()=>({})) { let result; for(let i=Math.round(from*10);i<=Math.round(to*10);i++)result=clock.tick(input(i/10,fn(i/10))); return result; }

test('sector and lap diagnostics contain timings, reference inputs, dirty flags and independent sum check',()=>{
 const {clock,events}=rig();run(clock,0,180,t=>t>=130&&t<132?{CarIdxTrackSurface:[0]}:{});
 const start=events.find(e=>e.event==='session-start');
 assert.equal(start.source,'iracing'); assert.ok(start.starts.every((x,i)=>Math.abs(x-i/3)<1e-6));
 const sectors=events.filter(e=>e.event==='sector-complete');
 assert.equal(sectors.length,6); assert.ok(sectors.some(e=>e.sector===3));
 assert.ok(sectors.every(e=>e.time===30 && e.input && e.exitDelta));
 const laps=events.filter(e=>e.event==='lap-complete');
 assert.equal(laps.length,2);assert.equal(laps[0].bestAccepted,true);assert.equal(laps[1].bestAccepted,false);
 assert.equal(laps[1].clean,false);assert.equal(laps[1].time,90);assert.equal(laps[1].sectorSum,90);assert.equal(laps[1].sumError,0);
 assert.ok(laps[1].off[1]>0); assert.ok(events.some(e=>e.event==='dirty'&&e.reason==='off-track'));
 assert.ok(events.filter(e=>e.event==='sample').every(e=>e.predictionReason&&e.predictionFrames&&e.input.ok));
});

test('invalid SDK delta, dirty causes and reference invalidation record raw input plus a bounded trace',()=>{
 const {clock,events}=rig();run(clock,0,90);
 run(clock,90.1,96,t=>t<94?{LapDeltaToSessionBestLap_OK:false}:{});
 assert.ok(events.some(e=>e.event==='reference-invalidated'&&e.mode==='session'&&e.reason==='delta-not-valid'));
 assert.ok(events.some(e=>(e.event==='display-state'||e.event==='sample')&&e.liveReasons?.session==='reference-invalidated'));
 clock.tick(input(96.1,{CarIdxTrackSurface:[1],PlayerCarMyIncidentCount:1},{onPitRoad:true}));
 assert.ok(events.some(e=>e.event==='dirty'&&e.reason==='pit-road'));
 assert.ok(events.some(e=>e.event==='dirty'&&e.reason==='incident'));
 const separate=rig();run(separate.clock,0,96);separate.clock.tick(input(96.2,{LapDeltaToSessionBestLap:-1}));
 const rebased=separate.events.find(e=>e.event==='reference-invalidated'&&e.mode==='session'&&e.reason==='delta-jump');
 assert.ok(rebased); assert.ok(rebased.trace.length<=8); assert.ok(rebased.trace.every(e=>rebased.t-e.t<=2));
 assert.equal(rebased.reason,'delta-jump');
 clock.tick(input(96.3,{}, {lapDistPct:.9}));
 const jump=events.find(e=>e.event==='timing-break'&&e.reason==='progress-jump');
 assert.ok(jump);assert.ok(Math.abs(jump.step)>jump.maxStep);assert.ok(jump.previous);assert.ok(jump.current);
});

test('inactive, gap, session change, rewind and shutdown reasons are recorded without repeated idle spam',()=>{
 const {clock,events}=rig();run(clock,0,5);
 for(let i=0;i<50;i++)clock.tick(input(6+i/10,{IsReplayPlaying:true}));
 assert.equal(events.filter(e=>e.event==='inactive').length,1);
 run(clock,12,13);clock.tick(input(17));
 assert.ok(events.some(e=>e.event==='timing-break'&&e.reason==='telemetry-gap'));
 clock.tick(input(1));assert.ok(events.some(e=>e.event==='reset'&&e.reason==='time-rewind'));
 clock.tick({...input(1.1),fuelSessionKey:'next'});
 assert.ok(events.some(e=>e.event==='reset'&&e.reason==='session-changed'));
 clock.reset('server-stopped');assert.ok(events.some(e=>e.event==='reset'&&e.reason==='server-stopped'));
 assert.ok(new Set(events.filter(e=>e.event==='session-start').map(e=>e.session)).size>=3);
});

test('sample rate, repeated calls and diagnostics quota bound log volume; dropped records are explicit',()=>{
 const {clock,events}=rig();run(clock,0,89.9);
 assert.ok(events.length<35,`events=${events.length}`);
 const samples=events.filter(e=>e.event==='sample');
 for(let i=1;i<samples.length;i++)assert.ok(samples[i].t-samples[i-1].t>=10);
 const count=events.length;const r=input(89.9);for(let i=0;i<100;i++)clock.tick(r);assert.equal(events.length,count);
 for(let i=0;i<500;i++)clock.tick(input(90+i/100,{LapLastLapTime:i%2?89:90,LapDeltaToBestLap_OK:i%2===0}));
 clock.reset('server-stopped');
 assert.ok(events.length<=121,`events=${events.length}`);
 assert.ok(events.at(-1).droppedSinceLast>0);
});

test('logging enabled, disabled or throwing does not change any calculated snapshot',()=>{
 const a=new LapClock(),b=new LapClock(()=>{}),c=new LapClock(()=>{throw new Error('disk error');});
 for(let i=0;i<1000;i++) {
  const r=input(i/10,i>400&&i<410?{CarIdxTrackSurface:[0]}:{});
  const expected=a.tick(r);assert.deepEqual(b.tick(r),expected);assert.deepEqual(c.tick(r),expected);
 }
});

test('SDK last update keeps measured and official times separate until lap association can be confirmed',()=>{
 const {clock,events}=rig();run(clock,0,90);
 clock.tick(input(90.1,{LapLastLapTime:89.9}));
 const e=events.find(e=>e.event==='sdk-last-updated');
 assert.ok(e);assert.equal(e.measuredLast,90);assert.equal(e.sdkLast,89.9);assert.equal(e.difference,.1);assert.equal(e.lapAssociation,'unconfirmed');
});

test('report retains lap summaries outside its ordinary tail and detailed diagnostics',()=>{
 const logger=require('../src/main/logger');
 const base=path.join(__dirname,'../node_modules/.cache');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'lap-timing-report-'));logger.init(dir);logger.setVerbose(false);
 const c=new LapClock(line=>logger.write('INFO',line));run(c,0,90);
 const completed=c.last;
 // More than 250 following diagnostics and 400 unrelated lines must not hide the result section.
 for(let i=0;i<270;i++)logger.write('INFO','[lap-timing] '+JSON.stringify({event:'sample',n:i}));
 for(let i=0;i<450;i++)logger.write('INFO','unrelated '+i);
 const report=logger.buildReport({app:{getVersion:()=> 'test'},screen:{getAllDisplays:()=>[]},cfg:{layouts:[]}});
 const summary=report.split('=== Сектора и предикт: результаты кругов и сбросы ===')[1].split('=== Сектора и предикт: диагностика')[0];
 assert.match(summary,/"event":"lap-complete"/);assert.match(summary,/"sectorSum":90/);
 assert.equal(completed.time,90);
 assert.ok(!report.split('=== Последние строки лога ===')[1].includes('[lap-timing]'));
});
