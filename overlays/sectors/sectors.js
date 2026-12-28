import { getDesign, onDesignChange, connect, setupPage, onSectorsChange } from '/common/overlay.js';
import { formatDelta } from '/common/delta.js';
import { timingReceiver } from '/common/timing-freshness.js';

setupPage();
const rootEl = document.getElementById('root');
const track = document.getElementById('track');

// по умолчанию совпадает со схемой в src/main/layouts.js (SECTORS_SCHEMA)
const DEFAULTS = { max: 5, ref: 'best', decimals: 3, labels: true, fill: true, underline: true, slide: true };
let cfg = { ...DEFAULTS };
let model = null;
let cells = [];
let built = 0;
let winStart=0,preferredStart=0; // logical vs responsive visible window
let lastIdx=-1,lastLap=null;

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

// ---------- ячейки ----------
function build(n) {
  track.textContent = '';
  cells = [];
  for (let i = 0; i < n; i++) {
    const el = document.createElement('div');
    el.className = 'sec wait';
    el.innerHTML = `<i class="fill"></i><span class="lbl">S${i + 1}</span><b class="val">–</b><i class="line"></i>`;
    track.appendChild(el);
    cells.push({ el, lbl: el.querySelector('.lbl'), val: el.querySelector('.val'), fill: el.querySelector('.fill') });
  }
  built = n;
  lastIdx=-1;lastLap=null;winStart=0;preferredStart=0;
}

const fmtTime = (t) => Number.isFinite(t) && t >= 0 ? t.toFixed(cfg.decimals) : '–';

// cfg.max is a preferred cap, not a reason to clip numeric values at a
// narrow legal viewport. Keep logical paging independent of responsive paging.
const MIN_FS=6, PAD=3;
const widths=new Map();
let visibleCount=0,cellWidth=0,lastScale=null;
function placeWindow(n,M,idx,start){
  if(n<=M)return 0;
  let s=clamp(start,0,n-M);
  if(idx<s)s=idx;
  else if(idx>=s+M)s=idx-(M>1?1:0);
  return clamp(s,0,n-M);
}
function setFs(fs){
  const scale=(fs/14).toFixed(4);
  const style=document.documentElement.style;
  if(scale!==lastScale||(style.getPropertyValue&&style.getPropertyValue('--scale')!==scale)){lastScale=scale;style.setProperty('--scale',scale);}
}
function textInk(el,fs,ratio=1.1){
  if(el.getBoundingClientRect){
    const box=el.getBoundingClientRect().width;
    let ink=0;
    if(document.createRange){const range=document.createRange();range.selectNodeContents(el);ink=range.getBoundingClientRect().width;}
    if(Math.max(box,ink)>0)return Math.max(box,ink);
  }
  // VM fixtures/nonvisual document fallback: conservative character estimate.
  return Math.max(1,el.textContent.length)*fs*ratio*.72;
}
const digitShape=s=>s.replace(/\d/g,'8');
function metricKey(c){
  return [digitShape(c.val.textContent),cfg.labels?digitShape(c.lbl.textContent):'',cfg.labels&&c.el.className.includes('dirty')?'!':''].join('|');
}
function measureNow(c,fs){
  return Math.max(textInk(c.val,fs),cfg.labels?textInk(c.lbl,fs,.65):0);
}
function layout(){
  if(!model||!model.active||!built)return;
  const W=window.innerWidth,H=window.innerHeight,n=built,idx=clamp(model.idx,0,n-1);
  if(!(W>0&&H>0))return;
  const cap=clamp(Math.min(Math.floor(Number(cfg.max)||1),n),1,5);
  const options=[];
  for(let M=cap;M>=1;M--){
    const start=placeWindow(n,M,idx,preferredStart);
    options.push({M,start,cellW:W/M,list:cells.slice(start,start+M)});
  }
  const candidates=new Set(options.flatMap(o=>o.list));
  const missing=[...candidates].filter(c=>!widths.has(metricKey(c)));
  // Measure actual non-wrapping text at the minimum font. A string's glyph
  // width (including ≈, signs, suffix and quality marks), not just length,
  // determines whether this number of cells can fit.
  if(widths.size>256)widths.clear();
  if(missing.length||[...candidates].some(c=>!widths.has(metricKey(c)))){
    setFs(MIN_FS);
    for(const c of candidates)if(!widths.has(metricKey(c)))widths.set(metricKey(c),measureNow(c,MIN_FS));
  }
  let chosen=null;
  for(const opt of options){
    const maxW=Math.max(1,...opt.list.map(c=>widths.get(metricKey(c))||1));
    if(opt.M>1&&maxW+PAD>opt.cellW)continue;
    const available=Math.max(1,opt.cellW-PAD);
    let fs=Math.min(80,Math.max(MIN_FS,H/3.1),MIN_FS*available/maxW);
    // Keep at least one complete numeric atom even outside supported dimensions.
    fs=opt.M===1?Math.max(1,fs):Math.max(MIN_FS,fs);
    setFs(fs);
    const width=opt.cellW+'px';cells.forEach(c=>{if(c.el.style.width!==width)c.el.style.width=width;});
    // Font fallback/hinting can differ slightly from a cached digit shape.
    // Verify actual rendered glyph widths and shrink or page rather than clip.
    let actual=Math.max(1,...opt.list.map(c=>measureNow(c,fs)));
    if(actual+PAD>opt.cellW){
      const adjusted=fs*available/actual;
      if(adjusted<MIN_FS&&opt.M>1)continue;
      fs=Math.max(opt.M===1?1:MIN_FS,Math.min(fs,adjusted));
      setFs(fs);
      actual=Math.max(1,...opt.list.map(c=>measureNow(c,fs)));
      if(actual+1>opt.cellW&&opt.M>1)continue;
      if(actual+1>opt.cellW&&opt.M===1)setFs(Math.max(1,fs*(opt.cellW-1)/actual));
    }
    chosen=opt;break;
  }
  if(!chosen)return;
  const geometryChanged=chosen.M!==visibleCount||Math.abs(chosen.cellW-cellWidth)>.01;
  // Resizing / repaging is immediate; natural sector progression at stable
  // geometry retains the chosen slide animation.
  track.classList.toggle('slide',!!cfg.slide&&!geometryChanged);
  visibleCount=chosen.M;cellWidth=chosen.cellW;winStart=chosen.start;
  if(getDesign()==='redesign')rootEl.dataset.sizeLimited=String(chosen.M<cap);else delete rootEl.dataset.sizeLimited;
  rootEl.dataset.visibleCount=String(visibleCount);rootEl.dataset.windowStart=String(winStart);
  const transform='translateX('+(-winStart*cellWidth)+'px)';if(track.style.transform!==transform)track.style.transform=transform;
}

