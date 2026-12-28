const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname,'..','overlays');
const source = name => fs.readFileSync(path.join(root,name),'utf8');
const formatDelta = vm.runInNewContext(source('common/delta.js').replace('export function','function')+'\nformatDelta');
function dom() {
  const values = {};
  return { classList:{add(){},remove(){},toggle(){}},style:{setProperty(){}},dataset:{},setAttribute(){},textContent:'',innerHTML:'',offsetWidth:400,offsetHeight:120,
    children:[],appendChild(v){this.children.push(v);},querySelector(key){return values[key] ||= dom();} };
}
function renderer(file, channel, config) {
  const page = dom(), track = dom();
  let deliver, change;
  const timingReceiver=vm.runInNewContext(source('common/timing-freshness.js').replace('export function','function')+'\ntimingReceiver',{performance});
  const ctx={getDesign:()=>'classic',onDesignChange(){},formatDelta,timingReceiver,setInterval(){},connect:(name,fn)=>{assert.equal(name,channel);deliver=fn;},setupPage(){},
    document:{getElementById:id=>id==='track'?track:page,documentElement:dom(),createElement:dom},
    window:{innerWidth:400,innerHeight:100,addEventListener(){}},
    onLapsChange:fn=>change=fn,onSectorsChange:fn=>change=fn};
  vm.runInNewContext(source(file).replace(/^import .*$/gm,''),ctx);
  change(config);
  let seq=0;return {page,track,render:m=>deliver({data:m,frame:{generation:1,seq:++seq,ageMs:0}})};
}
test('shared renderer delta rounding preserves negative ties and neutral rounded zero',()=>{
  for(const d of [1,2,3]){
    const p=10**-d, tie=p/2, z=0..toFixed(d);
    for(const sign of [-1,1]){
      const x=formatDelta(sign*tie,d);
      assert.equal(x.text,(sign<0?'-':'+')+p.toFixed(d));
      assert.equal(x.tone,sign<0?'fast':'slow');
      for(const v of [0,-0,sign*tie*.98]){
        const a=formatDelta(v,d);assert.equal(a.text,z);assert.equal(a.tone,'');
      }
    }
    assert.equal(formatDelta(-1.25,d).tone,'fast');
    assert.equal(formatDelta(1.25,d).tone,'slow');
    for(const v of [NaN,Infinity,-Infinity,null,undefined,'0']) {
      const a=formatDelta(v,d); assert.equal(a.text,'–');assert.equal(a.tone,'');
    }
  }
});
test('Laps actual renderer formats ties, zeros, ordinary and invalid values',()=>{
  const r=renderer('laps/laps.js','laps',{});
  for(const [delta,text,tone] of [[-.0005,'-0.001','fast'],[.0005,'+0.001','slow'],[-.0004,'0.000',''],[.0004,'0.000',''],[0,'0.000',''],[-1.234,'-1.234','fast'],[1.234,'+1.234','slow']]){
    r.render({active:true,predict:91,delta,lastDirty:true,last:90});
    assert.ok(r.page.innerHTML.includes('<span class="d'+(tone?' '+tone:'')+'" title="Оценочная дельта к наблюдаемому эталону">'+text+'</span>'),r.page.innerHTML);
    assert.ok(r.page.innerHTML.includes('warn-slot'));
  }
  for(const delta of [NaN,Infinity,null]) {r.render({active:true,predict:91,delta});assert.doesNotMatch(r.page.innerHTML,/<span class="d(?: |")/);}
});
test('Sectors actual renderer preserves display precision, dirty flags and fill',()=>{
 for(const decimals of [1,2,3]){
   const r=renderer('sectors/sectors.js','sectors',{decimals,fill:true,underline:true});
   const p=10**-decimals;
   for(const [d,text,tone] of [[-p/2,'-'+p.toFixed(decimals),'fast'],[p/2,'+'+p.toFixed(decimals),'slow'],[-p*.49,(0).toFixed(decimals),'time'],[0,(0).toFixed(decimals),'time'],[-1.25,formatDelta(-1.25,decimals).text,'fast'],[1.25,formatDelta(1.25,decimals).text,'slow']]){
     r.render({active:true,sectors:2,idx:1,times:[30],sectorTime:16,clean:[false,true],quality:['dirty','clean'],fill:.5,refs:{best:{values:[d],live:d}}});
     const done=r.track.children[0],live=r.track.children[1];
     assert.equal(done.querySelector('.val').textContent,'≈'+(tone==='time'?'Δ':'')+text);
     assert.ok(done.className.split(' ').includes(tone));
     assert.ok(done.className.includes('dirty')&&done.className.includes('ul'));
     assert.equal(live.querySelector('.fill').style.width,'50.0%');
   }
   r.render({active:true,sectors:2,idx:1,times:[NaN],sectorTime:16,refs:{best:{values:[Infinity],live:NaN}}});
   assert.equal(r.track.children[0].querySelector('.val').textContent,'–');
   assert.equal(r.track.children[1].querySelector('.val').textContent,(16).toFixed(decimals)+'s');
 }
});
