// Общий клиент оверлеев: WebSocket с переподключением, масштаб, режим редактирования, форматтеры.
import { normalizeRadarOpts } from '/common/radar-visibility.js';

// One application design mode, independent of telemetry, widget settings and palette.
// A query seeds the page (legacy OBS stays Classic); native IPC or its own panel preview
// can change the live appearance without replacing the document or ingesting a frame.
let widgetDesign = 'classic';
const designListeners = new Set();
const validDesign = v => v === 'classic' || v === 'redesign';
export const getDesign = () => widgetDesign;
export const onDesignChange = fn => { designListeners.add(fn); return () => designListeners.delete(fn); };
function deliverDesign(v) {
  if (!validDesign(v)) return;
  if (document.documentElement.dataset.design !== v) document.documentElement.dataset.design = v;
  if (v === widgetDesign) return;
  widgetDesign = v;
  for (const fn of designListeners) fn(v);
}

// IPC and preview carry complete settings snapshots, even for a theme-only change.
// Compare JSON-shaped values, not clone identity; preserve list order, ignore object key order.
// First delivery and real changes still notify. Bound recursion for malformed message data.
function sameSetting(a,b,depth=0) {
  if (Object.is(a,b)) return true;
  if (depth>=12 || a==null || b==null || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length!==b.length) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&sameSetting(a[k],b[k],depth+1));
}

export function connect(channel, onData) {
  let ws;
  const open = () => {
    ws = new WebSocket(`ws://${location.host}/ws/${channel}`);
    // Рисуем сразу, без requestAnimationFrame: он засыпает, когда окно перекрыто игрой.
    // Сервер шлёт ~15 сообщений в секунду, этого достаточно.
    ws.onmessage = (e) => onData(JSON.parse(e.data));
    ws.onclose = () => {
      onData({ data: null });
      setTimeout(open, 2000);
    };
  };
  open();
}

// Оверлей подключает обработчик смены колонок (см. columns.js: setColumns)
// Масштаб: число — фиксированный (окно задаёт только сколько строк и колонок влезет), null — «авто», как раньше:
// масштаб подгоняется под ширину окна. Источники те же, что у колонок: адрес (?scale=1.25 | auto), настройки приложения, панель.
let fixedScale = 1;
const scaleListeners = [];
export const getFixedScale = () => fixedScale;
export const onScaleChange = (fn) => scaleListeners.push(fn);
function deliverScale(v) {
  const next = v === 'auto' || v === null ? null : Number(v);
  if (next !== null && !(next > 0)) return;
  if (next === fixedScale) return;
  fixedScale = next;
  scaleListeners.forEach((f) => f());
}

// Разделитель между частями таблицы (Standings): доля ширины окна под левую часть, null — авто
let splitValue = null;
const splitListeners = [];
export const getSplit = () => splitValue;
export const onSplit = (fn) => splitListeners.push(fn);
export function deliverSplit(v) {
  const next = Number.isFinite(v) && v > 0 && v < 1 ? v : null;
  if (next === splitValue) return;
  splitValue = next;
  splitListeners.forEach((f) => f());
}

// Шапка и подвал: упорядоченные списки включённых пунктов (см. hf.js). Источники те же: ?hdr=sof,inc&ftr=session,lap, настройки, панель
let hfHook = null, lastHf = { header: null, footer: null };
const deliverHf = (zone, ids) => { if (sameSetting(lastHf[zone],ids)) return; lastHf = { ...lastHf, [zone]: ids }; hfHook?.(lastHf); };
export const onHfChange = (fn) => { hfHook = fn; if (lastHf.header || lastHf.footer) fn(lastHf); };

// Карточки оверлея Weather: упорядоченный список включённых id (?cards=trackTemp,wind, настройки, панель)
let cardsHook = null, lastCards = null;
const deliverCards = (ids) => { if (sameSetting(lastCards,ids)) return; lastCards = ids; cardsHook?.(ids); };
export const onCardsChange = (fn) => { cardsHook = fn; if (lastCards) fn(lastCards); };

// DigiFlag: вид панели и «прятать, когда флага нет» (?layout=strip&hide=1, настройки, панель)
let flagOpts = { layout: 'big', hide: false, editing:false, ...normalizeRadarOpts() };
const flagListeners = [];
export const getFlagOpts = () => flagOpts;
export const onFlagOpts = (fn) => flagListeners.push(fn);
function deliverFlagOpts(o) {
  const merged = {...flagOpts,...o};
  const next = { ...merged, ...normalizeRadarOpts(merged) };
  if (JSON.stringify(next) === JSON.stringify(flagOpts)) return;
  flagOpts = next;
  flagListeners.forEach((f) => f());
}

// Настройки Dash (JSON): ?dash=..., настройки приложения, панель
let dashHook = null, lastDash = null;
const deliverDash = (obj) => { if (sameSetting(lastDash,obj)) return; lastDash = obj; dashHook?.(obj); };
export const onDashChange = (fn) => { dashHook = fn; if (lastDash) fn(lastDash); };

// Настройки Sectors (JSON): ?sectors=..., настройки приложения, панель
let sectorsHook = null, lastSectors = null;
const deliverSectors = (obj) => { if (sameSetting(lastSectors,obj)) return; lastSectors = obj; sectorsHook?.(obj); };
export const onSectorsChange = (fn) => { sectorsHook = fn; if (lastSectors) fn(lastSectors); };

