// Загрузчик сетапов: берёт архивы (.zip, .7z, .rar) и отдельные файлы (.sto, .blap, .olap) и раскладывает по папкам iRacing.
//   сетапы .sto         → Documents\iRacing\setups\<папка машины>\
//   базовые круги .blap → Documents\iRacing\lapfiles\<трасса>\   (название папки — путь трассы с пробелом вместо обратной косой: «lemans full»)
// Машина и трасса:
//   • в .blap записаны папка машины и путь трассы — если базовые круги есть, всё раскладывается само;
//   • .sto зашифрованы, поэтому без .blap машину берём из имени архива (ferrari499p_Le_Mans_W07.zip, «Ferrari 499P …») и просим подтвердить;
//   • если не удалось и по имени — пользователь выбирает машину из списка.
// Ничего не перезаписывается: одинаковый файл пропускается, отличающийся получает суффикс. Всё созданное запоминается, загрузку можно отменить.
const fs = require('fs');
const path = require('path');
const safe = require('./safeFiles');
const archiveReader = require('./archive');
const { readZip } = archiveReader;
const NAMES = require('./carNames.json');

const SETUP_MAX = 64 * 1024 * 1024;
const MAX_INPUTS = 1000;
const SAFE = (name) => { try { return safe.segment(path.basename(String(name).replace(/\\/g, '/'))); } catch { return ''; } };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const WANTED = new Set(['.sto', '.blap', '.olap']);

function readWith7z(buf, ext, wanted = WANTED) { return archiveReader.readWith7z(buf, ext, wanted); }

// ---------- .blap: папка машины и путь трассы записаны текстом в начале файла ----------
function parseLap(buf) {
  if (!Buffer.isBuffer(buf) || !['BLAP','OLAP'].includes(buf.toString('latin1', 0, 4))) return null;
  const strs = [...buf.subarray(0, 4000).toString('latin1').matchAll(/[ -~]{3,}/g)].map((m) => m[0]);
  // строки по порядку: «BLAP», имя пилота, папка машины, «undefined», цвета…
  const car = /^[a-z0-9]+(?: [a-z0-9]+)*$/.test(strs[2] || '') ? strs[2] : null;
  const track = strs.find((s) => /^[\w .-]+\\[\w .-]+$/.test(s));
  if(!car||!track)return null;
  const trackDir=track.replace(/\\/g,' ');try{safe.segment(car);safe.segment(trackDir);}catch{return null;}
  return {car,track,trackDir};
}

// ---------- сбор файлов ----------
async function collect(paths) {
  const items = [], problems = [], visited = new Set(); let total = 0, count = 0, exhausted = false;
  function keep(src, data, ext, name, archive, groupKey) {
    if (!Buffer.isBuffer(data) || data.length === 0 || data.length > SETUP_MAX) throw new Error('Empty or oversized setup/lap file');
    total += data.length;if(total > archiveReader.MAX_TOTAL) {exhausted = true;throw new Error('Total input data exceeds limit');}
    if(!name)throw new Error('Unsafe file name');
    items.push({archive,groupKey,name,ext,data:()=>data});
  }
  async function visit(input,depth) {
    if(exhausted) return;
    const src = path.resolve(input), base = path.basename(src);
    try {
      if(++count>MAX_INPUTS||depth>12){exhausted=true;throw new Error('Too many files or nested folders');}
      const st=fs.lstatSync(src);if(st.isSymbolicLink())throw new Error('Symbolic links are not imported');
      if(st.isDirectory()){const key=fs.realpathSync(src);if(visited.has(key))return;visited.add(key);for(const n of fs.readdirSync(src))await visit(path.join(src,n),depth+1);return;}
      if(!st.isFile())throw new Error('Not a regular file');
      const ext=path.extname(base).toLowerCase();
      if(['.zip','.7z','.rar'].includes(ext)){
        if(st.size>archiveReader.MAX_ARCHIVE)throw new Error('Archive too large');
        const bytes=fs.readFileSync(src);const entries=ext==='.zip'?readZip(bytes):await readWith7z(bytes,ext);let useful=0;
        for(const e of entries){const name=SAFE(e.name), eext=path.extname(name).toLowerCase();if(!WANTED.has(eext))continue;
          try{keep(src,e.read(),eext,name,base,src);useful++;}catch(err){problems.push(base+'/'+e.name+': '+err.message);}
          if(exhausted)break;
        }
        if(!useful)problems.push(base+': no valid setup or lap files');
      } else if(WANTED.has(ext)){if(st.size>SETUP_MAX)throw new Error('File exceeds size limit');keep(src,fs.readFileSync(src),ext,SAFE(base),base,src);}
      else problems.push(base+': unsupported file type');
    } catch(e){problems.push(base+': '+e.message);}
  }
  for(const src of Array.isArray(paths)?paths:[])if(typeof src==='string'&&src)await visit(src,0);
  return {items,problems};
}

