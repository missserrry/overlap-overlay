// Общие помощники для моделей оверлеев: пилоты, классы, лицензии, сессия.
const { brandInfo } = require('./brands');

// Переменные телеметрии, которые читаем каждый тик
const TELEMETRY_VARS = [
  'PlayerCarIdx', 'CamCarIdx', 'Lap', 'LapCompleted', 'LapDistPct', 'PlayerTrackSurface', 'OnPitRoad', 'SessionNum', 'SessionTime', 'SessionTimeRemain', 'SessionTimeTotal',
  'SessionLapsRemainEx', 'SessionLapsTotal', 'SessionState', 'IsOnTrack', 'IsInGarage', 'IsReplayPlaying',
  'PlayerCarMyIncidentCount', 'PlayerCarDriverIncidentCount', 'LoadNumTextures', 'PlayerCarTowTime', 'PitSvFlags',
  'CarIdxLapDistPct', 'CarIdxLap', 'CarIdxLapCompleted', 'CarIdxEstTime', 'CarIdxPosition',
  'CarIdxClassPosition', 'CarIdxF2Time', 'CarIdxBestLapTime', 'CarIdxLastLapTime',
  'CarIdxOnPitRoad', 'CarIdxTrackSurface', 'CarIdxClass', 'CarIdxTireCompound', 'CarIdxSessionFlags',
  'AirTemp', 'TrackTempCrew', 'TrackTemp', 'TrackWetness', 'Precipitation', 'RelativeHumidity', 'FogLevel', 'WindDir', 'WindVel',
  'SessionTimeOfDay', 'LapDeltaToBestLap', 'FuelLevel', 'OilTemp', 'WaterTemp', 'dcBrakeBias', 'DisplayUnits', 'YawNorth', 'SessionFlags', 'CarLeftRight',
  'LapDeltaToBestLap_OK', 'LapDeltaToSessionLastlLap', 'LapDeltaToSessionLastlLap_OK', 'LapDeltaToSessionLastLap', 'LapDeltaToSessionLastLap_OK', 'FuelUsePerHour', 'FuelLevelPct', 'PitSvFuel', 'LapCurrentLapTime', 'LapBestLap', 'LapBestLapTime', 'LapLastLapTime', 'LapDeltaToSessionBestLap', 'LapDeltaToSessionBestLap_OK', 'LapDeltaToOptimalLap', 'LapDeltaToOptimalLap_OK',
  'Gear', 'RPM', 'Speed', 'Throttle', 'Brake', 'Clutch', 'SteeringWheelAngle', 'BrakeABSactive', 'ShiftIndicatorPct', 'EngineWarnings',
];

// Цвета лицензий: [основной (буква), тёмный (рейтинг)]
const LICENSE_COLORS = {
  R: ['#DC2626', '#7F1D1D'],
  D: ['#EA580C', '#7C2D12'],
  C: ['#CA8A04', '#713F12'],
  B: ['#65A30D', '#365314'],
  A: ['#2563EB', '#1E3A8A'],
  P: ['#3F3F46', '#18181B'],
  W: ['#3F3F46', '#18181B'],
};

function hexColor(value, fallback = '#ffffff') {
  if (value == null || value === '') return fallback;
  const n = typeof value === 'number' ? value : parseInt(String(value).replace(/^0x/i, ''), 16);
  if (!Number.isFinite(n)) return fallback;
  return '#' + n.toString(16).padStart(6, '0').slice(-6);
}

