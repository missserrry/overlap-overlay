import { getDesign, onDesignChange, connect, setupPage, createFitter, esc, fmtIrating, fmtClock, fmtDuration, onColumnsChange, onSizesChange, onDecimalsChange, onLicModeChange, getSplit, deliverSplit, onSplit, onStandingsChange } from '/common/overlay.js';
import { ledgerRow, readableLevel, projectionNotice, inlineNativeStatus, sideLaneWidths, metadataFits, metadataShape } from '/common/hud-presentation.js';
import { DEFS, buildLevels, cellHtml, currentColumns, headOf, secView, resetSecView, onColumns, rowScale, setColumns, setSizes, setDecimals, setLicMode, sizeOf, sizesKey } from '/common/columns.js';
import { fitBar, initHf, renderBar } from '/common/hf.js';
import {tableReceiver} from '/common/table-freshness.js';

setupPage();
const $ = (id) => document.getElementById(id);
const root = $('root');   // строка из левой и правой частей
const wrap = $('wrap');   // всё вместе: шапка, таблица, подвал

// Уровни по ширине: от полного набора колонок к минимальному (порядок ухода — приоритет колонок в columns.js)
const levels = [];
function rebuildLevels() {
  levels.length = 0;
  levels.push(...buildLevels('standings', currentColumns('standings')));
}
rebuildLevels();

let model = null, metaShape='';
let windowCfg = { min: 3, max: null };
onStandingsChange((cfg) => { windowCfg = { min: 3, max: null, ...cfg }; if (model?.classes?.length) { fitter.invalidate(); fitter.fit(); } });
const hf = initHf('standings', () => { if (model?.classes?.length) { fitter.invalidate(); fitter.fit(); } });
const fitter = createFitter({
  root: wrap, levels, render, chooseLevel: args => getDesign()==='redesign' ? readableLevel(args,{floor:args.levels[0].cols.length>7?.80:.62}) : 0, verify:()=>getDesign()!=='redesign'||metadataFits(wrap), minRows: 8, // около 6 машин + заголовки классов
  ready: () => !!model?.classes?.length,
  key: () => (model ? `${model.classes.map((c) => `${c.id}:${c.rows.length}:${c.isMine}`).join(',')}|${model.kind}|${sizesKey()}` : ''),
  after: () => { distribute(); fitBar($('hdr')); fitBar($('foot')); },
});
onColumns(() => { rebuildLevels(); fitter.invalidate(); if (model?.classes?.length) fitter.fit(); });
onColumnsChange(setColumns);
onSizesChange((s) => { if (setSizes(s)) { fitter.invalidate(); if (model?.classes?.length) fitter.fit(); } });
onLicModeChange((m) => { if (setLicMode(m)) { fitter.invalidate(); if (model?.classes?.length) fitter.fit(); } });
onDecimalsChange((d) => { if (setDecimals(d)) { fitter.invalidate(); if (model?.classes?.length) fitter.fit(); } }); // после onColumns: колонки из адреса приходят сразу

const receiver=tableReceiver(next=>{
  const changed=!!model?.stale!==!!next?.stale;
  model=next;const stale=$('stale');if(stale)stale.hidden=!model?.stale;
  if(!model||model.stale)resetSecView();
  if(!model||!model.classes?.length){wrap.classList.add('hidden');$('left').innerHTML='';$('right').innerHTML='';renderBar($('hdr'),hf.ids('header'),null);renderBar($('foot'),hf.ids('footer'),null);return;}
  wrap.classList.remove('hidden');const shape=getDesign()==='redesign'?metadataShape(model.classes.flatMap(c=>c.rows)):'';if(changed||shape!==metaShape)fitter.invalidate();metaShape=shape;fitter.fit();
});
onDesignChange(() => { distSig='';natural=null;fitter.invalidate(); if(model?.classes?.length) fitter.fit(); });
connect('standings',receiver.push);setInterval(()=>receiver.expire(),100);

