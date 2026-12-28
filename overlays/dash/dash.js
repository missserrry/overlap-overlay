import { connect, setupPage, getFixedScale, onScaleChange, onDashChange, cssVar, getDesign, onDesignChange } from '/common/overlay.js';
import { fitBar, initHf, renderBar,createFieldHf } from '/common/hf.js';
import { absLatch } from '/common/pedals.js';
import { timingReceiver } from '/common/timing-freshness.js';

setupPage();
const root = document.getElementById('dash');
const NS = 'http://www.w3.org/2000/svg';

// настройки по умолчанию совпадают со схемой в src/main/layouts.js (DASH_SCHEMA)
const DEFAULTS = {
  'blocks.ring': true, 'blocks.dots': true, 'blocks.speed': true, 'blocks.rpm': true, 'blocks.graph': true, 'blocks.bars': true, 'blocks.pos': false, 'blocks.foot': true,
  'dots.count': 9, 'dots.shape': 'circle', 'dots.source': 'car', 'dots.from': 60, 'dots.to': 95, 'dots.pit': true, 'dots.blink': false,
  'ring.arc': true, 'ring.flash': true,
  speedUnit: 'auto', labels: true, rpmK: false,
  'graph.seconds': 10, 'graph.thick': 2, 'graph.throttle': true, 'graph.brake': true, 'graph.clutch': false, 'graph.steer': false, 'graph.grid': true, 'graph.fill': false, 'graph.abs': true,
};
let cfg = { ...DEFAULTS };
let model = null,fieldHf=null;
let refs = {};
let arcGeom = null;

const hf = initHf('dash', () => { if (model) { render(); fitScale(); } });
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const pedalValue = (v) => Number.isFinite(v) ? clamp(v, 0, 1) : null;
// цвета ламп как у RaceLab: светло-зелёная, оранжевая, красная; голубая — ограничитель питлейна
const LED = { 1: '#90ee90', 2: 'orange', 4: 'red', 5: '#0fe9ff' };

// ---------- разметка по настройкам ----------
function build() {
  const c = cfg;
  const parts = [];
  parts.push('<div class="main' + (c['blocks.ring'] ? '' : ' noring') + '">');
  if (c['blocks.ring']) {
    // как react-circular-progressbar: путь по окружности радиуса 47.5, дуга задаётся штриховкой
    const R = 47.5, C2 = 2 * Math.PI * R;
    const d = `M 50,50 m 0,-${R} a ${R},${R} 0 1 1 0,${2 * R} a ${R},${R} 0 1 1 0,-${2 * R}`;
    const withFoot = c['blocks.foot'];
    const thr = { ratio: withFoot ? 0.67 : 0.74, rot: 0.76 }, brk = { ratio: withFoot ? 0.21 : 0.24, rot: withFoot ? 0.53 : 0.5 };
    arcGeom = { C2, thr, brk };
    const ring = (cls, g) => `<svg viewBox="0 0 100 100"><path class="trail" d="${d}" stroke-width="5" style="stroke-dasharray:${C2}px ${C2}px;stroke-dashoffset:${(1 - g.ratio) * C2}px;transform:rotate(${g.rot}turn);transform-origin:center center"/>`
      + `<path class="path ${cls}" d="${d}" stroke-width="5" data-${cls} style="stroke-dasharray:${C2}px ${C2}px;stroke-dashoffset:${C2}px;transform:rotate(${g.rot}turn);transform-origin:center center"/></svg>`;
    parts.push(`<div class="ring ${c['ring.flash'] ? '' : 'noanim'}" data-ring><div class="tbi" data-tbi>${c['ring.arc'] ? ring('thr', thr) : ''}${c['ring.arc'] ? `<div class="brakeProgress">${ring('brk', brk)}</div>` : ''}</div><div class="gear" data-gear>–</div></div>`);
  }
  if (c['blocks.dots'] || c['blocks.speed'] || c['blocks.rpm']) {
    parts.push('<div class="col">');
    if (c['blocks.dots']) parts.push(`<div class="dots ${c['dots.shape'] === 'bar' ? 'bars' : ''}" data-dots>${'<i></i>'.repeat(c['dots.count'])}</div>`);
    if (c['blocks.speed'] || c['blocks.rpm']) {
      parts.push(`<div class="nums ${c.labels ? '' : 'nolabels'}">`);
      if (c['blocks.speed']) parts.push(`<div>${c.labels ? '<small data-unit>KPH</small>' : ''}<b data-speed>–</b></div>`);
      if (c['blocks.rpm']) parts.push(`<div>${c.labels ? '<small>RPM</small>' : ''}<b data-rpm>–</b></div>`);
      parts.push('</div>');
    }
    parts.push('</div>');
  }
  if (c['blocks.graph']) parts.push('<div class="trace"><canvas data-graph></canvas></div>');
  if (c['blocks.bars'] && !c['bars.out']) {   // bars.out: столбики вынесены в отдельный оверлей Pedals
    parts.push('<div class="bars-wrap">' + [['clutch', 'var(--d-clu, #f5c342)'], ['brake', 'var(--d-brk, #ff3b30)'], ['throttle', 'var(--d-thr, #2ee34a)']]
      .map(([k, col]) => `<div class="barcol" data-col="${k}"><div class="pedal"><i style="--c:${col}" data-bar="${k}"></i></div><b data-val="${k}">–</b></div>`).join('') + '</div>');
  }
  if (c['blocks.pos']) parts.push('<div class="dpos" data-pos>P–</div>');
  parts.push('</div>');
  if (c['blocks.foot']) parts.push('<div class="bar foot hfbar" data-foot></div>');
  root.innerHTML = parts.join('');
  refs = {
    ring: root.querySelector('[data-ring]'), tbi: root.querySelector('[data-tbi]'), thr: root.querySelector('[data-thr]'), brk: root.querySelector('[data-brk]'), gear: root.querySelector('[data-gear]'),
    dots: root.querySelector('[data-dots]'), speed: root.querySelector('[data-speed]'), rpm: root.querySelector('[data-rpm]'),
    unit: root.querySelector('[data-unit]'), graph: root.querySelector('[data-graph]'), pos: root.querySelector('[data-pos]'),
    foot: root.querySelector('[data-foot]'), cols: Object.fromEntries([...root.querySelectorAll('[data-col]')].map((e) => [e.dataset.col, e])),
    bars: Object.fromEntries([...root.querySelectorAll('[data-bar]')].map((e) => [e.dataset.bar, e])),
    vals: Object.fromEntries([...root.querySelectorAll('[data-val]')].map((e) => [e.dataset.val, e])),
  };
  if(refs.dots)refs.dots.style.setProperty('--combined-count',String(refs.dots.children.length));
  fitScale();
}

