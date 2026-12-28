import { timingReceiver } from '/common/timing-freshness.js';
import { connect, setupPage, getFlagOpts, onFlagOpts, cssVar, onPalette, getDesign, onDesignChange } from '/common/overlay.js';
import { radarVisibility, normalizeRadarOpts, longitudinalGap, spotterCount } from '/common/radar-visibility.js';

const params=setupPage();
const preview=params.get('radarPreview') === '1';
const box = document.getElementById('box');
const NS = 'http://www.w3.org/2000/svg';
const S = 200;                 // размер холста; центр — (100, 100)
const C = S / 2;
const SIDE_SLOTS = 2;          // до двух машин с каждого борта

const el = (name, attrs = {}, parent) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const mix = (a, b, t) => {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16)), pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((x, i) => Math.round(x + (pb[i] - x) * t)).join(',')})`;
};

// ---------- холст ----------
const svg = el('svg', { viewBox: `0 0 ${S} ${S}` }, box);
const defs = el('defs', {}, svg);
// затухание боковой полосы к краю: маски (чёрное — прозрачно, белое — видно)
for (const side of ['L', 'R']) {
  const g = el('linearGradient', { id: `fade${side}`, x1: side === 'L' ? 0 : 1, y1: 0, x2: side === 'L' ? 1 : 0, y2: 0 }, defs);
  el('stop', { offset: 0, 'stop-color': '#000' }, g);
  el('stop', { offset: 0.85, 'stop-color': '#fff' }, g);
  const m = el('mask', { id: `mask${side}`, maskUnits: 'userSpaceOnUse', x: 0, y: -60, width: S, height: 120 }, defs);
  el('rect', { x: side === 'L' ? 34 : C + 10, y: -60, width: 56, height: 120, fill: `url(#fade${side})` }, m);
}
const blur = el('filter', { id: 'soft', x: '-30%', y: '-30%', width: '160%', height: '160%' }, defs);
el('feGaussianBlur', { stdDeviation: 1.2 }, blur);
el('clipPath', { id: 'clipFront' }, defs).appendChild(el('rect', { x: 0, y: 0, width: S, height: C }));
el('clipPath', { id: 'clipRear' }, defs).appendChild(el('rect', { x: 0, y: C, width: S, height: C }));

