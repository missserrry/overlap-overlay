const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
// Independent user-facing Fuel regressions: one physical observation stream,
// honest confidence and reserve, and valid own finish-line semantics.
// All race data and files are synthetic; no game, real profile, or network.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {FuelTracker,setFuelStore,L_PER_GAL}=require('../src/model/fuel');
const {planFuel,FUEL_DEFAULTS}=require('../overlays/common/fuel-planner');
const {buildRaceState}=require('../src/model/race');
const {ProgressTracker}=require('../src/model/progress');
const {buildInfo}=require('../src/model/info');
let nextId=872000;
const close=(actual,expected,tol=1e-6)=>{assert.ok(Number.isFinite(actual),'Finite number expected: '+actual);assert.ok(Math.abs(actual-expected)<=tol,`${actual} ≠ ${expected}`);};
const noRefuelDirective=html=>assert.doesNotMatch(html,/БОКСЫ\s*·\s*ЭТОТ КРУГ|\bpitnow\b|ДОЛИТЬ/);
const nonuniform=f=>f<=.4?3*.55*(f/.4):3*.55+3*.45*((f-.4)/.6);
function makeRace(opts={}){
  const {start=65,tank=100,laps=20,minutes=null,source='iracing',track='QA',config='GP',driver='QA',count=1,burn=3,curve=null,tracker=new FuelTracker(),demo=true,sessionId=nextId++}=opts;
  const session={WeekendInfo:{SessionID:sessionId,SubSessionID:sessionId,TrackName:track,TrackConfigName:config,TrackLength:'4 km'},DriverInfo:{DriverCarIdx:0,DriverCarFuelMaxLtr:String(tank),DriverCarMaxFuelPct:'1.0',Drivers:Array.from({length:count},(_,CarIdx)=>({CarIdx,UserName:driver+CarIdx,UserID:sessionId+CarIdx,CarClassID:1,CarClassShortName:'GT3',CarClassEstLapTime:90,CarScreenName:'QA GT3',CarID:7}))},SessionInfo:{Sessions:[{SessionNum:0,SessionType:'Race',SessionTime:minutes==null?'unlimited':minutes*60+' sec'}]},SplitTimeInfo:{Sectors:[{SectorStartPct:0},{SectorStartPct:.33},{SectorStartPct:.66}]}};
  const progressTracker=new ProgressTracker();
  const a=v=>Array(count).fill(v);
  function frame(step,patch={}){
    const t=step/10,p=(step%900)/900,countDone=Math.floor(step/900),physicalLap=countDone+1,lag=step>=900&&step%900<(patch.delay??0)?1:0,rawLap=physicalLap-lag;
    const consumed=Array.isArray(burn)?Array.from({length:countDone},(_,i)=>burn[i]??burn.at(-1)).reduce((x,y)=>x+y,0)+p*(burn[countDone]??burn.at(-1)):countDone*burn+(curve?curve(p):p*burn);
    const fuel=patch.fuel??start-consumed;
    const vars={PlayerCarIdx:0,CamCarIdx:0,SessionNum:0,SessionState:4,SessionTime:t,SessionTimeRemain:minutes==null?-1:Math.max(minutes*60-t,0),SessionTimeTotal:minutes==null?-1:minutes*60,SessionLapsTotal:laps??32767,IsOnTrack:true,PlayerCarMyIncidentCount:0,Speed:4000/90,FuelLevel:fuel,FuelLevelPct:fuel/tank,DisplayUnits:1,SessionFlags:4,CarIdxSessionFlags:a(4),CarIdxTrackSurface:a(3),CarIdxLapDistPct:a(p),CarIdxOnPitRoad:a(false),CarIdxLap:a(rawLap),CarIdxLapCompleted:a(rawLap-1),CarIdxBestLapTime:a(90),CarIdxLastLapTime:a(90),CarIdxPosition:Array.from({length:count},(_,i)=>i+1),CarIdxClassPosition:Array.from({length:count},(_,i)=>i+1),...patch.vars};
    if(Object.hasOwn(patch,'fuel'))vars.FuelLevel=patch.fuel;
    const race=buildRaceState({source,connected:true,tick:step*6,sessionVersion:1,session,vars},{progressTracker});
    if(demo)race.demo=true; // isolate persistent history without fake demo flag semantics
    if(patch.race)Object.assign(race,patch.race);
    const model=tracker.tick(race,patch.settings);
    race.fuelFrame=model;
    return {race,model};
  }
  return {frame,tracker,session};
}
function runTo(f,step,from=0,patch=()=>({})){
  let out;for(let i=from;i<=step;i++)out=f.frame(i,patch(i));
  return out;
}
function rendering(){
  let deliver,change,watch,designChange,now=100;
  const root={className:'fuel hidden',innerHTML:'',style:{setProperty(){},removeProperty(){}},offsetWidth:300,offsetHeight:230};
  root.classList={add(v){root.className=[...new Set(root.className.split(/\s+/).concat(v))].join(' ')},remove(v){root.className=root.className.split(/\s+/).filter(x=>x!==v).join(' ')}};
  const code=fs.readFileSync(path.join(__dirname,'../overlays/fuel/fuel.js'),'utf8').replace(/^import .*$/gm,'');
  const packet=packets();const ctx=vm.createContext({timingReceiver:makeReceiver(()=>now),planFuel,FUEL_DEFAULTS,setupPage(){},getDesign:()=> 'classic',onDesignChange(fn){designChange=fn},document:{getElementById:()=>root},window:{innerWidth:320,innerHeight:230,addEventListener(){}},onFuelChange(fn){change=fn},connect(ch,fn){assert.equal(ch,'fuel');deliver=fn},setInterval(fn){watch=fn},Date:{now:()=>now}});
  vm.runInContext(code,ctx,{filename:'fuel.js'});assert.equal(typeof designChange,'function');return {root,send(data,t=now){now=t;deliver(packet(data))},settings(opts){change(opts)},advance(t){now=t;watch()}};
}
function ready(extra={}){
  return {active:true,available:true,kind:'race',source:'laps',samples:4,unstable:false,rateReliable:true,distanceReliable:true,distanceEstimated:false,finishState:'racing',fuel:65,tank:100,perLap:3,usage:{avg3:3,max:4,last:3},remLaps:20,lapPct:0,...extra};
}

