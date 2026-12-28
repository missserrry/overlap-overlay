
// Setup and liveries regression tests. All fixtures and mock requests stay inside
// fresh OS temporary directories and loopback HTTP; no game/user profile needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const I = require('../src/setups/installer');
const {TradingPaints,buildRequest} = require('../src/liveries/tradingPaints');

function temp(t){
  const base=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'overlap-assets-qa-'));
  t.after(()=>{const real=fs.realpathSync(root);assert.equal(path.dirname(real).toLowerCase(),base.toLowerCase());assert.match(path.basename(real),/^overlap-assets-qa-/);fs.rmSync(real,{recursive:true,force:true});});
  return root;
}
const write=(dir,name,bytes)=>{const file=path.join(dir,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);return file;};
const sha256=(data)=>crypto.createHash('sha256').update(data).digest('hex');
function setupRoot(t){const root=temp(t),iracingDir=path.join(root,'iRacing');fs.mkdirSync(iracingDir);return {root,iracingDir};}
const sto=Buffer.from('QA synthetic encrypted setup stub');
const group=(files)=>({archive:'QA synthetic group',how:'name',car:null,note:'',files,laps:[]});
const item=(name,data)=>({name,ext:path.extname(name),data:typeof data==='function'?data:()=>Buffer.from(data)});
const createdPaths=out=>out.created.map(c=>typeof c==='string'?c:c.file);
const allowed=(root,p)=>{const rel=path.relative(root,p);return rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
const blap=(car,track='qa-oval\\gp')=>Buffer.from('BLAP\0Synthetic Driver\0'+car+'\0'+track+'\0','latin1');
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


test('Separate standalone Ferrari and Porsche files get independent confirmation groups',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const a=write(root,'Ferrari 499P race.sto',sto),b=write(root,'Porsche 963 GTP race.sto',sto);
  const res=await I.analyze([a,b],{iracingDir});
  const groups=res.groups.filter(g=>g.setupsCount>0);
  assert.equal(groups.length,2);
  assert.deepEqual(groups.map(g=>g.guess?.dir).sort(),['ferrari499p','porsche963gtp']);
  assert.ok(groups.every(g=>g.setupsCount===1&&g.how!=='laps'));
  assert.ok(!fs.existsSync(path.join(iracingDir,'setups')),'Analyze must not install');
});

test('Two archives with the same basename from different folders are never merged',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const a=write(root,'a/bundle.zip',makeZip([{name:'ferrari.sto',data:sto},{name:'f.blap',data:blap('ferrari499p')}]));
  const b=write(root,'b/bundle.zip',makeZip([{name:'porsche.sto',data:sto},{name:'p.blap',data:blap('porsche963gtp')}]));
  const r=await I.analyze([a,b],{iracingDir});
  const g=r.groups.filter(g=>g.setupsCount>0);assert.equal(g.length,2);
  assert.deepEqual(g.map(x=>x.car).sort(),['ferrari499p','porsche963gtp']);
});

test('Conflicting BLAP car votes never authorize a batch install into an arbitrary car',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const z=write(root,'mixed.zip',makeZip([{name:'Ferrari 499P race.sto',data:sto},{name:'Porsche 963 GTP race.sto',data:sto},{name:'f.blap',data:blap('ferrari499p')},{name:'p.blap',data:blap('porsche963gtp')}]));
  const r=await I.analyze([z],{iracingDir});const setups=r.groups.filter(g=>g.setupsCount>0);
  assert.ok(setups.length>=1);
  assert.ok(setups.every(g=>g.how!=='laps'&&!g.car),'Conflicting laps require separate STO confirmation');
  assert.equal(setups.reduce((n,g)=>n+g.setupsCount,0),2);
});

test('Corrupt/empty archives and zero-byte setup are skipped; a valid setup remains installable',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const bad=write(root,'bad.zip','invalid archive'), empty=write(root,'empty.zip',makeZip([]));
  const zero=write(root,'Ferrari 499P empty.sto',Buffer.alloc(0)), valid=write(root,'Ferrari 499P valid.sto',sto);
  const a=await I.analyze([bad,empty,zero,valid],{iracingDir});assert.ok(a.problems.length>=2);
  let installed=0,skipped=0;
  for(const g of a.groups){
    const out=I.execute(g,g.car||g.guess?.dir||'ferrari499p',{iracingDir});
    installed+=out.setups;skipped+=out.skipped.length;
  }
  assert.equal(installed,1);
  assert.ok(!fs.existsSync(path.join(iracingDir,'setups','ferrari499p','Ferrari 499P empty.sto')));
  assert.ok(skipped>0||a.problems.length>=3);
});

