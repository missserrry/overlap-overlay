// Блоки рабочей области окна «Телеметрия» и галерея, из которой их перетаскивают.
// У каждого блока шапка: ручка (перетащить в другое место), название, свои кнопки и ✕ (убрать).
import { TrackScene } from './scene.js';
import { Charts, CHANNELS, DEFAULT_CHANNELS } from './charts.js';
import { coversDist, fmtLap } from './laps.js';

const icon = (name, cls = '') => `<i class="ico ${cls}" style="--i:url(/vendor/icons/${name}.svg)"></i>`;
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const CAMS = [['top', 'Сверху', 'Вид сверху: едет за машиной (потяните мышью — свободный вид), зажмите колесо и ведите вверх-вниз — наклон'], ['chase', '3D', 'От третьего лица']];
export const WHEEL = '<svg class="wheel" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9.5"/><path d="M2.8 11.2h6.4M14.8 11.2h6.4M12 14.2v7.2"/><circle cx="12" cy="12" r="2.6"/></svg>';

// Галерея: блоки и отдельные каналы графиков. spec — с чем блок появляется (дальше его настраивают в шапке);
// у каналов — channel: их бросают в блок «Графики» (между панелями) или в пустое место — тогда появится новый блок графиков
export const GALLERY = [
  { id: 'view-top', kind: 'view', title: 'Трасса сверху', desc: 'Сверху за машиной по ходу движения; потяните — свободный вид, зажатое колесо — наклон', icon: 'map', spec: { cam: 'top', follow: true, tilt: 0, hud: false } },
  { id: 'view-3d', kind: 'view', title: 'Трасса 3D', desc: 'От третьего лица, как в Race Overlay', icon: 'car', spec: { cam: 'chase', hud: true } },
  { id: 'charts', kind: 'charts', title: 'Графики', desc: 'Дельта, скорость, газ, тормоз, передача, руль друг под другом', icon: 'chart-line', spec: { channels: DEFAULT_CHANNELS } },
  { id: 'inputs', kind: 'inputs', title: 'Приборы', desc: 'Руль, газ, тормоз, передача и скорость А и Б и дельта прямо сейчас', icon: 'layers-2', spec: {} },
  { id: 'map', kind: 'map', title: 'Карта', desc: 'Схема трассы с машинами и секторами', icon: 'route', spec: {} },
  { id: 'sectors', kind: 'sectors', title: 'Сектора', desc: 'Время секторов А и Б и разница', icon: 'table', spec: {} },
];
export const GALLERY_CHANNELS = [
  { channel: 'delta', desc: 'Где вы выигрываете и проигрываете эталону Б', icon: 'activity' },
  { channel: 'speed', desc: 'Скорость А и Б по дистанции', icon: 'timer' },
  { channel: 'thr', desc: 'Газ, %', icon: 'chevrons-up' },
  { channel: 'brk', desc: 'Тормоз, %', icon: 'chevrons-down' },
  { channel: 'gear', desc: 'Передача', icon: 'cog' },
  { channel: 'steer', desc: 'Угол руля, градусы', icon: 'rotate-ccw' },
  { channel: 'rpm', desc: 'Обороты двигателя', icon: 'gauge' },
  { channel: 'clu', desc: 'Сцепление, %', icon: 'disc' },
].map((g) => ({ ...g, title: CHANNELS.find((c) => c.id === g.channel).title }));
export const chartsSpec = (channels) => ({ kind: 'charts', title: 'Графики', channels, follow: true });
export const galleryItem = (id) => GALLERY.find((g) => g.id === id);
export const newSpec = (id) => {
  const g = galleryItem(id);
  // у трассы камера переключается в шапке, поэтому и название одно — «Трасса»
  return JSON.parse(JSON.stringify({ kind: g.kind, title: g.kind === 'view' ? 'Трасса' : g.title, ...g.spec }));
};

class Block {
  constructor(spec, ctx, tools = '') {
    this.spec = spec;
    this.kind = spec.kind;
    this.ctx = ctx;
    this.el = document.createElement('div');
    this.el.className = 'blk';
    this.el.dataset.kind = spec.kind;
    this.el.innerHTML = `<div class="blk-h">
        <button class="grip" title="Перетащите: к краю другого блока — встанет рядом, в середину — поменяются местами">${icon('grip-vertical', 'sm')}</button>
        <span class="blk-title">${esc(spec.title)}</span>
        ${tools}
        <button class="ibtn close" data-close title="Убрать блок (вернуть можно из галереи)">${icon('x', 'sm')}</button>
      </div>
      <div class="blk-body"></div>`;
    this.body = this.el.querySelector('.blk-body');
    this.el.querySelector('.grip').addEventListener('pointerdown', (e) => ctx.drag(this, e));
    this.el.querySelector('[data-close]').addEventListener('click', () => ctx.remove(this));
    this.el.addEventListener('pointerdown', () => ctx.activate(this), true);
  }