// ---------- машины ----------
const prettify = (dir) => dir.replace(/\b\w/g, (c) => c.toUpperCase());
const carName = (dir) => Object.hasOwn(NAMES,dir)&&typeof NAMES[dir]==='string'?NAMES[dir]:prettify(dir);

// Все известные машины: существующие папки setups и папки iRacing\cars (рядом с игрой), плюс те, для которых есть название
function knownCars(iracingDir) {
  const set = new Set(Object.keys(NAMES).filter((k) => k !== '_comment'));
  try { for (const d of fs.readdirSync(path.join(iracingDir, 'setups'), { withFileTypes: true })) if (d.isDirectory()) set.add(d.name); } catch { /* папки ещё нет */ }
  return [...set].sort().map((dir) => ({ dir, name: carName(dir) }));
}

// Кандидаты по имени архива/файла: имя содержит папку машины или её название («Ferrari 499P»), побеждает самое длинное совпадение
function carsFromName(label, cars) {
  const n = norm(String(label || '').replace(/\.(zip|7z|rar|sto)$/i, ''));
  if (!n) return [];
  const hits = [];
  for (const c of cars) {
    const keys = new Set([norm(c.dir), norm(c.name)]);
    const noBrand = norm(c.name.split(' ').slice(1).join(' '));
    if (noBrand.length >= 6) keys.add(noBrand);                 // «Corvette Z06 GT3.R» без марки
    let best = 0;
    for (const k of keys) if (k.length >= 4 && n.includes(k)) best = Math.max(best, k.length);
    if (best) hits.push({ ...c, score: best });
  }
  hits.sort((a, b) => b.score - a.score);
  if (!hits.length) return [];
  // если у лидера нет равных соперников — это уверенный выбор, иначе вернём всех с лучшим счётом
  return hits.filter((h) => h.score === hits[0].score);
}

function uniqueNames(name, car) {
  safe.segment(name);const ext=path.extname(name),stem=name.slice(0,name.length-ext.length);const tries=[name];
  if(car&&!stem.toLowerCase().includes(car.toLowerCase()))tries.push(stem+'_'+safe.segment(car)+ext);
  for(let i=2;i<100;i++)tries.push(stem+' ('+i+')'+ext);
  return tries;
}

function place(root,parts,name,data,car){
  if(!Buffer.isBuffer(data)||data.length===0||data.length>SETUP_MAX)throw new Error('Empty or oversized file');
  const digest=safe.hash(data);
  for(const candidate of uniqueNames(name,car)){
    try{safe.segment(candidate);}catch{continue;}
    const made=safe.exclusiveWrite(root,parts,candidate,data);
    if(made)return {status:'new',file:made.file,record:made};
    const file=safe.targetPath(root,parts,candidate);
    try{const id=safe.identity(root,file,SETUP_MAX);if(id.sha256===digest)return {status:'same',file};}catch{/* unsafe/oversized existing file: do not touch */}
  }
  return {status:'fail',file:null};
}

