// F2a physical source-domain freshness and actual live control regressions.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {ObservationClock,SourceFreshness}=require('../src/model/timing-freshness');
const {buildDash}=require('../src/model/dash'),{buildFlags,F}=require('../src/model/flags'),{PitTracker}=require('../src/model/pitlimit');
const {buildReference,resample}=require('../src/model/training'),{buildBrakeZone,buildBrakeTrace,resetBrakeZone}=require('../src/model/brakezone');
const {LmuSdk}=require('../src/telemetry/lmu');
const {makeReceiver,makeWeatherHf,makeFieldHf}=require('./source-receiver-fixture.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let sid=919200;
function session(){const id=sid++;return{WeekendInfo:{SessionID:id,SubSessionID:id,TrackName:'qa_f2a',TrackConfigName:'East',TrackLength:'1 km',TrackPitSpeedLimit:'60 kph'},DriverInfo:{DriverCarIdx:0,DriverCarFuelMaxLtr:'25',DriverCarMaxFuelPct:'1',DriverCarRedLine:'8000',DriverCarSLFirstRPM:'6000',DriverCarSLShiftRPM:'7000',DriverCarSLLastRPM:'7800',Drivers:[{CarIdx:0,UserID:17,UserName:'Synthetic Own',CarNumber:'10',CarClassID:1,CarClassShortName:'GT3',CarPath:'qa_f2a_car',CarClassEstLapTime:20},{CarIdx:1,UserID:18,UserName:'Synthetic Rival',CarNumber:'11',CarClassID:1,CarClassShortName:'GT3',CarPath:'qa_f2a_car',CarClassEstLapTime:20}]},SessionInfo:{Sessions:[{SessionNum:0,SessionType:'Race',SessionTime:'unlimited'}]},SplitTimeInfo:{Sectors:[{SectorNum:0,SectorStartPct:0},{SectorNum:1,SectorStartPct:.4},{SectorNum:2,SectorStartPct:.7}]}};}
function iracing(s,t=20,tick=1000,vars={}){
  return{connected:true,source:'iracing',tick,sessionVersion:1,session:s,vars:{SessionNum:0,SessionState:4,SessionTime:t,SessionLapsTotal:20,SessionTimeRemain:-1,SessionTimeTotal:-1,PlayerCarIdx:0,CamCarIdx:0,IsOnTrack:true,IsReplayPlaying:false,IsInGarage:false,PlayerCarTowTime:0,PlayerCarMyIncidentCount:0,
    CarIdxTrackSurface:[3,3],CarIdxLapDistPct:[.2,.6],CarIdxLap:[2,2],CarIdxLapCompleted:[1,1],CarIdxOnPitRoad:[false,false],LapDistPct:.2,Lap:2,LapCompleted:1,PlayerTrackSurface:3,OnPitRoad:false,SessionFlags:4,
    CarIdxPosition:[2,1],CarIdxClassPosition:[2,1],CarIdxBestLapTime:[20,20],CarIdxLastLapTime:[20,20],LapCurrentLapTime:4,LapBestLapTime:20,Speed:50,RPM:6000,Gear:3,Throttle:.65,Brake:.4,Clutch:1,SteeringWheelAngle:.2,BrakeABSactive:true,EngineWarnings:0,CarLeftRight:1,FuelLevel:20,FuelLevelPct:.8,DisplayUnits:1,...vars}};
}
function close(a,b,tol=1e-6){assert.ok(Number.isFinite(a)&&Math.abs(a-b)<tol,String(a)+' vs '+b);}
test('Observation clock accepts only both advancing raw stamps, expires duplicates and mismatch, restarts on actual gap',()=>{
  const f=new ObservationClock();
  assert.equal(f.observe('a',[10,1],0).fresh,false);
  const a=f.observe('a',[11,1.1],50);assert.equal(a.fresh,true);assert.equal(a.isNew,true);
  for(const [stamp,wall] of [[[11,1.1],100],[[11,1.2],200],[[12,1.1],300]]){
    const b=f.observe('a',stamp,wall);assert.equal(b.isNew,false);assert.equal(b.frame.seq,a.frame.seq);assert.equal(b.frame.ageMs,wall-50);
  }
  assert.equal(f.observe('a',[11,2],1051).fresh,false);
  const c=f.observe('a',[13,2.1],1100);assert.equal(c.first,true);assert.equal(c.reset,true);
  assert.equal(f.observe('a',[14,2.2],1150).fresh,true);
  assert.equal(f.observe('a',[15,2.2],1200).isNew,false);
  assert.equal(f.observe('a',[16,5.1],1250).first,true); // source-time gap
  assert.equal(f.observe('b',[17,1],1300).first,true); // identity/rewind
});
test('Native own authority survives lagging/missing array p and camera; globals independent owner, contradictions reset only own',()=>{
  const f=new SourceFreshness(),s=session();
  let r=f.observe(iracing(s,20,1000,{CarIdxLapDistPct:[-1,.6],CamCarIdx:1}),0);
  assert.equal(r.own.first,true);
  r=f.observe(iracing(s,20.1,1001,{CarIdxLapDistPct:[-1,.6],CamCarIdx:1}),50);
  assert.equal(r.own.fresh,true);assert.equal(r.scoring.fresh,true);assert.equal(r.owner.carIdx,0);
  const seq=r.own.frame.seq;
  r=f.observe(iracing(s,20.1,1002,{CarIdxLapDistPct:[.19,.6],CamCarIdx:1}),100);
  assert.equal(r.own.frame.seq,seq);assert.equal(r.own.isNew,false);
  r=f.observe(iracing(s,20.1,1003,{LapDistPct:.3}),150);
  assert.equal(r.own.fresh,false);assert.equal(r.own.reason,'contradictory-own-scalar');
  assert.equal(r.scoring.fresh,true);
  r=f.observe(iracing(s,20.2,1004,{PlayerCarIdx:-1,CamCarIdx:1,IsOnTrack:false}),200);
  assert.equal(r.scoring.fresh,true);assert.equal(r.own.fresh,false);
  r=f.observe(iracing(s,20.3,1005,{PlayerCarTowTime:5}),250);assert.equal(r.own.fresh,false);
});
function lmuBuffers({sc=100,te=100,phase=5,ownId=400,teId=400,pct=.3,range=540,steer=.5,abs=1,limiter=0,realtime=1,garage=0,rpm=5647,speed=22,player=true}={}){
  const scoring=Buffer.alloc(560);scoring.write('QA LMU',0);scoring.writeInt32LE(10,64);scoring.writeDoubleLE(sc,68);scoring.writeDoubleLE(1000,76);scoring.writeInt32LE(10,84);scoring.writeDoubleLE(1000,88);scoring.writeInt32LE(2,104);scoring.writeUInt8(phase,108);scoring.writeUInt8(realtime,115);
  const ve=Buffer.alloc(584*2);
  for(let i=0;i<2;i++){
    const o=i*584;ve.writeInt32LE(i===0?ownId:401,o);ve.write('Synthetic '+i,o+4);ve.write('QA Team #'+(40+i),o+36);ve.writeInt16LE(1,o+100);ve.writeDoubleLE(i===0?pct*1000:480,o+104);ve.writeDoubleLE(20,o+144);ve.writeDoubleLE(20,o+168);
    ve.writeUInt8(i===0&&player?1:0,o+196);ve.writeUInt8(i+1,o+199);ve.write('GT3',o+200);ve.writeDoubleLE(20,o+472);if(i===0)ve.writeUInt8(garage,o+507);
  }
  const tel=Buffer.alloc(1888),head=Buffer.alloc(4);head[0]=1;head[1]=0;head[2]=1;
  tel.writeInt32LE(teId,0);tel.writeDoubleLE(te,12);tel.writeDoubleLE(te-5,24);tel.writeDoubleLE(speed,184);
  tel.writeInt32LE(1,352);tel.writeDoubleLE(rpm,356);tel.writeDoubleLE(.65,388);tel.writeDoubleLE(.4,396);tel.writeDoubleLE(steer,404);tel.writeDoubleLE(0,412);tel.writeDoubleLE(20,524);tel.writeDoubleLE(9000,532);tel.writeFloatLE(range,660);tel.writeUInt8(abs,746);tel.writeUInt8(limiter,748);
  return{scoring,ve,tel,head};
}
function lmuSource(sdk,opts){
  const b=lmuBuffers(opts);sdk.ptr=true;sdk.running=true;sdk.checkProcess=()=>{};
  sdk.copy=(off,len)=>{const src=off===1632?b.scoring:off===2192?b.ve:off===128464?b.head:off===128468?b.tel:null;assert.ok(src,'expected native offset '+off);assert.equal(src.length,len);return src;};
  return {...sdk.read(),source:'lmu'};
}
test('Actual LMU read: independent scoring/TE stamps, unique matching player ID, validated range and bytes',()=>{
  const sdk=new LmuSdk();
  const a=lmuSource(sdk,{sc:105.5,te:109.25,pct:NaN});
  assert.equal(a.connected,true);assert.deepEqual(a.sourceTiming,{scoringET:105.5,ownET:109.25,ownMatched:true,vehicleId:400,inRealtime:true,garage:false,phase:5});
  assert.equal(a.vars.CarIdxLapDistPct[0],-1);assert.equal(a.vars.IsOnTrack,true);close(a.vars.Speed,22);close(a.vars.SteeringWheelAngle,-2.356194490192345);
  const b=lmuSource(sdk,{sc:106,te:110,range:0,abs:2,limiter:255});
  assert.equal(b.vars.SteeringWheelAngle,null);assert.equal(b.vars.BrakeABSactive,null);assert.equal(b.vars.EngineWarnings,null);
  const c=lmuSource(sdk,{sc:107,te:111,teId:401,player:true});assert.equal(c.sourceTiming.ownMatched,false);assert.equal(c.sourceTiming.ownET,null);assert.equal(c.vars.RPM,undefined);
});
test('LMU source domains advance independently and joint consumes both latest accepted seq, oldest actual age',()=>{
  const sdk=new LmuSdk(),f=new SourceFreshness();
  const obs=(sc,te,wall,extra={})=>f.observe(lmuSource(sdk,{sc,te,...extra}),wall);
  const first=obs(100,200,0);assert.equal(first.scoring.first,true);assert.equal(first.own.first,true);assert.equal(first.joint.first,true);
  const a=obs(100.1,200.1,50);assert.equal(a.scoring.fresh,true);assert.equal(a.own.fresh,true);assert.equal(a.joint.fresh,true);
  let b=obs(100.1,200.2,100);assert.equal(b.scoring.isNew,false);assert.equal(b.own.isNew,true);assert.equal(b.joint.isNew,false);assert.equal(b.joint.frame.seq,a.joint.frame.seq);
  b=obs(100.2,200.2,300);assert.equal(b.scoring.isNew,true);assert.equal(b.own.isNew,false);assert.equal(b.joint.isNew,true);assert.equal(b.joint.frame.ageMs,200);
  b=obs(100.2,201,1400);assert.equal(b.scoring.fresh,false);assert.equal(b.joint.fresh,false); // wall gap reanchor own
  b=obs(100.2,201.1,1450);assert.equal(b.own.fresh,true);assert.equal(b.scoring.fresh,false);assert.equal(b.joint.fresh,false);
  const g=new SourceFreshness();let x=g.observe(lmuSource(sdk,{sc:110,te:210,teId:401}),0);assert.equal(x.own.fresh,false);
  x=g.observe(lmuSource(sdk,{sc:110.2,te:211,teId:401,phase:6}),100);assert.equal(x.scoring.fresh,true);assert.equal(x.own.fresh,false);assert.equal(x.joint.fresh,false);
  assert.equal(g.observe(lmuSource(sdk,{sc:111,te:212,realtime:0}),200).scoring.fresh,false);
});
test('Dash rejects impossible domain values without hiding genuine zero, reverse, signed limiter and unknown ABS',()=>{
  const a=buildDash({vars:{Gear:-1,Speed:0,RPM:0,Throttle:0,Brake:1,Clutch:1,SteeringWheelAngle:0,BrakeABSactive:0,EngineWarnings:0x80000010|0,ShiftIndicatorPct:0}});
  assert.equal(a.gear,-1);assert.equal(a.speed,0);assert.equal(a.rpm,0);assert.equal(a.throttle,0);assert.equal(a.brake,1);assert.equal(a.clutch,0);assert.equal(a.steer,0);assert.equal(a.abs,false);assert.equal(a.pitLimiter,true);
  const b=buildDash({vars:{Gear:-2,Speed:-1,RPM:-5,Throttle:1.5,Brake:-.1,Clutch:NaN,SteeringWheelAngle:Infinity,BrakeABSactive:2,EngineWarnings:NaN,ShiftIndicatorPct:4}});
  for(const k of ['gear','speed','rpm','throttle','brake','clutch','steer','abs','pitLimiter','shiftPct'])assert.equal(b[k],null,k);
  assert.equal(buildDash({vars:{}}).abs,null);
});
test('DigiFlag native crossed halfway is neither yellow nor caution; real flags and signed bits retain priority',()=>{
  for(const [bits,flag] of [[F.crossed,null],[F.crossed|F.green,'green'],[F.crossed|F.yellow,'yellow'],[F.yellowWaving,'yellow'],[F.randomWaving,null],[F.green|F.red,'red'],[F.checkered|F.white,'checkered'],[0x80000004|0,'green'],[0,null]])assert.equal(buildFlags({vars:{SessionFlags:bits}}).flag,flag);
  assert.equal(buildFlags({vars:{SessionFlags:null}}).available,false);
  assert.equal(buildFlags({vars:{SessionFlags:2.5}}).available,false);
});
const route=(t=0,p=.1,pit=true,vars={},extra={})=>({source:'iracing',fuelSessionKey:'route',kind:'race',trackLength:'1 km',trackIdentity:{source:'iracing',trackId:'qa_f2a',trackConfig:'East',known:true},pitSpeedLimit:'60 kph',ref:{carIdx:0,carId:'qa_f2a_car',userId:17,inWorld:true},vars:{PlayerCarIdx:0,IsOnTrack:true,IsInGarage:false,IsReplayPlaying:false,PlayerCarTowTime:0,Lap:1,LapCompleted:0,LapDistPct:p,PlayerTrackSurface:pit?2:3,OnPitRoad:pit,CarIdxOnPitRoad:[!pit],CarIdxTrackSurface:[pit?3:2],Gear:2,Speed:18,EngineWarnings:16,SessionTime:t,...vars},...extra});
test('Pit current true scalar dominates contradictory stock, actual continuous own release only creates GO',()=>{
  const p=new PitTracker(),a=p.tick(route(0,.1,true),0);
  assert.equal(a.mode,'limit');close(a.overSpeed,4.8);assert.equal(a.limiter,true);
  const b=p.tick(route(.1,.101,false),100);assert.equal(b.mode,'exit');assert.equal(b.sinceExit,0);
  assert.equal(p.tick(route(.1,.101,false),500).sinceExit,0);
  const c=p.tick(route(.2,.102,false),200);assert.equal(c.mode,'exit');close(c.sinceExit,100);
  assert.equal(p.tick(route(.3,.103,false),1301).mode,'hidden');
  const q=new PitTracker();assert.equal(q.tick(route(1,.1,true,{Speed:undefined,EngineWarnings:undefined}),10).limiter,null);
});
test('Pit missing flags/scalar pit true/tow/garage/replay/reverse/stall/teleport/identity/gap never fabricate exit',()=>{
  const cases=[
    route(.1,.101,false,{OnPitRoad:undefined,CarIdxOnPitRoad:[undefined]}),
    route(.1,.101,false,{OnPitRoad:true,CarIdxOnPitRoad:[false]}),
    route(.1,.101,false,{PlayerCarTowTime:5}),route(.1,.101,false,{IsInGarage:true}),route(.1,.101,false,{IsReplayPlaying:true}),
    route(.1,.099,false,{Gear:-1}),route(.1,.101,false,{PlayerTrackSurface:1}),
    route(.1,.4,false),route(.1,.101,false,{},{fuelSessionKey:'other'}),
    route(3,.101,false),route(.1,.1,false),route(.1,.101,false,{LapDistPct:undefined})
  ];
  for(const b of cases){const p=new PitTracker();p.tick(route(),0);assert.notEqual(p.tick(b,100).mode,'exit',JSON.stringify(b.vars));}
  const p=new PitTracker();p.tick(route(0,.1,true,{PlayerTrackSurface:1}),0);assert.notEqual(p.tick(route(.1,.101,false),100).mode,'exit');
});
function trainingRef(){const d=Array.from({length:1000},(_,i)=>i);
  return buildReference({n:d.length,dist:d,t:d.map(x=>x/50),speed:d.map(()=>50),brk:d.map(x=>x>=200&&x<240?.8:0),thr:d.map(()=>.6),steer:d.map(()=>0),meta:{source:'iracing',trackId:'qa_f2a',trackConfig:'East',carId:'qa_f2a_car',trackLength:1000},lap:{time:20}},1000);
}
function trainingAt(d,t=d/50,vars={}){
  const r=route(t,d/1000,false,{Speed:50,Brake:d>=200&&d<240?.8:0,Throttle:.6,SteeringWheelAngle:0,CarIdxLapDistPct:[-1,.6],...vars});
  r.cars=[r.ref,{carIdx:1,carId:'other',inWorld:true}];r.ref=r.cars[1];r.vars.CamCarIdx=1;return r;
}
test('Training uses real own scalar phase even with invalid/lagging stock and wrong general reference; unavailable route suppresses coaching',()=>{
  const ref=trainingRef();resetBrakeZone();let m;
  for(let d=0;d<=301;d++){const r=trainingAt(d,d/50,{CarIdxLapDistPct:[Math.max(0,d-30)/1000,.6]});m=buildBrakeZone(r,ref);buildBrakeTrace(r,ref);}
  assert.equal(m.active,true);close(m.dist,301);close(m.last.startDelta,0);
  for(const vars of [{OnPitRoad:true,CarIdxOnPitRoad:[false,false]},{PlayerCarTowTime:5,IsInGarage:true},{IsReplayPlaying:true},{PlayerTrackSurface:undefined}]){
    resetBrakeZone();const r=trainingAt(301,6.02,vars);assert.equal(buildBrakeZone(r,ref).active,false);assert.equal(buildBrakeTrace(r,ref).active,false);
  }
});
test('Training live and offline reject impossible 500m/s and smaller speed-incompatible jumps; actual high-speed segments interpolate',()=>{
  const ref=trainingRef();
  for(const d of [10,50]){
    resetBrakeZone();buildBrakeTrace(trainingAt(200,0,{Speed:5}),ref);
    const m=buildBrakeTrace(trainingAt(200+d,.1,{Speed:5}),ref);
    assert.ok(m.myBrk.filter(Number.isFinite).length<=1);
    const lap={n:2,dist:[200,200+d],t:[0,.1],speed:[5,5],brk:[.8,.8]};
    const grid=resample(lap,1000);assert.ok(Array.from(grid.brk.slice(201,200+d)).every(x=>!Number.isFinite(x)));
  }
  resetBrakeZone();buildBrakeTrace(trainingAt(200,0,{Speed:100}),ref);
  const ok=buildBrakeTrace(trainingAt(210,.1,{Speed:100}),ref);
  assert.ok(ok.myBrk.filter(Number.isFinite).length>=5);
  const grid=resample({n:2,dist:[200,210],t:[0,.1],speed:[100,100],brk:[.8,.8]},1000);
  assert.ok(Array.from(grid.brk.slice(201,210)).every(Number.isFinite));
});
test('ABS latch genuine pulse/hold/zero/unknown, configuration paint never rearms; expired true pulse is unknown',()=>{
  const code=fs.readFileSync(path.join(__dirname,'../overlays/common/pedals.js'),'utf8').replace('export function','function')+'\nabsLatch';
  let now=0;const latch=vm.runInNewContext(code,{performance:{now:()=>now}})(300);
  latch.ingest({abs:true,brake:.5},0);assert.equal(latch.isOn(),true);
  now=60;latch.ingest({abs:false,brake:.5},60);assert.equal(latch.isOn(),true);
  now=299;latch.setHold(300);assert.equal(latch.isOn(),true);now=301;assert.equal(latch.isOn(),false);assert.equal(latch.isKnown(),true);
  now=400;latch.ingest({abs:true,brake:.5},400);now=701;assert.equal(latch.isOn(),false);assert.equal(latch.isKnown(),false);
  latch.ingest({abs:true,brake:0},701);assert.equal(latch.isOn(),false);assert.equal(latch.isKnown(),true);
  latch.ingest({abs:null,brake:.5},702);assert.equal(latch.isKnown(),false);
});
test('Actual shared receiver ignores duplicate and out-of-order frame, no refresh by paint, newer age corrects expiry',()=>{
  let t=0,ingest=0,clears=0;
  const r=makeReceiver(()=>t)((m)=>m?ingest++:clears++);
  const a={data:{active:true,abs:true},frame:{generation:1,seq:1,ageMs:0}};r.push(a);
  t=500;r.push(a);assert.equal(ingest,1);
  t=800;r.push({...a,frame:{...a.frame,ageMs:850}});t=951;r.expire();assert.equal(clears,1);
  r.push(a);assert.equal(ingest,1);
  r.push({...a,frame:{generation:1,seq:2,ageMs:0}});assert.equal(ingest,2);
  r.push(a);assert.equal(ingest,2);r.push({data:null});assert.equal(clears,2);
  const events=[];const rr=makeReceiver()((m,f,status)=>events.push(m===null?status.reason:f.generation+':'+f.seq),{now:()=>t});
  rr.push(a);rr.push({...a,frame:{generation:2,seq:1,ageMs:0}});rr.push(a);assert.deepEqual(events,['1:1','generation-change','2:1']);
});
async function openChannels(server,names){
  const WS=require('ws'),clients=[],latest={},counts={},history={};
  for(const ch of names){const ws=new WS('ws://127.0.0.1:'+server.port+'/ws/'+ch);clients.push(ws);counts[ch]=0;history[ch]=[];
    ws.on('message',x=>{const m=JSON.parse(x.toString());latest[ch]=m;counts[ch]++;history[ch].push(m);});
    await new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no)});
  }
  return{clients,latest,counts,history};
}
async function until(fn,label,ms=5000){const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await delay(15);}throw Error('timeout '+label);}
test('Actual iRacing SDK→server live channels: own scalar with absent scoring progress, dual clock freeze, no player global, no stale hold',{timeout:15000},async t=>{
  const {IRacingSdk}=require('../src/telemetry/irsdk'),{startServer}=require('../src/server/server');const s=session();
  let snapshot=iracing(s,20,1000,{CarIdxLapDistPct:[-1,.6],CamCarIdx:1}),mode='fixed',server,opened;
  t.mock.method(IRacingSdk.prototype,'read',function(){
    this.ptr=true;if(!snapshot)return {connected:false};
    if(mode==='tickFrozen')snapshot={...snapshot,vars:{...snapshot.vars,SessionTime:snapshot.vars.SessionTime+.05}};
    if(mode==='timeFrozen')snapshot={...snapshot,tick:snapshot.tick+1};
    return snapshot;
  });
  t.mock.method(IRacingSdk.prototype,'close',function(){this.ptr=null;});
  t.mock.method(LmuSdk.prototype,'read',function(){this.ptr=true;return{connected:false};});
  t.mock.method(LmuSdk.prototype,'close',function(){this.ptr=null;});
  const names=['dash','fuel','sectors','laps','brakezone','braketrace','pitlimit','digiflag','rejoin','traffic','radar','radarbars','relative'];
  const advance=(dt=.1,patch={})=>snapshot={...snapshot,tick:snapshot.tick+1,vars:{...snapshot.vars,SessionTime:snapshot.vars.SessionTime+dt,...patch}};
  try{
    server=await startServer({port:0,demo:'off',game:'iracing',rateHz:30,debug:()=>{},trainingRef:trainingRef()});
    opened=await openChannels(server,names);const {latest}=opened;await delay(100);
    advance();await until(()=>latest.dash?.data?.active&&latest.laps?.data?.active&&latest.sectors?.data?.active&&latest.fuel?.data?.active&&latest.brakezone?.data?.active,'own scalar native despite array−1');
    close(latest.brakezone.data.dist,200);assert.equal(latest.dash.data.rpm,6000);assert.equal(latest.dash.data.abs,true);
    const oldSeq=latest.dash.frame.seq;advance();await until(()=>latest.dash?.frame?.seq>oldSeq,'fresh equal-valued frame');
    const freshSeq=latest.dash.frame.seq;mode='tickFrozen';await delay(300);assert.equal(latest.dash.frame.seq,freshSeq);
    await until(()=>['dash','fuel','sectors','laps','brakezone','braketrace','pitlimit','digiflag','rejoin','traffic','radar','radarbars'].every(ch=>latest[ch]?.data?.stale===true),'frozen tick stale');
    assert.equal(latest.relative.data.info?.fuel??null,null);assert.equal(latest.relative.data.stale,true);
    mode='fixed';advance();await delay(60);advance();await until(()=>latest.dash?.data?.active,'recover both clocks');
    mode='timeFrozen';await delay(1100);await until(()=>latest.dash.data?.stale===true,'frozen time stale');
    mode='fixed';advance(.1,{PlayerCarIdx:-1,CamCarIdx:1,IsOnTrack:false,SessionFlags:F.crossed|F.green});await delay(60);advance();
    await until(()=>latest.digiflag?.data?.flag==='green'&&latest.dash?.data?.stale===true,'scoring global flag independent own');
    snapshot=null;await until(()=>latest.digiflag?.data?.stale===true,'disconnect immediate stale global');
    assert.equal(server.health().dash.errors,0);assert.equal(server.health().fuel.errors,0);
  }finally{for(const ws of opened?.clients||[])ws.terminate();await delay(20);server?.close();}
});
test('Actual native LMU SDK read→server: matched own instrument without scoring p; independent SC/TE mismatch and direct Pit unsupported',{timeout:15000},async t=>{
  const {IRacingSdk}=require('../src/telemetry/irsdk'),{startServer}=require('../src/server/server');let opts={sc:100,te:100,pct:NaN,phase:6,range:0},mode='fixed',server,opened,buff;
  t.mock.method(IRacingSdk.prototype,'read',function(){this.ptr=true;return {connected:false};});t.mock.method(IRacingSdk.prototype,'close',function(){this.ptr=null;});
  const original=LmuSdk.prototype.read;
  t.mock.method(LmuSdk.prototype,'checkProcess',function(){this.running=true;});
  t.mock.method(LmuSdk.prototype,'open',function(){this.ptr=true;this.running=true;return true;});
  t.mock.method(LmuSdk.prototype,'close',function(){this.ptr=null;});
  t.mock.method(LmuSdk.prototype,'copy',function(off,len){const b=off===1632?buff.scoring:off===2192?buff.ve:off===128464?buff.head:off===128468?buff.tel:null;assert.ok(b);assert.equal(b.length,len);return b;});
  t.mock.method(LmuSdk.prototype,'read',function(){
    if(mode==='onlyScore')opts={...opts,sc:opts.sc+.05};
    if(mode==='onlyOwn')opts={...opts,te:opts.te+.05};
    buff=lmuBuffers(opts);return original.call(this);
  });
  try{
    server=await startServer({port:0,demo:'off',game:'lmu',rateHz:30,debug:()=>{}});
    opened=await openChannels(server,['dash','digiflag','pitlimit','traffic','rejoin','fuel']);
    const {latest}=opened;await delay(100);opts={...opts,sc:100.1,te:100.1};
    await until(()=>latest.dash?.data?.active&&latest.digiflag?.data?.flag==='safety','LMU actual matched own without scoring p');
    close(latest.dash.data.speed,22);assert.equal(latest.dash.data.rpm,5647);assert.equal(latest.dash.data.steer,null);assert.equal(latest.pitlimit.data.active,false);
    const seq=latest.dash.frame.seq;mode='onlyScore';await delay(250);assert.equal(latest.dash.frame.seq,seq);
    await until(()=>latest.dash?.data?.stale===true&&latest.digiflag?.data?.flag==='safety','scoring fresh only');
    assert.equal(latest.pitlimit.data.active,false);
    mode='fixed';opts={...opts,sc:opts.sc+.1,te:opts.te+.1};await delay(60);opts={...opts,sc:opts.sc+.1,te:opts.te+.1};
    await until(()=>latest.dash?.data?.active,'LMU recover own');
    mode='onlyOwn';await until(()=>latest.digiflag?.data?.stale===true&&latest.dash?.data?.active&&latest.dash?.data?.fieldAvailable===false,'own fresh only');
    assert.equal(latest.dash.data.classPos,null);assert.equal(latest.dash.data.info,null);assert.equal(latest.pitlimit.data.active,false);assert.equal(latest.rejoin.data.stale,true);assert.equal(latest.traffic.data.stale,true);
    mode='fixed';opts={...opts,te:opts.te+.1,sc:opts.sc+.1,teId:401,phase:7};await delay(60);opts={...opts,sc:opts.sc+.1,te:opts.te+.1};
    await until(()=>latest.dash?.data?.stale===true&&latest.digiflag?.data?.flag==='red','wrong id own invalid global red');
    assert.equal(server.health().dash.errors,0);
  }finally{for(const ws of opened?.clients||[])ws.terminate();await delay(20);server?.close();}
});

