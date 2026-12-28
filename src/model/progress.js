// One sample stream per server/session, shared by every overlay. SessionTime is in
// seconds; all stored positions are unwrapped fractions of a circuit, not metres.
const { trackLengthM } = require('./common');
const {rivalRoute,identityKey}=require('./route-status');
const MAX_FRAME_GAP = 3, MAX_AGE = 150, MAX_SAMPLES = 4096;
const EPS = 1e-9;
const validPct = (p) => Number.isFinite(p) && p >= 0 && p <= 1;
const lapPace = (c) => [c?.lastLap, c?.bestLap, c?.classEstLap].find((s) => Number.isFinite(s) && s > 0) ?? null;
function signedArc(d) { return d > .5 ? d - 1 : d < -.5 ? d + 1 : d; }

function sessionKey(snap) {
  const w = snap.session?.WeekendInfo || {}, v = snap.vars || {};
  return JSON.stringify([snap.source, w.SessionID, w.SubSessionID, v.SessionNum, w.TrackName || w.TrackDisplayName,
    w.TrackConfigName, w.TrackLength, !!v.IsReplayPlaying, (v.SessionState ?? 0) >= 4]);
}
const knownLap=x=>Number.isSafeInteger(x)&&x>=0?x:null;
const rawLap=c=>knownLap(Object.hasOwn(c,'rawLap')?c.rawLap:c.lap);
// Absolute race distance is meaningful only with a real current lap index
// and track phase. Unknown -1/missing raw counters retain their physical
// passage history but cannot classify laps down or standings progress.
function absoluteProgress(c,{held=false}={}){
  if(!c||rawLap(c)==null||knownLap(c.lap)==null||!validPct(c.lapDistPct)||!Number.isFinite(c.totalDist)||c.totalDist<0)return null;
  const completed=knownLap(c.lapCompleted);
  if(completed!=null&&Math.abs(rawLap(c)-1-completed)>1)return null;
  return held&&Number.isFinite(c.raceDist)&&c.raceDist>=0?c.raceDist:c.totalDist;
}
function fresh(c, t) {
  const raw=rawLap(c);
  return { identity:identityKey(c), p:c.lapDistPct,u:c.lapDistPct,t,lap:raw,rawLap:raw,mismatch:null,
    since:t,v:null,direction:0,samples:[{u:c.lapDistPct,t}],first:0 };
}
function effectiveLap(s, raw, wrap, p, t) {
  // Bridge only an observed physical line crossing or a near-line early
  // counter. Unexplained discontinuities cannot preserve passage history.
  const expected=s.lap==null?null:s.lap+wrap;
  if(expected!=null&&expected<0)return{lap:raw,broken:true};
  if(raw==null)return{lap:expected,broken:false};
  if(expected==null||raw===expected){s.mismatch=null;return{lap:raw,broken:false};}
  const early=raw===expected+1&&p>.9&&s.rawLap===expected;
  if(Math.abs(raw-expected)===1&&(wrap!==0||early||s.mismatch!=null)){
    s.mismatch??=t;
    if(t-s.mismatch<=5)return{lap:expected,broken:false};
  }
  s.mismatch=null;return{lap:raw,broken:true};
}
function append(s, u, t) {
  s.samples.push({ u, t });
  while (s.first + 1 < s.samples.length && (s.samples[s.first].t < t - MAX_AGE ||
    s.samples.length - s.first > MAX_SAMPLES)) s.first++;
  if (s.first >= 512) { s.samples = s.samples.slice(s.first); s.first = 0; }
}
class ProgressTracker {
  constructor() { this.reset(); }
  reset() { this.key = null; this.lastTime = null; this.cars = new Map(); }
  update(snap, cars) {
    const t = snap.vars.SessionTime, key = sessionKey(snap);
    if (!Number.isFinite(t)) { this.reset(); return; }
    if (key !== this.key || (this.lastTime != null && (t < this.lastTime || t - this.lastTime > MAX_FRAME_GAP))) this.reset();
    this.key = key; this.lastTime = t;
    const length = trackLengthM({ trackLength: snap.session?.WeekendInfo?.TrackLength });
    const seen = new Set();
    for (const c of cars) {
      const i = c.carIdx, p = c.lapDistPct, raw = rawLap(c);
      c.trackSpeed = null; // signed m/s along the track; null while warming up
      if (rivalRoute(c)!=='track') { this.cars.delete(i); continue; }
      seen.add(i);
      let s = this.cars.get(i);
      if (s && s.identity!==identityKey(c)) s=null;
      const dt = s ? t - s.t : 0;
      const rawStep = s ? p - s.p : 0, step = signedArc(rawStep);
      // A tow, a contradictory paused frame or a missing stretch cannot be timed.
      if (s && (dt === 0 && Math.abs(step) > EPS || dt > 0 && (Math.abs(step) > .12 ||
        (length > 0 && Math.abs(step) * length > 150 * dt + 1)))) s = null;
      if (!s) { this.cars.set(i, fresh(c, t)); continue; }
      if (dt > 0) {
        const wrap = rawStep < -.5 ? 1 : rawStep > .5 ? -1 : 0;
        const resolved=effectiveLap(s,raw,wrap,p,t);
        if(resolved.broken){this.cars.set(i,fresh(c,t));continue;}
        s.lap=resolved.lap;s.rawLap=raw;
        const direction=step>EPS?1:step< -EPS?-1:0;
        if(direction&&s.direction&&direction!==s.direction){s.samples=[];s.first=0;s.since=t;s.v=null;}
        if(direction)s.direction=direction;
        if (length > 0) {
          const inst = step * length / dt;
          s.v = s.v == null ? inst : s.v + (inst - s.v) * (1 - Math.exp(-dt / .4));
        }
        s.u += step;
        // A reversing driver may visit the same point twice. Never interpolate
        // a forward passage across that reversal; retain signed speed for Rejoin.
        if (step < -EPS) { s.samples = []; s.first = 0; }
        else if (step < 0) s.u -= step; // numerical noise, preserve monotonic history
        append(s, s.u, t);
        s.t = t; s.p = p;
      }
      if (s.lap!=null&&raw!=null) { c.lap=s.lap;c.totalDist=s.lap+p;c.lapReconciled=s.lap!==raw; }
      if (t - s.since >= .35) c.trackSpeed = s.v;
    }
    for (const i of this.cars.keys()) if (!seen.has(i)) this.cars.delete(i);
  }
  // Ask when the car in front crossed the CURRENT track point of the follower.
  // This is a passage interval, not distance/speed and not time to collision.
  headway(leader, fraction, now) {
    if (!Number.isFinite(now) || now !== this.lastTime || !(fraction >= 0 && fraction < 1)) return null;
    if(rivalRoute(leader)!=='track')return null;
    const s=this.cars.get(leader.carIdx);
    if(!s||s.identity!==identityKey(leader)||s.t!==now||s.p!==leader.lapDistPct||s.direction<0)return null;
    if(fraction<=EPS)return 0;
    const a = s.samples, first = s.first, target = s.u - fraction;
    if (a.length - first < 2 || target < a[first].u - EPS) return null;
    let lo = first, hi = a.length - 1;
    while (lo < hi) { const m = (lo + hi) >>> 1; if (a[m].u < target - EPS) lo = m + 1; else hi = m; }
    const b = a[lo], prev = a[lo - 1];
    if (Math.abs(b.u - target) <= EPS) return Math.max(now - b.t, 0);
    if (lo === first || !prev || !(b.u > prev.u)) return null;
    const at = prev.t + (b.t - prev.t) * ((target - prev.u) / (b.u - prev.u));
    return Math.max(now - at, 0);
  }
}
function passage(tracker, front, rear, fraction, now) {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction >= 1) return { gap: null, estimated: false };
  const sameRoute=rivalRoute(front)==='track'&&rivalRoute(rear)==='track';
  if(fraction<=EPS&&sameRoute)return{gap:0,estimated:false};
  // Pit lane and racing line are different routes; timing the shared fraction
  // is misleading, but the lap-pace projection can still be labelled as such.
  const gap=sameRoute?tracker?.headway(front,fraction,now):null;
  if (Number.isFinite(gap)) return { gap, estimated: false };
  const pace = lapPace(rear) ?? lapPace(front);
  return pace == null ? { gap: null, estimated: false } : { gap: fraction * pace, estimated: true };
}
module.exports = { ProgressTracker, passage, lapPace, validPct, signedArc, sessionKey, absoluteProgress };
