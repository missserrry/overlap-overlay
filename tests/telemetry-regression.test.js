
// Synthetic test data builders: no game files, accounts or external services.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');

function sample(seconds, period=60, length=4000) {
  const phase = seconds + period / 2;
  const lap = Math.floor(phase / period) + 1;
  const pct = (phase % period) / period;
  const theta = 2 * Math.PI * pct;
  const brk = pct >= .22 && pct < .28 ? .75 : 0;
  const speed = length / period;
  const radius = length / (2 * Math.PI);
  const metresPerDegree = 6378137 * Math.PI / 180;
  const lat = 44 + radius * Math.cos(theta) / metresPerDegree;
  const lon = 10 + radius * Math.sin(theta) / (metresPerDegree * Math.cos(44 * Math.PI / 180));
  return { lap, pct, dist:length*pct, brk, speed, lat, lon, throttle:brk>.1?.15:.85 };
}

const channels = [
  ['SessionTime', 5, (s,t)=>t], ['SessionNum',2,()=>0], ['Lap',2,s=>s.lap],
  ['LapDist',4,s=>s.dist], ['LapDistPct',4,s=>s.pct],
  ['Lat',5,s=>s.lat], ['Lon',5,s=>s.lon], ['Alt',4,()=>0],
  ['YawNorth',4,s=>s.pct*2*Math.PI],
  ['Speed',4,s=>s.speed], ['Throttle',4,()=>.5], ['ThrottleRaw',4,s=>s.throttle],
  ['Brake',4,()=>.1], ['BrakeRaw',4,s=>s.brk], ['Clutch',4,()=>1],
  ['SteeringWheelAngle',4,()=>.1], ['Gear',2,()=>4], ['RPM',4,()=>5000],
  ['OnPitRoad',1,()=>0], ['PlayerTrackSurface',2,()=>3],
  ['PlayerCarMyIncidentCount',2,()=>0], ['LapLastLapTime',4,()=>60],
];

function makeIbt({ seconds=180, hz=10, corrupt=null, delayed=false, imperial=false, omit=[] }={}) {
  const yaml=Buffer.from(
    'WeekendInfo:\n  TrackDisplayName: QA Oval\n  TrackName: qa-oval\n  TrackConfigName: GP\n  TrackLength: '+(imperial?'2.48548477 mi':'4.0 km')+'\n'+
    'DriverInfo:\n  DriverCarIdx: 0\n  DriverCarRedLine: 8000\n  Drivers:\n  - CarIdx: 0\n    UserName: Synthetic Driver\n    CarScreenName: QA GT3\n    CarClassShortName: GT3\n    CarPath: qa-car\n'+
    'SplitTimeInfo:\n  Sectors:\n  - SectorStartPct: 0.0\n  - SectorStartPct: 0.333333\n  - SectorStartPct: 0.666667\n\0','latin1');
  const vars=channels.filter(([name])=>!omit.includes(name)).map(([name,type,get],i)=>({name,type,get:delayed&&name==='Lap'?(_s,t)=>sample(t-.2).lap:get,offset:i*8}));
  const bufLen=vars.length*8, varHeaderOffset=144, sessionInfoOffset=varHeaderOffset+vars.length*144;
  const bufOffset=sessionInfoOffset+yaml.length;
  const count=seconds*hz+1;
  const buf=Buffer.alloc(bufOffset+count*bufLen);
  buf.writeInt32LE(2,0); buf.writeInt32LE(hz,8); buf.writeInt32LE(yaml.length,16);
  buf.writeInt32LE(sessionInfoOffset,20); buf.writeInt32LE(vars.length,24);
  buf.writeInt32LE(varHeaderOffset,28); buf.writeInt32LE(1,32); buf.writeInt32LE(bufLen,36);
  buf.writeInt32LE(bufOffset,52); buf.writeBigInt64LE(1700000000n,112);
  buf.writeDoubleLE(0,120); buf.writeDoubleLE(seconds,128);
  buf.writeInt32LE(Math.max(0,Math.floor(seconds/60)-1),136);buf.writeInt32LE(count,140);
  vars.forEach((v,i)=>{
    const o=varHeaderOffset+i*144;buf.writeInt32LE(v.type,o);
    buf.writeInt32LE(v.offset,o+4);buf.writeInt32LE(1,o+8);buf.write(v.name,o+16,'latin1');
  });
  yaml.copy(buf,sessionInfoOffset);
  for(let i=0;i<count;i++){
    const t=i/hz,s=sample(t);
    vars.forEach(v=>{
      const o=bufOffset+i*bufLen+v.offset, value=v.get(s,t);
      if(v.type===5)buf.writeDoubleLE(value,o);else if(v.type===4)buf.writeFloatLE(value,o);
      else if(v.type===2)buf.writeInt32LE(value,o);else buf.writeUInt8(value,o);
    });
  }
  if(corrupt==='badOffset') buf.writeInt32LE(buf.length+10,28);
  if(corrupt==='badVariable') buf.writeInt32LE(bufLen+8,varHeaderOffset+4);
  if(corrupt==='badRate') buf.writeInt32LE(0,8);
  return buf;
}

