import { fitRedesignBox } from '/common/hud-presentation.js';
import { getDesign, onDesignChange, connect, setupPage, onForecastChange } from '/common/overlay.js';
import {timingReceiver} from '/common/timing-freshness.js';
const params=setupPage(),FORCE=params.get('force')==='1',root=document.getElementById('root');
const DEFAULTS={headline:true,temp:true,clock:false,cells:5,threshold:40,hideDry:false};
let cfg={...DEFAULTS},model=null,fitKey=null,fitCount=0;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=name=>`<i class="ico" style="--i:url(/vendor/icons/${name}.svg)"></i>`;
const WET=['Unknown','Dry','Mostly dry','V. light wet','Light wet','Mod. wet','Very wet','Ext. wet'];
const validRain=x=>Number.isFinite(x)&&x>=0&&x<=100;
const pct=x=>!validRain(x)?'–':x>0&&x<.01?'<0.01%':`${Number(x.toFixed(2))}%`;
function demoModel(){
  const rain=[4,12,38,72,85,60,25,8];
  const entries=rain.map((r,i)=>({current:i===0,future:i>0,inMin:i===0?0:6+(i-1)*6,rain:r,temp:23-(i>2?3:0),skies:i<2?'PartlyCloudy':'Overcast',clock:(14*3600+i*360)%86400}));
  return{active:true,available:true,complete:true,entries,anchor:'session',imperial:false,precipNow:0,precipScope:'start-finish',wetness:1,declaredWet:false,multKnown:true,synthetic:true};
}
function skyIcon(skies,rain){if(validRain(rain)&&rain>=cfg.threshold)return'cloud-rain';return{Clear:'sun',PartlyCloudy:'cloud-sun',MostlyCloudy:'cloud',Overcast:'cloud'}[skies]??null;}
function fmtMin(min){if(!Number.isFinite(min)||min<=0)return null;if(min<1){const s=Math.round(min*60);return s>0?`${s} с`:'<1 с';}const m=Math.round(min);return m<60?`${m} мин`:`${Math.floor(m/60)} ч ${m%60?`${m%60} мин`:''}`.trim();}
function fmtClock(sec){if(!Number.isFinite(sec)||sec<0||sec>=86400)return null;return `${String(Math.floor(sec/3600)%24).padStart(2,'0')}:${String(Math.floor(sec%3600/60)).padStart(2,'0')}`;}
const fmtTemp=(c,imperial)=>Number.isFinite(c)?`${Math.round(imperial?c*1.8+32:c)}°${imperial?'F':'C'}`:'–';
const current=e=>e.current===true;
const future=e=>e.future===true||e.future==null&&Number.isFinite(e.inMin)&&e.inMin>0;
function when(e,m){if(current(e))return'сейчас';const min=fmtMin(e.inMin);if(future(e)&&min)return `${m.anchor==='tod'?'≈':''}+${min}`;const clk=fmtClock(e.clock);if(clk)return `${clk} SIM`;return'время н/д';}
function headline(m){
  const list=m.entries||[],next=list.filter(future),now=list.find(current),rainy=next.find(e=>validRain(e.rain)&&e.rain>=cfg.threshold);
  if(now&&validRain(now.rain)&&now.rain>=cfg.threshold)return{kind:'soon',text:`Сейчас по прогнозу · ${pct(now.rain)}`};
  if(rainy)return{kind:'soon',text:`${when(rainy,m)} · вероятность ${pct(rainy.rain)}`};
  const complete=m.complete===true&&(m.horizonCount==null||Number.isSafeInteger(m.horizonCount)&&m.horizonCount===list.length)&&next.length>0&&next.every(e=>validRain(e.rain))&&list.every(e=>validRain(e.rain));
  if(!complete)return{kind:'neutral',text:'Прогноз неполный'};
  const dry=m.precipNow===0&&(m.wetness===1||m.wetness===2)&&m.declaredWet!==true;
  return{kind:dry?'dry':'neutral',text:`Прогноз: ниже ${cfg.threshold}%`};
}
function observed(m){
  const rain=Number.isFinite(m.precipNow)&&m.precipNow>=0&&m.precipNow<=1?pct(m.precipNow*100):'–';
  const surface=Number.isInteger(m.wetness)&&m.wetness>=1&&m.wetness<=7?WET[m.wetness]:'–';
  const permit=m.declaredWet===true?'Yes':m.declaredWet===false?'No':'–';
  const scope=m.precipScope==='start-finish'?'S/F':'Rain';
  return `<span class="obs" title="Observed precipitation${m.precipScope==='start-finish'?' at start/finish, not whole track':''}; estimated surface wetness; race control WET permission">${scope}: ${esc(rain)} · ${esc(surface)} · WET: ${permit}</span>`;
}
function render(){
  const redesign=getDesign()==='redesign',m=FORCE?demoModel():model;
  if(!redesign&&root.dataset?.many!==undefined){delete root.dataset.many;delete root.dataset.projected;root.style.removeProperty('--cells');}
  if(!m||!m.active){root.classList.add('hidden');root.innerHTML='';return;}
  root.classList.remove('hidden');const top=`<div class="top"><span>${icon('cloud-sun')}FORECAST${m.synthetic?' · DEMO':''}</span><span class="more" hidden></span></div>${observed(m)}`;
  if(!m.available||!m.entries?.length){
    const reason={expired:'Прогноз истёк','no-future':'Нет дальнейшего прогноза','ambiguous-clock-day':'День прогноза не определён','unknown-clock':'Нет достоверного времени','unverified-schema':'Нет проверенных данных прогноза'}[m.reason]||'Нет проверенных данных прогноза';
    root.className='fc empty';if(root.dataset){delete root.dataset.many;delete root.dataset.projected;}root.innerHTML=top+`<div class="none" title="${esc(m.weatherType)}">${reason}</div>`;layout();return;
  }
  const h=headline(m);if(cfg.hideDry&&h.kind==='dry'){root.classList.add('hidden');root.innerHTML='';return;}
  const cells=m.entries.slice(0,Math.max(3,Math.min(8,cfg.cells)));root.className=`fc ${h.kind}`;
  const hText=redesign?h.text.split(' · ').map((v,i)=>'<span class="'+(i?'detail':'lead')+'">'+esc(v)+'</span>').join(''):esc(h.text);
  const header=top+(cfg.headline?'<div class="head">'+hText+'</div>':'');
  const markup=cells.map(e=>{
    const known=validRain(e.rain),lvl=!known?'unknown':e.rain>=cfg.threshold?'hi':e.rain>=cfg.threshold/2?'mid':'lo',isNow=current(e),clk=fmtClock(e.clock),sy=skyIcon(e.skies,e.rain);
    const exactWhen=when(e,m);
    const shownWhen=redesign?(isNow?'Сейчас':exactWhen.includes(' ч')?exactWhen.replace(/\s+ч\s*/,'ч').replace(/\s+мин$/,'м'):exactWhen):exactWhen;
    return '<div class="cell '+lvl+(isNow?' now':'')+'"><span class="when" title="'+(isNow?'Forecast slot, not measured current rainfall':'Estimated forecast time')+'">'+esc(shownWhen)+'</span>'
      +(cfg.clock&&clk&&Number.isFinite(e.inMin)?`<span class="clk">${clk}</span>`:'')+`<span class="sky">${sy?icon(sy):'–'}</span>`
      +`<span class="rain"><i style="${redesign?'--prob:':'height:'}${known?e.rain:0}%;visibility:${known?'visible':'hidden'}"></i></span><b class="pct">${esc(pct(e.rain))}</b>`
      +(cfg.temp?`<span class="tmp">${fmtTemp(e.temp,m.imperial)}</span>`:'')+`</div>`;
  });
  const short=redesign&&window.innerWidth>80&&window.innerWidth<=210&&window.innerHeight<124&&markup.length>6;
  function paint(count){
    if(redesign){
      root.dataset.many=String(count>6);root.style.setProperty('--cells',String(count));
      if(short&&count<markup.length)root.dataset.projected=String(count);else delete root.dataset.projected;
    }
    root.innerHTML=header+'<div class="strip">'+markup.slice(0,count).join('')+'</div>';
    const more=root.querySelector?.('.more');
    if(more&&count<markup.length){more.hidden=false;more.textContent='+'+(markup.length-count)+(redesign?' · по размеру':'');more.title='More forecast cells when you enlarge this window';}
    layout();
  }
  // Use actual rendered text bounds at the current viewport/font. Scaling an
  // overflowing label is not a fit. The nearest whole cells are kept in order.
  const signature=JSON.stringify([redesign,window.innerWidth,window.innerHeight,header,markup]);
  if(signature===fitKey&&fitCount>0){paint(fitCount);return;}
  const cap=short?Math.min(markup.length,Math.min(4,Math.max(1,Math.floor((window.innerWidth-6)/42)))):markup.length;
  for(let n=cap;n>=1;n--){paint(n);if(n===1||cellsFit()){fitCount=n;fitKey=signature;break;}}
}
function cellsFit(){
  if(!document.createRange||!root.querySelectorAll)return true;
  for(const cell of root.querySelectorAll('.cell')){
    const bounds=cell.getBoundingClientRect();if(bounds.width<=0)return false;
    for(const el of cell.querySelectorAll('.when,.clk,.pct,.tmp')){
      const range=document.createRange();range.selectNodeContents(el);
      for(const r of range.getClientRects())if(r.left<bounds.left-.4||r.right>bounds.right+.4)return false;
    }
  }
  if(getDesign()==='redesign'){
    const W=window.innerWidth,H=window.innerHeight,rr=root.getBoundingClientRect();
    if(rr.height>H+.6||root.scrollHeight>H+.6||root.scrollWidth>W+.6)return false;
    const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
    for(const el of root.querySelectorAll('.when,.clk,.pct,.tmp,.obs,.head .lead,.head .detail,.more,.none')){
      if(!visible(el))continue;const range=document.createRange();range.selectNodeContents(el);
      for(const r of range.getClientRects())if(r.left<-.4||r.top<-.4||r.right>W+.4||r.bottom>H+.4)return false;
    }
  }
  return true;
}

function layout(){if(getDesign()==='redesign')return fitRedesignBox(root,360,190,{minScale:.58});root.style.setProperty('--scale',1);root.style.width='360px';const w0=root.offsetWidth,h0=root.offsetHeight;if(!w0||!h0)return;const k=Math.min(window.innerWidth/w0,window.innerHeight/h0);root.style.setProperty('--scale',k.toFixed(4));root.style.width=`${window.innerWidth}px`;}
onDesignChange(()=>{fitKey=null;render();});onForecastChange(obj=>{cfg={...DEFAULTS,...obj};fitKey=null;render();});window.addEventListener('resize',()=>{fitKey=null;render();});
function fontLayout(){fitKey=null;render();}document.fonts?.ready.then(fontLayout);document.fonts?.addEventListener?.('loadingdone',fontLayout);document.fonts?.addEventListener?.('loadingerror',fontLayout);
const receiver=timingReceiver(m=>{model=m;render();},{acceptUnavailableActive:true});connect('forecast',receiver.push);setInterval(()=>receiver.expire(),100);if(FORCE)setInterval(render,500);
