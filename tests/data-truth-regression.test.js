const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
// Persistent QA for data provenance regressions reproduced in immutable 0.17.8.
// All inputs are synthetic, local only. SDK readers are stubbed; no game/profile/Steam access.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const net = require('node:net');
const WS = require('ws');
const { decodeSessionBytes, parseSessionInfo } = require('../src/telemetry/sessionInfo');
const { IRacingSdk } = require('../src/telemetry/irsdk');
const { LmuSdk } = require('../src/telemetry/lmu');
const { readIbtInfo } = require('../src/telemetry/files/ibt');
const { buildRaceState, trackPits, trackTiming } = require('../src/model/race');
const { buildRejoin } = require('../src/model/rejoin');
let nextId=861000;

const expectedUtf8={driver:'Жан "QA" Пилот',track:'車路: Тест',number:'007',team:"Équipe d'essai"};
function fields(s) {
  const d=s?.DriverInfo?.Drivers?.[0];
  return {driver:d?.UserName,track:s?.WeekendInfo?.TrackDisplayName,number:d?.CarNumber,team:d?.TeamName};
}
const utf8Yaml='WeekendInfo:\n  TrackDisplayName: '+JSON.stringify(expectedUtf8.track)+'\nDriverInfo:\n  DriverCarIdx: 0\n  Drivers:\n  - CarIdx: 0\n    UserName: '+JSON.stringify(expectedUtf8.driver)+'\n    CarNumber: "007"\n    TeamName: \'Équipe d\'\'essai\'\n';
const legacyYaml="WeekendInfo:\n  TrackDisplayName: QA: Track\nDriverInfo:\n  DriverCarIdx: 0\n  Drivers:\n  - CarIdx: 0\n    UserName: José O'Brien\n    CarNumber: 007\n    TeamName: QA Team\n";
const expectedLegacy={driver:"José O'Brien",track:'QA: Track',number:'007',team:'QA Team'};
const nul=(s,encoding='utf8')=>Buffer.concat([Buffer.from(s,encoding),Buffer.from([0]),Buffer.from('ignored: trailing bytes')]);

test('UTF-8 SDK YAML preserves escaped quotes, Unicode, quoted apostrophe, leading zeros and NUL padding',()=>{
  assert.deepEqual(fields(parseSessionInfo(decodeSessionBytes(nul(utf8Yaml)))),expectedUtf8);
});
test('Legacy non-UTF8 names, unquoted colons and leading-zero numbers remain strings',()=>{
  assert.deepEqual(fields(parseSessionInfo(decodeSessionBytes(nul(legacyYaml,'latin1')))),expectedLegacy);
  assert.equal(decodeSessionBytes(Buffer.from([0x80,0])),'€','Windows-1252 fallback, not a replacement character');
});
function mockLiveReader(bytes){
  const sdk=new IRacingSdk();
  sdk.ptr={}; sdk.vars=new Map();
  sdk.readVarHeaders=()=>{};
  sdk.readHeader=()=>({status:1,sessionInfoUpdate:1,sessionInfoOffset:100,sessionInfoLen:bytes.length,bufLen:4,bufs:[{tickCount:1,bufOffset:10000}]});
  sdk.copy=offset=>offset===100?bytes:Buffer.alloc(4);
  return sdk.read([]);  // real adapter decoding path; no shared-memory open/copy/close
}
function writeSyntheticIbt(file,bytes){
  const head=Buffer.alloc(144),desc=Buffer.alloc(144),metaOffset=288,bufOffset=metaOffset+bytes.length;
  head.writeInt32LE(2,0);head.writeInt32LE(60,8);head.writeInt32LE(bytes.length,16);head.writeInt32LE(metaOffset,20);
  head.writeInt32LE(1,24);head.writeInt32LE(144,28);head.writeInt32LE(4,36);head.writeInt32LE(bufOffset,52);head.writeInt32LE(2,140);
  desc.writeInt32LE(2,0);desc.writeInt32LE(0,4);desc.writeInt32LE(1,8);desc.write('Lap',16,'ascii');
  fs.writeFileSync(file,Buffer.concat([head,desc,bytes,Buffer.alloc(8)]));
}
test('Actual live reader and IBT read path decode identical modern and legacy metadata',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'overlap-data-truth-qa-'));
  const files=[];
  t.after(()=>{for(const f of files)fs.unlinkSync(f);fs.rmdirSync(dir);});
  for(const [name,bytes,expected] of [['utf8',nul(utf8Yaml),expectedUtf8],['legacy',nul(legacyYaml,'latin1'),expectedLegacy]]){
    const live=mockLiveReader(bytes);
    assert.equal(live.connected,true);
    const file=path.join(dir,name+'.ibt');writeSyntheticIbt(file,bytes);files.push(file);
    const ibt=readIbtInfo(file);
    assert.deepEqual(fields(live.session),expected,'live '+name);
    assert.deepEqual(fields(ibt.session),expected,'IBT '+name);
  }
});

