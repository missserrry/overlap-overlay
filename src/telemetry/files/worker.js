// Utility-process telemetry reader/importer. All parser calls are isolated from
// Electron's main thread; a failed individual import never publishes a broken copy.
const S = require('./session');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { kindOf } = S;
const ARCHIVES = new Set(['.zip', '.7z', '.rar']);
const TELEMETRY_EXT = new Set(['.ibt', '.duckdb', '.ld', '.ldx']);
const MAX_ARCHIVE = 512 * 1024 * 1024, MAX_FILE = 2 * 1024 * 1024 * 1024;
const MAX_INPUTS = 256, MAX_ENTRIES = 256;
const regular = (file) => { try { const s = fs.lstatSync(file); return s.isFile() && !s.isSymbolicLink() ? s : null; } catch { return null; } };
const archiveKey = (name) => String(name).replace(/\\/g, '/').toLowerCase();
function safeName(name) {
  const clean = path.basename(String(name).replace(/\\/g, '/'));
  if (!clean || clean.length > 200 || /[<>:"/\\|?*\x00-\x1f]/.test(clean) || /[. ]$/.test(clean) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean)) throw new Error('Invalid telemetry filename');
  return clean;
}
function sidecars(file) {
  if (kindOf(file) === 'lmu') return [file + '.wal'];
  if (kindOf(file) === 'motec') return [file.replace(/\.ld$/i, '.ldx')];
  return [];
}
function signature(file) {
  return [file, ...sidecars(file)].map(f => {
    const s = regular(f); return s ? s.size + ':' + s.mtimeMs : '-';
  }).join('|');
}
function hashFile(file) {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(file, 'r'), buf = Buffer.alloc(1024 * 1024);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n)); return hash.digest('hex'); }
  finally { fs.closeSync(fd); }
}
function sameFiles(a, b) {
  const x = regular(a), y = regular(b);
  if (!x || !y || x.size !== y.size || hashFile(a) !== hashFile(b)) return false;
  return sidecars(a).every((f, i) => {
    const g = sidecars(b)[i], s = regular(f), t = regular(g);
    return !s && !t || !!s && !!t && s.size === t.size && hashFile(f) === hashFile(g);
  });
}
function copyRegular(src, dest) {
  const st = regular(src);
  if (!st || st.size < 1 || st.size > MAX_FILE) throw new Error('Empty, unsupported or oversized telemetry file');
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  const after = regular(src);
  if (!after || after.size !== st.size || after.mtimeMs !== st.mtimeMs) throw new Error('Input changed during import; retry when recording has finished');
}
function writeArchiveEntry(e, dest) {
  const data = e.read();
  if (!Buffer.isBuffer(data) || data.length < 1 || data.length > MAX_FILE) throw new Error('Empty or oversized telemetry archive entry');
  fs.writeFileSync(dest, data, { flag: 'wx' });
}
function publish(stage, refsDir, name) {
  // A pair is identical only when its main file and every required sidecar match.
  for (const n of fs.readdirSync(refsDir)) {
    if (path.extname(n).toLowerCase() !== path.extname(name).toLowerCase()) continue;
    const dest = path.join(refsDir, n);
    if (sameFiles(stage, dest)) return { file: dest, duplicate: true };
  }
  const parsed = path.parse(name);
  for (let i = 1; i <= 10000; i++) {
    const dest = path.join(refsDir, i === 1 ? name : parsed.name + ' (' + i + ')' + parsed.ext);
    if ([dest, ...sidecars(dest)].some(f => fs.existsSync(f))) continue;
    const created = [];
    try {
      // Publish sidecars before the recording itself so the scan sees a complete pair.
      const copy = (a,b) => { fs.copyFileSync(a,b,fs.constants.COPYFILE_EXCL); created.push(b); };
      sidecars(stage).forEach((a,j) => { if (regular(a)) copy(a,sidecars(dest)[j]); });
      copy(stage,dest);
      return { file: dest, duplicate: false };
    } catch (e) {
      for (const f of created) try { fs.unlinkSync(f); } catch { /* only our fresh files */ }
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new Error('No free filename in reference library');
}
async function importFiles(paths, refsDir) {
  if (!Array.isArray(paths) || paths.length > MAX_INPUTS) throw new Error('Too many telemetry inputs');
  fs.mkdirSync(refsDir, { recursive: true });
  const dir = fs.lstatSync(refsDir);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('Invalid reference library folder');
  const added = [], skipped = [], duplicates = [];
  const save = async (label, fill) => {
    let dir;
    try {
      const name = safeName(label);
      dir = fs.mkdtempSync(path.join(refsDir, '.import-'));
      const stage = path.join(dir,name);
      await fill(stage);
      const data = await S.load(stage); // validate real telemetry, not extension alone
      if (!(data.n > 1)) throw new Error('No telemetry samples');
      const result = publish(stage,refsDir,name);
      if (!added.includes(result.file)) added.push(result.file);
      if (result.duplicate) duplicates.push(result.file);
    } catch (e) { skipped.push(label + ' (' + e.message + ')'); }
    finally { if (dir) try { fs.rmSync(dir,{recursive:true,force:true}); } catch { /* cleanup only the newly created staging folder */ } }
  };
  for (const p of paths) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) { skipped.push('Invalid input path'); continue; }
    const ext = path.extname(p).toLowerCase();
    if (ARCHIVES.has(ext)) {
      try {
        const st = regular(p);
        if (!st || !st.size || st.size > MAX_ARCHIVE) throw new Error('Empty or oversized telemetry archive');
        const { readZip, readWith7z } = require('../../setups/installer');
        const buf = fs.readFileSync(p);
        const entries = ext === '.zip' ? readZip(buf) : await readWith7z(buf, ext, new Set([...TELEMETRY_EXT, '.wal']));
        const found = entries.filter(e => kindOf(e.name));
        if (!found.length || found.length > MAX_ENTRIES) throw new Error('No telemetry or too many entries in archive');
        // Compare full archive-relative paths; colliding basenames in distinct folders
        // must never attach another lap's XML summary.
        const byName = new Map();
        for (const e of entries) { const k=archiveKey(e.name); if (byName.has(k)) byName.set(k, null); else byName.set(k,e); }
        for (const e of found) {
          await save(e.name, async stage => {
            writeArchiveEntry(e,stage);
            const k = archiveKey(e.name);
            if (kindOf(stage) === 'motec') {
              const x=byName.get(k.replace(/\.ld$/, '.ldx')); if (x) writeArchiveEntry(x,sidecars(stage)[0]);
            } else if (kindOf(stage) === 'lmu') {
              const x=byName.get(k+'.wal'); if (x) writeArchiveEntry(x,sidecars(stage)[0]);
            }
          });
        }
      } catch(e) { skipped.push(path.basename(p) + ' (' + e.message + ')'); }
      continue;
    }
    if (ext === '.ldx' || ext === '.wal') continue; // sidecar travels with its recording
    if (!kindOf(p)) { skipped.push(path.basename(p) + ' (unsupported format)'); continue; }
    await save(path.basename(p),async stage => {
      copyRegular(p,stage);
      sidecars(p).forEach((src,i) => { if (regular(src)) copyRegular(src,sidecars(stage)[i]); });
      // Case where the original is already inside refs is covered by publish's identity check.
    });
  }
  return { added, skipped, duplicates, total: added.length + skipped.length };
}

