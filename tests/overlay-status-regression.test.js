const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildPit } = require('../src/model/pitlimit');
const { ForecastTracker } = require('../src/model/forecast');
const { buildTraffic } = require('../src/model/traffic');
const { planFuel, FUEL_DEFAULTS } = require('../overlays/common/fuel-planner.js');

const pitRace = (vars={}, opts={}) => ({
  kind:'race', refIdx:0, trackLength:'4 km', fuelSessionKey:'pit-test', ref:{inWorld:true,carIdx:0,onPitRoad:true},
  vars:{PlayerCarIdx:0,CarIdxTrackSurface:[2],OnPitRoad:true,IsOnTrack:true,LapDistPct:.1,Lap:1,LapCompleted:0,SessionTime:0,...vars},pitSpeedLimit:'60 kph',...opts,
});
test('Pit Limiter does not fabricate zero speed or limiter status',()=>{
  const r=buildPit(pitRace(),1000);
  assert.equal(r.speed,null); assert.equal(r.limiter,null); assert.equal(r.overSpeed,null);
  const known=buildPit(pitRace({Speed:20,EngineWarnings:16,SessionTime:.05,LapDistPct:.1001}),1050);
  assert.equal(known.speed,72); assert.equal(known.limiter,true); assert.equal(known.overSpeed,12);
  assert.equal(buildPit(pitRace({Speed:20,SessionTime:.1,LapDistPct:.1002},{pitSpeedLimit:null}),1100).overSpeed,null);
});
test('Pit Limiter cannot retain a stale exit condition on session change',()=>{
  buildPit(pitRace({Speed:10,SessionTime:2,LapDistPct:.1}),2000);
  const end=pitRace({Speed:20,CarIdxTrackSurface:[3],OnPitRoad:false,SessionTime:2.1,LapDistPct:.1002},{ref:{inWorld:true,carIdx:0,onPitRoad:false}});
  assert.equal(buildPit(end,2100).mode,'exit');
  assert.equal(buildPit({...end,fuelSessionKey:'pit-new'},2150).mode,'hidden');
});

