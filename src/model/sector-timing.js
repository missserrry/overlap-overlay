// Track split definitions are SDK data, never inferred equal thirds.
const MAX_SECTORS = 64;
const JITTER = 0.0001;
const EPS = 1e-10;
const validPct = p => Number.isFinite(p) && p >= 0 && p <= 1;
const lapNumber = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

function sectorBounds(info) {
  if (!Array.isArray(info) || !info.length || info.length > MAX_SECTORS) return null;
  if (info.some(s => !s || !Number.isFinite(s.SectorStartPct) || s.SectorStartPct < 0 || s.SectorStartPct >= 1)) return null;
  const sorted = info.slice().sort((a,b) => a.SectorStartPct - b.SectorStartPct);
  const starts = sorted.map(s => s.SectorStartPct);
  if (starts[0] !== 0 || starts.some((p,i) => i>0 && p-starts[i-1]<=EPS)) return null;
  if (sorted.some(s => s.SectorNum != null)) {
    const n0=sorted[0].SectorNum;
    if (![0,1].includes(n0) || sorted.some((s,i)=>s.SectorNum!==n0+i)) return null;
  }
  return starts;
}
const indexOf = (p, starts) => starts.reduce((idx,x,i)=>x<=p?i:idx,0);
// p in accepted progress is a high-water mark within the current lap.
// Small backward noise never re-opens a boundary; larger reverse/seek breaks continuity.
function advance(prev, p, t, length, maxGap = 1) {
  if (!prev || !validPct(p) || !Number.isFinite(t)) return {kind:'break',reason:'invalid-frame'};
  const dt=t-prev.t, raw=p-prev.p;
  if (dt===0) return {kind:'duplicate',dt,step:0};
  if (dt<0 || dt>maxGap) return {kind:'break',reason:dt<0?'time-rewind':'telemetry-gap',dt};
  const wrap=raw<-.5 && prev.p>.8 && p<.2;
  let step=wrap?raw+1:raw;
  // A tiny backwards crossing of S/F is also jitter, not a second lap.
  if (!wrap && raw>.5) step=raw-1;
  const maxStep=length>0?Math.min(.1,(150*dt+2)/length):Math.min(.1,dt*.12+.0001);
  if (step < -JITTER || step>maxStep) return {kind:'break',reason:'progress-jump',dt,step,maxStep,wrap};
  if (step<0 || !wrap && raw>.5) return {kind:'forward',p:prev.p,end:prev.p,step:0,dt,wrap:false,jitter:true,maxStep};
  return {kind:'forward',p,step,end:wrap?p+1:Math.max(p,prev.p),dt,wrap,maxStep};
}
// Ordered in physical travel order, including S/F then any tiny new-lap sectors.
// A finish is emitted only on a real wrap (p=1 may be a held old-lap endpoint).
function crossings(prev, a, starts) {
  if (a.kind!=='forward') return [];
  const out=[];
  const span=a.end-prev.p;
  const add=(p,idx,line)=>{if((p>prev.p || line&&a.wrap&&p===prev.p)&&p<=a.end){
    const f=span>EPS?(p-prev.p)/span:0;
    out.push({p,time:prev.t+f*a.dt,f,idx,line});
  }};
  for(let i=1;i<starts.length;i++) add(starts[i],i,false);
  if(a.wrap){add(1,0,true);for(let i=1;i<starts.length;i++)add(1+starts[i],i,false);}
  return out;
}
module.exports={sectorBounds,indexOf,advance,crossings,validPct,lapNumber,MAX_SECTORS};