const cache = new Map();
let cacheBytes = 0;
const KEEP_BYTES = 192 * 1024 * 1024;
async function session(file) {
  const st = regular(file);
  if (!st || st.size < 1) throw new Error('Telemetry file is unavailable');
  const version = signature(file);
  if (cache.has(file) && cache.get(file).version === version) {
    const old = cache.get(file); cache.delete(file); cache.set(file, old); return old.data;
  }
  if (cache.has(file)) { cacheBytes -= cache.get(file).bytes; cache.delete(file); }
  const data = await S.load(file), bytes = Object.values(data).reduce((sum,v)=>sum+(ArrayBuffer.isView(v)?v.byteLength:0),0);
  while (cache.size && (cache.size >= 2 || cacheBytes + bytes > KEEP_BYTES)) {
    const k=cache.keys().next().value; cacheBytes-=cache.get(k).bytes; cache.delete(k);
  }
  if (bytes <= KEEP_BYTES) { cache.set(file,{version,data,bytes}); cacheBytes+=bytes; }
  return data;
}
const lapInfo = (l,i) => ({ index:i,num:l.num,time:l.time,complete:l.complete,valid:l.valid,pit:l.pit,off:l.off,inc:l.inc });
async function handle(msg) {
  if (msg.op === 'import') return importFiles(msg.paths,msg.refsDir);
  if (msg.op === 'summary') {
    const info = await S.describe(msg.file), s = await session(msg.file);
    return {...info,trackLength:s.meta.trackLength,observedDistance:s.meta.observedDistance,
      trackLengthEstimated:!!s.meta.trackLengthEstimated,sectors:s.meta.sectors,available:s.meta.available,laps:s.laps.map(lapInfo)};
  }
  if (msg.op === 'lap') {
    const s = await session(msg.file), lap = S.lapSlice(s,msg.lap);
    if (!lap) throw new Error('Lap not found');
    return {...lap,lap:lapInfo(lap.lap,msg.lap)};
  }
  if (msg.op === 'track') {
    const s = await session(msg.file);
    return {...S.trackModel(s),trackLength:s.meta.trackLength,sectors:s.meta.sectors,source:s.meta.source};
  }
  throw new Error('Unknown telemetry operation');
}
if (process.parentPort) {
  let queue=Promise.resolve();
  process.parentPort.on('message',e=>{
    const msg=e.data || {};
    queue=queue.then(async()=>{
      try { process.parentPort.postMessage({id:msg.id,ok:true,data:await handle(msg)}); }
      catch(e) { process.parentPort.postMessage({id:msg.id,ok:false,error:String(e?.message||e)}); }
    });
  });
}
module.exports = { importFiles, handle, signature };
