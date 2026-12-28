const test=require('node:test');
const assert=require('node:assert/strict');
const {buildReference,compareLap,compareZone,resample}=require('../src/model/training');
const {buildBrakeZone,buildBrakeTrace,resetBrakeZone}=require('../src/model/brakezone');
const {buildRaceState}=require('../src/model/race');
const L=1000,dist=Array.from({length:L},(_,i)=>i);
const meta={source:'iracing',trackId:'training_f1',trackConfig:'gp',carId:'qa_car',trackLength:L};
const two=[[200,240,.8],[300,340,.6]];
const make=(events,{speed=()=>50,d=dist,t=null}={})=>({n:d.length,dist:d,t:t||d.map((_,i)=>i/50),speed:d.map(speed),brk:d.map(x=>events.find(([a,b])=>x>=a&&x<b)?.[2]??0),thr:d.map(()=>.6),steer:d.map(()=>0),meta,lap:{time:20,valid:true,complete:true}});
const refOf=(events=two,opts)=>buildReference(make(events,opts),L);
const close=(a,b,e=1e-5)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=e,String(a)+' vs '+b);
const noAdvice=x=>{assert.equal(x.unknown,true);assert.equal(x.missed,false);assert.equal(x.startDelta??null,null);assert.equal(x.peakDelta??null,null);};
const own=(d,lap,t=d/50,extra={})=>({source:'iracing',trackIdentity:{...meta,known:true},trackLength:'1 km',fuelSessionKey:'s1',
  ref:{carIdx:0,userId:17,carId:meta.carId,inWorld:true,onPitRoad:false,lap:2},
  vars:{PlayerCarIdx:0,CarIdxLapDistPct:[d/L],Lap:2,LapCompleted:1,PlayerTrackSurface:3,OnPitRoad:false,Speed:lap.speed[d],Brake:lap.brk[d],Throttle:.6,SteeringWheelAngle:0,IsOnTrack:true,SessionTime:t},...extra});
