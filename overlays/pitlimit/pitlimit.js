import { connect, setupPage, onPitChange, onDesignChange } from '/common/overlay.js';
import { timingReceiver } from '/common/timing-freshness.js';

const params = setupPage();
const FORCE = params.get('force') === '1';   // превью в панели: по кругу показываем все состояния
const root = document.getElementById('root');

// по умолчанию совпадает со схемой в src/main/layouts.js (PITLIMIT_SCHEMA)
const DEFAULTS = { exitSeconds: 3, tolerance: 1, units: 'auto', bar: true, hint: true };
let cfg = { ...DEFAULTS };
let model = null,observedAt=null;

const KPH_PER_MPH = 1.609344;
const CHECK = '<svg class="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/></svg>';

// Режим превью: превышение, замедление с лимитером, выезд.
function demoModel() {
  const fixed = params.get('phase');   // ?phase=0|1|2 — зафиксировать состояние (для проверки)
  const phase = fixed != null ? Number(fixed) : ((Date.now() / 3000) | 0) % 3, f = (Date.now() % 3000) / 3000;
  if (phase === 0) return { active: true, mode: 'limit', speed: 100 - f * 25, limit: 60, limiter: false, imperial: false };
  if (phase === 1) return { active: true, mode: 'limit', speed: 62 - f * 3, limit: 60, limiter: true, imperial: false };
  return { active: true, mode: 'exit', speed: 58, limit: 60, limiter: false, imperial: false, sinceExit: 500 };
}

function render() {
  const m = FORCE ? demoModel() : model;
  if (!m || !m.active || m.mode === 'hidden') { root.classList.add('hidden'); return; }
  // «Можно ехать» показывается заданное число секунд
  if (m.mode === 'exit' && (!Number.isFinite(m.sinceExit)||m.sinceExit+(FORCE?0:Math.max(0,performance.now()-observedAt))>=cfg.exitSeconds*1000)) { root.classList.add('hidden'); return; }
  root.classList.remove('hidden');

  const mph = cfg.units === 'mph' || (cfg.units === 'auto' && m.imperial);
  const k = mph ? 1 / KPH_PER_MPH : 1, unit = mph ? 'mph' : 'km/h';
  const speed = Number.isFinite(m.speed) && m.speed >= 0 ? m.speed * k : null;
  const limit = Number.isFinite(m.limit) && m.limit > 0 ? m.limit * k : null;

  if (m.mode === 'exit') {
    root.className = 'pl go';
    root.innerHTML = `${CHECK}<div class="big">МОЖНО ЕХАТЬ</div>${cfg.hint && m.limiter ? '<div class="sub">Выключите лимитер</div>' : '<div class="sub">Линия выезда пройдена</div>'}`;
    layout();
    return;
  }

  const delta = speed != null && limit != null ? (Number.isFinite(m.overSpeed) ? m.overSpeed : m.speed - m.limit) : null;
  const over = delta != null && delta > cfg.tolerance; // допуск задаётся в км/ч при любых единицах дисплея
  const limiter = m.limiter === true ? 'Лимитер включён' : m.limiter === false ? 'Лимитер выключен' : 'Нет данных о лимитере';
  const state = speed == null ? 'СКОРОСТЬ НЕИЗВЕСТНА' : limit == null ? 'ЛИМИТ НЕИЗВЕСТЕН'
    : over ? 'ПРЕВЫШЕНИЕ ЛИМИТА' : delta > 0 ? 'В ПРЕДЕЛАХ ДОПУСКА' : 'СКОРОСТЬ В НОРМЕ';
  const msg = over ? `Снизьте скорость · ${limiter}` : limiter;
  root.className = `pl${over ? ' bad' : delta == null ? ' unknown' : ''}`;
  let bar = '';
  if (cfg.bar && limit != null && speed != null) {
    const max = limit * 1.5, pct = Math.min(speed / max, 1) * 100, lim = limit / max * 100;
    bar = `<div class="sbar"><i style="width:${pct.toFixed(1)}%"></i>${pct > lim ? `<span class="over" style="left:${lim}%;width:${(pct - lim).toFixed(1)}%"></span>` : ''}<u style="left:${lim}%"></u></div><div class="scale"><span style="left:${lim}%">лимит ${Math.round(limit)} ${unit}</span></div>`;
  }
  root.innerHTML = `<div class="top"><span>PIT LIMITER</span><span class="state">${state}</span></div><div class="spd"><b>${speed == null ? '—' : Math.round(speed)}</b><small>${unit}</small></div>${bar}${cfg.hint ? `<div class="msg">${msg}</div>` : ''}`;
  layout();
}

// Содержимое вписывается в окно: измеряем при базовом размере и подбираем масштаб
function layout() {
  root.style.setProperty('--scale', 1);
  root.style.width = '340px';
  const w0 = root.offsetWidth, h0 = root.offsetHeight;
  if (!w0 || !h0) return;
  const k = Math.min(window.innerWidth / w0, window.innerHeight / h0);
  root.style.setProperty('--scale', k.toFixed(4));
  root.style.width = `${window.innerWidth}px`;
}

onPitChange((obj) => { cfg = { ...DEFAULTS, ...obj }; render(); });
window.addEventListener('resize', layout);
onDesignChange(layout); // cached presentation only
const receiver=timingReceiver((m,f)=>{model=m;observedAt=f?.observedAt??null;render();});
connect('pitlimit',receiver.push);
if (FORCE) setInterval(render, 80);   // живая анимация в превью
else setInterval(()=>{receiver.expire();if(model?.mode==='exit')render();},100);   // «Можно ехать» гаснет по времени