  setData() {}
  render() {}
  dispose() {}
}

// ---------- трасса ----------

export class ViewBlock extends Block {
  constructor(spec, ctx) {
    super(spec, ctx, `
      <div class="seg cams">${CAMS.map(([k, t, tip]) => `<button data-c="${k}" title="${tip}">${t}</button>`).join('')}</div>
      <span class="sp"></span>
      <button class="ibtn" data-a="follow" title="Следить за машиной (C)">${icon('locate-fixed', 'sm')}</button>
      <button class="ibtn" data-a="hud" title="Плашки педалей и дельта поверх трассы">${icon('gauge', 'sm')}</button>
      <button class="ibtn" data-a="zoomOut" title="Отдалить">${icon('minus', 'sm')}</button>
      <button class="ibtn" data-a="zoomIn" title="Приблизить">${icon('plus', 'sm')}</button>
      <button class="ibtn" data-a="fit" title="Вся трасса (F)">${icon('maximize-2', 'sm')}</button>`);
    this.body.innerHTML = `<canvas class="scene"></canvas><div class="geo-note" hidden>Нет GPS-координат. Графики и приборы доступны.</div><canvas class="minimap" width="360" height="260"></canvas>
      <div class="hud"><div class="inputs"></div><div class="delta"></div></div>`;
    this.scene = new TrackScene(this.body.querySelector('.scene'));
    // прежний режим «за машиной» — теперь вид сверху со слежением
    if (spec.cam === 'follow') { spec.cam = 'top'; spec.follow = true; }
    this.scene.follow = spec.follow !== false;
    this.scene.setTilt(spec.tilt || 0);
    this.scene.onFollowChange = (on) => { this.spec.follow = on; this.paint(); this.ctx.save(); };
    this.scene.onTilt = (t) => { this.spec.tilt = Math.round(t * 1000) / 1000; this.ctx.save(); };
    this.mini = this.body.querySelector('.minimap');
    this.geoNote = this.body.querySelector('.geo-note');
    this.hudEl = this.body.querySelector('.hud');
    this.inputsEl = this.body.querySelector('.inputs');
    this.deltaEl = this.body.querySelector('.delta');
    this.last = { inputs: '', delta: '' };
    this.el.querySelector('.blk-h').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.c) this.setCam(b.dataset.c);
      const a = b.dataset.a;
      if (a === 'hud') { this.spec.hud = !this.spec.hud; this.paint(); this.ctx.save(); }
      if (a === 'follow') this.setFollow(!this.scene.follow);
      if (a === 'zoomIn') this.scene.zoomBy(0.7);
      if (a === 'zoomOut') this.scene.zoomBy(1 / 0.7);
      if (a === 'fit') this.fit();
    });
    this.paint();
  }

  setCam(mode, apply = true) {
    if (mode === 'follow') { mode = 'top'; this.setFollow(true); }
    this.spec.cam = mode;
    if (apply) this.scene.setMode(mode);
    this.paint();
    this.ctx.save();
  }

  setFollow(on) {
    this.scene.setFollow(on);
    this.spec.follow = !!on;
    if (this.spec.cam !== 'top') { this.spec.cam = 'top'; this.scene.setMode('top'); }
    this.paint();
    this.ctx.save();
  }

  // вся трасса: свободный вид сверху, север вверху
  fit() {
    this.scene.setFollow(false);
    this.spec.follow = false;
    this.scene.setMode('top');
    this.scene.fit();
    this.setCam('top', false);
  }

  paint() {
    this.el.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === this.spec.cam));
    this.el.querySelector('[data-a=hud]').classList.toggle('on', !!this.spec.hud);
    const fol = this.el.querySelector('[data-a=follow]');
    fol.classList.toggle('on', this.spec.cam === 'top' && this.scene?.follow !== false && this.spec.follow !== false);
    fol.hidden = this.spec.cam !== 'top';
    this.hudEl.hidden = !this.spec.hud;
  }

  render(f) {
    const positioned = (st) => st && Number.isFinite(st.x) && Number.isFinite(st.z) ? st : null;
    const a = positioned(f.sa), b = positioned(f.sb);
    this.geoNote.hidden = !f.has || !!(f.track && a);
    this.scene.setCar('a', a);
    this.scene.setCar('b', b);
    this.scene.render(a, f.dt);
    const hud = !!(this.spec.hud && f.has);
    this.hudEl.hidden = !hud;
    if (hud) {
      if (f.inputs !== this.last.inputs) { this.inputsEl.innerHTML = f.inputs; this.last.inputs = f.inputs; }
      if (f.delta !== this.last.delta) { this.deltaEl.innerHTML = f.delta; this.deltaEl.hidden = !f.delta; this.last.delta = f.delta; }
    }
    // миникарта — когда трасса не видна целиком (сверху её и так видно)
    const showMini = f.has && !!f.mini && this.spec.cam !== 'top';
    this.mini.hidden = !showMini;
    if (showMini) drawMinimap(this.mini, f.mini, a, b);
  }

  dispose() {
    try { this.scene.renderer.dispose(); this.scene.renderer.forceContextLoss(); } catch { /* уже освобождён */ }
  }
}

