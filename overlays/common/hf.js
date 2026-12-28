// Шапка и подвал оверлеев: пункты из каталога, порядок и набор выбирает пользователь (настройки оверлея).
// Каталог id совпадает с HF_CATALOG в src/main/layouts.js; здесь — как каждый пункт выглядит.
import { fmtClock, fmtDuration, fmtLap, fmtIrating, onHfChange, ARROW_UP, ARROW_DOWN } from '/common/overlay.js';
import {timingReceiver} from '/common/timing-freshness.js';

const DEFAULTS = {
  relative: { header: ['sof', 'inc'], footer: ['session', 'lap', 'pos'] },
  standings: { header: ['session'], footer: [] },
  dash: { header: [], footer: ['trackTemp', 'sof', 'fuel', 'clock'] },
};

let state = { header: null, footer: null };
const listeners = [];
// onChange вызывается, когда набор пунктов поменялся (настройки, адрес, панель)
export function initHf(type, onChange) {
  listeners.push(onChange);
  onHfChange((lists) => { state = { ...state, ...lists }; listeners.forEach((f) => f()); });
  return { ids: (zone) => state[zone] ?? DEFAULTS[type][zone] };
}

const item = (k, v, cls = '') => `<span class="hf ${cls}">${k ? `<span class="k">${k}</span>` : ''}<span class="v">${v}</span></span>`;
const chip = (c, v) => `<span class="hf"><span class="chip">${c}</span><span class="v">${v}</span></span>`;
const dash = '–';

const temp = (c, i) => (i.imperial ? `${(c * 9 / 5 + 32).toFixed(0)}°F` : `${c.toFixed(1)}°C`);
const pct=f=>{const v=f*100;return `${v>0&&v<.1?'&lt;0.1':v<100&&v>99.9?'&gt;99.9':Number(v.toFixed(1))}%`;};
const validFrac=f=>Number.isFinite(f)&&f>=0&&f<=1;
const validTemp=c=>Number.isFinite(c)&&c>=-273.15;
const validWeather=i=>i.weatherFresh!==false;
const WET = ['Unknown', 'Dry', 'Mostly dry', 'V. light wet', 'Light wet', 'Mod. wet', 'Very wet', 'Ext. wet'];
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const LETTER = { race: 'R', qualify: 'Q', practice: 'P' };

