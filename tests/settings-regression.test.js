
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../src/main/config');
const { LayoutState } = require('../src/main/state');
const { OVERLAY_TYPES } = require('../src/main/layouts');

function setup(t, saved = undefined) {
  const parent=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(parent,'overlap-settings-qa-'));
  if(saved!==undefined)fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify(saved));
  const cfg=config.load(dir);
  t.after(()=>{
    cfg.flush();
    const actual=fs.realpathSync(dir);
    assert.equal(path.dirname(actual).toLowerCase(),parent.toLowerCase());
    assert.match(path.basename(actual),/^overlap-settings-qa-/);
    fs.rmSync(actual,{recursive:true,force:true});
  });
  return {cfg,dir,state:new LayoutState(cfg,()=>{})};
}
function overlayIds(list){return new Set(list.map(o=>o.id));}

test('Malformed config root null falls back to defaults and preserves the invalid input',t=>{
  const {cfg,dir}=setup(t,null);
  assert.equal(cfg.demo,'auto');assert.equal(cfg.game,'iracing');assert.equal(cfg.locked,true);
  assert.ok(cfg.layouts.length>=1);
  assert.equal(fs.readFileSync(path.join(dir,'config.bad.json'),'utf8'),'null');
  cfg.save();cfg.flush();
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8')).layouts.length);
});

test('Config repairs missing/invalid layout entries, overlay geometry and app values instead of crashing',t=>{
  const {cfg}=setup(t,{
    port:-1,demo:'bogus',game:'invalid',locked:'yes',onlyWhenFocused:0,
    layouts:[null,42,{id:'qa',name:'QA',overlays:[null,{type:'nonsense'},{type:'relative',id:'rel',enabled:'yes',width:-30,height:0,x:null,y:'bad'}],
      variations:{race:{enabled:true,overlays:[null,{type:'relative',id:'rel'}]},invalid:{enabled:true,overlays:[]}},
      carFilter:null,sessionTypes:[]}]
  });
  assert.equal(cfg.port,8900);assert.equal(cfg.demo,'auto');assert.equal(cfg.game,'iracing');assert.equal(cfg.locked,true);assert.equal(cfg.onlyWhenFocused,true);
  assert.equal(cfg.layouts.length,1);const l=cfg.layouts[0];
  assert.ok(l.overlays.every(o=>o&&Object.hasOwn(OVERLAY_TYPES,o.type)));
  const rel=l.overlays.find(o=>o.type==='relative');
  assert.ok(Number.isFinite(rel.x)&&Number.isFinite(rel.y)&&rel.width>0&&rel.height>0);
  assert.equal(typeof rel.enabled,'boolean');assert.deepEqual(l.carFilter,{type:'all',values:[]});
  assert.deepEqual(l.sessionTypes,['all']);assert.ok(!l.variations.invalid);
});

test('Duplicated layouts get unique overlay identities across layouts and share identities within their own variants',t=>{
  const {cfg,state}=setup(t);
  const original=cfg.layouts[0];
  state.apply({type:'variation.enable',layoutId:original.id,variation:'race'});
  state.apply({type:'layout.duplicate',id:original.id});
  const copy=cfg.layouts.find(l=>l.id!==original.id);
  assert.ok(copy);assert.notEqual(copy.id,original.id);
  const sourceIds=overlayIds(original.overlays),copyIds=overlayIds(copy.overlays);
  assert.ok([...copyIds].every(id=>!sourceIds.has(id)));assert.equal(copyIds.size,copy.overlays.length);
  for(const o of copy.overlays){
    const variant=copy.variations.race.overlays.find(v=>v.type===o.type);
    assert.equal(variant.id,o.id);
  }
  assert.ok(!copy.isDefault);
});

test('Repeated variation.enable is idempotent and preserves separate customized values',t=>{
  const {cfg,state}=setup(t);const l=cfg.layouts[0],base=l.overlays.find(o=>o.type==='relative');
  const activate={type:'variation.enable',layoutId:l.id,variation:'race'};
  state.apply(activate);
  const rel=l.variations.race.overlays.find(o=>o.type==='relative');
  state.apply({type:'overlay.update',layoutId:l.id,variation:'race',overlayId:rel.id,patch:{scale:1.75,name:'QA variant'}});
  state.apply(activate);
  const retained=l.variations.race.overlays.find(o=>o.type==='relative');
  assert.equal(retained.scale,1.75);assert.equal(retained.name,'QA variant');assert.equal(retained.id,base.id);
  assert.notEqual(base.scale,retained.scale);assert.notEqual(base.name,retained.name);
});

test('Invalid app.set values do not change game, demo or boolean settings',t=>{
  const {cfg,state}=setup(t,{game:'iracing',demo:'on',autoSwitch:true,locked:true,autoUpdate:false,freezePitProgress:false});
  const before=Object.fromEntries(['game','demo','autoSwitch','locked','autoUpdate','freezePitProgress'].map(k=>[k,cfg[k]]));
  for(const invalidGame of ['no-such-game','constructor','toString']){
    state.apply({type:'app.set',game:invalidGame,demo:'fake',locked:'off',autoUpdate:1,autoSwitch:'false',freezePitProgress:'yes'});
    for(const [k,v] of Object.entries(before))assert.equal(cfg[k],v,'Ignored malformed '+k+' / '+invalidGame);
  }
});

