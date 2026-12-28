import { getDesign, onDesignChange, connect, setupPage, createFitter, esc, fmtIrating, fmtClock, fmtDuration, onColumnsChange, onSizesChange, onDecimalsChange, onLicModeChange, onRelChange } from '/common/overlay.js';
import { ledgerRow, readableLevel, projectionNotice, metadataFits, metadataShape } from '/common/hud-presentation.js';
import { buildLevels, cellHtml, currentColumns, onColumns, rowScale, setColumns, setSizes, setDecimals, setLicMode, sizesKey } from '/common/columns.js';
import { fitBar, initHf, renderBar } from '/common/hf.js';
import {tableReceiver} from '/common/table-freshness.js';

setupPage();
const $ = (id) => document.getElementById(id);
const panel = $('panel');

// Уровни по ширине: от полного набора колонок к минимальному (порядок ухода — приоритет колонок в columns.js)
const levels = [];
function rebuildLevels() {
  levels.length = 0;
  levels.push(...buildLevels('relative', currentColumns('relative')));
}
rebuildLevels();

let model = null, metaShape='';
const hf = initHf('relative', () => { if (model?.rows?.length) { fitter.invalidate(); fitter.fit(); } });
const fitter = createFitter({ root: panel, levels, render, minRows: 3, ready: () => !!model?.rows?.length, key: sizesKey, chooseLevel: args => getDesign()==='redesign' ? readableLevel(args) : 0, verify:()=>getDesign()!=='redesign'||metadataFits(panel), after: () => { fitBar($('hdr')); fitBar($('foot')); } });
onColumns(() => { rebuildLevels(); fitter.invalidate(); if (model?.rows?.length) fitter.fit(); });
onColumnsChange(setColumns);
// Оформление: круговые обводкой или заливкой, подписи кругов, мигание угрозы
let rel = { ring: true, label: true, pulse: true, pulseSec: 5 };
onRelChange((s) => {
  rel = { ...rel, ...s };
  document.body.classList.toggle('lap-ring', !!rel.ring);
  fitter.invalidate();
  if (model?.rows?.length) fitter.fit();
});
document.body.classList.add('lap-ring');
onSizesChange((s) => { if (setSizes(s)) { fitter.invalidate(); if (model?.rows?.length) fitter.fit(); } });
onLicModeChange((m) => { if (setLicMode(m)) { fitter.invalidate(); if (model?.rows?.length) fitter.fit(); } });
onDecimalsChange((d) => { if (setDecimals(d)) { fitter.invalidate(); if (model?.rows?.length) fitter.fit(); } }); // после onColumns: колонки из адреса приходят сразу

const receiver=tableReceiver(next=>{
  const changed=!!model?.stale!==!!next?.stale;
  model=next;const stale=$('stale');if(stale)stale.hidden=!model?.stale;
  if(!model||!model.rows?.length){panel.classList.add('hidden');$('rows').innerHTML='';renderBar($('hdr'),hf.ids('header'),null);renderBar($('foot'),hf.ids('footer'),null);return;}
  panel.classList.remove('hidden');const shape=getDesign()==='redesign'?metadataShape(model.rows):'';if(changed||shape!==metaShape)fitter.invalidate();metaShape=shape;fitter.fit();
});
onDesignChange(() => { fitter.invalidate(); if(model?.rows?.length) fitter.fit(); });
const refitFont=()=>{if(getDesign()==='redesign'&&model?.rows?.length){fitter.invalidate();fitter.fit();}};
document.fonts?.addEventListener?.('loadingdone',refitFont);document.fonts?.addEventListener?.('loadingerror',refitFont);
connect('relative',receiver.push);setInterval(()=>receiver.expire(),100);

function render(level, rows) {
  const m = model;
  if (!m?.rows?.length) return;
  projectionNotice(panel, levels, level, getDesign()==='redesign');
  rowScale(level.cols);
  renderBar($('hdr'),hf.ids('header'),m.info);
  renderBar($('foot'),hf.ids('footer'),m.info);

  // колонка «Класс» нужна, только когда в списке больше одного класса
  const shown = pickRows(m.rows, rows);
  const multi = new Set(m.rows.map((r) => r.classId ?? (r.className || r.classColor)).filter((id) => id != null)).size > 1;
  const cols = multi ? level.cols : level.cols.filter((id) => id !== 'cls');
  const lv = cols === level.cols ? level : { ...level, cols };
  // общая ширина ячейки отрыва, если у кого-то есть подпись круга: столбец остаётся ровным
  const wide = rel.label && shown.some((r) => r.lapDiff);
  $('rows').innerHTML = shown.map((r) => rowHtml(r, m, lv, wide)).join('');
}

// Оставить n строк так, чтобы своя машина была посередине (если сверху/снизу не хватает — добираем с другой стороны)
function pickRows(all, n) {
  const p = all.findIndex((r) => r.isPlayer);
  if (p < 0 || n >= all.length) return all.slice(0, n);
  let ahead = Math.floor((n - 1) / 2);
  let behind = n - 1 - ahead;
  const haveAhead = p, haveBehind = all.length - p - 1;
  if (ahead > haveAhead) { behind += ahead - haveAhead; ahead = haveAhead; }
  if (behind > haveBehind) { ahead = Math.min(haveAhead, ahead + behind - haveBehind); behind = haveBehind; }
  return all.slice(p - ahead, p + behind + 1);
}

function rowHtml(r, m, level, wide) {
  const cls = ['row'];
  if (r.isPlayer) cls.push('player');
  if (r.onPitRoad) cls.push('pit');
  if (r.lapState === 'ahead') cls.push('lap-ahead');
  if (r.lapState === 'behind') cls.push('lap-behind');
  // Близкая машина на круг впереди вас находится сзади; неизвестный интервал не равен нулю.
  if (!m.stale && m.ownAvailable!==false && r.estimated!==true && rel.pulse && r.lapState === 'ahead' && r.behind && Number.isFinite(r.gap) && r.gap >= 0 && r.gap < rel.pulseSec) cls.push('threat');
  const ctx = { overlay: 'relative', ledger:getDesign()==='redesign', showDelta: level.cols.includes('delta') && m.kind === 'race', wideGap: wide, lapLabel: rel.label };
  if(getDesign()==='redesign'){
    const ids=level.cols.filter(id=>id!=='delta'||!level.cols.includes('ir'));
    const get=id=>ids.includes(id)?cellHtml(id,r,ctx):'';
    const meta=ids.filter(id=>!['pos','name','gap','pit'].includes(id)).map(id=>cellHtml(id,r,ctx)).join('');
    const pit=r.onPitRoad?cellHtml('pit',r,ctx):'';
    return ledgerRow(cls,get('pos'),get('name'),meta,pit,get('gap'));
  }
  return `<div class="${cls.join(' ')}">${level.cols.filter((id) => id !== 'delta').map((id) => cellHtml(id, r, ctx)).join('')}</div>`;
}
