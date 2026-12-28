const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
// Pure planner + actual renderer contract (no game, IPC, or filesystem writes).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {planFuel}=require('../overlays/common/fuel-planner.js');
const base={active:true,available:true,kind:'race',fuel:20,tank:50,lapPct:.5,remLaps:10,
  source:'laps',perLap:2,usage:{avg3:2,last:3,l5:2.1},samples:5,rateReliable:true,distanceReliable:true,finishState:'racing'};
test('exact physical sufficiency distinct from optional reserve',()=>{
  const p=planFuel(base,{margin:.5});
  assert.equal(p.physicalNeed,20);
  assert.equal(p.physicalShortfall,0);
  assert.equal(p.canFinish,true);
  assert.equal(p.endBalance,0);
  assert.equal(p.targetReserve,1);
  assert.equal(p.reserveShortfall,1);
  assert.equal(p.status,'reserve_only');
  assert.equal(p.fuelToAdd,0);
  assert.equal(p.physicalStopsAtLines,0);
  const none=planFuel(base,{margin:0});
  assert.equal(none.targetReserve,0);
  assert.equal(none.targetAdditional,0);
  assert.equal(none.status,'enough');
  const short=planFuel({...base,fuel:19.99},{margin:0});
  assert.equal(short.canFinish,false);
  assert.ok(Math.abs(short.physicalShortfall-.01)<1e-8);
  assert.equal(short.status,'shortfall');
});
test('strategy, margin, plan are per window; no mutation or global math',()=>{
  const before=JSON.stringify(base);
  const a=planFuel(base,{strategy:'avg3',margin:0});
  const b=planFuel(base,{strategy:'last',margin:1});
  assert.equal(a.physicalNeed,20);
  assert.equal(b.physicalNeed,30);
  assert.equal(b.targetReserve,3);
  assert.equal(b.targetAdditional,13);
  assert.equal(JSON.stringify(base),before);
  const practice=planFuel({...base,kind:'practice'},{strategy:'last',planLaps:4,margin:0});
  assert.equal(practice.remLaps,4);
  assert.equal(practice.physicalNeed,12);
  assert.equal(practice.planned,true);
});
test('checkered nearest own line only, no optional lap or reserve or pit directive',()=>{
  const ctx={...base,finishState:'closing',fuel:1,lapPct:.5,remLaps:.5,onPitRoad:true,pitSelected:25,pitEnabled:true};
  const p=planFuel(ctx,{margin:3});
  assert.equal(p.physicalNeed,1);
  assert.equal(p.targetReserve,0);
  assert.equal(p.status,'enough');
  assert.equal(p.advice,false);
  assert.equal(p.targetUsage,null);
  assert.equal(p.pitPhysicalShortfall,null);
  const q=planFuel({...ctx,fuel:.99},{margin:3});
  assert.ok(q.physicalShortfall>0);
  assert.equal(q.canFinish,false);
  assert.equal(q.advice,false);
});
test('finished wins over missing rate, plan and nonzero input distance',()=>{
  const p=planFuel({...base,finishState:'finished',perLap:null,usage:null,remLaps:24},{margin:3});
  assert.equal(p.status,'finished');
  for(const field of ['remLaps','physicalNeed','physicalShortfall','targetReserve','reserveShortfall','targetAdditional','stopsRemaining','stopsAtLines','stopsIfNextLine']){
    assert.equal(p[field],0,field);
  }
  assert.equal(p.endBalance,20);
  assert.equal(p.advice,false);
  assert.equal(p.targetUsage,null);
});
test('unknown/gap/history/partial and small own sample counts never become directives',()=>{
  for(const frame of [
    {...base,source:'history',samples:10},{...base,source:'estimate',samples:0},{...base,samples:2},
    {...base,unstable:true},{...base,rateReliable:false},{...base,distanceReliable:false}
  ]){
    const p=planFuel(frame);
    assert.equal(p.status,'estimate');
    assert.equal(p.advice,false);
  }
  for(const frame of [{...base,finishState:'uncertain'},{...base,remLaps:null},{...base,stale:true},{...base,fuel:-1}]){
    const p=planFuel(frame);
    assert.equal(p.status,'unknown');
    assert.equal(p.advice,false);
    assert.equal(p.physicalNeed,null);
  }
  const learning=planFuel({...base,usage:null,perLap:null});
  assert.equal(learning.status,'learning');
  assert.equal(learning.physicalNeed,null);
});
test('capacity now and earliest/later line are not the same pit-stop count',()=>{
  const p=planFuel({...base,usage:null,perLap:1,fuel:45,remLaps:65,lapPct:0},{margin:0});
  assert.equal(p.physicalShortfall,20);
  assert.equal(p.roomNow,5);
  assert.equal(p.fitsNow,false);
  assert.equal(p.ifAddNow,5);
  assert.equal(p.stopsMinimumIdeal,1);
  assert.equal(p.stopsAtLines,1);
  assert.equal(p.stopsIfNextLine,2);
});
test('cannot reach a theoretical refuel line or cannot verify capacity',()=>{
  const p=planFuel({...base,fuel:.1,lapPct:.5,remLaps:3},{margin:0});
  assert.equal(p.nextLineReachable,false);
  assert.equal(p.stopsAtLines,null);
  assert.equal(p.stopsIfNextLine,null);
  const noTank=planFuel({...base,tank:null,fuel:4},{margin:0});
  assert.equal(noTank.stopsMinimumIdeal,null);
  assert.equal(noTank.roomNow,null);
  assert.equal(noTank.fitsNow,null);
});
test('pit menu flag disabled or tank unknown cannot mark service sufficient',()=>{
  const ctx={...base,onPitRoad:true,pitSelected:100,fuel:15};
  assert.equal(planFuel({...ctx,pitEnabled:false}).pitAdd,null);
  assert.equal(planFuel({...ctx,pitEnabled:true,tank:null}).pitAdd,null);
  const p=planFuel({...ctx,tank:16,pitEnabled:true},{margin:0});
  assert.equal(p.pitAdd,1);
  assert.equal(p.pitPhysicalShortfall,4);
});
function renderer(){
  let fuelCb,cfgCb,designChange,design='classic';const packet=packets();
  const root={innerHTML:'',className:'',hidden:false,offsetWidth:300,offsetHeight:320,
    style:{setProperty(){},removeProperty(){}},classList:{add(x){if(x==='hidden')root.hidden=true;},remove(x){if(x==='hidden')root.hidden=false;}}};
  const context={timingReceiver:makeReceiver(),document:{getElementById:()=>root},window:{innerWidth:300,innerHeight:320,addEventListener(){}},
    planFuel,FUEL_DEFAULTS:{strategy:'avg3',margin:.5,planLaps:10},setupPage(){},getDesign:()=>design,onDesignChange(fn){designChange=fn},setInterval(){},
    connect(channel,cb){assert.equal(channel,'fuel');fuelCb=cb;},onFuelChange(cb){cfgCb=cb;}};
  vm.createContext(context);
  const js=fs.readFileSync(path.join(__dirname,'../overlays/fuel/fuel.js'),'utf8').replace(/^import .*\r?\n/gm,'');
  vm.runInContext(js,context);
  assert.equal(typeof designChange,'function');
  return {root,send:(m)=>fuelCb(packet(m)),config:cfgCb,theme:mode=>{design=mode;designChange(mode);}};
}
test('actual renderer: reserve-only, true shortage, sub-display deficit',()=>{
  const v=renderer();v.send(base);
  assert.match(v.root.innerHTML,/РЕЗЕРВ НИЖЕ ЦЕЛИ/);
  assert.doesNotMatch(v.root.innerHTML,/БОКСЫ · ЭТОТ КРУГ|НЕ ХВАТАЕТ/);
  assert.doesNotMatch(v.root.className,/low/);
  v.theme('redesign');assert.match(v.root.innerHTML,/РЕЗЕРВ НИЖЕ ЦЕЛИ/);assert.doesNotMatch(v.root.innerHTML,/БОКСЫ · ЭТОТ КРУГ|НЕ ХВАТАЕТ/);
  v.theme('classic');assert.match(v.root.innerHTML,/РЕЗЕРВ НИЖЕ ЦЕЛИ/);
  v.config({margin:0});v.send({...base,fuel:19.999});
  assert.match(v.root.innerHTML,/НЕ ХВАТАЕТ/);
  assert.match(v.root.innerHTML,/&lt;0\.1/);
  v.send({...base,fuel:19.999,source:'estimate',samples:0});
  assert.match(v.root.innerHTML,/ПРЕДВАРИТЕЛЬНАЯ ОЦЕНКА/);
  assert.doesNotMatch(v.root.innerHTML,/ДОЛИТЬ|БОКСЫ · ЭТОТ КРУГ/);
});
test('actual renderer: closing, finished, uncertain, disconnect, settings units independently',()=>{
  const v=renderer();v.config({margin:3,units:'gal'});
  v.send({...base,finishState:'closing',fuel:1,remLaps:.5,pitSelected:50,pitEnabled:true,onPitRoad:true});
  assert.match(v.root.innerHTML,/ХВАТИТ ДО ЛИНИИ/);
  assert.match(v.root.innerHTML,/gal/);
  assert.doesNotMatch(v.root.innerHTML,/ЭКОНОМИЯ|В меню боксов|ДОЛИТЬ/);
  v.send({...base,finishState:'finished',fuel:1});
  assert.match(v.root.innerHTML,/Гонка окончена/);
  assert.doesNotMatch(v.root.innerHTML,/ЭКОНОМИЯ|В меню боксов|ДОЛИТЬ/);
  v.send({...base,finishState:'uncertain'});
  assert.match(v.root.innerHTML,/Финиш уточняется/);
  v.send({...base,stale:true});
  assert.equal(v.root.hidden,true);
});

test('actual renderer: low physical tank and sufficient closing distance remain distinct',()=>{
  const v=renderer();v.send({...base,perLap:3,usage:{avg3:3},fuel:.7,tank:50,lapPct:.8,remLaps:.2,finishState:'closing'});
  assert.match(v.root.innerHTML,/ХВАТИТ ДО ЛИНИИ/);
  assert.match(v.root.className,/warn/);
  assert.doesNotMatch(v.root.className,/low|pitnow/);
  assert.match(v.root.innerHTML,/tank tank-low/);
  assert.match(v.root.innerHTML,/МАЛО В БАКЕ/);
  v.send({...base,perLap:3,usage:{avg3:3},fuel:.5,tank:50,lapPct:.8,remLaps:.2,finishState:'closing'});
  assert.match(v.root.className,/low/);assert.match(v.root.innerHTML,/НЕ ХВАТАЕТ ДО ЛИНИИ/);
  v.send({...base,perLap:3,usage:{avg3:3},fuel:.7,tank:50,source:'estimate',samples:0});
  assert.match(v.root.className,/low/);assert.match(v.root.innerHTML,/МАЛО В БАКЕ/);
});