const CRC_TABLE=Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
function crc32(buf){let c=0xffffffff;for(const b of buf)c=CRC_TABLE[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
function makeZip(entries) {
  let offset=0; const locals=[], centrals=[];
  for(const entry of entries){
    const name=Buffer.from(entry.name,'utf8'), plain=Buffer.from(entry.data), method=entry.deflate?8:0;
    const compressed=method===8?zlib.deflateRawSync(plain):plain;
    const local=Buffer.alloc(30), central=Buffer.alloc(46), crc=crc32(plain);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);
    local.writeUInt16LE(method,8);local.writeUInt32LE(crc,14);
    local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(plain.length,22);local.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);
    central.writeUInt16LE(0x800,8);central.writeUInt16LE(method,10);central.writeUInt32LE(crc,16);
    central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(plain.length,24);central.writeUInt16LE(name.length,28);
    central.writeUInt32LE(offset,42);
    locals.push(local,name,compressed);centrals.push(central,name);
    offset+=local.length+name.length+compressed.length;
  }
  const center=Buffer.concat(centrals), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(center.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,center,end]);
}

function makeLd({seconds=180,hz=10}={}) {
  const vs=[
    ['Session Elapsed Time','s',(s,t)=>t],['Lap Number','',s=>s.lap],
    ['Ground Speed','km/h',s=>s.speed*3.6],['Throttle Pos','%',s=>s.throttle*100],
    ['Brake Pos','%',s=>s.brk*100],['Clutch Pos','%',()=>0],['Steering Wheel Position','deg',s=>10*Math.sin(s.pct*2*Math.PI)],
    ['Engine RPM','rpm',()=>5000],['Gear','',()=>4],['GPS Latitude','deg',s=>s.lat],['GPS Longitude','deg',s=>s.lon],
  ];
  const count=seconds*hz+1, first=0x400, base=first+vs.length*124;
  const buf=Buffer.alloc(base+vs.length*count*4);
  buf.writeUInt32LE(0x40,0);buf.writeUInt32LE(first,8);
  buf.write('14/11/2023',0x5e);buf.write('10:10:10',0x7e);
  buf.write('Synthetic Driver',0x9e);buf.write('QA GT3',0xde);buf.write('QA Oval',0x15e);
  vs.forEach(([name,unit,get],i)=>{
    const o=first+i*124, data=base+i*count*4;
    buf.writeUInt32LE(i===vs.length-1?0:o+124,o+4);
    buf.writeUInt32LE(data,o+8);buf.writeUInt32LE(count,o+12);
    buf.writeUInt16LE(7,o+18);buf.writeUInt16LE(4,o+20);buf.writeUInt16LE(hz,o+22);
    buf.write(name,o+32);buf.write(unit,o+72);
    for(let j=0;j<count;j++){const t=j/hz;buf.writeFloatLE(get(sample(t),t),data+j*4);}
  });
  return buf;
}

