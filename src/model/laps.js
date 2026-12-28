const { tick } = require('./lapclock');
const positive = (v) => Number.isFinite(v) && v > 0 ? v : null;
function buildLaps(race) {
  const c = race.lapClock ?? tick(race);
  if (!c.active) return { active: false };
  const ref = race.ref;
  const cls = race.classes?.get(ref.classId);
  const leader = cls?.cars?.[0];
  return {
    active: true, current: c.lapTime,
    best: positive(race.vars.LapBestLapTime) ?? c.best?.time ?? null,
    bestSource:positive(race.vars.LapBestLapTime)!=null?'official-session':c.best?'local-observed':null,
    last: c.last?.officialTime ?? c.last?.time ?? null, lastObserved:c.last?.time??null,
    lastSource:c.last?.officialTime!=null?'official-associated':c.last?'local-observed':null,
    lastClean: c.last?.quality==='unknown'?null:c.last?.clean??null,
    lastDirty: c.last?.quality==='unknown'?null:c.last?!c.last.clean:null,
    optimal: c.optimal, predict: c.predict?.value ?? null, delta: c.predict?.delta ?? null,
    predictSource:c.predict?.source??null, predictDirty:c.predict?.dirty??null, currentSource:c.lapTimeSource??null,
    dirty: c.dirty, valid: c.valid,
    leader: leader?.bestLap ?? cls?.fastest ?? null,
    leaderIsYou: !!leader && leader.carIdx === ref.carIdx,
    history: c.history.map(r=>({lap:r.lap,time:r.time,dirty:r.quality==='unknown'?null:!r.clean,quality:r.quality??null,complete:r.complete})),
  };
}
module.exports = { buildLaps };
