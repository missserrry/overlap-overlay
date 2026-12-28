const {bool}=require('./own-telemetry');
const validPct=p=>Number.isFinite(p)&&p>=0&&p<=1;
function pitStatus(c){return c?.pitKnown===false?null:bool(c?.onPitRoad);}
// Confirmed non-racing route, confirmed on-track path, or unresolved.
function rivalRoute(c){const surface=c?.trackSurface,pit=pitStatus(c);
  if(surface===-1||surface===1||pit===true)return 'excluded';
  if(surface===3&&pit===false&&c.inWorld===true&&c.positionKnown!==false&&validPct(c.lapDistPct))return 'track';
  return 'unknown';
}
function identityKey(c){return JSON.stringify([c?.carIdx,c?.userId??null,c?.vehicleId??null,c?.nativeCarId??null,c?.carId??null,c?.name??null,c?.number??null,c?.classId??null]);}
module.exports={pitStatus,rivalRoute,identityKey};