function drawMinimap(c, mini, sa, sb) {
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.lineJoin = 'round';
  g.strokeStyle = '#3a3f46'; g.lineWidth = 9; g.stroke(mini.path);
  g.strokeStyle = '#23272d'; g.lineWidth = 5; g.stroke(mini.path);
  const dot = (s, color) => {
    if (!s) return;
    const [x, y] = mini.map(s.x, s.z);
    g.fillStyle = color; g.strokeStyle = '#0b0c0e'; g.lineWidth = 3;
    g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fill(); g.stroke();
  };
  dot(sb, '#F29A38');
  dot(sa, '#4A9BF5');
}

// ---------- графики ----------

export class ChartsBlock extends Block {
  constructor(spec, ctx) {
    super(spec, ctx, `
      <span class="sp"></span>
      <label class="ch-check" title="Ведите мышью по графику — машины на трассе и камеры едут за курсором (проигрывание встаёт на паузу). Клик — закрепить машину в точке и увести мышь, ещё клик — отпустить"><input type="checkbox" data-a="follow"><i></i>Курсор за мышью</label>
      <button class="ch-btn accent" data-a="all" title="Показать весь круг (двойной клик по графику)">Весь круг</button>
      <button class="ch-btn" data-a="channels" aria-haspopup="dialog">Каналы</button>`);
    this.body.innerHTML = '<canvas class="chart"></canvas><div class="ch-pop" hidden></div>';
    this.pop = this.body.querySelector('.ch-pop');
    this.charts = new Charts(this.body.querySelector('.chart'), {
      onSeek: (d, o) => ctx.seekDist(d, o),
      onPanelDrag: (id, e) => ctx.dragChannel(e, { id, from: this }),
      onWeights: (w) => { this.spec.heights = w; ctx.save(); },
    });
    this.charts.setChannels(spec.channels || DEFAULT_CHANNELS);
    this.charts.setWeights(spec.heights);
    // ведение мышью по графику включено, пока его не выключили
    this.charts.follow = spec.follow !== false;
    const follow = this.el.querySelector('[data-a=follow]');
    follow.checked = this.charts.follow;
    follow.addEventListener('change', () => { this.charts.follow = this.spec.follow = follow.checked; this.charts.pinned = false; ctx.save(); });
    this.el.querySelector('.blk-h').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b?.dataset.a === 'all') this.charts.resetView();
      if (b?.dataset.a === 'channels') { this.renderPop(); this.pop.hidden = !this.pop.hidden; }
    });
    this.pop.addEventListener('change', () => {
      const on = new Set([...this.pop.querySelectorAll('input:checked')].map((x) => x.dataset.ch));
      this.spec.channels = CHANNELS.map((c) => c.id).filter((id) => on.has(id));
      this.charts.setChannels(this.spec.channels);
      ctx.save();
    });
    this.onDoc = (e) => {
      if (!this.pop.hidden && !e.target.closest('.ch-pop') && e.target.closest('button')?.dataset.a !== 'channels') this.pop.hidden = true;
    };
    document.addEventListener('pointerdown', this.onDoc);
  }

  // поставить канал на место index (если он уже есть в блоке — переставить)
  insertChannel(id, index) {
    const list = [...this.spec.channels];
    const old = list.indexOf(id);
    if (old >= 0) { list.splice(old, 1); if (old < index) index--; }
    list.splice(Math.max(0, Math.min(list.length, index)), 0, id);
    this.spec.channels = list;
    this.charts.setChannels(list);
    this.ctx.save();
  }

  removeChannel(id) {
    this.spec.channels = this.spec.channels.filter((c) => c !== id);
    this.charts.setChannels(this.spec.channels);
    this.ctx.save();
  }

  renderPop() {
    this.pop.innerHTML = CHANNELS.map((c) => `<label><input type="checkbox" data-ch="${c.id}" ${this.charts.channels.includes(c.id) ? 'checked' : ''}>${c.title}${c.needB ? '<small>нужен Б</small>' : ''}</label>`).join('');
  }

  setData(d) {
    if (this.charts.a !== d.a || this.charts.b !== d.b) this.charts.setData(d.a, d.b, d.L, d.sectors);
  }

  render(f) {
    if (!f.has) return;
    // дельта без эталона — подсказка вместо пустого графика
    this.charts.render(f.sa.dist);
  }

  dispose() { document.removeEventListener('pointerdown', this.onDoc); }
}