// Палитра: карта CSS-переменных ({'--player-strong': '#eabe11'}) из настроек приложения, ?palette=... или панели.
// Прежние значения снимаются, поэтому сброс в панели возвращает стандартные цвета из CSS.
let palVars = {};
const palListeners = [];
export const cssVar = (name, fallback) => palVars[name] ?? fallback;
export const onPalette = (fn) => palListeners.push(fn);
// Подсветка зоны цвета в превью панели. Показываем тур: для каждой зоны сначала один образец (его приближает панель), потом вся группа
// одним прямоугольником, в конце общий план со всеми зонами. Фон показываем как пустой прямоугольник. Пока цвет правят, тур стоит.
let focus = null;
const FRAME_CSS = `#pal-frames { position: fixed; inset: 0; z-index: 99999; pointer-events: none; }
#pal-frames i { position: absolute; box-sizing: border-box; border: 2px solid #E2B93B; border-radius: 5px; transition: left 220ms, top 220ms, width 220ms, height 220ms; }
body.pal-focus :is(.ctag, .stripe, .brand, .tire, .class-head, .cname) { filter: grayscale(1) opacity(0.45); }`;
const visibleEls = (sel) => [...document.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
// Границы того, что видно. У элемента с фоном, рамкой или тенью — его коробка. У текста без фона — сам текст: ячейка может быть шире надписи
// (число прижато вправо, имя выровнено по левому краю), и рамка по ячейке сидела бы не по центру надписи.
const alphaOf = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return 1; const p = m[1].split(/[ ,/]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };
function boxOf(e) {
  const cs = getComputedStyle(e);
  const painted = alphaOf(cs.backgroundColor) > 0.02 || cs.backgroundImage !== 'none' || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none';
  if (!painted && (e.textContent || '').trim()) {
    const rs = inkRects(e);
    if (rs.length) {
      const left = Math.min(...rs.map((r) => r.left)), top = Math.min(...rs.map((r) => r.top));
      const right = Math.max(...rs.map((r) => r.right)), bottom = Math.max(...rs.map((r) => r.bottom));
      return { left, top, right, bottom };
    }
  }
  return e.getBoundingClientRect();
}
// Чернила надписи: у каждого текстового узла сужаем его коробку (ascent + descent шрифта) до реальной высоты и ширины знаков
// по измерению шрифта; значки и картинки внутри берём целиком. Так рамка отступает от самих цифр поровну со всех сторон.
let inkCtx = null;
function inkRects(root) {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const raw = n.textContent;
    if (!raw.trim()) continue;
    const rg = document.createRange();
    rg.selectNodeContents(n);
    const rects = [...rg.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) continue;
    if (rects.length > 1) { out.push(...rects); continue; }          // перенос строки: берём коробки как есть
    const r = rects[0], cs = getComputedStyle(n.parentElement);
    try {
      inkCtx ||= document.createElement('canvas').getContext('2d');
      // cs.font пустая строка, когда заданы числовые варианты шрифта (табличные цифры). Мерим на 100 px и пересчитываем: на мелких размерах (7–10 px)
      // canvas округляет высоту знаков до целых пикселей, а после приближения это даёт смещение рамки
      const fsz = parseFloat(cs.fontSize) || 14;
      inkCtx.font = `${cs.fontStyle} ${cs.fontWeight} 100px ${cs.fontFamily}`;
      const tt = cs.textTransform;
      let t = raw.trim();
      t = tt === 'uppercase' ? t.toUpperCase() : tt === 'capitalize' ? t.replace(/(^|\s)(\S)/g, (m, a, b) => a + b.toUpperCase()) : tt === 'lowercase' ? t.toLowerCase() : t;
      const mm = inkCtx.measureText(t), k = fsz / 100;
      const fa = mm.fontBoundingBoxAscent * k, fd = mm.fontBoundingBoxDescent * k;
      if (!(fa > 0)) { out.push(r); continue; }
      // Браузер округляет подъём и спуск шрифта до целых пикселей: базовая линия — верх коробки текста плюс округлённый подъём
      const base = Math.abs(r.height - (Math.round(fa) + Math.round(fd))) <= 0.7 ? r.top + Math.round(fa) : r.top + fa;
      const m = { top: base - mm.actualBoundingBoxAscent * k, bottom: base + mm.actualBoundingBoxDescent * k };
      // Ширину берём из вёрстки (табличные цифры и межбуквенный интервал canvas не знает, боковые зазоры глифов по его измерению соврали бы),
      // высоту сужаем до реальной высоты знаков. Если измерение не сходится с вёрсткой (значок из запасного шрифта), берём коробку как есть.
      const top = m.top, bottom = m.bottom;
      // Слева и справа — по первому и последнему видимому знаку: ячейка знака берётся из вёрстки (она знает табличные цифры), а чернила внутри неё —
      // по измерению знака (боковые зазоры букв)
      const lead = raw.length - raw.trimStart().length, tail = raw.trimEnd().length - 1;
      const rawT = tt === 'uppercase' ? raw.toUpperCase() : tt === 'capitalize' ? raw.replace(/(^|s)(S)/g, (q, a, b) => a + b.toUpperCase()) : tt === 'lowercase' ? raw.toLowerCase() : raw;
      const charInk = (i) => {
        const cr = document.createRange();
        cr.setStart(n, i); cr.setEnd(n, i + 1);
        const c = [...cr.getClientRects()].find((q) => q.width > 0);
        if (!c) return null;
        const g = inkCtx.measureText(rawT[i]);
        const adv = g.width * k, il = -g.actualBoundingBoxLeft * k, ir = g.actualBoundingBoxRight * k;
        // цифра в табличной ячейке (шире естественной): где именно внутри ячейки стоит знак, canvas не знает, поэтому берём ячейку целиком
        if (/d/.test(rawT[i]) && Math.abs(c.width - adv) > 0.6) return { l: c.left, r: c.right };
        return { l: c.left + il, r: c.left + ir };
      };
      const a = charInk(lead), b = tail > lead ? charInk(tail) : a;
      const left = a && a.l >= r.left - 2 ? a.l : r.left, right = b && b.r <= r.right + 2 ? b.r : r.right;
      const sane = top >= r.top - 2 && bottom <= r.bottom + 2 && bottom - top >= r.height * 0.4 && right - left >= r.width * 0.4;
      out.push(sane ? { left, right, top, bottom } : r);
    } catch { out.push(r); }
  }
  for (const el of root.querySelectorAll('svg, img')) {
    const shapes = el.tagName === 'svg' ? [...el.querySelectorAll('path, circle, rect, line, polyline, polygon')] : [];
    const rs = (shapes.length ? shapes : [el]).map((s) => s.getBoundingClientRect()).filter((r) => r.width > 0 || r.height > 0);
    if (!rs.length) continue;
    out.push({ left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)) });
  }
  return out;
}
// Одна зона может лежать в двух половинах таблицы (строка игрока слева и справа): образец берём целиком, вместе с напарниками на той же строке
const peersOf = (els) => {
  const a = els[0], ra = a.getBoundingClientRect();
  const same = els.filter((e) => {
    if (e === a) return true;
    if (e.className !== a.className) return false;
    const r = e.getBoundingClientRect();
    return Math.min(r.bottom, ra.bottom) - Math.max(r.top, ra.top) >= Math.min(r.height, ra.height) * 0.8;
  }).sort((p, q) => p.getBoundingClientRect().left - q.getBoundingClientRect().left);
  // цепочка соприкасающихся слева направо, начиная с образца
  const chain = [a];
  let right = ra.right, left = ra.left;
  for (let grew = true; grew;) {
    grew = false;
    for (const e of same) {
      if (chain.includes(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.left - right <= 12 && r.left >= left - 1) { chain.push(e); right = Math.max(right, r.right); grew = true; }
      else if (left - r.right <= 12 && r.right <= right + 1) { chain.push(e); left = Math.min(left, r.left); grew = true; }
    }
  }
  return chain;
};
const rectOf = (els) => {
  const rs = els.map(boxOf);
  const x1 = Math.min(...rs.map((r) => r.left)), y1 = Math.min(...rs.map((r) => r.top));
  const x2 = Math.max(...rs.map((r) => r.right)), y2 = Math.max(...rs.map((r) => r.bottom));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1, group: els.length > 1 };
};
function drawFrames(rects) {
  const box = document.getElementById('pal-frames');
  if (!box) return;
  while (box.children.length < rects.length) box.appendChild(document.createElement('i'));
  [...box.children].forEach((el, i) => {
    const r = rects[i];
    el.style.display = r ? '' : 'none';
    if (r) {
      // рамка отступает от элемента одинаково со всех сторон (3 px). Если элемент у самого края окна (фон оверлея, строка на всю ширину),
      // снаружи рамка обрезалась бы краем окна, поэтому тот же отступ берём меньше или рисуем рамку чуть внутри элемента, но тоже поровну со всех сторон
      const room = Math.min(r.x, r.y, window.innerWidth - (r.x + r.w), window.innerHeight - (r.y + r.h));
      let m = Math.min(r.group ? 4 : Math.min(8, Math.max(3, Math.round(Math.min(r.w, r.h) * 0.3))), Math.floor(room));
      if (m < 1) m = r.w > 12 && r.h > 12 ? -2 : 0;
      const glow = m > 0 ? Math.max(0, Math.min(5, Math.floor(room) - m)) : 0;   // свечение с каждой стороны одинаковое и не упирается в край окна
      Object.assign(el.style, { left: `${r.x - m}px`, top: `${r.y - m}px`, width: `${r.w + 2 * m}px`, height: `${r.h + 2 * m}px`, boxShadow: `0 0 0 ${glow}px rgba(226, 185, 59, 0.2)` });
    }
  });
}
function focusTick() {
  if (!focus) return;
  const zs = focus.zones.map((sel) => ({ sel, els: visibleEls(sel) })).filter((z) => z.els.length);
  let steps = [];
  zs.forEach((z, i) => { steps.push({ z: i, mode: 'one' }); if (z.els.length > 1) steps.push({ z: i, mode: 'all' }); });
  if (zs.length > 1) steps.push({ mode: 'overview' });
  let rects = [], box = null;
  if (!steps.length) { drawFrames([]); return reportFocus(null, true); }
  if (focus.i >= steps.length) focus.i = 0;
  const st = steps[focus.i];
  if (focus.solo) rects = [rectOf(zs.flatMap((z) => z.els))];
  else if (st.mode === 'overview') rects = zs.map((z) => rectOf(z.els));
  else if (st.mode === 'one') { box = rectOf(peersOf(zs[st.z].els)); rects = [box]; }
  else { box = rectOf(zs[st.z].els); box.group = true; rects = [box]; }
  drawFrames(rects);
  reportFocus(box, false);
}
let focusSig = '';
function reportFocus(box, empty) {
  const sig = JSON.stringify([box && [Math.round(box.x), Math.round(box.y), Math.round(box.w), Math.round(box.h)], empty]);
  if (sig === focusSig) return;
  focusSig = sig;
  window.parent?.postMessage({ svoyFocusBox: box && { ...box, iw: window.innerWidth, ih: window.innerHeight }, svoyFocusEmpty: empty }, location.origin);
}
function setFocusSel(cfg) {
  clearInterval(focus?.tick); clearInterval(focus?.step);
  document.getElementById('pal-focus-style')?.remove();
  document.getElementById('pal-frames')?.remove();
  document.body.classList.remove('pal-focus', 'pal-solo');
  focusSig = '';
  if (!cfg || !Array.isArray(cfg.zones) || !cfg.zones.length) {
    focus = null;
    window.parent?.postMessage({ svoyFocusBox: null, svoyFocusEmpty: false }, location.origin);
    return;
  }
  const st = document.createElement('style');
  st.id = 'pal-focus-style';
  st.textContent = FRAME_CSS + (cfg.solo ? `\nbody.pal-solo :is(${cfg.zones.join(',')}) > * { visibility: hidden; }` : '');
  document.head.appendChild(st);
  const fr = document.createElement('div');
  fr.id = 'pal-frames';
  document.body.appendChild(fr);
  document.body.classList.add('pal-focus');
  if (cfg.solo) document.body.classList.add('pal-solo');
  focus = { zones: cfg.zones, solo: !!cfg.solo, i: 0, paused: false };
  focus.tick = setInterval(focusTick, 200);
  focus.step = setInterval(() => { if (!focus.paused) focus.i++; }, 2000);
  setTimeout(focusTick, 40);
}