function parseLicense(licString) {
  // Native LicString carries the actual class and safety rating; absence or
  // malformed values are not a Rookie zero. iRacing SR ranges 0.00..4.99.
  if(typeof licString!=='string')return null;
  const match=licString.trim().match(/^(R|D|C|B|A|PWC|P|WC|W)\s+(\d(?:\.\d{1,2})?)$/i);
  if(!match)return null;
  const rank=Number(match[2]);if(!Number.isFinite(rank)||rank<0||rank>4.99)return null;
  const raw=match[1].toUpperCase(),letter=raw==='PWC'?'P':raw==='WC'?'W':raw;
  const [bg,dark]=LICENSE_COLORS[letter];
  return {name:letter,nativeClass:raw,safetyRating:rank,safetyRank:(Math.floor(rank*10+1e-6)/10).toFixed(1),bgColor:bg,darkBgColor:dark};
}
function validIrating(x){
  if(typeof x==='string'&&/^\d+$/.test(x.trim()))x=Number(x);
  return Number.isSafeInteger(x)&&x>0?x:null;
}

// Длина трассы в метрах из WeekendInfo.TrackLength ("5.91 km" или "3.67 mi"); null, если не разобрать
function trackLengthM(race) {
  const text = String(race.trackLength || '');
  const n = parseFloat(text);
  if (!Number.isFinite(n)) return null;
  return /mi/i.test(text) ? n * 1609.344 : n * 1000;
}

function formatIrating(ir) {
  if (!ir || ir <= 0) return '';
  return ir >= 1000 ? (ir / 1000).toFixed(1) + 'k' : String(ir);
}

// Индекс пилотов из сессионного YAML: carIdx -> пилот
function driverIndex(session) {
  const map = new Map();
  const drivers = session?.DriverInfo?.Drivers || [];
  for (const d of drivers) {
    if(d.CarIsPaceCar===true||d.CarIsPaceCar===1||d.IsSpectator===true||d.IsSpectator===1||!Number.isSafeInteger(d.CarIdx)||d.CarIdx<0)continue;
    map.set(d.CarIdx, {
      carIdx: d.CarIdx,
      userId: Number.isSafeInteger(d.UserID) && d.UserID > 0 ? d.UserID : Number.isSafeInteger(d.DriverUserID) && d.DriverUserID > 0 ? d.DriverUserID : null,
      vehicleId: Number.isSafeInteger(d.NativeVehicleID) && d.NativeVehicleID>=0 ? d.NativeVehicleID : null,
      nativeCarId: Number.isSafeInteger(d.CarID) && d.CarID>=0 ? d.CarID : null,
      name: String(d.UserName ?? '').trim(),
      team: String(d.TeamName ?? '').trim(),
      number: String(d.CarNumber ?? ''),
      classId: d.CarClassID,
      className: String(d.CarClassShortName || d.CarScreenNameShort || '').trim(),
      classColor: hexColor(d.CarClassColor),
      classRelSpeed: Number(d.CarClassRelSpeed) || 0,
      classEstLap: Number(d.CarClassEstLapTime) || 0,
      irating: validIrating(d.IRating),
      license: parseLicense(d.LicString),
      isAI: d.CarIsAI===true||d.CarIsAI===1||d.IsAI===true||d.IsAI===1,
      carId: String(d.CarPath || '').trim(),
      brand: brandInfo(d.CarPath, d.CarScreenName),
    });
  }
  return map;
}

function currentSession(session, sessionNum) {
  const list = session?.SessionInfo?.Sessions || [];
  return list.find((s) => s.SessionNum === sessionNum) || list[list.length - 1] || null;
}

function sessionKind(sess) {
  const t = String(sess?.SessionType || '').toLowerCase();
  if (t.includes('race')) return 'race';
  if (t.includes('qual')) return 'qualify';
  if (t.includes('practice') || t.includes('warmup')) return 'practice';
  return 'other';
}

function sessionLetter(kind) {
  return { race: 'R', qualify: 'Q', practice: 'P' }[kind] || 'T';
}