function snapFor(source='iracing',count=2){
  const id=nextId++;
  const session={WeekendInfo:{SessionID:id,SubSessionID:id,TrackName:'QA',TrackConfigName:'GP',TrackLength:'4 km'},DriverInfo:{DriverCarIdx:0,DriverCarFuelMaxLtr:'60',DriverCarMaxFuelPct:'1.0',Drivers:Array.from({length:count},(_,CarIdx)=>({CarIdx,UserName:'QA'+CarIdx,CarNumber:String(CarIdx+10),CarClassID:1,CarClassShortName:'GT3',CarClassEstLapTime:90,CarScreenName:'QA GT3',CarID:7}))},SessionInfo:{Sessions:[{SessionNum:0,SessionType:'Race',SessionTime:'1800 sec'}]},SplitTimeInfo:{Sectors:[{SectorStartPct:0},{SectorStartPct:.33},{SectorStartPct:.66}]}};
  const a=v=>Array(count).fill(v);
  return {source,connected:true,tick:600,sessionVersion:1,session,vars:{PlayerCarIdx:0,CamCarIdx:0,SessionNum:0,SessionState:4,SessionTime:10,SessionTimeRemain:1700,SessionTimeTotal:1800,SessionLapsTotal:20,IsOnTrack:true,Speed:0,CarIdxTrackSurface:a(3),CarIdxLapDistPct:a(.5),CarIdxOnPitRoad:a(false),CarIdxLap:a(2),CarIdxLapCompleted:a(1),CarIdxPosition:Array.from({length:count},(_,i)=>i+1),CarIdxClassPosition:Array.from({length:count},(_,i)=>i+1),CarLeftRight:1,FuelLevel:20,SessionFlags:4}};
}
function pitFrame(){
  const snap=snapFor();
  const car={carIdx:1,name:'QA pit',number:'7',classId:1,carId:5,lap:4,inWorld:true,onPitRoad:false,pitKnown:true};
  return (time,inWorld,on,extra={},visible=true)=>{
    snap.vars.SessionTime=time;Object.assign(car,{inWorld,onPitRoad:on,pitKnown:true,...extra});
    trackPits(snap,visible?[car]:[]);
    return {last:car.lastPit,stops:car.pitStops};
  };
}

test('Pit timing rejects disappearance mid-stop instead of reporting imaginary eight seconds',()=>{
  const step=pitFrame();
  step(0,true,false);step(1,true,false);step(2,true,true);step(3,false,true);
  for(let t=4;t<10;t++)step(t,false,true);
  assert.deepEqual(step(10,false,false),{last:null,stops:0});
  assert.deepEqual(step(11,true,false),{last:null,stops:0});
});
test('Pit timing records one real eight-second entry/exit observed continuously, not duplicate ticks',()=>{
  const step=pitFrame();
  step(0,true,false);step(1,true,false);
  for(let t=2;t<10;t++)step(t,true,true);
  const result=step(10,true,false);
  assert.deepEqual(result,{last:{lap:4,time:8},stops:1});
  assert.deepEqual(step(10,true,false),result);
  assert.deepEqual(step(11,true,false),result);
});
test('Pit timing cannot count a joined-in-pits, missing sensor, roster removal or rewind segment',()=>{
  const late=pitFrame();late(0,true,true);late(1,true,true);late(2,true,true);assert.equal(late(3,true,false).stops,0);
  const unknown=pitFrame();unknown(0,true,false);unknown(1,true,true);unknown(2,true,true,{pitKnown:false});unknown(3,true,true);assert.equal(unknown(4,true,false).stops,0);
  const vanished=pitFrame();vanished(0,true,false);vanished(1,true,true);vanished(2,false,true,{},false);vanished(3,true,true);assert.equal(vanished(4,true,false).stops,0);
  const rewind=pitFrame();rewind(10,true,false);rewind(11,true,true);rewind(12,true,true);rewind(3,true,true);rewind(4,true,true);assert.equal(rewind(5,true,false).stops,0);
  const gap=pitFrame();gap(0,true,false);gap(1,true,true);assert.equal(gap(10,true,false).stops,0);
});