let laneModel=null,laneKey='',laneWidths=null;
const refitFont=()=>{if(getDesign()==='redesign'&&model?.classes?.length){laneModel=null;distSig='';natural=null;fitter.invalidate();fitter.fit();}};
document.fonts?.addEventListener?.('loadingdone',refitFont);document.fonts?.addEventListener?.('loadingerror',refitFont);
function render(level, budget) {
  const m = model;
  if (!m?.classes?.length) return;
  const redesign=getDesign()==='redesign';
  projectionNotice(wrap,levels,level,redesign);
  rowScale(level.cols);
  renderBar($('hdr'),hf.ids('header'),m.info);
  renderBar($('foot'),hf.ids('footer'),m.info);
  const mainIds = level.cols.filter((id) => DEFS[id].zone === 'main' && (id !== 'delta' || redesign&&!level.cols.includes('ir')));
  if (windowCfg.statusBadges !== false) {
    let at = mainIds.indexOf('lic');
    if (at < 0) at = mainIds.indexOf('ir');
    if (at < 0) at = Math.max(mainIds.indexOf('name') + 1, 0);
    mainIds.splice(at, 0, 'status');
  }
  const sideIds = level.cols.filter((id) => DEFS[id].zone === 'side');
  $('rightPanel').classList.toggle('hidden', !sideIds.length);
  $('spacer').classList.toggle('hidden', !sideIds.length);
  const sec = secView(m.secInfo);
  const ctx = { overlay: 'standings', ledger:redesign, statusBadges: windowCfg.statusBadges !== false, showDelta: level.cols.includes('delta') && m.kind === 'race', sec };
  let sideCell=(id,r)=>cellHtml(id,r,ctx), measured=null;
  if(redesign){
    const sig=sideIds.join(',')+'|'+sizesKey()+'|'+sideIds.map(id=>headOf(id,sec)).join(',');
    if(laneModel!==m||laneKey!==sig){
      laneWidths=sideLaneWidths(sideIds,m.classes.flatMap(c=>c.rows),{defs:DEFS,head:id=>headOf(id,sec),cell:(id,r)=>cellHtml(id,r,ctx)});
      laneModel=m;laneKey=sig;
    }
    measured=laneWidths;
    sideCell=(id,r)=>cellHtml(id,r,ctx).replace(/--w:[0-9.]+em/,'--w:'+measured[id].toFixed(3)+'em');
  }
  $('cols').innerHTML=sideIds.map(id=>'<span class="c-h'+(id===sideIds[0]?' first':'')+'"'+(redesign?' data-id="'+id+'"':'')+' style="--w:'+((measured?measured[id]:DEFS[id].w)*sizeOf(id)).toFixed(redesign?3:2)+'em">'+headOf(id,sec)+'</span>').join('');
  let left = '', right = '';
  for (const c of sliceClasses(m, budget)) {
    if (m.multiClass) {
      left += `<div class="class-head" style="--cls:${esc(c.color)}"><span class="cname">${esc(c.name)}</span><span>SOF ${c.sofEstimated&&Number.isFinite(c.sof)?'≈':''}${fmtIrating(c.sof)}</span><span>${c.drivers} cars</span></div>`;
      right += `<div class="class-head-r"></div>`;
    }
    let i = 0;
    for (const r of c.rows) {
      if (r.separator) {
        if(redesign){
          const title='Пропущено позиций: '+r.hidden;
          left += '<div class="sep ledger-break" role="separator" aria-label="'+esc(title)+'" title="'+esc(title)+'"></div>';
          right += '<div class="sep ledger-break" aria-hidden="true"></div>';
        }else{left += '<div class="sep" title="Пропущено позиций: '+r.hidden+'"><span>… '+r.hidden+'</span></div>';right += '<div class="sep"></div>';}
        continue;
      }
      const cls = ['row'];
      if (r.isFocused ?? r.isPlayer) cls.push('player');
      if (r.onPitRoad) cls.push('pit');
      if (!m.stale&&r.inWorld===false) cls.push('out');
      // чередование фона внутри класса считаем сами: в левой и правой колонке оно должно совпадать
      const bg = (r.isFocused ?? r.isPlayer) ? '' : (i++ % 2 ? ' style="background:var(--bg-row-alt)"' : ' style="background:none"');
      if(redesign){
        const get=id=>mainIds.includes(id)?cellHtml(id,r,ctx):'';
        const meta=mainIds.filter(id=>!['pos','name','status'].includes(id)).map(id=>cellHtml(id,r,ctx)).join('');
        const status=inlineNativeStatus(get('status'));
        const pit=r.onPitRoad&&!sideIds.includes('pit')?cellHtml('pit',r,ctx):'';
        left += ledgerRow(cls,get('pos'),get('name'),meta,status+pit,'',bg);
      }else{
        left += '<div class="'+cls.join(' ')+'"'+bg+'>'+mainIds.map(id=>cellHtml(id,r,ctx)).join('')+'</div>';
      }
      right += '<div class="'+cls.join(' ')+'"'+bg+'>'+sideIds.map(id=>sideCell(id,r)).join('')+'</div>';
    }
  }
  $('left').innerHTML = left;
  $('right').innerHTML = right;
}