async function makeDuck(file,{seconds=180,hz=10,omit=[],short=[]}={}){
  const {DuckDBInstance}=require('@duckdb/node-api');const inst=await DuckDBInstance.create(file);
  const conn=await inst.connect();
  const id=s=>'"'+s.replace(/"/g,'""')+'"';const lit=s=>"'"+s.replace(/'/g,"''")+"'";
  try{
    await conn.run('create table metadata(key varchar,value varchar)');
    for(const [k,v] of Object.entries({CarName:'QA GT3',CarClass:'GT3',TrackName:'QA Oval',TrackLayout:'GP',DriverName:'Synthetic Driver',RecordingTime:'2023-11-14T10_10_10',SessionType:'Practice'})) await conn.run('insert into metadata values ('+lit(k)+','+lit(v)+')');
    await conn.run('create table channelsList(name varchar,freq int)');
    const n=seconds*hz+1, rows=Array.from({length:n},(_,i)=>sample(i/hz));
    const cs=[['GPS Time',(_s,i)=>i/hz],['GPS Latitude',s=>s.lat],['GPS Longitude',s=>s.lon],['Lap Dist',s=>s.dist],['Ground Speed',s=>s.speed*3.6],['Throttle Pos',()=>50],['Throttle Pos Unfiltered',s=>s.throttle*100],['Brake Pos',()=>10],['Brake Pos Unfiltered',s=>s.brk*100],['Clutch Pos',()=>0],['Steering Pos',()=>5],['Engine RPM',()=>5000],['Path Lateral',()=>0],['Track Edge',()=>6]];
    for(const [name,get] of cs.filter(([name])=>!omit.includes(name))){
      await conn.run('insert into channelsList values ('+lit(name)+','+hz+')');
      await conn.run('create table '+id(name)+'(value double)');
      const total=short.includes(name)?Math.min(n,Math.floor(hz*20)):n;
      for(let i=0;i<total;i+=300)await conn.run('insert into '+id(name)+' values '+rows.slice(i,Math.min(i+300,total)).map((s,j)=>'('+get(s,i+j)+')').join(','));
    }
    const marks=[];for(let t=30,num=2;t<=seconds;t+=60,num++)marks.push([t,num]);
    for(const [name,ev] of [['Lap',marks],['Lap Time',marks.map(([t])=>[t,60])],['Gear',[[0,4]]],['In Pits',[[0,0]]],['Current Sector',[[0,2],[10,0],[30,1],[50,2],[70,0],[90,1],[110,2],[130,0],[150,1]]]]){
      await conn.run('create table '+id(name)+'(ts double,value double)');
      if(ev.length) await conn.run('insert into '+id(name)+' values '+ev.map(([t,v])=>'('+t+','+v+')').join(','));
    }
  }finally{conn.closeSync();inst.closeSync();}
}



const test = require('node:test');
const os = require('node:os');
const S = require('../src/telemetry/files/session');
const T = require('../src/model/training');
const { TelemetryLibrary } = require('../src/telemetry/files/library');

function temp(t) {
  const base=fs.realpathSync(os.tmpdir()), root=fs.mkdtempSync(path.join(base,'overlap-file-qa-'));
  t.after(()=>{
    const real=fs.realpathSync(root);
    assert.equal(path.dirname(real).toLowerCase(),base.toLowerCase());
    assert.match(path.basename(real),/^overlap-file-qa-/);
    fs.rmSync(real,{recursive:true,force:true});
  });
  return root;
}
const write=(dir,name,buf)=>{const p=path.join(dir,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,buf);return p;};
const near=(a,b,tol=.03)=>{assert.ok(Number.isFinite(a));assert.ok(Math.abs(a-b)<=tol,'expected '+b+' got '+a);};
const finite=(a)=>assert.ok(a&&a.length&&a.every(Number.isFinite));
const cleanLaps=s=>s.laps.filter(l=>l.valid&&l.complete);
const ldXml='<Root><Value Id="Total Laps" Value="2"/><Value Id="Fastest Time" Value="1:00.000"/><Value Id="Fastest Lap" Value="1"/></Root>';

test('iRacing .ibt session metadata, raw controls, full laps, track geometry and training reference',async t=>{
  const dir=temp(t), file=write(dir,'qa.ibt',makeIbt());
  const info=await S.describe(file);assert.equal(info.source,'iracing');assert.equal(info.track,'QA Oval');assert.equal(info.driver,'Synthetic Driver');
  const s=await S.load(file);near(s.meta.trackLength,4000);assert.equal(cleanLaps(s).length,2);
  for(const l of cleanLaps(s))near(l.time,60,.15);
  const l=S.lapSlice(s,s.laps.indexOf(cleanLaps(s)[0]));finite(l.t);finite(l.dist);finite(l.speed);
  near(l.brk.reduce((a,b)=>Math.max(a,b),0),.75,.01);near(l.thr[0],.85,.01);
  const map=S.trackModel(s);assert.ok(map&&map.closed);finite(map.lat);finite(map.lon);
  const ref=T.buildReference(l,4000);assert.ok(ref.zones.length>=1);
  assert.ok(ref.zones.every(z=>Number.isFinite(z.start)&&Number.isFinite(z.minSpeed)));
  assert.equal(S.lapSlice(s,999),null);
});

test('IBT physical finish crossings survive a delayed Lap counter',async t=>{
  const dir=temp(t),file=write(dir,'delayed.ibt',makeIbt({delayed:true}));
  const s=await S.load(file),laps=cleanLaps(s);assert.equal(laps.length,2);
  for(const l of laps)near(l.time,60,.15);
});
test('IBT imperial track length is converted to metres',async t=>{
  const dir=temp(t),file=write(dir,'miles.ibt',makeIbt({imperial:true}));
  const s=await S.load(file);near(s.meta.trackLength,4000,.05);
});

test('IBT required Speed channel cannot silently create zero speed for all samples',async t=>{
  const dir=temp(t),file=write(dir,'missing-speed.ibt',makeIbt({omit:['Speed']}));
  await assert.rejects(()=>S.load(file));
});

test('IBT missing optional GPS and controls are not fake zero readings / map',async t=>{
  const dir=temp(t),file=write(dir,'missing.ibt',makeIbt({omit:['Lat','Lon','Throttle','ThrottleRaw','Brake','BrakeRaw','Clutch']}));
  const s=await S.load(file);assert.ok(s.lat===null&&s.lon===null,'GPS unavailable must be null');assert.ok(S.trackModel(s)===null,'No map without GPS');
  for(const key of ['thr','brk','clu'])assert.ok(s[key]===null||s[key].every(v=>!Number.isFinite(v)),key+' should be unknown, not zero');
  for(const key of ['gps','thr','brk','clu'])assert.equal(s.meta.available?.[key],false,key+' availability');
});

test('IBT truncated/bad offsets and malformed variable metadata fail cleanly',async t=>{
  const dir=temp(t);
  for(const [name,bytes] of [['short.ibt',Buffer.alloc(20)],['bad-header.ibt',makeIbt({corrupt:'badOffset'})],
      ['bad-var.ibt',makeIbt({corrupt:'badVariable'})],['bad-rate.ibt',makeIbt({corrupt:'badRate'})]]){
    const file=write(dir,name,bytes);
    await assert.rejects(()=>S.load(file),e=>e instanceof Error&&!(e instanceof RangeError),'Controlled error for '+name);
  }
});

test('A partial-only telemetry recording does not pretend to have a complete track map',async t=>{
  const dir=temp(t), file=write(dir,'partial.ibt',makeIbt({seconds:20}));
  const s=await S.load(file);assert.equal(cleanLaps(s).length,0);assert.ok(S.trackModel(s)===null,'Partial recording must not be used as full track map');
});

test('A twenty-lap IBT recording keeps all complete laps and supports late-lap selection',async t=>{
  const dir=temp(t),file=write(dir,'long.ibt',makeIbt({seconds:1260}));
  const s=await S.load(file),laps=cleanLaps(s);assert.equal(laps.length,20);
  const last=S.lapSlice(s,s.laps.indexOf(laps.at(-1)));finite(last.t);finite(last.dist);near(last.lap.time,60,.15);
});

test('LMU .duckdb session channels normalize km/h and percent, retain complete laps and finite map',async t=>{
  const dir=temp(t),file=path.join(dir,'qa.duckdb');await makeDuck(file);
  const before=fs.readFileSync(file);
  const d=await S.describe(file);assert.equal(d.source,'lmu');assert.equal(d.track,'QA Oval');
  const s=await S.load(file);
  const laps=cleanLaps(s);assert.equal(laps.length,2);near(laps[0].time,60,.15);near(s.speed[0],4000/60,.01);
  near(s.brk.reduce((a,b)=>Math.max(a,b),0),.75,.01);finite(s.t);
  const map=S.trackModel(s);assert.ok(map);finite(map.lat);finite(map.lon);
  assert.deepEqual(fs.readFileSync(file),before,'Source DB must not change during copy/read');
});

test('LMU without GPS and pedals exposes unavailable samples, not a fictional map',async t=>{
  const dir=temp(t),file=path.join(dir,'no-gps.duckdb');
  await makeDuck(file,{omit:['GPS Latitude','GPS Longitude','Throttle Pos','Throttle Pos Unfiltered','Brake Pos','Brake Pos Unfiltered']});
  const s=await S.load(file);assert.ok(s.lat===null&&s.lon===null,'GPS unavailable must be null');assert.ok(S.trackModel(s)===null,'No map without GPS');
  for(const key of ['thr','brk'])assert.ok(s[key]===null||s[key].every(v=>!Number.isFinite(v)));
  for(const key of ['gps','thr','brk'])assert.equal(s.meta.available?.[key],false,key+' availability');
});

test('LMU partial recording exposes observed distance but not a guessed track length or track map',async t=>{
  const dir=temp(t),file=path.join(dir,'partial.duckdb');await makeDuck(file,{seconds:20});
  const s=await S.load(file);assert.equal(s.meta.trackLength,0);assert.ok(Number.isFinite(s.meta.observedDistance)&&s.meta.observedDistance>0);assert.ok(S.trackModel(s)===null);
});

test('Missing essential LMU distance channel produces a controlled rejection',async t=>{
  const dir=temp(t),file=path.join(dir,'no-dist.duckdb');await makeDuck(file,{omit:['Lap Dist']});
  await assert.rejects(()=>S.load(file));
});

test('MoTeC LD and LDX pair yields complete laps, proper speed units and valid metadata',async t=>{
  const dir=temp(t),file=write(dir,'qa.ld',makeLd());write(dir,'qa.ldx',ldXml);
  const d=await S.describe(file);assert.equal(d.car,'QA GT3');assert.equal(d.track,'QA Oval');near(d.bestTime,60);
  const s=await S.load(file);assert.equal(cleanLaps(s).length,2);near(s.speed[0],4000/60,.01);
  const map=S.trackModel(s);assert.ok(map);finite(map.lat);finite(map.lon);
});

test('MoTeC bad data pointer is rejected without a raw range/type error',async t=>{
  const dir=temp(t),buf=makeLd();
  // Lap Number channel is the second descriptor; deliberately tiny malformed pointer.
  buf.writeUInt32LE(buf.length+10,0x400+124+8);
  const file=write(dir,'bad.ld',buf);
  await assert.rejects(()=>S.load(file),e=>e instanceof Error&&!(e instanceof RangeError)&&!(e instanceof TypeError));
});

let recv=null, seq=0, pending=new Map();
const savedParentPort=process.parentPort;
const harness={on(event,fn){assert.equal(event,'message');recv=fn;},postMessage(msg){const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);msg.ok?p.resolve(msg.data):p.reject(new Error(msg.error));}};
let W;
try{process.parentPort=harness;W=require('../src/telemetry/files/worker');}finally{process.parentPort=savedParentPort;}
// The worker used an implicit parent port in older versions; keep the harness
// scoped to calls only if the direct test API has not yet been exported.
async function call(msg){
  if(typeof W.handle==='function')return W.handle(msg);
  if(msg.op==='import'&&typeof W.importFiles==='function')return W.importFiles(msg.paths,msg.refsDir);
  assert.equal(typeof recv,'function','Worker message handler');
  const prev=process.parentPort;process.parentPort=harness;
  try{return await new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});recv({data:{...msg,id}});});}
  finally{process.parentPort=prev;}
}
const imports=(paths,refsDir)=>call({op:'import',paths,refsDir});
function within(root,file){const rel=path.relative(root,file);return rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);}

