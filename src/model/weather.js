const {extractWeather}=require('./weather-data');
function buildWeather(race){return{active:true,available:true,kind:race.kind,...(race.weather??extractWeather(race.vars,race.source))};}
module.exports={buildWeather};