// Сколько строк каждому классу при бюджете budget:
//   свой класс — лидеры + окно вокруг вас; другие классы — топ-3, при нехватке места топ-2, затем только лидер.
//   При крайне малом бюджете приоритет у машины фокуса; лишние классы скрываются.
function sliceClasses(m, budget) {
  budget = Math.max(1, Math.floor(budget));
  const classes = m.classes.filter((c) => c.rows.length);
  if (!classes.length) return [];
  const head = m.multiClass ? 0.8 : 0; // заголовок класса занимает примерно 0.8 строки
  const mine = classes.find((c) => c.isMine) || classes.find((c) => c.rows.some((r) => r.isFocused ?? r.isPlayer));

  if (!mine) {
    // не в гонке (зритель): делим поровну
    const visible = classes.slice(0, Math.max(1, Math.floor(budget / (1 + head))));
    let remaining = Math.max(visible.length, Math.floor(budget - head * visible.length));
    const counts = visible.map(() => 0);
    while (remaining > 0) {
      let added = false;
      visible.forEach((c, i) => { if (remaining > 0 && counts[i] < c.rows.length) { counts[i]++; remaining--; added = true; } });
      if (!added) break;
    }
    return visible.map((c, i) => ({ ...c, rows: c.rows.slice(0, counts[i]) }));
  }

  // На крошечном бюджете сначала сохраняем машину фокуса, затем лидеров других классов.
  const others = classes.filter((c) => c !== mine).slice(0, Math.max(0, Math.floor((budget - head - 1) / (head + 1))));
  let k = 3, own = 0;
  for (; k >= 1; k--) {
    const used = others.reduce((s, c) => s + head + Math.min(k, c.rows.length), 0);
    own = Math.floor(budget - used - head);
    if (own >= Math.min(5, mine.rows.length) || k === 1) break;
  }
  return classes
    .map((c) => (c === mine ? { ...c, rows: aroundPlayer(c.rows, Math.max(own, 1)) } : { ...c, rows: others.includes(c) ? c.rows.slice(0, k) : [] }))
    .filter((c) => c.rows.length);
}

function aroundPlayer(rows, n) {
  n = Math.max(0, Math.min(Math.floor(n), rows.length));
  if (!n) return [];
  const p = rows.findIndex((r) => r.isFocused ?? r.isPlayer);
  if (p < 0) return rows.slice(0, n);
  const below = Math.min(Math.max(0, Math.floor(windowCfg.min || 0)), n - 1, rows.length - p - 1);
  const maxBelow = windowCfg.max == null ? n - 1 : Math.max(below, Math.floor(windowCfg.max));
  const choose = (win) => {
    const want = Math.min(maxBelow, Math.max(below, Math.floor((win - 1) / 2)), win - 1);
    return Math.max(0, Math.min(p - (win - 1 - want), rows.length - win, p));
  };
  let start = choose(n);
  const lead = start > 0 ? (n >= 8 ? 3 : n > 4 ? 1 : 0) : 0;
  if (!lead || p < lead) return rows.slice(start, Math.min(start + n, p + 1 + maxBelow));
  const win = n - lead;
  start = Math.max(lead, choose(win));
  const out = rows.slice(0, lead);
  if (start > lead) out.push({ separator: true, hidden: start - lead });
  return out.concat(rows.slice(start, Math.min(start + win, p + 1 + maxBelow)));
}

