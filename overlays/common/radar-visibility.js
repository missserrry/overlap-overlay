// Pure settings/visibility logic shared by the Radar renderer and regression tests.
export const RADAR_DEFAULTS = { range:15,idle:.35,dist:true,cls:false,mode:'always',opacity:1,near:2,hideDelay:1 };
export function normalizeRadarOpts(value={}) {
  const num=(key,lo,hi,step=0)=>{
    const x=Number.isFinite(value[key])?value[key]:RADAR_DEFAULTS[key];
    return Math.max(lo,Math.min(hi,step?Math.round(x/step)*step:x));
  };
  const range=num('range',8,40,1);
  return {range,idle:num('idle',0,1),dist:typeof value.dist==='boolean'?value.dist:true,cls:typeof value.cls==='boolean'?value.cls:false,
    mode:value.mode==='near'?'near':'always',opacity:num('opacity',.1,1),near:num('near',.5,Math.min(20,range),.5),hideDelay:num('hideDelay',0,3,.5)};
}
export function longitudinalGap(car, length) {
  return Number.isFinite(car?.d) && Number.isFinite(length) && length > 0 ? Math.max(Math.abs(car.d)-length,0) : null;
}
export function spotterCount(model, side) {
  const count=model?.sideSignal?.[side];
  return model?.spotter === true && Number.isInteger(count) && count>0 && count<=2 ? count : 0;
}
export function radarVisibility(previous, model, input, now, force=false) {
  const o=normalizeRadarOpts(input);
  let state={mode:o.mode,force:!!force,visible:false,outsideSince:null,now};
  if(previous?.mode===o.mode && previous.force===!!force && now>=previous.now)
    state={...state,visible:previous.visible,outsideSince:previous.outsideSince};
  const valid=!!model && model.stale!==true && model.available!==false && Number.isFinite(model.carLength)&&model.carLength>0 &&
    Array.isArray(model.left)&&Array.isArray(model.right);
  const side=valid && !!(spotterCount(model,'left') || spotterCount(model,'right'));
  const gaps=valid?[longitudinalGap(model.front,model.carLength),longitudinalGap(model.rear,model.carLength)].filter(v=>v!=null):[];
  const gap=gaps.length?Math.min(...gaps):Infinity;
  const malformed=valid && ([model.front,model.rear].some(c=>c!=null && longitudinalGap(c,model.carLength)==null) ||
    model.left.length>0 && !spotterCount(model,'left') || model.right.length>0 && !spotterCount(model,'right'));
  const uncertain=valid && (model.uncertain===true || malformed);
  // Native pct is float32: tolerate sub-millimetre projection quantization,
  // not whole-centimetre rounding of the 2m user threshold.
  const epsilonM=.0005;
  const near=side || gap<=o.near+epsilonM;
  const noData=!valid || uncertain && !side && !gaps.length;

  if(force) return {...state,visible:true,outsideSince:null,alpha:o.opacity,noData};
  if(!valid) return {...state,visible:false,outsideSince:null,alpha:0,noData:true};
  if(o.mode==='always'){
    const active=side||gaps.length>0;
    // Do not display a lone idle icon as though it confirmed an incomplete frame.
    return {...state,visible:!noData,outsideSince:null,alpha:noData?0:o.opacity*(active?1:o.idle),noData};
  }
  if(near) return {...state,visible:true,outsideSince:null,alpha:o.opacity,noData:false};
  // Unknown rivals cannot form evidence that traffic is outside the threshold.
  if(uncertain) return {...state,visible:false,outsideSince:null,alpha:0,noData:true};
  if(!state.visible) return {...state,outsideSince:null,alpha:0,noData:false};
  if(gap<=o.near+1+epsilonM) return {...state,outsideSince:null,alpha:o.opacity,noData:false};
  state.outsideSince ??= now;
  const visible=now-state.outsideSince<o.hideDelay*1000;
  return {...state,visible,alpha:visible?o.opacity:0,noData:false};
}
