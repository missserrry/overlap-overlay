// Загрузка ливрей Trading Paints — по схеме Better TP из Kapps (разбор: reverse/BETTERTP.md).
//   1. По списку пилотов сессии спрашиваем fetch.tradingpaints.gg, какие файлы есть.
//   2. Качаем их в Documents\iRacing\paint (bz2 распаковываем, .mip пишем как есть).
//   3. Просим iRacing перезагрузить текстуры этой машины.
//   4. Не качаем повторно то, что уже лежит с тем же размером; старое чистим через N дней.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const safe = require('../setups/safeFiles');
const bzip = require('seek-bzip');
const { XMLParser } = require('fast-xml-parser');

const FETCH_URL = 'https://fetch.tradingpaints.gg/fetch.php';
const CAR_TYPES = ['car', 'car_decal', 'car_num', 'car_spec'];
const DAY = 24 * 3600 * 1000;
const MAX_XML=4*1024*1024, MAX_DOWNLOAD=32*1024*1024, MAX_SKIN=128*1024*1024;
// Official downloader firewall domains: help.tradingpaints.com/downloader/which-domains-and-urls-should-i-allow-through-my-firewall-for-proper-operation-of-the-trading-paints-downloader/
const TP_HOSTS = new Set(['dl.tradingpaints.com','dl1.tradingpaints.gg','dl2.tradingpaints.gg','fetch.tradingpaints.gg','showroom-assets.tradingpaints.gg','update.tradingpaints.gg']);
const TYPES=new Set([...CAR_TYPES,'helmet','suit']);
const validId=(x,zero=false)=>/^\d+$/.test(String(x??''))&&Number.isSafeInteger(Number(x))&&Number(x)>=(zero?0:1);
const declaredSize=(x)=>Number.isFinite(Number(x))&&Number(x)>0?Number(x):0;

const DEFAULT_SETTINGS = {
  enabled: false,      // выключено по умолчанию: не качать параллельно с Kapps/официальным загрузчиком
  specMaps: true,      // car_spec (.mip)
  helmets: true,       // шлемы и комбинезоны
  decals: true,        // car_decal
  myOwn: true,         // своя ливрея
  cleanAfterDays: 30,  // 0 — не чистить
};

class TradingPaints {
  /**
   * @param {object} o
   * @param {string} o.paintDir   Documents\iRacing\paint
   * @param {string} o.dataFile   файл состояния (что и какого размера скачано)
   * @param {() => object} o.getSettings
   * @param {(carIdx:number) => void} o.reloadTexture
   * @param {() => void} o.onChange  состояние/журнал изменились (для панели)
   * @param {string} [o.fetchUrl] для тестов
   */
  constructor(o) {
    this.paintDir = path.resolve(o.paintDir);
    this.dataFile = o.dataFile;
    this.getSettings = () => ({ ...DEFAULT_SETTINGS, ...(o.getSettings() || {}) });
    this.reloadTexture = o.reloadTexture;
    this.onChange = o.onChange || (() => {});
    this.fetchUrl = o.fetchUrl || FETCH_URL;
    this.allowHttp = !!o.allowHttp; // только для тестов с локальной заглушкой; по-настоящему — только https
    this.data = this.loadData();
    this.log = [];
    this.status = { state: 'idle', total: 0, done: 0, totalBytes: 0, doneBytes: 0, success: 0, failed: 0, skipped: 0, lastFetch: null };
    this.lastKey = null;
    this.pending = null;   // сессия, пришедшая во время загрузки
    this.running = false;
    this.parser = new XMLParser({ parseTagValue: false, ignoreAttributes: false, attributeNamePrefix: '' });
  }

  // ---------- журнал и состояние ----------

  write(level, msg) {
    const t = new Date();
    const stamp = `${t.toLocaleDateString('sv-SE')} ${t.toLocaleTimeString('ru-RU')}`;
    this.log.push({ t: stamp, level, msg });
    if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
    console.log(`[liveries] ${level}: ${msg}`);
    this.onChange();
  }

