const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
// Fuel F5: synthetic actual SDK fields through buildRaceState and WS.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {FuelTracker,setFuelStore}=require('../src/model/fuel');
const {buildRaceState}=require('../src/model/race');
const {ProgressTracker}=require('../src/model/progress');
const {readOwnTelemetry}=require('../src/model/own-telemetry');
const {planFuel,FUEL_DEFAULTS}=require('../overlays/common/fuel-planner');
const close=(a,b,e=1e-7)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=e,String(a)+' vs '+b);
let id=917100;
function fixture({lapS=80,rate=4,start=20,count=2,total=5}={}){
  const sid=id++,session={WeekendInfo:{SessionID:sid,SubSessionID:sid,TrackName:'qa_f5',TrackConfigName:'East',TrackLength:'4 km'},DriverInfo:{DriverCarIdx:0,DriverCarFuelMaxLtr:'25',DriverCarMaxFuelPct:'1',Drivers:Array.from({length:count},(_,i)=>({CarIdx:i,UserID:11+i,UserName:'Synthetic '+i,CarNumber:String(10+i),CarClassID:1,CarClassShortName:'GT3',CarPath:'qa_f5_gt3',CarClassEstLapTime:lapS,CarScreenName:'QA GT3'}))},SessionInfo:{Sessions:[{SessionNum:0,SessionType:'Race',SessionTime:'unlimited'}]},SplitTimeInfo:{Sectors:[{SectorNum:0,SectorStartPct:0},{SectorNum:1,SectorStartPct:.31},{SectorNum:2,SectorStartPct:.71}]}};
  const progressTracker=new ProgressTracker(),tracker=new FuelTracker();let tick=0;
  function snap(t,patch={},omit=[]){
    const u=t/lapS,p=u%1,lap=Math.floor(u)+1,lead=u+.1,leadLap=Math.floor(lead)+1,arr=(own,other=own)=>count===1?[own]:[own,other];
    const fuel=Math.max(start-t*rate/lapS,0);
    const vars={PlayerCarIdx:0,CamCarIdx:0,SessionNum:0,SessionTime:t,SessionState:4,SessionTimeRemain:-1,SessionTimeTotal:-1,SessionLapsTotal:total,
      IsOnTrack:true,CarIdxTrackSurface:arr(3),CarIdxLapDistPct:arr(p,lead%1),CarIdxLap:arr(lap,leadLap),CarIdxLapCompleted:arr(lap-1,leadLap-1),CarIdxOnPitRoad:arr(false),
      LapDistPct:p,Lap:lap,LapCompleted:lap-1,PlayerTrackSurface:3,OnPitRoad:false,SessionFlags:4,
      CarIdxPosition:arr(count===1?1:2,1),CarIdxClassPosition:arr(count===1?1:2,1),LapCurrentLapTime:p*lapS,Speed:4000/lapS,DisplayUnits:1,FuelLevel:fuel,FuelLevelPct:fuel/25,
      CarIdxBestLapTime:arr(lapS),CarIdxLastLapTime:arr(lapS),PlayerCarMyIncidentCount:0,CarIdxSessionFlags:arr(0),PitSvFlags:0,PitSvFuel:5,...patch};
    for(const k of omit)delete vars[k];
    return {connected:true,source:'iracing',tick:++tick,sessionVersion:1,session,vars};
  }
  function frame(t,patch={},omit=[]){const race=buildRaceState(snap(t,patch,omit),{progressTracker});race.demo=true;return {race,model:tracker.tick(race)};}
  return{snap,frame,tracker,session};
}
function drive(f,to,from=36,patch=()=>({}),omit=[]){let out;for(let t=from;t<=to+1e-9;t+=.5)out=f.frame(t,patch(t),omit);return out;}
function closing(m){
  assert.equal(m.samples,3);close(m.perLap,4);assert.equal(m.finishState,'closing');
  close(m.lapPct,.9);close(m.remLaps,.1);close(m.physicalNeed,.4);
  close(m.physicalShortfall,0);assert.equal(m.canFinish,true);assert.equal(m.status,'enough');
  assert.equal(m.advice,false);assert.equal(m.targetReserve,0);
}
function renderer(m){
  let deliver,designChange;
  const root={className:'fuel hidden',innerHTML:'',style:{setProperty(){},removeProperty(){}},offsetWidth:340,offsetHeight:260,classList:{add(){},remove(){}}};
  const code=fs.readFileSync(path.join(__dirname,'../overlays/fuel/fuel.js'),'utf8').replace(/^import .*$/gm,'');
  const ctx=vm.createContext({timingReceiver:makeReceiver(),planFuel,FUEL_DEFAULTS,setupPage(){},getDesign:()=> 'classic',onDesignChange(fn){designChange=fn},document:{getElementById:()=>root},window:{innerWidth:340,innerHeight:260,addEventListener(){}},onFuelChange(){},connect(ch,fn){assert.equal(ch,'fuel');deliver=fn},setInterval(){},Date:{now:()=>1}});
  vm.runInContext(code,ctx);assert.equal(typeof designChange,'function');deliver(packets()(m));
  return root;
}
const modeled=m=>['lapPct','remLaps','finishState','physicalNeed','physicalShortfall','canFinish','samples','perLap','status','advice','rateReliable','distanceReliable','targetReserve'].map(k=>m[k]);
test('Exact QA A/B .900 scalar vs .897 scoring: .400 L to line from 3 clean 4L laps, no false shortfall',()=>{
  setFuelStore(null);
  const a=fixture(),b=fixture();
  drive(a,391.5);drive(b,391.5);
  const aligned=a.frame(392,{SessionFlags:1}),lag=b.frame(392,{SessionFlags:1,CarIdxLapDistPct:[.897,0]});
  assert.equal(lag.race.ref.lapDistPct,.897);
  closing(aligned.model);closing(lag.model);
  assert.deepEqual(modeled(lag.model),modeled(aligned.model));
  const rendered=renderer(lag.model);
  assert.match(rendered.innerHTML,/\u0425\u0412\u0410\u0422\u0418\u0422 \u0414\u041e \u041b\u0418\u041d\u0418\u0418/);
  assert.doesNotMatch(rendered.innerHTML,/\u041d\u0415 \u0425\u0412\u0410\u0422\u0410\u0415\u0422/);
  assert.doesNotMatch(rendered.className,/\blow\b|\bpitnow\b/);
  const caught=b.frame(392,{SessionFlags:1});
  assert.deepEqual(modeled(caught.model),modeled(lag.model));
});
test('Both scoring wrap directions: early array must not finish; delayed array must not keep an extra own lap',()=>{
  const f=fixture({lapS:100,rate:2.4,start:13,total:6});
  drive(f,499.5,36,t=>t>=450?{SessionFlags:1}:{});
  const early=f.frame(499.95,{SessionFlags:1,CarIdxLapDistPct:[.0005,.1],CarIdxLap:[6,6],CarIdxLapCompleted:[5,5]});
  assert.equal(early.model.finishState,'closing');close(early.model.remLaps,.0005);close(early.model.physicalNeed,.0012);
  assert.equal(early.model.samples,3);
  const late=f.frame(500.05,{SessionFlags:1,CarIdxLapDistPct:[.999,.1],CarIdxLap:[5,6],CarIdxLapCompleted:[4,5]});
  assert.equal(late.model.finishState,'finished');assert.equal(late.model.remLaps,0);assert.equal(late.model.physicalNeed,0);assert.equal(late.model.advice,false);
  assert.equal(late.model.samples,4);close(late.model.perLap,2.4);
  assert.equal(f.frame(500.05,{SessionFlags:4}).model.finishState,'finished');
});
test('Valid own scalar progress/identity survives invalid array progress and surface even if shared ref is other camera',()=>{
  const f=fixture();drive(f,391.5);
  const {race,model}=f.frame(392,{SessionFlags:1,CamCarIdx:1,CarIdxTrackSurface:[-1,3],CarIdxLapDistPct:[-1,0],CarIdxLap:[-1,6],CarIdxLapCompleted:[-1,5],CarIdxOnPitRoad:[undefined,false]});
  assert.equal(race.ref.carIdx,1);closing(model);
  const replay=f.frame(392.5,{SessionFlags:1,IsReplayPlaying:true,CamCarIdx:1});
  assert.equal(replay.model.available,false);
});
test('Read each native scalar independently; absent only falls back to actual known array, explicit invalid never does',()=>{
  const f=fixture();
  const valid=f.frame(40,{},['LapDistPct','Lap','LapCompleted','PlayerTrackSurface','OnPitRoad']);
  const o=readOwnTelemetry(valid.race);
  close(o.p,.5);assert.equal(o.rawLap,1);assert.equal(o.completed,0);assert.equal(o.surface,3);assert.equal(o.pit,false);
  assert.equal(valid.model.available,true);
  for(const [field,value,out] of [['LapDistPct',-1,'p'],['LapDistPct',undefined,'p'],['Lap',-1,'rawLap'],['LapCompleted',-1,'completed'],['PlayerTrackSurface',99,'surface'],['OnPitRoad',undefined,'pit'],['OnPitRoad',2,'pit']]){
    const z=fixture().frame(40,{[field]:value});
    assert.equal(readOwnTelemetry(z.race)[out],null,field);
    if(out==='p'||out==='rawLap')assert.equal(z.model.available,false,field);
    if(out==='pit'||out==='surface')assert.equal(z.model.observationKnown,false,field);
  }
  const both=fixture().frame(40,{CarIdxOnPitRoad:[undefined,false]},['OnPitRoad']);
  assert.equal(readOwnTelemetry(both.race).pit,null);
  assert.equal(both.model.onPitRoad,null);
});
test('Fallback-only scoring catch-up at same time cannot re-ingest or invalidate previous actual observation',()=>{
  const f=fixture(),omit=['LapDistPct','Lap','LapCompleted','PlayerTrackSurface','OnPitRoad'];
  drive(f,391.5,36,()=>({}),omit);
  const before=f.frame(392,{SessionFlags:1},omit).model;closing(before);
  const duplicate=f.frame(392,{SessionFlags:1,CarIdxLapDistPct:[.897,0],CarIdxLap:[4,6],CarIdxTrackSurface:[-1,3],CamCarIdx:1},omit).model;
  assert.deepEqual(modeled(duplicate),modeled(before));
});
test('Same-stamp genuinely contradictory own phase or fuel is unknown until real advancing physics; not repaired by another duplicate',()=>{
  for(const patch of [{LapDistPct:.897},{FuelLevel:.412},{Lap:99},{LapDistPct:undefined}]){
    const f=fixture();drive(f,391.5);
    closing(f.frame(392,{SessionFlags:1}).model);
    const conflict=f.frame(392,{SessionFlags:1,...patch}).model;
    assert.equal(conflict.available,false);assert.notEqual(conflict.finishState,'closing');
    assert.equal(f.frame(392,{SessionFlags:1}).model.available,false);
    const next=f.frame(392.5,{SessionFlags:1}).model;
    assert.equal(next.finishState,'uncertain');assert.equal(next.advice,false);assert.equal(next.remLaps,null);
  }
});
test('Native delayed and early own lap counters around actual crossing still learn exactly three full equal laps once',()=>{
  for(const sign of [-1,1]){
    const f=fixture({start:25,total:20});
    const result=drive(f,321,36,t=>{
      const raw=Math.floor(t/80)+1,p=t%80;
      return sign<0&&t>=80&&p<1.5?{Lap:raw-1,LapCompleted:raw-2}:
        sign>0&&p>=79?{Lap:raw+1,LapCompleted:raw}:{};
    }).model;
    assert.equal(result.samples,3);close(result.perLap,4);
    assert.deepEqual(f.tracker.st.laps.map(x=>Math.round(x.used*1e8)/1e8),[4,4,4]);
  }
});
test('Unknown pit, incident count, surface, own live flag or session flags cannot train confident clean consumption',()=>{
  const cases=[
    ()=>({OnPitRoad:undefined}),()=>({OnPitRoad:undefined,CarIdxOnPitRoad:[undefined,false]}),
    ()=>({PlayerCarMyIncidentCount:undefined}),()=>({PlayerCarMyIncidentCount:-1}),
    ()=>({PlayerTrackSurface:undefined}),()=>({PlayerTrackSurface:99}),
    ()=>({IsOnTrack:undefined}),()=>({SessionFlags:undefined})
  ];
  for(const patch of cases){
    const f=fixture({start:25,total:20});const m=drive(f,321,36,patch).model;
    assert.equal(m.samples,0);assert.equal(m.summary?.perLap??null,null);assert.equal(m.advice,false);
    assert.equal(m.observationKnown,false);
  }
});
test('Unknown current route or incident invalidates normal advice, established earlier measured rate remains visible',()=>{
  const f=fixture({start:25,total:20});const prior=drive(f,321).model;
  assert.equal(prior.samples,3);assert.equal(prior.advice,true);
  const a=f.frame(321.5,{OnPitRoad:undefined}).model;
  assert.equal(a.samples,3);close(a.perLap,4);assert.equal(a.onPitRoad,null);assert.equal(a.rateReliable,false);assert.equal(a.advice,false);assert.equal(a.status,'estimate');
  const b=f.frame(322,{PlayerCarMyIncidentCount:undefined}).model;
  assert.equal(b.samples,3);assert.equal(b.advice,false);assert.equal(b.status,'estimate');
});
test('Closing with established clean rate and uncertain route gives numeric estimate only, not a confident safety verdict',()=>{
  const f=fixture();drive(f,391.5);
  const m=f.frame(392,{SessionFlags:1,OnPitRoad:undefined,CarIdxOnPitRoad:[false,false]}).model;
  assert.equal(m.finishState,'closing');close(m.physicalNeed,.4);close(m.physicalShortfall,0);
  assert.equal(m.status,'estimate');assert.equal(m.confident,false);assert.equal(m.advice,false);assert.equal(m.distanceReliable,false);
});
test('True known own pit dominates stock array and dirties samples; explicit own false dominates stock true',()=>{
  const a=fixture({start:25,total:20}),b=fixture({start:25,total:20});
  const on=drive(a,321,36,()=>({OnPitRoad:true,CarIdxOnPitRoad:[false,false]})).model;
  assert.equal(on.onPitRoad,true);assert.equal(on.samples,0);assert.equal(on.advice,false);
  const off=drive(b,321,36,()=>({OnPitRoad:false,CarIdxOnPitRoad:[true,false]})).model;
  assert.equal(off.onPitRoad,false);assert.equal(off.samples,3);close(off.perLap,4);
});
test('Missing incident in one otherwise complete lap excludes that lap, does not contaminate later clean samples',()=>{
  const f=fixture({start:25,total:20});
  const m=drive(f,400,36,t=>t===200?{PlayerCarMyIncidentCount:undefined}:{}).model;
  assert.equal(m.samples,3);close(m.perLap,4);
});
test('An unknown pit at line requires actual official own completed counter, not fabricated fallback finish',()=>{
  const f=fixture();drive(f,391.5);
  for(let t=392;t<=399.5;t+=.5)f.frame(t,{SessionFlags:1,OnPitRoad:undefined,LapCompleted:-1});
  const crossed=f.frame(400.5,{SessionFlags:1,OnPitRoad:undefined,LapCompleted:-1}).model;
  assert.equal(crossed.finishState,'uncertain');assert.equal(crossed.remLaps,null);assert.equal(crossed.advice,false);
});
test('Actual player identity change cannot inherit learned Fuel rate even if same session car slot and model',()=>{
  const f=fixture({start:25,total:20});assert.equal(drive(f,321).model.samples,3);
  f.session.DriverInfo.Drivers[0].UserID=1017;f.session.DriverInfo.Drivers[0].UserName='Other synthetic';
  const next=f.frame(321.5).model;
  assert.equal(next.samples,0);assert.equal(next.summary.perLap,null);assert.equal(next.advice,false);
});
test('Loopback actual native SDK→server→WS: exact lag/catch-up equality and true own finish', {timeout:25000}, async t=>{
  const {IRacingSdk}=require('../src/telemetry/irsdk'),{LmuSdk}=require('../src/telemetry/lmu'),{startServer}=require('../src/server/server'),WS=require('ws');
  const f=fixture();let physics=36,target=36,catchup=false,server,ws,latest,count=0;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  async function until(fn){const end=Date.now()+18000;while(Date.now()<end){if(fn())return;await wait(15);}throw new Error('timeout '+physics);}
  t.mock.method(IRacingSdk.prototype,'read',function(){
    this.ptr=true;if(physics<target)physics=Math.min(target,physics+1);
    const u=physics/80,p=u%1;
    return f.snap(physics,physics>=392?{SessionFlags:1,...(!catchup&&physics===392?{CarIdxLapDistPct:[.897,0]}:{})}:{});
  });
  t.mock.method(IRacingSdk.prototype,'close',function(){this.ptr=null});
  t.mock.method(LmuSdk.prototype,'read',function(){this.ptr=true;return{connected:false}});
  t.mock.method(LmuSdk.prototype,'close',function(){this.ptr=null});
  try{
    server=await startServer({port:0,demo:'off',game:'iracing',rateHz:240,debug:()=>{}});
    ws=new WS('ws://127.0.0.1:'+server.port+'/ws/fuel');ws.on('message',x=>{latest=JSON.parse(x.toString()).data;count++});
    await new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no)});
    target=38;await until(()=>latest?.active);target=392;
    await until(()=>physics===392&&latest?.finishState==='closing');closing(latest);
    const prior=modeled(latest),n=count;catchup=true;
    await until(()=>count>n);assert.deepEqual(modeled(latest),prior);
    target=400;await until(()=>physics===400&&latest?.finishState==='finished');
    assert.equal(latest.remLaps,0);assert.equal(latest.advice,false);assert.equal(server.health().fuel.errors,0);
  }finally{ws?.terminate();await wait(20);server?.close();}
});

test('Native signed and unsigned 32-bit flag representations with startGo are equivalent; real dirty/unknown bits stay dirty',()=>{
  const flags=0x80000004;
  const results=[4,flags,flags|0].map(bits=>{
    const f=fixture({start:25,total:20});
    return drive(f,321,36,()=>({SessionFlags:bits})).model;
  });
  for(const m of results){assert.equal(m.samples,3);close(m.perLap,4);assert.equal(m.observationKnown,true);assert.equal(m.advice,true);}
  for(const bits of [0x80004004,0x80004004|0]){
    const f=fixture({start:25,total:20}),m=drive(f,321,36,()=>({SessionFlags:bits})).model;
    assert.equal(m.observationKnown,true);assert.equal(m.samples,0);assert.equal(m.advice,false);
  }
  for(const bits of [undefined,null,NaN,0x100000000,-0x80000001,4.5]){
    const f=fixture({start:25,total:20}),m=drive(f,321,36,()=>({SessionFlags:bits})).model;
    assert.equal(m.observationKnown,false);assert.equal(m.samples,0);assert.equal(m.advice,false);
  }
});
