const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const L=require('../src/main/layouts');
const config=require('../src/main/config');
const {LayoutState}=require('../src/main/state');
const {buildRadar,buildRadarBars,CAR_LENGTH}=require('../src/model/radar');
const root=path.join(__dirname,'..','overlays');
const source=name=>fs.readFileSync(path.join(root,name),'utf8');
const helper=vm.runInNewContext(source('common/radar-visibility.js').replace(/\bexport /g,'')+'\n({normalizeRadarOpts,longitudinalGap,spotterCount,radarVisibility})');
const opt={mode:'near',near:2,hideDelay:1,opacity:.6,range:15,idle:.35};
const model=(gap=null,extra={})=>({available:true,uncertain:false,carLength:4.6,left:[],right:[],spotter:true,sideSignal:{left:0,right:0},front:gap==null?null:{d:gap+4.6},rear:null,active:gap!=null,...extra});
const run=(old,m,t,o=opt,force=false)=>helper.radarVisibility(old,m,o,t,force);
test('Radar enters at 2 m, remains across threshold, exits only above +1 m continuously for delay',()=>{
  let s=run(null,model(2.01),0);assert.equal(s.visible,false);
  s=run(s,model(2),10);assert.equal(s.visible,true);assert.equal(s.alpha,.6);
  for(const [t,g] of [[100,1.9],[200,2.2],[300,3.0]]){s=run(s,model(g),t);assert.equal(s.visible,true);assert.equal(s.outsideSince,null);}
  s=run(s,model(3.1),400);assert.equal(s.outsideSince,400);
  s=run(s,model(3.01),1399);assert.equal(s.visible,true);
  s=run(s,model(3.0),1400);assert.equal(s.outsideSince,null);
  s=run(s,model(3.01),1500);s=run(s,model(4),2499);assert.equal(s.visible,true);
  s=run(s,model(4),2500);assert.equal(s.visible,false);assert.equal(s.alpha,0);
});
test('Radar zero delay still honors strict 1 m hysteresis and nearest of front/rear',()=>{
  const o={...opt,hideDelay:0};
  let s=run(null,model(15,{rear:{d:-6.5}}),0,o);assert.equal(s.visible,true);
  s=run(s,model(3),1,o);assert.equal(s.visible,true);
  s=run(s,model(3.01),2,o);assert.equal(s.visible,false);
});
test('Trusted spotter signal activates independently; malformed/untrusted arrays never activate',()=>{
  for(const side of ['left','right']){
    const s=run(null,model(null,{sideSignal:{[side]:1},[side]:[{d:null,spotterOnly:true}]}),0);
    assert.equal(s.visible,true);
    const unavailable=run(null,model(null,{spotter:false,sideSignal:{[side]:1},[side]:[{d:0}]}),0);
    assert.equal(unavailable.visible,false);
    const fake=run(null,model(null,{[side]:[{d:0}],sideSignal:{}}),0);assert.equal(fake.visible,false);
  }
  assert.equal(run(null,model(null,{spotter:undefined,sideSignal:{left:1},left:[{d:0}]}),0).visible,false);
});
test('Missing/stale/uncertain resets; always preserves default proportional idle; force editor/preview overrides hide',()=>{
  let s=run(null,model(1),0);
  for(const m of [null,{stale:true,available:false},model(null,{available:false}),model(null,{uncertain:true}),{},model(null,{front:{d:NaN},uncertain:true})]){
    s=run(s,m,100);assert.equal(s.visible,false);assert.equal(s.alpha,0);assert.equal(s.outsideSince,null);
  }
  const always={...opt,mode:'always'};
  s=run(s,model(null),200,always);assert.equal(s.visible,true);assert.ok(Math.abs(s.alpha-.6*.35)<1e-8);
  s=run(s,model(30),201,always);assert.equal(s.alpha,.6);
  s=run(s,null,202,always);assert.equal(s.visible,false);
  s=run(s,null,203,opt,true);assert.equal(s.visible,true);assert.equal(s.noData,true);assert.equal(s.alpha,.6);
  s=run(s,model(5),204,opt,false);assert.equal(s.visible,false);
});
function race(lr=1,distances=[],length='4 km',extra={}){
  const ref={carIdx:0,inWorld:true,lapDistPct:.5,trackSurface:3,onPitRoad:false,pitKnown:true};
  return {source:'iracing',kind:'race',fuelSessionKey:'radar-fixture',trackKey:'qa',trackLength:length,ref,refIdx:0,vars:{PlayerCarIdx:0,LapDistPct:.5,PlayerTrackSurface:3,OnPitRoad:false,IsOnTrack:true,CarLeftRight:lr,...extra},cars:[ref,...distances.map((d,i)=>({carIdx:i+1,inWorld:true,trackSurface:3,onPitRoad:false,pitKnown:true,lapDistPct:d==null?NaN:.5+d/4000,classColor:'#abcdef'}))]};
}
test('Radar and Bars both honor actual categorical spotter counts without invented d',()=>{
  let r=buildRadar(race(2,[]));assert.equal(r.spotter,true);assert.deepEqual(r.sideSignal,{left:1,right:0});assert.equal(r.left[0].d,null);assert.equal(r.left[0].spotterOnly,true);
  assert.deepEqual(buildRadarBars(race(2,[])).left,[{spotterOnly:true,d:null}]);
  r=buildRadar(race(4,[-1,2]));assert.equal(r.left.length,1);assert.equal(r.right.length,1);assert.equal(r.left[0].d,null);assert.equal(r.right[0].d,null);assert.equal(r.front,null);assert.equal(r.rear,null);
  r=buildRadar(race(undefined,[6.6],undefined,{CarLeftRight:undefined}));assert.equal(r.spotter,false);assert.equal(r.left.length,0);assert.equal(r.right.length,0);assert.ok(Math.abs(helper.longitudinalGap(r.front,CAR_LENGTH)-2)<1e-8);
  r=buildRadar(race(3,[],'invalid'));assert.equal(r.right[0].d,null);assert.equal(r.available,true);
  r=buildRadar(race(2,[-2],'4 km',{IsReplayPlaying:true}));assert.equal(r.left.length,0);assert.equal(r.spotter,false);
  r=buildRadar(race(2,[-2],'4 km',{PlayerCarIdx:undefined}));assert.equal(r.left.length,0);assert.equal(r.spotter,false);
  r=buildRadar({...race(2,[-2]),source:'lmu',fuelSessionKey:JSON.stringify(['lmu',1,1,1])});assert.equal(r.left.length,0);assert.equal(r.spotter,false);
  r=buildRadar(race(undefined,[null],'4 km',{CarLeftRight:undefined}));assert.equal(r.available,false);assert.equal(r.uncertain,true);
});
// No side identity can be inferred from longitudinal ordering. Both
// subscriptions must remain independent and categorical across all calls.
test('Radar and Radar Bars subscriptions share only native counts, with no side history or identity',()=>{
  const a=buildRadar({...race(4,[-1,2]),fuelSessionKey:'circle-only'});
  const bars=buildRadarBars({...race(5,[-3,.5]),fuelSessionKey:'bars-only'});
  const b=buildRadar({...race(4,[-3,.5]),fuelSessionKey:'circle-only'});
  assert.deepEqual(a.left,b.left);assert.deepEqual(a.right,b.right);
  assert.equal(bars.left.length,2);assert.equal(bars.right.length,0);
  assert.ok([...a.left,...a.right,...bars.left].every(x=>x.d===null&&!Object.hasOwn(x,'idx')&&!Object.hasOwn(x,'color')));
});
test('Radar config migration, patch clamping, independent variation, persisted roundtrip',t=>{
  const parent=fs.realpathSync(path.join(__dirname,'..','node_modules','.cache'));
  const dir=fs.mkdtempSync(path.join(parent,'overlap-radar-qa-'));
  t.after(()=>{const actual=fs.realpathSync(dir);assert.equal(path.dirname(actual),parent);assert.match(path.basename(actual),/^overlap-radar-qa-/);fs.rmSync(actual,{recursive:true,force:true});});
  const old=L.createOverlay('radar');for(const k of ['radarMode','radarOpacity','radarNear','radarHideDelay'])delete old[k];
  old.radarRange=12;old.radarIdle=.27;
  const layout=L.createLayout('Radar QA',[old]);layout.variations={race:{enabled:true,overlays:[{...old,radarMode:'invalid',radarOpacity:9,radarNear:99,radarHideDelay:-4}]}};
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({layouts:[layout]}));
  const cfg=config.load(dir), l=cfg.layouts[0], base=l.overlays.find(o=>o.type==='radar'), variant=l.variations.race.overlays.find(o=>o.type==='radar');
  assert.equal(base.radarMode,'always');assert.equal(base.radarRange,12);assert.equal(base.radarIdle,.27);assert.equal(base.radarNear,2);assert.equal(base.radarHideDelay,1);
  assert.equal(variant.radarNear,12);assert.equal(variant.radarOpacity,1);assert.equal(variant.radarHideDelay,0);
  const state=new LayoutState(cfg,()=>{});
  state.apply({type:'overlay.update',layoutId:l.id,variation:'base',overlayId:base.id,patch:{radarMode:'near',radarRange:8,radarNear:99,radarOpacity:-1,radarHideDelay:2.6,radarDist:false,radarClass:true}});
  assert.equal(base.radarNear,8);assert.equal(base.radarHideDelay,2.5);
  assert.equal(variant.radarMode,'always');cfg.flush();
  const after=config.load(dir).layouts[0].overlays.find(o=>o.type==='radar');
  assert.deepEqual(L.radarOptions(after),{range:8,idle:.27,dist:false,cls:true,mode:'near',opacity:.1,near:8,hideDelay:2.5});
});
function dom(name='div'){
  const attrs={},classes=new Set(),children=[];
  return {name,attrs,children,dataset:{},style:{setProperty(){},removeProperty(){}},textContent:'',classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k),toggle:(k,on)=>on?classes.add(k):classes.delete(k)},
    appendChild(n){children.push(n);return n;},setAttribute(k,v){attrs[k]=String(v);},addEventListener(){},querySelector(){return null;}};
}
function env(search='',bridge=false){
  const box=dom(),body=dom(),doc=dom();let socket,watch,settings,post,now=0;const packet=packets();
  const c={...helper,timingReceiver:makeReceiver(()=>now),URLSearchParams,performance:{now:()=>now},setInterval:fn=>watch=fn,setTimeout(){},WebSocket:class{constructor(){socket=this;}}, 
    getComputedStyle:()=>({getPropertyValue:()=>''}),location:{search,origin:'http://127.0.0.1:8900',host:'127.0.0.1:8900'},
    document:{body,documentElement:doc,getElementById:()=>box,createElementNS:(_ns,n)=>dom(n),createElement:dom,querySelector:()=>null},
    window:{parent:{postMessage(){}},innerWidth:250,innerHeight:250,addEventListener:(k,fn)=>{if(k==='message')post=fn;},overlayBridge:bridge?{onSettings:fn=>settings=fn}:null}};
  vm.createContext(c);
  vm.runInContext(source('common/overlay.js').replace(/^import .*$/gm,'').replace(/\bexport /g,''),c);
  vm.runInContext(source('radar/radar.js').replace(/^import .*$/gm,''),c);
  return {box,ctx:c,frame(m,t=0){now=t;socket.onmessage({data:JSON.stringify(packet(m))});},advance(t){now=t;watch();},close(t){now=t;socket.onclose();},
    settings:s=>settings(s),post:(d,source=c.window.parent,origin=c.location.origin)=>post({origin,source,data:d}),nodes(name){const arr=[];const walk=e=>{if(e.name===name)arr.push(e);for(const n of e.children)walk(n);};walk(box);return arr;}};
}
test('Radar actual browser modules: URL clamps, IPC updates, no side metres, stale timer and explicit preview',()=>{
  const e=env('?mode=near&range=8&near=99&hideDelay=0&opacity=.5&dist=1');
  const o=vm.runInContext('getFlagOpts()',e.ctx);
  assert.equal(o.near,8);assert.equal(o.hideDelay,0);assert.equal(o.opacity,.5);
  const side={...model(null,{sideSignal:{left:1,right:1},left:[{d:-2}],right:[{d:null,spotterOnly:true}]})};
  const exposed=()=>e.nodes('g').filter(n=>n.attrs.role==='img'&&n.attrs['aria-hidden']==='false');
  e.frame(side);assert.ok(e.box.classList.contains('radar-visible'));assert.equal(exposed().length,2);
  assert.ok(e.nodes('text').every(n=>!n.textContent.includes('м')));
  e.frame(model(1),100);assert.ok(e.nodes('text').some(n=>n.textContent==='≈1.0 м'));assert.equal(exposed().length,0);
  e.advance(1101);assert.equal(e.box.style.opacity,'0');assert.ok(e.nodes('text').every(n=>!n.textContent.includes('м')));
  e.frame(side,1300);assert.equal(exposed().length,2);e.close(1301);assert.equal(e.box.style.opacity,'0');assert.equal(exposed().length,0);
  const b=env('',true);
  b.settings({editing:false,bgOpacity:.8,radar:{mode:'near',range:12,near:2,hideDelay:0,opacity:.7}});
  b.frame(model(10),100);assert.equal(b.box.style.opacity,'0');
  b.settings({editing:true,bgOpacity:.8,radar:{mode:'near',opacity:.7}});assert.equal(b.box.style.opacity,'0.7');
  b.settings({editing:false,bgOpacity:.8,radar:{mode:'near',opacity:.7}});assert.equal(b.box.style.opacity,'0');
  b.post({svoyFlag:{mode:'always',opacity:.3}});assert.equal(b.box.style.opacity,'0.3');
  const p=env('?mode=near&radarPreview=1&opacity=.4');assert.equal(p.box.style.opacity,'0.4');
  const obs=env('?mode=near&force=1&preview=1');assert.equal(obs.box.style.opacity,'0');
});

