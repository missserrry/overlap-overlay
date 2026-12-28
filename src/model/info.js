// Сводка для шапки и подвала оверлеев: сессия, свои круги, погода, топливо, температуры.
// Считается один раз за тик и уходит и Relative, и Standings; что из этого показывать — решает сам оверлей.
const {canonicalOwnView,ownHud,matchedFuel,finishInfo}=require('./finish-info');
const {bool,lapNumber}=require('./own-telemetry');
const {extractWeather}=require('./weather-data');

// Fuel is observed once per raw server tick by FuelTracker; subscribers do not mutate it.

const num = (v) => (Number.isFinite(v) ? v : null);

function buildInfo(race, fuelFrame = race.fuelFrame) {
  race=canonicalOwnView(race);
  const { vars = {}, ref, session, classes } = race;
  const cls = ref ? classes.get(ref.classId) : null;
  const hud=ownHud(race),observed=matchedFuel(race,fuelFrame,hud),finish=finishInfo(race,fuelFrame,hud);
  const fuel=observed?.summary??null,own=hud.ownFresh;
  const imperial = vars.DisplayUnits === 0;
  const weather=race.weather??extractWeather(vars,race.source);
  return {
    kind: race.kind,
    referenceMode:ref?(ref.carIdx===vars.PlayerCarIdx&&bool(vars.IsReplayPlaying)!==true?'own':'view'):null,
    sessionName: race.sessionName,
    elapsed: session.elapsed, remain: session.remain, total: session.total, lapsTotal: session.lapsTotal,
    sof: cls ? cls.sof : race.sof,
    sofEstimated:(cls?cls.sofEstimated:race.sofEstimated)===true,
    incidents: own?lapNumber(vars.PlayerCarMyIncidentCount):null, incidentLimit: race.incidentLimit,
    ...finish,
    pos: ref?.overallPos??null,
    classPos: ref?.classPos ?? null,
    classSize: cls?.cars.length ?? null,
    drivers: race.cars.length,
    posChange: ref?.posChange ?? null,
    irDelta: ref?.iratingDelta ?? null,
    iratingEstimated:ref?.iratingEstimated===true,
    iratingEligibility:ref?.iratingEligibility??null,
    last: ref?.lastLap ?? null,
    best: ref?.bestLap ?? null,
    delta: own&&hud.native&&bool(vars.LapDeltaToBestLap_OK)===true?num(vars.LapDeltaToBestLap):null,
    deltaReference:own&&hud.native&&bool(vars.LapDeltaToBestLap_OK)===true&&num(vars.LapDeltaToBestLap)!=null?'overall-best':null,
    ...weather,
    fuel, oil:own?num(vars.OilTemp):null, water:own?num(vars.WaterTemp):null, brakeBias:own?num(vars.dcBrakeBias):null,
    imperial,
  };
}

module.exports = { buildInfo };