// Execute the actual Dash module's receiver, configuration, graph state and ABS
// latch with a minimal DOM. Native Electron geometry is tested separately.
test('Actual Dash renderer ingests graph and ABS once per source frame, settings/resize are paint only, generation resets',()=>{
  let clock=0,send,settings,resize,designChange,design='classic',hidden=true,scale=1;
  const foot={info:null};const root={innerHTML:'',get offsetWidth(){return hidden?0:Math.round(620*scale)},get offsetHeight(){return hidden?0:Math.round(130*scale)},getBoundingClientRect(){const width=hidden?0:620*scale,height=hidden?0:130*scale;return{left:0,top:0,width,height,right:width,bottom:height}},isConnected:true,style:{setProperty(){},removeProperty(){}},classList:{add(k){if(k==='hidden')hidden=true},remove(k){if(k==='hidden')hidden=false},contains(k){return k==='hidden'&&hidden}},querySelector(sel){return sel==='[data-foot]'?foot:null},querySelectorAll(){return[]}};
  const code=fs.readFileSync(path.join(__dirname,'../overlays/dash/dash.js'),'utf8').replace(/^import .*;$/gm,'');
  const ctx=vm.createContext({document:{getElementById:()=>root,documentElement:{style:{setProperty(k,v){if(k==='--scale')scale=Number(v)}}}},window:{innerWidth:620,innerHeight:130,addEventListener:(k,fn)=>{if(k==='resize')resize=fn}},performance:{now:()=>clock},setInterval:()=>0,setupPage(){},getFixedScale:()=>1,getDesign:()=>design,onDesignChange:fn=>{designChange=fn},onScaleChange(){},onDashChange:fn=>{settings=fn},cssVar:(_,v)=>v,initHf:()=>({ids:()=>[]}),fitBar(){},renderBar(el,ids,info){el.info=info;},connect:(ch,fn)=>{assert.equal(ch,'dash');send=fn},timingReceiver:makeReceiver(()=>clock),createFieldHf:makeFieldHf(()=>clock)});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../overlays/common/pedals.js'),'utf8').replace('export function','function')+'\n'+code,ctx);
  const data={active:true,available:true,gear:3,speed:30,rpm:5000,brake:.6,throttle:.4,clutch:0,steer:.1,abs:true,fieldAvailable:true};
  const packet=(generation,seq,patch={})=>({data:{...data,info:{weatherFresh:true,trackTemp:38.2},weather:{weatherFresh:true,trackTemp:38.2},weatherFrame:{generation,seq,ageMs:0},fieldFrame:{generation,seq,ageMs:0},...patch},frame:{generation,seq,ageMs:0}});
  const state=()=>vm.runInContext('({n:samples.length,abs:absHeld.isOn(),known:absHeld.isKnown(),last:lastGear})',ctx);
  assert.equal(typeof designChange,'function');
  const a=packet(1,1);send(a);assert.equal(hidden,false);assert.equal(state().n,1);assert.equal(state().abs,true);assert.equal(foot.info.trackTemp,38.2);
  clock=200;send(a);settings({'blocks.graph':true});resize();assert.equal(state().n,1);assert.equal(state().abs,true);
  clock=450;send(a);settings({'blocks.graph':true});resize();assert.equal(state().n,1);assert.equal(state().abs,false);assert.equal(state().known,false);
  design='redesign';designChange(design);assert.equal(state().n,1);assert.equal(state().abs,false);assert.equal(state().known,false);
  design='classic';designChange(design);assert.equal(state().n,1);assert.equal(state().abs,false);
  send(packet(1,2));assert.equal(state().n,2);assert.equal(state().abs,true); // identical values but genuine new frame
  clock=470;send(packet(2,1,{abs:false}));assert.equal(state().n,1);assert.equal(state().abs,false);assert.equal(state().known,true);
  send(packet(1,3));assert.equal(state().n,1); // old identity
  clock=1500;vm.runInContext('receiver.expire()',ctx);assert.equal(state().n,0);assert.equal(hidden,true);assert.equal(foot.info,null);
});
