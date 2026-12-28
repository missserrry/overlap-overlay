// Настройки приложения и раскладки. Хранятся в %APPDATA%/svoy-overlay/config.json.
const fs = require('fs');
const path = require('path');
const P = require('./palette');
const { createLayout, createOverlay, ensureLayoutTypes, normalizeTraining, normalizeRadar, normalizeColumns, normalizeHf, normalizeCards, normalizeDash, normalizePedals, normalizeAbs, normalizeSectors, normalizeLaps, normalizeRejoin, normalizeFuel, normalizePitlimit, normalizeWidgetDesign, normalizeForecast, normalizeRadarbars, normalizeSizes, normalizeDecimals, normalizeLicMode, normalizeRel, normalizeTraffic } = require('./layouts');

const DEFAULTS = {
  port: 8900,
  demo: 'auto',            // auto | on | off
  gameChosen: false,       // пользователь уже выбирал игру (или был до этого экрана): стартовый выбор показываем один раз
  widgetDesign: 'classic',  // classic | redesign, global and independent of palette/layout
  game: 'iracing',         // для какой игры оверлеи: iracing | lmu (см. GAMES в layouts.js)
  lmuInit: false,          // набор оверлеев LMU уже включали (при первом выборе LMU) — второй раз чужие настройки не трогаем
  autoSwitch: true,        // выбирать раскладку по машине/сессии
  locked: true,            // оверлеи закреплены (клики проходят в игру)
  hiddenAll: false,
  onlyWhenFocused: true,   // оверлеи видны, только когда на переднем плане iRacing
  autoUpdate: true,        // проверять обновления сами
  lastSeenVersion: null,   // для окна «Что нового» после обновления
  verboseLog: false,       // подробные логи (для поиска сложных поломок)
  freezePitProgress: false, // эксперимент: удержание гоночного прогресса при остановке в боксах
  activeLayoutId: null,    // выбранная вручную (если автопереключение выключено или ничего не подошло)
  palette: null,           // цвета оверлеев (см. palette.js)
  layouts: null,
};

function defaultLayouts(oldOverlays) {
  // Перенос позиций из первой версии (overlays: {relative:{x,y,...}, standings:{...}})
  const fromOld = (type, fallback) => {
    const o = createOverlay(type, fallback);
    const old = oldOverlays?.[type];
    if (old && typeof old === 'object') {
      for (const k of ['x','y','width','height']) if(Number.isFinite(old[k])&&(!['width','height'].includes(k)||old[k]>0))o[k]=old[k];
      o.zoom=Number.isFinite(old.zoom)?old.zoom:1; o.enabled=old.enabled!==false;
    }
    return o;
  };
  const main = createLayout('Основная', [
    fromOld('standings', { x: 40, y: 40 }),
    fromOld('relative', { x: 500, y: 40 }),
  ]);
  main.isDefault = true;
  ensureLayoutTypes(main);
  return [main];
}