function forecast(t=0,s=1){
  return {connected:true,source:'iracing',sessionVersion:1,vars:{SessionTime:t,SessionTimeOfDay:50000+t*2,SessionNum:s,Precipitation:0},
  session:{WeekendInfo:{SubSessionID:1,TrackID:1},WeatherForecast:[{SessionTimeSeconds:900,RainProbability:.9},{SessionTimeSeconds:1800,RainProbability:.15}]}};
}
test('Forecast future-only interval is not current and session-relative times use real seconds',()=>{
  const f=new ForecastTracker();
  f.update(forecast()); f.update(forecast(20));
  const m=f.frame();
  assert.equal(m.anchor,'session');assert.equal(m.mult,1);assert.equal(m.multKnown,true);
  assert.equal(m.entries[0].current,false);assert.equal(m.entries[0].inMin,880/60);
  f.update(forecast(960));
  assert.equal(f.frame().entries[0].current,true);assert.equal(f.frame().entries[1].current,false);
});
test('Forecast clears state across disconnect and session change',()=>{
  const f=new ForecastTracker(); f.update(forecast()); f.update(forecast(20)); assert.equal(f.mult,2);
  f.update({connected:false}); assert.equal(f.frame().active,false);assert.equal(f.mult,null);
  f.update(forecast(0,2)); assert.equal(f.samples.length,1);assert.equal(f.mult,null);
});
function car(classId,p,s,lap){return {carIdx:classId-1,classId,lapDistPct:p,trackSpeed:s,classEstLap:lap,inWorld:true,trackSurface:3,onPitRoad:false,pitKnown:true,className:'GT',number:'1'};}
function traffic(ref,other,trackLength='4 km'){return buildTraffic({source:'iracing',ref,cars:[ref,other],trackLength,classes:new Map([[1,{}],[2,{}]]),vars:{PlayerCarIdx:ref.carIdx,LapDistPct:ref.lapDistPct,IsOnTrack:true,PlayerTrackSurface:3,OnPitRoad:false}});}
test('Traffic ETA differs from time gap and is not predicted at equal measured speeds',()=>{
  let r=traffic(car(1,.2,10,100),car(2,.19,20,90));
  assert.ok(Math.abs(r.behind.eta-4)<1e-8);assert.ok(Math.abs(r.behind.distanceM-40)<1e-8);
  assert.equal(r.behind.method,'closing-rate');assert.equal(r.behind.estimated,true);
  r=traffic(car(1,.2,20,100),car(2,.19,20,90));assert.equal(r.behind,null);
  r=traffic(car(1,.2,null,100),car(2,.19,null,90));assert.equal(r.behind.method,'lap-pace');
  r=traffic(car(1,.2,null,null),car(2,.19,null,null));assert.equal(r.behind,null);
  r=traffic(car(1,.2,null,100),car(2,.19,null,90),null);assert.equal(r.behind.distanceM,null);
});
function widget(kind,change){
  const root={classList:{add(){},remove(){}},style:{setProperty(){},removeProperty(){}},offsetWidth:300,offsetHeight:200,innerHTML:'',className:''};
  let onData,onCfg;const packet=packets();
  const source=fs.readFileSync(path.join(__dirname,'..','overlays',kind,kind+'.js'),'utf8').replace(/^import .*?;\r?\n/gm,'');
  const ctx={getDesign:()=> 'classic',onDesignChange(){},timingReceiver:makeReceiver(),performance:{now:()=>0},document:{getElementById(){return root;}},window:{innerWidth:300,innerHeight:200,addEventListener(){}},
  setupPage(){return new URLSearchParams();},connect(_,cb){onData=cb;},setInterval(){},planFuel,FUEL_DEFAULTS,[change](cb){onCfg=cb;}};
  vm.runInNewContext(source,ctx,{filename:kind+'.js'});
  return {root, data(m){onData(packet(m));return root;},settings(m){onCfg(m);}};
}
test('Fuel hero and saving target share the explicit reserve without fabricating a physical deficit',()=>{
  const w=widget('fuel','onFuelChange');w.settings({margin:0,units:'L'});
  const frame={active:true,available:true,kind:'race',fuel:20.4,tank:60,perLap:2,source:'laps',samples:3,rateReliable:true,distanceReliable:true,remLaps:10,lapPct:0,lapUsed:0};
  let root=w.data(frame);
  assert.match(root.innerHTML,/\u0425\u0412\u0410\u0422\u0418\u0422 \u0414\u041e \u0424\u0418\u041d\u0418\u0428\u0410/);assert.match(root.innerHTML,/\u042d\u043a\u043e\u043d\u043e\u043c\u0438\u0442\u044c \u043d\u0435 \u043d\u0443\u0436\u043d\u043e/);assert.match(root.innerHTML,/2\.04 L\/\u043a\u0440/);
  w.settings({margin:.5,units:'L'});
  assert.match(root.innerHTML,/\u0420\u0415\u0417\u0415\u0420\u0412 \u041d\u0418\u0416\u0415 \u0426\u0415\u041b\u0418/);assert.doesNotMatch(root.innerHTML,/\u041d\u0415 \u0425\u0412\u0410\u0422\u0410\u0415\u0422/);assert.match(root.innerHTML,/1\.94 L\/\u043a\u0440/);assert.match(root.innerHTML,/0\.6/);
  root=w.data({...frame,fuel:21});assert.match(root.innerHTML,/\u042d\u043a\u043e\u043d\u043e\u043c\u0438\u0442\u044c \u043d\u0435 \u043d\u0443\u0436\u043d\u043e/);assert.match(root.innerHTML,/2\.00 L\/\u043a\u0440/);
  root=w.data({...frame,fuel:19.8});assert.match(root.innerHTML,/\u041d\u0415 \u0425\u0412\u0410\u0422\u0410\u0415\u0422/);assert.match(root.innerHTML,/1\.89 L\/\u043a\u0440/);
});
test('Pit Limiter renderer flags overspeed with limiter on and unknown data neutrally',()=>{
  const w=widget('pitlimit','onPitChange');
  let root=w.data({active:true,mode:'limit',speed:72,limit:60,limiter:true});
  assert.equal(root.className,'pl bad');
  w.settings({units:'mph'});root=w.data({active:true,mode:'limit',speed:72,limit:60,limiter:true});
  assert.match(root.innerHTML,/<b>45<\/b><small>mph/);
  root=w.data({active:true,mode:'limit',speed:60.5,limit:60,limiter:true});assert.equal(root.className,'pl');
  root=w.data({active:true,mode:'limit',speed:null,limit:60,limiter:null});assert.equal(root.className,'pl unknown');
  root=w.data({active:true,mode:'limit',speed:72,limit:null,limiter:true});assert.equal(root.className,'pl unknown');
});
test('Forecast renderer cannot call +15-minute prediction current',()=>{
  const w=widget('forecast','onForecastChange');
  const root=w.data({active:true,available:true,precipNow:0,wetness:1,multKnown:true,entries:[{current:false,inMin:15,rain:90,temp:20}]});
  assert.match(root.innerHTML,/\+15 \u043c\u0438\u043d/);
  assert.doesNotMatch(root.innerHTML,/\u0441\u0435\u0439\u0447\u0430\u0441/);
});
test('Traffic renderer labels projection and hides unknown ETA',()=>{
  const w=widget('traffic','onTrafficChange');
  const root=w.data({active:true,behind:{eta:4,className:'GT',estimated:true,method:'closing-rate'}});
  assert.match(root.innerHTML,/\u22484\.0/);
});