test('Import rejects empty/corrupt files; they are not reported as successfully added',async t=>{
  const root=temp(t),refs=path.join(root,'refs');
  const a=write(root,'empty.ibt',Buffer.alloc(0)),b=write(root,'bad.ld',Buffer.alloc(5000));
  const result=await imports([a,b],refs);
  assert.equal(result.added.length,0);assert.equal(result.skipped.length,2);
  assert.equal(fs.readdirSync(refs).length,0);
});

test('Identical telemetry re-import reuses an existing reference, distinct data gets a separate file',async t=>{
  const root=temp(t),refs=path.join(root,'refs');
  const a=write(root,'a/qa.ibt',makeIbt()),b=write(root,'b/qa.ibt',makeIbt()),c=write(root,'c/qa.ibt',makeIbt({seconds:240}));
  const first=(await imports([a],refs)).added[0];
  const duplicate=await imports([b],refs);assert.deepEqual(duplicate.added,[first]);
  assert.deepEqual(duplicate.duplicates,[first]);
  const distinct=(await imports([c],refs)).added[0];assert.notEqual(first,distinct);
  assert.deepEqual(fs.readFileSync(first),fs.readFileSync(a));assert.deepEqual(fs.readFileSync(distinct),fs.readFileSync(c));
});

test('Archive import retains the LD/LDX association when the LD name already exists',async t=>{
  const root=temp(t),refs=path.join(root,'refs');
  const one=write(root,'first/qa.ld',makeLd());const first=(await imports([one],refs)).added[0];
  const zip=write(root,'second.zip',makeZip([{name:'nested/qa.ld',data:makeLd({seconds:240}),deflate:true},{name:'nested/qa.ldx',data:ldXml,deflate:true}]));
  const two=await imports([zip],refs);
  assert.equal(two.added.length,1);const second=two.added[0];assert.notEqual(second,first);
  assert.equal(fs.readFileSync(second.replace(/\.ld$/i,'.ldx'),'utf8'),ldXml);
  assert.ok(!fs.existsSync(first.replace(/\.ld$/i,'.ldx')));
});

