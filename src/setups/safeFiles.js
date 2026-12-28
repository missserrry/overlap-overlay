const fs=require('fs');
const path=require('path');
const crypto=require('crypto');

function segment(value) {
  const s=typeof value==='string'?value:'';
  if(!s||s.length>240||s==='.'||s==='..'||/[<>:"/\\|?*\x00-\x1f]/.test(s)||/[ .]$/.test(s)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s)) throw new Error('Unsafe path segment');
  return s;
}
function within(root,target) {
  const rel=path.relative(path.resolve(root),path.resolve(target));
  return !!rel&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
function directory(root, parts, create=false) {
  const abs=path.resolve(root);
  if(create&&!fs.existsSync(abs))fs.mkdirSync(abs,{recursive:true});
  const base=fs.lstatSync(abs);
  if(!base.isDirectory()||base.isSymbolicLink())throw new Error('Destination root is not a real directory');
  const real=fs.realpathSync(abs);
  let p=abs;
  for(const part of parts){
    p=path.join(p,segment(part));
    if(!within(abs,p))throw new Error('Destination outside root');
    if(create){
      try{fs.mkdirSync(p);}catch(e){if(e.code!=='EEXIST')throw e;}
    }
    const st=fs.lstatSync(p);
    if(!st.isDirectory()||st.isSymbolicLink()||!within(real,fs.realpathSync(p)))throw new Error('Destination directory is unsafe');
  }
  return p;
}
function targetPath(root,parts,name,create=false) {
  const p=path.join(directory(root,parts,create),segment(name));
  if(!within(root,p))throw new Error('Destination outside root');
  return p;
}
function checkedFile(root,file) {
  if(typeof file!=='string'||!path.isAbsolute(file)||!within(root,file))throw new Error('File outside destination root');
  const rel=path.relative(root,file),names=rel.split(path.sep);
  const target=targetPath(root,names.slice(0,-1),names[names.length-1],false);
  const st=fs.lstatSync(target);
  if(!st.isFile()||st.isSymbolicLink())throw new Error('File is not a real file');
  const realRoot=fs.realpathSync(root), realFile=fs.realpathSync(target);
  if(!within(realRoot,realFile))throw new Error('File outside destination root');
  return {file:target,stat:st};
}
function hash(buf) {return crypto.createHash('sha256').update(buf).digest('hex');}
function identity(root,file,max=512*1024*1024) {
  const {file:p,stat}=checkedFile(root,file);
  if(stat.size>max)throw new Error('File exceeds size limit');
  const data=fs.readFileSync(p);
  if(data.length!==stat.size)throw new Error('File changed during verification');
  return {file:p,sha256:hash(data),bytes:data.length};
}
function matches(root,record,max) {
  if(!record||typeof record.sha256!=='string'||!Number.isSafeInteger(record.bytes))return false;
  try {const id=identity(root,record.file,max);return id.bytes===record.bytes&&id.sha256===record.sha256;}catch{return false;}
}
function exclusiveWrite(root,parts,name,data) {
  const file=targetPath(root,parts,name,true);
  let fd;
  try {
    fd=fs.openSync(file,'wx');
  }catch(e){if(e.code==='EEXIST')return null;throw e;}
  let original,closed=false;
  try{
    original=fs.fstatSync(fd);
    fs.writeFileSync(fd,data);fs.fsyncSync(fd);
    const st=fs.fstatSync(fd);if(st.size!==data.length)throw new Error('Incomplete file write');
    return {file,sha256:hash(data),bytes:data.length};
  }catch(e){
    try{fs.closeSync(fd);closed=true;}catch{}
    try{if(original){const now=fs.lstatSync(file);if(now.isFile()&&!now.isSymbolicLink()&&now.ino===original.ino&&now.dev===original.dev)fs.unlinkSync(file);}}catch{}
    throw e;
  }finally{if(!closed)fs.closeSync(fd);}
}
module.exports={segment,within,directory,targetPath,checkedFile,hash,identity,matches,exclusiveWrite};

