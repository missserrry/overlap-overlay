// Manual integration check: node tests/standings-browser.cjs (requires local Chrome).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('node:http');
const WebSocket = require('ws');
const { startServer } = require('../src/server/server');
const { DemoSource } = require('../src/telemetry/demo');
const { buildRaceState } = require('../src/model/race');
const { buildStandings } = require('../src/model/standings');
const { buildRelative } = require('../src/model/relative');
const { buildInfo } = require('../src/model/info');
const { F } = require('../src/model/flags');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (port, url) => new Promise((resolve, reject) => {
  http.get({ hostname: '127.0.0.1', port, path: url }, (r) => {
    let body = ''; r.on('data', (d) => body += d); r.on('end', () => resolve(JSON.parse(body)));
  }).on('error', reject);
});
async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'overlap-standings-'));
  const server = await startServer({ port: 8913, demo: 'on' });
  const chrome = spawn(process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let ws;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; !fs.existsSync(portFile) && i < 100; i++) await delay(100);
    const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
    const tabs = await get(port, '/json/list');
    ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    let id = 0;
    const waiting = new Map(), errors = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails);
      const pending = waiting.get(msg.id);
      if (pending) { waiting.delete(msg.id); msg.error ? pending.reject(msg.error) : pending.resolve(msg.result); }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const key = ++id; waiting.set(key, { resolve, reject }); ws.send(JSON.stringify({ id: key, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const resize = (height, width = 440) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__sockets = []; window.WebSocket = class { constructor() { window.__sockets.push(this); } };' });
    const snap = { ...new DemoSource().read(), source: 'demo' };
    snap.vars.CarIdxSessionFlags[snap.vars.PlayerCarIdx] = F.disqualify | F.black | F.furled | F.repair;
    const race = buildRaceState(snap);
    const info = buildInfo(race);
    const standings = { ...buildStandings(race), info };
    const relative = { ...buildRelative(race), info };
    const frame = (model) => evaluate(`window.__sockets[0].onmessage({data:JSON.stringify({data:${JSON.stringify(model)}})})`);
    for (const [type, model] of [['standings', standings], ['relative', relative]]) {
      const tableWidth = type === 'standings' ? 480 : 440;
      await resize(640, tableWidth);
      await send('Page.navigate', { url: `http://127.0.0.1:8913/${type}/` });
      let ready = false;
      for (let i = 0; i < 100 && !ready; i++) { await delay(50); ready = await evaluate('!!window.__sockets?.[0]?.onmessage'); }
      assert.ok(ready, 'module loaded');
      await evaluate('document.fonts.ready.then(() => true)');
      await frame(model);
      for (const height of [640, 400, 260, 190, 130]) {
        await resize(height, tableWidth); await delay(80);
        const result = await evaluate(`(() => {
          const root = document.querySelector('.fit-root');
          const rows = document.querySelectorAll('${type === 'standings' ? '#left' : '#rows'} .row');
          return { type: '${type}', width: innerWidth, height: innerHeight, rows: rows.length, content: root.offsetHeight,
            scale: Number(getComputedStyle(document.documentElement).getPropertyValue('--scale')) };
        })()`);
        assert.ok(result.content <= height + 0.5, JSON.stringify(result));
        assert.ok(result.rows >= (type === 'standings' ? (height >= 190 ? 6 : 4) : (height >= 190 ? 4 : 3)), JSON.stringify(result));
        if (height === 640) { assert.equal(result.rows, 19); assert.equal(result.scale, 1); }
        console.log(JSON.stringify(result));
        if (type === 'standings' && height === 190) {
          const shot = await send('Page.captureScreenshot', { format: 'png' });
          const file = path.join(profile, 'standings-190.png');
          fs.writeFileSync(file, Buffer.from(shot.data, 'base64')); console.log('SCREENSHOT ' + file);
        }
      }
      if (type === 'standings') {
        await resize(640); await delay(80);
        const badgeState = () => evaluate(`(() => { const badges = [...document.querySelectorAll('#left .player .status-badge')]; return badges.map((e) => ({title:e.title,cls:e.className})); })()`);
        const shown = await badgeState();
        assert.equal(shown.length, 1); assert.ok(shown[0].cls.includes('status-dq'));
        await evaluate(`window.postMessage({svoyStandings:{statusBadges:false}}, location.origin)`); await delay(80);
        assert.equal(await evaluate("document.querySelectorAll('.status-badge').length"), 0);
        await evaluate(`window.postMessage({svoyStandings:{statusBadges:true}}, location.origin)`); await delay(80);
        assert.equal((await badgeState()).length, 1);
        assert.equal(await evaluate("document.querySelectorAll('#left .name .status-badge').length"),0);
        assert.ok(await evaluate("[...document.querySelectorAll('#left .row')].every(r=>r.querySelector('.status-slot') && r.querySelector('.status-slot').nextElementSibling.classList.contains('badge'))"));
        await evaluate(`window.postMessage({svoyColumns:['pos','name','lic','ir','delta','gap','best']}, location.origin)`);await delay(80);
        await resize(400,560);await delay(80);
        assert.ok(await evaluate("[...document.querySelectorAll('#left .row')].every(r=>r.querySelector('.status-slot').nextElementSibling.classList.contains('lic'))"));
        const beforeOUT=await evaluate("document.querySelector('#left .player .lic').getBoundingClientRect().x");
        const outModel=structuredClone(model);
        const outRow=outModel.classes.flatMap(c=>c.rows).find(r=>r.isFocused);
        outRow.isOutLap=true;
        await frame(outModel);
        assert.equal(await evaluate("document.querySelector('#left .player .status-slot').textContent"),'OUT');
        assert.equal(await evaluate("document.querySelectorAll('#left .player .status-badge').length"),0);
        assert.equal(await evaluate("document.querySelector('#left .player .lic').getBoundingClientRect().x"),beforeOUT);
        const styleModel=structuredClone(outModel);
        const rowsForStyles=styleModel.classes.flatMap(c=>c.rows);
        for(const row of rowsForStyles) if(!row.isFocused) row.status={};
        const first=styleModel.classes[0].rows;
        first[0].status={black:true}; first[1].status={repair:true}; first[2].status={dq:true};
        const slow=styleModel.classes[1].rows.find(r=>r.position===5);
        if(slow)slow.status={furled:true};
        await frame(styleModel);
        const styles=await evaluate(`(() => {
          const get=s=>{const e=document.querySelector(s),c=getComputedStyle(e);return{text:e.textContent,background:c.backgroundColor,border:c.borderTopWidth,shadow:c.boxShadow,width:e.offsetWidth,height:e.offsetHeight,color:c.color,scrollWidth:e.scrollWidth,clientWidth:e.clientWidth};};
          return{out:get('.status-out'),dq:get('.status-dq'),pen:get('.status-black'),slow:get('.status-furled'),repair:get('.status-repair')};
        })()`);
        for(const key of ['out','dq','pen','slow','repair']) {assert.equal(styles[key].background,'rgb(75, 79, 85)');assert.equal(styles[key].border,'0px');assert.ok(styles[key].scrollWidth<=styles[key].clientWidth);assert.equal(styles[key].width,styles.out.width);assert.equal(styles[key].height,styles.out.height);}
        assert.equal(styles.out.text,'OUT');assert.equal(styles.dq.text,'DQ');assert.equal(styles.pen.text,'PEN');assert.equal(styles.slow.text,'');
        assert.equal(styles.repair.text,'');assert.equal(styles.repair.shadow,'none');
        assert.equal(await evaluate("document.querySelectorAll('.status-slot svg').length"),0);
        assert.equal(await evaluate("getComputedStyle(document.querySelector('.status-repair-dot')).backgroundColor"),'rgb(255, 146, 31)');
        assert.equal(await evaluate("document.querySelectorAll('.status-furled .status-text').length"),0);
        const spacing=await evaluate("[...document.querySelectorAll('.status-text')].map(e=>{const t=e.getBoundingClientRect(),r=e.parentElement.getBoundingClientRect();return {left:t.left-r.left,right:r.right-t.right,top:t.top-r.top,bottom:r.bottom-t.bottom}})");
        assert.ok(spacing.every(s=>s.left>=4 && s.right>=4 && s.top>=3 && s.bottom>=3),JSON.stringify(spacing));
        const outShot=await send('Page.captureScreenshot',{format:'png'});
        const outFile=path.join(profile,'standings-status-out.png');
        fs.writeFileSync(outFile,Buffer.from(outShot.data,'base64'));console.log('SCREENSHOT '+outFile);
        await frame(model);
        assert.equal((await badgeState()).length,1);
        assert.equal(await evaluate("document.querySelector('#left .player .lic').getBoundingClientRect().x"),beforeOUT);
        await evaluate(`window.postMessage({svoyColumns:['pos','name','ir','delta','gap','best']}, location.origin)`);await delay(80);
        await resize(640,480);await delay(80);
        const emptyStatus = structuredClone(model);
        for (const c of emptyStatus.classes) for (const r of c.rows) delete r.status;
        await frame(emptyStatus);
        assert.equal(await evaluate("document.querySelectorAll('.status-badge').length"), 0);
      }
      await frame(null);
      await resize(200);
      await evaluate(`window.postMessage({svoyScale:0.8}, location.origin)`); await delay(80);
      assert.equal(await evaluate("document.querySelector('.fit-root').classList.contains('hidden')"), true);
      await frame(model);
      assert.equal(await evaluate("document.querySelector('.fit-root').classList.contains('hidden')"), false);
    }
    // Laps: the warning slot must keep the time in exactly the same position.
    async function openFixture(type, height = 240) {
      await resize(height);
      await send('Page.navigate', {url: `http://127.0.0.1:8913/${type}/`});
      for(let i=0;i<100;i++) {
        await delay(30);
        if(await evaluate('!!window.__sockets?.[0]?.onmessage')) return;
      }
      throw new Error('Fixture did not connect: '+type);
    }
    await openFixture('fuel',400);
    const fuelFixture = {active:true,kind:'race',fuel:20,tank:60,perLap:3,remLaps:10,lapPct:.5,onPitRoad:false};
    await frame(fuelFixture);
    await evaluate('document.fonts.ready.then(() => true)');
    const normalFuelSize = await evaluate("parseFloat(getComputedStyle(document.querySelector('.hero > b')).fontSize) / parseFloat(getComputedStyle(document.querySelector('.fuel')).fontSize)");
    await frame({...fuelFixture,fuel:3});
    assert.equal(await evaluate("document.querySelector('.hero > b').textContent"),'28.5L');
    assert.ok(await evaluate("document.querySelector('.fuel').classList.contains('pitnow')"));
    assert.equal(await evaluate("parseFloat(getComputedStyle(document.querySelector('.hero > b')).fontSize) / parseFloat(getComputedStyle(document.querySelector('.fuel')).fontSize)"),normalFuelSize);
    assert.ok(await evaluate("(() => {const r=document.querySelector('.fuel').getBoundingClientRect();return r.right<=innerWidth+.5 && r.bottom<=innerHeight+.5})()"));
    const fuelShot = await send('Page.captureScreenshot',{format:'png'});
    const fuelShotPath = path.join(profile,'fuel-pit-now.png');
    fs.writeFileSync(fuelShotPath,Buffer.from(fuelShot.data,'base64')); console.log('SCREENSHOT '+fuelShotPath);
    await evaluate(`window.postMessage({svoyFuel:{units:'gal'}},location.origin)`); await delay(40);
    assert.equal(await evaluate("document.querySelector('.hero > b').textContent"),'7.5gal');
    await frame({...fuelFixture,fuel:3,remLaps:40});
    assert.equal(await evaluate("document.querySelector('.hero > b').textContent"),'15.1gal');
    await frame({...fuelFixture,fuel:3,onPitRoad:true});
    assert.equal(await evaluate("document.querySelector('.fuel').classList.contains('pitnow')"),false);
    console.log('PASS: pit-now refuel amount stays large, correct liters/gallons and tank cap, fits window');

    await openFixture('rejoin');
    await frame({active:true,onTrack:true,speed:0,cars:[],close:false});
    assert.equal(await evaluate("document.querySelector('#root').classList.contains('hidden')"),false);
    await frame({active:false});
    assert.equal(await evaluate("document.querySelector('#root').classList.contains('hidden')"),true);
    await frame({active:true,onTrack:true,speed:0,cars:[],close:false});
    assert.equal(await evaluate("document.querySelector('#root').classList.contains('hidden')"),false);
    console.log('PASS: rejoin hides immediately when inactive and resumes after start');

    await openFixture('laps');
    const lapFixture = {active:true,current:35.5,best:89,last:91,predict:90,delta:1,leader:89,leaderIsYou:true,lastDirty:false};
    await frame(lapFixture);
    await evaluate('document.fonts.ready.then(() => true)');
    const timeBox = () => evaluate(`(() => {const r=document.querySelector('.last-lap b').getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()`);
    const beforeWarn = await timeBox();
    await frame({...lapFixture,lastDirty:true});
    assert.deepEqual(await timeBox(),beforeWarn);
    assert.equal(await evaluate("document.querySelectorAll('.last-lap .warn').length"),1);
    assert.equal(await evaluate("document.querySelectorAll('.pre .warn').length"),0);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.pre')).opacity"),'1');
    const lapShot = await send('Page.captureScreenshot',{format:'png'});
    const lapShotPath = path.join(profile,'laps-dirty.png');
    fs.writeFileSync(lapShotPath,Buffer.from(lapShot.data,'base64')); console.log('SCREENSHOT '+lapShotPath);
    await evaluate(`window.postMessage({svoyLaps:{'blocks.last':false}},location.origin)`); await delay(40);
    assert.equal(await evaluate("document.querySelectorAll('.last-lap').length"),0);
    assert.equal(await evaluate("document.querySelectorAll('.pre .warn').length"),1);
    const preBox = await evaluate("document.querySelector('.pre > span').getBoundingClientRect().x");
    await frame(lapFixture);
    assert.equal(await evaluate("document.querySelectorAll('.warn').length"),0);
    assert.equal(await evaluate("document.querySelector('.pre > span').getBoundingClientRect().x"),preBox);
    await frame({...lapFixture,last:null,lastDirty:null,predict:null,delta:null});
    assert.equal(await evaluate("document.querySelectorAll('.warn').length"),0);
    await evaluate(`window.postMessage({svoyLaps:{'blocks.last':true}},location.origin)`); await delay(40);
    await frame({...lapFixture,predict:null,delta:null});
    assert.equal(await evaluate("document.querySelector('.pre > span').textContent"),'1:31.000');
    await resize(120,280); await delay(40);
    assert.ok(await evaluate("document.querySelector('.laps').getBoundingClientRect().bottom <= innerHeight + 0.5"));
    console.log('PASS: LAST LAP warning, fixed slot, predictor fallback, no dimming or first-lap warning');

    await openFixture('sectors',100);
    const sectorFixture={active:true,sectors:3,idx:0,fill:.2,grace:true,clean:[true,true,true],prevClean:[true,false,true],
      times:[null,null,null],prevTimes:[30,31,30],sectorTime:2,
      refs:{best:{values:[null,null,null],prev:[.1,.2,.3],live:null}}};
    await frame(sectorFixture);
    assert.equal(await evaluate("document.querySelectorAll('.sec.stale').length"),2);
    assert.equal(await evaluate("document.querySelector('.sec:nth-child(3) .val').textContent"),'+0.300');
    assert.equal(await evaluate("document.querySelector('.sec.live .val').textContent"),'2.000');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.sec.stale .val')).opacity"),'0.5');
    assert.equal(await evaluate("document.querySelectorAll('.sec.stale.dirty').length"),1);
    const secShot=await send('Page.captureScreenshot',{format:'png'});
    const secShotPath=path.join(profile,'sectors-stale.png');
    fs.writeFileSync(secShotPath,Buffer.from(secShot.data,'base64')); console.log('SCREENSHOT '+secShotPath);
    await frame({...sectorFixture,grace:false});
    assert.equal(await evaluate("document.querySelectorAll('.sec.stale').length"),0);
    assert.equal(await evaluate("document.querySelector('.sec:nth-child(3) .val').textContent"),'–');
    await frame({...sectorFixture,sectors:8,idx:6,fill:.4,grace:false,times:Array(8).fill(30),clean:Array(8).fill(true),refs:{best:{values:Array(8).fill(.2),live:.1}}});
    const visible=await evaluate("(() => {const r=document.querySelector('.sec:nth-child(7)').getBoundingClientRect();return r.left>=-0.5 && r.right<=innerWidth+0.5})()");
    // Wait for the existing slide animation before testing its final position.
    if(!visible) await delay(500);
    assert.ok(await evaluate("(() => {const r=document.querySelector('.sec:nth-child(7)').getBoundingClientRect();return r.left>=-0.5 && r.right<=innerWidth+0.5})()"));
    console.log('PASS: final sector retained, stale expiry, raw sector fallback, dirty indication, 8-sector scrolling');

    // Render the real settings page with the Electron bridge represented by a local stub.
    const cfg = require('../src/main/config').load(path.join(profile, 'config'));
    cfg.gameChosen = true;
    const panelState = new (require('../src/main/state').LayoutState)(cfg, () => {}).snapshot();
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__panelSnapshot = ${JSON.stringify(panelState)};
      window.__actions = [];
      window.panelBridge = {
        onState(fn) { window.__pushPanel = fn; },
        getState: async () => window.__panelSnapshot,
        action(a) {
          window.__actions.push(a);
          if (a.type === 'app.set' && typeof a.freezePitProgress === 'boolean') {
            window.__panelSnapshot.cfg.freezePitProgress = a.freezePitProgress;
            window.__pushPanel(window.__panelSnapshot);
          }
        }
      };
    ` });
    await resize(900, 1200);
    await send('Page.navigate', { url: 'http://127.0.0.1:8913/panel/' });
    let panelReady = false;
    for (let i = 0; i < 100 && !panelReady; i++) {
      await delay(50);
      panelReady = await evaluate("!!document.querySelector('#ovList') || !!document.querySelector('#ovSettings') || !!document.querySelector('#card .ov-screen')");
    }
    await evaluate(`document.querySelector('[data-view="settings"]').click()`);
    assert.equal(await evaluate(`document.querySelector('[data-app="freezePitProgress"]').checked`), false);
    await evaluate(`document.querySelector('[data-app="freezePitProgress"]').click()`);
    assert.equal(await evaluate(`document.querySelector('[data-app="freezePitProgress"]').checked`), true);
    await evaluate(`document.querySelector('[data-app="freezePitProgress"]').click()`);
    assert.equal(await evaluate(`document.querySelector('[data-app="freezePitProgress"]').checked`), false);
    const actions = await evaluate('window.__actions.filter(a => typeof a.freezePitProgress === "boolean")');
    assert.deepEqual(actions.map((a) => [a.type, a.freezePitProgress]), [['app.set', true], ['app.set', false]]);
    console.log('PASS: settings page pit-freeze toggle defaults off and sends on/off actions');
    assert.deepEqual(errors, []);
    console.log('PASS: geometry, badge priority/toggle/missing telemetry, null resize/scale, data recovery, no runtime errors');
  } finally {
    ws?.close(); chrome.kill(); server.close();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