// ---------- обороты → лампы ----------
// Как convertRpmToLed у RaceLab: три зоны (зелёная, оранжевая, красная) по N ламп; лампа горит, когда
// (обороты − начало зоны) / длина зоны больше её номера / N. Границы зон берём у машины или по своим процентам.
function limits(m) {
  const sl = m.sl || {};
  const red = Number.isFinite(sl.redline)&&sl.redline>0?sl.redline:Number.isFinite(sl.last)&&sl.last>0?sl.last:null;
  if (cfg['dots.source'] === 'custom' || !(sl.first>0&&sl.shift>sl.first&&sl.last>sl.shift)) {
    if(red==null)return null;
    const lo = red * cfg['dots.from'] / 100, hi = red * cfg['dots.to'] / 100, step = (hi - lo) / 3;
    return { green: lo, orange: lo + step, red: lo + 2 * step, max: hi, blink: hi };
  }
  return { green: sl.first, orange: (sl.first + sl.shift) / 2, red: sl.shift, max: sl.last, blink: sl.blink || sl.last };
}
function ledStates(m, n) {
  const out = [];
  if (cfg['dots.pit'] && m.pitLimiter) return Array(n).fill(5);
  const L = limits(m), per = n / 3, rpm = m.rpm;
  if(!L||!Number.isFinite(rpm))return Array(n).fill(0);
  for (const [from, to, color] of [[L.green, L.orange, 1], [L.orange, L.red, 2], [L.red, L.max, 4]]) {
    for (let i = 0; i < per; i++) out.push(rpm >= to ? color : (rpm - from) / Math.max(to - from, 1) > i / per ? color : 0);
  }
  return out;
}

// ---------- обновление по данным ----------
const samples = [];
let lastGear = null;
const absHeld = absLatch();