  loadData() {
    try {
      const parsed=JSON.parse(fs.readFileSync(this.dataFile,'utf8'));
      if(!parsed||!parsed.skins||typeof parsed.skins!=='object'||Array.isArray(parsed.skins))throw new Error('Invalid cache');
      return {version:2,skins:Object.fromEntries(Object.entries(parsed.skins).filter(([p,r])=>safe.within(this.paintDir,p)&&r&&typeof r==='object'&&!Array.isArray(r)))};
    } catch {
      return { version: 2, skins: {} };
    }
  }

  saveData() {
    fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
    const tmp=this.dataFile+'.'+crypto.randomUUID()+'.tmp';
    try{fs.writeFileSync(tmp,JSON.stringify(this.data),{flag:'wx'});fs.renameSync(tmp,this.dataFile);}finally{try{fs.unlinkSync(tmp);}catch{}}
  }

  snapshot() {
    return { settings: this.getSettings(), status: this.status, log: this.log.slice(-120), skins: Object.keys(this.data.skins).length };
  }

  // ---------- сессия ----------

  // Вызывается при каждом обновлении сессионного YAML iRacing (и с телеметрией LoadNumTextures)
  onSession(session, loadNumTextures) {
    const s = this.getSettings();
    if (!s.enabled || !session?.DriverInfo?.Drivers) return;
    const req = buildRequest(session, loadNumTextures);
    if (!req || req.key === this.lastKey) return;
    this.lastKey = req.key;
    if (this.running) { this.pending = { session, loadNumTextures }; return; }
    this.run(session, req).catch((e) => this.write('error', `Сбой загрузки: ${e.message}`));
  }

  // Сбросить «последний запрос» — следующая сессия будет обработана заново (кнопка «Обновить сейчас»)
  refresh(session, loadNumTextures) {
    this.lastKey = null;
    this.onSession(session, loadNumTextures);
  }

  async run(session, req) {
    this.running=true;let done=false;
    try{
      if(!this.getSettings().enabled){this.status.state='paused';return;}
      const cars=await this.fetchList(req);
      if(!this.getSettings().enabled){this.status.state='paused';return;}
      if(cars==null){this.status.state='error';return;}
      await this.downloadAll(session,req,cars);
      if(this.getSettings().enabled){this.clean();done=true;}else this.status.state='paused';
    } catch(e){this.status.state='error';this.write('error','Livery operation failed: '+e.message);}
    finally{
      this.running=false;
      if(done)this.status.state=this.status.failed?'error':'idle';
      this.onChange();
      if(this.pending){const p=this.pending;this.pending=null;this.lastKey=null;if(this.getSettings().enabled)this.onSession(p.session,p.loadNumTextures);}
    }
  }

  allowedURL(value){
    try{const u=new URL(String(value));if(u.username||u.password)return false;
      if(this.allowHttp){const t=new URL(this.fetchUrl);return u.origin===t.origin&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&['http:','https:'].includes(u.protocol);}
      return u.protocol==='https:'&&TP_HOSTS.has(u.hostname)&&(!u.port||u.port==='443');
    }catch{return false;}
  }