// ---------- приборы ----------

export class InputsBlock extends Block {
  constructor(spec, ctx) {
    super(spec, ctx, '<span class="sp"></span>');
    this.body.innerHTML = '<div class="gauges"></div>';
    this.box = this.body.firstElementChild;
    this.last = '';
  }

  render(f) {
    if (!f.has) { if (this.last) { this.box.innerHTML = ''; this.last = ''; } return; }
    const row = (key, s) => {
      if (!s) return '';
      const pct = (v) => Number.isFinite(v) ? Math.round(Math.max(0, Math.min(1, v)) * 100) : null;
      const label = (v) => pct(v) == null ? '—' : `${pct(v)}%`;
      const gear = s.gear == null ? '—' : s.gear < 0 ? 'R' : s.gear === 0 ? 'N' : String(s.gear);
      return `<div class="g-row" style="--c:var(--car-${key})">
        <span class="tag ${key}">${key === 'a' ? 'А' : 'Б'}</span>
        <span class="g-wheel" style="${Number.isFinite(s.steer) ? `transform:rotate(${(-s.steer).toFixed(1)}deg)` : 'opacity:.35'}" title="${Number.isFinite(s.steer) ? '' : 'Нет данных о руле'}">${WHEEL}</span>
        <div class="g-bars">
          <div class="g-bar thr"><i style="width:${pct(s.thr) ?? 0}%"></i><b>${label(s.thr)}</b></div>
          <div class="g-bar brk"><i style="width:${pct(s.brk) ?? 0}%"></i><b>${label(s.brk)}</b></div>
        </div>
        <span class="g-gear">${gear}</span>
        <span class="g-spd">${Number.isFinite(s.speed) ? (s.speed * 3.6).toFixed(0) : '—'}<small>км/ч</small></span>
      </div>`;
    };
    const html = `${row('a', f.sa)}${row('b', f.sb)}${f.delta ? `<div class="g-delta">${f.delta}</div>` : ''}`;
    if (html !== this.last) { this.box.innerHTML = html; this.last = html; }
  }
}

// ---------- карта ----------

export class MapBlock extends Block {
  constructor(spec, ctx) {
    super(spec, ctx, '<span class="sp"></span>');
    this.body.innerHTML = '<canvas class="map"></canvas>';
    this.canvas = this.body.firstElementChild;
    this.key = '';
  }

