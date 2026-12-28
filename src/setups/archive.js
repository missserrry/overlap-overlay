// Shared archive reader. Never extracts to the host file system.
const path = require('path');
const zlib = require('zlib');
const MAX_ARCHIVE = 512 * 1024 * 1024;
const MAX_ENTRY = 512 * 1024 * 1024;
const MAX_TOTAL = 1024 * 1024 * 1024;
const MAX_FILES = 4000;

function entryPath(name) {
  const clean = String(name).replace(/\\/g, '/');
  if (!clean || clean.length > 2000 || clean.startsWith('/') || /^[a-z]:/i.test(clean) || /[\x00-\x1f]/.test(clean)) throw new Error('Unsafe archive entry');
  const chunks = clean.replace(/\/$/, '').split('/');
  if (chunks.some(s => !s || s === '.' || s === '..' || /[<>:"|?*]/.test(s) || /[ .]$/.test(s))) throw new Error('Unsafe archive entry: ' + clean);
  return clean;
}
function boundedSize(n, max = MAX_ENTRY) { return Number.isSafeInteger(n) && n >= 0 && n <= max; }
function checkArchive(buf) {
  if (!Buffer.isBuffer(buf) || !boundedSize(buf.length,MAX_ARCHIVE)) throw new Error('Archive too large or invalid');
}
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (const byte of buf) { c ^= byte; for (let k=0;k<8;k++) c=(c>>>1)^((c&1)?0xedb88320:0); }
  return (c^0xffffffff)>>>0;
}
function readZip(buf) {
  checkArchive(buf);
  let eocd = -1;
  for (let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--) {
    if (buf.readUInt32LE(i)===0x06054b50 && i+22+buf.readUInt16LE(i+20)===buf.length) {eocd=i; break;}
  }
  if(eocd<0) throw new Error('Not a valid ZIP archive');
  const count=buf.readUInt16LE(eocd+10), size=buf.readUInt32LE(eocd+12), offset=buf.readUInt32LE(eocd+16);
  if(buf.readUInt16LE(eocd+4)!==0 || buf.readUInt16LE(eocd+6)!==0 || buf.readUInt16LE(eocd+8)!==count || count>MAX_FILES || offset+size>eocd) throw new Error('Unsupported or truncated ZIP directory');
  const out=[];let p=offset,total=0;
  const bound=(pos,len,end=offset+size)=>Number.isInteger(pos)&&pos>=0&&len>=0&&pos+len<=end;
  for(let n=0;n<count;n++){
    if(!bound(p,46)||buf.readUInt32LE(p)!==0x02014b50) throw new Error('Corrupt ZIP directory');
    const flags=buf.readUInt16LE(p+8),method=buf.readUInt16LE(p+10),crc=buf.readUInt32LE(p+16),csize=buf.readUInt32LE(p+20),usize=buf.readUInt32LE(p+24);
    const nl=buf.readUInt16LE(p+28),el=buf.readUInt16LE(p+30),cl=buf.readUInt16LE(p+32),attrs=buf.readUInt32LE(p+38),off=buf.readUInt32LE(p+42);
    if(!bound(p+46,nl+el+cl)||!nl||!boundedSize(usize)||!boundedSize(csize,MAX_ARCHIVE)||buf.readUInt16LE(p+34)!==0) throw new Error('Invalid ZIP entry size');
    const rawName=Buffer.from(buf.subarray(p+46,p+46+nl));
    const name=entryPath(rawName.toString(flags&0x800?'utf8':'latin1'));
    total+=usize;if(total>MAX_TOTAL) throw new Error('Unpacked archive exceeds size limit');
    p+=46+nl+el+cl;
    if((attrs>>>16&0xf000)===0xa000) throw new Error('Archive contains a symbolic link');
    if(name.endsWith('/'))continue;
    out.push({name,read(){
      if(flags&1)throw new Error('Encrypted ZIP entry');
      if(!bound(off,30,offset)||buf.readUInt32LE(off)!==0x04034b50)throw new Error('Corrupt ZIP entry header');
      if(buf.readUInt16LE(off+6)!==flags||buf.readUInt16LE(off+8)!==method)throw new Error('Inconsistent ZIP entry');
      const lnl=buf.readUInt16LE(off+26),lel=buf.readUInt16LE(off+28),start=off+30+lnl+lel;
      if(!bound(off+30,lnl+lel,offset)||!buf.subarray(off+30,off+30+lnl).equals(rawName)||!bound(start,csize,offset))throw new Error('Truncated ZIP entry');
      const raw=buf.subarray(start,start+csize);let data;
      if(method===0)data=Buffer.from(raw);
      else if(method===8)data=zlib.inflateRawSync(raw,{maxOutputLength:Math.max(1,usize)});
      else throw new Error('Unsupported ZIP compression');
      if(data.length!==usize||crc32(data)!==crc)throw new Error('ZIP entry integrity check failed');
      return data;
    }});
  }
  if(p!==offset+size)throw new Error('Inconsistent ZIP directory size');
  return out;
}

async function readWith7z(buf,ext,wanted) {
  checkArchive(buf);
  if(!['.7z','.rar'].includes(ext))throw new Error('Unsupported archive format');
  const SevenZip=require('7z-wasm'), lines=[];
  const z=await SevenZip({print:x=>lines.push(String(x)),printErr:x=>lines.push(String(x))});
  const name='/input'+ext;z.FS.writeFile(name,buf);
  if(z.callMain(['l','-slt','-ba','-bsp0',name])!==0)throw new Error('Cannot list archive');
  const entries=[];let e=null,total=0;
  for(const line of lines){
    const l=line.replace(/\x08/g,'');
    if(l.startsWith('Path = ')){e={name:entryPath(l.slice(7))};entries.push(e);}
    else if(e&&l.startsWith('Size = '))e.size=Number(l.slice(7));
    else if(e&&l.startsWith('Attributes = '))e.attrs=l.slice(13);
    else if(e&&l.startsWith('Encrypted = '))e.encrypted=l.slice(12);
    else if(e&&(/^(Symbolic Link|Hard Link) = /.test(l)))throw new Error('Archive contains a link');
  }
  if(!entries.length||entries.length>MAX_FILES)throw new Error('Unsupported archive inventory');
  for(const item of entries){
    if(!boundedSize(item.size)||item.encrypted==='+'||/\bl[rwx-]{9}\b/.test(item.attrs||''))throw new Error('Unsafe or oversized archive entry');
    total+=item.size;if(total>MAX_TOTAL)throw new Error('Unpacked archive exceeds size limit');
  }
  const picked=entries.filter(item=>item.size>0&&(!wanted||wanted.has(path.extname(item.name).toLowerCase())));
  if(!picked.length)return [];
  // 7z output is a virtual FS; sizes are checked before any extraction, and paths were validated.
  z.FS.mkdir('/out');
  if(z.callMain(['x',name,'-o/out','-y','-bso0','-bsp0'])!==0)throw new Error('Archive extraction failed');
  const out=[];
  for(const item of picked){
    const p='/out/'+item.name;
    const st=z.FS.lstat(p);
    if(!z.FS.isFile(st.mode)||st.size!==item.size)throw new Error('Archive extraction size/type mismatch');
    const data=Buffer.from(z.FS.readFile(p));
    if(data.length!==item.size)throw new Error('Truncated archive entry');
    out.push({name:item.name,read:()=>data});
  }
  return out;
}
module.exports={readZip,readWith7z,MAX_ARCHIVE,MAX_ENTRY,MAX_TOTAL,entryPath};