function timingSession(){
  const snap=snapFor();
  const car={carIdx:1,name:'QA equal laps',number:'1',classId:1,inWorld:true,onPitRoad:false,lap:1,lapCompleted:0,lapDistPct:0,lastLap:null};
  const sectors=snap.session.SplitTimeInfo.Sectors;
  return (t,{inWorld=true,lap=null,completed=null,pct=null,lastLap=null,hasLast=t>=90}={})=>{
    snap.vars.SessionTime=t;
    Object.assign(car,{inWorld,lap:lap??Math.floor(t/90)+1,lapCompleted:completed??Math.floor(t/90),lapDistPct:pct??t%90/90,lastLap:hasLast?(lastLap??90):null});
    trackTiming(snap,[car],sectors);
    return car.timing;
  };
}
test('Three exactly equal 90.000 official lap times retain distinct lap identities after observed crossings',()=>{
  const step=timingSession();let s;
  for(let tick=0;tick<=2710;tick++){s=step(tick/10);}
  assert.deepEqual([...s.laps],[[1,90],[2,90],[3,90]]);
  assert.equal(s.pend,null);
});
test('Equal last-lap scalar is not copied into an unobserved crossing after telemetry disappears',()=>{
  const step=timingSession();let s;
  for(let tick=0;tick<=1300;tick++)s=step(tick/10);
  for(let tick=1301;tick<1700;tick++)step(tick/10,{inWorld:false,pct:-1}); // continuous source, absent vehicle
  for(let tick=1700;tick<=1860;tick++)s=step(tick/10);
  assert.equal(s.laps.get(1),90);
  assert.equal(s.laps.has(2),false,'unchanged official scalar without measured full-lap corroboration');
});

test('Raw on-track rival with missing progress is uncertainty, not an empty-track Rejoin',()=>{
  for(const source of ['iracing','lmu']){
    const snap=snapFor(source);snap.vars.CarIdxLapDistPct=[.5,-1];snap.vars.CarIdxTrackSurface=[3,3];
    const race=buildRaceState(snap);
    assert.equal(race.cars[1].inWorld,false);
    assert.equal(race.cars[1].trackSurface,3);
    const result=buildRejoin(race);
    assert.equal(result.active,true);assert.equal(result.uncertain,true);assert.equal(result.close,false);assert.deepEqual(result.cars,[]);
  }
});
test('Known absent/stall/pit-road rival does not manufacture unknown on-track warnings',()=>{
  for(const [surface,pit] of [[-1,false],[1,false],[2,true]]){
    const snap=snapFor();snap.vars.CarIdxLapDistPct=[.5,-1];snap.vars.CarIdxTrackSurface=[3,surface];snap.vars.CarIdxOnPitRoad=[false,pit];
    const result=buildRejoin(buildRaceState(snap));assert.equal(result.uncertain,false,'surface '+surface);assert.deepEqual(result.cars,[]);
  }
});
test('Unknown on-track car does not conceal a known imminent Rejoin threat',()=>{
  const snap=snapFor('iracing',3);snap.vars.CarIdxLapDistPct=[.5,-1,.49];
  const r=buildRaceState(snap);r.cars.find(c=>c.carIdx===2).trackSpeed=25;
  const m=buildRejoin(r);
  assert.equal(m.uncertain,true);assert.equal(m.cars.length,1);assert.ok(Math.abs(m.cars[0].time-1.6)<.001);
});

