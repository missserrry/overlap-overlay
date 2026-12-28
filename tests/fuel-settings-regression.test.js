// Settings regression: real config loader and LayoutState update/save/reload on
// an isolated temp profile. No Electron, actual profile, or game state.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const L=require('../src/main/layouts');
const config=require('../src/main/config');
const {LayoutState}=require('../src/main/state');
const {planFuel}=require('../overlays/common/fuel-planner.js');

test('schema honors declared fractional and integer steps, valid/default bounds',()=>{
  const margin=x=>L.normalizeFuel({}, {margin:x}).margin;
  assert.equal(L.normalizeFuel().margin,.5);
  for(const x of [0,.5,1,1.5,2,2.5,3])assert.equal(margin(x),x);
  assert.equal(margin(-5),0);
  assert.equal(margin(9),3);
  assert.equal(margin(NaN),.5);
  assert.equal(margin(.7),.5);
  assert.equal(margin(.8),1);
  assert.equal(L.normalizeDash({'dots.count':9})['dots.count'],9);
  assert.equal(L.normalizeDash({'dots.count':10})['dots.count'],9);
  assert.equal(L.normalizeAbs({hold:250}).hold,250);
  assert.equal(L.normalizeTraffic({range:35}).range,35);
  assert.equal(L.normalizeFuel({planLaps:10.4}).planLaps,10);
});

test('legacy saved margin 0.5 and variation 1.5 survive config load, runtime update, save and reload',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'overlap-fuel-margin-qa-'));
  const file=path.join(dir,'config.json');
  const base=L.createOverlay('fuel'),variation={...base,fuel:{...base.fuel,margin:1.5}};
  base.fuel.margin=.5;
  const layout=L.createLayout('Synthetic Fuel QA',[base]);
  layout.variations.race={enabled:true,overlays:[variation]};
  const raw={game:'iracing',layouts:[layout],activeLayoutId:layout.id};
  fs.writeFileSync(file,JSON.stringify(raw));
  // Clean up exact files from the unique fixture; no broad/recursive deletion.
  let cfg;
  t.after(()=>{
    cfg?.flush();
    for(const f of [file,file+'.tmp'])if(fs.existsSync(f))fs.unlinkSync(f);
    fs.rmdirSync(dir);
  });
  cfg=config.load(dir);
  const loaded=cfg.layouts.find(l=>l.id===layout.id);
  const fuel=loaded.overlays.find(o=>o.type==='fuel');
  const raceFuel=loaded.variations.race.overlays.find(o=>o.type==='fuel');
  assert.equal(fuel.fuel.margin,.5);
  assert.equal(raceFuel.fuel.margin,1.5);
  const state=new LayoutState(cfg,()=>{});
  const update=(margin,variation)=>state.apply({type:'overlay.update',layoutId:loaded.id,overlayId:fuel.id,variation,patch:{fuel:{margin}}});
  update(2.5); assert.equal(fuel.fuel.margin,2.5);assert.equal(raceFuel.fuel.margin,1.5);
  update(.5);update(1.5,'race');
  assert.equal(fuel.fuel.margin,.5);assert.equal(raceFuel.fuel.margin,1.5);
  cfg.flush();
  const disk=JSON.parse(fs.readFileSync(file,'utf8')).layouts.find(l=>l.id===loaded.id);
  assert.equal(disk.overlays.find(o=>o.type==='fuel').fuel.margin,.5);
  assert.equal(disk.variations.race.overlays.find(o=>o.type==='fuel').fuel.margin,1.5);
  const reloaded=config.load(dir).layouts.find(l=>l.id===loaded.id);
  const savedBase=reloaded.overlays.find(o=>o.type==='fuel').fuel;
  const savedVariant=reloaded.variations.race.overlays.find(o=>o.type==='fuel').fuel;
  assert.equal(savedBase.margin,.5);assert.equal(savedVariant.margin,1.5);
  // Same observation and two settings instances, with stored values unchanged.
  const frame={active:true,available:true,kind:'race',fuel:20,tank:50,lapPct:0,perLap:2,source:'laps',samples:5,distanceReliable:true,remLaps:10};
  assert.equal(planFuel(frame,savedBase).targetReserve,1);
  assert.equal(planFuel(frame,savedVariant).targetReserve,3);
});