function render(animate=false) {
  const m = model;
  if (!m) { if(refs.foot)renderBar(refs.foot,hf.ids('footer'),null);root.classList.add('hidden');return; }
  root.classList.remove('hidden');
  if (refs.gear) {
    const g = m.gear;
    refs.gear.textContent = g == null ? '–' : g < 0 ? 'R' : g === 0 ? 'N' : g;
    refs.gear.classList.toggle('neutral', g === 0);
    if (g !== lastGear) {                       // смена передачи: перезапускаем анимации (у RaceLab это remount по key)
      lastGear = g;
      for (const el of [refs.tbi, refs.gear]) { if (!el) continue; const base = el === refs.tbi ? 'tbi' : 'gear'; el.className = base + (el === refs.gear && g === 0 ? ' neutral' : ''); if(animate)void el.offsetWidth; }
      if (refs.tbi && g >= 1 && g <= 6) refs.tbi.classList.add(`g${g}`);
    }
    if(refs.tbi&&g>=1&&g<=6)refs.tbi.classList.add(`g${g}`);
  }
  if (arcGeom && refs.thr) {
    const { C2, thr, brk } = arcGeom;
    for (const [el, g, key] of [[refs.thr, thr, 'throttle'], [refs.brk, brk, 'brake']]) {
      if (!el) continue;
      const v = pedalValue(m[key]);
      el.style.visibility = v == null ? 'hidden' : '';
      if (v != null) el.style.strokeDashoffset = `${(1 - v * g.ratio) * C2}px`;
    }
  }
  if (refs.dots) {
    const n = refs.dots.children.length, st = ledStates(m, n);
    [...refs.dots.children].forEach((d, i) => { d.classList.toggle('on', !!st[i]); if (st[i]) d.style.setProperty('--c', LED[st[i]]); });
    refs.dots.classList.toggle('blink', !!(cfg['dots.blink']&&Number.isFinite(m.rpm)&&limits(m)&&m.rpm>=limits(m).blink));
  }
  if (refs.speed) {
    const mph = cfg.speedUnit === 'mph' || (cfg.speedUnit === 'auto' && m.imperial);
    refs.speed.textContent = m.speed == null ? '–' : Math.round(m.speed * (mph ? 2.237 : 3.6));
    if (refs.unit) refs.unit.textContent = mph ? 'MPH' : 'KPH';
  }
  if (refs.rpm) refs.rpm.textContent = m.rpm == null ? '–' : cfg.rpmK ? (m.rpm / 1000).toFixed(1) : Math.round(m.rpm);
  if(refs.pos){const p=fieldHf?fieldHf.info()?.classPos:m.classPos;refs.pos.textContent=p?`P${p}`:'P–';}
  for (const k of ['clutch', 'brake', 'throttle']) {
    const v = pedalValue(m[k]);
    if (refs.cols[k]) {
      refs.cols[k].style.opacity = v == null ? '0.45' : '';
      refs.cols[k].title = v == null ? 'Нет данных' : '';
    }
    if (refs.bars[k]) {
      refs.bars[k].style.visibility = v == null ? 'hidden' : '';
      if (v != null) refs.bars[k].style.transform = `scaleY(${v.toFixed(3)})`;
    }
    if (refs.vals[k]) refs.vals[k].textContent = v == null ? '–' : Math.round(v * 100);
  }
  paintAbs();
  if (refs.foot) { renderBar(refs.foot,hf.ids('footer'),fieldHf?fieldHf.info():m.info); fitBar(refs.foot); }

}

// ---------- график: перерисовка по таймеру (rAF засыпает, когда окно закрыто игрой) ----------
const lines = () => [['throttle', cssVar('--d-thr', '#2ee34a')], ['brake', cssVar('--d-brk', '#ff3b30')], ['clutch', cssVar('--d-clu', '#f5c342')], ['steer', cssVar('--accent', '#4da3ff')]];
function drawGraph() {
  const cv = refs.graph;
  if (!cv || !root.isConnected) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (!w || !h) return;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const c = cv.getContext('2d');
  c.clearRect(0, 0, w, h);
  const span = cfg['graph.seconds'] * 1000, now = performance.now();
  while (samples.length && now - samples[0].t > span + 500) samples.shift();
  if (cfg['graph.grid']) {
    c.strokeStyle = 'rgba(255,255,255,0.1)'; c.lineWidth = Math.max(1, dpr);
    for (let k = 1; k < 4; k++) { c.beginPath(); c.moveTo(0, h * k / 4); c.lineTo(w, h * k / 4); c.stroke(); }
  }
  const pad = 4 * dpr, thick = cfg['graph.thick'] * dpr;
  for (const [key, col] of lines()) {
    if (!cfg[`graph.${key}`] || samples.length < 2) continue;
    const val = (s) => key === 'steer' ? clamp(0.5 + s.steer / 2 / Math.PI / 1.5, 0, 1) : s[key];
    const pts = samples.map((s) => Number.isFinite(s[key])
      ? [w - ((now - s.t) / span) * w, h - pad - val(s) * (h - 2 * pad)] : null);
    // Разрывы телеметрии остаются разрывами: не соединяем соседние точки через неизвестное значение.
    let segment = [];
    const drawSegment = () => {
      if (segment.length >= 2) {
        if (cfg['graph.fill'] && key !== 'steer') {
          c.beginPath(); c.moveTo(segment[0][0], h); segment.forEach(([x, y]) => c.lineTo(x, y)); c.lineTo(segment[segment.length - 1][0], h); c.closePath();
          c.fillStyle = col + '30'; c.fill();
        }
        c.beginPath(); c.strokeStyle = col; c.lineWidth = thick; c.lineJoin = 'round'; c.lineCap = 'round';
        segment.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        c.stroke();
      }
      segment = [];
    };
    for (const point of pts) { if (point) segment.push(point); else drawSegment(); }
    drawSegment();
    if (key === 'brake' && cfg['graph.abs']) {   // ABS: белые штрихи только между известными точками тормоза
      c.strokeStyle = '#fff'; c.lineWidth = thick;
      for (let i = 1; i < samples.length; i++) if (pts[i - 1] && pts[i] && samples[i].abs && samples[i].brake > 0.05) { c.beginPath(); c.moveTo(pts[i - 1][0], pts[i - 1][1]); c.lineTo(pts[i][0], pts[i][1]); c.stroke(); }
    }
  }
}
setInterval(drawGraph, 33);