function render() {
  const m = model;
  if (!m || !m.active || m.stale || m.available===false || !Number.isInteger(m.sectors)||m.sectors<1||m.idx<0||m.idx>=m.sectors) { rootEl.classList.add('hidden'); return; }
  rootEl.classList.remove('hidden');
  if (built !== m.sectors) build(m.sectors);
  const M=clamp(Math.min(Math.floor(Number(cfg.max)||1),m.sectors),1,5);
  if(m.idx<lastIdx||(lastLap!=null&&m.lap!=null&&m.lap!==lastLap))preferredStart=0;
  preferredStart=placeWindow(m.sectors,M,m.idx,preferredStart);
  lastIdx=m.idx;lastLap=m.lap??null;

  const r = m.refs?.[cfg.ref] ?? m.refs?.best;
  cells.forEach((c, i) => {
    const done = i < m.idx, live = i === m.idx;
    c.lbl.style.display = cfg.labels ? '' : 'none';
    let d=null,t=null,stale=false,dirty=false,estimated=false,unknown=false;
    if(done){d=r?.values?.[i]??null;t=m.times?.[i]??null;dirty=m.quality?.[i]==='dirty';unknown=m.quality?.[i]==='unknown';estimated=!!m.estimated?.[i];}
    else if(live){d=r?.live??null;t=m.sectorTime??null;dirty=m.quality?.[i]==='dirty';unknown=m.quality?.[i]==='unknown';estimated=!!m.sectorTimeEstimated;}
    else if(m.grace){d=r?.prev?.[i]??null;t=m.prevTimes?.[i]??null;stale=d!=null||t!=null;dirty=m.prevQuality?.[i]==='dirty';unknown=m.prevQuality?.[i]==='unknown';estimated=!!m.prevEstimated?.[i];}
    const hasDelta = Number.isFinite(d), hasTime = Number.isFinite(t) && t >= 0;
    const delta = formatDelta(d, cfg.decimals);
    // Delta and raw elapsed are different values. Local/SDK comparisons are
    // approximate; an elapsed estimate is marked only if a boundary was interpolated.
    const kind=hasDelta?'delta':hasTime?'elapsed':'unknown';
    const value=hasDelta?('≈'+(delta.tone?delta.text:'Δ'+delta.text)):hasTime?((estimated?'≈':'')+fmtTime(t)+'s'):'–';
    c.val.textContent=(stale&&!cfg.labels?'↺':'')+value+(unknown&&!cfg.labels?'?':'');
    c.val.dataset.kind=kind;
    c.lbl.textContent='S'+(i+1)+(stale?' ↺':'')+(unknown?' ?':'');
    c.el.title=[stale?'Предыдущий круг':live?'Текущий сектор':'Завершённый сектор',hasDelta?'приблизительная дельта к эталону':hasTime?(estimated?'измеренное время с интерполяцией':'измеренное время сектора'):'нет данных',dirty?'выезд, инцидент или питлейн':unknown?'чистота не подтверждена':''].filter(Boolean).join(' · ');
    c.val.setAttribute('aria-label',c.el.title+' '+value);
    c.el.className = 'sec' + (live ? ' live' : done ? ' done' : ' wait')
      + (hasDelta ? (delta.tone ? ' ' + delta.tone : ' time') : hasTime ? ' time' : '')
      + (stale ? ' stale' : '') + (dirty ? ' dirty' : '')
      + (cfg.underline && done ? ' ul' : '');
    c.fill.style.width=cfg.fill&&live&&Number.isFinite(m.fill)?(clamp(m.fill,0,1)*100).toFixed(1)+'%':'0%';
  });
  layout();
}

onSectorsChange((obj) => { cfg = { ...DEFAULTS, ...obj }; if (model) render(); else layout(); });
window.addEventListener('resize', layout);
const fontsChanged=()=>{widths.clear();lastScale=null;if(model)layout();};
onDesignChange(fontsChanged);
document.fonts?.ready.then(fontsChanged);
// An initially hidden overlay may start loading glyph fonts on its first
// data frame, after the initial FontFaceSet.ready promise already resolved.
document.fonts?.addEventListener?.('loadingdone',fontsChanged);
document.fonts?.addEventListener?.('loadingerror',fontsChanged);
const timingInput=timingReceiver(m=>{model=m;render();});
connect('sectors',msg=>timingInput.push(msg));
setInterval(()=>timingInput.expire(),125);
