// Own instruments: invalid/absent SDK values remain null, actual zero is data.
const {bool,flagBits}=require('./own-telemetry');
const nonnegative=x=>Number.isFinite(x)&&x>=0?x:null;
const positive=x=>Number.isFinite(x)&&x>0?x:null;
const pedal=x=>Number.isFinite(x)&&x>=-1e-6&&x<=1+1e-6?Math.max(0,Math.min(1,x)):null;
const rpmValue=x=>positive(parseFloat(x));
function buildDash(race) {
  const v=race.vars||{},di=race.driverInfo||{},clutch=pedal(v.Clutch),bits=flagBits(v.EngineWarnings);
  return {active:true,available:true,
    gear:Number.isSafeInteger(v.Gear)&&v.Gear>=-1&&v.Gear<=12?v.Gear:null,
    rpm:nonnegative(v.RPM),speed:nonnegative(v.Speed),imperial:v.DisplayUnits===0,
    throttle:pedal(v.Throttle),brake:pedal(v.Brake),clutch:clutch==null?null:1-clutch,
    steer:Number.isFinite(v.SteeringWheelAngle)?v.SteeringWheelAngle:null,
    abs:bool(v.BrakeABSactive),pitLimiter:bits==null?null:(bits&0x10)!==0,
    shiftPct:pedal(v.ShiftIndicatorPct),
    sl:{first:rpmValue(di.DriverCarSLFirstRPM),shift:rpmValue(di.DriverCarSLShiftRPM),last:rpmValue(di.DriverCarSLLastRPM),blink:rpmValue(di.DriverCarSLBlinkRPM),redline:rpmValue(di.DriverCarRedLine),idle:rpmValue(di.DriverCarIdleRPM)},
    classPos:race.ref?.classPos??null,
  };
}
module.exports={buildDash,pedal};
