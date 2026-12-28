// Режим «Тренировка»: эталонный круг (из файла телеметрии) и сравнение с ним по дистанции круга.
//   buildReference(lap)    — круг окна «Телеметрия» → эталон: ряды на сетке 1 м и зоны торможения;
//   nextZones(ref, dist)   — ближайшие зоны торможения впереди (для подсказки «через 3-2-1»);
//   compareLap(ref, lap)   — как пилот проехал те же зоны: раньше/позже, скорость входа и минимум.
// Ничего не знает про игру и окна: на входе ряды (dist м, speed м/с, brk/thr 0..1, steer град.), на выходе числа.

const STEP = 1;              // м между точками эталона
const BRAKE_ON = 0.12;       // с этого нажатия считаем, что пилот тормозит
const BRAKE_OFF = 0.05;      // ниже этого — отпустил
const MIN_PEAK = 0.35;       // слабее — не торможение, а подтормаживание
const MIN_LEN = 15;          // короче (м) — случайное касание
const MERGE_GAP = 25;        // зоны ближе (м) — одна (тормоз-отпустил-тормоз в одном повороте)
const LOOKBACK = 120;        // насколько раньше эталонной точки ищем начало торможения пилота (м)

const KEYS = ['speed','brk','thr','steer'];
const MAX_FILL = 60, MAX_GAP_S=1.5;
const AFTER = 40, AMBIGUITY_M = 8, MAX_ALIGNMENT_CELLS = 250000;
const norm = v=>String(v ?? '').trim().toLowerCase();
function makeGrid(n) {
  const out={step:STEP,n};
  // Invalid distance ranges may not be repaired by later samples from another pass.
  Object.defineProperty(out,'blocked',{value:new Uint8Array(n)});
  for(const key of KEYS)out[key]=new Float32Array(n).fill(NaN);
  return out;
}
function identity(meta={}) {
  const source=norm(meta.source), trackId=norm(meta.trackId), trackConfig=norm(meta.trackConfig), carId=norm(meta.carId);
  const knownRoute=source==='iracing'||source==='demo'?!!trackId:
    source==='lmu'&&trackId.split('|').length===2&&trackId.split('|').every(Boolean);
  return {source,trackId,trackConfig,carId,known:!!(knownRoute&&carId)};
}
function referenceCompatibility(race,ref) {
  const r=ref?.identity, live=race?.trackIdentity;
  if(!r?.known||!live?.known||!norm(race.ref?.carId))return 'identity';
  if(norm(live.source)!==r.source)return 'source';
  if(norm(live.trackId)!==r.trackId||norm(live.trackConfig)!==r.trackConfig)return 'track';
  if(norm(race.ref.carId)!==r.carId)return 'car';
  return null;
}
function validCell(r,k) {
  return !r.blocked?.[k]&&Number.isFinite(r.speed?.[k])&&r.speed[k]>=0&&
    Number.isFinite(r.brk?.[k])&&r.brk[k]>=0&&r.brk[k]<=1;
}
function covered(r,a,b,keys=['speed','brk']) {
  for(let k=a;k<=b;k++){
    if(r.blocked?.[k])return false;
    for(const key of keys)if(!Number.isFinite(r[key]?.[k])||
      key==='brk'&&(r[key][k]<0||r[key][k]>1)||key==='speed'&&r[key][k]<0)return false;
  }
  return true;
}
function blockRange(r,a,b) {
  for(let k=Math.max(0,Math.floor(a/STEP));k<=Math.min(r.n-1,Math.ceil(b/STEP));k++){
    r.blocked[k]=1;
    for(const key of KEYS)r[key][k]=NaN;
  }
}
function writeCell(r,k,vals) {
  if(k<0||k>=r.n||r.blocked?.[k])return;
  for(const key of KEYS)r[key][k]=Number.isFinite(vals[key])?vals[key]:NaN;
}