  async fetchList(req){
    this.status={state:'fetching',total:0,done:0,totalBytes:0,doneBytes:0,success:0,failed:0,skipped:0,lastFetch:new Date().toISOString()};this.onChange();
    if(!this.allowedURL(this.fetchUrl))return null;
    for(let attempt=1;attempt<=3;attempt++){
      if(!this.getSettings().enabled)return null;
      try{
        const res=await fetch(this.fetchUrl,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(req.form).toString(),signal:AbortSignal.timeout(30000),redirect:'error'});
        if(!res.ok)throw new Error('HTTP '+res.status);
        const xml=(await responseBytes(res,MAX_XML)).toString('utf8');if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('Unexpected XML declaration');
        const parsed=this.parser.parse(xml)?.TPXML;if(!parsed||typeof parsed!=='object')throw new Error('Unexpected livery response');
        let cars=parsed.Cars?.Car??[];if(!Array.isArray(cars))cars=[cars];
        return cars.filter(c=>c&&typeof c==='object').slice(0,2000);
      }catch(e){this.write('warning','Livery list unavailable: '+e.message);if(attempt<3&&this.getSettings().enabled)await sleep(5000);}
    }
    return null;
  }

  permits(car,driver,s,req){
    const type=String(car.type);
    return s.enabled&&(s.helmets||!['helmet','suit'].includes(type))&&(s.decals||type!=='car_decal')&&(s.specMaps||type!=='car_spec')&&(s.myOwn||driver.CarIdx!==req.myCarIdx)&&(!req.teamRacing||CAR_TYPES.includes(type)||String(car.teamid)!=='0');
  }
  async downloadAll(_session,req,cars){
    const byPath=new Map();
    for(const car of orderCars(cars,req)){
      const driver=findDriver(req.drivers,car,req.teamRacing);if(!driver||!this.permits(car,driver,this.getSettings(),req))continue;
      const skinPath=this.skinPath(car,driver);if(skinPath)byPath.set(skinPath,{car,driver,skinPath});
    }
    const queue=[];
    for(const item of byPath.values()){if(this.isSame(item.skinPath,item.car)){this.touch(item.skinPath,item.car);this.status.skipped++;}else queue.push(item);}
    this.saveData();
    if(!queue.length){this.write('info','No new eligible liveries to download');return;}
    const totalBytes=queue.reduce((n,q)=>n+declaredSize(q.car.filesize),0);
    this.status={...this.status,state:'downloading',total:queue.length,done:0,totalBytes,doneBytes:0,success:0,failed:0};this.onChange();
    for(const item of queue){
      if(!this.getSettings().enabled){this.status.state='paused';break;}
      if(!this.permits(item.car,item.driver,this.getSettings(),req)){this.status.skipped++;this.status.done++;continue;}
      const result=await this.downloadOne(item);if(result==='paused'){this.status.state='paused';break;}
      this.status.done++;
      if(result==='success'){this.status.success++;this.status.doneBytes+=declaredSize(item.car.filesize);try{this.reloadTexture(item.driver.CarIdx);}catch(e){this.write('warning','Texture reload failed: '+e.message);}}
      else if(result==='skipped')this.status.skipped++;else this.status.failed++;
      this.onChange();
    }
    this.saveData();
    this.write(this.status.failed?'warning':'info',`Liveries: downloaded ${this.status.success}, skipped ${this.status.skipped}, failed ${this.status.failed}`);
  }

  // Куда класть файл — те же имена, что у Better TP и официального загрузчика
  skinPath(car, driver) {
    try{const type=String(car.type),dir=String(car.directory||''),team=String(car.teamid??'0');
      if(!TYPES.has(type)||!validId(team,true)||(!validId(car.userid)&&team==='0'))return null;
      let folder,name;
      if(type==='helmet'||type==='suit'){folder=type==='helmet'?'helmets':'suits';if(dir&&dir!==folder)return null;name=(team!=='0'?'team_'+team:String(car.userid))+'.tga';}
      else{folder=safe.segment(String(driver.CarPath||''));if(dir)safe.segment(dir);name=type+'_'+(team!=='0'?'team_'+team:String(car.userid))+(type==='car_spec'?'.mip':'.tga');}
      safe.segment(folder);safe.segment(name);const file=path.join(this.paintDir,folder,name);return safe.within(this.paintDir,file)?file:null;
    }catch{return null;}
  }

  owned(skinPath){const rec=this.data.skins[skinPath];return !!rec&&safe.matches(this.paintDir,{file:skinPath,sha256:rec.sha256,bytes:rec.realFilesize},MAX_SKIN);}
  isSame(skinPath,car){const rec=this.data.skins[skinPath];return !!rec&&this.owned(skinPath)&&Number(rec.filesize)===Number(car.filesize)&&rec.source===String(car.file||'');}
  touch(skinPath,car,realFilesize,sha256){
    const rec=this.data.skins[skinPath]||{};if(!sha256&&!this.owned(skinPath))return;
    this.data.skins[skinPath]={...rec,filesize:declaredSize(car.filesize),realFilesize:realFilesize??rec.realFilesize,sha256:sha256??rec.sha256,source:String(car.file||''),type:car.type,lastUsed:Date.now()};
  }

  async downloadOne({car,driver,skinPath}){
    if(!this.getSettings().enabled)return 'paused';
    if(!this.allowedURL(car.file)||this.skinPath(car,driver)!==skinPath||declaredSize(car.filesize)>MAX_DOWNLOAD){this.write('warning','Unsafe or oversized livery download rejected');return 'failed';}
    // Never adopt, replace, or delete an unmanaged or locally modified paint.
    try{fs.lstatSync(skinPath);if(!this.owned(skinPath)){this.write('warning','Existing unmanaged/modified paint preserved: '+path.basename(skinPath));return 'skipped';}}catch(e){if(e.code!=='ENOENT'){this.write('warning',e.message);return 'failed';}}
    for(let attempt=1;attempt<=3;attempt++){
      if(!this.getSettings().enabled)return 'paused';
      let tmp=null;
      try{
        let url=String(car.file),res;for(let redirect=0;redirect<4;redirect++){
          if(!this.allowedURL(url))throw new Error('Unapproved livery host');
          res=await fetch(url,{signal:AbortSignal.timeout(60000),redirect:'manual'});
          if(![301,302,303,307,308].includes(res.status))break;
          const to=res.headers.get('location');if(!to)throw new Error('Invalid redirect');await res.body?.cancel();url=new URL(to,url).toString();res=null;
        }
        if(!res||res.status!==200){if(res?.body)await res.body.cancel();this.write('warning',"Ливрея недоступна на сервере");return 'failed';}
        let body=await responseBytes(res,MAX_DOWNLOAD);if(!body.length)throw new Error('Empty response');
        if(car.type!=='car_spec'&&body[0]===0x42&&body[1]===0x5a&&body[2]===0x68)body=decodeBounded(body);
        if(!body.length||body.length>MAX_SKIN)throw new Error('Invalid livery size');
        if(!this.getSettings().enabled)return 'paused';
        const rel=path.relative(this.paintDir,skinPath).split(path.sep),folder=rel.slice(0,-1),name=rel.at(-1);
        safe.targetPath(this.paintDir,folder,name,true);
        let exists=false;try{fs.lstatSync(skinPath);exists=true;}catch(e){if(e.code!=='ENOENT')throw e;}
        if(exists&&!this.owned(skinPath))return 'skipped';
        if(!exists){const rec=safe.exclusiveWrite(this.paintDir,folder,name,body);if(!rec)return 'skipped';this.touch(skinPath,car,rec.bytes,rec.sha256);return 'success';}
        const part=safe.exclusiveWrite(this.paintDir,folder,'.'+crypto.randomUUID()+'.part',body);if(!part)throw new Error('Cannot create temporary file');tmp=part.file;
        if(!this.getSettings().enabled)return 'paused';
        if(!this.owned(skinPath))return 'skipped';
        fs.renameSync(tmp,skinPath);tmp=null;this.touch(skinPath,car,part.bytes,part.sha256);return 'success';
      }catch(e){this.write('warning','Livery transfer failed: '+e.message);if(attempt<3&&this.getSettings().enabled)await sleep(5000);}
      finally{if(tmp)try{fs.unlinkSync(tmp);}catch{}}
    }
    return 'failed';
  }

  // Удаляем только то, что качали сами и что не использовалось cleanAfterDays дней
  clean(){
    const settings=this.getSettings(),days=Number(settings.cleanAfterDays)||0;if(!settings.enabled||days<=0)return;
    const limit=Date.now()-days*DAY;let count=0,bytes=0;
    for(const [p,rec] of Object.entries(this.data.skins)){
      if((rec.lastUsed||0)>=limit)continue;
      if(!this.owned(p)){delete this.data.skins[p];continue;}
      try{const file=safe.checkedFile(this.paintDir,p);if(!this.owned(p))continue;fs.unlinkSync(file.file);bytes+=file.stat.size;count++;delete this.data.skins[p];}catch{ /* retry later */ }
    }
    if(count)this.write('info',`Cleaned ${count} old managed liveries, ${formatBytes(bytes)}`);this.saveData();
  }
}

