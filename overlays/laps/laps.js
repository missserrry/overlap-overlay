import { fitRedesignBox } from '/common/hud-presentation.js';
import { getDesign, onDesignChange, connect, setupPage, onLapsChange } from '/common/overlay.js';
import { formatDelta } from '/common/delta.js';
import { timingReceiver } from '/common/timing-freshness.js';

setupPage();
const root = document.getElementById('root');

// по умолчанию совпадает со схемой в src/main/layouts.js (LAPS_SCHEMA)
const DEFAULTS = { 'blocks.current': true, 'blocks.predict': true, 'blocks.best': true, 'blocks.last': true, 'blocks.leader': true, labels: true };
let cfg = { ...DEFAULTS };
let model = null;

const ICON_TIMER = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2h4"/><path d="M12 14l3-3"/><circle cx="12" cy="14" r="8"/></svg>';
const ICON_TARGET = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>';

const fmt = (s) => {
  if (!Number.isFinite(s) || s < 0) return '–:––.–––';
  const ms = Math.round(s * 1000);
  const m = Math.floor(ms / 60000), r = (ms % 60000) / 1000;
  return `${m}:${r.toFixed(3).padStart(6, '0')}`;
};
const val=(v,approx=false)=>`<b class="${v==null?'na':''}">${approx&&Number.isFinite(v)?'≈':''}${fmt(v)}</b>`;
const ICON_WARN = '<svg class="ico warn" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.01"/></svg>';
// Слот существует и без SVG: ширина времени не меняется при появлении предупреждения.
const warningSlot = (dirty) => `<span class="warn-slot"${dirty ? ' role="img" aria-label="Предыдущий круг: выезд, инцидент или питлейн" title="Предыдущий круг: выезд, инцидент или питлейн"' : ' aria-hidden="true"'}>${dirty ? ICON_WARN : ''}</span>`;


function render() {
  const m = model;
  if (!m || !m.active || m.stale || m.available===false) { root.classList.add('hidden'); return; }
  root.classList.remove('hidden');
  const lab = (t) => (cfg.labels ? `<small>${t}</small>` : '');
  const cells = [];
  if (cfg['blocks.best']) cells.push(`<div class="cell">${lab('BEST')}${val(m.best,m.bestSource==='local-observed')}</div>`);
  if (cfg['blocks.last']) cells.push(`<div class="cell last-lap">${lab('LAST LAP')}<span class="v">${val(m.last,m.lastSource==='local-observed')}${warningSlot(m.last != null && m.lastDirty === true)}</span></div>`);
  if (cfg['blocks.leader']) cells.push(`<div class="cell">${lab(m.leaderIsYou ? 'LEADER · YOU' : 'LEADER')}${val(m.leader)}</div>`);
  const parts = [],redesign=getDesign()==='redesign';
  const reading=(label,content)=>'<div class="lap-reading">'+(cfg.labels?'<small class="lap-label">'+label+'</small>':'')+content+'</div>';
  if(cfg['blocks.current']){
   const content=redesign?reading('ТЕКУЩИЙ КРУГ','<span class="lap-time">'+fmt(m.current)+'</span>'):'<span>'+fmt(m.current)+'</span>';
   parts.push('<div class="cur">'+ICON_TIMER+content+'</div>');
  }
  if (cfg['blocks.predict']) {
    const pv=Number.isFinite(m.predict)?m.predict:null;
    const delta = formatDelta(m.delta, 3);
    const d = !Number.isFinite(m.predict) || !Number.isFinite(m.delta) ? '' : `<span class="d${m.predictDirty?'':delta.tone?' '+delta.tone:''}" title="${m.predictDirty?'Чистота текущего круга не подтверждена':'Оценочная дельта к наблюдаемому эталону'}">${delta.text}${m.predictDirty?' ?':''}</span>`;
    const val='<span class="'+(redesign?'lap-time ':'')+(pv==null?'na':'')+'" title="'+(pv==null?'Прогноз недоступен: нужен наблюдаемый эталон':'Приблизительный прогноз по собственному наблюдаемому эталону')+'">'+(pv==null?'':'≈')+fmt(pv)+'</span>';
    parts.push('<div class="pre">'+ICON_TARGET+(redesign?reading('ПРОГНОЗ',val)+(d?'<span class="delta-group">'+d+'</span>':''):val+d)+'</div>');
  }
  if (cells.length) parts.push(`<div class="cells">${cells.join('')}</div>`);
  root.innerHTML = parts.join('');
  root.classList.toggle('empty', !parts.length);
  layout();
}

// Масштаб подгоняется под окно: измеряем блок при базовом размере и вписываем в ширину и высоту
function layout() {
  if (!model?.active) return;
  if(getDesign()==='redesign')return fitRedesignBox(root,320,200);
  root.style.setProperty('--scale', 1);
  root.style.width = '400px';
  const w0 = root.offsetWidth, h0 = root.offsetHeight;
  if (!w0 || !h0) return;
  const k = Math.min(window.innerWidth / w0, window.innerHeight / h0);
  root.style.setProperty('--scale', k.toFixed(4));
  root.style.width = `${window.innerWidth}px`;
}

onLapsChange((obj) => { cfg = { ...DEFAULTS, ...obj }; if (model) render(); });
onDesignChange(() => { if(model)render(); });
window.addEventListener('resize', layout);
const timingInput=timingReceiver(m=>{model=m;render();});
connect('laps',msg=>timingInput.push(msg));
setInterval(()=>timingInput.expire(),125);
