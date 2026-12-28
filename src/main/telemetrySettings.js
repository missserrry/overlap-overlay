// Validate the saved workspace and renderer settings before passing them to a window.
// Invalid trees fall back to the default; null is an intentionally empty workspace.
const KINDS=new Set(['view','charts','inputs','map','sectors']);
const CHANNELS=['delta','speed','thr','brk','gear','steer','rpm','clu'];
const DEFAULT_CHANNELS=['delta','speed','thr','brk','gear','steer'];
const TITLES={view:'Track',charts:'Charts',inputs:'Inputs',map:'Map',sectors:'Sectors'};
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const clamp=(x,lo,hi,fallback)=>Number.isFinite(x)?Math.max(lo,Math.min(hi,x)):fallback;
function workspace(tree){
  if(tree===null)return{ok:true,tree:null};
  let count=0;
  function walk(n,depth){
    if(!object(n)||depth>6)throw Error('Invalid workspace');
    if(Object.hasOwn(n,'leaf')){
      const s=n.leaf;if(!object(s)||!KINDS.has(s.kind)||++count>6)throw Error('Invalid workspace block');
      const out={kind:s.kind,title:typeof s.title==='string'&&s.title.trim()?s.title.slice(0,120):TITLES[s.kind]};
      if(s.kind==='view'){out.cam=['top','chase','follow'].includes(s.cam)?s.cam:'top';out.follow=s.follow!==false;out.hud=s.hud===true;out.tilt=clamp(s.tilt,0,Math.PI/2,0);}
      if(s.kind==='charts'){
        out.channels=Array.isArray(s.channels)?[...new Set(s.channels.filter(x=>CHANNELS.includes(x)))]:[...DEFAULT_CHANNELS];
        out.follow=s.follow!==false;
        out.heights=Object.fromEntries(Object.entries(object(s.heights)?s.heights:{}).filter(([k,v])=>CHANNELS.includes(k)&&Number.isFinite(v)&&v>0).map(([k,v])=>[k,clamp(v,.05,12,1)]));
      }
      return {leaf:out};
    }
    if(!['row','col'].includes(n.dir))throw Error('Invalid workspace split');
    return {dir:n.dir,r:clamp(n.r,.1,.9,.5),a:walk(n.a,depth+1),b:walk(n.b,depth+1)};
  }
  try{return{ok:true,tree:walk(tree,0)}}catch{return{ok:false};}
}
function normalizeTelemetry(raw){
  const source=object(raw)?raw:{},out={};
  if(['inputs','speed','solid'].includes(source.lineMode))out.lineMode=source.lineMode;
  if(['inputs','solid'].includes(source.lineModeB))out.lineModeB=source.lineModeB;
  for(const key of ['trackWidth','width'])if(Number.isFinite(source[key]))out[key]=clamp(source[key],6,25,12);
  if(object(source.widths))out.widths=Object.fromEntries(Object.entries(source.widths).slice(0,1000).filter(([k,v])=>typeof k==='string'&&k.length<=256&&Number.isFinite(v)).map(([k,v])=>[k,clamp(v,6,25,12)]));
  if(object(source.workspace)&&Object.hasOwn(source.workspace,'tree')){
    const w=workspace(source.workspace.tree);if(w.ok)out.workspace={tree:w.tree};
  }
  return out;
}
module.exports={normalizeTelemetry,workspace};