function load(dir) {
  const file = path.join(dir, 'config.json');
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid config root');
  } catch (e) {
    saved = {};
    // нет файла — первый запуск; файл есть, но не читается — сохраняем его рядом, чтобы первое же сохранение его не затёрло
    if (e.code !== 'ENOENT') {
      try {
        let bad=path.join(dir,'config.bad.json');
        if(fs.existsSync(bad))bad=path.join(dir,'config.bad-'+Date.now()+'-'+require('crypto').randomUUID()+'.json');
        fs.copyFileSync(file,bad,fs.constants.COPYFILE_EXCL);
      } catch { /* копия не вышла — идём дальше */ }
      console.error('[config] config.json не прочитан, взяты настройки по умолчанию; копия: config.bad.json:', e.message);
    }
  }

  const cfg = { ...DEFAULTS, ...saved };
  cfg.freezePitProgress = saved.freezePitProgress === true;
  cfg.widgetDesign = normalizeWidgetDesign(saved.widgetDesign);
  delete cfg.sr; // retired estimate configuration, never the official license
  // чистая установка: настроек ещё нет — на первом запуске предложим выбрать игру; у тех, кто уже пользуется, не спрашиваем
  if (typeof saved.gameChosen !== 'boolean') cfg.gameChosen = Object.keys(saved).length > 0;
  if (typeof saved.lmuInit !== 'boolean') cfg.lmuInit = saved.game === 'lmu';   // кто уже сидит на LMU, свои настройки сохраняет
  if (!Number.isInteger(cfg.port) || cfg.port < 1024 || cfg.port > 65535) cfg.port = DEFAULTS.port;
  if (!['auto','on','off'].includes(cfg.demo)) cfg.demo = DEFAULTS.demo;
  if (!['iracing','lmu'].includes(cfg.game)) cfg.game = DEFAULTS.game;
  for (const k of ['autoSwitch','locked','hiddenAll','onlyWhenFocused','autoUpdate','gameChosen','verboseLog','lmuInit']) if (typeof cfg[k] !== 'boolean') cfg[k] = DEFAULTS[k];
  const { OVERLAY_TYPES, uid, VARIATIONS, SESSION_TYPES } = require('./layouts');
  const validTypes = new Set(Object.keys(OVERLAY_TYPES));
  const repairList = (list) => (Array.isArray(list) ? list : []).filter(o => o && typeof o === 'object' && validTypes.has(o.type)).map(o => {
    const base = createOverlay(o.type); const n = {...base,...o};
    delete n.sr;
    // Only remove the retired HF item here; existing normalizers keep all other settings.
    for (const zone of ['header','footer']) if (Array.isArray(n[zone])) n[zone]=n[zone].filter(c=>c?.id!=='sr');
    if (typeof n.id !== 'string' || !n.id) n.id = base.id;
    if (typeof n.name !== 'string' || !n.name.trim()) n.name = base.name;
    for (const k of ['x','y','width','height']) if (!Number.isFinite(n[k]) || ((k === 'width' || k === 'height') && n[k] <= 0)) n[k] = base[k];
    if (typeof n.enabled !== 'boolean') n.enabled = base.enabled;
    return n;
  });
  if (Array.isArray(cfg.layouts)) cfg.layouts = cfg.layouts.filter(l => l && typeof l === 'object' && !Array.isArray(l)).map((l,i) => {
    const n = {...createLayout('Layout '+(i+1)),...l};
    if (typeof n.id !== 'string' || !n.id || n.id === 'training') n.id = uid('layout');
    if (typeof n.name !== 'string' || !n.name.trim()) n.name = 'Layout '+(i+1);
    n.overlays = repairList(l.overlays).filter(o => !OVERLAY_TYPES[o.type].training);
    const vars = l.variations && typeof l.variations === 'object' ? l.variations : {};
    n.variations = Object.fromEntries(Object.entries(vars).filter(([k,v])=>VARIATIONS.includes(k) && v && typeof v === 'object' && v.enabled === true).map(([k,v])=>[k,{...v,overlays:repairList(v.overlays).filter(o=>!OVERLAY_TYPES[o.type].training)}]));
    if (!n.carFilter || !['all','car','category'].includes(n.carFilter.type) || !Array.isArray(n.carFilter.values)) n.carFilter = {type:'all',values:[]};
    else n.carFilter = {type:n.carFilter.type,values:n.carFilter.values.filter(v=>typeof v==='string')};
    if (!Array.isArray(n.sessionTypes) || !n.sessionTypes.length) n.sessionTypes = ['all'];
    else n.sessionTypes = n.sessionTypes.filter(v=>typeof v==='string');
    if (!n.sessionTypes.length) n.sessionTypes = ['all'];
    return n;
  });
  if (!Array.isArray(cfg.layouts) || !cfg.layouts.length) cfg.layouts = defaultLayouts(saved.overlays);
  delete cfg.overlays;
  cfg.palette = P.normalize(cfg.palette);
  cfg.training = normalizeTraining(cfg.training);
  cfg.training.overlays=repairList(cfg.training.overlays).filter(o=>OVERLAY_TYPES[o.type].training);
  const layoutIds=new Set(), overlayIds=new Set();
  for(const l of [...cfg.layouts,cfg.training]){
    if(l!==cfg.training){if(layoutIds.has(l.id)||l.id==='training')l.id=uid('layout');layoutIds.add(l.id);}
    const remap=new Map();
    for(const list of [l.overlays,...Object.values(l.variations||{}).map(v=>v?.overlays)]){
      const seen=new Set();
      for(const o of list||[]){
        let id=o.id;
        if(seen.has(id)){id=uid(o.type);o.id=id;}
        if(!remap.has(id)){const mapped=overlayIds.has(id)?uid(o.type):id;remap.set(id,mapped);overlayIds.add(mapped);}
        o.id=remap.get(id);seen.add(id);
      }
    }
  }
  if(!layoutIds.has(cfg.activeLayoutId))cfg.activeLayoutId=null;
  // у оверлеев из старых конфигов колонок ещё нет
  for (const l of cfg.layouts) {
    ensureLayoutTypes(l);
    const lists = [l.overlays, ...Object.values(l.variations || {}).map((v) => v?.overlays)];
    for (const list of lists) for (const o of list || []) {
      o.columns = normalizeColumns(o.type, o.columns);
      o.header = normalizeHf(o.type, 'header', o.header);
      o.footer = normalizeHf(o.type, 'footer', o.footer);
      o.cards = normalizeCards(o.type, o.cards);
      o.sizes = (o.type === 'relative' || o.type === 'standings') ? normalizeSizes(o.sizes) : {};
      o.decimals = (o.type === 'relative' || o.type === 'standings') ? normalizeDecimals(o.decimals) : {};
      o.licMode = (o.type === 'relative' || o.type === 'standings') ? normalizeLicMode(o.licMode) : 'full';
      if (o.type === 'dash') o.dash = normalizeDash(o.dash);
      if (o.type === 'pedals') o.pedals = normalizePedals(o.pedals);
      if (o.type === 'abs') o.abs = normalizeAbs(o.abs);
      if (o.type === 'sectors') o.sectors = normalizeSectors(o.sectors);
      if (o.type === 'laps') o.laps = normalizeLaps(o.laps);
      if (o.type === 'rejoin') o.rejoin = normalizeRejoin(o.rejoin);
      if (o.type === 'fuel') o.fuel = normalizeFuel(o.fuel);
      if (o.type === 'relative') o.rel = normalizeRel(o.rel);
      if (o.type === 'traffic') o.traffic = normalizeTraffic(o.traffic);
      if (o.type === 'pitlimit') o.pitlimit = normalizePitlimit(o.pitlimit);
      if (o.type === 'forecast') o.forecast = normalizeForecast(o.forecast);
      if (o.type === 'radarbars') o.radarbars = normalizeRadarbars(o.radarbars);
      if (o.type === 'radar') Object.assign(o, normalizeRadar(o));
    }
  }

  let timer = null;
  const write = () => {
    timer = null;
    try {
      const { save, flush, ...data } = cfg;
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, file);
    } catch (e) { console.error('[config] не удалось сохранить настройки:', e.message); }
  };
  cfg.save = () => {
    clearTimeout(timer);
    timer = setTimeout(write, 300);
  };
  // при выходе дописываем отложенное сохранение, иначе правка за 300 мс до закрытия теряется
  cfg.flush = () => { if (timer) { clearTimeout(timer); write(); } };
  return cfg;
}

module.exports = { load };