function deliverPalette(vars) {
  const next = vars && typeof vars === 'object' ? vars : {};
  if (JSON.stringify(next) === JSON.stringify(palVars)) return;
  const st = document.documentElement.style;
  for (const k of Object.keys(palVars)) if (!(k in next)) st.removeProperty(k);
  for (const [k, v] of Object.entries(next)) st.setProperty(k, v);
  palVars = next;
  palListeners.forEach((f) => f());
}

// Настройки Laps (JSON): ?laps=..., настройки приложения, панель
let lapsHook = null, lastLaps = null;
const deliverLaps = (obj) => { if (sameSetting(lastLaps,obj)) return; lastLaps = obj; lapsHook?.(obj); };
export const onLapsChange = (fn) => { lapsHook = fn; if (lastLaps) fn(lastLaps); };

// Настройки Rejoin (JSON): ?rejoin=..., настройки приложения, панель
let rejoinHook = null, lastRejoin = null;
const deliverRejoin = (obj) => { if (sameSetting(lastRejoin,obj)) return; lastRejoin = obj; rejoinHook?.(obj); };
export const onRejoinChange = (fn) => { rejoinHook = fn; if (lastRejoin) fn(lastRejoin); };

// Настройки Fuel (JSON): ?fuel=..., настройки приложения, панель
let fuelHook = null, lastFuel = null;
const deliverFuel = (obj) => { if (sameSetting(lastFuel,obj)) return; lastFuel = obj; fuelHook?.(obj); };
export const onFuelChange = (fn) => { fuelHook = fn; if (lastFuel) fn(lastFuel); };