test('Radar theme switch is presentation-only: Classic honest longitudinal label; Quiet Cars count, no metres, support and stale',()=>{
  const e=env('?design=classic&mode=always&dist=1');
  e.frame(model(1),100);
  const metres=()=>e.nodes('text').filter(n=>n.textContent.includes(' м'));
  const glyphs=()=>e.nodes('g').filter(n=>n.attrs.role==='img'&&n.attrs['aria-hidden']==='false');
  const cap=()=>e.nodes('text').find(n=>n.attrs.class==='quiet-capability');
  assert.equal(metres().length,1);const alpha=e.box.style.opacity;
  e.post({svoyDesign:'redesign'},{},e.ctx.location.origin);assert.equal(metres().length,1);
  e.post({svoyDesign:'redesign'},e.ctx.window.parent,'http://other.invalid');assert.equal(metres().length,1);
  e.post({svoyDesign:'redesign'});assert.equal(metres().length,0);assert.equal(e.box.style.opacity,alpha);
  e.post({svoyDesign:'classic'});assert.equal(metres().length,1);assert.equal(e.box.style.opacity,alpha);
  e.post({svoyDesign:'redesign'});
  e.frame(model(1,{sideSignal:{left:2,right:1},left:[{d:2},{d:-2}],right:[{d:null,spotterOnly:true}]}),150);
  assert.equal(glyphs().length,3);assert.equal(metres().length,0);
  const cars=e.nodes('g').filter(n=>n.attrs.class==='quiet-car quiet-side');
  assert.deepEqual(cars.map(n=>n.attrs.transform),['translate(65 100)','translate(39 100)','translate(135 100)','translate(161 100)']);
  e.frame(model(1,{spotter:false,sideSignal:{left:null,right:null}}),200);
  assert.equal(glyphs().length,0);assert.equal(cap().attrs.opacity,'1');assert.equal(metres().length,0);
  e.advance(1301);assert.equal(e.box.style.opacity,'0');assert.equal(cap().attrs.opacity,'0');assert.equal(metres().length,0);
  e.post({svoyDesign:'classic'});assert.equal(metres().length,0);assert.equal(e.box.style.opacity,'0');
});
