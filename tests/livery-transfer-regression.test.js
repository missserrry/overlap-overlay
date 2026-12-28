const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const SevenZip=require('7z-wasm');
const {TradingPaints}=require('../src/liveries/tradingPaints');

const data=Buffer.from('synthetic-paint-body');
const driver={UserID:71,CarIdx:0,CarPath:'qa-car',CarNumber:'71',UserName:'QA',TeamID:0};
const sess={DriverInfo:{Drivers:[driver],DriverCarIdx:0},WeekendInfo:{TeamRacing:0}};
async function setup(t,bytes){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'overlap-livery-extra-'));
 const paintDir=path.join(root,'paint'),settings={enabled:true,cleanAfterDays:0},reload=[],requests=[];
 const server=http.createServer((req,res)=>{
   requests.push(req.url);req.resume();
   if(req.url==='/fetch'){res.end('<TPXML><Cars><Car><carid>1</carid><userid>71</userid><teamid>0</teamid><type>car</type><directory></directory><filesize>'+bytes.length+'</filesize><file>http://127.0.0.1:'+server.address().port+'/skin</file></Car></Cars></TPXML>');}
   else if(req.url==='/skin'){res.end(bytes);}
   else{res.statusCode=404;res.end();}
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
 t.after(async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));const p=fs.realpathSync(root);assert.equal(path.dirname(p).toLowerCase(),fs.realpathSync(os.tmpdir()).toLowerCase());fs.rmSync(p,{recursive:true,force:true});});
 const tp=new TradingPaints({paintDir,dataFile:path.join(root,'cache.json'),getSettings:()=>settings,reloadTexture:i=>reload.push(i),fetchUrl:'http://127.0.0.1:'+server.address().port+'/fetch',allowHttp:true});
 const file=path.join(paintDir,'qa-car','car_71.tga');
 async function run(){tp.refresh(sess,false);for(let n=0;n<200&&tp.running;n++)await new Promise(ok=>setTimeout(ok,20));assert.equal(tp.running,false,'mock transfer unfinished');}
 return {tp,settings,file,reload,requests,paintDir,run};
}
test('Real BZip2 payload from local mock expands to correct managed bytes, then intact stale file can be cleaned',async t=>{
 const z=await SevenZip({print:()=>{},printErr:()=>{}});z.FS.writeFile('/paint',data);
 assert.equal(z.callMain(['a','-tbzip2','/paint.bz2','/paint','-y','-bso0','-bsp0']),0);
 const bytes=Buffer.from(z.FS.readFile('/paint.bz2'));assert.equal(bytes.subarray(0,3).toString(),'BZh');
 const q=await setup(t,bytes);await q.run();assert.deepEqual(fs.readFileSync(q.file),data);assert.deepEqual(q.reload,[0]);
 const rec=q.tp.data.skins[q.file];assert.equal(rec.realFilesize,data.length);assert.equal(rec.sha256.length,64);
 rec.lastUsed=1;q.settings.cleanAfterDays=1;q.tp.clean();assert.equal(fs.existsSync(q.file),false);
});
test('Unmanaged existing paint is never overwritten or downloaded over',async t=>{
 const q=await setup(t,data);fs.mkdirSync(path.dirname(q.file),{recursive:true});fs.writeFileSync(q.file,'manual-paint');
 await q.run();assert.equal(fs.readFileSync(q.file,'utf8'),'manual-paint');assert.equal(q.requests.filter(x=>x==='/skin').length,0);assert.deepEqual(q.reload,[]);
});

