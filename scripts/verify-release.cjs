// Verify a local Windows release and prepare its manual-upload bundle.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const asar = require('@electron/asar');
const yaml = require('js-yaml');
const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const dir = path.join(root, 'dist', `release-${version}`);
const app = path.join(dir, 'win-unpacked', 'resources', 'app.asar');
const hash = (file, algorithm, encoding = 'hex') => crypto.createHash(algorithm).update(fs.readFileSync(file)).digest(encoding);
let count = 0;
const expectedRuntime = new Set();
function verifyTree(rel) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const name = path.join(rel, e.name);
    if (e.isDirectory()) verifyTree(name);
    else { assert.deepEqual(asar.extractFile(app, name), fs.readFileSync(path.join(root, name)), name); count++; expectedRuntime.add(name.replace(/\\/g, '/')); }
  }
}
verifyTree('src'); verifyTree('overlays');
assert.equal(JSON.parse(asar.extractFile(app, 'package.json')).version, version);
const entries = asar.listPackage(app);
const actualRuntime = new Set(entries.map(p => p.replace(/\\/g, '/').replace(/^\/+/, '')).filter(p => /^(src|overlays)\//.test(p) && !asar.statFile(app,p.split('/').join(path.sep)).files));
assert.deepEqual([...actualRuntime].sort(), [...expectedRuntime].sort(), 'ASAR runtime reverse tree differs');
assert.ok(![...actualRuntime].some(p => /^overlays\/sr\//i.test(p) || /^src\/model\/sr(?:math|Corners.*)?\.(?:js|json)$/i.test(p)), 'obsolete SR estimator in package');

assert.ok(!entries.some(p => /[\\/](tests|docs|scripts)[\\/]|DeepSeek-Harness/i.test(p)));
const update = yaml.load(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'));
assert.equal(update.version, version);
assert.equal(update.path, `Overlap-Setup-${version}.exe`);
for (const f of update.files) {
  const file = path.join(dir, f.url);
  assert.equal(f.sha512, hash(file, 'sha512', 'base64'));
  assert.equal(f.size, fs.statSync(file).size);
}
assert.equal(update.sha512, hash(path.join(dir, update.path), 'sha512', 'base64'));
const smokeCode = `
  const path=require('path'), assert=require('assert/strict');
  const app=${JSON.stringify(app)};
  const load=p=>require(path.join(app,p));
  load('node_modules/koffi'); load('node_modules/@duckdb/node-api');
  let now=1700000000000; Date.now=()=>now;
  const demo=new (load('src/telemetry/demo').DemoSource)();
  const build=load('src/model/race').buildRaceState;
  const events=[]; const clock=new (load('src/model/lapclock').LapClock)(s=>events.push(s));
  const completed=[]; const seenLaps=new Set();
  for(let i=0;i<5000 && completed.length<2;i++) {
    now+=100; const snap={...demo.read(),source:'demo'}; const race=build(snap);
    const s=clock.tick(race);
    if(s.last?.complete && !seenLaps.has(s.last.lap)) {
      seenLaps.add(s.last.lap); const sum=s.last.sectors.reduce((a,b)=>a+b,0);
      assert.ok(Math.abs(sum-s.last.time)<1e-7);
      completed.push({lap:s.last.lap,time:s.last.time,sectorSum:sum,clean:s.last.clean});
    }
  }
  assert.equal(completed.length,2); assert.deepEqual(completed.map(x=>x.lap),[12,13]); assert.ok(events.length>0);
  const rejoin=load('src/model/rejoin').buildRejoin;
  assert.equal(rejoin({kind:'race',vars:{SessionState:3}}).active,false);
  console.log(JSON.stringify({version:load('package.json').version,electron:process.versions.electron,nativeModules:'koffi + DuckDB loaded',completed,diagnosticEvents:events.length,rejoinPreRaceHidden:true}));
`;
const smoke = spawnSync(path.join(dir,'win-unpacked','Overlap.exe'), ['-e',smokeCode], {
  env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}, windowsHide:true, encoding:'utf8',timeout:30000,
});
assert.equal(smoke.status,0,smoke.error?.message || smoke.stderr || smoke.stdout);
const smokeResult=JSON.parse(smoke.stdout.trim());
fs.writeFileSync(path.join(dir,'smoke-result.json'),JSON.stringify(smokeResult,null,2)+'\n');
const assets = [`Overlap-Setup-${version}.exe`, `Overlap-Setup-${version}.exe.blockmap`, `Overlap-${version}-portable.exe`, 'latest.yml'];
fs.writeFileSync(path.join(dir,'SHA256SUMS.txt'),assets.map(name=>`${hash(path.join(dir,name),'sha256')}  ${name}`).join('\n')+'\n');
assets.push('SHA256SUMS.txt');
const upload=path.join(dir,'github-release'); fs.mkdirSync(path.join(upload,'assets'),{recursive:true});
for(const name of assets) {
  fs.copyFileSync(path.join(dir,name),path.join(upload,'assets',name));
  assert.equal(hash(path.join(dir,name),'sha256'),hash(path.join(upload,'assets',name),'sha256'));
}
const notes=fs.readFileSync(path.join(root,`release-notes-${version}.md`));
fs.writeFileSync(path.join(dir,`release-notes-${version}.md`),notes);
fs.writeFileSync(path.join(upload,'release-notes.md'),notes);
const result={version,verifiedAt:new Date().toISOString(),sourceFilesVerified:count,reverseRuntimeVerified:actualRuntime.size,retiredSrAssetsAbsent:true,updateSha512Verified:true,releaseAssets:assets,smoke:smokeResult};
fs.writeFileSync(path.join(dir,'release-verification.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