// Настройки Pit Limiter (JSON): ?pitlimit=..., настройки приложения, панель
let pitHook = null, lastPit = null;
const deliverPit = (obj) => { if (sameSetting(lastPit,obj)) return; lastPit = obj; pitHook?.(obj); };
export const onPitChange = (fn) => { pitHook = fn; if (lastPit) fn(lastPit); };

// Настройки Forecast (JSON): ?forecast=..., настройки приложения, панель
let forecastHook = null, lastForecast = null;
const deliverForecast = (obj) => { if (sameSetting(lastForecast,obj)) return; lastForecast = obj; forecastHook?.(obj); };
export const onForecastChange = (fn) => { forecastHook = fn; if (lastForecast) fn(lastForecast); };

// Настройки Pedals (JSON): ?pedals=..., настройки приложения, панель
let pedalsHook = null, lastPedals = null;
const deliverPedals = (obj) => { if (sameSetting(lastPedals,obj)) return; lastPedals = obj; pedalsHook?.(obj); };
export const onPedalsChange = (fn) => { pedalsHook = fn; if (lastPedals) fn(lastPedals); };

// Настройки ABS (JSON): ?abs=..., настройки приложения, панель
let absHook = null, lastAbs = null;
const deliverAbs = (obj) => { if (sameSetting(lastAbs,obj)) return; lastAbs = obj; absHook?.(obj); };
export const onAbsChange = (fn) => { absHook = fn; if (lastAbs) fn(lastAbs); };

// Настройки Radar Bars (JSON): ?radarbars=..., настройки приложения, панель
let rbHook = null, lastRb = null;
const deliverRb = (obj) => { if (sameSetting(lastRb,obj)) return; lastRb = obj; rbHook?.(obj); };
export const onRadarBarsChange = (fn) => { rbHook = fn; if (lastRb) fn(lastRb); };

// Вид плашки лицензии (full | num | letter): ?lic=..., настройки приложения, панель
let licHook = null, lastLic = null;
const deliverLicMode = (m) => { if (sameSetting(lastLic,m)) return; lastLic = m; licHook?.(m); };
export const onLicModeChange = (fn) => { licHook = fn; if (lastLic) fn(lastLic); };

// Знаки после запятой у колонок (JSON {id: 0…3}): ?dec=..., настройки приложения, панель
let decHook = null, lastDec = null;
const deliverDecimals = (obj) => { if (sameSetting(lastDec,obj)) return; lastDec = obj; decHook?.(obj); };
export const onDecimalsChange = (fn) => { decHook = fn; if (lastDec) fn(lastDec); };

// Размеры полей таблицы (JSON {id: %}): ?sizes=..., настройки приложения, панель
let sizesHook = null, lastSizes = null;
const deliverSizes = (obj) => { if (sameSetting(lastSizes,obj)) return; lastSizes = obj; sizesHook?.(obj); };
export const onSizesChange = (fn) => { sizesHook = fn; if (lastSizes) fn(lastSizes); };

// Оформление Relative (JSON): ?rel=..., настройки приложения, панель
let relHook = null, lastRel = null;
const deliverRel = (obj) => { if (sameSetting(lastRel,obj)) return; lastRel = obj; relHook?.(obj); };
export const onRelChange = (fn) => { relHook = fn; if (lastRel) fn(lastRel); };

let standingsHook = null, lastStandings = null;
const deliverStandings = (obj) => { if (sameSetting(lastStandings,obj)) return; lastStandings = obj; standingsHook?.(obj); };
export const onStandingsChange = (fn) => { standingsHook = fn; if (lastStandings) fn(lastStandings); };

