// Чтение файла телеметрии iRacing (.ibt). Формат — из официального irsdk_defines.h:
//   irsdk_header (112 байт) → irsdk_diskSubHeader (32 байта) → заголовки переменных (по 144 байта) → сессионный YAML → записи.
// Записи идут подряд, каждая bufLen байт, по одной на тик (60 Гц, или 360 Гц у части каналов, если включено).
// Файл бывает в сотни мегабайт, поэтому читаем его кусками и достаём только нужные каналы.
const fs = require('fs');
const { parseSessionInfo, decodeSessionBytes } = require('../sessionInfo');

const HEADER_SIZE = 112, DISK_HEADER_SIZE = 32, VAR_HEADER_SIZE = 144;
const T_CHAR = 0, T_BOOL = 1, T_INT = 2, T_BITFIELD = 3, T_FLOAT = 4, T_DOUBLE = 5;
const CHUNK = 8 * 1024 * 1024;
const MAX_YAML = 8 * 1024 * 1024, MAX_RECORD = 1024 * 1024, MAX_CHANNEL_BYTES = 384 * 1024 * 1024;
const TYPE_SIZE = [1, 1, 4, 4, 4, 8];

function readAt(fd, offset, len) {
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) { const n = fs.readSync(fd, buf, got, len - got, offset + got); if (!n) break; got += n; }
  return got === len ? buf : buf.subarray(0, got);
}

// Заголовок, список переменных и сессия — без чтения самих записей (быстро даже для огромного файла)
function readHeader(fd) {
  const h = readAt(fd, 0, HEADER_SIZE + DISK_HEADER_SIZE);
  if (h.length < HEADER_SIZE + DISK_HEADER_SIZE) throw new Error('файл слишком короткий');
  const head = {
    ver: h.readInt32LE(0), tickRate: h.readInt32LE(8),
    sessionInfoLen: h.readInt32LE(16), sessionInfoOffset: h.readInt32LE(20),
    numVars: h.readInt32LE(24), varHeaderOffset: h.readInt32LE(28), bufLen: h.readInt32LE(36),
    bufOffset: h.readInt32LE(48 + 4),
    startDate: Number(h.readBigInt64LE(HEADER_SIZE)), startTime: h.readDoubleLE(HEADER_SIZE + 8),
    endTime: h.readDoubleLE(HEADER_SIZE + 16), lapCount: h.readInt32LE(HEADER_SIZE + 24), recordCount: h.readInt32LE(HEADER_SIZE + 28),
  };
  if (head.ver !== 2 && head.ver !== 1 || head.numVars <= 0 || head.numVars > 10000 || head.bufLen <= 0 || head.bufLen > MAX_RECORD || head.tickRate < 1 || head.tickRate > 1000) throw new Error('это не файл телеметрии iRacing');
  const size = fs.fstatSync(fd).size;
  const varBytes = head.numVars * VAR_HEADER_SIZE;
  const fits = (offset, length) => Number.isSafeInteger(offset) && Number.isSafeInteger(length) &&
    offset >= HEADER_SIZE + DISK_HEADER_SIZE && length >= 0 && offset + length <= size;
  if (!fits(head.varHeaderOffset, varBytes) || !fits(head.sessionInfoOffset, head.sessionInfoLen) ||
      head.sessionInfoLen > MAX_YAML || !fits(head.bufOffset, 0) || head.recordCount < 0 ||
      head.bufOffset < Math.max(head.varHeaderOffset + varBytes, head.sessionInfoOffset + head.sessionInfoLen)) {
    throw new Error('Invalid or truncated IBT header');
  }
  const vh = readAt(fd, head.varHeaderOffset, varBytes);
  if (vh.length !== varBytes) throw new Error('Truncated IBT channel headers');
  const vars = new Map();
  for (let i = 0; i < head.numVars; i++) {
    const o = i * VAR_HEADER_SIZE;
    const name = vh.toString('latin1', o + 16, o + 48).replace(/\0.*$/s, '');
    const type = vh.readInt32LE(o), offset = vh.readInt32LE(o + 4), count = vh.readInt32LE(o + 8), width = TYPE_SIZE[type];
    if (!name || !width || offset < 0 || count < 1 || offset + width * count > head.bufLen || vars.has(name)) throw new Error('Invalid IBT channel descriptor');
    vars.set(name, { type, offset, count });
  }
  return { head, vars };
}

function readSession(fd, head) {
  const data = readAt(fd, head.sessionInfoOffset, head.sessionInfoLen);
  if (data.length !== head.sessionInfoLen) throw new Error('Truncated IBT session metadata');
  const raw = decodeSessionBytes(data);
  return parseSessionInfo(raw);
}

// Описание файла для библиотеки: машина, трасса, дата, длительность
function readIbtInfo(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const { head } = readHeader(fd);
    const s = readSession(fd, head) || {};
    return { head, session: s };
  } finally { fs.closeSync(fd); }
}

// Каналы целиком: { name: Float64Array } (у массивов — первый элемент). Отсутствующие каналы пропускаются.
function readIbtChannels(file, names) {
  const fd = fs.openSync(file, 'r');
  try {
    const { head, vars } = readHeader(fd);
    const session = readSession(fd, head);
    const size = fs.fstatSync(fd).size;
    const n = Math.max(0, Math.min(head.recordCount || Infinity, Math.floor((size - head.bufOffset) / head.bufLen)));
    const want = names.map((name) => [name, vars.get(name)]).filter(([, v]) => v && v.type !== T_CHAR);
    if (!n) throw new Error('IBT contains no telemetry samples');
    if (n * want.length * 8 > MAX_CHANNEL_BYTES) throw new Error('IBT exceeds supported telemetry sample budget');
    const out = Object.create(null);
    for (const [name] of want) out[name] = new Float64Array(n);
    const perChunk = Math.max(1, Math.floor(CHUNK / head.bufLen));
    const buf = Buffer.alloc(perChunk * head.bufLen);
    for (let i0 = 0; i0 < n; i0 += perChunk) {
      const cnt = Math.min(perChunk, n - i0);
      const bytes = cnt * head.bufLen;
      let got = 0;
      while (got < bytes) { const n = fs.readSync(fd, buf, got, bytes - got, head.bufOffset + i0 * head.bufLen + got); if (!n) throw new Error('IBT changed or was truncated while reading'); got += n; }
      for (const [name, v] of want) {
        const arr = out[name];
        for (let k = 0; k < cnt; k++) {
          const o = k * head.bufLen + v.offset;
          arr[i0 + k] = v.type === T_DOUBLE ? buf.readDoubleLE(o) : v.type === T_FLOAT ? buf.readFloatLE(o)
            : v.type === T_BOOL ? buf[o] : buf.readInt32LE(o);
        }
      }
    }
    return { head, session, n, ch: out };
  } finally { fs.closeSync(fd); }
}

module.exports = { readIbtInfo, readIbtChannels, T_BITFIELD };