// перекрестие
const axes = el('g', { opacity: 0.85, 'data-quiet-native-axes':'true' }, svg);
const vg = el('linearGradient', { id: 'axisV', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
for (const [o, a] of [[0, 0], [0.5, 1], [1, 0]]) el('stop', { offset: o, 'stop-color': '#fff', 'stop-opacity': a }, vg);
const hg = el('linearGradient', { id: 'axisH', x1: 0, y1: 0, x2: 1, y2: 0 }, defs);
for (const [o, a] of [[0, 0], [0.5, 0.7], [1, 0]]) el('stop', { offset: o, 'stop-color': '#fff', 'stop-opacity': a }, hg);
el('rect', { x: C - 0.6, y: 12, width: 1.2, height: S - 24, fill: 'url(#axisV)' }, axes);
el('rect', { x: 14, y: C - 0.5, width: S - 28, height: 1, fill: 'url(#axisH)' }, axes);

// дуги приближения: спереди (clipFront) и сзади (clipRear)
function makeArc(clip) {
  const gr = el('radialGradient', { id: `arcGlow-${clip}` }, defs);
  const stops = [el('stop', { offset: 0.35, 'stop-opacity': 0.95 }, gr), el('stop', { offset: 1, 'stop-opacity': 0 }, gr)];
  const g = el('g', { class: 'arc', opacity: 0, 'clip-path': `url(#${clip})` }, svg);
  const e = el('ellipse', { cx: C, cy: C, rx: 40, ry: 40, fill: `url(#arcGlow-${clip})`, filter: 'url(#soft)' }, g);
  const path=el('path',{class:'quiet-long',d:clip==='clipFront'?'M 78 43 L 100 61 L 122 43':'M 78 157 L 100 139 L 122 157','aria-hidden':'true','data-direction':clip==='clipFront'?'front':'rear'},g);
  return { g, e, stops, path, label: el('text', { class:'quiet-native-distance',x: C, y: C, 'font-size': 11, opacity: 0 }, svg) };
}
const front = makeArc('clipFront'), rear = makeArc('clipRear');

// Redesign uses fixed, qualitative symbols of the native count, never measured location or class.
function quietCar(parent,x,y,extra){
  const group=el('g',{class:'quiet-car '+extra,transform:`translate(${x} ${y})`,'aria-hidden':'true'},parent);
  const body=el('path',{class:'quiet-car-body',d:'M -7 -19 H 7 L 11 -12 V 13 Q 11 19 6 19 H -6 Q -11 19 -11 13 V -12 Z'},group);
  el('path',{class:'quiet-car-window',d:'M -6 -11 H 6 L 7 -3 H -7 Z'},group);
  return {group,body};
}
// боковые машины: слоты слева и справа
function makeSide(side,i) {
  const g = el('g', { class: 'side', opacity: 0 }, svg);
  const rect = el('rect', { x: side === 'L' ? 34 : C + 10, y: -12, width: 56, height: 24, rx: 3, mask: `url(#mask${side})` }, g);
  const core = el('rect', { x: side === 'L' ? C - 21 : C + 10, y: -12, width: 11, height: 24, rx: 3, fill: '#ff2a1f' }, g);
  g.setAttribute('role','img');
  g.setAttribute('aria-hidden','true');g.style.display='none';
  g.setAttribute('aria-label',side === 'L' ? 'Машина слева (споттер)' : 'Машина справа (споттер)');
  const quiet=quietCar(g,side==='L'?(i===0?65:39):(i===0?135:161),C,'quiet-side');
  quiet.group.dataset.side=side==='L'?'left':'right';quiet.group.dataset.slot=String(i);
  return { g, rect, core, side, quiet };
}
const sides = { L: Array.from({ length: SIDE_SLOTS }, (_,i) => makeSide('L',i)), R: Array.from({ length: SIDE_SLOTS }, (_,i) => makeSide('R',i)) };

// своя машина
const me = el('rect', { x: C - 7, y: C - 15, width: 14, height: 30, rx: 3.5, fill: '#fff','data-quiet-own-native':'true' }, svg);
const quietOwn=quietCar(svg,C,C,'quiet-own');
quietOwn.group.setAttribute('transform','translate(100 100) scale(1.07)');quietOwn.body.setAttribute('fill','#fff');
const noDataLabel=el('text',{x:C,y:S-14,'font-size':10,opacity:0,'aria-hidden':'true'},svg);
noDataLabel.textContent='Нет данных';
me.style.filter = 'drop-shadow(0 0 3px rgba(255,255,255,0.6))';
const quietCap=el('text',{class:'quiet-capability',x:C,y:191,opacity:0,'aria-hidden':'true'},svg);
quietCap.textContent='БОРТА Н/Д';

// ---------- обновление ----------
let model=null,visibility=null;

function size() {
  const s = Math.min(window.innerWidth, window.innerHeight);
  svg.setAttribute('width', s); svg.setAttribute('height', s);
}

function clearRivals() {
  for(const list of Object.values(sides)) for(const slot of list) {slot.g.style.display='none';slot.g.setAttribute('aria-hidden','true');slot.g.setAttribute('opacity',0);}
  for(const arc of [front,rear]) {arc.g.style.display='none';arc.label.style.display='none';arc.g.setAttribute('opacity',0);arc.label.setAttribute('opacity',0);arc.label.textContent='';}
}
function render(now = performance.now()) {
  const raw=getFlagOpts(), o=normalizeRadarOpts(raw), redesign=getDesign()==='redesign';
  const forced=preview || !!raw.editing;
  visibility=radarVisibility(visibility,model,o,now,forced);
  box.classList.toggle('radar-visible',visibility.visible);
  box.style.opacity=String(visibility.alpha);
  noDataLabel.setAttribute('opacity',forced && visibility.noData ? 1 : 0);
  const usable=model && model.stale!==true && model.available!==false && Number.isFinite(model.carLength) && model.carLength>0 &&
      Array.isArray(model.left) && Array.isArray(model.right);
  const R=o.range, k=78/(R+4.6);
  const carH=Math.max((usable?model.carLength:4.6)*k,16);
  me.setAttribute('height',carH*1.2); me.setAttribute('y',C-carH*.6);
  box.style.visibility=!usable && !forced ? 'hidden' : 'visible';
  const unavailable=!!(redesign&&usable&&model.spotter!==true&&!visibility.noData);
  quietCap.setAttribute('opacity',unavailable?'1':'0');quietCap.setAttribute('aria-hidden',unavailable?'false':'true');
  quietOwn.body.setAttribute('fill',cssVar('--radar-me','#fff'));
  if (!usable) { clearRivals(); return; }

  // боковые машины
  for (const side of ['L', 'R']) {
    const key=side==='L'?'left':'right', count=spotterCount(model,key);
    const list=Array.from({length:count},(_,i)=>model[key][i] || {d:null,spotterOnly:true});
    sides[side].forEach((slot, i) => {
      const car = list[i];
      if(!car){slot.g.style.display='none';slot.g.setAttribute('aria-hidden','true');slot.g.setAttribute('opacity',0);return;}
      slot.g.style.display='';slot.g.setAttribute('aria-hidden','false');
      // Fixed categorical glyphs. The second marker is a count, not a
      // measured lateral or longitudinal displacement from the first.
      const x=(side==='L'?-1:1)*i*19;
      const col=cssVar('--radar-warn','#ffb020');
      const label=side==='L'?'Машина слева':'Машина справа';
      slot.g.setAttribute('aria-label',label+' (споттер, положение не измерено)'+(count===2?' '+(i+1)+' из 2':''));
      slot.g.style.transform=`translate(${x}px, ${C}px)`;
      slot.rect.setAttribute('height', carH); slot.rect.setAttribute('y', -carH / 2);
      slot.core.setAttribute('height', carH); slot.core.setAttribute('y', -carH / 2);
      slot.rect.style.display=count===2?'none':''; // two distinct count glyphs, never overlapping length bands
      slot.rect.style.fill = col; slot.core.style.fill = col;
      // The accepted F4.1 count is authoritative, but attribution of a class/identity is not.
      // Keep redesign danger ink independent of d, guessed class, and slot matching.
      slot.quiet.body.setAttribute('fill',cssVar('--radar-danger','#ff2a1f'));
      slot.g.setAttribute('opacity', 1);
      // No numeric side labels: the SDK spotter does not measure sideways gaps.
    });
  }

  // дуги спереди и сзади: чем ближе — тем больше и краснее
  for (const [arc, car, dir] of [[front, model.front, -1], [rear, model.rear, 1]]) {
    arc.g.style.display='';arc.label.style.display='';
    const gap=longitudinalGap(car,model.carLength);
    if(gap==null){arc.g.style.display='none';arc.label.style.display='none';arc.label.setAttribute('aria-hidden','true');arc.g.setAttribute('opacity',0);arc.label.setAttribute('opacity',0);arc.label.textContent='';continue;}
    const e = clamp(1 - gap / R, 0, 1);
    const rx = 26 + 62 * e;
    arc.e.setAttribute('rx', rx.toFixed(1)); arc.e.setAttribute('ry', (rx * 0.9).toFixed(1));
    const tint = o.cls&&typeof car.color==='string'&&/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(car.color)?car.color:mix(cssVar('--radar-front', '#ffd000'), cssVar('--radar-danger', '#ff2a1f'), clamp((e - 0.5) * 2.2, 0, 1));
    arc.stops.forEach((st) => st.setAttribute('stop-color', tint));
    arc.g.setAttribute('opacity', (0.25 + 0.75 * e).toFixed(2));
    arc.path.setAttribute('stroke',tint);
    arc.path.style.transform=`scaleX(${(.62+.38*e).toFixed(3)})`;
    arc.g.setAttribute('aria-label',dir<0?'Соперник впереди (продольная близость)':'Соперник сзади (продольная близость)');
    if (o.dist && !redesign) {
      arc.label.textContent = `≈${gap.toFixed(1)} м`;
      arc.label.setAttribute('aria-label', 'Приблизительный продольный зазор между машинами');
      arc.label.setAttribute('y', (C + dir * (rx * 0.9 * 0.92 + 8)).toFixed(1));
      arc.label.setAttribute('aria-hidden','false');arc.label.setAttribute('opacity', 1);
    } else {arc.label.style.display='none';arc.label.setAttribute('aria-hidden','true');arc.label.setAttribute('opacity',0);arc.label.textContent='';}
  }
}

onFlagOpts(() => render());
onDesignChange(()=>render()); // use the same model/visibility history, no new state ingestion
onPalette(()=>{const color=cssVar('--radar-me','#fff');me.style.fill=color;quietOwn.body.setAttribute('fill',color);if(getDesign()==='redesign')render();});
window.addEventListener('resize', size);
const receiver=timingReceiver(m=>{model=m;if(!m)visibility=null;render();},{acceptInactive:true});
connect('radar',receiver.push);
setInterval(()=>{
  const now=performance.now();
  receiver.expire(now);
  if(visibility?.visible && visibility.outsideSince!=null)render(now);
},125);
size(); render();