function replay(ref,mine,ds=dist.slice(0,500)){
  resetBrakeZone();const results=[];
  let m,lapNo=2;
  for(const [i,d] of ds.entries()){
    if(i>0&&ds[i-1]-d>L/2)lapNo++;
    const race=own(d,mine,i/50);race.vars.Lap=lapNo;race.vars.LapCompleted=lapNo-1;
    m=buildBrakeZone(race,ref);
    buildBrakeTrace(race,ref); // both subscribers, one observation
    if(m.last&&results.at(-1)?.id!==m.last.id)results.push({...m.last,d});
  }
  return{results,m};
}
function matched(x,d=0){assert.equal(x.missed,false);assert.notEqual(x.unknown,true);close(x.startDelta,d);}
test('identical close 200-240 and 300-340 actions compare exactly, both results live, not reused',()=>{
  const lap=make(two),ref=buildReference(lap,L),zones=compareLap(ref,lap).zones;
  assert.equal(zones.length,2);
  for(const z of zones){matched(z);close(z.peakDelta,0);close(z.entrySpeedDelta,0);close(z.minSpeedDelta,0);}
  assert.deepEqual(zones.map(z=>z.start),[200,300]);
  const {results}=replay(ref,lap);
  assert.deepEqual(results.map(z=>[z.id,z.d]),[[1,280],[2,380]]);
  for(const z of results){matched(z);close(z.peakDelta,0);}
  for(const z of ref.zones)assert.deepEqual(compareZone(ref,resample(lap,L),z),zones[z.id-1]);
});
test('isolated separated actions retain exact individual measurements',()=>{
  const events=[[150,200,.9],[650,710,.55]],lap=make(events);
  const zones=compareLap(refOf(events),lap).zones;
  assert.deepEqual(zones.map(z=>z.start),[150,650]);
  for(const z of zones)matched(z);
});
test('one missed action cannot steal the next valid onset (and inverse)',()=>{
  const ref=refOf();
  for(const idx of [0,1]){
    const lap=make([two[idx]]),z=compareLap(ref,lap).zones,live=replay(ref,lap).results;
    matched(z[idx]);assert.equal(z[1-idx].missed,true);
    assert.equal(z[1-idx].unknown??false,false);
    matched(live[idx]);assert.equal(live[1-idx].missed,true);
  }
});
test('true earlier and later onset, actual release/peak, live waits for extended second minimum',()=>{
  const lap=make([[180,237,.7],[315,360,.5]]),ref=refOf();
  const zones=compareLap(ref,lap).zones;
  matched(zones[0],-20);matched(zones[1],15);
  close(zones[0].peakDelta,-.1);close(zones[1].peakDelta,-.1);
  const live=replay(ref,lap).results;
  assert.deepEqual(live.map(z=>z.d),[280,400]);matched(live[0],-20);matched(live[1],15);
});
test('peak and speed minima are from selected action, do not include following braking',()=>{
  // Actual distinct actions have 30m gap, less than the old +40m speed look-ahead.
  const events=[[200,240,.8],[270,320,.6]],referenceSpeed=x=>x===275?10:x===238?35:50;
  const ref=refOf(events,{speed:referenceSpeed});
  assert.equal(ref.zones.length,2);close(ref.zones[0].minSpeed,35);close(ref.zones[1].minSpeed,10);
  const lap=make([[200,240,.65],[270,320,.95]],{speed:x=>x===275?5:x===238?38:50});
  const z=compareLap(ref,lap).zones;
  close(z[0].peakDelta,-.15);close(z[1].peakDelta,.35);
  close(z[0].minSpeedDelta,3);close(z[1].minSpeedDelta,-5);
  const live=replay(ref,lap).results;close(live[0].minSpeedDelta,10.8);close(live[1].minSpeedDelta,-18);
});
test('minor and short genuine actions are not treated as missed',()=>{
  const ref=refOf(),lap=make([[200,204,.2],[300,306,.3]]);
  const z=compareLap(ref,lap).zones;
  matched(z[0]);matched(z[1]);close(z[0].peakDelta,-.6);close(z[1].peakDelta,-.3);
  const weak=compareLap(ref,make([[200,215,.08],[300,340,.6]])).zones;
  noAdvice(weak[0]);matched(weak[1]);
});
test('short release between pulses merges, independent distinct actions remain separate',()=>{
  const pulse=[[200,220,.5],[235,255,.9],[345,380,.7]];
  const ref=refOf(pulse),lap=make(pulse);
  assert.equal(ref.zones.length,2);assert.equal(ref.zones[0].start,200);assert.equal(ref.zones[0].end,255);close(ref.zones[0].peak,.9);
  for(const z of compareLap(ref,lap).zones)matched(z);
});
test('one continuous action spanning two reference zones is not two measured onsets or a fake miss',()=>{
  const ref=refOf(),lap=make([[200,340,.8]]);
  const z=compareLap(ref,lap).zones;
  assert.equal(z.length,2);z.forEach(noAdvice);
  const {m}=replay(ref,lap);noAdvice(m.last);
});
test('equally plausible competing onset across overlapping windows is unknown, not arbitrary',()=>{
  const ref=refOf([[200,270,.8],[310,350,.7]]),lap=make([[255,290,.8]]);
  assert.equal(ref.zones.length,2);
  compareLap(ref,lap).zones.forEach(noAdvice);
  const {m}=replay(ref,lap);noAdvice(m.last);
});
test('later independent candidate not forced into preceding already-settled action',()=>{
  const ref=refOf([[200,250,.8],[315,350,.6]]),lap=make([[198,235,.7],[270,300,.5]]);
  const z=compareLap(ref,lap).zones;matched(z[0],-2);matched(z[1],-45);
  assert.notEqual(z[0].start,z[1].start);
  const live=replay(ref,lap).results;matched(live[0],-2);matched(live[1],-45);
});
test('open action at live horizon remains pending, no invented peak/minimum or miss; complete when released',()=>{
  const ref=refOf([[200,240,.8]]),lap=make([[205,330,.7]]);
  const partial=replay(ref,lap,dist.slice(0,300)).m;
  assert.equal(partial.last,null);
  const full=replay(ref,lap,dist.slice(0,400)).results;
  assert.equal(full.length,1);matched(full[0],5);assert.equal(full[0].d,370);
  const open=make([[205,1000,.7]]);
  noAdvice(compareLap(ref,open).zones[0]);
});
test('partial join, missing brake, teleport, and sparse time gap never produce fabricated comparisons',()=>{
  const ref=refOf(),lap=make(two);
  const join=replay(ref,lap,dist.slice(245,450)).m;noAdvice(join.last);
  const missing=make(two);missing.brk.fill(NaN,295,305);
  noAdvice(compareLap(ref,missing).zones[1]);
  const jumped=replay(ref,lap,[...dist.slice(0,150),...dist.slice(310,450)]).m;noAdvice(jumped.last);
  const gap=make(two);for(let i=300;i<gap.t.length;i++)gap.t[i]+=4;
  noAdvice(compareLap(ref,gap).zones[1]);
});
test('reversed/repeated distance and crossing into a new physical lap cannot fill the missing old action',()=>{
  const ref=refOf(),d=[...dist.slice(0,330),...dist.slice(275,450)];
  const offline=compareLap(ref,make(two,{d}));noAdvice(offline.zones[1]);
  const live=replay(ref,make(two),d).m;noAdvice(live.last);
  const crossing=replay(ref,make(two),[...dist.slice(900),...dist.slice(0,400)]).m;matched(crossing.last);
});
test('same time duplicate frames and a changed car identity cannot silently record an action twice',()=>{
  const ref=refOf(),lap=make(two);resetBrakeZone();let m;
  for(let d=0;d<280;d++){
    const r=own(d,lap);m=buildBrakeZone(r,ref);buildBrakeZone({...r,vars:{...r.vars}},ref);
  }
  m=buildBrakeZone(own(280,lap),ref);matched(m.last);
  const wrong=own(281,lap);wrong.ref.carId='other';
  assert.equal(buildBrakeZone(wrong,ref).active,false);
  // A new identity requires new observed coverage, not inherited measurements.
  for(let d=282;d<400;d++){const r=own(d,lap);r.ref.userId=18;m=buildBrakeZone(r,ref);}
  noAdvice(m.last);
});
test('actual buildRaceState snapshot to both training overlays: close identical native model case',()=>{
  const lap=make(two),ref=buildReference(lap,L);
  const session={WeekendInfo:{SessionID:72,SubSessionID:73,TrackName:meta.trackId,TrackConfigName:meta.trackConfig,TrackLength:'1 km'},DriverInfo:{DriverCarIdx:0,Drivers:[{CarIdx:0,UserID:17,UserName:'Synthetic',CarNumber:'04',CarClassID:1,CarClassShortName:'GT3',CarPath:meta.carId,CarScreenName:'QA',CarClassEstLapTime:20}]},SessionInfo:{Sessions:[{SessionNum:0,SessionType:'Race',SessionTime:'1800 sec'}]},SplitTimeInfo:{Sectors:[{SectorNum:0,SectorStartPct:0}]}};
  resetBrakeZone();const history=[];
  for(let d=0;d<=400;d++){
    const pct=d/L,t=d/50;
    const snap={connected:true,source:'iracing',tick:d+1,sessionVersion:1,session,vars:{PlayerCarIdx:0,CamCarIdx:0,SessionNum:0,SessionTime:t,SessionState:4,IsOnTrack:true,CarIdxTrackSurface:[3],CarIdxLapDistPct:[pct],CarIdxLap:[1],CarIdxLapCompleted:[0],CarIdxOnPitRoad:[false],LapDistPct:pct,Lap:1,LapCompleted:0,PlayerTrackSurface:3,OnPitRoad:false,SessionFlags:4,CarIdxPosition:[1],CarIdxClassPosition:[1],LapCurrentLapTime:t,Speed:lap.speed[d],Brake:lap.brk[d],Throttle:.6,SteeringWheelAngle:0,DisplayUnits:1}};
    const r=buildRaceState(snap),m=buildBrakeZone(r,ref),trace=buildBrakeTrace(r,ref);
    assert.equal(m.active,true);assert.equal(trace.active,true);
    if(m.last&&history.at(-1)?.id!==m.last.id)history.push(m.last);
  }
  assert.deepEqual(history.map(x=>x.id),[1,2]);for(const x of history){matched(x);close(x.peakDelta,0);close(x.minSpeedDelta,0);}
});