function rendererHarness(){
  let deliver,watch,now=0;const packet=packets();
  const root={className:'rj hidden',innerHTML:'',style:{setProperty(){}},offsetWidth:300,offsetHeight:170};
  root.classList={add(x){root.className=[...new Set(root.className.split(/\s+/).concat(x))].join(' ')},remove(x){root.className=root.className.split(/\s+/).filter(v=>v!==x).join(' ')}};
  const src=fs.readFileSync(path.join(__dirname,'../overlays/rejoin/rejoin.js'),'utf8').replace(/^import .*$/gm,'');
  const ctx=vm.createContext({getDesign:()=>'classic',onDesignChange(){},timingReceiver:makeReceiver(()=>now),setupPage:()=>new URLSearchParams(),document:{getElementById:()=>root},window:{innerWidth:320,innerHeight:170,addEventListener(){}},onRejoinChange(){},connect(ch,fn){assert.equal(ch,'rejoin');deliver=fn},clearTimeout(){},setTimeout(){return 1},setInterval(fn){watch=fn;return 1},performance:{now:()=>now}});
  vm.runInContext(src,ctx,{filename:'rejoin.js'});
  return {root,send(data,t=now){now=t;deliver(packet(data))},advance(t){now=t;watch()}};
}
test('Actual Rejoin renderer clears safe label on stale frame, silence or socket-close null; recovers on fresh data',()=>{
  const a=rendererHarness(),clear={active:true,onTrack:true,speed:0,close:false,uncertain:false,cars:[]};
  const staleAssert=()=>{assert.doesNotMatch(a.root.className,/\bsafe\b/);assert.doesNotMatch(a.root.innerHTML,/\bCLEAR\b|Сближение не обнаружено/);assert.match(a.root.innerHTML,/ДАННЫЕ УСТАРЕЛИ|Нет актуальных данных/);};
  a.send(clear,10);assert.match(a.root.className,/\bsafe\b/);
  a.send({stale:true,available:false,active:false},20);staleAssert();
  a.send(clear,30);assert.match(a.root.className,/\bsafe\b/);
  a.advance(1100);staleAssert();
  a.send(clear,1200);assert.match(a.root.className,/\bsafe\b/);
  a.send(null,1300);staleAssert();
  a.send({...clear,uncertain:true,cars:[{name:'Known',time:1.6,dist:40,estimated:true,rateMeasured:true,method:'closing-rate'}]},1400);
  assert.match(a.root.className,/\bdanger\b/);assert.match(a.root.innerHTML,/Known/);
});
function freePort(){return new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,what,ms=2000){const end=Date.now()+ms;while(Date.now()<end){const v=fn();if(v)return v;await wait(15)}throw Error('Timeout waiting for '+what)}
test('Loopback server never republishes old Rejoin/Fuel advice during source loss (Radar guard retained)',{timeout:8000},async t=>{
  let snap=snapFor('iracing',1),srv=null;
  t.mock.method(IRacingSdk.prototype,'read',function(){this.ptr=true;return snap||{connected:false}});
  t.mock.method(IRacingSdk.prototype,'close',function(){this.ptr=null});
  t.mock.method(LmuSdk.prototype,'read',function(){this.ptr=true;return {connected:false}});
  t.mock.method(LmuSdk.prototype,'close',function(){this.ptr=null});
  const {startServer}=require('../src/server/server');
  const port=await freePort(),clients=[],latest={};
  try{
    srv=await startServer({port,demo:'off',game:'iracing',rateHz:30,log:()=>{},debug:()=>{}});
    for(const ch of ['rejoin','radar','fuel','relative']){
      const ws=new WS('ws://127.0.0.1:'+port+'/ws/'+ch);clients.push(ws);
      ws.on('message',d=>latest[ch]=JSON.parse(d.toString()));
      await new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no)});
    }
    await wait(60);snap={...snap,tick:snap.tick+1,vars:{...snap.vars,SessionTime:10.1}};
    await until(()=>latest.rejoin?.data?.active&&latest.fuel?.data?.active&&latest.radar?.data?.available&&latest.relative?.data?.info?.fuel,'initial live frames');
    assert.equal(latest.rejoin.data.uncertain,false);assert.equal(latest.fuel.data.fuel,20);
    const prev=snap;snap=null;
    await until(()=>['rejoin','radar','fuel'].every(ch=>latest[ch]?.data?.stale===true)&&latest.relative?.data?.info?.fuel===null,'stale frames < hold expiry');
    for(const ch of ['rejoin','radar','fuel']){
      assert.equal(latest[ch].data.available,false);assert.equal(latest[ch].data.active,false);
      assert.notEqual(latest[ch].data.uncertain,false);
    }
    await wait(160);assert.equal(latest.rejoin.data.stale,true);assert.equal(latest.fuel.data.stale,true);
    snap={...prev,tick:prev.tick+60,vars:{...prev.vars,SessionTime:11,FuelLevel:19.8}};
    await wait(80);snap={...snap,tick:snap.tick+1,vars:{...snap.vars,SessionTime:11.1}};
    await until(()=>latest.rejoin?.data?.active&&latest.fuel?.data?.fuel===19.8,'recovered not old fuel');
    assert.equal(latest.rejoin.data.stale,undefined);assert.equal(latest.fuel.data.stale,undefined);
    assert.equal(srv.health().rejoin.errors,0);
  }finally{for(const ws of clients)ws.terminate();await wait(25);srv?.close();}
});


