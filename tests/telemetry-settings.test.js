const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeTelemetry,workspace}=require('../src/main/telemetrySettings');
test('Corrupt persisted telemetry workspace does not prevent default layout from loading',()=>{
  for(const tree of [42,{}, {leaf:null},{dir:'row',a:{leaf:{kind:'view'}},b:null},{leaf:{kind:'constructor'}}]){
    assert.equal(workspace(tree).ok,false);
    assert.equal(Object.hasOwn(normalizeTelemetry({workspace:{tree}}),'workspace'),false);
  }
  assert.deepEqual(normalizeTelemetry({workspace:{tree:null}}).workspace,{tree:null});
});
test('Saved telemetry workspace preserves valid layout, normalizes malformed channels and bounds',()=>{
  const tree={dir:'col',r:2,a:{leaf:{kind:'view',title:'My track',cam:'chase',hud:true}},b:{leaf:{kind:'charts',title:'Custom',channels:['speed','speed','invalid','thr'],heights:{speed:2,thr:-4}}}};
  const out=normalizeTelemetry({workspace:{tree},lineMode:'speed',widths:{track:100}});
  assert.equal(out.workspace.tree.r,.9);assert.equal(out.workspace.tree.a.leaf.cam,'chase');
  assert.deepEqual(out.workspace.tree.b.leaf.channels,['speed','thr']);assert.equal(out.workspace.tree.b.leaf.heights.speed,2);assert.equal(out.widths.track,25);
});


test('Diagnostic logger ignores normal preview navigation cancellation but retains real errors',t=>{
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{EventEmitter}=require('node:events');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'overlap-log-qa-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const logger=require('../src/main/logger');logger.init(root);
  const win=new EventEmitter();win.webContents=new EventEmitter();logger.attachWindow(win,'panel-test');
  win.webContents.emit('did-fail-load',{},-3,'ERR_ABORTED','http://127.0.0.1/preview/',false);
  win.webContents.emit('did-fail-load',{},-105,'ERR_NAME_NOT_RESOLVED','http://127.0.0.1/broken/',true);
  const log=logger.tail();assert.doesNotMatch(log,/ERR_ABORTED/);assert.match(log,/ERR_NAME_NOT_RESOLVED/);
});