// Keep unknown metres as NaN. Interpolate only between actual finite,
// forward, adjacent samples with bounded distance and time. No extrapolation.
function resample(lap,length) {
  const dist=lap.dist, n=Math.min(lap.n ?? dist?.length ?? 0,dist?.length ?? 0);
  const N=Math.floor(length/STEP);
  if(!Number.isFinite(length)||N<2||N>100000||n<2)throw new Error('Invalid training lap distance');
  const out=makeGrid(N);
  const validD=d=>Number.isFinite(d)&&d>=0&&d<=length+STEP;
  let previous=null,breakNext=false;
  for(let i=0;i<n;i++){
    const d=dist[i],t=lap.t?.[i];
    if(!validD(d)||lap.t&&!Number.isFinite(t)){previous=null;breakNext=true;continue;}
    const vals=Object.fromEntries(KEYS.map(key=>[key,lap[key]?.[i]]));
    const k=Math.round(d/STEP);
    if(breakNext){blockRange(out,d,d);breakNext=false;}
    if(previous){
      const step=d-previous.d,dt=lap.t?t-previous.t:null;
      const speeds=Number.isFinite(previous.vals.speed)&&previous.vals.speed>=0&&Number.isFinite(vals.speed)&&vals.speed>=0;
      const speedBound=lap.t&&speeds&&dt>0?Math.max(previous.vals.speed,vals.speed)*dt+20*dt*dt+2:Infinity;
      if(step<-.5){
        // A reversed/repeated stretch is not the same observed lap trajectory.
        blockRange(out,d,previous.d);previous=null;
      }else if(step<0){
        continue; // tiny distance noise: never overwrite the high-water pass
      }else if(step>MAX_FILL||lap.t&&(!(dt>0&&dt<=MAX_GAP_S)||step>Math.min(150*dt+2,speedBound))){
        blockRange(out,previous.d+STEP,d);previous=null;
      }else if(step>0){
        for(let j=Math.max(0,Math.ceil(previous.d/STEP));j<=Math.min(N-1,Math.floor(d/STEP));j++){
          const f=(j*STEP-previous.d)/step;
          const values={};
          for(const key of KEYS){
            const a=previous.vals[key],b=vals[key];
            values[key]=Number.isFinite(a)&&Number.isFinite(b)?a+(b-a)*f:NaN;
          }
          writeCell(out,j,values);
        }
      }
    }
    writeCell(out,k,vals);
    previous={d,t,vals};
  }
  return out;
}

// A brake action is one observed onset/release, including pulses separated by
// at most MERGE_GAP metres. Reference-only peak/length filters are applied later.
// An incomplete action is kept as uncertainty, never mistaken for no braking.
function brakeEvents(r,through=r.n-1) {
  through=Math.min(r.n-1,Math.max(-1,Math.floor(through)));
  const raw=[];
  let active=null,armed=false;
  const close=(b,releaseKnown,boundary)=>{
    if(active)raw.push({...active,b:Math.max(active.a,b),releaseKnown,boundary});
    active=null;
  };
  for(let k=0;k<=through;k++){
    if(!validCell(r,k)){close(k-1,false,'gap');armed=false;continue;}
    const v=r.brk[k];
    if(active){
      if(v<BRAKE_OFF){close(k,true,null);armed=true;}
      else active.peak=Math.max(active.peak,v);
    }else if(v>=BRAKE_ON){
      active={a:k,peak:v,onsetKnown:armed};
      armed=false;
    }else armed=true;
  }
  close(through,false,'prefix');
  const merged=[];
  for(const z of raw){
    const last=merged.at(-1);
    if(last&&last.releaseKnown&&z.onsetKnown&&z.a-last.b<=MERGE_GAP&&covered(r,last.b,z.a)){
      last.b=z.b;last.peak=Math.max(last.peak,z.peak);
      last.releaseKnown=z.releaseKnown;last.boundary=z.boundary;
    }else merged.push({...z});
  }
  for(let i=0;i<merged.length;i++){
    const e=merged[i],next=merged[i+1];
    // Measure the speed minimum of this action only. The following action's
    // entry/minimum never belongs to the preceding brake event.
    const end=Math.min(r.n-1,e.b+AFTER,next?next.a-1:Infinity);
    e.pending=e.boundary==='prefix'&&through<r.n-1||
      e.releaseKnown&&end>through;
    if(!e.onsetKnown||!e.releaseKnown||end>through||!covered(r,Math.max(0,e.a-1),end))continue;
    let minV=Infinity,minAt=e.a;
    for(let k=e.a;k<=end;k++)if(r.speed[k]<minV){minV=r.speed[k];minAt=k;}
    e.metrics={start:e.a*STEP,end:e.b*STEP,peak:e.peak,entrySpeed:r.speed[e.a],minSpeed:minV,minAt:minAt*STEP};
  }
  return merged;
}
function brakeZones(r) {
  return brakeEvents(r).filter(e=>e.metrics&&e.peak>=MIN_PEAK&&e.b-e.a>=MIN_LEN)
    .map((e,i)=>({id:i+1,...e.metrics}));
}

function buildReference(lap,trackLength) {
  let length=trackLength||lap.meta?.trackLength;
  if(!Number.isFinite(length)||length<=0){length=0;for(const d of lap.dist||[])if(Number.isFinite(d))length=Math.max(length,d);}
  const r=resample(lap,length),meta=lap.meta||{};
  return {length,...r,zones:brakeZones(r),time:lap.lap?.time??null,car:meta.car||'',track:meta.track||'',identity:identity(meta)};
}