// ---------- запрос ----------

function buildRequest(session, loadNumTextures) {
  const di = session.DriverInfo;
  const wi = session.WeekendInfo || {};
  const drivers = (Array.isArray(di.Drivers)?di.Drivers:[]).filter(d=>{try{return d&&!d.CarIsPaceCar&&!d.IsSpectator&&validId(d.UserID)&&validId(d.TeamID??0,true)&&!!safe.segment(d.CarPath)&&!/[=,]/.test(String(d.CarNumberRaw??''));}catch{return false;}});
  if (!drivers.length) return null;
  const me = drivers.find((d) => d.CarIdx === di.DriverCarIdx);
  const teamRacing = !!Number(wi.TeamRacing);
  // формат как у Better TP: "{UserID}={CarPath}={TeamID}={CarNumberRaw}" через запятую; булевы — как в Python
  const list = drivers.map((d) => `${d.UserID}=${d.CarPath}=${d.TeamID ?? 0}=${d.CarNumberRaw ?? ''}`).join(',');
  const form = {
    list,
    series: String(wi.SeriesID ?? 0),
    league: String(wi.LeagueID ?? 0),
    night: String(wi.WeekendOptions?.TimeOfDay ?? ''),
    team: teamRacing ? 'True' : 'False',
    numbers: loadNumTextures ? 'True' : 'False',
    user: String(me?.UserID ?? ''),
  };
  return { form, key: JSON.stringify(form), drivers, teamRacing, myCarIdx: di.DriverCarIdx, myUserId: String(me?.UserID ?? '') };
}

