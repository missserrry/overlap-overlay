// Модель Relative: машины рядом на трассе (впереди/позади), отрыв во времени.
// Отдаём с запасом — сколько строк влезет, решает оверлей по высоте окна.

const { trackLengthM } = require('./common');
const { signedArc, validPct, passage, absoluteProgress } = require('./progress');
const {canonicalOwnView,finishInfo,ownHud}=require('./finish-info');

function buildRelative(race, opts = {}) {
  race=canonicalOwnView(race);
  const ahead = opts.carsAhead ?? 10;
  const behind = opts.carsBehind ?? 10;
  const ref = race.ref;
  if (!ref || !ref.inWorld || !validPct(ref.lapDistPct)) return { ...header(race), rows: [] };

  const length = trackLengthM(race);
  const around = [];
  for (const c of race.cars) {
    if (!c.inWorld || c === ref || !validPct(c.lapDistPct)) continue;
    const d = signedArc(c.lapDistPct - ref.lapDistPct);
    const measure = passage(race.progressTracker, d > 0 ? c : ref, d > 0 ? ref : c, Math.abs(d), race.vars?.SessionTime);
    around.push({ car: c, d, measure });
  }

  const front = around.filter((x) => x.d > 0).sort((a, b) => a.d - b.d).slice(0, ahead).reverse();
  const back = around.filter((x) => x.d <= 0).sort((a, b) => b.d - a.d).slice(0, behind);

  const rows = [
    ...front.map((x) => row(x.car, x.measure, x.d, ref, race, length)),
    row(ref, { gap: 0, estimated: false }, 0, ref, race, length),
    ...back.map((x) => row(x.car, x.measure, x.d, ref, race, length)),
  ];
  return { ...header(race), rows };
}

function row(car, measure, d, ref, race, length) {
  // В гонке подсвечиваем машины на другом круге: впереди по кругу (красный) или отстающие (синий)
  let lapState='same',lapDiff=0;
  if(race.kind==='race'&&car!==ref){
    const a=absoluteProgress(car),b=absoluteProgress(ref);
    if(a==null||b==null){lapState='unknown';lapDiff=null;}
    else{lapDiff=Math.round(a-b-d)||0;if(lapDiff>0)lapState='ahead';else if(lapDiff<0)lapState='behind';}
  }
  return {
    carIdx: car.carIdx,
    position: car.classPos,
    number: car.number,
    brand: car.brand,
    tire: car.tire,
    posChange: car.posChange,
    lastLap: car.lastLap,
    bestLap: car.bestLap,
    name: car.name,
    classId: car.classId,
    classColor: car.classColor,
    className: car.className,
    license: car.license,
    irating: car.irating,
    iratingDelta: car.iratingDelta ?? null,
    iratingEstimated:car.iratingEstimated===true,
    positionSource:car.classPosSource??null,
    officialPosition:car.classPosOfficial??null,
    gap: measure.gap,                       // seconds: measured passage interval or a labelled estimate
    estimated: measure.estimated,
    gapObservedAt:Number.isFinite(measure.gap)&&Number.isFinite(race.vars?.SessionTime)?race.vars.SessionTime:null,
    frontCrossedAt:Number.isFinite(measure.gap)&&!measure.estimated&&Number.isFinite(race.vars?.SessionTime)?race.vars.SessionTime-measure.gap:null,
    distanceM: d === 0 ? 0 : length > 0 ? Math.abs(d) * length : null,
    isPlayer: car === ref,
    onPitRoad: car.onPitRoad,
    lapState,
    lapDiff,                 // > 0 — машина на столько кругов впереди вас, < 0 — позади
    behind: d <= 0,          // машина сзади (может догнать)
  };
}

function header(race) {
  const ref = race.ref;
  const cls = ref ? race.classes.get(ref.classId) : null;
  return {
    kind: race.kind,
    sessionName: race.sessionName,
    sof: cls ? cls.sof : race.sof,
    sofEstimated:(cls?cls.sofEstimated:race.sofEstimated)===true,
    incidents:ownHud(race).ownFresh?race.incidents:null,
    incidentLimit: race.incidentLimit,
    session: race.session,
    ...finishInfo(race),
    classPos: ref?.classPos ?? null,
    classSize: cls?.cars.length ?? null,
  };
}

// Сколько кругов будет в гонке на время: проехано + оставшееся время / темп лидера
function estimateTotalLaps(race){return finishInfo(canonicalOwnView(race)).lapsEstimate;}

module.exports = { buildRelative, estimateTotalLaps };