test('Setup extraction error is reported per entry and does not lose other created files',t=>{
  const {iracingDir}=setupRoot(t);
  const g=group([item('good-a.sto','one'),item('bad.sto',()=>{throw new Error('synthetic read failure')}),item('good-b.sto','two')]);
  const out=I.execute(g,'ferrari499p',{iracingDir});
  assert.equal(out.setups,2);assert.equal(out.created.length,2);assert.ok(out.skipped.some(x=>x.includes('bad.sto')));
  for(const f of createdPaths(out))assert.ok(fs.existsSync(f));
});

test('Identical setup is skipped; distinct same-name setup gets a new path and original stays intact',t=>{
  const {iracingDir}=setupRoot(t);
  const one=group([item('race.sto','first')]),two=group([item('race.sto','second')]);
  const first=I.execute(one,'ferrari499p',{iracingDir}),original=createdPaths(first)[0];
  assert.equal(first.created[0].file,original);assert.equal(first.created[0].sha256,sha256(Buffer.from('first')));assert.equal(first.created[0].bytes,5);
  const again=I.execute(one,'ferrari499p',{iracingDir});assert.equal(again.same,1);assert.equal(again.setups,0);
  const second=I.execute(two,'ferrari499p',{iracingDir});assert.equal(second.setups,1);
  const other=createdPaths(second)[0];assert.notEqual(original,other);assert.equal(fs.readFileSync(original,'utf8'),'first');
  assert.equal(fs.readFileSync(other,'utf8'),'second');
});

test('Setup rollback verifies created-file hashes; modified and pre-existing files are preserved',t=>{
  const {root,iracingDir}=setupRoot(t);
  const existing=write(iracingDir,'setups/ferrari499p/existing.sto','preexisting');
  const g=group([item('edited.sto','first'),item('unchanged.sto','second'),item('existing.sto','preexisting')]);
  const out=I.execute(g,'ferrari499p',{iracingDir});assert.equal(out.created.length,2);assert.equal(out.same,1);
  const [a,b]=createdPaths(out);fs.writeFileSync(a,'other'); // same length, changed content
  const outsider=write(root,'sentinel.sto','outside');
  const records=[...out.created,{file:outsider,sha256:sha256(Buffer.from('outside')),bytes:7}];
  const undo=I.undo(records,{iracingDir});
  assert.ok(fs.existsSync(a),'Modified user file must remain');
  assert.equal(fs.readFileSync(a,'utf8'),'other');assert.ok(!fs.existsSync(b));
  assert.equal(fs.readFileSync(existing,'utf8'),'preexisting');assert.equal(fs.readFileSync(outsider,'utf8'),'outside');
  assert.equal(undo.removed,1);assert.ok(undo.kept>=1);
});

test('Setup archive import cannot escape the selected vehicle directory',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const sentinel=write(root,'sentinel.sto','outside');
  const a=write(root,'Ferrari 499P.zip',makeZip([{name:'../sentinel.sto',data:sto},{name:'nested/good.sto',data:sto,deflate:true}]));
  const r=await I.analyze([a],{iracingDir});
  assert.equal(r.groups.filter(g=>g.setupsCount).length,0,'Unsafe archive rejected in its entirety');
  assert.ok(r.problems.length>0);assert.equal(fs.readFileSync(sentinel,'utf8'),'outside');
  assert.ok(!fs.existsSync(path.join(iracingDir,'setups')),'No entry written from rejected archive');
});

test('A damaged ZIP entry cannot silently be accepted as a valid setup',()=>{
  const bytes=makeZip([{name:'race.sto',data:Buffer.from('synthetic')}]);
  // Flip one stored data byte but retain the archive metadata/CRC.
  const at=30+Buffer.byteLength('race.sto');bytes[at]^=1;
  assert.throws(()=>I.readZip(bytes)[0].read());
});

