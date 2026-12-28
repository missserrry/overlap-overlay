import { getDesign, onDesignChange, connect, setupPage, getFixedScale, onScaleChange, onCardsChange } from '/common/overlay.js';
import {timingReceiver} from '/common/timing-freshness.js';

setupPage();
const wx = document.getElementById('wx');
const DEFAULT_CARDS = ['trackTemp', 'wetness', 'precip', 'wind'];
const BASE_WIDTH = 240; // ширина окна, при которой масштаб = 1 в режиме «авто»

const WET_NAMES = ['', 'Dry', 'Mostly dry', 'Very lightly wet', 'Lightly wet', 'Moderately wet', 'Very wet', 'Extremely wet'];
const icon = (name) => `<i class="ico" style="--i:url(/vendor/icons/${name}.svg)"></i>`;

const CAR = `<svg class="car" viewBox="0 0 34 56" aria-hidden="true">
  <rect x="2" y="9" width="5" height="11" rx="1.5" fill="#3a3d42"/><rect x="27" y="9" width="5" height="11" rx="1.5" fill="#3a3d42"/>
  <rect x="2" y="36" width="5" height="11" rx="1.5" fill="#3a3d42"/><rect x="27" y="36" width="5" height="11" rx="1.5" fill="#3a3d42"/>
  <path d="M17 1c7 0 11 4 11.5 11l1 14-1 20c-.4 5-5 8-11.5 8s-11.100-3-11.500-8l-1-20 1-14C6 5 10 1 17 1z" fill="#5a5e65"/>
  <path d="M9.500 19c2.500-2 5-2.500 7.500-2.500s5 .5 7.500 2.500l-1 7c-2 1-4 1.300-6.500 1.300s-4.500-.3-6.500-1.300z" fill="#1e2024"/>
  <path d="M10 38c2 1 4.500 1.500 7 1.500s5-.5 7-1.500l.5 5c-2 1.500-4.500 2-7.500 2s-5.500-.5-7.500-2z" fill="#1e2024"/>
</svg>`;
const ARROW = `<svg viewBox="0 0 24 32" aria-hidden="true"><defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--accent,#35d0e6)" stop-opacity="0.15"/><stop offset="1" style="stop-color:var(--accent,#35d0e6)"/></linearGradient></defs>
  <path d="M12 31 L2 17 L9 19 L9 2 L15 2 L15 19 L22 17 Z" fill="url(#wg)"/></svg>`;

// Каждая карточка: html и функция обновления значений на месте (без перестройки — иначе не будет плавного вращения)
const CARDS = {
  trackTemp: {
    html: () => `<div class="label">Track temp</div><div class="line">${icon('road')}<div class="big" data-v>–</div></div>`,
    update: (el, m) => { el.querySelector('[data-v]').innerHTML = temp(m.trackTemp, m); },
    ok: (m) => m.trackTemp != null,
  },
  airTemp: {
    html: () => `<div class="label">Air temp</div><div class="line">${icon('thermometer')}<div class="big" data-v>–</div></div>`,
    update: (el, m) => { el.querySelector('[data-v]').innerHTML = temp(m.airTemp, m); },
    ok: (m) => m.airTemp != null,
  },
  wetness: {
    html: () => `<div class="label">Track wetness</div><div class="wet">${icon('sun')}<div class="bar2"><i data-bar></i></div>${icon('droplet')}</div><div class="wet-name" data-v>–</div><div class="wet-permission" data-permit hidden></div>`,
    update: (el, m) => {
      // iRacing: 0 — UNKNOWN, 1 — Dry; не подменяем неизвестное состояние сухой трассой.
      const w = m.trackWetness;
      const known = Number.isInteger(w) && w >= 1 && w <= 7;
      el.querySelector('[data-bar]').style.width = known ? `${((w - 1) / 6) * 100}%` : '0%';
      el.querySelector('[data-bar]').style.visibility = known ? '' : 'hidden';
      el.querySelector('[data-v]').textContent = known ? WET_NAMES[w] : 'Unknown';
      const permit=el.querySelector('[data-permit]');permit.hidden=m.declaredWet==null;permit.textContent=m.declaredWet===true?'WET permit: Yes':m.declaredWet===false?'WET permit: No':'';permit.title='Race control rain-tyre permission, not actual rainfall';
    },
    ok: (m) => m.trackWetness != null || m.declaredWet!=null,
  },
  precip: {
    html: () => `<div class="label" data-label>Precipitation</div><div class="line">${icon('cloud-rain')}<div class="big" data-v>–</div></div>`,
    update: (el,m)=>{const label=el.querySelector('[data-label]');label.textContent=m.precipScope==='start-finish'?'Precipitation S/F':'Precipitation';label.title=m.precipScope==='start-finish'?'Observed precipitation at start/finish, not whole circuit':'';el.querySelector('[data-v]').innerHTML=percent(m.precip);},
    ok: (m) => m.precip != null,
  },
  humidity: {
    html: () => `<div class="label">Humidity</div><div class="line">${icon('droplets')}<div class="big" data-v>–</div></div>`,
    update: (el, m) => { el.querySelector('[data-v]').innerHTML = percent(m.humidity); },
    ok: (m) => m.humidity != null,
  },
  fog: {
    html: () => `<div class="label">Fog</div><div class="line">${icon('cloud-fog')}<div class="big" data-v>–</div></div>`,
    update: (el, m) => { el.querySelector('[data-v]').innerHTML = percent(m.fog); },
    ok: (m) => m.fog != null,
  },
  wind: {
    html: () => `<div class="label">Wind</div>
      <div class="compass"><div class="ring" data-ring><b class="n">N</b><b class="e">E</b><b class="s">S</b><b class="w">W</b></div>${CAR}<div class="arrow" data-arrow>${ARROW}</div></div>
      <div class="wind-speed">${icon('wind')}<div class="big" data-v>–</div></div>`,
    update: (el, m) => {
      const valid=Number.isFinite(m.windSpeed)&&m.windSpeed>=0;
      const speed=valid?m.windSpeed*(m.imperial?2.237:3.6):null;
      el.querySelector('[data-v]').innerHTML=valid?`${Math.round(speed)}<small>${m.imperial?'MPH':'KPH'}</small>`:'–';
      const arrow=el.querySelector('[data-arrow]'),ring=el.querySelector('[data-ring]');
      const yaw=Number.isFinite(m.yawNorth),known=valid&&m.windSpeed>0&&yaw&&Number.isFinite(m.windDir);
      arrow.hidden=!known;ring.style.visibility=yaw?'':'hidden';
      if(yaw)turn(ring,-m.yawNorth*180/Math.PI);else{ring._deg=undefined;ring.style.transform='';}
      if(known)turn(arrow,(m.windDir-m.yawNorth)*180/Math.PI);else{arrow._deg=undefined;arrow.style.transform='';}
    },
    ok: (m) => m.windSpeed != null,
  },
};

