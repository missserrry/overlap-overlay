import { fitRedesignBox } from '/common/hud-presentation.js';
import { timingReceiver } from '/common/timing-freshness.js';
import { getDesign, onDesignChange, connect, setupPage, onRejoinChange } from '/common/overlay.js';

const params = setupPage();
const FORCE = params.get('force') === '1'; // превью в панели: показывать, даже когда вы едете
const root = document.getElementById('root');

// по умолчанию совпадает со схемой в src/main/layouts.js (REJOIN_SCHEMA)
const DEFAULTS = { stopSpeed: 15, always: false, danger: 3, warn: 7, count: 2, names: true, dist: true, bar: true };
let cfg = { ...DEFAULTS };
let model = null;
let hideTimer = null;
let shown = false;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function render() {
  const m = model;
  if (m?.stale) {
    clearTimeout(hideTimer); hideTimer = null;
    if (!shown && !FORCE && !cfg.always) { root.classList.add('hidden'); return; }
    root.className = 'rj warn';
    root.innerHTML = '<div class="top"><span>REJOIN</span><span class="state">ДАННЫЕ УСТАРЕЛИ</span></div><div class="main none"><b style="color:var(--c)">Нет актуальных данных</b></div>';
    return layout();
  }
  const stopped = m?.active && m.onTrack && Number.isFinite(m.speed) && m.speed <= cfg.stopSpeed;
  const want = !!m?.active && (FORCE || cfg.always || stopped);
  // не мигаем: после того как тронулись, держим окно ещё чуть-чуть
  if (want) { clearTimeout(hideTimer); hideTimer = null; shown = true; }
  else if (shown && !hideTimer) hideTimer = setTimeout(() => { shown = false; render(); }, 1200);
  if (!shown || !m?.active) { root.classList.add('hidden'); return; }
  root.classList.remove('hidden');

  const all = Array.isArray(m.cars) ? m.cars : [];
  const valid = all.filter((c) => Number.isFinite(c.time) && c.time >= 0);
  const measuredDanger=valid.find(c=>(c.rateMeasured===true||c.rateMeasured==null&&c.estimated===false)&&c.time<cfg.danger);
  const ordered=measuredDanger?[measuredDanger,...valid.filter(c=>c!==measuredDanger)]:valid;
  const cars=ordered.slice(0,cfg.count),first=cars[0];
  const uncertain = !!m.uncertain || valid.length !== all.length || !Array.isArray(m.cars);
  const level = m.close || measuredDanger ? 'danger'
    : uncertain || (first && first.time < cfg.warn) ? 'warn' : 'safe';
  const label = m.close ? 'СТОЙ' : level === 'danger' ? 'ПОДОЖДИТЕ' : uncertain ? (first?'ОЦЕНКА':m.sideState==='unsupported'&&!m.longitudinalUncertain?'ТОЛЬКО ТРАЕКТОРИЯ':'НЕПОЛНЫЕ ДАННЫЕ') : level === 'warn' ? 'ВНИМАНИЕ' : 'НЕ ОБНАРУЖЕНО';
  root.className = `rj ${level}`;

  const eta = (c) => `≈${c.time.toFixed(1)}`;
  const main = m.close ? '<div class="main"><b>СТОЙ</b></div>' : first
    ? `<div class="main"><b>${eta(first)}</b><small>с</small></div>`
    : `<div class="main none"><b style="color:var(--c)">${uncertain ? (m.sideState==='unsupported'&&!m.longitudinalUncertain?'По траектории не обнаружено':'Нет данных') : 'Сближение не обнаружено'}</b></div>`;
  const bar = cfg.bar && first ? `<div class="rbar"><i style="width:${Math.max(0, Math.min(1, 1 - first.time / Math.max(cfg.warn * 1.6, 1))) * 100}%"></i></div>` : '';
  const rows = cfg.names || cfg.dist ? cars.map((c, i) => `<div class="car ${i ? 'sec' : ''}"><span class="stripe" style="--cls:${esc(c.color)}"></span>${cfg.names ? `<span class="num">#${esc(c.number)}</span><span class="nm">${esc(c.name)}</span>` : '<span class="nm"></span>'}<span class="t">${cfg.dist && Number.isFinite(c.dist) ? `≈${Math.round(c.dist)} м · ` : ''}<b>${eta(c)} с</b></span></div>`).join('') : '';
  root.innerHTML = `<div class="top"><span>REJOIN · ДО СБЛИЖЕНИЯ</span><span class="state">${label}</span></div>${main}${bar}${rows}`;
  layout();
}

// Содержимое вписывается в окно: измеряем при базовом размере и подбираем масштаб
function layout() {
  if(getDesign()==='redesign')return fitRedesignBox(root,320,170);
  root.style.setProperty('--scale', 1);
  root.style.width = '300px';
  const w0 = root.offsetWidth, h0 = root.offsetHeight;
  if (!w0 || !h0) return;
  const k = Math.min(window.innerWidth / w0, window.innerHeight / h0);
  root.style.setProperty('--scale', k.toFixed(4));
  root.style.width = `${window.innerWidth}px`;
}

onRejoinChange((obj) => { cfg = { ...DEFAULTS, ...obj }; render(); });
onDesignChange(layout);
window.addEventListener('resize', layout);
const receiver=timingReceiver((m,_,status)=>{model=m??(status?.stale||shown?{stale:true}:null);render();});
connect('rejoin',receiver.push);setInterval(()=>receiver.expire(),100);
