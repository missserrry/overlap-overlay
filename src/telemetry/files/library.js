// Библиотека телеметрии для окна «Телеметрия»: где лежат файлы, что в них (машина, трасса, круги) и чтение кругов.
//   iRacing — Документы\iRacing\telemetry\*.ibt (пишутся сами при irsdkAutoLogDisk=1 или по Alt+L);
//   LMU     — <папка игры>\UserData\Telemetry\*.duckdb (игра пишет сама, если включена запись телеметрии);
//   Эталоны — файлы, которые пользователь перетащил сам (телеметрия сетаперов и т. п.): копируем к себе в userData.
// Описание файлов кешируется в telemetry-index.json по размеру и дате изменения: повторный запуск ничего не перечитывает.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { utilityProcess } = require('electron');
const { kindOf } = require('./session');

const LMU_SUB = path.join('steamapps', 'common', 'Le Mans Ultimate', 'UserData', 'Telemetry');
const INDEX_VERSION = 2;
const sidecars = (file) => kindOf(file) === 'lmu' ? [file + '.wal'] :
  kindOf(file) === 'motec' ? [file.replace(/\.ld$/i, '.ldx')] : [];
const regular = (file) => { try { const s = fs.lstatSync(file); return s.isFile() && !s.isSymbolicLink() ? s : null; } catch { return null; } };
const signature = (file) => [file,...sidecars(file)].map(f => { const s=regular(f);return s?s.size+':'+s.mtimeMs:'-'; }).join('|');
const samePath = (a,b) => process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

class TelemetryLibrary {
  /**
   * @param {object} o
   * @param {string} o.documents  папка «Документы»
   * @param {string} o.userData   папка настроек приложения
   * @param {() => void} o.onChange  список файлов или их описание поменялись
   */
  constructor({ documents, userData, onChange }) {
    this.iracingDir = path.join(documents, 'iRacing', 'telemetry');
    this.refsDir = path.join(userData, 'telemetry-refs');
    this.indexFile = path.join(userData, 'telemetry-index.json');
    this.onChange = onChange || (() => {});
    this.lmuDirs = [];
    this.index = this.loadIndex();
    this.files = [];      // [{ file, group: 'iracing'|'lmu'|'refs', size, mtime }]
    this.scanning = false;
    this.worker = null;
    this.pending = new Map();
    this.seq = 0;
  }

  loadIndex() {
    try {
      const j = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (j.version === INDEX_VERSION && j.files && typeof j.files === 'object' && !Array.isArray(j.files)) return Object.assign(Object.create(null),j.files);
    } catch { /* индекса ещё нет */ }
    return Object.create(null);
  }

