const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const {buildRadar,buildRadarBars,CAR_LENGTH}=require('../src/model/radar'),{buildRejoin}=require('../src/model/rejoin'),{buildTraffic}=require('../src/model/traffic'),{ProgressTracker,passage}=require('../src/model/progress');
const {buildRaceState}=require('../src/model/race'),{SourceFreshness}=require('../src/model/timing-freshness'),{LmuSdk}=require('../src/telemetry/lmu');
const {frame,lmuBuffers,mockTransports}=require('./proximity-fixture.cjs'),{makeReceiver,packets}=require('./source-receiver-fixture.cjs');
const close=(a,b,tol=1e-6)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<tol,`${a} vs ${b}`),delay=ms=>new Promise(r=>setTimeout(r,ms));
function car(i,p,more={}){return{carIdx:i,userId:i+100,vehicleId:null,carId:'qa'+i,name:'Car '+i,number:String(i+10),classId:i+1,className:'GT'+i,classColor:'#abcdef',inWorld:true,positionKnown:true,trackSurface:3,onPitRoad:false,pitKnown:true,lap:2,rawLap:2,lapDistPct:p,trackSpeed:0,classEstLap:100,...more};}
function race(lr=1,dist=[],opts={}){const p=opts.p??.5,ref=car(0,p,opts.ref||{}),cars=[ref,...dist.map((d,i)=>car(i+1,Number.isFinite(d)?(p+d/1000+1)%1:NaN,opts.rivals?.[i]))];return{source:opts.source||'iracing',kind:'race',trackLength:'1 km',fuelSessionKey:'qa-f2b',ref,refIdx:0,cars,classes:new Map(cars.map(c=>[c.classId,{}])),progressTracker:{},vars:{PlayerCarIdx:0,CamCarIdx:0,SessionState:4,SessionTime:10,LapDistPct:p,PlayerTrackSurface:3,OnPitRoad:false,IsOnTrack:true,IsReplayPlaying:false,IsInGarage:false,PlayerCarTowTime:0,CarLeftRight:lr,Speed:0,Gear:1,...opts.vars}};}
test('Native spotter 1–6, invalid and unsupported; circular and Bars preserve categorical counts with no side geometry',()=>{
  const counts={1:[0,0],2:[1,0],3:[0,1],4:[1,1],5:[2,0],6:[0,2]};
  for(const [code,[l,r]] of Object.entries(counts))for(const ds of [[],[8],[1,-1],[2,4,18]]){
    const a=buildRadar(race(+code,ds)),b=buildRadarBars(race(+code,ds));for(const m of [a,b]){assert.equal(m.spotter,true);assert.equal(m.available,true);assert.deepEqual(m.sideSignal,{left:l,right:r});assert.equal(m.left.length,l);assert.equal(m.right.length,r);assert.ok([...m.left,...m.right].every(c=>c.d===null&&c.spotterOnly===true&&!('idx'in c)&&!('color'in c)));}
  }
  for(const code of [0,99,-1,2.2,NaN,null,undefined,'2']){const r=race(1,[2],{vars:{CarLeftRight:code}});for(const m of [buildRadar(r),buildRadarBars(r)]){assert.equal(m.spotter,false);assert.deepEqual(m.sideSignal,{left:null,right:null});assert.equal(m.left.length,0);assert.equal(m.right.length,0);}assert.equal(buildRadarBars(r).available,false);}
  for(const r of [race(2,[2],{source:'lmu'}),race(2,[2],{vars:{IsReplayPlaying:true}}),race(2,[2],{vars:{PlayerCarIdx:1}}),race(2,[2],{vars:{IsInGarage:true}}),race(2,[2],{vars:{PlayerCarTowTime:5}})])for(const m of [buildRadar(r),buildRadarBars(r)]){assert.equal(m.available,false);assert.equal(m.spotter,false);assert.equal(m.active,false);}
});
test('Side signal remains real when own scalar p missing/invalid or matching rival absent; explicit clear is not complete surroundings',()=>{
  for(const code of [2,3,4,5,6]){const r=race(code,[],{vars:{LapDistPct:NaN}});const a=buildRadar(r),b=buildRadarBars(r);assert.equal(a.active,true);assert.equal(a.longitudinalKnown,false);assert.equal(b.active,true);assert.equal(a.front,null);assert.equal(a.rear,null);const j=buildRejoin(r);assert.equal(j.close,true);assert.equal(j.uncertain,true);}
  const r=race(1,[],{vars:{LapDistPct:NaN}});assert.equal(buildRadar(r).uncertain,true);assert.equal(buildRadarBars(r).available,true);assert.equal(buildRadarBars(r).active,false);assert.equal(buildRejoin(r).uncertain,true);
});
test('Radar suppresses all ambiguous side candidates and only distinct known longitudinal car remains; precision/wrap',()=>{
  let r=buildRadar(race(2,[2,4,18,-20]));close(r.front.d,18);close(r.rear.d,-20);assert.equal(r.left.length,1);
  r=buildRadar(race(5,[2,18,-20]));assert.equal(r.front,null);assert.equal(r.rear,null);assert.equal(r.uncertain,true);
  r=buildRadar(race(2,[8]));assert.equal(r.front,null);assert.equal(r.rear,null);assert.equal(r.left.length,1);
  r=buildRadar(race(2,[2,18,NaN]));assert.equal(r.front,null);assert.equal(r.uncertain,true);
  r=buildRadar(race(1,[6.601,-6.599],{p:.998}));close(r.front.d-CAR_LENGTH,2.001);close(-r.rear.d-CAR_LENGTH,1.999);
  r=buildRadar(race(1,[5,10],{rivals:[{pitKnown:false},{onPitRoad:true}]}));assert.equal(r.front,null);assert.equal(r.uncertain,true);
});
test('Rejoin never green on native LR unknown, off-track or incomplete rival; native LR1 and confirmed exclusions are honest',()=>{
  for(const lr of [0,99,null]){const m=buildRejoin(race(lr,[-40],{rivals:[{trackSpeed:0}]}));assert.equal(m.uncertain,true);assert.equal(m.longitudinalUncertain,false);assert.equal(m.close,false);}
  const clear=buildRejoin(race(1,[-40],{rivals:[{trackSpeed:0}]}));assert.equal(clear.uncertain,false);assert.equal(clear.close,false);assert.deepEqual(clear.cars,[]);
  for(const p of [{trackSurface:undefined,positionKnown:false,inWorld:false,lapDistPct:-1,pitKnown:false},{trackSurface:3,lapDistPct:-1,inWorld:false},{pitKnown:false},{trackSurface:2},{trackSurface:0}])assert.equal(buildRejoin(race(1,[-40],{rivals:[p]})).uncertain,true,JSON.stringify(p));
  for(const p of [{trackSurface:-1,lapDistPct:-1,inWorld:false},{trackSurface:1},{onPitRoad:true}])assert.equal(buildRejoin(race(1,[-40],{rivals:[p]})).uncertain,false,JSON.stringify(p));
  const missingRoster=race(1,[],{vars:{CarIdxTrackSurface:[3,3],CarIdxLapDistPct:[.5,.4],CarIdxOnPitRoad:[false,false]}});assert.equal(buildRejoin(missingRoster).uncertain,true);
});
test('Rejoin off-track stationary retains STOP or approximate potential approach, never certifies clearance; LMU no lateral signal',()=>{
  const opts={vars:{PlayerTrackSurface:0,Speed:0},ref:{trackSurface:0},rivals:[{trackSpeed:10}]};
  let m=buildRejoin(race(1,[-40],opts));assert.equal(m.active,true);assert.equal(m.onTrack,true);assert.equal(m.uncertain,true);close(m.cars[0].time,4);assert.equal(m.cars[0].method,'off-track-projection');assert.equal(m.cars[0].rateMeasured,false);
  m=buildRejoin(race(2,[3],opts));assert.equal(m.close,true);assert.equal(m.uncertain,true);
  m=buildRejoin(race(1,[],opts));assert.equal(m.uncertain,true);
  m=buildRejoin(race(6,[-40],{source:'lmu',rivals:[{trackSpeed:10}]}));assert.equal(m.sideState,'unsupported');assert.equal(m.close,false);assert.equal(m.uncertain,true);close(m.cars[0].time,4);assert.equal(m.cars[0].method,'closing-rate');
});
test('Rejoin moving and measured arrival, lagging own stock slope never treated as own measured, pace uncertainty and known threat survive',()=>{
  let m=buildRejoin(race(1,[-50],{vars:{Speed:10},ref:{trackSpeed:10},rivals:[{trackSpeed:20}]}));close(m.cars[0].time,5);assert.equal(m.cars[0].estimated,true);assert.equal(m.cars[0].rateMeasured,true);
  m=buildRejoin(race(1,[-50],{vars:{Speed:10},ref:{lapDistPct:.2,trackSpeed:0},rivals:[{trackSpeed:20}]}));close(m.cars[0].time,5);assert.equal(m.cars[0].method,'speed-magnitude');assert.equal(m.uncertain,true);
  m=buildRejoin(race(1,[-40,-20,-10,-11,-12],{rivals:[{trackSpeed:10},{pitKnown:false},{trackSpeed:null,classEstLap:10},{trackSpeed:null,classEstLap:10},{trackSpeed:null,classEstLap:10}]}));assert.equal(m.uncertain,true);assert.ok(m.cars.some(c=>c.rateMeasured&&Math.abs(c.time-4)<1e-5));
  m=buildRejoin(race(1,[-40],{rivals:[{trackSpeed:null,classEstLap:100}],vars:{Speed:20},ref:{trackSpeed:20}}));assert.equal(m.uncertain,true);assert.deepEqual(m.cars,[]);
});
test('Traffic valid common route measured 5s/11s, no exact ETA on unknown route, pace fallback or missing class; wrap and equal speed',()=>{
  let m=buildTraffic(race(1,[-50,55],{vars:{Speed:10},ref:{trackSpeed:10},rivals:[{trackSpeed:20},{trackSpeed:5}]}));close(m.behind.eta,5);close(m.ahead.eta,11);assert.equal(m.behind.method,'closing-rate');assert.equal(m.behind.estimated,true);
  for(const patch of [{pitKnown:false},{trackSurface:2},{positionKnown:false},{trackSurface:null},{classId:null},{classId:0}]){m=buildTraffic(race(1,[-50],{ref:{trackSpeed:10},rivals:[{trackSpeed:20,...patch}]}));assert.equal(m.behind,null);assert.equal(m.uncertain,true);}
  m=buildTraffic(race(1,[-50],{ref:{trackSpeed:10},rivals:[{trackSpeed:10}]}));assert.equal(m.behind,null);
  m=buildTraffic(race(1,[-50],{ref:{trackSpeed:null,classEstLap:100},rivals:[{trackSpeed:null,classEstLap:50}]}));close(m.behind.eta,5);assert.equal(m.behind.method,'lap-pace');
  m=buildTraffic(race(1,[-50,55],{p:.99,ref:{trackSpeed:10},rivals:[{trackSpeed:20},{trackSpeed:5}]}));close(m.behind.eta,5);close(m.ahead.eta,11);
  assert.equal(buildTraffic(race(1,[-50],{vars:{IsReplayPlaying:true}})).active,false);assert.equal(buildTraffic(race(1,[-50],{vars:{OnPitRoad:undefined}})).active,false);
});
test('Progress identity, unknown/pit/approach/reversal/reset cannot reuse current speed or measured passage; positive rewarm',()=>{
  const tracker=new ProgressTracker();let rs;function tick(t,p=.2+t*.01,patch={}){const c=car(0,p,patch),rear=car(1,p-.004);tracker.update(frame(t),[c,rear]);return[c,rear];}
  for(let i=0;i<=10;i++)rs=tick(i*.1);close(rs[0].trackSpeed,10);close(passage(tracker,rs[0],rs[1],.004,101).gap,.4); // actual fixture clock 100+t
  let [c,rear]=tick(1.1,.211,{userId:999});assert.equal(c.trackSpeed,null);assert.equal(passage(tracker,c,rear,.004,101.1).estimated,true);
  for(let i=12;i<=17;i++)rs=tick(i*.1,.2+i*.001,{userId:999});close(rs[0].trackSpeed,10);
  [c,rear]=tick(1.8,.218,{userId:999,pitKnown:false});assert.equal(c.trackSpeed,null);assert.equal(passage(tracker,c,rear,.004,101.8).estimated,true);assert.equal(passage(tracker,c,rear,0,101.8).estimated,true);
  [c,rear]=tick(1.9,.219,{userId:999});assert.equal(c.trackSpeed,null);
  for(let i=20;i<=24;i++)rs=tick(i*.1,.2+i*.001,{userId:999});close(rs[0].trackSpeed,10);
  [c,rear]=tick(2.5,.225,{userId:999,carId:'different'});assert.equal(c.trackSpeed,null);
  for(let i=26;i<=30;i++)rs=tick(i*.1,.2+i*.001,{userId:999,carId:'different'});close(rs[0].trackSpeed,10);
  [c,rear]=tick(3.1,.229,{userId:999,carId:'different'});assert.equal(c.trackSpeed,null);assert.equal(tracker.headway(c,.004,103.1),null);
  [c,rear]=tick(3.2,.23,{userId:999,carId:'different',rawLap:20,lap:20});assert.equal(c.trackSpeed,null);
  for(let i=33;i<=38;i++)rs=tick(i*.1,.23+(i-32)*.001,{userId:999,carId:'different',nativeCarId:7,rawLap:20,lap:20});close(rs[0].trackSpeed,10);
  [c,rear]=tick(3.9,.237,{userId:999,carId:'different',nativeCarId:8,rawLap:20,lap:20});assert.equal(c.trackSpeed,null);
  for(let i=40;i<=45;i++)rs=tick(i*.1,.237+(i-39)*.001,{userId:999,carId:'different',nativeCarId:8,vehicleId:400,rawLap:20,lap:20});close(rs[0].trackSpeed,10);
  [c,rear]=tick(4.6,.244,{userId:999,carId:'different',nativeCarId:8,vehicleId:401,rawLap:20,lap:20});assert.equal(c.trackSpeed,null);
});
test('LMU actual raw decoder invalid pit/garage are null, native vehicle ID available; no fabricated side',()=>{
  const s=new LmuSdk(),b=lmuBuffers({pit:[0,255,1],garage:[0,0,255]});const a=s.build(b.scoring,b.ve,3,b.tel,1,0,'QA LMU',200);
  const d=a.session.DriverInfo.Drivers;assert.equal(d[0].NativeVehicleID,400);assert.equal(a.vars.CarIdxOnPitRoad[d[1].CarIdx],null);assert.equal(a.vars.CarIdxTrackSurface[d[1].CarIdx],null);assert.equal(a.vars.CarIdxTrackSurface[d[2].CarIdx],null);
  const r=buildRaceState({...a,source:'lmu',connected:true,tick:200000});assert.equal(r.cars.find(c=>c.vehicleId===401).pitKnown,false);assert.equal(buildRadarBars(r).available,false);assert.equal(buildRejoin(r).uncertain,true);
  const blank=lmuBuffers();blank.ve.fill(0,584+200,584+232);const unknown=s.build(blank.scoring,blank.ve,3,blank.tel,1,0,'QA LMU',200);assert.equal(unknown.session.DriverInfo.Drivers.find(d=>d.NativeVehicleID===401).CarClassID,null);
});
test('Source generations globally monotonic across native/LMU joint domains, receiver rejects delayed prior-source frame; standalone compatible',()=>{
  const f=new SourceFreshness(),sdk=new LmuSdk();let wall=0,prev=0;const native=(i,id,source='iracing')=>({...frame(i*.1,{id}),source});function lmu(t){const b=lmuBuffers({sc:200+t,te:210+t});return{...sdk.build(b.scoring,b.ve,3,b.tel,1,0,'QA LMU',200+t),connected:true,source:'lmu',tick:Math.round((200+t)*1000)}}
  const got=[];const recv=makeReceiver(()=>wall)((m,stamp)=>{if(m)got.push(stamp.generation)});
  let old;for(let i=0;i<8;i++){const a=f.observe(native(0,991000+i),wall+=20);assert.equal(a.own.first,true);const b=f.observe(native(1,991000+i),wall+=20);assert.ok(b.joint.frame.generation>prev);prev=b.joint.frame.generation;old={data:{active:true},frame:b.joint.frame};recv.push(old);}
  for(const [a,b] of [[lmu(0),lmu(.1)],[native(0,991100),native(1,991100)],[native(0,991101,'demo'),native(1,991101,'demo')],[native(0,991102),native(1,991102)]]){const x=f.observe(a,wall+=20);assert.equal(x.joint.first,true);const y=f.observe(b,wall+=20);assert.ok(y.joint.frame.generation>prev);prev=y.joint.frame.generation;recv.push({data:{active:true},frame:y.joint.frame});recv.push(old);assert.equal(got.at(-1),prev);}
  assert.equal(got.length,12);
});
function dom(){const classes=new Set(),attrs={},children=[];return{attrs,children,style:{setProperty(){}},classList:{toggle:(k,on)=>on?classes.add(k):classes.delete(k),contains:k=>classes.has(k)},appendChild(e){children.push(e)},setAttribute(k,v){attrs[k]=String(v)}}}
test('Actual Bars renderer fixed distinct count markers, no numeric or body-position geometry, stale/unknown hides',()=>{
  const root=dom(),l=dom(),r=dom(),map={root,barL:l,barR:r};let recv,now=0,expire,cfg,design='classic',theme;const packet=packets();const helper=vm.runInNewContext(fs.readFileSync('overlays/common/radar-visibility.js','utf8').replace(/\bexport /g,'')+'\nspotterCount');
  const code=fs.readFileSync('overlays/radarbars/radarbars.js','utf8').replace(/^import .*$/gm,'');vm.runInNewContext(code,{document:{getElementById:k=>map[k],createElement:()=>dom()},setupPage:()=>new URLSearchParams(),timingReceiver:makeReceiver(()=>now),spotterCount:helper,connect:(ch,fn)=>{assert.equal(ch,'radarbars');recv=fn},onRadarBarsChange:fn=>cfg=fn,getDesign:()=>design,onDesignChange:fn=>theme=fn,setInterval:fn=>expire=fn});
  const visible=x=>x.children.filter(c=>c.attrs['aria-hidden']==='false');recv(packet(buildRadarBars(race(5,[8]))));assert.equal(visible(l).length,2);assert.equal(visible(r).length,0);const geometry=visible(l).map(x=>[x.style.top,x.style.height]);assert.notEqual(geometry[0][0],geometry[1][0]);
  recv(packet(buildRadarBars(race(5,[-8,2]))));assert.deepEqual(visible(l).map(x=>[x.style.top,x.style.height]),geometry);cfg({thickness:30,track:false});assert.deepEqual(visible(l).map(x=>[x.style.top,x.style.height]),geometry);
  recv(packet(buildRadarBars(race(1,[]))));assert.equal(visible(l).length,0);assert.equal(root.classList.contains('hidden'),false);recv(packet(buildRadarBars(race(0,[]))));assert.equal(root.classList.contains('hidden'),true);
  recv(packet(buildRadarBars(race(4,[]))));assert.equal(visible(l).length,1);assert.equal(visible(r).length,1);now=1100;expire();assert.equal(root.classList.contains('hidden'),true);assert.equal(visible(l).length,0);
  design='redesign';theme();assert.equal(root.classList.contains('hidden'),false);assert.equal(root.classList.contains('bars-unavailable'),true);assert.equal(root.children[0].hidden,false);assert.equal(visible(l).length,0);
  now=1200;recv(packet(buildRadarBars(race(5,[8]))));assert.equal(visible(l).length,2);assert.equal(root.children[0].hidden,true);
  design='classic';theme();assert.deepEqual(visible(l).map(x=>[x.style.top,x.style.height]),geometry);assert.equal(root.children[0].hidden,true);

});
async function until(fn,label,ms=3500){const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await delay(15);}throw Error('timeout '+label);}
test('Actual raw iRacing SDK and LMU byte streams through server/WS: canonical own measured 5/11, source gen switch, stale, categorical warning', {timeout:30000},async t=>{
  const {startServer}=require('../src/server/server'),WS=require('ws');let ir=frame(0,{arrayLag:true}),lm=null,game='iracing',server;mockTransports(t.mock,()=>ir,()=>lm);const clients=[],latest={},observed=[];let holdNative=false,withheld=null,holdSeq=0;const rec=makeReceiver(()=>performance.now())((m,f)=>{if(m)observed.push(f.generation)});
  try{server=await startServer({port:0,demo:'off',game:()=>game,rateHz:30,debug:()=>{}});for(const ch of ['radar','radarbars','rejoin','traffic']){const ws=new WS('ws://127.0.0.1:'+server.port+'/ws/'+ch);clients.push(ws);ws.on('message',x=>{const m=JSON.parse(x.toString());latest[ch]=m;if(ch==='traffic'){if(holdNative&&m.source==='iracing'){if(!withheld&&m.data?.behind?.method==='closing-rate'&&m.frame?.seq>holdSeq)withheld=m;}else rec.push(m)}});await new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no)});}
    // Wait for the actual new observation acknowledgement before publishing
    // the next raw frame. The final numeric assertion cannot sample t=.9.
    const anchor=source=>until(()=>latest.traffic?.source===source&&!latest.traffic.frame&&latest.traffic.data?.stale===true,'actual source anchor '+source);
    async function advance(source,change){const prior=latest.traffic?.frame;change();await until(()=>{const a=latest.traffic,b=latest.rejoin;if(a?.source!==source||!a.frame||!b?.frame||a.frame.generation!==b.frame.generation||a.frame.seq!==b.frame.seq)return false;if(source==='iracing'&&(latest.radar?.frame?.seq!==a.frame.seq||latest.radar?.frame?.generation!==a.frame.generation||latest.radarbars?.frame?.seq!==a.frame.seq))return false;return !prior||a.frame.generation>prior.generation||a.frame.generation===prior.generation&&a.frame.seq>prior.seq;},'accepted exact raw observation '+source);}
    await anchor('iracing');for(let i=1;i<=10;i++)await advance('iracing',()=>{ir=frame(i*.1,{arrayLag:true});});await until(()=>latest.traffic?.data?.behind?.method==='closing-rate','native measured');close(latest.traffic.data.behind.eta,5,.02);close(latest.traffic.data.ahead.eta,11,.03);close(latest.rejoin.data.cars[0].time,5,.02);const old=latest.traffic.frame.generation,oldPacket=latest.traffic;holdSeq=oldPacket.frame.seq;holdNative=true;
    await advance('iracing',()=>{ir=frame(1.05,{arrayLag:true});});assert.ok(withheld?.frame?.seq>oldPacket.frame.seq);
    await advance('iracing',()=>{ir=frame(1.1,{arrayLag:true,patch:{LapDistPct:NaN,CarLeftRight:5,Speed:0}});});assert.equal(latest.radarbars.data.left.length,2);assert.equal(latest.radar.data.front,null);assert.equal(latest.rejoin.data.close,true);
    game='lmu';lm={sc:200,te:210,dist:[500,440,560]};await anchor('lmu');for(let i=1;i<=10;i++)await advance('lmu',()=>{lm={sc:200+i*.1,te:210+i*.1,dist:[500+i,440+i*2,560+i*.5]};});await until(()=>latest.traffic?.source==='lmu'&&latest.traffic?.data?.behind?.method==='closing-rate','LMU measured and epoch');assert.ok(latest.traffic.frame.generation>old);close(latest.traffic.data.behind.eta,5,.02);close(latest.traffic.data.ahead.eta,11,.03);assert.equal(latest.rejoin.data.sideState,'unsupported');assert.equal(latest.radarbars.data.available,false);const lmuGen=latest.traffic.frame.generation;assert.equal(observed.at(-1),lmuGen);rec.push(withheld);assert.equal(observed.at(-1),lmuGen);assert.ok(withheld.frame.seq>oldPacket.frame.seq);
    holdNative=false;game='iracing';ir=frame(0,{id:993200,rev:2,tick:2000,arrayLag:true});await anchor('iracing');for(let i=1;i<=10;i++)await advance('iracing',()=>{ir=frame(i*.1,{id:993200,rev:2,tick:2000+i,arrayLag:true});});await until(()=>latest.traffic?.source==='iracing'&&latest.traffic?.data?.behind?.method==='closing-rate','native recovery');assert.ok(latest.traffic.frame.generation>lmuGen);close(latest.traffic.data.behind.eta,5,.02);
    // QA2 exact 40m vector, stale stock .45 and invalid -1 independently.
    for(const [k,stock] of [.45,-1].entries()){
      const point=i=>frame(i*.1,{id:993300+k,rev:4+k,tick:4000+k*100+i,patch:{LapDistPct:.495+i*.0005,Speed:5,CarIdxLapDistPct:[stock,.445+i*.0015,-1],CarIdxTrackSurface:[3,3,-1]}});
      ir=point(0);await anchor('iracing');for(let i=1;i<=10;i++)await advance('iracing',()=>{ir=point(i);});await until(()=>latest.traffic?.data?.behind?.method==='closing-rate','own canonical 5/15');close(latest.traffic.data.behind.distanceM,40,.002);close(latest.traffic.data.behind.eta,4,.02);close(latest.rejoin.data.cars[0].time,4,.02);
    }
    for(const [i,surface,pit] of [[0,1,false],[1,2,true],[2,99,false]]){
      await advance('iracing',()=>{ir=frame(1.1+i*.1,{id:993301,rev:5,tick:4211+i,patch:{LapDistPct:.5,Speed:0,CarIdxLapDistPct:[.5,.488,-1],CarIdxTrackSurface:[3,surface,-1],CarIdxOnPitRoad:[false,pit,false]}});});assert.equal(latest.radar.data.rear,null);assert.equal(latest.traffic.data.behind,null);assert.deepEqual(latest.rejoin.data.cars,[]);assert.equal(latest.rejoin.data.uncertain,surface===99);
    }
    const lastGen=latest.traffic.frame.generation;server.setDemo('on');await until(()=>latest.traffic?.source==='demo'&&latest.traffic.frame,'demo epoch');assert.ok(latest.traffic.frame.generation>lastGen);const demoGen=latest.traffic.frame.generation;server.setDemo('off');ir=frame(0,{id:993201,rev:6,tick:5000});await anchor('iracing');await advance('iracing',()=>{ir=frame(.1,{id:993201,rev:6,tick:5001});});assert.ok(latest.traffic.frame.generation>demoGen);
    await until(()=>['radar','radarbars','rejoin','traffic'].every(ch=>latest[ch]?.data?.stale===true),'frozen physics redacted');assert.ok(Object.values(server.health()).every(h=>h.errors===0));
  }finally{for(const ws of clients)ws.terminate();await delay(30);server?.close();}
});