test('Cold-start and one-to-eight observed clean cycles: no hard advice before three; delayed raw counter and duplicate do not double count',()=>{
  setFuelStore(null);const f=makeRace();let data,rows=[];
  for(let i=0;i<=8100;i++){
    data=f.frame(i,{delay:2});
    if(i===0||i===360||i%900===0)rows.push({i,m:data.model});
    if(i===1800){
      const duplicate=f.frame(i,{delay:2}).model;
      assert.equal(duplicate.samples,data.model.samples);close(duplicate.perLap,data.model.perLap);
      assert.equal(data.race.ref.rawLap,2);assert.equal(data.race.ref.lap,3);
    }
  }
  assert.equal(rows[0].m.status,'learning');assert.equal(rows[0].m.summary.perLap,null);
  assert.equal(rows[1].m.status,'estimate');assert.equal(rows[1].m.advice,false);assert.equal(rows[1].m.summary.perLap,null);
  for(const {i,m} of rows.filter(x=>x.i%900===0&&x.i>=1800)){
    const count=Math.floor(i/900)-1;
    assert.equal(m.samples,count);
    close(m.perLap,3);close(m.summary.perLap,3);
    assert.equal(m.advice,count>=3);
    assert.equal(m.status,count>=3?'enough':'estimate');
    close(m.physicalShortfall,0);
  }
  assert.equal(data.model.samples,8);
});
test('Natural 62L for 20×3L retains physical +2L throughout, no shrinking hidden reserve or fabricated shortfall',()=>{
  setFuelStore(null);const f=makeRace({start:62}),r=rendering();let final;
  for(let i=0;i<=8100;i++){
    final=f.frame(i);
    if(i===360||i%900===0&&i>=1800){
      const m=final.model;close(m.endBalance,2);close(m.physicalShortfall,0);close(m.targetReserve,1.5);
      assert.equal(m.canFinish,true);assert.equal(m.targetAdditional,0);
      assert.equal(m.status,m.samples>=3?'enough':'estimate');
      r.send(m);assert.doesNotMatch(r.root.innerHTML,/НЕ ХВАТАЕТ|Возможная нехватка|РЕЗЕРВ НИЖЕ ЦЕЛИ/);noRefuelDirective(r.root.innerHTML);
    }
  }
  assert.equal(final.model.samples,8);
});
test('Nonuniform lap fuel burn early estimate is explicitly provisional; stable complete laps replace it',()=>{
  setFuelStore(null);const f=makeRace({start:65,curve:nonuniform}),renderer=rendering();
  const cold=runTo(f,360).model;
  close(cold.perLap,4.125);assert.equal(cold.status,'estimate');assert.equal(cold.advice,false);
  assert.ok(cold.physicalShortfall>0);renderer.send(cold);
  assert.match(renderer.root.innerHTML,/ПРЕДВАРИТЕЛЬНАЯ ОЦЕНКА/);noRefuelDirective(renderer.root.innerHTML);
  const own=runTo(f,3600,361).model;close(own.perLap,3);assert.equal(own.samples,3);assert.equal(own.status,'enough');
  renderer.send(own);assert.match(renderer.root.innerHTML,/ХВАТИТ ДО ФИНИША/);noRefuelDirective(renderer.root.innerHTML);
});
test('Legacy same-track historical higher burn is labelled estimate and never populates measured footer before complete laps',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'overlap-fuel-user-qa-')),file=path.join(dir,'fuel.json');
  fs.writeFileSync(file,JSON.stringify({'QA|GP|QA GT3':{laps:Array.from({length:5},()=>({used:4.2,time:90})),qmax:null}}));
  t.after(()=>{setFuelStore(null);fs.unlinkSync(file);fs.rmdirSync(dir);});setFuelStore(file);
  const f=makeRace({demo:false}),r=rendering();
  const cold=f.frame(0);
  assert.equal(cold.model.source,'history');close(cold.model.perLap,4.2);
  assert.equal(cold.model.status,'estimate');assert.equal(cold.model.advice,false);assert.equal(buildInfo(cold.race).fuel.perLap,null);
  r.send(cold.model);assert.match(r.root.innerHTML,/история прошлых сессий/);noRefuelDirective(r.root.innerHTML);
  const first=runTo(f,1800,1);assert.equal(first.model.source,'laps');assert.equal(first.model.samples,1);close(first.model.perLap,3);assert.equal(first.model.status,'estimate');
  const stable=runTo(f,3600,1801);assert.equal(stable.model.samples,3);assert.equal(stable.model.status,'enough');close(buildInfo(stable.race).fuel.perLap,3);
});
test('Changing consumption over full laps stays estimated and never issues firm advice',()=>{
  setFuelStore(null);const f=makeRace({start:65,burn:[3,2,5,3,5,3]});const {model}=runTo(f,3600);
  assert.equal(model.samples,3);assert.equal(model.unstable,true);assert.equal(model.status,'estimate');assert.equal(model.advice,false);
});
test('Exact physical balance, reserve-only and genuine deficit remain distinct in plan and live renderer',()=>{
  const r=rendering();
  const exact=ready({fuel:60}),a=planFuel(exact);
  close(a.physicalNeed,60);close(a.physicalShortfall,0);close(a.reserveShortfall,1.5);assert.equal(a.status,'reserve_only');assert.equal(a.canFinish,true);
  r.send(exact);assert.match(r.root.innerHTML,/РЕЗЕРВ НИЖЕ ЦЕЛИ/);assert.match(r.root.innerHTML,/Для дистанции топлива хватает/);noRefuelDirective(r.root.innerHTML);
  const sufficient=ready({fuel:61.5}),b=planFuel(sufficient);assert.equal(b.status,'enough');close(b.targetAdditional,0);
  r.send(sufficient);assert.match(r.root.innerHTML,/ХВАТИТ ДО ФИНИША/);
  const deficit=ready({fuel:59.99}),c=planFuel(deficit);assert.equal(c.canFinish,false);assert.equal(c.status,'shortfall');close(c.physicalShortfall,.01);
  r.send(deficit);assert.match(r.root.innerHTML,/НЕ ХВАТАЕТ/);assert.match(r.root.innerHTML,/&lt;0.1/);noRefuelDirective(r.root.innerHTML);
});
test('45L in 50L tank, 65L distance: distinguish one optimal later stop vs two line-early stops',()=>{
  const f=ready({fuel:45,tank:50,perLap:1,usage:{avg3:1},remLaps:65});
  const now=planFuel(f,{margin:0}),later=planFuel({...f,fuel:30,remLaps:50},{margin:0});
  close(now.physicalShortfall,20);close(now.roomNow,5);assert.equal(now.stopsAtLines,1);assert.equal(now.stopsMinimumIdeal,1);assert.equal(now.stopsIfNextLine,2);assert.equal(now.fitsNow,false);
  close(later.physicalShortfall,20);close(later.roomNow,20);assert.equal(later.stopsAtLines,1);assert.equal(later.stopsIfNextLine,1);assert.equal(later.fitsNow,true);
  const r=rendering();r.settings({margin:0});r.send(f);assert.match(r.root.innerHTML,/позже 1, на ближайшей линии 2/);noRefuelDirective(r.root.innerHTML);
});
test('Checkered is distance to next valid own line; nominally sufficient despite reserve, then latched finished through flag flicker',()=>{
  setFuelStore(null);const f=makeRace({start:10.1,laps:5,burn:2}),r=rendering();
  // Four physical completed laps before flag, 3 accepted complete own samples.
  runTo(f,4049);
  const closing=f.frame(4050,{delay:2,vars:{SessionFlags:1,CarIdxSessionFlags:[4]}});
  const m=closing.model;
  assert.equal(m.samples,3);assert.equal(m.finishState,'closing');close(m.remLaps,.5);close(m.physicalNeed,1);close(m.targetReserve,0);
  close(m.physicalShortfall,0);assert.equal(m.advice,false);assert.equal(m.status,'enough');
  r.send(m);assert.match(r.root.innerHTML,/ХВАТИТ ДО ЛИНИИ/);noRefuelDirective(r.root.innerHTML);
  const still=runTo(f,4499,4051,i=>({delay:2,vars:{SessionFlags:i<4200?1:4,CarIdxSessionFlags:[4]}})).model;
  assert.equal(still.finishState,'closing');assert.ok(still.remLaps<.002);
  const done=f.frame(4500,{delay:2,vars:{SessionFlags:4,CarIdxSessionFlags:[4]}}).model;
  assert.equal(done.finishState,'finished');assert.equal(done.finishMode,true);assert.equal(done.status,'finished');assert.equal(done.remLaps,0);
  close(done.physicalNeed,0);close(done.physicalShortfall,0);close(done.targetAdditional,0);assert.equal(done.advice,false);assert.equal(done.stopsAtLines,0);
  r.send(done);assert.match(r.root.innerHTML,/Гонка окончена/);noRefuelDirective(r.root.innerHTML);assert.doesNotMatch(r.root.innerHTML,/Оценка остановок|ЭКОНОМИЯ|В меню боксов/);
  const next=runTo(f,4520,4501,i=>({delay:2,vars:{SessionFlags:i%2?1:4,CarIdxSessionFlags:[1],SessionState:5}})).model;
  assert.equal(next.status,'finished');assert.equal(next.remLaps,0);
});
test('Global checkered arriving just AFTER previous own line is closing, not instant finish; cold attach is uncertain',()=>{
  setFuelStore(null);const f=makeRace({laps:30,count:2});
  // Player is one lap down. The real leader crosses the line 1.8 s after
  // the player's prior crossing (player p=.02). This global flag is not
  // evidence that the earlier player crossing was their finish.
  const behind=(i,checkered=false)=>{
    const p=(i%900)/900,lap=Math.floor(i/900)+1,q=p-.02,leadLap=lap+1+(q<0?-1:0);
    return {vars:{CarIdxLapDistPct:[p,(q+1)%1],CarIdxLap:[lap,leadLap],CarIdxLapCompleted:[lap-1,leadLap-1],
      CarIdxPosition:[2,1],CarIdxClassPosition:[2,1],SessionFlags:checkered?1:4,CarIdxSessionFlags:[4,checkered?1:4],SessionState:4}};
  };
  runTo(f,3617,0,i=>behind(i));
  const observed=f.frame(3618,behind(3618,true));assert.equal(observed.race.ref.overallPos,2);
  const warm=observed.model;
  assert.equal(warm.finishState,'closing');assert.equal(warm.finishMode,false);close(warm.remLaps,.98);
  const cold=makeRace({start:65});const attached=cold.frame(3618,{vars:{SessionFlags:1,CarIdxSessionFlags:[4],SessionState:5}}).model;
  assert.equal(attached.finishState,'uncertain');assert.equal(attached.remLaps,null);assert.equal(attached.advice,false);
  const r=rendering();r.send(attached);assert.match(r.root.innerHTML,/Финиш уточняется/);noRefuelDirective(r.root.innerHTML);
});
test('An unobserved/tow crossing cannot finish the player or turn unknown into a hard estimate',()=>{
  setFuelStore(null);const f=makeRace({laps:30});runTo(f,3550);
  assert.equal(f.frame(3551,{vars:{SessionFlags:1}}).model.finishState,'closing');
  f.tracker.interrupt();
  const after=f.frame(3618,{vars:{SessionFlags:1,PlayerCarTowTime:5}}).model;
  assert.equal(after.finishState,'uncertain');assert.equal(after.finishMode,false);assert.equal(after.advice,false);
});
test('Timed self-leader and dual limits use shorter measured projection; zero timer still means an own-line remainder',()=>{
  setFuelStore(null);
  const dual=makeRace({start:100,laps:40,minutes:45});const d=runTo(dual,3600).model;
  assert.equal(d.samples,3);assert.equal(d.remBy,'time');assert.equal(d.distanceReliable,true);close(d.remLaps,26); // 30 nominal laps, 4 completed
  const timed=makeRace({start:100,laps:null,minutes:45});runTo(timed,4049);
  const z=timed.frame(4050,{vars:{SessionTimeRemain:0}}).model;
  assert.equal(z.remBy,'time');close(z.remLaps,.5);assert.equal(z.distanceReliable,true);
});
test('Observed pit entry/refill/outlap do not inflate rate or count as clean samples',()=>{
  setFuelStore(null);const f=makeRace({start:30,tank:80,laps:20});let result;
  for(let i=0;i<=5400;i++){
    const on=i>=2000&&i<2480;
    result=f.frame(i,{fuel:30-i/300+(i>=2250?20:0),vars:{Speed:on?0:4000/90,CarIdxTrackSurface:[on?2:3],CarIdxOnPitRoad:[on],PitSvFuel:on?20:0,PitSvFlags:on?16:0}});
  }
  assert.ok(result.model.samples>=3);close(result.model.perLap,3);
  assert.ok(result.model.samples<5,'pit contaminated lap cannot count as clean');
});
test('Footer is read-only shared measurement: midlap, session/player/source/replay/rewind and missing data never inherit a previous active rate',()=>{
  setFuelStore(null);const tracker=new FuelTracker(),a=makeRace({start:65,tracker});
  const joined=a.frame(450);assert.equal(buildInfo(joined.race).fuel.perLap,null);
  const complete=runTo(a,3600,451);
  const m=complete.model;assert.equal(m.samples,3);close(buildInfo(complete.race).fuel.perLap,3);
  const copies=Array.from({length:4},()=>buildInfo(complete.race));
  assert.ok(copies.every(c=>c.fuel.samples===3&&c.fuel.perLap===m.summary.perLap));
  const replay=a.frame(3601,{vars:{IsReplayPlaying:true}});assert.equal(replay.model.active,false);assert.equal(buildInfo(replay.race).fuel,null);
  const missing=a.frame(3602,{fuel:null});assert.equal(missing.model.available,false);assert.equal(buildInfo(missing.race).fuel,null);
  const spectator=a.frame(3603,{vars:{PlayerCarIdx:-1,CamCarIdx:0}});assert.equal(spectator.model.available,false);assert.equal(buildInfo(spectator.race).fuel,null);
  const rewind=a.frame(100);assert.equal(rewind.model.samples,0);assert.equal(rewind.model.summary.perLap,null);
  const fresh=makeRace({start:60,tracker});const b=fresh.frame(0);assert.equal(b.model.samples,0);assert.equal(buildInfo(b.race).fuel.perLap,null);
  const lmu=makeRace({source:'lmu',start:30,tracker});const c=lmu.frame(0);assert.equal(c.model.active,false,'Fuel planner not exposed for LMU where VE unsupported');assert.equal(c.model.summary.perLap,null);
  const other=makeRace({start:40,tracker,driver:'Other'}).frame(0);assert.equal(other.model.summary.perLap,null);
});
test('Independent Fuel renderers use their own strategy/unit settings; stale/null/silent transport hides recommendation',()=>{
  const a=rendering(),b=rendering();a.settings({strategy:'avg3',units:'l'});b.settings({strategy:'max',units:'gal'});
  const model=ready({fuel:50,remLaps:20});
  const before=JSON.stringify(model);
  a.send(model,10);b.send(model,10);
  assert.match(a.root.innerHTML,/ТРИ/);assert.match(a.root.innerHTML,/3\.00 L/);
  assert.match(b.root.innerHTML,/МАКС/);assert.match(b.root.innerHTML,/1\.06 gal/);
  const pa=planFuel(model,{strategy:'avg3'}),pb=planFuel(model,{strategy:'max'});
  close(pa.physicalShortfall,10);close(pb.physicalShortfall,30);close(pb.perLap/L_PER_GAL,1.0566882094325935);
  assert.equal(JSON.stringify(model),before,'renderer cannot mutate shared observation');
  a.send({stale:true,active:false,available:false},20);assert.match(a.root.className,/hidden/);
  b.advance(1500);assert.match(b.root.className,/hidden/);
  a.send(model,1600);assert.doesNotMatch(a.root.className,/hidden/);
  a.send(null,1700);assert.match(a.root.className,/hidden/);
});


test('Actual overall leader checkered one physics frame after observed own crossing does not create an extra lap',()=>{
  setFuelStore(null);const f=makeRace({laps:4});const before=runTo(f,3600);
  assert.equal(before.race.ref.overallPos,1);
  const done=f.frame(3601,{vars:{SessionFlags:1,CarIdxSessionFlags:[4],SessionState:4}}).model;
  assert.equal(done.finishState,'finished');assert.equal(done.remLaps,0);assert.equal(done.advice,false);
});