function gapText(g) {
  if (!g || g.type === 'leader' || g.type === 'none') return '-';
  if (g.type === 'laps') return `${g.value}L`;
  return g.value.toFixed(1);
}

// Лишняя ширина (окно шире, чем нужно при заданном масштабе) делится так: сначала растягивается правая панель —
// её колонки становятся шире, но не больше чем на RIGHT_STRETCH от своей ширины, — и только потом левая:
// имя забирает остаток, и между фамилией и плашками растёт разрыв.
const RIGHT_STRETCH = 0.6;
const rightPanel = $('rightPanel'), leftPanel = root.querySelector('.panel.left');
let distSig = '', natural = null;
function distribute() {
  if (rightPanel.classList.contains('hidden')) { rightPanel.style.removeProperty('--sx'); placeHandle(); return; }
  const sideCount = rightPanel.querySelectorAll('#cols .c-h').length;
  const sig = `${sizesKey()}|${[...rightPanel.querySelectorAll('#cols .c-h')].map((x) => x.textContent+(getDesign()==='redesign'?x.style.getPropertyValue('--w'):'' )).join()}|${model?.multiClass}|${getComputedStyle(document.documentElement).fontSize}|${leftPanel.querySelector('.row')?.children.length}`;
  if (sig !== distSig || !natural) {
    // естественные ширины панелей: как при замере (имя минимальной ширины, ничего не растянуто)
    rightPanel.style.setProperty('--sx', '0px');
    document.body.classList.add('measure');
    natural = { left: leftPanel.offsetWidth, right: rightPanel.offsetWidth };
    document.body.classList.remove('measure');
    distSig = sig;
  }
  const gap = parseFloat(getComputedStyle(root).columnGap) || 0;
  const total = root.clientWidth;
  const split = getSplit();
  let grow;
  if (split == null) {
    const extra = total - gap - natural.left - natural.right;
    grow = Math.max(Math.min(extra, natural.right * RIGHT_STRETCH), 0);
  } else {
    // разделитель поставлен вручную: правой части — то, что осталось от доли левой, но не меньше её естественной ширины
    const right = Math.min(Math.max(total - gap - split * total, natural.right), Math.max(total - gap - natural.left, natural.right));
    grow = Math.max(right - natural.right, 0);
  }
  rightPanel.style.setProperty('--sx', `${(grow / sideCount).toFixed(2)}px`);
  placeHandle(gap);
}

// Разделитель: виден в режиме редактирования, тянется мышью; положение сохраняется в настройках оверлея
const handle = document.createElement('div');
handle.className = 'split-handle';
handle.title = 'Потяните, чтобы изменить ширину левой и правой части (двойной щелчок — авто)';
handle.innerHTML = '<i></i>';
root.appendChild(handle);
function placeHandle(gap = parseFloat(getComputedStyle(root).columnGap) || 0) {
  if (rightPanel.classList.contains('hidden')) { handle.style.display = 'none'; return; }
  handle.style.display = '';
  handle.style.left = `${leftPanel.offsetWidth + gap / 2}px`;
}
onSplit(() => distribute());
handle.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation(); // не двигаем окно, пока тянем разделитель
  handle.setPointerCapture(e.pointerId);
  const move = (ev) => deliverSplit(ev.clientX / window.innerWidth);
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('lostpointercapture', end);
    window.overlayBridge?.setSplit(getSplit());
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('lostpointercapture', end);
});
handle.addEventListener('dblclick', (e) => { e.stopPropagation(); deliverSplit(null); window.overlayBridge?.setSplit(null); });
