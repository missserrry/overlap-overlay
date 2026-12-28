const test=require('node:test'),assert=require('node:assert/strict');
const {OutLapTracker}=require('../src/model/outlap');
const {DemoSource}=require('../src/telemetry/demo');
const {buildRaceState}=require('../src/model/race');
const {buildStandings}=require('../src/model/standings');
const {createOverlay}=require('../src/main/layouts');
function rig(){
 const events=[],tracker=new OutLapTracker(line=>events.push(JSON.parse(line.slice('[table-status] '.length))));
 const snap={source:'iracing',session:{WeekendInfo:{SessionID:1,SubSessionID:2}},vars:{SessionNum:0,SessionTime:0,IsReplayPlaying:false}};
 const frame=(t,pit,p=.3,lap=5,extra={})=>{
  snap.vars.SessionTime=t;
  const car={carIdx:0,number:'12',inWorld:true,onPitRoad:pit,lapDistPct:p,lap,...extra};
  tracker.update(snap,[car]);return car;
 };
 return {tracker,snap,events,frame};
}
test('startup in world does not guess an out lap; initial known pit state can detect a real exit',()=>{
 const r=rig();assert.equal(r.frame(0,false).isOutLap,false);
 assert.equal(r.frame(.1,true).isOutLap,false);
 assert.equal(r.frame(.2,false).isOutLap,true);
 const initial=rig();initial.frame(0,true);assert.equal(initial.frame(.1,false).isOutLap,true);
});
test('OUT lasts until physical finish crossing; delayed lap counter cannot cancel it early',()=>{
 const r=rig();r.frame(0,true,.02,5);assert.equal(r.frame(.1,false,.021,5).isOutLap,true);
 assert.equal(r.frame(.2,false,.022,6).isOutLap,true);
 for(let i=1;i<=96;i++)assert.equal(r.frame(.2+i/10,false,.022+i*.01,6).isOutLap,true);
 assert.equal(r.frame(9.9,false,.999,6).isOutLap,true);
 assert.equal(r.frame(10,false,.001,6).isOutLap,false);
 assert.equal(r.events.at(-1).reason,'finish-line');
});
test('pit exit across finish starts a fresh out lap; re-entering pits ends it',()=>{
 const r=rig();r.frame(0,true,.999,5);assert.equal(r.frame(.1,false,.002,6).isOutLap,true);
 assert.equal(r.frame(.2,true,.003,6).isOutLap,false);
 assert.equal(r.events.at(-1).reason,'pit-reentry');
});
test('unknown position, car disappearance and teleports clear OUT instead of leaving stale text',()=>{
 for(const reason of ['missing','jump','removed']){
  const r=rig();r.frame(0,true);r.frame(.1,false);
  if(reason==='missing')assert.equal(r.frame(.2,false,-1,5,{inWorld:false}).isOutLap,false);
  if(reason==='jump')assert.equal(r.frame(.2,false,.7).isOutLap,false);
  if(reason==='removed')r.tracker.update(r.snap,[]);
  assert.equal(r.tracker.cars.get(0)?.out??false,false);
  assert.ok(r.events.some(e=>e.event==='out-ended'));
 }
});
test('event identity, disconnects, replay, time rewind and gaps reset OUT',()=>{
 for(const reason of ['event','disconnect','replay','rewind','gap']){
  const r=rig();r.frame(0,true);r.frame(.1,false);
  if(reason==='event'){r.snap.session.WeekendInfo.SubSessionID++;assert.equal(r.frame(.2,false).isOutLap,false);}
  if(reason==='disconnect'){r.tracker.reset('disconnected');assert.equal(r.frame(.2,false).isOutLap,false);}
  if(reason==='replay'){r.snap.vars.IsReplayPlaying=true;assert.equal(r.frame(.2,false).isOutLap,false);}
  if(reason==='rewind')assert.equal(r.frame(0,false).isOutLap,false);
  if(reason==='gap')assert.equal(r.frame(5,false).isOutLap,false);
  assert.ok(r.events.some(e=>e.event==='out-ended'),reason);
 }
});
test('all cars have independent out-lap state; unchanged frames do not flood the log',()=>{
 const r=rig();const cars=[{carIdx:0,inWorld:true,onPitRoad:true,lapDistPct:.3,lap:5},{carIdx:1,inWorld:true,onPitRoad:false,lapDistPct:.5,lap:5}];
 r.tracker.update(r.snap,cars);r.snap.vars.SessionTime=.1;cars[0].onPitRoad=false;r.tracker.update(r.snap,cars);
 assert.equal(cars[0].isOutLap,true);assert.equal(cars[1].isOutLap,false);
 for(let i=0;i<100;i++){r.snap.vars.SessionTime+=.01;r.tracker.update(r.snap,cars);}
 assert.equal(r.events.filter(e=>e.event==='out-started').length,1);
});
test('race and Standings expose OUT after actual pit transition; default window reserves extra width',()=>{
 const snap={...new DemoSource().read(),source:'demo'},p=snap.vars.PlayerCarIdx,tracker=new OutLapTracker();
 snap.vars.CarIdxOnPitRoad[p]=true;snap.vars.SessionTime=0;buildRaceState(snap,{outLapTracker:tracker});
 snap.vars.CarIdxOnPitRoad[p]=false;snap.vars.SessionTime=.1;
 const race=buildRaceState(snap,{outLapTracker:tracker});
 assert.equal(race.cars.find(c=>c.carIdx===p).isOutLap,true);
 assert.equal(buildStandings(race).classes.flatMap(c=>c.rows).find(r=>r.carIdx===p).isOutLap,true);
 assert.equal(createOverlay('standings').width,480);
});

test('an implausible jump close to finish is logged as a reset rather than a normal crossing',()=>{
 const r=rig();r.snap.session.WeekendInfo.TrackLength='5 km';
 r.frame(0,true,.999);r.frame(.1,false,.999);
 assert.equal(r.frame(.11,false,.002).isOutLap,false);
 const e=r.events.at(-1);assert.equal(e.reason,'progress-jump');assert.ok(e.step>e.maxStep);
});