// Подсказка во время езды: ближайшие зоны впереди с расстоянием до начала торможения (м). Круг замкнут:
// после финиша ищем зоны с начала трассы.
function nextZones(ref, dist, count = 1) {
  const out = [];
  const L = ref.length;
  for (const z of ref.zones) {
    let ahead = z.start - dist;
    if (ahead < -20) ahead += L;      // уже проехали (с запасом: торможение идёт), значит следующая — на новом круге
    out.push({ ...z, ahead });
  }
  return out.filter((z) => z.ahead >= -20).sort((a, b) => a.ahead - b.ahead).slice(0, count);
}

// Значение эталона в точке дистанции
function at(ref, key, dist) {
  const k = Math.min(ref.n - 1, Math.max(0, Math.round(dist / ref.step)));
  return ref[key][k];
}

// Как пилот проехал одну зону эталона; mine — ряды на сетке 1 м (resample или записанные вживую).
// Начало его торможения ищем в окне от «эталон − LOOKBACK» до конца эталонной зоны.
// Compare connected search windows together so one witnessed action cannot
// be reused by its neighbour. Candidate onsets follow the original search
// interval (up to 120m early, at most the end of the reference action).
function comparisonGroups(ref) {
  const groups=[];
  for(const z of ref.zones){
    const from=Math.max(0,Math.floor((z.start-LOOKBACK)/STEP));
    const to=Math.min(ref.n-1,Math.floor(z.end/STEP));
    const item={z,from,to};
    const last=groups.at(-1);
    if(last&&from<=last.to){last.items.push(item);last.to=Math.max(last.to,to);}
    else groups.push({items:[item],from,to});
  }
  for(const g of groups)g.readyAt=Math.min(ref.n-1,g.to+AFTER);
  return groups;
}
const allowed=(item,e)=>e.onsetKnown&&e.a>=item.from&&e.a<=item.to;
const overlaps=(z,e)=>e.a*STEP<z.end&&e.b*STEP>z.start;
const unknown=(z,reason)=>({id:z.id,ref:z,unknown:true,missed:false,reason});

// Minimum-cost order-preserving alignment (skip reference / skip actual / match).
// Compare the cost of each possible assignment with the global optimum; ties
// and close competitors are unknown rather than arbitrary numerical advice.
function alignment(items,events) {
  const n=items.length,m=events.length,w=m+1,size=(n+1)*w;
  if(size>MAX_ALIGNMENT_CELLS)return null;
  let missCost=LOOKBACK+AMBIGUITY_M+1;
  for(const {z} of items)missCost=Math.max(missCost,z.end-z.start+AMBIGUITY_M+1);
  const f=new Float64Array(size).fill(Infinity),b=new Float64Array(size).fill(Infinity);
  const at=(i,j)=>i*w+j;
  const cost=(i,j)=>allowed(items[i],events[j])?Math.abs(items[i].z.start-events[j].a*STEP):Infinity;
  f[0]=0;
  for(let i=0;i<=n;i++)for(let j=0;j<=m;j++){
    const v=f[at(i,j)];
    if(j<m)f[at(i,j+1)]=Math.min(f[at(i,j+1)],v);
    if(i<n)f[at(i+1,j)]=Math.min(f[at(i+1,j)],v+missCost);
    if(i<n&&j<m)f[at(i+1,j+1)]=Math.min(f[at(i+1,j+1)],v+cost(i,j));
  }
  b[at(n,m)]=0;
  for(let i=n;i>=0;i--)for(let j=m;j>=0;j--){
    let v=b[at(i,j)];
    if(j<m)v=Math.min(v,b[at(i,j+1)]);
    if(i<n)v=Math.min(v,missCost+b[at(i+1,j)]);
    if(i<n&&j<m)v=Math.min(v,cost(i,j)+b[at(i+1,j+1)]);
    b[at(i,j)]=v;
  }
  const ceiling=f[at(n,m)]+AMBIGUITY_M,choices=[];
  for(let i=0;i<n;i++){
    let skip=Infinity;const matches=[];
    for(let j=0;j<=m;j++){
      skip=Math.min(skip,f[at(i,j)]+missCost+b[at(i+1,j)]);
      if(j<m&&f[at(i,j)]+cost(i,j)+b[at(i+1,j+1)]<=ceiling)matches.push(events[j]);
    }
    choices.push({miss:skip<=ceiling,matches});
  }
  return choices;
}

