// Файл телеметрии → единый вид для окна «Телеметрия», независимо от игры:
//   meta  — игра, машина, трасса, пилот, дата, длина трассы, начала секторов (доли круга);
//   ряды одной частоты: t (время сессии, с), lat/lon (градусы), alt (м, только iRacing), dist (м от линии старта),
//   speed (м/с), thr/brk/clu (0..1), steer (угол руля, градусы, + влево), gear, rpm,
//   pathLat/edge (только LMU: смещение от осевой трассы и до края, м — по ним строятся настоящие края);
//   laps  — круги: индексы, время, полный ли круг, засчитан ли, были ли боксы и вылеты.
const path = require('path');
const { readIbtInfo, readIbtChannels } = require('./ibt');
const { readLmuInfo, readLmuChannels } = require('./lmu');
const { readLd, readLdInfo } = require('./motec');

// motec — файл MoTeC .ld (выгрузка из LMU, их же раздают сетаперы): для окна это та же игра, что и 'lmu'
const kindOf = (file) => (/\.ibt$/i.test(file) ? 'iracing' : /\.duckdb$/i.test(file) ? 'lmu' : /\.ld$/i.test(file) ? 'motec' : null);
const MAX_SAMPLES = 2_500_000;
const KEYS = ['alt','yaw','dist','speed','thr','brk','clu','steer','gear','rpm','pathLat','edge'];
const finiteArray = (a) => !!a?.length && a.every(Number.isFinite);
const anyFinite = (a) => !!a?.length && a.some(Number.isFinite);
function finish(s) {
  if (!(s.n >= 2 && s.n <= MAX_SAMPLES) || !finiteArray(s.t) || !finiteArray(s.dist) || !finiteArray(s.speed)) throw new Error('Missing or invalid timing, distance or speed data');
  const gps = finiteArray(s.lat) && finiteArray(s.lon) && s.lat.every(x => Math.abs(x) <= 90) && s.lon.every(x => Math.abs(x) <= 180) &&
    s.lat.some((x,i) => x !== s.lat[0] || s.lon[i] !== s.lon[0]);
  if (!gps) { s.lat = null; s.lon = null; }
  if (!finiteArray(s.alt)) s.alt = null;
  if (!finiteArray(s.yaw)) s.yaw = null;
  const available = { gps, lat: gps, lon: gps };
  for (const k of KEYS) available[k] = anyFinite(s[k]);
  s.meta.available = available;
  return s;
}
function timelineSize(dur, hz) {
  const n = Math.floor(dur * hz);
  if (!Number.isSafeInteger(n) || n < 2 || n > MAX_SAMPLES) throw new Error('Missing or oversized telemetry timeline');
  return n;
}
const num = (s) => { const m = String(s ?? '').match(/-?[\d.]+/); return m ? Number(m[0]) : null; };

// ---------- описание файла для библиотеки (быстро) ----------

async function describe(file) {
  const kind = kindOf(file);
  if (kind === 'iracing') {
    const { head, session } = readIbtInfo(file);
    const w = session?.WeekendInfo || {};
    const di = session?.DriverInfo || {};
    const me = di.Drivers?.find((d) => d.CarIdx === di.DriverCarIdx) || {};
    return {
      source: 'iracing', file, name: path.basename(file),
      car: me.CarScreenName || me.CarPath || '', carId: me.CarPath || '', carClass: me.CarClassShortName || '',
      track: w.TrackDisplayName || w.TrackName || '', trackConfig: w.TrackConfigName || '', trackId: w.TrackName || String(w.TrackID ?? ''),
      driver: me.UserName || '', date: head.startDate ? head.startDate * 1000 : null,
      duration: Math.max(0, head.endTime - head.startTime), lapCount: head.lapCount,
    };
  }
  if (kind === 'lmu') {
    const { meta, laps, span } = await readLmuInfo(file);
    const date = Date.parse(String(meta.RecordingTime || '').replace(/T(\d+)_(\d+)_(\d+)/, 'T$1:$2:$3'));
    return {
      source: 'lmu', file, name: path.basename(file),
      car: meta.CarName || '', carId: meta.CarName || '', carClass: meta.CarClass || '',
      track: meta.TrackName || '', trackConfig: meta.TrackLayout && meta.TrackLayout !== meta.TrackName ? meta.TrackLayout : '',
      trackId: `${meta.TrackName || ''}|${meta.TrackLayout || ''}`,
      driver: meta.DriverName || '', date: Number.isFinite(date) ? date : null, sessionType: meta.SessionType || '',
      duration: span ? span[1] - span[0] : 0, lapCount: laps.length,
    };
  }
  if (kind === 'motec') {
    const { head, ldx, duration, lapCount } = readLdInfo(file);
    return {
      source: 'lmu', file, name: path.basename(file),
      car: head.vehicle || '', carId: head.vehicle || '', carClass: head.vehicleClass || '',
      track: head.venue || '', trackConfig: '', trackId: `${head.venue || ''}|`,
      driver: head.driver || '', date: head.date, sessionType: '', duration, lapCount, bestTime: ldx?.fastestTime ?? null,
    };
  }
  throw new Error('неизвестный формат файла');
}

