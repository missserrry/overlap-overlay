const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
// Training F1.1: finalization and presentation are separate, ordered streams.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {performance}=require('node:perf_hooks');
const {buildReference,compareLap}=require('../src/model/training');
const {buildBrakeZone,buildBrakeTrace,resetBrakeZone}=require('../src/model/brakezone');
const L=4000,base=[[200,240,.8],[300,340,.6]],actual=[[180,207,.8],[235,251,.4],[300,340,.6]];
const meta={source:'iracing',trackId:'qa_f11',trackConfig:'gp',carId:'qa_f11_gt3',trackLength:L};
const pedal=(d,events)=>events.find(([a,b])=>d>=a&&d<b)?.[2]??0;
function lap(events,length=L,speed=50){
  const ds=Array.from({length},(_,i)=>i);
  return{n:ds.length,dist:ds,t:ds.map(d=>d/speed),speed:ds.map(()=>speed),brk:ds.map(d=>pedal(d,events)),thr:ds.map(()=>.6),steer:ds.map(()=>0),meta:{...meta,trackLength:length},lap:{time:length/speed}};
}
const makeRef=(events=base,length=L,speed=50)=>buildReference(lap(events,length,speed),length);
function frame(d,t=d/50,{events=actual,length=L,speed=50,refId=17,session='s1',vars={}}={}){
  return{source:'iracing',trackIdentity:{...meta,trackLength:length,known:true},trackLength:length/1000+' km',fuelSessionKey:session,
    ref:{carIdx:0,userId:refId,carId:meta.carId,inWorld:true,lap:2,onPitRoad:false},
    vars:{PlayerCarIdx:0,CarIdxLapDistPct:[d/length],LapDistPct:d/length,Lap:1+Math.floor((t*speed+.00001)/length),LapCompleted:Math.floor((t*speed+.00001)/length),PlayerTrackSurface:3,OnPitRoad:false,
      Speed:speed,Brake:pedal(d,events),Throttle:.6,SteeringWheelAngle:0,IsOnTrack:true,SessionTime:t,...vars}};
}
function run(ref,from,to,opts={},time=d=>d/50){
  let m;for(let d=from;d<=to;d++){const r=frame(d,time(d),opts);m=buildBrakeZone(r,ref);buildBrakeTrace(r,ref);}
  return m;
}
const keys=m=>m.results.map(x=>[x.generation,x.seq]);
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-6,String(a)+' vs '+b);
function matched(x,id,delta){assert.equal(x.id,id);assert.equal(x.missed,false);assert.equal(x.unknown,false);close(x.startDelta,delta);}
test('Exact QA2 coalesced group: unique T1 -20m and T2 0m both emitted in batch and shown in order',()=>{
  const ref=makeRef();
  const off=compareLap(ref,lap(actual)).zones;close(off[0].startDelta,-20);close(off[1].startDelta,0);
  resetBrakeZone();assert.equal(run(ref,0,285).last,null);assert.equal(run(ref,286,379).last,null);
  const a=run(ref,380,380);matched(a.last,1,-20);assert.equal(a.pendingResults,1);
  assert.deepEqual(a.resultBatch.map(x=>x.id),[1,2]);assert.equal(a.results.length,2);
  assert.equal(new Set(keys(a).map(JSON.stringify)).size,2);
  matched(a.results[0],1,-20);matched(a.results[1],2,0);
  const d=buildBrakeZone(frame(380),ref);
  assert.deepEqual(d.resultFrame,a.resultFrame);assert.deepEqual(d.resultBatch,a.resultBatch);
  assert.equal(d.pendingResults,1);matched(d.last,1,-20);
  // New genuine source time, not packet count, controls dwell.
  matched(run(ref,381,429).last,1,-20);
  const b=run(ref,430,430);matched(b.last,2,0);assert.equal(b.pendingResults,0);
  assert.equal(b.last.seq,a.resultBatch[1].seq);assert.equal(b.last.generation,a.last.generation);
  assert.deepEqual(keys(b),keys(a));assert.deepEqual(b.resultBatch,[]);
});
test('Three jointly finalized events retain all identities, ordered one-per-fresh-second presentation',()=>{
  const refs=[...base,[400,440,.7]],mine=[...actual,[400,440,.7]],ref=makeRef(refs),opt={events:mine};
  resetBrakeZone();assert.equal(run(ref,0,479,opt).last,null);
  const a=run(ref,480,480,opt);assert.deepEqual(a.resultBatch.map(x=>x.id),[1,2,3]);assert.equal(a.pendingResults,2);
  matched(a.last,1,-20);matched(run(ref,481,529,opt).last,1,-20);
  const b=run(ref,530,530,opt);matched(b.last,2,0);assert.equal(b.pendingResults,1);
  const c=run(ref,531,580,opt);matched(c.last,3,0);assert.equal(c.pendingResults,0);
  assert.deepEqual(c.results.map(x=>x.id),[1,2,3]);assert.deepEqual(keys(c),keys(a));
});
test('Coalesced unknowns and confirmed missed result are queued as real outcomes, never fabricated numerical comparison',()=>{
  const ref=makeRef(),opt={events:[[200,340,.8]]};
  resetBrakeZone();const a=run(ref,0,380,opt);
  assert.deepEqual(a.resultBatch.map(x=>[x.id,x.unknown,x.missed,x.startDelta]),[[1,true,false,null],[2,true,false,null]]);
  assert.equal(a.last.id,1);assert.equal(a.last.unknown,true);
  const b=run(ref,381,430,opt);assert.equal(b.last.id,2);assert.equal(b.last.unknown,true);
  const missedRef=makeRef([[200,240,.8],[350,390,.6]]),missing={events:[[120,145,.65],[200,240,.8]]};
  resetBrakeZone();const c=run(missedRef,0,430,missing);
  assert.deepEqual(c.resultBatch.map(x=>x.id),[1,2]);matched(c.last,1,0);
  assert.equal(c.resultBatch[1].missed,true);assert.equal(c.resultBatch[1].unknown,false);
  const d=run(missedRef,431,480,missing);assert.equal(d.last.id,2);assert.equal(d.last.missed,true);
  assert.equal(d.last.startDelta,null);assert.equal(d.last.entrySpeedDelta,null);
});
test('Old-lap pending result keeps its original identity and explicit lap marker across own physical line',()=>{
  const length=1000,refs=[[800,840,.8],[900,940,.6]],events=[[780,807,.8],[835,851,.4],[900,940,.6]],ref=makeRef(refs,length),opt={length,events};
  resetBrakeZone();const a=run(ref,0,980,opt);
  assert.deepEqual(a.resultBatch.map(x=>x.id),[1,2]);matched(a.last,1,-20);
  run(ref,981,999,opt);
  const first=run(ref,0,0,opt,d=>(1000+d)/50);assert.equal(first.last.seq,a.last.seq);
  assert.equal(first.last.previousLap,true);assert.equal(first.last.lapOffset,1);
  assert.equal(first.last.lapNo,0);assert.equal(first.pendingResults,1);
  const second=run(ref,1,30,opt,d=>(1000+d)/50);matched(second.last,2,0);
  assert.equal(second.last.previousLap,true);assert.equal(second.last.lapOffset,1);assert.equal(second.last.seq,a.resultBatch[1].seq);
  const next=run(ref,31,980,opt,d=>(1000+d)/50);
  assert.equal(next.resultBatch.length,2);assert.equal(next.resultBatch[0].lapNo,1);
  assert.equal(next.resultBatch[0].previousLap,false);assert.ok(next.resultBatch[0].seq>a.resultBatch[1].seq);
  assert.equal(next.resultBatch[0].generation,a.last.generation);
  assert.equal(next.results.length,4);
});
test('Same-frame dual subscribers and repeated physics are idempotent; trace-only observation produces same delivery',()=>{
  const ref=makeRef();
  resetBrakeZone();const a=run(ref,0,380);
  const both={current:a.last.id,pending:a.pendingResults,batch:a.resultBatch.map(x=>[x.id,x.seq]),f:a.resultFrame.seq};
  resetBrakeZone();
  for(let d=0;d<=380;d++)buildBrakeTrace(frame(d),ref);
  const b=buildBrakeZone(frame(380),ref);
  assert.deepEqual({current:b.last.id,pending:b.pendingResults,batch:b.resultBatch.map(x=>[x.id,x.seq]),f:b.resultFrame.seq},both);
  for(let k=0;k<200;k++){const r=frame(380);buildBrakeTrace(r,ref);const m=buildBrakeZone(r,ref);assert.equal(m.last.id,1);assert.equal(m.last.seq,b.last.seq);assert.equal(m.resultFrame.seq,b.resultFrame.seq);assert.equal(m.pendingResults,1);}
});
test('Backend fixed source clock expires old queue, duplicate cannot rearm; fresh progressing source resets generation',t=>{
  let wall=0;t.mock.method(performance,'now',()=>wall);
  const ref=makeRef();resetBrakeZone();const a=run(ref,0,380);
  wall=999;const b=buildBrakeZone(frame(380),ref);matched(b.last,1,-20);assert.equal(b.resultFrame.seq,a.resultFrame.seq);
  wall=1001;const stale=buildBrakeZone(frame(380),ref);assert.equal(stale.active,false);assert.equal(stale.reason,'stale');assert.equal(stale.last,undefined);
  wall=1200;assert.equal(buildBrakeTrace(frame(380),ref).reason,'stale');
  const recovered=buildBrakeZone(frame(381),ref);assert.equal(recovered.active,true);
  // Rejoining after a gap may finalize new, explicitly unknown zones because
  // the previous measurement coverage is absent; none is an inherited result.
  assert.ok(recovered.resultFrame.generation>a.resultFrame.generation);
  assert.ok(recovered.results.every(x=>x.generation===recovered.resultFrame.generation&&x.unknown&&!x.missed&&x.startDelta==null));
  assert.ok(recovered.last==null||recovered.last.unknown&&recovered.last.startDelta==null);
});
test('Identity, reference, rewind/reversal and missing channel clear queued results without duplicates or old directives',()=>{
  const ref=makeRef(),other=makeRef();
  for(const kind of ['identity','reference','session','reverse','time','missing','replay']){
    resetBrakeZone();const prior=run(ref,0,380);assert.equal(prior.pendingResults,1);let m;
    if(kind==='identity')m=buildBrakeZone(frame(381,381/50,{refId:18}),ref);
    if(kind==='reference'){const r=frame(380);buildBrakeZone(r,ref);m=buildBrakeZone(r,other);}
    if(kind==='session')m=buildBrakeZone(frame(381,381/50,{session:'s2'}),ref);
    if(kind==='reverse')m=buildBrakeZone(frame(330,381/50),ref);
    if(kind==='time')m=buildBrakeZone(frame(381,1),ref);
    if(kind==='missing'){
      assert.equal(buildBrakeZone(frame(381,381/50,{vars:{Brake:undefined}}),ref).active,false);
      m=buildBrakeZone(frame(382),ref);
    }
    if(kind==='replay'){
      assert.equal(buildBrakeZone(frame(381,381/50,{vars:{IsReplayPlaying:true}}),ref).active,false);
      m=buildBrakeZone(frame(382),ref);
    }
    assert.ok(m.last==null||m.last.unknown&&!m.last.missed&&m.last.startDelta==null,kind);
    if(m.active){
      assert.ok(m.resultFrame.generation>prior.resultFrame.generation,kind);
      assert.ok(m.results.every(x=>x.generation===m.resultFrame.generation&&x.unknown&&!x.missed&&x.startDelta==null),kind);
      assert.ok(m.pendingResults<=m.results.length,kind);
    }
  }
});
function renderer(){
  let receive,watch,designChange,wall=0;
  const root={className:'bz hidden',innerHTML:'',style:{setProperty(){}},offsetWidth:360,offsetHeight:170,classList:{add(){},remove(){}}};
  const source=fs.readFileSync(path.join(__dirname,'../overlays/brakezone/brakezone.js'),'utf8').replace(/^import .*$/gm,'');
  const ctx=vm.createContext({timingReceiver:makeReceiver(()=>wall),setupPage:()=>new URLSearchParams(),onDesignChange:fn=>{designChange=fn},document:{getElementById:()=>root},window:{innerWidth:360,innerHeight:170,addEventListener(){}},connect(channel,next){assert.equal(channel,'brakezone');receive=next;},setInterval(fn){watch=fn;},performance:{now:()=>wall}});
  vm.runInContext(source,ctx);assert.equal(typeof designChange,'function');return{root,theme:mode=>designChange(mode),send(m,at=wall){wall=at;receive({data:m,frame:m?.resultFrame?{...m.resultFrame,ageMs:0}:null})},expire(at){wall=at;watch()}};
}
test('Actual renderer shows each sequential result, pending count and previous-lap marker; repeated/old frames do not revive expiry',()=>{
  const ref=makeRef(),view=renderer();resetBrakeZone();const a=run(ref,0,380);
  view.send(a);assert.match(view.root.innerHTML,/data-result-seq="1"/);assert.match(view.root.innerHTML,/\u0422\u0031/);assert.match(view.root.innerHTML,/\+1<\/small>/);
  view.theme('redesign');assert.match(view.root.innerHTML,/data-result-seq="1"/);view.theme('classic');assert.match(view.root.innerHTML,/data-result-seq="1"/);
  view.send(a,990);view.expire(1001);assert.doesNotMatch(view.root.innerHTML,/data-result-seq/);
  view.send(a,1100);assert.doesNotMatch(view.root.innerHTML,/data-result-seq/);
  const b=run(ref,381,430);view.send(b,1200);assert.match(view.root.innerHTML,/data-result-seq="2"/);
  assert.match(view.root.innerHTML,/\u0422\u0032/);assert.doesNotMatch(view.root.innerHTML,/\+1<\/small>/);
  view.send(a,1250);assert.match(view.root.innerHTML,/data-result-seq="2"/);
  view.send(null,1300); // reconnect can restart generation numbering
  view.send({...b,resultFrame:{generation:1,seq:1},last:{...b.last,generation:1,seq:1,previousLap:true,lapOffset:1}},1400);
  assert.match(view.root.innerHTML,/\u043f\u0440\. \u043a\u0440\u0443\u0433/);
});
test('Pathological dense but advancing multi-lap backlog stays bounded and explicitly reports older unshown expiry',()=>{
  const length=1000,speed=100,events=Array.from({length:20},(_,i)=>[60+i*44,76+i*44,.8]),ref=makeRef(events,length,speed),opt={length,speed,events};
  const seen=new Set();let m;
  resetBrakeZone();for(let lp=0;lp<7;lp++)for(let d=0;d<length;d++){
    m=buildBrakeZone(frame(d,(lp*length+d)/speed,opt),ref);
    for(const x of m.resultBatch){
      const k=x.generation+':'+x.seq;assert.equal(seen.has(k),false);seen.add(k);
    }
  }
  assert.equal(seen.size,7*ref.zones.length);
  assert.ok(m.pendingResults<=Math.max(32,2*ref.zones.length));
  assert.ok(m.expiredResults>0);
  assert.equal(m.results.filter(x=>x.lapNo>=5).length,2*ref.zones.length);
  const view=renderer();view.send(m);assert.match(view.root.innerHTML,/![1-9]\d*<\/small>/);
});
test('Actual loopback SDK/server/WS coalesced results: every finalized event visible in wire, display sequence correct', {timeout:20000}, async t=>{
  const {IRacingSdk}=require('../src/telemetry/irsdk'),{LmuSdk}=require('../src/telemetry/lmu'),{startServer}=require('../src/server/server'),WS=require('ws');
  const ref=makeRef(),session={WeekendInfo:{SessionID:173,SubSessionID:173,TrackName:meta.trackId,TrackConfigName:meta.trackConfig,TrackLength:'4 km'},DriverInfo:{DriverCarIdx:0,Drivers:[{CarIdx:0,UserID:17,UserName:'Synthetic',CarNumber:'04',CarClassID:1,CarClassShortName:'GT3',CarPath:meta.carId,CarClassEstLapTime:80}]},SessionInfo:{Sessions:[{SessionNum:0,SessionType:'Race',SessionTime:'unlimited'}]},SplitTimeInfo:{Sectors:[{SectorNum:0,SectorStartPct:0}]}};
  let d=0,target=0,server,ws,trace,latest,traceData;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  async function until(fn){const end=Date.now()+14000;while(Date.now()<end){if(fn())return;await wait(10);}throw Error('timeout '+d);}
  t.mock.method(IRacingSdk.prototype,'read',function(){
    this.ptr=true;if(d<target)d++;
    const p=d/L,v=frame(d).vars;
    return{connected:true,tick:d,sessionVersion:1,session,vars:{...v,SessionNum:0,CamCarIdx:0,SessionState:4,CarIdxTrackSurface:[3],CarIdxLap:[1],CarIdxLapCompleted:[0],CarIdxOnPitRoad:[false],Lap:1,LapCompleted:0,PlayerCarMyIncidentCount:0,SessionFlags:4,CarIdxPosition:[1],CarIdxClassPosition:[1],LapCurrentLapTime:d/50}};
  });
  t.mock.method(IRacingSdk.prototype,'close',function(){this.ptr=null});
  t.mock.method(LmuSdk.prototype,'read',function(){this.ptr=true;return{connected:false}});
  t.mock.method(LmuSdk.prototype,'close',function(){this.ptr=null});
  const seen=new Map(),seqs=[],view=renderer();
  try{
    server=await startServer({port:0,demo:'off',game:'iracing',rateHz:180,debug:()=>{},trainingRef:ref});
    ws=new WS('ws://127.0.0.1:'+server.port+'/ws/brakezone');ws.on('message',x=>{
      latest=JSON.parse(x.toString()).data;
      for(const r of latest?.resultBatch||[])seen.set(r.generation+':'+r.seq,r);
      if(latest?.last&&seqs.at(-1)!==latest.last.seq)seqs.push(latest.last.seq);
    });
    trace=new WS('ws://127.0.0.1:'+server.port+'/ws/braketrace');trace.on('message',x=>traceData=JSON.parse(x.toString()).data);
    for(const s of [ws,trace])if(s.readyState!==WS.OPEN)await new Promise((ok,no)=>{s.once('open',ok);s.once('error',no)});
    target=2;await until(()=>latest?.active&&traceData?.active);target=380;
    await until(()=>d===380&&latest?.last?.id===1);matched(latest.last,1,-20);assert.equal(latest.pendingResults,1);
    assert.deepEqual([...seen.values()].map(x=>x.id),[1,2]);view.send(latest);assert.match(view.root.innerHTML,/data-result-seq="1"/);
    target=430;await until(()=>d===430&&latest?.last?.id===2);matched(latest.last,2,0);assert.equal(latest.pendingResults,0);
    view.send(latest,1000);assert.match(view.root.innerHTML,/data-result-seq="2"/);assert.deepEqual(seqs,[1,2]);assert.equal(server.health().brakezone.errors,0);
  }finally{ws?.terminate();trace?.terminate();await wait(20);server?.close();}
});
