const { tick, diff } = require('./lapclock');

// Обе модели читают один снимок, рассчитанный сервером; fallback нужен для автономных проверок.
function buildSectors(race) {
  const c = race.lapClock ?? tick(race);
  if (!c.active || c.sectorAvailable === false || !c.sectors) return { active:false, available:false, sectors:c.sectors||0, reason:c.active?'unknown-split-definition':'no-timing' };
  const refs = {};
  for (const mode of ['best','last','optimal','session']) {
    refs[mode] = {
      values: mode === 'session' ? c.session ?? c.cur.map(() => null) : diff(c.cur, c.refs[mode]),
      // Сохраняем сравнение, которое было у завершённого круга, а не сравниваем его с самим собой.
      prev: c.last?.deltas[mode] ?? c.cur.map(() => null),
      live: c.live[mode], lap: c.referenceTimes[mode] ?? null,
      provenance: mode==='session'?'sdk-session-approximate':'local-observed',
    };
  }
  return {
    active: true, available:true, sectors: c.sectors, starts: c.starts, idx: c.idx, fill: c.fill, lap: c.lapNo,
    lapTime: c.lapTime, sectorTime: c.sectorTime, grace: c.lapTime != null && c.lapTime < 10,
    dirty: c.dirty, valid: c.valid, clean: c.clean, quality:c.quality, prevClean: c.last?.sectorClean ?? [],
    prevQuality:c.last?.sectorQuality??[], estimated:c.sectorEstimated, prevEstimated:c.last?.sectorEstimated??[], sectorTimeEstimated:c.sectorTimeEstimated,
    times: c.cur, prevTimes: c.last?.sectors ?? [], liveOk: c.liveOk, refs,
  };
}
module.exports = { buildSectors };