// "2700.0000 sec" -> 2700, "7 min" -> 420, "1 hr 30 min" -> 5400, "unlimited" -> null (число без единицы — секунды)
function parseSessionTime(str) {
  const text = String(str ?? '').toLowerCase();
  const parts = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?\b/g)];
  if (!parts.length) return null;
  let sum = 0;
  for (const [, n, unit = 's'] of parts) {
    sum += parseFloat(n.replace(',', '.')) * (unit[0] === 'h' ? 3600 : unit[0] === 'm' ? 60 : 1);
  }
  return Number.isFinite(sum) ? sum : null;
}

// Машина, относительно которой считаем (своя или камера при просмотре повтора/споттинге)
function referenceCar(vars) {
  const player = vars.PlayerCarIdx;
  const inWorld = (idx) => idx >= 0 && (vars.CarIdxTrackSurface?.[idx] ?? -1) !== -1;
  if (!vars.IsReplayPlaying && inWorld(player)) return player;
  if (inWorld(vars.CamCarIdx)) return vars.CamCarIdx;
  return player;
}

// Что происходит в симе — для выбора раскладки и видимости оверлеев
function simContext(snap) {
  const { vars = {}, session } = snap;
  const me = (session?.DriverInfo?.Drivers || []).find((d) => d.CarIdx === session?.DriverInfo?.DriverCarIdx);
  const sess = currentSession(session, vars.SessionNum);
  const onTrack = !!vars.IsOnTrack;
  const inGarage = !!vars.IsInGarage;
  return {
    car: String(me?.CarScreenName || ''),
    carClass: String(me?.CarClassShortName || ''),
    category: String(session?.WeekendInfo?.Category || '').toLowerCase().replace(/\s+/g, ''),
    track: String(session?.WeekendInfo?.TrackDisplayName || ''),
    session: sessionKind(sess),
    onTrack,
    inGarage,
    spotting: !onTrack && !inGarage,
  };
}

function strengthOfField(iratings) {
  const list = iratings.map(validIrating);
  if (!list.length || list.some(x=>x==null)) return null;
  const br = 1600 / Math.LN2;
  const floor=Math.min(...list);
  const sum=list.reduce((s,r)=>s+Math.exp(-(r-floor)/br),0);
  return Math.round(floor+br*Math.log(list.length/sum));
}

module.exports = {
  TELEMETRY_VARS, driverIndex, currentSession, sessionKind, sessionLetter, parseSessionTime,
  referenceCar, strengthOfField, validIrating, parseLicense, formatIrating, trackLengthM, hexColor, simContext, tireNames, tireInfo, LICENSE_COLORS,
};

// Шины: индекс состава из телеметрии (CarIdxTireCompound) + названия составов из YAML (DriverInfo.DriverTires)
const TIRE_COLORS = { S: '#E5483D', M: '#F2C230', H: '#F2F2F2', W: '#3B82F6', I: '#34B36B', D: '#BDBDBD' };
function tireNames(session) {
  const map = new Map();
  for (const t of session?.DriverInfo?.DriverTires || []) map.set(Number(t.TireIndex), String(t.TireCompoundType || '').trim());
  // У машины один сухой состав (как у GT3): iRacing называет его Hard, но выбора нет — показываем просто «сухие» (D)
  const slicks = [...map.values()].filter((n) => !/^(wet|inter)/i.test(n));
  map.single = slicks.length <= 1;
  return map;
}
function tireInfo(idx, names) {
  if (idx == null || idx < 0) return null;
  const name = names.get(idx) || '';
  const n = name.toLowerCase();
  const code = names.single && /^(hard|med|soft)/.test(n) ? 'D' : n.startsWith('wet') ? 'W' : n.startsWith('inter') ? 'I' : n.startsWith('dry') ? 'D'
    : n.startsWith('soft') ? 'S' : n.startsWith('med') ? 'M' : n.startsWith('hard') ? 'H'
    : n.startsWith('prim') ? 'P' : n.startsWith('alt') ? 'A' : (name.charAt(0).toUpperCase() || String(idx));
  return { code, name: name || `Состав ${idx}`, color: TIRE_COLORS[code] || '#BDBDBD' };
}