// ---------- масштаб ----------
function fitScale() {
  const W = window.innerWidth, H = window.innerHeight;
  const fixed = getFixedScale();
  const style = document.documentElement.style;
  style.setProperty('--scale', 1);
  // Redesign uses responsive instrument lanes; user-selected fixed scale remains exact.
  if(getDesign()==='redesign'){
    if(fixed!=null){style.setProperty('--scale',fixed.toFixed(4));root.style.setProperty('--hud-dash-font',`${14*fixed}px`);}
    else root.style.removeProperty('--hud-dash-font');
    if(refs.foot)fitBar(refs.foot);
    return;
  }
  root.style.removeProperty('--hud-dash-font');
  const nw = root.offsetWidth, nh = root.offsetHeight;
  // Classic's explicit scale is a preferred maximum, not permission to clip
  // instruments outside their window. A hidden/no-data root is measured when it returns.
  if (!nw || !nh || !(W>0) || !(H>0)) {
    if (fixed != null) style.setProperty('--scale', fixed.toFixed(4));
    return;
  }
  const preferred = fixed ?? 4;
  let k=Math.min(preferred,W/nw,H/nh);
  const applyScale=()=>style.setProperty('--scale',Math.max(.0001,k).toFixed(4));
  applyScale();
  // Intrinsic em sizes scale linearly except fixed borders and subpixel rounding.
  // Validate actual rendered bounds and only reduce further where needed.
  for(let i=0;i<3;i++){
    const r=root.getBoundingClientRect();
    if(!(r.width>0&&r.height>0)||r.right<=W+.25&&r.bottom<=H+.25)break;
    const availableW=Math.max(0,W-r.left),availableH=Math.max(0,H-r.top);
    const fit=Math.min(availableW/r.width,availableH/r.height);
    if(!(fit>0&&fit<1))break;
    k=Math.max(.0001,Math.floor(k*fit*10000)/10000);
    applyScale();
  }
  if(refs.foot)fitBar(refs.foot);
}

onDashChange((obj) => { cfg = { ...DEFAULTS, ...obj }; build(); if (model) { render(); if(getDesign()==='classic')fitScale(); } });
onScaleChange(fitScale);
// Refit/repaint the current canvas without re-ingesting a sample, resetting gear, or recreating a ring.
onDesignChange(()=>{fitScale();drawGraph();});
window.addEventListener('resize', fitScale);
let first=true;
function paintAbs(){refs.cols.brake?.classList.toggle('abs',!!(cfg['graph.abs']&&absHeld.isOn()));}
const receiver=timingReceiver((m,f)=>{
  model=m;
  if(!m){samples.length=0;lastGear=null;absHeld.clear();render();return;}
  absHeld.ingest(m,f.observedAt);
  samples.push({t:f.observedAt,throttle:pedalValue(m.throttle),brake:pedalValue(m.brake),clutch:pedalValue(m.clutch),steer:Number.isFinite(m.steer)?m.steer:null,abs:m.abs===true});
  if(samples.length>4096)samples.splice(0,samples.length-4096);
  const needFit=first||getDesign()==='classic'&&root.classList.contains('hidden');
  render(true);if(needFit){first=false;fitScale();}
});
connect('dash',msg=>{if(!fieldHf)fieldHf=createFieldHf(()=>{if(model){render();fitScale();}});fieldHf.push(msg);receiver.push(msg);});
setInterval(()=>{receiver.expire();fieldHf?.expire();paintAbs();},50);
build();render();
