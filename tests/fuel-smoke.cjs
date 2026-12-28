// РЎРјРѕСѓРє: РїСЂРѕРіРѕРЅ buildFuel РЅР° РґРµРјРѕ-РёСЃС‚РѕС‡РЅРёРєРµ (С‚Р°Р№РјРѕРІР°СЏ РіРѕРЅРєР°, SessionLapsTotal = 32767).
const { DemoSource } = require('../src/telemetry/demo');
const { buildRaceState } = require('../src/model/race');
const { buildFuel, setFuelStore } = require('../src/model/fuel');

setFuelStore(null);
const demo = new DemoSource();
let ok = 0;
let last = null;

for (let i = 0; i < 400; i++) {
  const snap = demo.read();
  const race = buildRaceState(snap);
  const m = buildFuel(race);
  if (!m || !m.active) continue;
  ok++;
  last = m;
  for (const [k, val] of Object.entries(m)) {
    if (typeof val === 'number' && !Number.isFinite(val)) throw new Error(`РЅРµС‡РёСЃР»Рѕ РІ ${k}: ${val}`);
  }
}

if (!ok) throw new Error('buildFuel РЅРё СЂР°Р·Сѓ РЅРµ Р±С‹Р» Р°РєС‚РёРІРµРЅ РЅР° РґРµРјРѕ');
console.log('РєР°РґСЂРѕРІ СЃ РјРѕРґРµР»СЊСЋ:', ok);
console.log('РїРѕСЃР»РµРґРЅРёР№ РєР°РґСЂ:', {
  remLaps: last.remLaps, remBy: last.remBy, perLap: last.perLap, source: last.source,
  lapsOfFuel: last.lapsOfFuel, fuelToFinish: last.fuelToFinish, confidence: last.confidence,
  fuelStatus: last.fuelStatus, tank: last.tank,
});

