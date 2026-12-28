'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','overlays','dash','dash.js'),'utf8');
const start=source.indexOf('function fitScale() {'),end=source.indexOf('\nonDashChange(',start);
assert.ok(start>=0&&end>start,'actual Dash fitter exists');
const fitter=source.slice(start,end);

function env({width=340,height=125,fixed=1,design='classic',visible=true,naturalW=462,naturalH=97,border=2}={}){
 let scale=1,footCalls=0,measurements=0;const localStyle={};
 const dim=()=>visible?{left:0,top:0,width:naturalW*scale+border,height:naturalH*scale+border,right:naturalW*scale+border,bottom:naturalH*scale+border}:{left:0,top:0,width:0,height:0,right:0,bottom:0};
 const root={style:{setProperty:(k,v)=>localStyle[k]=v,removeProperty:k=>delete localStyle[k]},get offsetWidth(){measurements++;return Math.ceil(dim().width)},get offsetHeight(){measurements++;return Math.ceil(dim().height)},getBoundingClientRect:()=>dim()};
 const ctx=vm.createContext({window:{innerWidth:width,innerHeight:height},document:{documentElement:{style:{setProperty:(k,v)=>{assert.equal(k,'--scale');scale=Number(v)}}}},root,refs:{foot:{}},fitBar:()=>{footCalls++},getFixedScale:()=>fixed,getDesign:()=>design});
 vm.runInContext(fitter,ctx);
 return {fit(){vm.runInContext('fitScale()',ctx);return{scale,box:dim(),footCalls,measurements,localStyle:{...localStyle}}},show(){visible=true},resize(w,h){ctx.window.innerWidth=w;ctx.window.innerHeight=h},setFixed(v){fixed=v},setDesign(v){design=v}};
}
const fits=(r,w,h)=>{assert.ok(r.box.right<=w+.25,'right '+r.box.right+' vs '+w);assert.ok(r.box.bottom<=h+.25,'bottom '+r.box.bottom+' vs '+h)};

test('Actual Classic Dash fitter caps preferred fixed scale only when viewport requires; rechecks fixed pixel borders',()=>{
 const e=env({width:560,height:150,fixed:1});let r=e.fit();assert.equal(r.scale,1);fits(r,560,150);assert.equal(r.footCalls,1);
 e.resize(340,125);r=e.fit();assert.ok(r.scale<1&&r.scale>.7);fits(r,340,125);assert.equal(r.footCalls,2);
 e.setFixed(.6);r=e.fit();assert.equal(r.scale,.6);fits(r,340,125);
 e.resize(800,200);e.setFixed(1.25);r=e.fit();assert.equal(r.scale,1.25);fits(r,800,200);
 // Resizing back up preserves the configured preference rather than feeding
 // the reduced scale back into application settings.
 e.resize(340,125);r=e.fit();fits(r,340,125);e.resize(800,200);r=e.fit();assert.equal(r.scale,1.25);
});
test('Auto fit honours actual bounds, and a physically tiny window does not rely on a clipping 0.3 floor',()=>{
 const e=env({fixed:null});let r=e.fit();fits(r,340,125);assert.ok(r.scale<1);
 e.resize(30,30);r=e.fit();assert.ok(r.scale>0&&r.scale<.3);fits(r,30,30);
});
test('Hidden Classic root preserves preferred value and refits the now-visible instrument; Redesign branch unchanged',()=>{
 const e=env({fixed:1.25,visible:false});let r=e.fit();assert.equal(r.scale,1.25);assert.equal(r.footCalls,0);e.show();r=e.fit();fits(r,340,125);
 e.setDesign('redesign');const reads=r.measurements;r=e.fit();assert.equal(r.scale,1.25);assert.equal(r.localStyle['--hud-dash-font'],'17.5px');assert.equal(r.measurements,reads);
 e.setFixed(null);r=e.fit();assert.equal(r.scale,1);assert.equal(r.localStyle['--hud-dash-font'],undefined);assert.equal(r.measurements,reads);
 e.setDesign('classic');r=e.fit();fits(r,340,125);
});

