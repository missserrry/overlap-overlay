const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const {ForecastTracker}=require('../src/model/forecast');
const {frame,mockTransports}=require('./proximity-fixture.cjs');
const {makeReceiver,packets}=require('./source-receiver-fixture.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function series(count=25,last=80){return Array.from({length:count},(_,i)=>({SessionTime:1000+60*i,RainPct:i===count-1?last:0,TemperatureC:18,Skies:'Clear'}));}
function snapshot(list,st=1001){return{source:'iracing',connected:true,sessionVersion:1,session:{WeekendInfo:{SessionID:927001,TrackName:'QA',TrackWeatherType:'Realistic'},WeatherForecast:list},vars:{SessionTime:st,SessionTimeOfDay:50400,Precipitation:0,TrackWetness:1,WeatherDeclaredWet:false}};}
function model(list,st){const f=new ForecastTracker();f.update(snapshot(list,st));return f.frame();}
function dom(){const classes=new Set(),nodes=new Map();const n={innerHTML:'',textContent:'',offsetWidth:360,offsetHeight:190,scrollHeight:180,style:{setProperty(){}},hidden:false,classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k),toggle:(k,on)=>on?classes.add(k):classes.delete(k)},appendChild(){},querySelector:k=>{if(!nodes.has(k))nodes.set(k,dom());return nodes.get(k)}};Object.defineProperty(n,'className',{get:()=>[...classes].join(' '),set:v=>{classes.clear();String(v).split(/\s+/).filter(Boolean).forEach(k=>classes.add(k));}});return n;}
function harness(){const root=dom();let recv,opts,watch,now=0;const packet=packets();const src=fs.readFileSync('overlays/forecast/forecast.js','utf8').replace(/^import .*$/gm,'');vm.runInNewContext(src,{getDesign:()=>'classic',onDesignChange(){},document:{getElementById:()=>root},window:{innerWidth:360,innerHeight:190,addEventListener(){}},setupPage:()=>new URLSearchParams(),connect:(ch,fn)=>recv=fn,onForecastChange:fn=>opts=fn,timingReceiver:makeReceiver(()=>now),setInterval:fn=>watch=fn});return{root,send(m,t=now){now=t;recv(packet(m));},advance(t){now=t;watch()},opts};}
const numCells=h=>(h.root.innerHTML.match(/<div class="cell /g)||[]).length;
const warning=h=>h.root.classList.contains('soon');
const neutral=h=>h.root.classList.contains('neutral');
const hidden=h=>h.root.classList.contains('hidden');

test('Full accepted future horizon: the 25th 80% slot after 24 zeroes remains known and timed',()=>{
 const m=model(series());assert.equal(m.available,true);assert.equal(m.complete,true);assert.equal(m.horizonCount,25);assert.equal(m.entries.length,25);assert.equal(m.entries[0].current,true);assert.deepEqual(m.entries.slice(0,24).map(x=>x.rain),Array(24).fill(0));const last=m.entries.at(-1);assert.equal(last.time,2440);assert.equal(last.rain,80);assert.equal(last.future,true);assert.equal(last.inMin,1439/60);assert.equal(last.temp,undefined,'distant entries keep only needed horizon metadata');assert.equal(m.entries[0].temp,18);
 const time=model(series(),2439);assert.equal(time.entries.length,2);assert.equal(time.horizonCount,2);assert.equal(time.entries.at(-1).temp,18,'previously distant entry becomes detailed as it nears');
});
test('Actual Forecast render: later alert overrides visible zero cells; threshold/hideDry reflect same complete accepted horizon',()=>{
 const m=model(series()),h=harness();h.opts({hideDry:true,cells:5,threshold:40});h.send(m);assert.equal(warning(h),true);assert.equal(hidden(h),false);assert.match(h.root.innerHTML,/<div class="head">[^<]*80%/);assert.equal(numCells(h),5);assert.doesNotMatch(h.root.innerHTML,/<b class="pct">80%/,'later event need not be visible as one of nearest cells');
 h.opts({hideDry:true,cells:8,threshold:80});assert.equal(warning(h),true);assert.equal(numCells(h),8);h.opts({hideDry:true,cells:8,threshold:81});assert.equal(hidden(h),true);h.opts({hideDry:false,cells:8,threshold:81});assert.equal(h.root.classList.contains('dry'),true);assert.equal(hidden(h),false);h.opts({hideDry:true,cells:3,threshold:40});assert.equal(warning(h),true);assert.equal(hidden(h),false);assert.equal(numCells(h),3);
 const low=model(series(25,0));h.send(low);assert.equal(hidden(h),true,'complete all-low horizon and genuine dry observation may hide');
});
test('Unknown tail, missing chronology and a declared incomplete transport cannot falsely claim below threshold or hide',()=>{
 const h=harness();h.opts({hideDry:true,cells:3,threshold:40});const unknown=series();unknown[24].RainPct=null;const u=model(unknown);assert.equal(u.horizonCount,25);assert.equal(u.complete,false);assert.equal(u.entries.at(-1).rain,null);h.send(u);assert.equal(neutral(h),true);assert.equal(hidden(h),false);
 const missing=series(25,0);missing[24]={Time:2440,RainChance:.9};const v=model(missing);assert.equal(v.complete,false);assert.equal(v.entries.some(e=>e.current),false);h.send(v);assert.equal(neutral(h),true);assert.equal(hidden(h),false);
 const known=model(series());h.send({...known,entries:known.entries.slice(0,24)});assert.equal(neutral(h),true);assert.equal(hidden(h),false,'declared 25 entries but received only 24 must not certify low probability');
 const partial=series();partial[12].RainPct=-1;const w=model(partial);assert.equal(w.complete,false);h.send(w);assert.equal(warning(h),true);assert.match(h.root.innerHTML,/<div class="head">[^<]*80%/);assert.equal(hidden(h),false);
});
test('Bounded horizon supports all 512 valid points, including last threshold crossing; oversized series is unavailable, not dry',()=>{
 const m=model(series(512,80));assert.equal(m.entries.length,512);assert.equal(m.horizonCount,512);assert.equal(m.complete,true);assert.equal(m.entries.at(-1).rain,80);assert.equal(m.entries.at(-1).inMin,(1000+511*60-1001)/60);const h=harness();h.opts({hideDry:true,cells:8,threshold:40});h.send(m);assert.equal(warning(h),true);assert.equal(numCells(h),8);const oversized=model(series(513));assert.equal(oversized.available,false);assert.equal(oversized.complete,false);assert.deepEqual(oversized.entries,[]);h.send(oversized);assert.equal(hidden(h),false);assert.equal(warning(h),false);
});
async function until(fn,label,ms=3000){const end=Date.now()+ms;while(Date.now()<end){if(fn())return;await delay(15);}throw Error('timeout '+label);}
test('Actual raw IRSDK -> source/WS retains 25th event, accepts new threshold horizon and distinguishes invalid tail',{timeout:15000},async t=>{
 const {startServer}=require('../src/server/server'),WS=require('ws');let raw,server,ws,latest;const make=(i,list,rev)=>{const s=frame(i*.1,{id:927002,rev,tick:1000+i,patch:{SessionTime:1001+i*.1,SessionTimeOfDay:50400+i*.1,Precipitation:0,TrackWetness:1,WeatherDeclaredWet:false}});s.session={...s.session,WeatherForecast:list};return s;};raw=make(0,series(),1);mockTransports(t.mock,()=>raw,()=>null);
 try{server=await startServer({port:0,demo:'off',game:()=> 'iracing',rateHz:30,debug:()=>{}});ws=new WS('ws://127.0.0.1:'+server.port+'/ws/forecast');ws.on('message',x=>latest=JSON.parse(x.toString()));await new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no)});await until(()=>latest?.source==='iracing'&&!latest.frame,'anchor');
 const advance=async next=>{const before=latest?.frame;raw=next;await until(()=>latest?.frame&&(!before||latest.frame.generation>before.generation||latest.frame.seq>before.seq),'accepted exact source frame');};
 await advance(make(1,series(),1));assert.equal(latest.data.horizonCount,25);assert.equal(latest.data.entries.length,25);assert.equal(latest.data.entries.at(-1).rain,80);assert.ok(Math.abs(latest.data.entries.at(-1).inMin-(2440-1001.1)/60)<1e-8);const h=harness();h.opts({hideDry:true,threshold:40});h.send(latest.data);assert.equal(warning(h),true);assert.equal(hidden(h),false);
 await advance(make(2,series(25,0),2));h.send(latest.data);assert.equal(hidden(h),true);const partial=series();partial[24].RainPct=-1;await advance(make(3,partial,3));assert.equal(latest.data.complete,false);assert.equal(latest.data.entries.at(-1).rain,null);h.send(latest.data);assert.equal(neutral(h),true);assert.equal(hidden(h),false);assert.ok(Object.values(server.health()).every(x=>x.errors===0));
 }finally{ws?.terminate();await delay(30);server?.close();}
});