// ---------- полное чтение ----------

// Педали — «сырые» (ThrottleRaw/BrakeRaw): то, что нажал пилот. В Throttle машина подмешивает свою автоперегазовку при понижении
// передачи и отсечку при повышении — на графике это «штыки», которых пилот не делал. В старых файлах сырых каналов нет — берём обычные.
// YawNorth — куда смотрит машина (от физики, ровно и с заносом); курс по GPS заметно шумнее
const IBT_CHANNELS = ['SessionTime', 'SessionNum', 'Lap', 'LapDist', 'LapDistPct', 'Lat', 'Lon', 'Alt', 'YawNorth', 'Speed', 'Throttle', 'Brake', 'ThrottleRaw', 'BrakeRaw', 'Clutch',
  'SteeringWheelAngle', 'Gear', 'RPM', 'OnPitRoad', 'PlayerTrackSurface', 'PlayerCarMyIncidentCount', 'LapLastLapTime'];

function loadIracing(file) {
  const { session, n, ch, head } = readIbtChannels(file, IBT_CHANNELS);
  const w = session?.WeekendInfo || {};
  const di = session?.DriverInfo || {};
  const me = di.Drivers?.find((d) => d.CarIdx === di.DriverCarIdx) || {};
  if (n < 2 || n > MAX_SAMPLES || !ch.SessionTime || !ch.Speed || !ch.LapDist) throw new Error('Missing or oversized iRacing telemetry timeline');
  const f32 = (a, k = 1) => { const o = new Float32Array(n); if (a) for (let i = 0; i < n; i++) o[i] = a[i] * k; else o.fill(NaN); return o; };
  const s = {
    meta: {
      source: 'iracing', file, car: me.CarScreenName || me.CarPath || '', carId: me.CarPath || '', track: w.TrackDisplayName || w.TrackName || '',
      trackConfig: w.TrackConfigName || '', trackId: w.TrackName || '', driver: me.UserName || '', date: head.startDate ? head.startDate * 1000 : null,
      trackLength: (num(w.TrackLength) || 0) * (/mi\b/i.test(String(w.TrackLength)) ? 1609.344 : 1000), redline: di.DriverCarRedLine || null,
      sectors: (session?.SplitTimeInfo?.Sectors || []).map((x) => x.SectorStartPct).filter((p) => p > 0 && p < 1),
      hz: head.tickRate || 60,
    },
    n, t: ch.SessionTime || new Float64Array(n), lat: ch.Lat || null, lon: ch.Lon || null, alt: f32(ch.Alt), yaw: ch.YawNorth ? f32(ch.YawNorth) : null,
    dist: f32(ch.LapDist), speed: f32(ch.Speed), thr: f32(ch.ThrottleRaw || ch.Throttle), brk: f32(ch.BrakeRaw || ch.Brake),
    // в iRacing Clutch: 1 — педаль отпущена, 0 — выжата; приводим к «насколько нажата»
    clu: ch.Clutch ? Float32Array.from(ch.Clutch, (v) => 1 - v) : f32(null),
    steer: f32(ch.SteeringWheelAngle, 180 / Math.PI), gear: fixGear(f32(ch.Gear), head.tickRate || 60), rpm: f32(ch.RPM), pathLat: null, edge: null,
  };
  s.laps = iracingLaps(s, ch);
  return finish(s);
}