  render(f) {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); this.key = ''; }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const tr = f.track;
    if (!tr) {
      if (f.has) { g.fillStyle = '#8A9099'; g.font = '12px system-ui'; g.textAlign = 'center'; g.fillText('Нет GPS-координат', w / 2, h / 2); }
      return;
    }
    const key = `${w}x${h}|${tr.n}|${tr.pts[0]}`;
    if (key !== this.key) {
      // схема вписывается в блок; поворот не нужен — север вверху, как на виде сверху
      const pts = tr.pts, n = tr.n;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = 0; k < n; k++) { x0 = Math.min(x0, pts[k * 3]); x1 = Math.max(x1, pts[k * 3]); z0 = Math.min(z0, pts[k * 3 + 2]); z1 = Math.max(z1, pts[k * 3 + 2]); }
      const pad = 18;
      const s = Math.min((w - pad * 2) / (x1 - x0 || 1), (h - pad * 2) / (z1 - z0 || 1));
      const ox = (w - (x1 - x0) * s) / 2, oz = (h - (z1 - z0) * s) / 2;
      this.map = (x, z) => [ox + (x - x0) * s, oz + (z - z0) * s];
      this.path = new Path2D();
      for (let k = 0; k < n; k++) { const [px, py] = this.map(pts[k * 3], pts[k * 3 + 2]); k ? this.path.lineTo(px, py) : this.path.moveTo(px, py); }
      if (tr.closed) this.path.closePath();
      this.marks = [0, ...(tr.sectors || [])].map((k) => this.map(pts[k * 3], pts[k * 3 + 2]));
      this.key = key;
    }
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.strokeStyle = '#3a3f46'; g.lineWidth = 12; g.stroke(this.path);
    g.strokeStyle = '#24272e'; g.lineWidth = 8; g.stroke(this.path);
    this.marks.forEach(([x, y], k) => {
      g.fillStyle = k ? '#E2B93B' : '#E9EAEC';
      g.beginPath(); g.arc(x, y, k ? 3.5 : 4.5, 0, Math.PI * 2); g.fill();
    });
    const dot = (st, color) => {
      if (!st || !Number.isFinite(st.x) || !Number.isFinite(st.z)) return;
      const [x, y] = this.map(st.x, st.z);
      g.fillStyle = color; g.strokeStyle = '#0b0c0e'; g.lineWidth = 3;
      g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fill(); g.stroke();
    };
    dot(f.sb, '#F29A38');
    dot(f.sa, '#4A9BF5');
  }
}

// ---------- сектора ----------

// Граница сектора должна быть внутри записанной дистанции, а не в области зажатого к краю timeAtDist.
// Ищем первое пересечение (в том числе если машина остановилась точно на границе).
function sectorCrossing(lap, d) {
  if (!coversDist(lap, d)) return null;
  let lo = 0, hi = lap.n - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (lap.dist[mid] >= d) hi = mid; else lo = mid + 1; }
  const i = lo, end = lap.t[i];
  if (!Number.isFinite(end)) return null;
  if (lap.dist[i] === d) return end;
  if (!i) return null;
  const start = lap.t[i - 1], a = lap.dist[i - 1], z = lap.dist[i];
  if (!Number.isFinite(start) || end <= start || end - start > 0.5 || !(z > a)) return null;
  return start + (end - start) * (d - a) / (z - a);
}

function sectorBounds(L, sectors) {
  if (!(Number.isFinite(L) && L > 0) || !Array.isArray(sectors) || !sectors.length ||
      sectors.some((p, i) => !Number.isFinite(p) || p <= 0 || p >= 1 || (i && p <= sectors[i - 1]))) return [];
  return [0, ...sectors.map((p) => p * L), L];
}

function sectorTimes(lap, bounds) {
  if (!lap?.lap?.complete || !bounds.length) return null;
  const total = Number.isFinite(lap.lap.time) && lap.lap.time > 0 ? lap.lap.time : null;
  // Полный круг подтверждает пересечение линии. Для внутренних границ требуются записанные точки.
  const crossings = [0, ...bounds.slice(1, -1).map((d) => sectorCrossing(lap, d)), total];
  return crossings.slice(0, -1).map((a, i) => {
    const b = crossings[i + 1];
    return Number.isFinite(a) && Number.isFinite(b) && b > a ? b - a : null;
  });
}

// Подсказываем только по действительно сопоставимым границам: iRacing отдаёт их в SplitTimeInfo.
// LMU пока использует оценочную длину, а MoTeC не отдаёт границы секторов — без вывода о потере.
export function largestSectorLoss(data, rows) {
  const { a, b, L, sectors } = data;
  if (!a?.lap?.complete || !b?.lap?.complete || !a.meta?.trackId || a.meta.trackId !== b.meta?.trackId ||
      !sectorBounds(L, sectors).length || rows.length !== sectors.length + 1) return null;
  const matches = (lap) => lap.meta.source === 'iracing' && lap.meta.trackLengthEstimated !== true &&
    Number.isFinite(lap.meta.trackLength) && Math.abs(lap.meta.trackLength - L) <= 1 &&
    Array.isArray(lap.meta.sectors) && lap.meta.sectors.length === sectors.length &&
    lap.meta.sectors.every((p, i) => Number.isFinite(p) && Math.abs(p - sectors[i]) <= 0.00001);
  if (!matches(a) || !matches(b) || rows.some((r) => !Number.isFinite(r.a) || !Number.isFinite(r.b) || r.a <= 0 || r.b <= 0)) return null;
  const ms = rows.map((r) => Math.round((r.a - r.b) * 1000));
  const max = Math.max(0, ...ms);
  if (!max) return null;
  const index = ms.indexOf(max), ties = ms.filter((v) => v === max).length;
  return { index, value: (max / 1000).toFixed(3), ties };
}

