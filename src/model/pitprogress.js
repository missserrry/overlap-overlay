// Эксперимент: удерживаем только гоночный прогресс остановившейся машины в боксах.
// lap/lapDistPct/totalDist остаются исходными: физическое соседство и учёт кругов не меняем.
const { trackLengthM } = require('./common');
const {absoluteProgress}=require('./progress');
const {identityKey,pitStatus}=require('./route-status');
const STOP_SECONDS = 1;
const STOP_RADIUS_M = 0.75;
const STOP_SPEED_MPS = 0.5;
const RESUME_RADIUS_M = 2;
const RESUME_SECONDS = 0.25;
const MAX_FRAME_GAP = 1.5;
const SAMPLE_SECONDS = 5;
const round = (n) => Number.isFinite(n) ? Number(n.toFixed(6)) : null;
const distance = (a, b, length) => {
  let d = a - b;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d * length;
};

class PitProgressTracker {
  constructor(log = () => {}) {
    this.log = log;
    this.enabled = null;
    this.key = null;
    this.lastTime = null;
    this.cars = new Map();
  }

  event(event, snap, car, state, extra = {}) {
    const vars = snap?.vars || {};
    const weekend = snap?.session?.WeekendInfo || {};
    this.log(`[pit-freeze] ${JSON.stringify({
      v: 1, event, source: snap?.source, sessionId: weekend.SessionID,
      subSessionId: weekend.SubSessionID, sessionNum: vars.SessionNum,
      track: weekend.TrackName, trackLength: weekend.TrackLength, tick: snap?.tick,
      sessionTime: round(vars.SessionTime), state: vars.SessionState,
      carIdx: car?.carIdx, number: car?.number, classId: car?.classId,
      lap: car?.lap, pct: round(car?.lapDistPct), raw: round(car?.totalDist),
      effective: round(state?.hold?.dist ?? car?.totalDist),
      pit: car?.onPitRoad, inWorld: car?.inWorld,
      sdkPos: car?.livePos, sdkClassPos: car?.liveClassPos,
      heldSeconds: state?.hold ? round((vars.SessionTime ?? this.lastTime) - state.hold.t) : undefined,
      ...extra,
    })}`);
  }

  reset(reason, snap) {
    for (const state of this.cars.values()) {
      if (state.hold) this.event('release', state.snap, state.car, state, { reason });
    }
    if (this.cars.size) this.event('reset', snap, null, null, { reason });
    this.cars.clear();
    this.key = null;
    this.lastTime = null;
  }

  afterRace(snap, cars) {
    if (!this.enabled) return;
    for (const car of cars) {
      const state = this.cars.get(car.carIdx);
      if (!state?.hold) continue;
      const t = snap.vars.SessionTime;
      if (state.orderAt != null && t - state.orderAt < SAMPLE_SECONDS &&
          (state.orderPos === car.classPos || t - state.orderAt < 1)) continue;
      const rawClass = cars.filter((c) => c.classId === car.classId && c.inWorld)
        .sort((a, b) => b.totalDist - a.totalDist);
      this.event('order', snap, car, state, {
        classPos: car.classPos, overallPos: car.overallPos,
        rawClassPos: rawClass.findIndex((c) => c === car) + 1,
        gap: car.gap, interval: car.int,
        rawDelta: round(car.totalDist - state.hold.dist),
      });
      state.orderAt = t;
      state.orderPos = car.classPos;
    }
  }

