// Strict forecast parser. No generic weather-history/time/probability guess:
// the public SDK does not establish a raw YAML forecast schema. Accept only
// explicitly named forecast series whose individual units/origin are known.
const {extractWeather,temperature,windVelocity,angle,dayClock}=require('./weather-data');
const DAY=86400,MAX_ALIGN=6*3600,MAX_ENTRIES=512;
const key=s=>String(s??'').toLowerCase().replace(/[-_\s]/g,'');
const own=(o,k)=>Object.hasOwn(o||{},k);
function pick(obj,names){if(!obj||typeof obj!=='object')return undefined;for(const [k,v] of Object.entries(obj))if(names.includes(key(k)))return v;return undefined;}
function numeric(x){if(Number.isFinite(x))return x;if(typeof x!=='string')return null;const t=x.trim();if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(t))return null;const n=Number(t);return Number.isFinite(n)?n:null;}
function origin(x){const k=key(x);return ['session','sessionrelative','sessionelapsed','sessionstart'].includes(k)?'session':['tod','timeofday','simclock','gameclock'].includes(k)?'tod':null;}
function timeUnit(x){const k=key(x);return ['s','sec','second','seconds'].includes(k)?'s':['m','min','minute','minutes'].includes(k)?'min':null;}
function probUnit(x){const k=key(x);return ['%','pct','percent','percentage'].includes(k)?'percent':['fraction','ratio','0to1'].includes(k)?'fraction':null;}
function tempUnit(x){const k=key(x).replace('°','');return ['c','celsius'].includes(k)?'c':['f','fahrenheit'].includes(k)?'f':null;}
function metadata(o,parent={}){return{origin:pick(o,['timeorigin','anchor','timebase'])??parent.origin,timeUnit:pick(o,['timeunit','timeunits'])??parent.timeUnit,probUnit:pick(o,['probabilityunit','probabilityunits','rainchanceunit','rainprobabilityunit','rainunit'])??parent.probUnit,tempUnit:pick(o,['temperatureunit','tempunit'])??parent.tempUnit};}
function clockString(x){if(typeof x!=='string')return null;const m=x.trim().match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);if(!m)return null;const [h,min,sec]=[+m[1],+m[2],+(m[3]??0)];return h<=23&&min<=59&&sec<=59?h*3600+min*60+sec:null;}
function parseTime(raw,meta){
  const sessionNames=new Set(['sessiontime','sessiontimeseconds','sessionseconds','elapsedseconds','timefromsessionstartseconds']);
  const todNames=new Set(['timeofday','timeofdayseconds','simclockseconds','todseconds']);
  const genericNames=new Set(['time','starttime']);
  const declared=origin(meta.origin),units=timeUnit(meta.timeUnit);if(meta.origin!=null&&!declared||meta.timeUnit!=null&&!units)return null;
  const found=[],untyped=[];
  for(const [name,value] of Object.entries(raw)){
    const k=key(name);let t,a,explicitSeconds=false;
    if(sessionNames.has(k)){a='session';t=numeric(value);explicitSeconds=true;}
    else if(todNames.has(k)){a='tod';t=clockString(value)??numeric(value);explicitSeconds=true;}
    else if(genericNames.has(k)){
      const clk=clockString(value);if(clk!=null){a='tod';t=clk;}
      else{const suffix=typeof value==='string'?value.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(s|sec|seconds|min|minutes)$/i):null,u=suffix?timeUnit(suffix[2]):units;
        if(units&&u&&units!==u)return null;t=numeric(suffix?suffix[1]:value);if(t==null)return null;if(u==='min')t*=60;
        if(!declared||!u){untyped.push(t);continue;}a=declared;}
    }else continue;
    if(declared&&declared!==a||explicitSeconds&&units&&units!=='s')return null;
    if(a==='tod'&&dayClock(t)==null||a==='session'&&(!Number.isFinite(t)||Math.abs(t)>7*DAY))return null;
    found.push({time:t,anchor:a});
  }
  if(!found.length||found.some(x=>x.anchor!==found[0].anchor||Math.abs(x.time-found[0].time)>1e-8)||untyped.some(x=>Math.abs(x-found[0].time)>1e-8))return null;
  return found[0];
}
function parseRain(raw,meta){
  const percent=new Set(['rainpct','rainpercent','rainprobabilitypct','rainprobabilitypercent','rainchancepct','rainchancepercent','precipchancepct','precipitationprobabilitypercent','chanceofrainpct','chanceofrainpercent']);
  const fraction=new Set(['rainfraction','rainprobabilityfraction','rainchancefraction','precipchancefraction','precipitationprobabilityfraction','chanceofrainfraction']);
  const probability=new Set(['rainprobability','precipitationprobability']);
  const generic=new Set(['rainchance','chanceofrain','precipchance']);
  const explicit=probUnit(meta.probUnit);if(meta.probUnit!=null&&!explicit)return null;
  const found=[],untyped=[];
  for(const [name,rawValue] of Object.entries(raw)){
    const n=key(name),suffix=typeof rawValue==='string'&&rawValue.trim().endsWith('%');let value=rawValue,unit=null;
    if(percent.has(n))unit='percent';else if(fraction.has(n))unit='fraction';else if(probability.has(n))unit=explicit||(suffix?'percent':'fraction');
    else if(generic.has(n))unit=explicit||(suffix?'percent':null);else continue;
    if(!unit){const n=numeric(value);if(n==null||n<0||n>100)return null;untyped.push(n<=1?[n,n*100]:[n]);continue;} // cannot itself supply probability
    if(explicit&&explicit!==unit||suffix&&unit!=='percent')return null;
    if(suffix)value=value.trim().slice(0,-1).trim();
    const v=numeric(value);if(v==null||v<0||v>(unit==='fraction'?1:100))return null;
    found.push(unit==='fraction'?v*100:v);
  }
  if(!found.length||found.some(x=>Math.abs(x-found[0])>1e-8)||untyped.some(values=>!values.some(x=>Math.abs(x-found[0])<=1e-8)))return null;
  return found[0];
}
function parseTemp(raw,meta){
  const c=pick(raw,['tempc','airtempc','temperaturec','celsius']),f=pick(raw,['tempf','airtempf','temperaturef','fahrenheit']);
  if(c!==undefined&&f!==undefined)return null;
  let unit=tempUnit(meta.tempUnit),x;
  if(meta.tempUnit!=null&&!unit)return null;
  if(c!==undefined){if(unit==='f')return null;unit='c';x=numeric(c);}
  else if(f!==undefined){if(unit==='c')return null;unit='f';x=numeric(f);}
  else{const v=pick(raw,['temp','airtemp','temperature']);if(typeof v==='string'){const m=v.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*°?([cf])$/i);if(m){const u=m[2].toLowerCase();if(unit&&unit!==u)return null;unit=u;x=numeric(m[1]);}else x=numeric(v);}else x=numeric(v);}
  return unit&&x!=null?temperature(unit==='f'?(x-32)/1.8:x):null;
}
function sky(x){const k=key(x);return {clear:'Clear',partlycloudy:'PartlyCloudy',mostlycloudy:'MostlyCloudy',overcast:'Overcast'}[k]??null;}
function readEntry(raw,context={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const meta=metadata(raw,context),when=parseTime(raw,meta);if(!when)return null;
  return{...when,rain:parseRain(raw,meta),temp:parseTemp(raw,meta),skies:sky(pick(raw,['skies','sky','cloudcover'])),
    windSpeed:windVelocity(numeric(pick(raw,['windspeedmps','windvelmps']))),windDir:angle(numeric(pick(raw,['winddirectionradians','winddirradians'])))};
}
function parseSeries(raw,context,path,priority){
  if(!Array.isArray(raw)||!raw.length||raw.length>MAX_ENTRIES)return null;
  let complete=true,missingTime=false,last=null,day=0,anchor=null;const entries=[];
  for(const item of raw){const e=readEntry(item,context);if(!e){complete=false;missingTime=true;continue;}
    if(anchor&&e.anchor!==anchor)return null;anchor=e.anchor;
    if(last!=null&&e.time<last){if(anchor!=='tod'||day!==0||last<18*3600||e.time>6*3600||last-e.time<DAY/2)return null;day=DAY;}
    const absolute=e.time+day;
    if(entries.length&&absolute<=entries.at(-1).absolute)return null;
    if(e.rain==null)complete=false;
    entries.push({...e,absolute});last=e.time;
  }
  if(!entries.length||!anchor||anchor==='tod'&&entries.at(-1).absolute-entries[0].absolute>=DAY)return null;
  const timeSig=JSON.stringify([path,anchor,entries.map(e=>e.absolute)]);
  return{path,entries,anchor,complete,missingTime,priority,timeSig,hasProbability:entries.some(e=>e.rain!=null)};
}
const named=new Set(['weatherforecast','rainforecast','precipitationforecast']);
const containers=new Set(['weekendinfo','weather','weatherinfo','sessioninfo','session']);
function findForecast(session,sessionNum){
  const hits=[];function add(raw,context,path,priority){hits.push({priority,parsed:parseSeries(raw,context,path,priority)});}
  function series(node,path,context,priority){
    if(Array.isArray(node)){add(node,context,path,priority);return;}
    if(!node||typeof node!=='object'){add(null,context,path,priority);return;}
    const meta=metadata(node,context);let found=false;
    for(const [k,v] of Object.entries(node))if(['entries','points','periods','forecasts','forecast','forecastentries'].includes(key(k))){found=true;add(v,meta,path+'.'+k,priority);}
    if(!found)add(null,meta,path,priority);
  }
  function scan(node,path='',weatherContext=false,priority=0,depth=0,parent={}){
    if(!node||typeof node!=='object'||Array.isArray(node)||depth>6)return;
    const meta=metadata(node,parent);
    for(const [k,v] of Object.entries(node)){const n=key(k),p=path?path+'.'+k:k;
      if(named.has(n)||n==='forecast'&&weatherContext){series(v,p,meta,priority);continue;}
      if(n==='sessions'&&Array.isArray(v)&&Number.isSafeInteger(sessionNum)){for(const [i,row] of v.entries())if(pick(row,['sessionnum'])===sessionNum)scan(row,`${p}[${i}]`,weatherContext,priority+1,depth+1,meta);continue;}
      if(containers.has(n))scan(v,p,weatherContext||n==='weather'||n==='weatherinfo',priority,depth+1,meta);
    }
  }
  scan(session);if(!hits.length)return null;const max=Math.max(...hits.map(h=>h.priority)),selected=hits.filter(h=>h.priority===max);if(selected.some(h=>!h.parsed))return null;const choices=selected.map(h=>h.parsed);
  if(choices.length!==1){const first=JSON.stringify([choices[0].anchor,choices[0].entries,choices[0].complete]);if(!choices.every(h=>JSON.stringify([h.anchor,h.entries,h.complete])===first))return null;}
  return choices[0];
}
class ForecastTracker{
  constructor(){this.reset();}
  reset(){this.version=null;this.sessionKey=null;this.parsed=null;this.samples=[];this.mult=null;this.clock=null;this.clockEra=0;this.alignments=new Map();this.anchor=null;this.out={active:false,available:false};}
  interrupt(){this.samples=[];this.mult=null;this.out={active:false,available:false};}
  trackMultiplier(st,tod){
    if(!Number.isFinite(st)||dayClock(tod)==null){this.samples=[];this.mult=null;return null;}
    const old=this.clock;
    if(old&&st===old.st){if(old.raw===tod)return old.abs;this.mult=null;this.samples=[];this.clockEra++;this.clock={st,raw:tod,abs:tod};return null;}
    let abs=tod,discontinuity=false;
    if(old){const dt=st-old.st;let delta=tod-old.raw;if(delta<0&&old.raw>=18*3600&&tod<=6*3600&&-delta>DAY/2)delta+=DAY;
      if(!(dt>0)||dt>300||delta<0||delta>100*dt+2)discontinuity=true;else abs=old.abs+delta;
    }
    if(discontinuity){this.clockEra++;this.samples=[];this.mult=null;}
    this.clock={st,raw:tod,abs};
    let list=this.samples,last=list.at(-1);if(!last||st-last[0]>=1)list.push([st,abs]);
    while(list.length>2&&(st-list[0][0]>90||list.length>120))list.shift();
    // Do not keep a stale multiplier across a changed clock rate. A stable
    // measured recent window is required, rather than snapping to typical values.
    if(this.mult!=null){const recent=[...list].reverse().find(x=>st-x[0]>=5);if(recent){const r=(abs-recent[1])/(st-recent[0]);if(Math.abs(r-this.mult)>Math.max(.25,this.mult*.2)){this.samples=[[st,abs]];this.mult=null;return abs;}}}
    if(list.length>1&&st-list[0][0]>=20){
      const first=list[0],ratio=(abs-first[1])/(st-first[0]);
      const middle=list.find(x=>x[0]-first[0]>=(st-first[0])/2&&st-x[0]>=5);
      if(middle){const early=(middle[1]-first[1])/(middle[0]-first[0]),late=(abs-middle[1])/(st-middle[0]);if(Math.abs(early-late)>Math.max(.25,Math.abs(ratio)*.2)){this.mult=null;this.samples=[middle,[st,abs]];return abs;}}
      this.mult=ratio>0&&ratio<=100?ratio:null;
    }
    return abs;
  }
  align(series,now){
    const old=this.alignments.get(series.timeSig);if(old)return old.era===this.clockEra?old.offset:null;
    const first=series.entries[0].absolute,last=series.entries.at(-1).absolute,near=Math.round((now-first)/DAY),choices=[];
    for(let k=near-2;k<=near+2;k++){const shift=k*DAY;if(now>=first+shift-MAX_ALIGN&&now<=last+shift+MAX_ALIGN)choices.push(shift);}
    if(choices.length!==1)return null;
    if(this.alignments.size>=64)return null; // never discard and recycle an old ambiguous day
    this.alignments.set(series.timeSig,{era:this.clockEra,offset:choices[0]});return choices[0];
  }
  update(snap,currentWeather){
    const {vars={},session}=snap||{};if(!snap?.connected||!session){this.interrupt();return;}
    const source=snap.source;if(source!=='iracing'&&source!=='demo'){this.reset();this.out={active:false,available:false,reason:'unsupported-source'};return;}
    const w=session.WeekendInfo||{},sk=JSON.stringify([source,w.SessionID,w.SubSessionID,w.TrackID,w.TrackName,w.TrackConfigName,vars.SessionNum]);
    if(sk!==this.sessionKey){this.reset();this.sessionKey=sk;}
    const v=`${source}:${snap.sessionVersion}`;if(v!==this.version){this.version=v;this.parsed=findForecast(session,vars.SessionNum);this.anchor=this.parsed?.anchor??null;}
    const weather=currentWeather??extractWeather(vars,source),st=Number.isFinite(vars.SessionTime)?vars.SessionTime:null;
    const tod=weather.timeOfDay,clockNow=this.trackMultiplier(st,tod);
    const base={active:true,weatherType:String(w.TrackWeatherType??w.WeekendOptions?.WeatherType??''),precipNow:weather.precip,precipScope:weather.precipScope,wetness:weather.trackWetness,declaredWet:weather.declaredWet,imperial:weather.imperial,weatherSource:source,synthetic:source==='demo',available:false,entries:[],complete:false};
    const series=this.parsed;
    if(!series||!series.hasProbability){this.out={...base,reason:'unverified-schema'};return;}
    const now=series.anchor==='session'?st:clockNow;if(now==null){this.out={...base,reason:'unknown-clock'};return;}
    const offset=series.anchor==='session'?0:this.align(series,now);if(offset==null){this.out={...base,reason:'ambiguous-clock-day'};return;}
    const mult=series.anchor==='session'?1:this.mult,multKnown=mult!=null;
    let rows=series.entries.map(e=>{const delta=e.absolute+offset-now;return{time:e.time,rain:e.rain,temp:e.temp,windSpeed:e.windSpeed,windDir:e.windDir,skies:e.skies,clock:series.anchor==='tod'?e.time:null,gameInMin:series.anchor==='tod'?delta/60:null,inMin:multKnown?delta/mult/60:null,current:false,future:delta>1e-8,delta};});
    const nowIdx=rows.reduce((i,e,j)=>!e.future?j:i,-1);
    if(!rows.some(e=>e.future)){this.out={...base,reason:rows.at(-1).delta< -1e-8?'expired':'no-future',anchor:series.anchor,mult,multKnown};return;}
    if(nowIdx>=0&&!series.missingTime)rows[nowIdx].current=true;
    rows=rows.slice(series.missingTime?rows.findIndex(e=>e.future):Math.max(nowIdx,0));const complete=series.complete&&rows.every(e=>e.rain!=null);
    // The full accepted horizon determines threshold alerts and hideDry. Only
    // the nearest entries need render-cell metadata; the rest retain their
    // validated probability and time/ETA (bounded by MAX_ENTRIES), not a copy
    // of the full detailed cells or an arbitrary semantic truncation.
    const entries=rows.map(({delta,...e},i)=>i<24?e:{time:e.time,rain:e.rain,clock:e.clock,gameInMin:e.gameInMin,inMin:e.inMin,current:e.current,future:e.future});
    this.out={...base,available:true,complete,horizonCount:rows.length,anchor:series.anchor,mult,multKnown,provenance:{path:series.path,timeOrigin:series.anchor,probabilityUnit:'percent',eta:series.anchor==='session'?'session-clock':multKnown?'observed-clock-rate':'sim-clock-only'},entries};
  }
  frame(){return this.out;}
}
module.exports={ForecastTracker,findForecast,readEntry};