// Круги iRacing: граница — смена номера круга, когда доля круга перескакивает с ~1 на ~0.
// Время пересечения линии уточняем по доле круга между соседними тиками.
function iracingLaps(s, ch) {
  const { n, t } = s;
  const lap = ch.Lap, pct = ch.LapDistPct, sess = ch.SessionNum;
  if (!lap || !pct || n < 2) return [];
  const cross = (i) => {
    const a = pct[i - 1], b = pct[i] + 1;
    const k = b > a ? (1 - a) / (b - a) : 0;
    return t[i - 1] + (t[i] - t[i - 1]) * Math.min(1, Math.max(0, k));
  };
  const starts = [{ i: 0, line: false, num: lap[0] }];
  const valid = (p) => Number.isFinite(p) && p >= 0 && p <= 1;
  const continuous = (i) => (t[i] > t[i-1] || t[i] === t[i-1] && pct[i] === pct[i-1]) && t[i] - t[i-1] <= .5 &&
    (!sess || sess[i] === sess[i-1]) && valid(pct[i]) && valid(pct[i-1]);
  // Pair the SDK's lap counter changes with nearby physical start/finish wraps;
  // their update order can differ by several telemetry frames.
  const window = Math.max(2, Math.round((s.meta.hz || 60) * 2));
  const paired = new Set(), boundaries = new Map();
  for (let i = 1; i < n; i++) {
    if (!continuous(i) || pct[i-1] < .85 || pct[i] > .15) continue;
    let best = -1;
    for (let j = Math.max(1, i-window); j <= Math.min(n-1, i+window); j++) {
      if (lap[j] !== lap[j-1]+1 || paired.has(j) || sess && sess[j] !== sess[i] ||
          Math.abs(t[j]-t[i]) > 2) continue;
      if (best < 0 || Math.abs(j-i) < Math.abs(best-i)) best = j;
    }
    if (best >= 0) { paired.add(best); boundaries.set(i, { i, line: true, at: cross(i), num: lap[best] }); }
    else boundaries.set(i, { i, line: false, num: lap[i] });
  }
  let inGap = false;
  for (let i = 1; i < n; i++) {
    if (!continuous(i)) {
      if (!inGap) starts.push({ i, line: false, num: lap[i] });
      inGap=true; continue;
    } else if (inGap) { inGap=false; starts.push({ i, line:false, num:lap[i] }); continue;
    } else if (boundaries.has(i)) starts.push(boundaries.get(i));
    else if (lap[i] !== lap[i-1] && !paired.has(i)) starts.push({ i, line: false, num: lap[i] });
  }
  const laps = [];
  for (let k = 0; k < starts.length; k++) {
    const a = starts[k], b = starts[k + 1];
    const i0 = a.i, i1 = (b ? b.i : n) - 1;
    if (i1 - i0 < 10) continue;
    const complete = !!(a.line && b?.line);
    let pit = false, off = false;
    for (let i = i0; i <= i1; i++) {
      if (ch.OnPitRoad?.[i]) pit = true;
      if (ch.PlayerTrackSurface?.[i] === 0) off = true;
    }
    const inc = ch.PlayerCarMyIncidentCount ? Math.max(0, ch.PlayerCarMyIncidentCount[i1] - ch.PlayerCarMyIncidentCount[i0]) : null;
    const start = a.line ? a.at : t[i0];
    const end = b?.line ? b.at : t[i1];
    let time = complete && end > start ? end - start : null;
    // официальное время iRacing появляется в LapLastLapTime через доли секунды после линии
    let official = null;
    if (time != null && ch.LapLastLapTime) {
      for (let i = b.i; i < Math.min(n, b.i + Math.round((s.meta.hz || 60) * 4)); i++) {
        const v = ch.LapLastLapTime[i];
        if (v > 0 && Math.abs(v - time) < 1) { official = v; break; }
      }
      if (official) time = official;
    }
    laps.push({ num: a.num, i0, i1, start, time, complete: complete && time != null, pit, off, inc, valid: complete && time != null && !pit && !off && official !== null });
  }
  return laps;
}

// педали LMU — Unfiltered (нажатие пилота), обычные — после автоперегазовки и помощников
const LMU_CHANNELS = ['GPS Time', 'GPS Latitude', 'GPS Longitude', 'Lap Dist', 'Ground Speed', 'Throttle Pos', 'Brake Pos', 'Throttle Pos Unfiltered', 'Brake Pos Unfiltered', 'Clutch Pos',
  'Steering Pos', 'Engine RPM', 'Path Lateral', 'Track Edge'];
const LMU_EVENTS = ['Lap', 'Lap Time', 'Gear', 'In Pits', 'Current Sector'];
const LMU_HZ = 50;
// LMU пишет руль в процентах от полного поворота; градусы считаем по типичному повороту руля 540° (±270°)
const LMU_STEER_DEG = 270;

// Нейтраль на долю секунды при переключении (между двумя передачами) — не настоящая нейтраль: показываем новую передачу
function fixGear(g, hz) {
  const max = Math.round(hz * 0.35);
  for (let i = 1; i < g.length; i++) {
    if (g[i] !== 0 || g[i - 1] === 0) continue;
    let j = i;
    while (j < g.length && g[j] === 0 && j - i <= max) j++;
    if (j < g.length && g[j] !== 0 && j - i <= max) for (let k = i; k < j; k++) g[k] = g[j];
    i = j;
  }
  return g;
}