  update(snap, cars, kind, enabled) {
    enabled = enabled === true;
    if (this.enabled !== enabled) {
      this.reset('setting-changed', snap);
      this.enabled = enabled;
      this.event('mode', snap, null, null, { enabled, stopSeconds: STOP_SECONDS, stopRadiusM: STOP_RADIUS_M, stopSpeedMps: STOP_SPEED_MPS, resumeRadiusM: RESUME_RADIUS_M, resumeSeconds: RESUME_SECONDS });
    }
    if (!enabled) return;
    const { vars, session } = snap;
    const length = trackLengthM({ trackLength: session?.WeekendInfo?.TrackLength });
    const t = vars.SessionTime;
    if (kind !== 'race' || !(vars.SessionState >= 4) || vars.IsReplayPlaying || !Number.isFinite(t) || !(length >= 100)) {
      this.reset('inactive-session-or-replay', snap);
      return;
    }
    const key = JSON.stringify([snap.source, session?.WeekendInfo?.SessionID, session?.WeekendInfo?.SubSessionID, vars.SessionNum, session?.WeekendInfo?.TrackName, length]);
    if (this.key !== key) this.reset('session-changed', snap);
    else if (this.lastTime != null && (t < this.lastTime || t - this.lastTime > MAX_FRAME_GAP)) this.reset(t < this.lastTime ? 'time-rewind' : 'telemetry-gap', snap);
    this.key = key;
    this.lastTime = t;
    const seen = new Set();
    for (const car of cars) {
      const i = car.carIdx;
      let prev = this.cars.get(i);
      const owner=identityKey(car);
      if(prev&&prev.owner!==owner){this.cars.delete(i);prev=null;}
      seen.add(i);
      if (pitStatus(car)!==true || !car.inWorld || car.lapDistPct >= 1 || absoluteProgress(car)==null) {
        if (prev?.hold) this.event('release', snap, car, prev, { reason: !car.inWorld ? 'car-unavailable' : !car.onPitRoad ? 'pit-exit' : 'invalid-progress' });
        this.cars.delete(i);
        continue;
      }
      if (!prev) {
        this.cars.set(i, { owner,t, pct: car.lapDistPct, raw: car.totalDist, candidate: { t, pct: car.lapDistPct, dist: car.totalDist, samples: 1 }, hold: null, snap, car });
        continue;
      }
      const dt = t - prev.t;
      if (dt === 0) { if (prev.hold) car.raceDist = prev.hold.dist; continue; }
      const stepM = distance(car.lapDistPct, prev.pct, length);
      const speed = Math.abs(stepM) / dt;
      // Телепорт/повреждённый кадр не считается ни остановкой, ни выездом своим ходом.
      if (Math.abs(stepM) > 110 * dt + 3) {
        this.event('reset-car', snap, car, prev, { reason: 'progress-jump', stepM: round(stepM), dt: round(dt), previousRaw: round(prev.raw) });
        this.cars.delete(i);
        continue;
      }
      if (prev.hold) {
        const movedM = Math.abs(distance(car.lapDistPct, prev.hold.pct, length));
        if (movedM > RESUME_RADIUS_M) prev.moveSince ??= t;
        else prev.moveSince = null;
        if (prev.moveSince != null && t - prev.moveSince >= RESUME_SECONDS) {
          this.event('release', snap, car, prev, { reason: 'moving', movedM: round(movedM), speedMps: round(speed), rawDelta: round(car.totalDist - prev.hold.dist) });
          prev.hold = null;
          prev.candidate = null;
          prev.moveSince = null;
        } else {
          car.raceDist = prev.hold.dist;
          if (t - prev.sampleAt >= SAMPLE_SECONDS) {
            this.event('sample', snap, car, prev, { speedMps: round(speed), rawDelta: round(car.totalDist - prev.hold.dist) });
            prev.sampleAt = t;
          }
        }
      } else {
        const candidate = prev.candidate;
        if (!candidate || speed > STOP_SPEED_MPS || Math.abs(distance(car.lapDistPct, candidate.pct, length)) > STOP_RADIUS_M) {
          prev.candidate = speed <= STOP_SPEED_MPS ? { t, pct: car.lapDistPct, dist: car.totalDist, samples: 1 } : null;
        } else {
          candidate.samples++;
          if (t - candidate.t >= STOP_SECONDS && candidate.samples >= 3) {
            prev.hold = { t, pct: candidate.pct, dist: candidate.dist };
            prev.orderAt = null;
            prev.moveSince = null;
            prev.sampleAt = t;
            car.raceDist = prev.hold.dist;
            this.event('freeze', snap, car, prev, { speedMps: round(speed), previousRaw: round(prev.raw), stationarySeconds: round(t - candidate.t), rawDelta: round(car.totalDist - prev.hold.dist) });
          }
        }
      }
      Object.assign(prev, { t, pct: car.lapDistPct, raw: car.totalDist, snap, car });
    }
    for (const [i, state] of this.cars) if (!seen.has(i)) {
      if (state.hold) this.event('release', state.snap, state.car, state, { reason: 'car-removed' });
      this.cars.delete(i);
    }
  }
}

module.exports = { PitProgressTracker };