  saveIndex() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try { const tmp = this.indexFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ version: INDEX_VERSION, files: this.index })); fs.renameSync(tmp,this.indexFile); } catch (e) { console.warn('[telemetry] индекс не сохранён:', e.message); }
    }, 500);
  }

  // ---------- процесс-читатель ----------

  call(msg) {
    if (!this.worker) {
      this.worker = utilityProcess.fork(path.join(__dirname, 'worker.js'), [], { serviceName: 'Overlap Telemetry' });
      const worker = this.worker;
      worker.on('message', (m) => {
        const p = this.pending.get(m.id);
        if (!p || p.worker !== worker) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m.data); else p.reject(new Error(m.error));
        if (this.stopped && !this.pending.size && this.worker === worker) { this.worker = null; try { worker.kill(); } catch {} }
      });
      worker.on('exit', (code) => {
        if (code) console.warn(`[telemetry] процесс чтения завершился с кодом ${code}`);
        if (this.worker === worker) this.worker = null;
        for (const [id, p] of this.pending) if (p.worker === worker) {
          clearTimeout(p.timer); p.reject(new Error('Telemetry worker stopped'));
          this.pending.delete(id);
        }
      });
    }
    if (this.pending.size >= 32) return Promise.reject(new Error('Telemetry reader queue is full'));
    const id = ++this.seq, worker = this.worker;
    return new Promise((resolve, reject) => {
      const timer=setTimeout(()=>{
        // Restart the isolated worker after a timeout so its memory is released.
        for (const [k,p] of this.pending) if (p.worker===worker) {
          this.pending.delete(k); clearTimeout(p.timer);p.reject(new Error('Telemetry read timed out'));
        }
        if (this.worker===worker) this.worker=null;
        try { worker.kill(); } catch {}
      },180000);
      this.pending.set(id,{resolve,reject,worker,timer});
      try { worker.postMessage({...msg,id}); } catch(e) { this.pending.delete(id); clearTimeout(timer); reject(e); }
    });
  }

  // окно закрыли: описание файлов дочитаем при следующем открытии
  stop() {
    this.stopped = true;
    this.again = false;
    // Do not interrupt a concurrent TrainingRef import/read on window close.
    if (!this.pending.size) { try { this.worker?.kill(); } catch {} this.worker = null; }
  }

  // ---------- папки ----------

  // Папки телеметрии LMU во всех библиотеках Steam (путь Steam — из реестра, библиотеки — из libraryfolders.vdf)
  async findLmuDirs() {
    // Explicit isolated test/development override: never probe a real Steam
    // installation when supplied, even if its JSON is invalid.
    const override = process.env.OVERLAP_LMU_DIRS;
    if (override !== undefined) {
      try {
        const dirs = JSON.parse(override);
        if (Array.isArray(dirs) && dirs.every((d) => typeof d === 'string' && path.isAbsolute(d))) {
          return [...new Set(dirs.map((d) => path.resolve(d)))].filter((d) => {
            try { return fs.statSync(d).isDirectory(); } catch { return false; }
          });
        }
      } catch { /* fail closed for isolated tests */ }
      return [];
    }
    const steam = await new Promise((resolve) => {
      execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true }, (err, out) => {
        const m = !err && String(out).match(/SteamPath\s+REG_SZ\s+(.+)/);
        resolve(m ? m[1].trim().replace(/\//g, '\\') : 'C:\\Program Files (x86)\\Steam');
      });
    });
    const libs = new Set([steam]);
    try {
      const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
    } catch { /* Steam не найден */ }
    return [...libs].map((l) => path.join(l, LMU_SUB)).filter((d) => fs.existsSync(d));
  }

  listDir(dir, group) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const name of names) {
      if (!kindOf(name)) continue;
      const file = path.join(dir, name);
      try {
        const st = regular(file);
        if (!st) continue;
        out.push({ file, group, size: st.size, mtime: st.mtimeMs, signature: signature(file) });
      } catch { /* файл пропал */ }
    }
    return out;
  }

  // Найти все файлы и описать новые (по одному, в фоне). Описание приходит в окно по мере готовности.
  async scan() {
    if (this.scanning) { this.stopped = false; this.again = true; return; }
    this.scanning = true;
    this.again = false;
    this.stopped = false;
    try {
      this.lmuDirs = await this.findLmuDirs();
      this.files = [
        ...this.listDir(this.iracingDir, 'iracing'),
        ...this.lmuDirs.flatMap((d) => this.listDir(d, 'lmu')),
        ...this.listDir(this.refsDir, 'refs'),
      ].sort((a, b) => b.mtime - a.mtime);
      const known = new Set(this.files.map(f=>f.file));
      for (const key of Object.keys(this.index)) if (!known.has(key)) delete this.index[key];
      this.saveIndex(); this.onChange();
      for (const f of this.files) {
        if (this.stopped) break;
        const key = f.file;
        const cached = this.index[key];
        if (cached?.signature === f.signature && cached.info) continue;
        // LMU ещё пишет этот файл: опишем, когда игра его допишет
        if (f.group === 'lmu' && fs.existsSync(`${f.file}.wal`) && Date.now() - f.mtime < 10 * 60 * 1000) continue;
        try {
          const info = await this.call({ op: 'summary', file: f.file });
          this.index[key] = { size: f.size, mtime: f.mtime, signature:f.signature, info };
        } catch (e) {
          if (this.stopped || this.again) break;
          this.index[key] = { size: f.size, mtime: f.mtime, signature:f.signature, error: e.message };
        }
        this.saveIndex();
        this.onChange();
      }
    } finally {
      this.scanning = false;
      this.onChange();
    }
    if (this.again && !this.stopped) this.scan();
  }

  // Список для окна: файл, группа и описание (или null, пока не прочитан)
  list() {
    return {
      scanning: this.scanning,
      dirs: { iracing: this.iracingDir, lmu: this.lmuDirs, refs: this.refsDir },
      files: this.files.map((f) => {
        const ix = this.index[f.file];
        const fresh = ix?.signature === f.signature;
        return { file: f.file, group: f.group, size: f.size, mtime: f.mtime, info: fresh ? ix.info || null : null, error: fresh ? ix.error || null : null };
      }),
    };
  }

  lap(file, lap) {
    return this.call({ op: 'lap', file, lap });
  }

  track(file) {
    return this.call({ op: 'track', file });
  }

  // Быстрейший круг файла: засчитанный, а если таких нет — любой полный. Для эталона режима «Тренировка».
  async bestLap(file) {
    const s = await this.call({ op: 'summary', file });
    const pool = (l) => s.laps.filter(l).sort((a, b) => a.time - b.time)[0];
    const best = pool((l) => l.valid && l.time > 0) || pool((l) => l.complete && l.time > 0);
    return best ? { summary: s, lap: best } : null;
  }

  // Эталоны: копируем перетащенные файлы к себе, чтобы они не пропали вместе с папкой загрузок.
  // Из архивов (.zip, .7z, .rar — так телеметрию раздают сетаперы) забираем только файлы телеметрии.
  async importFiles(paths) {
    const result = await this.call({ op: 'import', paths, refsDir: this.refsDir });
    this.scan();
    return result;
  }

  isLibraryFile(file, refsOnly = false) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !kindOf(file) || !regular(file)) return false;
    const roots = refsOnly ? [this.refsDir] : [this.refsDir,this.iracingDir,...this.lmuDirs];
    const parent=path.dirname(path.resolve(file)), root=roots.find(d=>samePath(d,parent));
    if(!root) return false;
    try {
      if (samePath(root,this.refsDir) && fs.lstatSync(root).isSymbolicLink()) return false;
      return samePath(path.dirname(fs.realpathSync(file)),fs.realpathSync(root));
    } catch { return false; }
  }

  removeRef(file) {
    if (!this.isLibraryFile(file, true)) return false;
    try { fs.unlinkSync(file); } catch { return false; }
    for (const f of sidecars(file)) if (regular(f)) try { fs.unlinkSync(f); } catch (e) { console.warn('[telemetry] sidecar not removed:',e.message); }
    delete this.index[file];
    this.files=this.files.filter(f=>!samePath(f.file,file));
    this.saveIndex(); this.scan();
    return true;
  }
}

module.exports = { TelemetryLibrary };