// Постоянный канал ({ values, freq }) на сетку времени t (n отсчётов, старт t0); wrap — значения, которые перескакивают через ноль
// на линии (дистанция круга); smooth — кривая Катмулла-Рома через соседние отсчёты (для GPS: линейно 10 Гц дали бы излом на каждом отсчёте)
function resample(c, t, t0, n, k = 1, wrap = 0, T = Float32Array, smooth = false) {
  const out = new T(n); out.fill(NaN);
  if (!c?.values?.length || !(c.freq > 0)) return out;
  const v = c.values, last = v.length - 1;
  for (let j = 0; j < n; j++) {
    const x = (t[j] - t0) * c.freq;
    if (!Number.isFinite(x) || x < -1e-6 || x >= v.length - 1e-6) continue;
    const i = Math.min(last, Math.max(0, Math.floor(x)));
    const i2 = Math.min(last, i + 1), f = Math.min(1, Math.max(0, x - i));
    const a = v[i], b = v[i2];
    if (f <= 1e-8 || i === last) { out[j] = a * k; continue; }
    if (smooth) {
      const p0 = v[Math.max(0, i - 1)], p3 = v[Math.min(last, i + 2)];
      if (![p0,a,b,p3].every(Number.isFinite)) { out[j]=(a+(b-a)*f)*k; continue; }
      const f2 = f * f, f3 = f2 * f;
      out[j] = (0.5 * (2 * a + (b - p0) * f + (2 * p0 - 5 * a + 4 * b - p3) * f2 + (3 * a - p0 - 3 * b + p3) * f3)) * k;
    } else out[j] = (wrap && Math.abs(b - a) > wrap / 2 ? (f < 0.5 ? a : b) : a + (b - a) * f) * k;
  }
  return out;
}

async function loadLmu(file) {
  const { meta, ch, ev } = await readLmuChannels(file, LMU_CHANNELS, LMU_EVENTS);
  const gt = ch['GPS Time'];
  if (!gt?.values?.length || !(gt.freq > 0) || !ch['Lap Dist']?.values?.length || !ch['Ground Speed']?.values?.length) throw new Error('Missing LMU timing, lap distance or ground speed');
  const t0 = gt.values[0];
  const durationOf = (c) => c.values.length / c.freq;
  const dur = Math.min(durationOf(gt),durationOf(ch['Lap Dist']),durationOf(ch['Ground Speed']));
  if (!Number.isFinite(t0) || !gt.values.every((v,i,a) => Number.isFinite(v) && (!i || v >= a[i-1]) && Math.abs(v - (t0 + i / gt.freq)) <= Math.max(.5, 2 / gt.freq))) throw new Error('Discontinuous LMU timeline');
  const n = timelineSize(dur, LMU_HZ);
  const t = new Float64Array(n);
  for (let j = 0; j < n; j++) t[j] = t0 + j / LMU_HZ;
  const sourceDist = ch['Lap Dist'].values;
  let observedDistance = 0, trackLength = 0;
  for (const v of sourceDist) if (Number.isFinite(v) && v > observedDistance) observedDistance = v;
  // Only infer a circuit length from an actual near-zero wrap, not from
  // the largest distance in an unfinished fragment.
  for (let i = 1; i < sourceDist.length; i++) if (sourceDist[i-1] >= 100 &&
      sourceDist[i] >= 0 && sourceDist[i] < Math.min(20, sourceDist[i-1]*.03) &&
      sourceDist[i-1] - sourceDist[i] > observedDistance*.8) trackLength = Math.max(trackLength, sourceDist[i-1]);
  // постоянный канал на сетку времени окна; wrap — значения, которые перескакивают через ноль на линии (дистанция круга)
  // smooth — кривая Катмулла-Рома через соседние отсчёты (для GPS: 10 Гц линейно дали бы излом на каждом отсчёте — машина дёргалась бы)
  const sample = (name, k = 1, wrap = 0, T = Float32Array, smooth = false) => resample(ch[name], t, t0, n, k, wrap, T, smooth);
  const step = (name) => {
    const out = new Float32Array(n), e = ev[name] || [];
    let k = 0, cur = NaN;
    for (let j = 0; j < n; j++) {
      while (k < e.length && e[k][0] <= t[j] + 1e-6) cur = e[k++][1];
      out[j] = cur;
    }
    return out;
  };
  const s = {
    meta: {
      source: 'lmu', file, car: meta.CarName || '', carId: meta.CarName || '', track: meta.TrackName || '',
      trackConfig: meta.TrackLayout && meta.TrackLayout !== meta.TrackName ? meta.TrackLayout : '',
      trackId: `${meta.TrackName || ''}|${meta.TrackLayout || ''}`, driver: meta.DriverName || '',
      date: Date.parse(String(meta.RecordingTime || '').replace(/T(\d+)_(\d+)_(\d+)/, 'T$1:$2:$3')) || null,
      trackLength, observedDistance, trackLengthEstimated: trackLength > 0, steerEstimated: true, redline: null, sectors: [], hz: LMU_HZ,
    },
    n, t,
    lat: sample('GPS Latitude', 1, 0, Float64Array, true), lon: sample('GPS Longitude', 1, 0, Float64Array, true), alt: null,
    dist: sample('Lap Dist', 1, trackLength), speed: sample('Ground Speed', 1 / 3.6),
    thr: sample(ch['Throttle Pos Unfiltered'] ? 'Throttle Pos Unfiltered' : 'Throttle Pos', 0.01),
    brk: sample(ch['Brake Pos Unfiltered'] ? 'Brake Pos Unfiltered' : 'Brake Pos', 0.01), clu: sample('Clutch Pos', 0.01),
    steer: sample('Steering Pos', -LMU_STEER_DEG / 100), gear: fixGear(step('Gear'), LMU_HZ), rpm: sample('Engine RPM'),
    pathLat: ch['Path Lateral'] ? sample('Path Lateral') : null, edge: ch['Track Edge'] ? sample('Track Edge') : null,
  };
  const inPits = step('In Pits');
  s.laps = lmuLaps(s, ev, inPits);
  s.meta.sectors = lmuSectors(s, ev['Current Sector'] || []);
  return finish(s);
}

