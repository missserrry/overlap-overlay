// Actual current weather: a single strict decoder for all consumers. These
// native scalar fields are not forecasts and wet-tyre permission is independent.
const {bool}=require('./own-telemetry');
const finite=x=>Number.isFinite(x)?x:null;
const fraction=x=>Number.isFinite(x)&&x>=0&&x<=1?x:null;
const temperature=x=>Number.isFinite(x)&&x>=-273.15&&Number.isFinite(x*1.8+32)?x:null;
const windVelocity=x=>Number.isFinite(x)&&x>=0?x:null;
const angle=x=>Number.isFinite(x)?((x%(2*Math.PI))+2*Math.PI)%(2*Math.PI):null;
const dayClock=x=>Number.isFinite(x)&&x>=0&&x<86400?x:null;
const wetness=x=>Number.isInteger(x)&&x>=0&&x<=7?x:null;
const WEATHER_KEYS=['trackTemp','airTemp','trackWetness','precip','precipScope','humidity','fog','windSpeed','windDir','yawNorth','declaredWet','timeOfDay','weatherSource','weatherFresh'];
function extractWeather(vars={},source){
  const native=source==='iracing'||source==='demo';
  return{trackTemp:temperature(vars.TrackTempCrew)??temperature(vars.TrackTemp),airTemp:temperature(vars.AirTemp),
    trackWetness:wetness(vars.TrackWetness),precip:fraction(vars.Precipitation),precipScope:native?'start-finish':source==='lmu'?'scoring':null,
    humidity:fraction(vars.RelativeHumidity),fog:fraction(vars.FogLevel),windSpeed:windVelocity(vars.WindVel),
    windDir:angle(vars.WindDir),yawNorth:angle(vars.YawNorth),declaredWet:native?bool(vars.WeatherDeclaredWet):null,
    timeOfDay:dayClock(vars.SessionTimeOfDay),weatherSource:source??null,weatherFresh:true,imperial:vars.DisplayUnits===0};
}
function redactWeather(info){if(!info)return info;return{...info,...Object.fromEntries(WEATHER_KEYS.map(k=>[k,k==='weatherFresh'?false:null]))};}
module.exports={extractWeather,redactWeather,WEATHER_KEYS,finite,fraction,temperature,windVelocity,angle,dayClock,wetness};