test('A five-second source gap inside a sector does not produce a measured sector time',()=>{
  const snap=snapFor(),c={carIdx:1,name:'QA gap',number:'1',classId:1,inWorld:true,onPitRoad:false,lap:2,lapCompleted:1,lastLap:90};
  const step=(t,p)=>{snap.vars.SessionTime=t;c.lapDistPct=p;trackTiming(snap,[c],[{SectorStartPct:0},{SectorStartPct:.3},{SectorStartPct:.6}]);return c.timing;};
  for(let t=100;t<=103;t++)step(t,.275+(t-100)*.01); // observed .3 crossing
  step(108,.355); // 5s gap inside the open sector
  let timing;for(let t=109;t<=134;t++)timing=step(t,.275+(t-100)*.01);
  assert.equal(timing.secs.get(2)?.[1]??null,null);
});


// Training requires source/track/layout/car identity and actual coverage, not just length.
const {buildReference,compareLap}=require('../src/model/training');
const {buildBrakeZone,buildBrakeTrace,resetBrakeZone}=require('../src/model/brakezone');
const trainingIdentity={known:true,source:'iracing',trackId:'qa-route-a',trackConfig:'gp'};
function referenceLap(meta={}){
  const n=1001,dist=Float32Array.from({length:n},(_,i)=>i),speed=Float32Array.from(dist,()=>55),brk=Float32Array.from(dist,i=>i>=200&&i<245?.8:0),zero=Float32Array.from(dist,()=>0);
  return {n,t:Float64Array.from(dist,i=>i/55),dist,speed,brk,thr:zero,steer:zero,meta:{source:'iracing',trackId:'qa-route-a',trackConfig:'gp',carId:'qa-car',track:'Route A',car:'QA',...meta},lap:{time:60,complete:true,valid:true}};
}
function trainingRace(d,patch={}){
  const {identity=trainingIdentity,carId='qa-car',source='iracing',t=d/55,brake=0,steer=0,track='qa-route-a|gp',...extra}=patch;
  return {kind:'practice',source,trackIdentity:identity,trackKey:track,trackLength:'1 km',fuelSessionKey:'training-qa',
    ref:{carIdx:0,carId,inWorld:true,lap:1,lapDistPct:d/1000,onPitRoad:false},
    vars:{PlayerCarIdx:0,CarIdxLapDistPct:[d/1000],Lap:1,LapCompleted:0,PlayerTrackSurface:3,OnPitRoad:false,Speed:55,Brake:brake,Throttle:.5,SteeringWheelAngle:steer,IsOnTrack:true,SessionTime:t},...extra};
}
test('Training same-length incompatible track/layout/car/simulator and unconfirmed LMU identity never guide braking',()=>{
  const ref=buildReference(referenceLap(),1000);
  assert.equal(ref.identity.known,true);assert.equal(ref.zones.length,1);
  for(const [patch,reason] of [
    [{identity:{...trainingIdentity,trackId:'qa-route-b'}},'track'],
    [{identity:{...trainingIdentity,trackConfig:'short'}},'track'],
    [{carId:'different-car'},'car'],
    [{identity:{...trainingIdentity,source:'lmu'},source:'lmu'},'source'],
    [{identity:{source:'lmu',trackId:'Spa',trackConfig:'',known:false},source:'lmu'},'identity'],
    [{identity:{known:false,source:'iracing',trackId:'',trackConfig:''}},'identity'],
  ]){
    resetBrakeZone();const r=trainingRace(100,patch);
    const z=buildBrakeZone(r,ref),trace=buildBrakeTrace(r,ref);
    assert.equal(z.active,false);assert.equal(z.reason,reason);assert.equal(trace.active,false);assert.equal(trace.reason,reason);
  }
  assert.equal(buildReference(referenceLap({source:'lmu',trackId:'|',trackConfig:''}),1000).identity.known,false);
  assert.equal(buildReference(referenceLap({source:'lmu',trackId:'Spa|',trackConfig:''}),1000).identity.known,false);
});
test('Training fully covered same-identity braking zone measures actual delta; fully observed no-brake zone is a genuine miss',()=>{
  const ref=buildReference(referenceLap(),1000);let m;
  resetBrakeZone();
  for(let d=0;d<=300;d++)m=buildBrakeZone(trainingRace(d,{brake:d>=205&&d<245?.8:0}),ref);
  assert.equal(m.active,true);assert.equal(m.last.unknown,false);assert.equal(m.last.missed,false);assert.equal(m.last.startDelta,5);
  assert.ok(Number.isFinite(m.last.minSpeedDelta));
  resetBrakeZone();
  for(let d=0;d<=300;d++)m=buildBrakeZone(trainingRace(d),ref);
  assert.equal(m.last.unknown,false);assert.equal(m.last.missed,true);
});
test('Training skipped zone and unavailable inputs do not become zero-brake misses or fabricated trace lines',()=>{
  const ref=buildReference(referenceLap(),1000);resetBrakeZone();buildBrakeZone(trainingRace(50),ref);
  const jumped=trainingRace(300,{t:300/55});
  const m=buildBrakeZone(jumped,ref),trace=buildBrakeTrace(jumped,ref);
  assert.equal(m.active,true);assert.equal(m.last.unknown,true);assert.equal(m.last.missed,false);
  assert.equal(m.last.startDelta,null);assert.equal(m.last.entrySpeedDelta,null);
  assert.ok(trace.myBrk.slice(0,40).every(x=>x===null));
  assert.ok(trace.mySteer.slice(0,40).every(x=>x===null));
  resetBrakeZone();
  assert.equal(buildBrakeZone(trainingRace(100,{brake:NaN}),ref).reason,'data');
  resetBrakeZone();
  let active;

  // A missing steering channel does not turn the actual brake zero into unknown.
  resetBrakeZone();for(let d=0;d<=300;d++)active=buildBrakeTrace(trainingRace(d,{steer:NaN}),ref);
  assert.ok(active.mySteer.every(v=>v===null));
  assert.ok(active.myBrk.some(v=>v===0),'actual observed zero is a value');
  const missing=referenceLap();missing.brk.fill(NaN,100,300);
  const result=compareLap(ref,missing).zones[0];
  assert.equal(result.unknown,true);assert.equal(result.missed,false);
});
test('Actual Training renderer displays data uncertainty and incompatible identity, not no-brake or driving guidance',()=>{
  const ref=buildReference(referenceLap(),1000);resetBrakeZone();buildBrakeZone(trainingRace(50),ref);
  const skipped=buildBrakeZone(trainingRace(300),ref),wrong=buildBrakeZone(trainingRace(100,{identity:{...trainingIdentity,trackId:'different'}}),ref);
  let deliver;
  const root={className:'bz hidden',innerHTML:'',style:{setProperty(){}},offsetWidth:360,offsetHeight:220,classList:{add(){},remove(){}}};
  const source=fs.readFileSync(path.join(__dirname,'../overlays/brakezone/brakezone.js'),'utf8').replace(/^import .*$/gm,'');
  const ctx=vm.createContext({getDesign:()=> 'classic',onDesignChange(){},timingReceiver:makeReceiver(),setupPage:()=>new URLSearchParams(),document:{getElementById:()=>root},window:{innerWidth:360,innerHeight:220,addEventListener(){}},connect(channel,next){assert.equal(channel,'brakezone');deliver=next;},setInterval(){},performance:{now:()=>0}});
  vm.runInContext(source,ctx,{filename:'brakezone.js'});
  const packet=packets();deliver(packet(skipped));assert.match(root.innerHTML,/Недостаточно данных/);assert.doesNotMatch(root.innerHTML,/не тормозил/);
  deliver(packet(wrong));assert.match(root.innerHTML,/Эталон снят на другой трассе/);assert.doesNotMatch(root.innerHTML,/ТОРМОЗИ|апекс эталона/);
});