// ---------- шаг 1: разбор. Ничего не копирует, только определяет машину и решает, нужно ли подтверждение ----------
async function analyze(paths, { iracingDir }) {
  const res = { groups: [], problems: [], cars: [] };
  if (!fs.existsSync(iracingDir)) { res.problems.push(`Не найдена папка iRacing: ${iracingDir}`); return res; }
  const cars = res.cars = knownCars(iracingDir);
  const { items, problems } = await collect(paths);
  res.problems.push(...problems);

  const byArchive=new Map();for(const it of items){const k=it.groupKey;if(!byArchive.has(k))byArchive.set(k,[]);byArchive.get(k).push(it);}
  let n=0;
  function make(archive,files,laps,how,car,candidates=[],guess=null,note=''){
    res.groups.push({id:'g'+(++n),archive,files,laps,lapCar:car, setupsCount:files.filter(f=>f.ext==='.sto').length,guess,candidates,how,car:how==='laps'?car:null,note});
  }
  const candidate=(dir)=>({dir,name:carName(dir)});
  for(const files of byArchive.values()){
    const archive=files[0].archive;
    const laps=files.filter(f=>f.ext==='.blap'||f.ext==='.olap').map(f=>{let data=null,info=null;try{data=f.data();info=parseLap(data);}catch{}return{f,data,info};});
    const vote=[...new Set(laps.filter(l=>l.info).map(l=>l.info.car))];
    const sto=files.filter(f=>f.ext==='.sto');const named=carsFromName(archive,cars);
    const disputed=vote.length>1||(vote.length===1&&named.length===1&&named[0].dir.toLowerCase()!==vote[0].toLowerCase());
    if(disputed&&sto.length){
      if(laps.length)make(archive,files.filter(f=>f.ext!=='.sto'),laps,'laps',null);
      for(const f of sto){const own=carsFromName(f.name,cars);const cs=new Map([...vote.map(candidate),...named,...own].map(c=>[c.dir,{dir:c.dir,name:c.name}]));
        make(archive+' / '+f.name,[f],[],'conflict',null,[...cs.values()],null,'Conflicting car metadata; choose this setup car explicitly');}
      continue;
    }
    if(vote.length===1)make(archive,files,laps,'laps',vote[0]);
    else if(sto.length){const cs=named.map(c=>({dir:c.dir,name:c.name}));make(archive,files,laps,cs.length?'name':'none',null,cs,cs.length===1?cs[0]:null);}
    else make(archive,files,laps,'laps',null);
  }
  return res;
}

// ---------- шаг 2: загрузка группы в выбранную машину ----------
function execute(g, car, { iracingDir }) {
  const out = { archive: g.archive, car: car || g.car || null, carName: car || g.car ? carName(car || g.car) : '', how: g.how, note: g.note, tracks: [], setups: 0, laps: 0, same: 0, skipped: [], renamed: [], where: [], created: [] };
  const where = new Set(), tracks = new Set();
  const tally = (r, f, kind, dirLabel) => {
    if (r.status === 'fail') { out.skipped.push(`${f.name}: не удалось сохранить`); return; }
    if (r.status === 'same') { out.same++; return; }
    out[kind]++; out.created.push(r.record); where.add(dirLabel);
    if (path.basename(r.file) !== f.name) out.renamed.push(`${f.name} → ${path.basename(r.file)}`);
  };
  for (const f of g.files) {
    if (f.ext === '.sto') {
      if (!out.car) { out.skipped.push(`${f.name}: машина не выбрана`); continue; }
      try {
        if(!out.car || !safe.segment(out.car))throw new Error('Car not selected');
        tally(place(iracingDir,['setups',out.car],f.name,f.data(),null),f,'setups',path.join('setups',out.car));
      } catch(e){out.skipped.push(f.name+': '+e.message);}
    }
  }
  for (const l of g.laps) {
    if (!l.info) { out.skipped.push(`${l.f.name}: не удалось прочитать трассу и машину`); continue; }
    tracks.add(l.info.trackDir);
    try{tally(place(iracingDir,['lapfiles',l.info.trackDir],l.f.name,l.data,l.info.car),l.f,'laps',path.join('lapfiles',l.info.trackDir));}catch(e){out.skipped.push(l.f.name+': '+e.message);}
  }
  for (const f of g.files) if (!['.sto', '.blap', '.olap'].includes(f.ext)) out.skipped.push(`${f.name}: не сетап и не круг, пропущен`);
  out.where = [...where]; out.tracks = [...tracks];
  return out;
}

// Отмена загрузки: удаляем только то, что создали, и только если файл на месте
function undo(created,{iracingDir}={}){
  const out={removed:0,kept:0,failed:0};
  for(const record of created||[]){
    if(!iracingDir||!record||typeof record.file!=='string'){out.kept++;continue;}
    try{const rel=path.relative(iracingDir,record.file).split(path.sep);
      if(!['setups','lapfiles'].includes(rel[0])||!safe.matches(iracingDir,record,SETUP_MAX)){out.kept++;continue;}
      fs.unlinkSync(record.file);out.removed++;
    }catch{out.failed++;}
  }
  return out;
}

module.exports = { analyze, execute, undo, readZip, readWith7z, parseLap, carsFromName, knownCars, carName };