test('Archive import remains contained in chosen reference directory',async t=>{
  const root=temp(t),refs=path.join(root,'refs');
  const sentinel=write(root,'sentinel.ibt','outside-reference sentinel');
  const zip=write(root,'archive.zip',makeZip([{name:'../sentinel.ibt',data:makeIbt()},{name:'normal/qa.ibt',data:makeIbt({seconds:240}),deflate:true}]));
  const r=await imports([zip],refs);
  assert.deepEqual(r.added,[],'Unsafe archive must be rejected as a whole');
  assert.ok(r.skipped.length>0);
  assert.equal(fs.readFileSync(sentinel,'utf8'),'outside-reference sentinel');
  assert.ok(!fs.existsSync(refs)||fs.readdirSync(refs).length===0);
});

test('Telemetry library uses synthetic directories, reports damaged source, and only removes its own copied references',async t=>{
  const root=temp(t),docs=path.join(root,'Documents'),profile=path.join(root,'profile');fs.mkdirSync(profile);fs.mkdirSync(docs);
  const lib=new TelemetryLibrary({documents:docs,userData:profile});
  // No registry/Steam or user paths: override discovery and worker transport.
  lib.findLmuDirs=async()=>[];
  lib.call=call;
  t.after(()=>{clearTimeout(lib.saveTimer);lib.stop();});
  const original=write(docs,'iRacing/telemetry/qa.ibt',makeIbt());
  write(docs,'iRacing/telemetry/bad.ibt',Buffer.alloc(5000));
  await lib.scan();let list=lib.list();
  assert.ok(list.files.some(f=>f.file===original&&f.info));
  assert.ok(list.files.some(f=>path.basename(f.file)==='bad.ibt'&&f.error));
  assert.equal(lib.removeRef(original),false);assert.ok(fs.existsSync(original));
  const result=await lib.importFiles([original]);const ref=result.added[0];assert.ok(within(lib.refsDir,ref));
  while(lib.scanning)await new Promise(r=>setTimeout(r,10));
  assert.equal(lib.removeRef(ref),true);assert.ok(!fs.existsSync(ref));assert.ok(fs.existsSync(original));
  while(lib.scanning)await new Promise(r=>setTimeout(r,10));
});


test('Valid nested ZIP telemetry is imported without escaping or losing data',async t=>{
  const root=temp(t),refs=path.join(root,'refs');
  const bytes=makeIbt();const zip=write(root,'valid.zip',makeZip([{name:'nested/qa.ibt',data:bytes,deflate:true}]));
  const r=await imports([zip],refs);assert.equal(r.added.length,1);assert.ok(within(refs,r.added[0]));
  assert.deepEqual(fs.readFileSync(r.added[0]),bytes);
});

test('A short optional LMU channel keeps real samples and marks the missing tail unknown',async t=>{
  const dir=temp(t),file=path.join(dir,'short-controls.duckdb');
  await makeDuck(file,{short:['Throttle Pos Unfiltered','Throttle Pos']});
  const s=await S.load(file);assert.equal(s.meta.available?.thr,true);
  assert.ok(Number.isFinite(s.thr[0]));assert.ok(!Number.isFinite(s.thr.at(-1)),'Short optional channel cannot freeze its final sample across the recording');
});