export class SectorsBlock extends Block {
  constructor(spec, ctx) {
    super(spec, ctx, '<span class="sp"></span>');
    this.body.innerHTML = '<div class="sec"></div>';
    this.box = this.body.firstElementChild;
    this.rows = null;
    this.cur = -1;
    this.loss = null;
    this.box.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-loss-sector]');
      if (!btn || !this.loss || Number(btn.dataset.lossSector) !== this.loss.index) return;
      this.ctx.zoomSector(this.loss.index, this.bounds[this.loss.index]);
    });
  }

  // время секторов: от границы до границы по дистанции; последний сектор — до конца круга
  setData(d) {
    if (this.a === d.a && this.b === d.b) return;
    this.a = d.a; this.b = d.b; this.loss = null;
    if (!d.a || !d.a.lap?.complete) {
      this.rows = null;
      this.box.innerHTML = d.a ? '<p class="sec-hint">Нужен полный круг для итогов секторов.</p>' : '';
      return;
    }
    this.bounds = sectorBounds(d.L, d.sectors);
    const ta = sectorTimes(d.a, this.bounds) || [], tb = sectorTimes(d.b, this.bounds);
    this.rows = ta.map((t, k) => ({ a: t, b: tb ? tb[k] : null }));
    this.total = { a: d.a.lap.time ?? null, b: d.b?.lap?.complete ? d.b.lap.time ?? null : null };
    this.loss = largestSectorLoss(d, this.rows);
    this.cur = -1;
    this.paint(-1);
  }

  paint(cur) {
    const diff = (a, b) => {
      if (!Number.isFinite(a) || !Number.isFinite(b)) return '<td class="d">—</td>';
      const v = a - b, value = Math.abs(v).toFixed(3);
      const sign = Number(value) === 0 ? '' : v > 0 ? '+' : '−';
      return `<td class="d ${sign === '+' ? 'loss' : sign === '−' ? 'gain' : ''}">${sign}${value}</td>`;
    };
    const sec = (v) => (!Number.isFinite(v) ? '—' : v < 60 ? v.toFixed(3) : fmtLap(v));
    const loss = this.loss;
    const insight = loss ? `<button class="sec-loss" type="button" data-loss-sector="${loss.index}" title="Показать сектор в графиках и перемотать круг"><span>Наибольшая потеря А к Б${loss.ties > 1 ? ' · есть равная' : ''}</span><b>S${loss.index + 1} · +${loss.value} с ${icon('arrow-right', 'sm')}</b></button>` : '';
    this.box.innerHTML = `${insight}<table>
      <thead><tr><th></th><th><span class="tag a">А</span></th><th><span class="tag b">Б</span></th><th>Разница</th></tr></thead>
      <tbody>${this.rows.map((r, k) => `<tr class="${k === cur ? 'cur' : ''}"><td class="n">S${k + 1}</td><td>${sec(r.a)}</td><td>${sec(r.b)}</td>${diff(r.a, r.b)}</tr>`).join('')}</tbody>
      <tfoot><tr><td class="n">Круг</td><td>${fmtLap(this.total.a)}</td><td>${this.total.b == null ? '—' : fmtLap(this.total.b)}</td>${diff(this.total.a, this.total.b)}</tr></tfoot>
    </table>${this.bounds.length ? '' : '<p class="sec-hint">В записи нет известных границ секторов.</p>'}${this.b ? '' : '<p class="sec-hint">Выберите эталон — кнопка «Б» у круга, — чтобы увидеть разницу.</p>'}`;
  }

  render(f) {
    if (!this.rows?.length || !f.has) return;
    let k = 0;
    while (k < this.bounds.length - 2 && f.sa.dist >= this.bounds[k + 1]) k++;
    if (k !== this.cur) {
      this.cur = k;
      this.box.querySelectorAll('tbody tr').forEach((el, i) => el.classList.toggle('cur', i === k));
    }
  }
}

export const BLOCKS = { view: ViewBlock, charts: ChartsBlock, inputs: InputsBlock, map: MapBlock, sectors: SectorsBlock };
