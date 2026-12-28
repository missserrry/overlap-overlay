// Local LMU recordings (.duckdb). Constant channels have value and frequency;
// event channels have session timestamp ts. Copy the database/WAL before reading
// so an active recording is never modified.
const fs = require('fs');
const os = require('os');
const path = require('path');
let duck = null;
const duckdb = () => (duck ||= require('@duckdb/node-api'));
const MAX_ROWS = 4_000_000, MAX_TOTAL = 18_000_000;
const numeric = (v) => v == null ? NaN : Number(v);
const ident = (name) => '"' + String(name).replace(/"/g, '""') + '"';

async function withCopy(file, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overlap-lmu-'));
  const copy = path.join(dir, 'telemetry.duckdb');
  let inst = null, conn = null;
  try {
    fs.copyFileSync(file, copy);
    if (fs.existsSync(file + '.wal')) fs.copyFileSync(file + '.wal', copy + '.wal');
    inst = await duckdb().DuckDBInstance.create(copy, { enable_external_access: 'false',
      autoload_known_extensions: 'false', autoinstall_known_extensions: 'false', memory_limit: '256MB', threads: '2' });
    conn = await inst.connect();
    const q = async (sql) => (await conn.runAndReadAll(sql)).getRows();
    return await fn(q);
  } finally {
    try { conn?.closeSync?.(); } catch { /* already closed */ }
    try { inst?.closeSync?.(); } catch { /* already closed */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* OS may hold the temporary copy briefly */ }
  }
}

async function countRows(q, name) {
  const count = Number((await q('select count(*) from ' + ident(name)))[0][0]);
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ROWS) throw new Error('LMU channel exceeds supported sample budget');
  return count;
}
async function eventRows(q, name) {
  await countRows(q, name);
  return (await q('select ts, value from ' + ident(name) + ' order by ts')).map(([ts, v]) => [numeric(ts), numeric(v)])
    .filter(([ts, v]) => Number.isFinite(ts) && Number.isFinite(v));
}
async function readMeta(q) {
  const meta = Object.create(null);
  for (const [k, v] of await q('select key, value from metadata limit 10001')) meta[String(k)] = v;
  return meta;
}

async function readLmuInfo(file) {
  return withCopy(file, async (q) => {
    const meta = await readMeta(q);
    const tables = new Set((await q('show tables')).map((r) => r[0]));
    const ev = async (name) => tables.has(name) ? eventRows(q, name) : [];
    const span = tables.has('GPS Time') ? (await q('select min(value), max(value) from "GPS Time"'))[0].map(numeric) : null;
    return { meta, laps: await ev('Lap'), lapTimes: await ev('Lap Time'), span: span?.every(Number.isFinite) ? span : null };
  });
}
async function readLmuChannels(file, names, events) {
  return withCopy(file, async (q) => {
    const meta = await readMeta(q);
    const tables = new Set((await q('show tables')).map((r) => r[0]));
    const freqs = new Map((await q('select * from channelsList limit 10001')).map((r) => [r[0], numeric(r[1])]));
    const ch = Object.create(null);
    let total = 0;
    for (const name of names) {
      const freq = freqs.get(name);
      if (!tables.has(name) || !Number.isFinite(freq) || freq <= 0 || freq > 2000) continue;
      total += await countRows(q, name);
      if (total > MAX_TOTAL) throw new Error('LMU exceeds supported telemetry sample budget');
      const data = await q('select value from ' + ident(name) + ' order by rowid');
      const values = new Float64Array(data.length);
      for (let i = 0; i < data.length; i++) values[i] = numeric(data[i][0]);
      ch[name] = { freq, values };
    }
    const ev = Object.create(null);
    for (const name of events) if (tables.has(name)) ev[name] = await eventRows(q, name);
    return { meta, ch, ev };
  });
}
module.exports = { readLmuInfo, readLmuChannels };