// Круги LMU: граница — событие Lap. Lap Time в момент границы — время только что законченного круга, 0 — круг не засчитан.
function lmuLaps(s, ev, inPits) {
  const { n, t, dist } = s;
  const marks = (ev.Lap || []).filter(([ts]) => ts >= t[0] - 1 && ts <= t[n-1] + 1);
  const times = ev['Lap Time'] || [];
  let timeIndex=0, used=-1;
  const officialAt = (ts,duration) => {
    while (timeIndex < times.length && times[timeIndex][0] < ts-1) timeIndex++;
    let best=-1;
    for (let i=timeIndex;i<times.length&&times[i][0]<=ts+1;i++) {
      if (i<=used || !Number.isFinite(times[i][1]) || Math.abs(times[i][1]-duration)>1 && times[i][1]!==0) continue;
      if (best<0 || Math.abs(times[i][0]-ts)<Math.abs(times[best][0]-ts)) best=i;
    }
    if (best>=0) { used=best; return times[best][1]; }
    return null;
  };
  const L = s.meta.trackLength;
  const idx = (ts) => Math.min(n - 1, Math.max(0, Math.round((ts - t[0]) * LMU_HZ)));
  // событие Lap и перескок дистанции через ноль расходятся на доли секунды: границей берём сам перескок,
  // а если его рядом нет (запись началась посреди круга, телепорт в боксы) — круг неполный
  const bounds = marks.map(([ts, num]) => {
    const c = idx(ts);
    for (let j = Math.max(1, c - LMU_HZ); j <= Math.min(n - 1, c + LMU_HZ); j++) {
      if (L > 0 && dist[j - 1] > .8 * L && dist[j] < .15 * L && dist[j - 1] - dist[j] > L / 2) return { ts, num, i: j, line: true };
    }
    return { ts, num, i: c, line: false };
  });
  if (!bounds.length || bounds[0].i > 0) bounds.unshift({ ts: t[0], num: (marks[0]?.[1] ?? 1) - 1, i: 0, line: false });
  const laps = [];
  for (let k = 0; k < bounds.length; k++) {
    const a = bounds[k], b = bounds[k + 1];
    const i0 = a.i, i1 = (b ? b.i : n) - 1;
    if (i1 - i0 < 10) continue;
    const complete = !!(a.line && b?.line);
    let pit = false;
    for (let i = i0; i <= i1; i++) if (inPits[i]) { pit = true; break; }
    const official = b && complete ? officialAt(b.ts,b.ts-a.ts) : null;
    const time = complete && b.ts > a.ts ? (official > 0 ? official : b.ts - a.ts) : null;
    laps.push({ num: a.num, i0, i1, start: a.ts, time, complete, pit, off: false, inc: 0, valid: complete && !pit && official > 0 });
  }
  return laps;
}

// Начала секторов LMU — по событиям «Current Sector» (1 → 2 → 0): медиана доли круга на смене сектора
function lmuSectors(s, ev) {
  const L = s.meta.trackLength;
  if (!L || !ev.length) return [];
  const at = { 2: [], 0: [] };
  for (let k = 1; k < ev.length; k++) {
    const v = ev[k][1];
    if (!(v in at)) continue;
    const i = Math.round((ev[k][0] - s.t[0]) * LMU_HZ);
    if (i > 0 && i < s.n) at[v].push(s.dist[i] / L);
  }
  const med = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
  return [med(at[2]), med(at[0])].filter((p) => p > 0 && p < 1);
}

// ---------- MoTeC .ld ----------

