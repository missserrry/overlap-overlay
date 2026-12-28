import { connect, setupPage, onFuelChange, getDesign, onDesignChange } from '/common/overlay.js';
import { planFuel, FUEL_DEFAULTS } from '/common/fuel-planner.js';
import { timingReceiver } from '/common/timing-freshness.js';

setupPage();
const root=document.getElementById('root');
const STRATEGY={avg3:'ТРИ',l10:'L10',l5:'L5',avg:'ВСЕ',max:'МАКС',min:'МИН',last:'ПОСЛ'};
const DEFAULTS={...FUEL_DEFAULTS,units:'auto','blocks.bar':true,'blocks.stats':true,'blocks.save':true,'blocks.pit':true};
let cfg={...DEFAULTS},model=null;
const L_PER_GAL=3.785411784;
function compute(m){
  const c=planFuel(m,cfg);
  const gal=cfg.units==='gal'||(cfg.units==='auto'&&m.imperial);
  const k=gal?1/L_PER_GAL:1,unit=gal?'gal':'L';
  const f=(l,d=1)=>{
    if(!Number.isFinite(l))return '–';
    const value=l*k,limit=10**(-d);
    // Never round a real positive shortage to a misleading zero.
    if(value>0&&value<limit/2)return '&lt;'+limit.toFixed(d);
    if(value<0&&-value<limit/2)return '−&lt;'+limit.toFixed(d);
    return value.toFixed(d);
  };
  return {...c,f,unit,k};
}
// The exact same planner result feeds both views. Redesign only separates the actual reason from its qualifier.
function decisionMessage(msg){
  if(getDesign()!=='redesign')return msg;
  const i=msg.indexOf(' · ');
  return i>0?`<strong>${msg.slice(0,i)}</strong><span class="reason-tail">${msg.slice(i)}</span>`:msg;
}
const hero=(label,value,unit,msg,plain=false)=>`<div class="hero"><small>${label}</small><b${plain?' class="na" style="font-size:1.55em;color:var(--text);text-shadow:none"':''}>${value}${unit?`<span>${unit}</span>`:''}</b><div class="msg">${decisionMessage(msg)}</div></div>`;
function srcLabel(m,c){
  if(m.source==='estimate')return 'оценка по части круга';
  if(m.source==='history')return 'история прошлых сессий';
  if(m.source==='qualify')return 'оценка по квалификации';
  if(m.samples<3)return `собрано ${m.samples??0} из 3 полных кругов`;
  if(m.unstable)return 'расход меняется';
  if(m.rateReliable===false)return 'после разрыва данных';
  return c.estimated?'при текущем темпе и расходе':'при текущем расходе';
}
function render(){
  const m=model;
  if(!m||!m.active||m.stale||m.available===false){root.classList.add('hidden');return;}
  root.classList.remove('hidden');
  const c=compute(m);
  const done=c.finishState==='finished';
  const closing=c.finishState==='closing';
  const uncertain=c.finishState==='uncertain';
  const lowTank=c.lowActual&&!done;
  const knownEnough=c.confident&&c.canFinish===true;
  // Tank level and predicted physical shortage are separate: a low tank
  // is a caution, not a red finish warning, if the measured plan is sufficient.
  const level=c.status==='shortfall'||lowTank&&!knownEnough?'low':lowTank?'warn':c.status==='enough'&&!c.estimated?'safe':'warn';
  root.className=`fuel ${done?'finished':level==='safe'?'':level}`;
  if(done)root.style.setProperty('--c','var(--text-dim)');
  else root.style.removeProperty('--c');
  const source=srcLabel(m,c);
  let head;
  if(done){
    head=hero('ФИНИШ','Гонка окончена','',`Остаток топлива: ${c.f(m.fuel)} ${c.unit}`,true);
  }else if(uncertain){
    head=hero('ФИНИШ','Финиш уточняется','','Нет подтверждения собственного пересечения линии',true);
  }else if(closing){
    if(c.physicalNeed==null)head=hero('ДО ЛИНИИ','–','','Недостаточно данных о расходе',true);
    else if(c.physicalShortfall>0)head=hero(c.confident?'НЕ ХВАТАЕТ ДО ЛИНИИ':'ОЦЕНКА ДО ЛИНИИ',`${c.confident?'':'≈ '}${c.f(c.physicalShortfall)}`,c.unit,`Нехватка · ${source}`);
    else head=hero(c.confident?'ХВАТИТ ДО ЛИНИИ':'ОЦЕНКА ДО ЛИНИИ',`${c.confident?'':'≈ '}${c.f(Math.max(0,c.endBalance))}`,c.unit,`Остаток на линии · ${source}`);
  }else if(c.status==='learning'){
    head=hero('РАСХОД','Собираю данные','','Нужны полные чистые круги',true);
  }else if(c.status==='unknown'){
    head=hero('ДО ФИНИША','–','','Длина гонки или темп пока неизвестны',true);
  }else if(c.status==='estimate'){
    head=hero('ПРЕДВАРИТЕЛЬНАЯ ОЦЕНКА',`≈ ${c.f(c.physicalShortfall>0?c.physicalShortfall:Math.max(c.endBalance,0))}`,c.unit,`${c.physicalShortfall>0?'Возможная нехватка':'Возможный остаток'} · ${source}`);
  }else if(c.status==='reserve_only'){
    head=hero('РЕЗЕРВ НИЖЕ ЦЕЛИ',`≈ ${c.f(c.reserveShortfall)}`,c.unit,`Для дистанции топлива хватает · ${source}`);
  }else if(c.status==='shortfall'){
    const pitCount=c.physicalStopsAtLines>1?` · ≈ ${c.physicalStopsAtLines} заезда`:'';
    const reserve=c.targetReserve>0?` · с резервом ≈ ${c.f(c.targetAdditional)} ${c.unit}`:'';
    head=hero('НЕ ХВАТАЕТ',`≈ ${c.f(c.physicalShortfall)}`,c.unit,`${c.planned?'На план':'До финиша'} · ${source}${reserve}${pitCount}`);
  }else{
    head=hero(c.planned?'ХВАТИТ НА ПЛАН':'ХВАТИТ ДО ФИНИША',`≈ ${c.f(Math.max(0,c.endBalance))}`,c.unit,`Остаток · ${source}`);
  }
  const pct=c.tank>0?Math.min(m.fuel/c.tank,1)*100:null;
  const bar=cfg['blocks.bar']&&pct!=null?`<div class="tank${lowTank?' tank-low':''}"${lowTank?' title="Низкий уровень топлива"':''}><i style="width:${pct.toFixed(1)}%"></i></div>`:'';
  const stat=(lab,val)=>`<div class="stat"><small>${lab}</small><b class="${val==null?'na':''}">${val??'–'}</b></div>`;
  const approximate=c.confident?'':'≈ ';
  const left=c.lapsOfFuel!=null?`${approximate}${c.lapsOfFuel.toFixed(1)} кр`:null;
  const distance=c.remLaps!=null?`${c.estimated&&m.distanceEstimated?'≈ ':''}${c.remLaps>0&&c.remLaps<.05?'&lt;0.1':c.remLaps.toFixed(1)} кр`:null;
  const stats=cfg['blocks.stats']?`<div class="stats">${stat(`РАСХОД / КР · ${['estimate','qualify'].includes(m.source)?'ОЦЕНКА':STRATEGY[c.strategy]}`,c.perLap!=null?`${approximate}${c.f(c.perLap,2)} ${c.unit}`:null)}${stat('ХВАТИТ НА',left)}${stat(c.planned?'ПЛАН':closing?'ДО ЛИНИИ':'ДО ФИНИША',distance)}${stat('ЦЕЛЬ РЕЗЕРВА',c.targetReserve!=null?`${c.f(c.targetReserve)} ${c.unit}`:null)}</div>`:'';

  let save='';
  if(cfg['blocks.save']&&c.advice&&c.targetUsage!=null){
    const tgt=c.targetUsage;
    const need=c.physicalShortfall>0,reserveOnly=c.status==='reserve_only';
    const span=Math.max(tgt*.1,.05),d=c.liveDelta;
    const pos=d!=null?Math.max(-1,Math.min(1,d/span)):0;
    const mark=d!=null&&Math.abs(d)>1e-8?`<i class="mk ${d>0?'over':'under'}" style="${pos>=0?`left:50%;width:${pos*50}%`:`right:50%;width:${-pos*50}%`}"></i>`:'';
    const msg=need?`Для цели нужен расход ниже на ${c.f(c.savingPerLap,2)} ${c.unit}/кр`:reserveOnly?`Резерв ниже цели на ${c.f(c.reserveShortfall)} ${c.unit}`:'Экономить не нужно';
    save=`<div class="save ${need?'need':''}"><div class="save-head"><small>ЭКОНОМИЯ</small><span>Цель ${c.f(tgt,2)} ${c.unit}/кр · сейчас ${c.f(c.perLap,2)}</span></div>${need||reserveOnly?`<div class="sbar"><u></u>${mark}</div>`:''}<div class="smsg"${getDesign()==='redesign'&&reserveOnly?' data-repeat-only="true"':''}>${msg}</div></div>`;
  }
  // These are conditional capacity scenarios, not a pit-entry/legality prediction.
  if(!done&&!closing&&!uncertain&&c.advice&&c.physicalShortfall>0&&c.stopsAtLines!=null&&c.stopsIfNextLine!=null&&c.stopsIfNextLine>c.stopsAtLines){
    save+=`<div class="pit">Условная оценка с резервом: позже ${c.stopsAtLines}, на ближайшей линии ${c.stopsIfNextLine}</div>`;
  }
  let pit='';
  if(cfg['blocks.pit']&&m.onPitRoad&&!done&&!closing&&!uncertain&&m.pitSelected!=null){
    let label='',tone='';
    if(m.pitEnabled===false)label='заправка выключена';
    else if(c.pitAdd==null)label='объём заправки не подтверждён';
    else if(c.pitPhysicalShortfall>0){label=`не хватает ${c.f(c.pitPhysicalShortfall)} ${c.unit} на дистанцию`;tone='bad';}
    else if(c.pitReserveShortfall>0){label='резерв ниже цели';}
    else if(c.pitPhysicalShortfall===0){label='по текущей оценке достаточно';tone='ok';}
    else label='предварительные данные';
    const effective=c.pitAdd!=null&&Math.abs(c.pitAdd-m.pitSelected)>.05?` (в бак сейчас ≈ ${c.f(c.pitAdd)} ${c.unit})`:'';
    pit=`<div class="pit ${tone}">В меню боксов: <b>${c.f(m.pitSelected)} ${c.unit}</b>${effective} — ${label}</div>`;
  }
  root.innerHTML=`<div class="top"><span>FUEL${lowTank?' · МАЛО В БАКЕ':''}</span><b>${c.f(m.fuel)} ${c.unit}</b></div>${bar}${head}${stats}${save}${pit}`;
  layout();
}
function layout(){
  root.style.setProperty('--scale',1);
  root.style.width='300px';
  const w0=root.offsetWidth,h0=root.offsetHeight;
  if(!w0||!h0)return;
  const k=Math.min(window.innerWidth/w0,window.innerHeight/h0);
  root.style.setProperty('--scale',k.toFixed(4));
  root.style.width=`${window.innerWidth}px`;
}
onFuelChange(obj=>{cfg={...DEFAULTS,...obj};render();});
onDesignChange(render); // cached model only; planner remains pure and shared
window.addEventListener('resize',layout);
const receiver=timingReceiver(m=>{model=m;render();});
connect('fuel',receiver.push);
// A silent WebSocket/server cannot leave a previous pit/fuel directive visible.
setInterval(()=>receiver.expire(),100);
