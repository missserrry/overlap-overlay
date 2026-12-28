// Load the real shared receiver into renderer VM fixtures, not a bypass.
// A packet helper supplies genuine monotonically identified source frames.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../overlays/common/timing-freshness.js'),'utf8').replace('export function','function')+'\ntimingReceiver';
function makeReceiver(now=()=>0){return vm.runInNewContext(source,{performance:{now}});}
function packets(){let seq=0;return data=>({data,frame:{generation:1,seq:++seq,ageMs:0}});}
function makeWeatherHf(now=()=>0){const code=fs.readFileSync(path.join(__dirname,'../overlays/common/hf.js'),'utf8').replace(/^import .*$/gm,'').replace(/\bexport /g,'')+'\ncreateWeatherHf';return vm.runInNewContext(code,{timingReceiver:makeReceiver(now)});}
function makeTableReceiver(now=()=>0){const code=fs.readFileSync(path.join(__dirname,'../overlays/common/table-freshness.js'),'utf8').replace(/\bexport /g,'')+'\ntableReceiver';return vm.runInNewContext(code,{performance:{now}});}
function makeFieldHf(now=()=>0){const code=fs.readFileSync(path.join(__dirname,'../overlays/common/hf.js'),'utf8').replace(/^import .*$/gm,'').replace(/\bexport /g,'')+'\ncreateFieldHf';return vm.runInNewContext(code,{timingReceiver:makeReceiver(now)});}
module.exports={makeReceiver,makeWeatherHf,makeTableReceiver,makeFieldHf,packets};