// В .ld нет ни дистанции круга, ни краёв трассы: дистанцию считаем интегралом скорости от начала каждого круга (и выравниваем
// полные круги на одну длину), траекторию берём из GPS. Номер круга — канал Lap Number, граница круга — его смена.
function loadMotec(file) {
  const { head, ldx, ch } = readLd(file);
  const HZ = LMU_HZ;
  const t0 = ch.time ? ch.time.values[0] : 0;
  if (!Number.isFinite(t0) || !ch.speed?.values?.length || !ch.lap?.values?.length) throw new Error('Missing MoTeC time, speed or lap channels');
  const required = [ch.speed,ch.lap];
  if (ch.time) required.push(ch.time);
  const dur=Math.min(...required.map(c=>c.values.length/c.freq));
  const n = timelineSize(dur, HZ);
  const t = new Float64Array(n);
  for (let j = 0; j < n; j++) t[j] = t0 + j / HZ;
  const hold = (c) => {   // ступенчатый канал (передача, номер круга): значение держится до следующего отсчёта
    const out = new Float32Array(n);
    out.fill(NaN);
    if (!c?.values?.length) return out;
    for (let j = 0; j < n; j++) { const i = Math.floor(j * c.freq / HZ); if (i < c.values.length) out[j] = c.values[i]; }
    return out;
  };
  const range = (c) => { let lo = Infinity, hi = -Infinity; if (c) for (const v of c.values) { if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; };
  const unit = String(ch.speed?.unit || '').trim().toLowerCase();
  const speedScale = /^(m\/s|mps|m\/sec)$/.test(unit) ? 1 : /^(mph|mi\/h)$/.test(unit) ? .44704 : /^(km\/h|kmh|kph|km\/hr)$/.test(unit) ? 1/3.6 : null;
  if (speedScale == null) throw new Error('Unsupported or missing MoTeC speed unit');
  const speed = resample(ch.speed,t,t0,n,speedScale);
  const lapNum = hold(ch.lap);
  if (!finiteArray(lapNum) || !finiteArray(speed)) throw new Error('Incomplete MoTeC lap or speed channel');

  // круги: полный — между двумя сменами номера (первый и последний куски записи — выезд и заезд, они неполные)
  const edges = [0];
  for (let i = 1; i < n; i++) if (lapNum[i] !== lapNum[i - 1]) edges.push(i);
  edges.push(n);
  const segs = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const i0 = edges[k], i1 = edges[k + 1] - 1;
    if (i1 - i0 < 10) continue;
    segs.push({ num: lapNum[i0], i0, i1, complete: k > 0 && k + 2 < edges.length });
  }
  const dist = new Float32Array(n);
  for (const sg of segs) {
    let d = 0;
    for (let i = sg.i0; i <= sg.i1; i++) { dist[i] = d; d += speed[i] / HZ; }
    sg.len = d;
  }
  const full = segs.filter((sg) => sg.complete);
  const lens = full.map((sg) => sg.len).sort((a, b) => a - b);
  const trackLength = lens.length ? lens[lens.length >> 1] : 0;
  const observedDistance = Math.max(0, ...segs.map(sg => sg.len));
  for (const sg of full) if (sg.len > 0) {
    const k = trackLength / sg.len;
    for (let i = sg.i0; i <= sg.i1; i++) dist[i] *= k;
  }

  // GPS: у некоторых выгрузок координаты смещены (в образце широта около нуля), и восток по долготе растягивается: длину градуса
  // долготы подбираем так, чтобы длина круга по GPS совпала с длиной по скорости
  const lat = resample(ch.lat, t, t0, n, 1, 0, Float64Array, true), lon = resample(ch.lon, t, t0, n, 1, 0, Float64Array, true);
  if (ch.lat && ch.lon && full.length) {
    const R = 6378137, RAD = Math.PI / 180;
    const lat0 = lat[full[0].i0], lon0 = lon[full[0].i0];
    const pathLen = (f) => {
      let sum = 0;
      for (const sg of full) for (let i = sg.i0 + 1; i <= sg.i1; i++) sum += Math.hypot((lon[i] - lon[i - 1]) * RAD * R * f, (lat[i] - lat[i - 1]) * RAD * R);
      return sum;
    };
    const want = full.reduce((sum, sg) => sum + trackLength, 0);
    let lo = 0.2, hi = 1.5, f = Math.cos(lat0 * RAD);
    if (pathLen(lo) < want && pathLen(hi) > want) {
      for (let it = 0; it < 40; it++) { f = (lo + hi) / 2; if (pathLen(f) < want) lo = f; else hi = f; }
    }
    const k = f / Math.cos(lat0 * RAD);   // окно переводит долготу в метры через cos(широты): подгоняем под найденный множитель
    if (Math.abs(k - 1) > 0.02) for (let i = 0; i < n; i++) lon[i] = lon0 + (lon[i] - lon0) * k;
  }

  const steeringUnit=String(ch.steer?.unit||'').trim().toLowerCase();
  const useDeg = !!ch.steer && (/deg|rad/.test(steeringUnit) || range(ch.steer)>1) && (range(ch.steer)>1e-6 || !ch.steerPct);
  const pedal = (c) => {
    const unit=String(c?.unit||'').trim().toLowerCase();
    const scale=unit==='%'||unit==='percent'||unit==='pct' ? .01 :
      /^(ratio|fraction|0\.\.1|1)$/.test(unit) ? 1 : null;
    return resample(scale==null?null:c,t,t0,n,scale??1);
  };
  const steerScale=/rad/.test(steeringUnit)?-180/Math.PI:-1;   // в образце канал углов руля не заполнен: тогда берём руль в процентах от полного поворота
  const s = {
    meta: {
      source: 'lmu', file, car: head.vehicle || '', carId: head.vehicle || '', track: head.venue || '', trackConfig: '',
      trackId: `${head.venue || ''}|`, driver: head.driver || '', date: head.date, trackLength, observedDistance, trackLengthEstimated: trackLength > 0, steerEstimated: !useDeg, timeEstimated: !ch.time, redline: null, sectors: [], hz: HZ,
    },
    n, t, lat, lon, alt: null, dist, speed,
    thr: pedal(ch.thr), brk: pedal(ch.brk), clu: pedal(ch.clu),
    steer: useDeg ? resample(ch.steer, t, t0, n, steerScale) : resample(ch.steerPct, t, t0, n, -LMU_STEER_DEG / 100),
    gear: fixGear(hold(ch.gear), HZ), rpm: resample(ch.rpm, t, t0, n), pathLat: null, edge: null,
  };
  // время круга — по границам номера (шаг 1/50 с); лучший круг сверяем со сводкой .ldx, она точнее
  let fullIdx = 0;
  s.laps = segs.map((sg) => {
    const time = sg.complete ? (sg.i1 + 1 - sg.i0) / HZ : null;
    const lap = { num: sg.num, i0: sg.i0, i1: sg.i1, start: t[sg.i0], time, complete: sg.complete, pit: false, off: false, inc: 0, valid: sg.complete };
    if (sg.complete) {
      fullIdx++;
      if (ldx?.fastestLap === fullIdx && ldx.fastestTime && Math.abs(ldx.fastestTime - time) < 0.3) lap.time = ldx.fastestTime;
    }
    return lap;
  });
  return finish(s);
}