const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,timeout=4000){
  const deadline=Date.now()+timeout;while(Date.now()<deadline){if(fn())return;await delay(15);}
  assert.fail('Timed out waiting for isolated mock operation');
}
function driver(id=123,index=0,more={}){
  return {UserID:id,CarIdx:index,CarPath:'qa-car',CarNumber:String(index+1),UserName:'Synthetic '+id,TeamID:0,...more};
}
const session=(drivers=[driver()],more={})=>({DriverInfo:{Drivers:drivers,DriverCarIdx:0},WeekendInfo:{SeriesID:1,TeamRacing:0,...more}});
const car=(extra={})=>({carid:'1',userid:'123',teamid:'0',type:'car',directory:'',filesize:'4',...extra});
const toXml=(cars)=>'<?xml version="1.0"?><TPXML><Cars>'+cars.map(c=>'<Car>'+Object.entries(c).map(([k,v])=>'<'+k+'>'+String(v)+'</'+k+'>').join('')+'</Car>').join('')+'</Cars></TPXML>';
async function mockServer(t){
  let list=[],listGate=null;
  const requests=[],bodies=new Map();
  const server=http.createServer(async(req,res)=>{
    requests.push({url:req.url,method:req.method});
    if(req.url==='/fetch'){
      req.resume();if(listGate)await listGate;
      res.writeHead(200,{'Content-Type':'application/xml'});res.end(toXml(list));return;
    }
    const body=bodies.get(req.url);
    if(body==null){res.writeHead(404);res.end('not found');return;}
    res.writeHead(200,{'Content-Type':'application/octet-stream'});res.end(body);
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
  const base='http://127.0.0.1:'+server.address().port;
  t.after(()=>new Promise(ok=>{server.closeAllConnections();server.close(ok)}));
  return {base,requests,bodies,setList:(c)=>{list=c;},gate:(p)=>{listGate=p;}};
}
function livery(t,server,settings={enabled:true,cleanAfterDays:0}){
  const root=temp(t),paintDir=path.join(root,'paint'),dataFile=path.join(root,'liveries.json');
  const reload=[];
  const tp=new TradingPaints({paintDir,dataFile,getSettings:()=>settings,reloadTexture:(i)=>reload.push(i),onChange:()=>{},fetchUrl:server.base+'/fetch',allowHttp:true});
  return {root,paintDir,dataFile,settings,tp,reload};
}

test('Paint request excludes pace/spectator/invalid driver and disabled downloader never requests the server',async t=>{
  const server=await mockServer(t),{tp}=livery(t,server,{enabled:false});
  const s=session([driver(),driver(321,1,{CarIsPaceCar:1}),driver(456,2,{IsSpectator:1}),driver(0,3)]);
  const req=buildRequest(s,false);assert.equal(req.drivers.length,1);assert.equal(req.myCarIdx,0);
  tp.onSession(s,false);await delay(70);assert.equal(server.requests.length,0);
});

test('Local mock livery response deduplicates entries and skips 404; only successful downloads refresh texture',async t=>{
  const server=await mockServer(t),{tp,paintDir,reload}=livery(t,server);
  server.bodies.set('/old',Buffer.from('OLD!'));server.bodies.set('/new',Buffer.from('NEW!'));
  server.setList([car({file:server.base+'/old'}),car({file:server.base+'/new'}),car({carid:'2',type:'car_spec',file:server.base+'/missing'})]);
  tp.onSession(session(),false);await waitFor(()=>!tp.running);
  assert.equal(fs.readFileSync(path.join(paintDir,'qa-car','car_123.tga'),'utf8'),'NEW!');
  assert.equal(server.requests.filter(r=>r.url==='/old').length,0);
  assert.equal(server.requests.filter(r=>r.url==='/new').length,1);
  assert.deepEqual(reload,[0]);assert.ok(!fs.existsSync(path.join(paintDir,'qa-car','car_spec_123.mip')));
});

test('Paint cache checks content identity, not merely byte count; cleanup preserves a replaced same-size file',async t=>{
  const server=await mockServer(t),{tp,paintDir,settings}=livery(t,server);
  const entry=car({file:server.base+'/skin'});server.bodies.set('/skin',Buffer.from('ABCD'));server.setList([entry]);
  tp.onSession(session(),false);await waitFor(()=>!tp.running);
  const file=path.join(paintDir,'qa-car','car_123.tga');
  assert.equal(tp.isSame(file,entry),true);
  fs.writeFileSync(file,'WXYZ'); // user replaced the known downloaded file
  assert.equal(tp.isSame(file,entry),false,'Same-size local replacement must not be mistaken for cached bytes');
  tp.data.skins[file].lastUsed=Date.now()-3*86400000;settings.cleanAfterDays=1;tp.clean();
  assert.equal(fs.readFileSync(file,'utf8'),'WXYZ');
});

test('Paint cleanup cannot delete files outside paintDir even if a cached pathname shares a prefix',async t=>{
  const server=await mockServer(t),{tp,root,settings}=livery(t,server);
  const outside=write(root,'paint-sibling/sentinel.tga','outside');
  tp.data.skins[outside]={filesize:7,realFilesize:7,sha256:sha256(Buffer.from('outside')),lastUsed:0,type:'car'};
  settings.cleanAfterDays=1;tp.clean();assert.equal(fs.readFileSync(outside,'utf8'),'outside');
});

test('Unsafe or unrecognized provider path segments/IDs never form a writable skin path',async t=>{
  const server=await mockServer(t),{tp,paintDir}=livery(t,server);
  const valid=tp.skinPath(car(),driver());assert.ok(valid&&allowed(paintDir,valid));
  for(const c of [car({type:'unknown'}),car({userid:'../sentinel'}),car({type:'helmet',directory:'../outside'}),car({teamid:'../unknown'})]){
    assert.equal(tp.skinPath(c,driver()),null);
  }
  assert.equal(tp.skinPath(car(),driver(123,0,{CarPath:'../outside'})),null);
});

test('Disabling liveries while a list fetch is in progress stops the pending download queue',async t=>{
  const server=await mockServer(t),{tp,settings,paintDir,reload}=livery(t,server);
  let release;server.gate(new Promise(r=>release=r));
  server.bodies.set('/skin',Buffer.from('ABCD'));server.setList([car({file:server.base+'/skin'})]);
  tp.onSession(session(),false);
  try{await waitFor(()=>server.requests.some(x=>x.url==='/fetch'));settings.enabled=false;}
  finally{release();}
  await waitFor(()=>!tp.running);
  assert.equal(server.requests.filter(x=>x.url==='/skin').length,0);
  assert.deepEqual(reload,[]);assert.ok(!fs.existsSync(path.join(paintDir,'qa-car','car_123.tga')));
});

test('Malformed but syntactically valid liveries cache recovers to empty state',async t=>{
  const server=await mockServer(t),{tp,dataFile,paintDir,settings}=livery(t,server);
  fs.writeFileSync(dataFile,JSON.stringify({version:1,skins:null}));
  const next=new TradingPaints({paintDir,dataFile,getSettings:()=>settings,reloadTexture:()=>{},onChange:()=>{},fetchUrl:server.base+'/fetch',allowHttp:true});
  assert.equal(next.snapshot().skins,0);
});


test('Valid nested ZIP setup imports to the selected car, keeping creation identity',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const a=write(root,'Ferrari 499P.zip',makeZip([{name:'nested/good.sto',data:sto,deflate:true}]));
  const r=await I.analyze([a],{iracingDir});assert.equal(r.groups.length,1);
  const out=I.execute(r.groups[0],r.groups[0].guess.dir,{iracingDir});
  assert.equal(out.setups,1);const item=out.created[0];assert.ok(allowed(iracingDir,item.file));
  assert.deepEqual(fs.readFileSync(item.file),sto);assert.equal(item.sha256,sha256(sto));assert.equal(item.bytes,sto.length);
});

test('Valid nested 7z setup preserves the contained entry and imports to the selected car',async t=>{
  const {root,iracingDir}=setupRoot(t);
  const SevenZip=require('7z-wasm');
  const z=await SevenZip({print:()=>{},printErr:()=>{}});
  z.FS.mkdir('/folder');z.FS.writeFile('/folder/qa.sto',sto);
  assert.equal(z.callMain(['a','/fixture.7z','/folder/qa.sto','-y','-bso0','-bsp0']),0);
  const a=write(root,'Ferrari 499P.7z',Buffer.from(z.FS.readFile('/fixture.7z')));
  const r=await I.analyze([a],{iracingDir});assert.equal(r.groups.length,1,JSON.stringify(r.problems));
  const out=I.execute(r.groups[0],r.groups[0].guess.dir,{iracingDir});assert.equal(out.setups,1);
  assert.deepEqual(fs.readFileSync(out.created[0].file),sto);
});

