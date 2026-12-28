const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {LapClock}=require('../src/model/lapclock');
const {buildRaceState}=require('../src/model/race');
const {buildSectors}=require('../src/model/sectors');
const near=(a,b,e=1e-6)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=e,a+' vs '+b);
const cuts=[0,.4,.7].map((SectorStartPct,SectorNum)=>({SectorStartPct,SectorNum}));
function frame(t,{p=(t%100)/100,lap=Math.floor(t/100)+1,current=t%100,vars={},ref={},race={}}={}){
  return {source:'iracing',kind:'race',fuelSessionKey:'r2',trackKey:'local|long',trackLength:'2 km',sectorsInfo:cuts,classes:new Map(),
    ref:{carIdx:0,userId:17,name:'test driver',carId:'test car',number:'1',classId:1,inWorld:true,lap,rawLap:lap,lapCompleted:lap-1,lapDistPct:p,onPitRoad:false,pitKnown:true,trackSurface:3,...ref},
    vars:{PlayerCarIdx:0,SessionNum:0,SessionState:4,SessionTime:t,LapCurrentLapTime:current,LapBestLapTime:100,LapBestLap:1,LapLastLapTime:100,
      LapDeltaToBestLap:14*p,LapDeltaToBestLap_OK:true,LapDeltaToSessionBestLap:2*p,LapDeltaToSessionBestLap_OK:true,
      IsOnTrack:true,CarIdxTrackSurface:[3],PlayerCarMyIncidentCount:0,...vars},...race};
}
function run(c,a,b,opts=()=>({})){let s;for(let i=Math.round(a*10);i<=Math.round(b*10);i++)s=c.tick(frame(i/10,opts(i/10)));return s;}
test('early timer reset is pending until physical line; preserves exact old measured lap and next lap',()=>{
  const c=new LapClock();run(c,0,99.8,()=>({vars:{LapLastLapTime:101}}));
  let s=c.tick(frame(99.9,{current:0,vars:{LapLastLapTime:99.98,LapDeltaToSessionBestLap:0}}));
  assert.equal(s.timerPending,'early');assert.equal(s.last,null);assert.equal(s.history.length,0);assert.equal(s.predict,null);
  s=c.tick(frame(100,{current:.1,vars:{LapLastLapTime:99.98,LapCompleted:1}}));
  assert.equal(s.timerPending,null);near(s.last.time,100);assert.equal(s.last.clean,true);assert.equal(s.last.sectors.length,3);
  near(s.last.officialTime,99.98);near(s.last.deltas.session[0],.8);near(s.last.deltas.session[1],.6);assert.equal(s.last.deltas.session[2],null);
  s=c.tick(frame(100.1,{current:.1}));s=c.tick(frame(100.2,{current:.2}));
  assert.equal(s.valid,true);near(s.sectorTime,.2);near(s.lapTime,.2);assert.equal(s.history.length,1);
  s=run(c,100.3,200);near(s.last.time,100);assert.equal(s.history.length,2);
});
test('late timer reset keeps completed old lap and does not invalidate new full lap',()=>{
  const c=new LapClock();run(c,0,99.9);
  let s=c.tick(frame(100,{current:100}));assert.equal(s.timerPending,'late');near(s.last.time,100);assert.equal(s.last.clean,true);assert.equal(s.predict,null);
  s=c.tick(frame(100.1,{current:0}));assert.equal(s.timerPending,null);assert.equal(s.valid,true);
  s=c.tick(frame(100.2));near(s.sectorTime,.2);assert.equal(s.history.length,1);
  s=run(c,100.3,200);near(s.last.time,100);assert.equal(s.last.clean,true);assert.equal(s.history.length,2);
});
test('early reset that does not reach physical wrap before deadline never seeds a reference',()=>{
  const c=new LapClock();run(c,0,99.8);
  assert.equal(c.tick(frame(99.9,{current:0})).timerPending,'early');
  for(let i=1000;i<=1006;i++)c.tick(frame(i/10,{p:.9992,lap:1,current:i/10-99.9}));
  let s=c.cache;assert.equal(s.timerPending,null);assert.equal(s.valid,false);assert.equal(s.last,null);assert.equal(s.best,null);assert.equal(s.lapTime,null);
  s=c.tick(frame(100.7,{p:0,lap:2,current:.1}));assert.equal(s.last,null);assert.equal(s.history.length,0);assert.equal(s.valid,true);
});
test('near-line pending cannot legitimize impossible jump or contradictory counter',()=>{
  for(const what of ['jump','counter']){
    const c=new LapClock();run(c,0,99.8);c.tick(frame(99.9,{current:0}));
    const s=c.tick(frame(100,{p:what==='jump'?.2:0,lap:what==='counter'?4:2,current:.1}));
    assert.equal(s.timerPending,null);assert.equal(s.valid,false);assert.equal(s.best,null);assert.equal(s.history.length,0);
  }
});
test('far timer reset and transient near-line old timer reversion invalidate the attempt',()=>{
  const c=new LapClock();run(c,0,42);
  let s=c.tick(frame(42.1,{current:.02}));assert.equal(s.valid,false);assert.equal(s.timerPending,null);assert.equal(s.lapTime,null);
  const d=new LapClock();run(d,0,99.8);d.tick(frame(99.9,{current:0}));
  s=d.tick(frame(99.95,{current:99.95}));assert.equal(s.valid,false);assert.equal(s.last,null);
});
test('late timer never resolving past bounded window invalidates only next lap',()=>{
  const c=new LapClock();run(c,0,99.9);c.tick(frame(100,{current:100}));
  let s;for(let i=1001;i<=1006;i++)s=c.tick(frame(i/10,{current:i/10}));
  assert.equal(s.valid,false);assert.equal(s.timerPending,null);near(s.last.time,100);near(s.best.time,100);
  assert.equal(s.history.length,1);assert.equal(s.lapTime,null);assert.equal(s.predict,null);
});
test('duplicate packets do not advance pending transition, rewind clears it',()=>{
  const c=new LapClock();run(c,0,99.8);const early=frame(99.9,{current:0});
  const first=c.tick(early);for(let i=0;i<200;i++)assert.equal(c.tick(early),first);
  assert.equal(first.timerPending,'early');assert.equal(c.history.length,0);
  const s=c.tick(frame(2,{p:.02,lap:1,current:2}));assert.equal(s.timerPending,null);assert.equal(s.history.length,0);assert.equal(s.valid,false);
});
test('stationary immediately after real wrap does not repeatedly re-anchor lap time',()=>{
  const c=new LapClock();run(c,0,100);
  let s=c.tick(frame(100.1,{p:0,current:0}));near(s.lapTime,.1);
  s=c.tick(frame(100.2,{p:0,current:0}));near(s.lapTime,.2);assert.equal(s.history.length,1);
  s=c.tick(frame(100.3,{p:.001,current:.1}));near(s.lapTime,.3);assert.equal(s.valid,true);
});
test('irregular native-like timing at nonuniform physical splits: early and late .36s transition',()=>{
  const durations=[21.37,34.8,28.13],starts=[0,.23,.61,1],total=84.3;
  function progress(t){let n=0,base=0;while(n<2&&t>=base+durations[n]){base+=durations[n];n++;}
    return starts[n]+(starts[n+1]-starts[n])*(t-base)/durations[n];}
  for(const offset of [-.1,.36]){
    const c=new LapClock();let s,idx=0,t=0;const dt=[.07,.11,.23,.17];const split=starts.slice(0,-1).map((SectorStartPct,SectorNum)=>({SectorStartPct,SectorNum}));
    for(;t<94;t=Number((t+dt[idx++%dt.length]).toFixed(6))){
      const lap=t<total?1:2,local=t-total*(lap-1),p=progress(local);
      const current=t<total+offset?t:t-total-offset;
      s=c.tick(frame(t,{p,lap,current,race:{sectorsInfo:split,trackLength:'3.9 km'}}));
    }
    assert.equal(s.valid,true,'offset '+offset);assert.equal(s.timerPending,null);near(s.last.time,total,.02);
    s.last.sectors.forEach((value,i)=>near(value,durations[i],.02));assert.equal(s.last.clean,true);near(s.lapTime,t-dt[(idx-1)%dt.length]-total,.02);
  }
});
test('responsive renderer keeps current full number atoms visible and restores cap on resize without WS',()=>{
  const source=name=>fs.readFileSync(path.join(__dirname,'../overlays',name),'utf8');
  const formatDelta=vm.runInNewContext(source('common/delta.js').replace('export function','function')+'\nformatDelta');
  const timingReceiver=vm.runInNewContext(source('common/timing-freshness.js').replace('export function','function')+'\ntimingReceiver',{performance});
  let fsPx=14,deliver,settings,resize,seq=0;
  function elem(kind='root'){
    const items={},list=new Set();let txt='';
    const el={style:{setProperty(k,v){if(k==='--scale')fsPx=Number(v)*14;}},dataset:{},children:[],className:'',
      classList:{add(x){list.add(x);},remove(x){list.delete(x);},toggle(x,b){if(b)list.add(x);else list.delete(x);},contains(x){return list.has(x);}},
      appendChild(x){this.children.push(x);},querySelector(k){return items[k]||=elem(k);},setAttribute(){},
      getBoundingClientRect(){const f=kind==='.lbl'?.64:1.1;return{width:txt.length*fsPx*f*.68};}};
    Object.defineProperty(el,'textContent',{get(){return txt;},set(x){txt=x;if(x===''&&kind==='track')el.children=[];}});
    return el;
  }
  const page=elem(),track=elem('track'),doc=elem();
  const window={innerWidth:120,innerHeight:56,addEventListener(e,fn){if(e==='resize')resize=fn;}};
  vm.runInNewContext(source('sectors/sectors.js').replace(/^import .*$/gm,''),{getDesign:()=>'classic',onDesignChange(){},formatDelta,timingReceiver,window,document:{documentElement:doc,getElementById:id=>id==='track'?track:page,createElement:()=>elem('cell')},setInterval(){},setupPage(){},connect(_,fn){deliver=fn;},onSectorsChange:fn=>settings=fn});
  const base={active:true,available:true,sectors:5,idx:4,lap:2,fill:.75,lapTime:95,sectorTime:123.456,sectorTimeEstimated:true,quality:['clean','clean','unknown','dirty','unknown'],times:[99.999,12.345,89.999,84.456,null],grace:false,estimated:[true,true,false,true,false],refs:{best:{values:[-12.987,11.234,null,99.999,null],prev:[],live:null}}};
  settings({max:5,labels:true,slide:true});deliver({data:base,frame:{generation:1,seq:++seq,ageMs:0}});
  const values=track.children.map(c=>c.querySelector('.val').textContent);assert.deepEqual(values,['≈-12.987','≈+11.234','89.999s','≈+99.999','≈123.456s']);
  function fit(idx,cap){const count=+page.dataset.visibleCount,start=+page.dataset.windowStart;
    assert.ok(count>=1&&count<=cap);assert.ok(idx>=start&&idx<start+count);
    for(const c of track.children.slice(start,start+count))assert.ok(c.querySelector('.val').getBoundingClientRect().width<=parseFloat(c.style.width)+.2);
    return count;}
  assert.ok(fit(4,5)<5);assert.equal(page.classList.contains('hidden'),false);
  window.innerWidth=640;window.innerHeight=70;resize();assert.equal(fit(4,5),5);assert.equal(+page.dataset.windowStart,0);assert.deepEqual(track.children.map(c=>c.querySelector('.val').textContent),values);
  window.innerWidth=180;window.innerHeight=30;resize();fit(4,5);
  settings({max:3,labels:false,slide:false});fit(4,3);
  assert.ok(track.children[4].querySelector('.val').textContent.endsWith('s?'));
  window.innerWidth=640;window.innerHeight=70;resize();assert.equal(fit(4,3),3);
  settings({max:5,labels:true,slide:true});assert.equal(fit(4,5),5);
  const seven={...base,sectors:7,idx:6,quality:Array(7).fill('clean'),times:Array(7).fill(100),estimated:Array(7).fill(true),refs:{best:{values:Array(7).fill(-12.987),prev:[],live:-12.987}}};
  deliver({data:seven,frame:{generation:1,seq:++seq,ageMs:0}});assert.equal(fit(6,5),5);const logical=+page.dataset.windowStart;
  window.innerWidth=120;window.innerHeight=56;resize();fit(6,5);
  window.innerWidth=640;window.innerHeight=70;resize();assert.equal(fit(6,5),5);assert.equal(+page.dataset.windowStart,logical);
  deliver({data:{...seven,idx:0,lap:3},frame:{generation:1,seq:++seq,ageMs:0}});assert.equal(+page.dataset.windowStart,0);
});