// Своя машина первой, дальше в порядке пилотов сессии
function orderCars(cars, req) {
  const me = req.drivers.find((d) => d.CarIdx === req.myCarIdx);
  const rank = (car) => {
    const i = req.drivers.findIndex((d) => matches(d, car, req.teamRacing));
    if (me && matches(me, car, req.teamRacing)) return -1;
    return i < 0 ? 1e9 : i;
  };
  return [...cars].sort((a, b) => rank(a) - rank(b));
}

function matches(d, car, teamRacing) {
  if (teamRacing && CAR_TYPES.includes(String(car.type)) && validId(car.teamid)) return String(d.TeamID) === String(car.teamid);
  return String(d.UserID) === String(car.userid);
}

function findDriver(drivers, car, teamRacing) {
  return drivers.find((d) => matches(d, car, teamRacing)) || null;
}

function formatBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const e = Math.min(Math.floor(Math.log(n) / Math.log(1024)), u.length - 1);
  return `${(n / 1024 ** e).toFixed(e ? 1 : 0)}${u[e]}`;
}

async function responseBytes(res,max){
  const len=Number(res.headers.get('content-length'));if(Number.isFinite(len)&&len>max){await res.body?.cancel();throw new Error('Response exceeds size limit');}
  if(!res.body)return Buffer.alloc(0);const reader=res.body.getReader(), chunks=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max)throw new Error('Response exceeds size limit');chunks.push(Buffer.from(value));}return Buffer.concat(chunks,total);}
  finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}
function decodeBounded(buf){
  const chunks=[];let block=Buffer.allocUnsafe(1024*1024),offset=0,total=0;
  bzip.decode(buf,{writeByte(byte){if(++total>MAX_SKIN)throw new Error('Decompressed livery exceeds size limit');block[offset++]=byte;if(offset===block.length){chunks.push(block);block=Buffer.allocUnsafe(1024*1024);offset=0;}}});
  if(offset)chunks.push(block.subarray(0,offset));return Buffer.concat(chunks,total);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { TradingPaints, buildRequest, DEFAULT_SETTINGS, formatBytes };
