// A pulse latch is mutated only by accepted physical observations. Presentation
// and configuration read it without extending the pulse.
export function absLatch(holdMs=300,{now=()=>performance.now()}={}){
  let pulseAt=null,known=false,brake=null,lastAbs=null;
  const clear=()=>{pulseAt=null;known=false;brake=null;lastAbs=null;};
  function ingest(m,at=now()){
    const b=m?.brake,a=m?.abs;
    if(!Number.isFinite(b)||b<0||b>1||typeof a!=='boolean'){clear();return;}
    known=true;brake=b;lastAbs=a;
    if(b<=.05){pulseAt=null;lastAbs=false;return;}
    if(a===true)pulseAt=at;
  }
  function isOn(t=now()){return known&&brake>.05&&pulseAt!=null&&t>=pulseAt&&t-pulseAt<holdMs;}
  function setHold(ms){if(Number.isFinite(ms)&&ms>=0)holdMs=ms;}
  // A true pulse that expired without an actual false release is unknown,
  // not proof ABS is now off. Known false/zero still follows idle settings.
  return{ingest,isOn,isKnown:(t=now())=>known&&(lastAbs===false||isOn(t)),clear,setHold};
}
