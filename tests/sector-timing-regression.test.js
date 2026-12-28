const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {LapClock,elapsedAt}=require('../src/model/lapclock');
const {sectorBounds,advance,crossings}=require('../src/model/sector-timing');
const {TimingFreshness}=require('../src/model/timing-freshness');
const {buildSectors}=require('../src/model/sectors');
const {buildLaps}=require('../src/model/laps');
const {trackTiming}=require('../src/model/race');
const EPS=1e-6;
const near=(a,b,e=EPS)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=e,a+' vs '+b);
const cuts=(xs=[0,.4,.7])=>xs.map((SectorStartPct,SectorNum)=>({SectorStartPct,SectorNum}));
function frame(t,{p=(t%100)/100,lap=Math.floor(t/100)+1,current=t%100,vars={},ref={},geometry=cuts(),race={}}={}){
  return {source:'iracing',kind:'race',fuelSessionKey:'s1',trackKey:'local|long',trackLength:'2 km',sectorsInfo:geometry,classes:new Map(),
    ref:{carIdx:0,userId:17,name:'test driver',carId:'test car',number:'1',classId:1,inWorld:true,lap,rawLap:lap,lapCompleted:lap-1,lapDistPct:p,onPitRoad:false,pitKnown:true,trackSurface:3,...ref},
    vars:{PlayerCarIdx:0,SessionNum:0,SessionState:4,SessionTime:t,LapCurrentLapTime:current,LapBestLapTime:100,LapBestLap:1,LapLastLapTime:100,
      LapDeltaToBestLap:14*p,LapDeltaToBestLap_OK:true,LapDeltaToSessionBestLap:0,LapDeltaToSessionBestLap_OK:true,
      IsOnTrack:true,CarIdxTrackSurface:[3],PlayerCarMyIncidentCount:0,...vars},...race};
}
function run(c,a,b,opts=()=>({})){let s;for(let i=Math.round(a*10);i<=Math.round(b*10);i++)s=c.tick(frame(i/10,opts(i/10)));return s;}
test('SDK geometry is strict, ordered, no fabricated thirds',()=>{
  for(const g of [[],null,[{SectorStartPct:.5}],[{SectorStartPct:0},{SectorStartPct:null}],[{SectorStartPct:0},{SectorStartPct:.4},{SectorStartPct:.4}], [{SectorNum:0,SectorStartPct:0},{SectorNum:2,SectorStartPct:.5}]]){
    assert.equal(sectorBounds(g),null);
    const c=new LapClock(),r=frame(5,{geometry:g}),s=c.tick(r);
    assert.equal(s.active,true);assert.equal(s.sectors,0);assert.equal(buildSectors({...r,lapClock:s}).active,false);
  }
  assert.deepEqual(sectorBounds(cuts([0])),[0]);assert.deepEqual(sectorBounds(cuts([0,.5]).reverse()),[0,.5]);
  assert.deepEqual(sectorBounds(cuts([0,.1,.3,.45,.6,.72,.91])),[0,.1,.3,.45,.6,.72,.91]);
});
test('Laps records fully observed lap without sector definitions, Sectors stays unavailable',()=>{
  const c=new LapClock();let s=run(c,0,110,()=>({geometry:[]}));
  assert.equal(s.sectors,0);near(s.last.time,100);near(s.best.time,100);near(s.predict.value,100);
  const r={...frame(110,{geometry:[]}),lapClock:s};
  assert.equal(buildSectors(r).active,false);assert.equal(buildLaps(r).active,true);assert.equal(buildLaps(r).optimal,null);
});
test('native overall 86s reference cannot affect local 100s best or forecast; session stays distinct',()=>{
  const c=new LapClock();const s=run(c,0,125);
  near(s.live.best,0);near(s.live.last,0);near(s.live.optimal,0);near(s.live.session,0);near(s.predict.value,100);
  assert.deepEqual(s.last.sectors,[40,30,30]);assert.equal(s.last.deltas.session[2],null);
  const n=c.tick(frame(125.1,{vars:{LapBestLap:8,LapBestLapTime:98,LapDeltaToSessionBestLap:1}}));
  near(n.live.best,0);assert.equal(n.live.session,null);
});
test('partial attach can compare a later fully entered sector with valid native session baseline',()=>{
  const c=new LapClock();let s=run(c,20,45,t=>({vars:{LapDeltaToSessionBestLap:t/100}}));
  assert.equal(s.cur[0],null);near(s.sectorTime,5);near(s.live.session,.05);
  assert.equal(s.live.best,null);assert.equal(s.last,null);
});
test('nonuniform two reference laps compare identical location, not equal fractional time',()=>{
  const c=new LapClock();let s=run(c,0,100);
  const pace=t=>{const x=t-100;return x<=35?.4*x/35:x<=70?.4+.3*(x-35)/35:.7+.3*(x-70)/30;};
  for(let i=1001;i<=2000;i++){
    const t=i/10,p=t===200?0:pace(t);
    s=c.tick(frame(t,{p,vars:{LapDeltaToBestLap:2,LapDeltaToSessionBestLap:0}}));
    if(i===1020)near(s.live.best,2-40*2/35);
    if(i===1360){near(s.cur[0],35);near(s.refs.best[0],40);near(s.live.best,1-30/35);}
  }
  near(s.last.time,100);near(s.last.sectors[0],35);near(s.last.sectors[1],35);near(s.last.sectors[2],30);
  near(s.last.deltas.best[0],-5);near(s.last.deltas.best[1],5);
  assert.deepEqual(s.secBest,[35,30,30]);
  assert.equal(JSON.stringify(s).includes('"trace"'),false);
});
test('tiny backward jitter and repeated S1 crossing cannot create S2 or out-of-range idx',()=>{
  const c=new LapClock();run(c,0,39.9);
  c.tick(frame(39.95,{p:.3995}));let s=c.tick(frame(40.05,{p:.40005}));assert.equal(s.idx,1);
  c.tick(frame(40.1,{p:.39999}));s=c.tick(frame(40.2,{p:.4002}));
  assert.equal(s.idx,1);assert.equal(s.cur[1],null);
  for(let i=403;i<=1000;i++){const t=i/10;s=c.tick(frame(t));assert.ok(s.idx>=0&&s.idx<3);assert.ok(Number.isFinite(s.fill));}
  assert.equal(s.last.sectors.length,3);near(s.last.sectors.reduce((a,b)=>a+b,0),100);
  assert.ok(s.last.sectors[1]>29);
});
test('late native lap counter is only a label; crossing once and following sectors remain ordered',()=>{
  const c=new LapClock();run(c,0,99.9);
  let s=c.tick(frame(100,{lap:1}));assert.equal(s.lapNo,2);near(s.last.time,100);
  s=run(c,100.1,101,()=>({lap:1}));assert.equal(s.lapNo,2);
  s=run(c,101.1,140.1);assert.equal(s.idx,1);near(s.cur[0],40);
});
test('multiple boundaries after wrap never interpolate native delta across reset',()=>{
  const c=new LapClock(),geometry=cuts([0,.001,.55]);
  run(c,0,99.9,t=>({geometry,vars:{LapDeltaToSessionBestLap:6*t/100}}));
  const old=c.tick(frame(99.95,{geometry,p:.9995,vars:{LapDeltaToSessionBestLap:5.997}}));
  assert.ok(Number.isFinite(old.live.session));assert.ok(Number.isFinite(old.session[1]));
  const s=c.tick(frame(100.15,{geometry,p:.0015,vars:{LapDeltaToSessionBestLap:.009}}));
  assert.equal(s.idx,1);near(s.cur[0],.1);near(s.sectorTime,.05);
  assert.equal(s.session?.[0]??null,null);assert.equal(s.live.session,null);assert.equal(s.last.deltas.session[2],null);
});
test('grid plateau and late positive lap counter do not add 10s to the first timed lap',()=>{
  const c=new LapClock();for(let i=0;i<=100;i++)c.tick(frame(i/10,{p:0,lap:0,current:0}));
  let s;for(let i=1;i<=1000;i++){
    const t=10+i/10,p=i===1000?0:i/1000;
    s=c.tick(frame(t,{p,lap:i===1000?2:1,current:i===1000?0:i/10}));
  }
  near(s.last.time,100);assert.deepEqual(s.last.sectors.map(x=>Math.round(x)),[40,30,30]);assert.equal(s.last.lap,1);
});
test('native current timer reset far from line invalidates attempt; clean lap recovers',()=>{
  const c=new LapClock();run(c,0,49.9);
  let s=run(c,50,99.9,t=>({current:t-50}));
  assert.equal(s.valid,false);s=c.tick(frame(100));assert.equal(s.last,null);assert.equal(s.best,null);
  s=run(c,100.1,200);near(s.last.time,100);assert.equal(s.last.clean,true);
});
test('unknown cleanliness retains measured time, not clean best/optimal; complete clean lap resumes',()=>{
  for(const opts of [{vars:{IsOnTrack:undefined}},{vars:{CarIdxTrackSurface:[null]},ref:{trackSurface:null}},
      {vars:{PlayerCarMyIncidentCount:undefined}},{ref:{pitKnown:false}}]){
    const c=new LapClock();const s=run(c,0,100,()=>opts);
    near(s.last.time,100);assert.equal(s.last.quality,'unknown');assert.equal(s.last.clean,false);assert.equal(s.best,null);
    assert.ok(s.secBest.every(x=>x==null));
    const valid=run(c,100.1,200); // boundary between unknown and known conservatively taints one sector/lap
    const next=run(c,200.1,300);near(next.best.time,100);
    assert.equal(next.last.clean,true);
  }
});
test('same slot driver/car change resets refs and current sector; scalar own position is preferred',()=>{
  const c=new LapClock();run(c,0,125);
  const s=c.tick(frame(125.1,{ref:{name:'other',carId:'new'}}));assert.equal(s.best,null);assert.equal(s.last,null);assert.equal(s.sectorTime,null);
  const d=new LapClock();
  const x=run(d,0,40.5,t=>({ref:{lapDistPct:Math.max(0,t/100-.005)},
     vars:{LapDistPct:t/100,Lap:1,PlayerTrackSurface:3,OnPitRoad:false}}));
  assert.equal(x.idx,1);near(x.cur[0],40);
  assert.equal(d.tick(frame(40.6,{vars:{LapDistPct:-1}})).active,false);
});
test('official last association is delayed/corroborated and never rescales measured sectors',()=>{
  const c=new LapClock();run(c,0,99.9,()=>({vars:{LapLastLapTime:101}}));
  let s=c.tick(frame(100,{lap:2,vars:{LapLastLapTime:101,LapCompleted:0}}));
  near(s.last.time,100);assert.equal(s.last.officialTime,null);
  s=c.tick(frame(100.1,{vars:{LapLastLapTime:99.98,LapCompleted:1}}));
  near(s.last.officialTime,99.98);near(s.last.sectors.reduce((a,b)=>a+b,0),100);
  const r=buildLaps({...frame(100.1),lapClock:s});near(r.last,99.98);near(r.lastObserved,100);
});
test('global checkered does not discard own final lap; cooldown cannot learn a new reference',()=>{
  const c=new LapClock();run(c,0,149.9);
  let s=run(c,150,199.9,()=>({vars:{SessionState:5,SessionFlags:1}}));assert.equal(s.active,true);
  s=c.tick(frame(200,{vars:{SessionState:5,SessionFlags:1}}));near(s.last.time,100);assert.equal(c.history.length,2);
  s=c.tick(frame(200.1,{vars:{SessionState:5,SessionFlags:1}}));assert.equal(s.active,false);assert.equal(c.history.length,2);
  assert.equal(c.tick(frame(210,{vars:{SessionState:6}})).active,false);
});
test('stationary knots bounded, arrival/departure interpolation preserves wait time',()=>{
  near(elapsedAt([[0,0,5],[.5,15,15],[1,25,25]],.25),10);
  const c=new LapClock();c.tick(frame(0));
  for(let i=1;i<=10000;i++){const t=i/10;c.tick(frame(t,{p:.001,lap:1,current:t}));}
  assert.equal(c.startedAtLine,true);assert.equal(c.traceComplete,true);assert.equal(c.traceCount,2);
  assert.equal(c.trace[0].length,2);near(c.trace[0][1][2],1000);
});
test('Standings shares ordered physical boundaries and refuses duplicate jitter sectors',()=>{
  const snap={source:'iracing',vars:{SessionNum:0,SessionState:4,SessionTime:0},session:{WeekendInfo:{TrackLength:'2 km',TrackID:5,SessionID:991100}}};
  const car={carIdx:1,name:'oth',number:'7',carId:'same',classId:1,inWorld:true,lap:1,lapCompleted:0,lapDistPct:0,onPitRoad:false,pitKnown:true,trackSurface:3,lastLap:null};
  const g=cuts([0,.001,.55]);
  const step=(t,p,lap=1)=>{snap.vars.SessionTime=t;Object.assign(car,{lapDistPct:p,lap});trackTiming(snap,[car],g);return car.timing;};
  step(99.95,.9995);const s=step(100.15,.0015,2);
  near(s.secs.get(2)[0],.1);assert.equal(s.enter.sector,1);
  step(100.2,.00145,2);const after=step(100.25,.00151,2);
  assert.equal(after.secDone.n,1);assert.equal(after.enter.sector,1);
});
test('physical freshness needs advancing tick and SessionTime; same values are fine, duplicate age expires',()=>{
  const f=new TimingFreshness(),r=frame(0),snap={connected:true,source:'iracing',tick:1,vars:r.vars,session:{WeekendInfo:{SessionID:1,TrackID:1}}};
  assert.equal(f.observe(snap,r,0).fresh,false);
  snap.tick=2;snap.vars.SessionTime=.1;const good=f.observe(snap,r,50);assert.equal(good.fresh,true);
  snap.tick=3;let s=f.observe(snap,r,500);assert.equal(s.frame.seq,good.frame.seq);assert.equal(s.frame.ageMs,450);
  assert.equal(f.observe(snap,r,1100).fresh,false);
  snap.tick=4;snap.vars.SessionTime=.2;assert.equal(f.observe(snap,r,1150).first,true);
  snap.tick=5;snap.vars.SessionTime=.3;assert.equal(f.observe(snap,r,1200).fresh,true);
  snap.source='demo';assert.equal(f.observe(snap,r,1250).fresh,false);
});
test('actual renderer receiver clears silent sockets, duplicate traffic cannot refresh',()=>{
  const code=fs.readFileSync(path.join(__dirname,'../overlays/common/timing-freshness.js'),'utf8').replace('export function','function')+'\ntimingReceiver';
  const create=vm.runInNewContext(code),models=[];let now=0;
  const receive=create(m=>models.push(m),{now:()=>now});
  const data={active:true,sectorTime:4},frame={generation:1,seq:2,ageMs:0};
  receive.push({data,frame});assert.equal(models.at(-1),data);
  now=900;receive.push({data,frame});now=1001;receive.expire();assert.equal(models.at(-1),null);
  receive.push({data,frame});assert.equal(models.at(-1),null);
  receive.push({data,frame:{generation:2,seq:3,ageMs:0}});assert.equal(models.at(-1),data);
  receive.push({data:{stale:true,active:false}});assert.equal(models.at(-1),null);
});
test('actual demo server WS redacts repeated physics even though messages keep arriving',async()=>{
  const {DemoSource}=require('../src/telemetry/demo'),{startServer}=require('../src/server/server'),WS=require('ws');
  const read=DemoSource.prototype.read;let frozen=null,freeze=false,server,ws;
  DemoSource.prototype.read=function(){if(freeze&&frozen)return frozen;frozen=read.call(this);return frozen;};
  try{
    server=await startServer({port:0,demo:'on',rateHz:120});
    await new Promise((resolve,reject)=>{
      ws=new WS('ws://127.0.0.1:'+server.port+'/ws/laps');
      let dup=0,lastSeq=null;
      const timer=setTimeout(()=>reject(Error('timing WS freshness timeout')),6000);
      ws.on('error',e=>{clearTimeout(timer);reject(e);});
      ws.on('message',raw=>{const x=JSON.parse(raw);
        if(!freeze&&x.data?.active&&x.frame){freeze=true;lastSeq=x.frame.seq;return;}
        if(freeze&&x.frame?.seq===lastSeq&&x.data?.active)dup++;
        if(freeze&&x.data?.stale===true){clearTimeout(timer);assert.ok(dup>0);resolve();}
      });
    });
  }finally{ws?.close();server?.close();DemoSource.prototype.read=read;}
});