// Настройки Traffic (JSON): ?traffic=..., настройки приложения, панель
let trafficHook = null, lastTraffic = null;
const deliverTraffic = (obj) => { if (sameSetting(lastTraffic,obj)) return; lastTraffic = obj; trafficHook?.(obj); };
export const onTrafficChange = (fn) => { trafficHook = fn; if (lastTraffic) fn(lastTraffic); };

let colsHook = null, lastCols = null;
const deliverCols = (ids) => { if (sameSetting(lastCols,ids)) return; lastCols = ids; colsHook?.(ids); };
export const onColumnsChange = (fn) => { colsHook = fn; if (lastCols) fn(lastCols); };

export function setupPage() {
  const params = new URLSearchParams(location.search);
  deliverDesign(validDesign(params.get('design')) ? params.get('design') : 'classic');
  if (params.has('preview')) document.body.classList.add('preview');
  const bg = parseFloat(params.get('bg'));
  if (bg >= 0) setBgOpacity(bg);
  // колонки: из адреса (OBS, превью) → из настроек приложения → сообщением от панели (живое превью)
  if (params.has('layout')) deliverFlagOpts({ layout: params.get('layout') === 'strip' ? 'strip' : 'big' });
  if (params.has('hide')) deliverFlagOpts({ hide: params.get('hide') === '1' });
  const radarQuery = {};
  for (const k of ['range','idle','opacity','near','hideDelay']) if (params.has(k) && params.get(k).trim() !== '') {
    const n=Number(params.get(k)); if(Number.isFinite(n)) radarQuery[k]=n;
  }
  for(const k of ['dist','cls']) if(params.has(k) && ['0','1'].includes(params.get(k))) radarQuery[k]=params.get(k)==='1';
  if(['always','near'].includes(params.get('mode'))) radarQuery.mode=params.get('mode');
  deliverFlagOpts(radarQuery);
  if (params.has('palette')) { try { deliverPalette(JSON.parse(params.get('palette'))); } catch { /* битый адрес — цвета по умолчанию */ } }
  if (params.has('traffic')) { try { deliverTraffic(JSON.parse(params.get('traffic'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('standings')) { try { deliverStandings(JSON.parse(params.get('standings'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('rel')) { try { deliverRel(JSON.parse(params.get('rel'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('lic')) deliverLicMode(params.get('lic'));
  if (params.has('dec')) { try { deliverDecimals(JSON.parse(params.get('dec'))); } catch { /* знаки по умолчанию */ } }
  if (params.has('sizes')) { try { deliverSizes(JSON.parse(params.get('sizes'))); } catch { /* размеры по умолчанию */ } }
  if (params.has('pedals')) { try { deliverPedals(JSON.parse(params.get('pedals'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('abs')) { try { deliverAbs(JSON.parse(params.get('abs'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('radarbars')) { try { deliverRb(JSON.parse(params.get('radarbars'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('forecast')) { try { deliverForecast(JSON.parse(params.get('forecast'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('pitlimit')) { try { deliverPit(JSON.parse(params.get('pitlimit'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('fuel')) { try { deliverFuel(JSON.parse(params.get('fuel'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('rejoin')) { try { deliverRejoin(JSON.parse(params.get('rejoin'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('laps')) { try { deliverLaps(JSON.parse(params.get('laps'))); } catch { /* настройки по умолчанию */ } }
  if (params.has('sectors')) { try { deliverSectors(JSON.parse(params.get('sectors'))); } catch { /* остаются настройки по умолчанию */ } }
  if (params.has('dash')) { try { deliverDash(JSON.parse(params.get('dash'))); } catch { /* битый адрес — остаются настройки по умолчанию */ } }
  if (params.has('cards')) deliverCards(params.get('cards').split(',').filter(Boolean));
  if (params.has('hdr')) deliverHf('header', params.get('hdr').split(',').filter(Boolean));
  if (params.has('ftr')) deliverHf('footer', params.get('ftr').split(',').filter(Boolean));
  if (params.has('scale')) deliverScale(params.get('scale'));
  if (params.has('split')) deliverSplit(parseFloat(params.get('split')));
  const fromUrl = params.get('cols');
  if (fromUrl != null) deliverCols(fromUrl.split(',').filter(Boolean));
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin) return;
    if (Array.isArray(e.data?.svoyColumns)) deliverCols(e.data.svoyColumns);
    if (e.data && 'svoyScale' in e.data) deliverScale(e.data.svoyScale);
    if (e.data?.svoyFlag) deliverFlagOpts(e.data.svoyFlag);
    if (e.data?.svoyDash) deliverDash(e.data.svoyDash);
    if (e.data?.svoySectors) deliverSectors(e.data.svoySectors);
    if (e.data?.svoyLaps) deliverLaps(e.data.svoyLaps);
    if (e.data?.svoyRejoin) deliverRejoin(e.data.svoyRejoin);
    if (e.data?.svoyFuel) deliverFuel(e.data.svoyFuel);
    if (e.data?.svoyPit) deliverPit(e.data.svoyPit);
    if (e.data?.svoyForecast) deliverForecast(e.data.svoyForecast);
    if (e.data?.svoyRadarbars) deliverRb(e.data.svoyRadarbars);
    if (e.data?.svoyPedals) deliverPedals(e.data.svoyPedals);
    if (e.data?.svoyAbs) deliverAbs(e.data.svoyAbs);
    if (e.data?.svoySizes) deliverSizes(e.data.svoySizes);
    if (e.data?.svoyDecimals) deliverDecimals(e.data.svoyDecimals);
    if (typeof e.data?.svoyLicMode === 'string') deliverLicMode(e.data.svoyLicMode);
    if (e.data?.svoyStandings) deliverStandings(e.data.svoyStandings);
    if (e.data?.svoyRel) deliverRel(e.data.svoyRel);
    if (e.data?.svoyTraffic) deliverTraffic(e.data.svoyTraffic);
    if (e.data?.svoyPalette) deliverPalette(e.data.svoyPalette);
    if (e.data && 'svoyFocus' in e.data) setFocusSel(e.data.svoyFocus);
    if (e.data && 'svoyFocusPause' in e.data && focus) focus.paused = !!e.data.svoyFocusPause;
    if (Array.isArray(e.data?.svoyCards)) deliverCards(e.data.svoyCards);
    if (Array.isArray(e.data?.svoyHdr)) deliverHf('header', e.data.svoyHdr);
    if (Array.isArray(e.data?.svoyFtr)) deliverHf('footer', e.data.svoyFtr);
    if (e.data && 'svoySplit' in e.data) deliverSplit(e.data.svoySplit);
    if (window.parent !== window && e.source === window.parent && validDesign(e.data?.svoyDesign)) deliverDesign(e.data.svoyDesign);
  });

  // Мост из preload Electron (если открыто не в Electron — его просто нет)
  const bridge = window.overlayBridge;
  if (bridge) {
    bridge.onSettings((s) => {
      document.body.classList.toggle('edit', !!s.editing);
      setBgOpacity(s.bgOpacity);
      const hint = document.querySelector('.edit-hint');
      if (hint && s.name) hint.textContent = `${s.name} · тяни за края`;
      if (s.flagLayout && !params.has('layout')) deliverFlagOpts({ layout: s.flagLayout });
      const radar = Object.fromEntries(Object.entries(s.radar || {}).filter(([k]) => !params.has(k)));
      deliverFlagOpts({...radar,editing:!!s.editing});
      if ('hideEmpty' in s && !params.has('hide')) deliverFlagOpts({ hide: !!s.hideEmpty });
      if (s.dash && !params.has('dash')) deliverDash(s.dash);
      if (s.palette && !params.has('palette')) deliverPalette(s.palette);
      if (s.traffic && !params.has('traffic')) deliverTraffic(s.traffic);
      if (s.standings && !params.has('standings')) deliverStandings(s.standings);
      if (s.rel && !params.has('rel')) deliverRel(s.rel);
      if (s.sizes && !params.has('sizes')) deliverSizes(s.sizes);
      if (s.decimals && !params.has('dec')) deliverDecimals(s.decimals);
      if (s.licMode && !params.has('lic')) deliverLicMode(s.licMode);
      if (s.pitlimit && !params.has('pitlimit')) deliverPit(s.pitlimit);
      if (s.forecast && !params.has('forecast')) deliverForecast(s.forecast);
      if (s.radarbars && !params.has('radarbars')) deliverRb(s.radarbars);
      if (s.pedals && !params.has('pedals')) deliverPedals(s.pedals);
      if (s.abs && !params.has('abs')) deliverAbs(s.abs);
      if (s.fuel && !params.has('fuel')) deliverFuel(s.fuel);
      if (s.rejoin && !params.has('rejoin')) deliverRejoin(s.rejoin);
      if (s.laps && !params.has('laps')) deliverLaps(s.laps);
      if (s.sectors && !params.has('sectors')) deliverSectors(s.sectors);
      if (Array.isArray(s.cards) && s.cards.length && !params.has('cards')) deliverCards(s.cards.filter((c) => c.on).map((c) => c.id));
      if (Array.isArray(s.header) && !params.has('hdr')) deliverHf('header', s.header.filter((c) => c.on).map((c) => c.id));
      if (Array.isArray(s.footer) && !params.has('ftr')) deliverHf('footer', s.footer.filter((c) => c.on).map((c) => c.id));
      if ('scale' in s && !params.has('scale')) deliverScale(s.scale);
      if ('split' in s && !params.has('split')) deliverSplit(s.split);
      if (Array.isArray(s.columns) && !params.has('cols')) deliverCols(s.columns.filter((c) => c.on).map((c) => c.id));
      // IPC is authoritative even when the native page originally had a query seed.
      deliverDesign(s.widgetDesign);
    });
    addResizeHandles(bridge);
  }
  return params;
}

// ---------- перемещение и растягивание (режим редактирования) ----------
// Как в Laki Overlay: за любое место окно двигается, за правый край, низ и правый нижний угол
// (полоса 18 px) — растягивается. Курсор ведёт главный процесс (там же прилипание к краям),
// страница только сообщает, что взяли, отпустили и зажат ли Shift (Shift — без прилипания).

const GRIPS = ['e', 's', 'se'];

function addResizeHandles(bridge) {
  const start = (e, mode, el) => {
    if (e.button !== 0 || !document.body.classList.contains('edit')) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    bridge.dragStart(mode);
    bridge.setShift(e.shiftKey);
    let shift = e.shiftKey;
    const move = (ev) => { if (ev.shiftKey !== shift) bridge.setShift(shift = ev.shiftKey); };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('lostpointercapture', end);
      bridge.dragEnd();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('lostpointercapture', end);
  };
  for (const edge of GRIPS) {
    const h = document.createElement('div');
    h.className = `rz rz-${edge}`;
    h.addEventListener('pointerdown', (e) => { e.stopPropagation(); start(e, edge, h); });
    document.body.appendChild(h);
  }
  document.documentElement.addEventListener('pointerdown', (e) => start(e, 'move', document.documentElement));
}

// ---------- подгонка под размер окна ----------
// Как картинка: ширина окна задаёт масштаб, высота — сколько строк влезет.
//
//   levels:  массив уровней от полного к минимальному (объекты-флаги колонок)
//   render(level, rows) — нарисовать содержимое; rows — сколько строк данных показать
//   key()    — «форма» данных, от которой зависит естественная ширина (например, мультикласс или нет)

// Колонки не прячем: когда они не помещаются по ширине, масштаб уменьшается (в том числе в превью панели).
export function createFitter({ root, levels, render, key = () => '', ready = () => true, after = null, maxScale = 3.5, minRows = 2, chooseLevel = null, verify = null }) {
  const cache = new Map();
  let memo = null, epoch = 0, guardSig = '', guardLevel = 0;
  const rootStyle = document.documentElement.style;

  // Естественные размеры уровня при масштабе 1: ширина, высота «обвязки» и одной строки
  function measure(levelIdx) {
    const k = `${levelIdx}|${key()}`;
    if (cache.has(k)) return cache.get(k);
    rootStyle.setProperty('--scale', 1);
    document.body.classList.add('measure');
    // Высоту строки берём на заметном числе строк: на трёх-четырёх Standings ещё упирается в минимум по классам
    // (лидеры других классов), и разница между n и n+1 строкой выходит нулевой.
    const sample = (n) => { render(levels[levelIdx], n); return root.offsetHeight; };
    let n = minRows + 8, ha = sample(n);
    const width = root.scrollWidth;
    let row = sample(n + 1) - ha;
    if (row < 4) { n = minRows; ha = sample(n); row = Math.max(sample(n + 1) - ha, 1); }
    const minHeight = sample(minRows);
    document.body.classList.remove('measure');
    const m = { width, row, chrome: Math.max(ha - row * n, 0), minHeight };
    if (width > 0) cache.set(k, m);
    return m;
  }

  function fitInner(minLevel = 0) {
    const W = window.innerWidth, H = window.innerHeight;
    const fixed = fixedScale;
    // Колонки не убираем: если всё не помещается по ширине, уменьшаем масштаб (текст мельче, но видно всё)
    const chosen = chooseLevel?.({ W, H, fixed, levels, measure });
    const idx = Math.max(minLevel, Number.isInteger(chosen) ? Math.max(0, Math.min(levels.length - 1, chosen)) : 0), m = measure(idx);
    const widthScale = Math.min(fixed ?? maxScale, W / Math.max(m.width, 1));
    // Пользовательский масштаб — верхняя граница. Ниже 0.6 сокращаем строки,
    // чтобы не превращать невысокое окно в нечитаемую миниатюру.
    const floor = Math.min(0.6, widthScale);
    let s = Math.min(widthScale, Math.max(floor, H / Math.max(m.minHeight, 1)));
    // При неизменной геометрии достаточно одной отрисовки на тик.
    const sig = `${W}|${H}|${s.toFixed(4)}|${idx}|${key()}|${epoch}`;
    if (memo && memo.sig === sig) {
      rootStyle.setProperty('--scale', memo.scale.toFixed(4));
      render(levels[idx], memo.rows);
      if (root.offsetHeight <= H + 0.5) return { level: idx, scale: memo.scale, rows: memo.rows };
    }
    rootStyle.setProperty('--scale', s.toFixed(4));
    // Заголовки и округление em могут отличаться от замера. Подгоняем по реальному DOM.
    for (let i = 0; i < 2; i++) {
      render(levels[idx], minRows);
      if (root.offsetHeight <= H + 0.5 || s <= floor) break;
      s = Math.max(floor, s * H / Math.max(root.offsetHeight, 1));
      rootStyle.setProperty('--scale', s.toFixed(4));
    }

    // Оценка по замеру приблизительная (заголовки классов, разделители) — доводим по факту бинарным поиском:
    // самое большое число строк, при котором содержимое не выше окна.
    const est = Math.max(Math.floor((H - m.chrome * s) / (m.row * s)), 1);
    const fits = (n) => { render(levels[idx], n); return root.offsetHeight <= H + 0.5; };
    let lo = 1, hi = est + 3;
    if (fits(est)) lo = est; else hi = est - 1;
    if (lo === est) { while (lo < hi && fits(lo + 1)) lo++; }
    else { while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(mid)) lo = mid; else hi = mid - 1; } }
    const rows = lo;
    render(levels[idx], rows);
    memo = { sig, rows, scale: s };
    return { level: idx, scale: s, rows };
  }

  // after(result) — довести раскладку после подгонки (например, распределить лишнюю ширину между панелями)
  function fit() {
    if (!ready()) { memo = null; return null; }
    const currentGuard=()=>JSON.stringify([window.innerWidth,window.innerHeight,fixedScale,key(),epoch]);
    const g=currentGuard();if(g!==guardSig){guardSig=g;guardLevel=0;}
    let r=fitInner(guardLevel);after?.(r);
    if(verify&&verify(r)===false){
      // A font/data shape can change after the natural-size cache was made.
      // First remeasure the same allowed level; then project optional columns
      // atomically if the actual identity lane still cannot hold them.
      cache.clear();memo=null;epoch++;
      r=fitInner(guardLevel);after?.(r);
      while(verify(r)===false&&r.level<levels.length-1){guardLevel=r.level+1;r=fitInner(guardLevel);after?.(r);}
      guardSig=currentGuard();
    }
    reportContent();return r;
  }

  // Где в окне лежит содержимое: панель по этому прямоугольнику увеличивает превью (таблица не всегда занимает всё окно)
  let contentSig = '';
  function reportContent() {
    if (window.parent === window) return;
    const r = root.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return;
    const box = { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    const sig = JSON.stringify([widgetDesign,box]);
    if (sig === contentSig) return;
    contentSig = sig;
    window.parent.postMessage({ svoyContent: box, svoyContentDesign: widgetDesign }, location.origin);
  }

  window.addEventListener('resize', () => fit.last && fit());
  scaleListeners.push(() => fit.last && fit());
  document.fonts?.ready.then(() => { cache.clear(); epoch++; if (fit.last) fit(); });
  return {
    fit() { fit.last = true; return fit(); },
    invalidate() { cache.clear(); epoch++; },
  };
}

function setBgOpacity(a) {
  if (a == null) return;
  document.documentElement.style.setProperty('--bg-a', a);
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function fmtIrating(ir) {
  if (!Number.isSafeInteger(ir) || ir <= 0) return '–';
  return ir >= 1000 ? (ir / 1000).toFixed(1) + 'k' : String(ir);
}

// 1234.5 -> "00:20:34"
export function fmtClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '--:--:--';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return [h, m, r].map((x) => String(x).padStart(2, '0')).join(':');
}

// 2700 -> "00:45m"
export function fmtDuration(sec) {
  if (!Number.isFinite(sec)||sec<0) return '∞';
  const m = Math.round(sec / 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}m`;
}

// 98.0217 -> "01:38.021"
export function fmtLap(sec, dec = 3) {
  if (!Number.isFinite(sec) || sec <= 0) return dec ? `--:--.${'-'.repeat(dec)}` : '--:--';
  if (dec === 0) {
    const t = Math.round(sec);
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }
  sec = Math.round(sec * 10 ** dec) / 10 ** dec;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(dec).padStart(dec + 3, '0')}`;
}

export const ARROW_UP = '<svg viewBox="0 0 10 10"><path d="M1 7 L5 2.5 L9 7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const ARROW_DOWN = '<svg viewBox="0 0 10 10"><path d="M1 3 L5 7.5 L9 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// showDelta: Relative показывает колонку дельты всегда (даже пустую), чтобы плашки были одной ширины
export function iratingBadge(ir,delta,showDelta=delta!=null,estimated=true,labelled=false,projectionOnly=false){
  if(labelled){
    const base=fmtIrating(ir), known=Number.isFinite(delta)&&Number.isSafeInteger(ir)&&ir>0;
    const baseTitle=Number.isSafeInteger(ir)&&ir>0?'Текущий iRating: '+ir:'Текущий iRating: нет данных';
    const current=projectionOnly?'':'<span class="meta-atom meta-current" title="'+esc(baseTitle)+'" aria-label="'+esc(baseTitle)+'"><small class="meta-key">iR</small><span class="meta-value">'+esc(base)+'</span></span>';
    let forecast='';
    if(showDelta&&known){
      const signed=(delta>0?'+':delta<0?'−':'')+Math.abs(delta);
      const cls=known&&delta>0?' gain':known&&delta<0?' lose':'';
      const title=known?'Прогноз изменения iRating: '+signed+' (не официальный результат)':'Прогноз изменения iRating: нет данных';
      const arrow=delta>0?'↑':delta<0?'↓':'';
      forecast='<span class="meta-atom meta-forecast" title="'+esc(title)+'" aria-label="'+esc(title)+'">'+(projectionOnly?'<small class="meta-key">iR</small>':'')+'<span class="delta meta-value'+cls+'">'+(arrow?'<span class="meta-direction" aria-hidden="true">'+arrow+'</span>':'')+(delta===0?'±0':Math.abs(delta))+'</span></span>';
    }
    if(projectionOnly&&!forecast)return '';
    return '<span class="badge meta-ir'+(forecast?' with-delta':'')+'">'+current+forecast+'</span>';
  }
  if(!showDelta)return `<span class="badge">${fmtIrating(ir)}</span>`;
  const known=Number.isFinite(delta)&&Number.isSafeInteger(ir)&&ir>0;
  const d=known?`${estimated?'≈':''}${delta>0?ARROW_UP:delta<0?ARROW_DOWN:''}${Math.abs(delta)}`:'';
  const cls=known&&delta>0?'gain':known&&delta<0?'lose':'';
  return `<span class="badge with-delta">${fmtIrating(ir)}<span class="delta ${cls}"${known?' title="Projected iRating change if ranked (approximate, not official)"':''}>${d}</span></span>`;
}

export function licenseBadge(lic, mode = 'full', labelled = false) {
  if (!lic) return '';
  const m = mode === 'num' ? ' m-num' : mode === 'letter' ? ' m-letter' : '';
  const exact=Number.isFinite(lic.safetyRating)&&lic.safetyRating>=0&&lic.safetyRating<=4.99?'Official license '+(lic.nativeClass??lic.name)+', Safety Rating '+lic.safetyRating.toFixed(2):null;
  const accessible=exact?' role="img" title="'+esc(exact)+'" aria-label="'+esc(exact)+'"':'';
  const style='--lic:var(--lic-'+(lic.name==='W'?'p':esc(String(lic.name).toLowerCase()))+', '+esc(lic.bgColor)+');--lic-dark:var(--lic-'+(lic.name==='W'?'p':esc(String(lic.name).toLowerCase()))+'-d, '+esc(lic.darkBgColor)+')';
  if(labelled){
    const valid=Number.isFinite(lic.safetyRating)&&lic.safetyRating>=0&&lic.safetyRating<=4.99;
    const sr=valid?lic.safetyRating.toFixed(2):'—';
    const letter=mode==='num'?'':'<span class="meta-atom meta-lic"><small class="meta-key">LIC</small><span class="letter meta-value">'+esc(lic.name)+'</span></span>';
    const rank=mode==='letter'?'':'<span class="meta-atom meta-sr"><small class="meta-key">SR</small><span class="sr meta-value">'+esc(sr)+'</span></span>';
    return '<span class="lic meta-license"'+accessible+' style="'+style+'">'+letter+rank+'</span>';
  }
  return `<span class="lic${m}"${accessible} style="--lic:var(--lic-${lic.name === 'W' ? 'p' : esc(String(lic.name).toLowerCase())}, ${esc(lic.bgColor)});--lic-dark:var(--lic-${lic.name === 'W' ? 'p' : esc(String(lic.name).toLowerCase())}-d, ${esc(lic.darkBgColor)})"><span class="sr">${esc(lic.safetyRank)}</span><span class="letter">${esc(lic.name)}</span></span>`;
}