// null — данных нет, пункт не показывается
const RENDER = {
  session: (i) => chip(LETTER[i.kind] || 'T', `${fmtClock(i.elapsed)} / ${fmtDuration(i.total)}`),
  sof: i=>Number.isSafeInteger(i.sof)&&i.sof>0?chip('SOF',(i.sofEstimated?'≈':'')+fmtIrating(i.sof)):null,
  inc: i=>Number.isSafeInteger(i.incidents)&&i.incidents>=0?item('<span class="inc-icon">⚠</span>', `${i.incidents}${Number.isSafeInteger(i.incidentLimit)&&i.incidentLimit>0?'/'+i.incidentLimit:''}`):null,
  remain: i=>i.lapsTotal?item('<span title="Scheduled remaining crossings, not personal finish">Rem</span>',i.scheduleRem!=null?`${i.scheduleRem} L`:dash):i.remain!=null?item('Rem',fmtClock(i.remain)):null,
  time: (i) => item('Time', i.remain != null ? fmtClock(i.remain) : dash),
  elapsed: (i) => item('Elapsed', fmtClock(i.elapsed)),
  toFinish: i=>Number.isFinite(i.lapsLeft)&&i.lapsLeft>=0&&(i.lapsLeft>0||i.finishState==='finished')?item(i.remBy==='schedule'?'Scheduled left':'To finish',`${i.distanceEstimated||!i.distanceReliable?'≈':''}${i.lapsLeft>0&&i.lapsLeft<.1?'&lt;0.1':Number(i.lapsLeft.toFixed(1))} L`):null,
  drivers: (i) => item('Cars', i.drivers),
  clock: () => item('', new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
  tod: (i) => (!validWeather(i)||!Number.isFinite(i.timeOfDay)||i.timeOfDay<0||i.timeOfDay>=86400 ? null : item('Sim', fmtClock(i.timeOfDay).slice(0, 5))),
  lap: (i) => {
    const est = i.lapsEstimate;
    if(i.finishState==='finished')return item('Finished',i.completedLaps!=null?String(i.completedLaps)+(est?.by==='schedule'?'/'+est.value:''):dash);
    return item(i.referenceMode==='view'?'View lap':'Lap', `${i.lap??dash}${est ? '/' + (est.exact ? est.value : '≈' + Number(est.value.toFixed(1))) : ''}`);
  },
  pos: (i) => chip(i.referenceMode==='view'?'View P':'P', `${i.classPos ?? dash}${i.classSize ? `<span class="of">/${i.classSize}</span>` : ''}`),
  posGain: (i) => {
    const d = i.posChange;
    if (d == null) return null;
    return item('', d ? `${d > 0 ? ARROW_UP : ARROW_DOWN}${Math.abs(d)}` : '0', d > 0 ? 'up' : d < 0 ? 'down' : '');
  },
  irating: i=>Number.isFinite(i.irDelta)&&i.kind==='race'&&i.iratingEstimated===true?item('<span title="Projected iRating change if ranked, approximate not official">iR</span>',`≈${i.irDelta>0?'+':''}${i.irDelta}`,i.irDelta>0?'up':i.irDelta<0?'down':''):null,
  last: (i) => item(i.referenceMode==='view'?'View last':'Last', fmtLap(i.last)),
  best: (i) => item(i.referenceMode==='view'?'View best':'Best', fmtLap(i.best)),
  delta: i=>{
    if(!Number.isFinite(i.delta)||i.deltaReference!=='overall-best')return null;
    const value=Math.abs(i.delta).toFixed(2),label='<span title="Delta to personal overall best, not session best">Δ best</span>';
    if(Number(value)===0)return item(label,value);
    return item(label,`${i.delta>0?'+':'−'}${value}`,i.delta>0?'down':'up');
  },
  airTemp: (i) => (!validWeather(i)||!validTemp(i.airTemp) ? null : item('Air', temp(i.airTemp, i))),
  trackTemp: (i) => (!validWeather(i)||!validTemp(i.trackTemp) ? null : item('Track', temp(i.trackTemp, i))),
  wet: (i) => (!validWeather(i)||!Number.isInteger(i.trackWetness)||i.trackWetness<0||i.trackWetness>7 ? null : item('Surface', WET[i.trackWetness])),
  rain: (i) => (!validWeather(i)||!validFrac(i.precip) ? null : item(i.precipScope==='start-finish'?'Rain S/F':'Rain', pct(i.precip))),
  humidity: (i) => (!validWeather(i)||!validFrac(i.humidity) ? null : item('Hum', pct(i.humidity))),
  wind: (i) => {
    if (!validWeather(i)||!Number.isFinite(i.windSpeed)||i.windSpeed<0) return null;
    const speed = i.imperial ? `${(i.windSpeed * 2.237).toFixed(0)} mph` : `${(i.windSpeed * 3.6).toFixed(0)} km/h`;
    const deg = !Number.isFinite(i.windDir)||i.windSpeed<=0 ? null : (((i.windDir * 180) / Math.PI) % 360 + 360) % 360;
    return item('Wind', speed + (deg == null ? '' : ` ${COMPASS[Math.round(deg / 45) % 8]}`));
  },
  fog: (i) => (!validWeather(i)||!validFrac(i.fog) ? null : item('Fog', pct(i.fog))),
  fuel: (i) => (i.fuel == null ? null : item('Fuel', i.imperial ? `${(i.fuel.level / 3.785411784).toFixed(1)} gal` : `${i.fuel.level.toFixed(1)} L`)),
  fuelLaps: (i) => (i.fuel?.laps == null ? null : item('Fuel laps', (i.fuel.estimated ? '≈ ' : '') + i.fuel.laps.toFixed(1))),
  oil: (i) => (i.oil == null ? null : item('Oil', temp(i.oil, i))),
  water: (i) => (i.water == null ? null : item('Water', temp(i.water, i))),
  bb: (i) => (i.brakeBias == null ? null : item('BB', `${i.brakeBias.toFixed(1)}%`)),
};

// Заполнить полосу пунктами; пустая полоса прячется
export function renderBar(el, ids, info) {
  const html = info && !info.stale ? ids.map((id) => RENDER[id]?.(info) ?? '').filter(Boolean).join('') : '';
  el.innerHTML = html;
  el.classList.toggle('empty', !html);
}

// Если пункты не помещаются в ширину — убираем с конца, пока не влезут
export function fitBar(el) {
  const items = [...el.children];
  items.forEach((x) => { x.hidden = false; });
  let n = items.length;
  while (n > 1 && el.scrollWidth > el.clientWidth + 0.5) items[--n].hidden = true;
}

// Cache only validated scoring weather. Other HF fields/rows remain in their
// existing stream until F4. A Dash own observation may arrive with an older
// independent scoring frame; the same receiver uses the actual weather age.
const WEATHER_KEYS=['trackTemp','airTemp','trackWetness','precip','precipScope','humidity','fog','windSpeed','windDir','yawNorth','declaredWet','timeOfDay','weatherSource','weatherFresh'];
const withoutWeather=Object.fromEntries(WEATHER_KEYS.map(k=>[k,k==='weatherFresh'?false:null]));
export function createWeatherHf(onChange=()=>{},{notifyDuringPush=false}={}){
  let observed=null,pushing=false;
  const receiver=timingReceiver((m)=>{observed=m?.weather??null;if(!pushing||notifyDuringPush)onChange();});
  return {
    push(msg,dash=false){pushing=true;try{const d=msg?.data;if(d==null){receiver.push({data:null});return;}
      const weather=dash?d.weather:d.info,frame=dash?d.weatherFrame:msg.frame;
      if(d.stale===true||d.available===false||!weather||weather.weatherFresh!==true){receiver.push({frame,data:{active:false,available:false,stale:true,reason:'weather-unavailable'}});return;}
      const subset=Object.fromEntries(WEATHER_KEYS.map(k=>[k,weather[k]??null]));
      receiver.push({frame,data:{active:true,available:true,weather:subset}});
    }finally{pushing=false;}},
    expire:receiver.expire,
    info(base){return base?{...base,...(observed??withoutWeather)}:base;}
  };
}

// Dashboard instrumentation and scoring info have independent clocks in LMU.
// This accepts the entire ordered scoring HF snapshot (not only weather).
// Duplicate own instrument packets never re-ingest graph/ABS or revive HF.
export function createFieldHf(onChange=()=>{}){
  let observed=null;
  const receiver=timingReceiver(m=>{observed=m?.info??null;onChange();});
  return{
    push(msg){const d=msg?.data;
      if(d?.fieldBarrier){receiver.push({source:msg?.source,barrier:d.fieldBarrier,data:{active:false,available:false,stale:true,reason:'field-unavailable'}});return;}
      if(d==null){receiver.push({source:msg?.source,data:null});return;}
      const frame=d.fieldFrame??d.weatherFrame;
      if(d.stale===true||d.fieldAvailable===false||!d.info){receiver.push({source:msg?.source,frame,data:{active:false,available:false,stale:true,reason:'field-unavailable'}});return;}
      receiver.push({source:msg?.source,frame,data:{active:true,available:true,info:d.info}});
    },expire:receiver.expire,info:()=>observed
  };
}