async function load(file) {
  const kind = kindOf(file);
  if (kind === 'iracing') return loadIracing(file);
  if (kind === 'lmu') return loadLmu(file);
  if (kind === 'motec') return loadMotec(file);
  throw new Error('неизвестный формат файла');
}

// Один круг для окна: ряды от линии до линии, время — от начала круга
function lapSlice(s, lapIndex) {
  const L = Number.isInteger(lapIndex) && lapIndex >= 0 ? s.laps[lapIndex] : null;
  if (!L) return null;
  const sl = (a) => (a ? a.slice(L.i0, L.i1 + 1) : null);
  const t = new Float32Array(L.i1 - L.i0 + 1);
  for (let i = 0; i < t.length; i++) t[i] = s.t[L.i0 + i] - L.start;
  return {
    meta: s.meta, lap: L, t,
    lat: sl(s.lat), lon: sl(s.lon), alt: sl(s.alt), yaw: sl(s.yaw), dist: sl(s.dist), speed: sl(s.speed), thr: sl(s.thr), brk: sl(s.brk),
    clu: sl(s.clu), steer: sl(s.steer), gear: sl(s.gear), rpm: sl(s.rpm), pathLat: sl(s.pathLat), edge: sl(s.edge),
  };
}

// ---------- трасса ----------

const R_EARTH = 6378137, RAD = Math.PI / 180;
const TRACK_STEP = 2; // м между точками осевой