// One result set is finalized for a connected component, never recomputed
// independently for later reference zones. A live prefix waits for release,
// merger look-ahead and the actual speed-minimum window. A final incomplete
// lap marks these cases unknown instead of guessing the rest.
function compareGroup(ref,mine,group,{through=mine.n-1,final=true,events=null,used=null}={}) {
  through=Math.min(mine.n-1,Math.floor(through));
  if(through<group.readyAt){
    return final?group.items.map(({z})=>unknown(z,'coverage')):null;
  }
  events=events||brakeEvents(mine,through);
  const possible=events.filter(e=>group.items.some(item=>allowed(item,e)||overlaps(item.z,e)||
    !e.onsetKnown&&e.a<=item.to&&e.b>=item.from));
  if(!final&&possible.some(e=>e.pending))return null;
  const choices=alignment(group.items,possible.filter(e=>!used?.has(e.a)));
  if(!choices)return group.items.map(({z})=>unknown(z,'ambiguous'));
  const multi=new Set(possible.filter(e=>ref.zones.filter(z=>overlaps(z,e)).length>1));
  return group.items.map((item,i)=>{
    const {z,from,to}=item;
    if(!covered(mine,Math.max(0,from-1),Math.min(mine.n-1,to+AFTER)))return unknown(z,'coverage');
    if(possible.some(e=>multi.has(e)&&overlaps(z,e)||!e.onsetKnown&&e.a<=to&&e.b>=from))return unknown(z,'ambiguous');
    const {miss,matches}=choices[i];
    if(matches.length+(miss?1:0)!==1)return unknown(z,'ambiguous');
    if(miss){
      // A continuous or unidentified action at the reference zone is evidence
      // of braking, but not of a separately attributable onset.
      if(possible.some(e=>overlaps(z,e)))return unknown(z,'ambiguous');
      // Measured pedal pressure above release threshold but below the onset
      // threshold is not a proven absence of braking. Ignore already identified
      // actions of neighbouring zones, not unexplained weak applications.
      for(let k=from;k<=to;k++)if(mine.brk[k]>=BRAKE_OFF&&mine.brk[k]<BRAKE_ON&&
        !events.some(e=>e.a<=k&&e.b>=k))return unknown(z,'weak-action');
      return {id:z.id,ref:z,missed:true};
    }
    const e=matches[0],m=e.metrics;
    if(multi.has(e))return unknown(z,'ambiguous');
    if(!m)return unknown(z,'coverage');
    return {id:z.id,ref:z,missed:false,
      start:m.start,startDelta:m.start-z.start,
      entrySpeed:m.entrySpeed,entrySpeedDelta:m.entrySpeed-z.entrySpeed,
      minSpeed:m.minSpeed,minSpeedDelta:m.minSpeed-z.minSpeed,
      peak:m.peak,peakDelta:m.peak-z.peak};
  });
}
// A component may close late when the reference braking zones are close.
// Release an already settled first result early only when all its admissible
// onsets are observed and its sole remaining candidate is strictly preferred
// to every later reference. Reassigning that event to a later reference could
// only increase alignment cost (or replace one miss with another more costly
// match), regardless of any future events. Unknown/competing cases wait.
function earlyResult(ref,mine,group,{through,used,events=null}){
  const item=group.items[0],readyAt=Math.min(mine.n-1,item.to+AFTER);
  if(through<readyAt)return null;
  events=events||brakeEvents(mine,through);
  const candidates=events.filter(e=>allowed(item,e)&&!used?.has(e.a));
  if(candidates.length>1)return null;
  if(candidates.length===1){
    const e=candidates[0],d=Math.abs(e.a*STEP-item.z.start);
    if(group.items.slice(1).some(later=>allowed(later,e)&&Math.abs(e.a*STEP-later.z.start)-d<=AMBIGUITY_M))return null;
  }
  const result=compareGroup(ref,mine,{...group,items:[item],readyAt},{through,final:false,events,used})?.[0];
  return result&&!result.unknown?result:null;
}

function compareZone(ref,mine,z) {
  const group=comparisonGroups(ref).find(g=>g.items.some(i=>i.z.id===z.id));
  return group?compareGroup(ref,mine,group).find(r=>r.id===z.id):unknown(z,'reference');
}
function compareLap(ref, lap) {
  const mine = resample(lap, ref.length),events=brakeEvents(mine);
  return {zones:comparisonGroups(ref).flatMap(group=>compareGroup(ref,mine,group,{events}))};
}

module.exports = { buildReference, brakeZones, nextZones, compareLap, compareZone, at, resample, STEP, makeGrid, referenceCompatibility, identity, comparisonGroups, compareGroup, earlyResult, brakeEvents, blockRange, writeCell };