const temp = (c, m) => (!Number.isFinite(c) ? '–' : m.imperial ? `${Math.round((c * 9) / 5 + 32)}<small>°F</small>` : `${c.toFixed(1)}<small>°C</small>`);
const percent=f=>{if(!Number.isFinite(f)||f<0||f>1)return '–';const v=f*100;const shown=v>0&&v<.1?'&lt;0.1':v<100&&v>99.9?'&gt;99.9':String(Number(v.toFixed(1)));return `${shown}<small>%</small>`;};

// Поворот без «перемотки» через 360°: берём ближайший к прошлому углу эквивалент
function turn(el, deg) {
  const prev = el._deg ?? deg;
  const next = deg + 360 * Math.round((prev - deg) / 360);
  el._deg = next;
  el.style.transform = `rotate(${next.toFixed(1)}deg)`;
}

let model = null;
let cardIds = [];
let nodes = new Map();

function build(ids) {
  cardIds = ids.filter((id) => CARDS[id]);
  wx.textContent = '';
  nodes = new Map();
  for (const id of cardIds) {
    const el = document.createElement('div');
    el.className = 'card wx-'+id;
    el.innerHTML = CARDS[id].html();
    wx.appendChild(el);
    nodes.set(id, el);
  }
}
build(DEFAULT_CARDS);

function fitNew() {
  const W=window.innerWidth,H=window.innerHeight,fixed=getFixedScale();
  let k=fixed??Math.min(3,Math.max(.74,W/BASE_WIDTH));
  document.documentElement.style.setProperty('--scale',k.toFixed(4));
  const els=[...nodes.values()];els.forEach(el=>{el.hidden=false});
  let more=wx.querySelector('.wx-more');
  if(!more){more=document.createElement('div');more.className='wx-more';wx.appendChild(more)}
  more.hidden=true;
  const valid=els.filter(el=>!el.classList.contains('nodata'));
  if(W<80||H<35){wx.classList.add('size-limited');valid.forEach(el=>{el.hidden=true});more.hidden=!valid.length;more.textContent='+'+valid.length;more.title='Увеличьте окно: карточки скрыты по размеру';wx.dataset.hiddenCards=String(valid.length);return;}
  wx.classList.remove('size-limited');
  if(fixed==null){for(let i=0;i<10&&wx.scrollHeight>H+.5&&k>.70;i++){k*=.965;document.documentElement.style.setProperty('--scale',k.toFixed(4));}}
  let hidden=0;
  for(let i=valid.length-1;i>0&&wx.scrollHeight>H+.5;i--){
   valid[i].hidden=true;hidden++;more.hidden=false;more.textContent='+'+hidden+' · по размеру';more.title='Временно скрытые карточки, настройки сохранены. Увеличьте окно.';
  }
  if(!hidden)more.hidden=true;wx.dataset.hiddenCards=String(hidden);
}
function fit() {
  if(getDesign()==='redesign')return fitNew();
  wx.querySelector?.('.wx-more')?.remove?.();wx.classList.remove('size-limited');if(wx.dataset)delete wx.dataset.hiddenCards;
  const W = window.innerWidth, H = window.innerHeight;
  const fixed = getFixedScale();
  document.documentElement.style.setProperty('--scale', (fixed ?? Math.min(Math.max(W / BASE_WIDTH, 0.5), 3)).toFixed(4));
  // карточки, не поместившиеся по высоте, убираем с конца
  const els = [...nodes.values()];
  els.forEach((el) => { el.hidden = false; });
  for (let i = els.length - 1; i > 0 && wx.scrollHeight > H + 0.5; i--) els[i].hidden = true;
}

function render() {
  if (!model) { wx.classList.add('hidden');for(const id of cardIds)CARDS[id].update(nodes.get(id),{});return; }
  wx.classList.remove('hidden');
  let shown=0;
  for (const id of cardIds) {
    const el=nodes.get(id),def=CARDS[id],ok=def.ok(model);
    el.classList.toggle('nodata',!ok);if(ok)shown++;def.update(el,model);
  }
  if(!shown&&cardIds.length)nodes.get(cardIds[0]).classList.remove('nodata');
  fit();
}

onCardsChange((ids) => { build(ids); render(); });
onDesignChange(fit);
onScaleChange(fit);
window.addEventListener('resize', fit);
const receiver=timingReceiver(m=>{model=m;render();});
connect('weather',receiver.push);setInterval(()=>receiver.expire(),100);