// Осевая трассы через каждые 2 м: среднее полных кругов файла (засчитанных, если такие есть).
// iRacing краёв не пишет — ширину окно берёт из настройки. LMU пишет смещение от осевой (Path Lateral)
// и расстояние до края (Track Edge) — по ним восстанавливаем настоящую осевую и ширину в каждой точке.
function trackModel(s) {
  const L = s.meta.trackLength;
  let laps = s.laps.filter((l) => l.valid);
  if (!laps.length) laps = s.laps.filter((l) => l.complete);
  if (!(L >= 100 && L <= 100000) || !laps.length || !finiteArray(s.lat) || !finiteArray(s.lon)) return null;
  laps = laps.filter(l => s.dist[l.i0] <= L*.1 && s.dist[l.i1] >= L*.85);
  if (!laps.length) return null;
  const N = Math.max(10, Math.round(L / TRACK_STEP));
  const step = L / N;
  const lat0 = s.lat[laps[0].i0], lon0 = s.lon[laps[0].i0];
  const kx = RAD * R_EARTH * Math.cos(lat0 * RAD), ky = RAD * R_EARTH;
  const lmu = finiteArray(s.pathLat) && finiteArray(s.edge);

  // один круг на сетке дистанции: x, y (м), высота, смещение и край
  const resample = (l) => {
    const o = { x: new Float64Array(N), y: new Float64Array(N), z: new Float64Array(N), lat: new Float64Array(N), edge: new Float64Array(N) };
    // дистанция внутри круга должна только расти: мелкие откаты (разворот, шум) срезаем
    const dm = new Float64Array(l.i1 - l.i0 + 1);
    for (let q = 0; q < dm.length; q++) dm[q] = Math.max(q ? dm[q - 1] : 0, s.dist[l.i0 + q]);
    let i = l.i0;
    for (let k = 0; k < N; k++) {
      const d = k * step;
      while (i < l.i1 && dm[i + 1 - l.i0] < d) i++;
      const d0 = dm[i - l.i0], d1 = dm[Math.min(l.i1, i + 1) - l.i0];
      const f = d1 > d0 ? Math.min(1, Math.max(0, (d - d0) / (d1 - d0))) : 0;
      const j = Math.min(l.i1, i + 1);
      const mix = (a) => a[i] + (a[j] - a[i]) * f;
      o.x[k] = (mix(s.lon) - lon0) * kx;
      o.y[k] = (mix(s.lat) - lat0) * ky;
      o.z[k] = s.alt ? mix(s.alt) : 0;
      if (lmu) { o.lat[k] = mix(s.pathLat); o.edge[k] = mix(s.edge); }
    }
    return o;
  };
  const rs = laps.map(resample);
  const nrm = (r, k) => {
    const a = (k - 1 + N) % N, b = (k + 1) % N;
    const tx = r.x[b] - r.x[a], ty = r.y[b] - r.y[a];
    const m = Math.hypot(tx, ty) || 1;
    return [-ty / m, tx / m]; // нормаль влево по ходу
  };
  // знак смещения LMU выбираем по данным: с правильным знаком осевая получается гладкой
  let sign = 1;
  if (lmu) {
    const rough = (sg) => {
      let sum = 0;
      for (const r of rs) {
        const cx = new Float64Array(N), cy = new Float64Array(N);
        for (let k = 0; k < N; k++) { const [nx, ny] = nrm(r, k); cx[k] = r.x[k] - nx * sg * r.lat[k]; cy[k] = r.y[k] - ny * sg * r.lat[k]; }
        for (let k = 1; k < N - 1; k++) sum += (cx[k + 1] - 2 * cx[k] + cx[k - 1]) ** 2 + (cy[k + 1] - 2 * cy[k] + cy[k - 1]) ** 2;
      }
      return sum;
    };
    sign = rough(1) <= rough(-1) ? 1 : -1;
  }
  const cx = new Float64Array(N), cy = new Float64Array(N), cz = new Float64Array(N);
  const hl = new Float64Array(N), hr = new Float64Array(N), nl = new Float64Array(N), nr = new Float64Array(N);
  for (const r of rs) {
    for (let k = 0; k < N; k++) {
      let x = r.x[k], y = r.y[k];
      if (lmu) {
        const [nx, ny] = nrm(r, k);
        x -= nx * sign * r.lat[k]; y -= ny * sign * r.lat[k];
        const e = sign * r.edge[k];
        if (e > 0) { hl[k] += e; nl[k]++; } else if (e < 0) { hr[k] -= e; nr[k]++; }
      }
      cx[k] += x / rs.length; cy[k] += y / rs.length; cz[k] += r.z[k] / rs.length;
    }
  }
  let hwL = null, hwR = null;
  if (lmu) {
    hwL = new Float32Array(N); hwR = new Float32Array(N);
    for (let k = 0; k < N; k++) {
      const l = nl[k] ? hl[k] / nl[k] : 0, r = nr[k] ? hr[k] / nr[k] : 0;
      hwL[k] = l || r || 6; hwR[k] = r || l || 6;
    }
    // Плавный переход ширины на протяжении примерно 40 м. На незамкнутой
    // трассе края не должны смешиваться с противоположным концом записи.
    const closed = Math.hypot(cx[0] - cx[N - 1], cy[0] - cy[N - 1]) < 30;
    const w = Math.max(1, Math.round(20 / step));
    const smooth = (a) => {
      const o = new Float32Array(N);
      for (let k = 0; k < N; k++) {
        let sum = 0, weights = 0;
        for (let q = -w; q <= w; q++) {
          const j = closed ? (k + q + N) % N : Math.max(0, Math.min(N - 1, k + q));
          const weight = w + 1 - Math.abs(q);
          sum += a[j] * weight; weights += weight;
        }
        o[k] = sum / weights;
      }
      return o;
    };
    hwL = smooth(hwL); hwR = smooth(hwR);
  }
  const lat = new Float64Array(N), lon = new Float64Array(N);
  for (let k = 0; k < N; k++) { lat[k] = lat0 + cy[k] / ky; lon[k] = lon0 + cx[k] / kx; }
  const closed = Math.hypot(cx[0] - cx[N - 1], cy[0] - cy[N - 1]) < 30;
  return { step, lat, lon, alt: s.alt ? Float32Array.from(cz) : null, hwL, hwR, closed, laps: rs.length };
}

module.exports = { kindOf, describe, load, lapSlice, trackModel };
