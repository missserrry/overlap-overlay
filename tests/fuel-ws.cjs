// РЎРєРІРѕР·РЅР°СЏ РїСЂРѕРІРµСЂРєР°: СЃРµСЂРІРµСЂ РІ РґРµРјРѕ-СЂРµР¶РёРјРµ в†’ РєР°РЅР°Р» /ws/fuel в†’ РјРѕРґРµР»СЊ С‚РѕРїР»РёРІР° РѕС‚РґР°С‘С‚ РѕСЃРјС‹СЃР»РµРЅРЅС‹Р№ РєР°РґСЂ.
const { startServer } = require('../src/server/server');
const WebSocket = require('ws');

(async () => {
  const server = await startServer({ port: 8931, demo: 'on', rateHz: 30 });
  const url = `ws://127.0.0.1:${server.port}/ws/fuel`;
  const ws = new WebSocket(url);
  const timer = setTimeout(() => { console.error('С‚Р°Р№РјР°СѓС‚: РєР°РґСЂ РЅРµ РїСЂРёС€С‘Р»'); process.exit(1); }, 8000);

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    const m = msg.data || {};
    if (!m.active) return;
    clearTimeout(timer);
    const keys = ['fuel', 'tank', 'perLap', 'lapsOfFuel', 'remLaps', 'remBy', 'margin', 'confidence', 'fuelStatus'];
    for (const k of keys) if (!(k in m)) throw new Error(`РІ РєР°РґСЂРµ РЅРµС‚ РїРѕР»СЏ ${k}`);
    for (const [k, v] of Object.entries(m)) {
      if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`РЅРµС‡РёСЃР»Рѕ РІ ${k}: ${v}`);
    }
    console.log('РєР°РґСЂ СЃ /ws/fuel:', {
      fuel: m.fuel, tank: m.tank, perLap: m.perLap, source: m.source,
      remLaps: m.remLaps, remBy: m.remBy, confidence: m.confidence, fuelStatus: m.fuelStatus,
    });
    ws.close();
    server.close?.();
    process.exit(0);
  });
  ws.on('error', (e) => { console.error('ws error:', e.message); process.exit(1); });
})();

