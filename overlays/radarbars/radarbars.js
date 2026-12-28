import { timingReceiver } from '/common/timing-freshness.js';
import { connect, setupPage, onRadarBarsChange, getDesign, onDesignChange } from '/common/overlay.js';
import { spotterCount } from '/common/radar-visibility.js';

const params=setupPage(),FORCE=params.get('force')==='1';
const root=document.getElementById('root'),bars={l:document.getElementById('barL'),r:document.getElementById('barR')};
const DEFAULTS={thickness:14,track:true};
let cfg={...DEFAULTS},model=null;
const capability=document.createElement('span');capability.className='bars-availability';capability.textContent='БОРТА Н/Д';capability.hidden=true;root.appendChild(capability);
// Fixed, distinct count markers. Their top/height do not encode position or
// body overlap. No inferred distance, body length, car identity or class.
const segs={};
for(const side of ['l','r'])segs[side]=Array.from({length:2},()=>{
  const el=document.createElement('i');el.className='rbs';el.setAttribute('role','img');el.setAttribute('aria-hidden','true');bars[side].appendChild(el);return el;
});
function demoModel(){
  const preset=Number(params.get('lr')),codes=[1,2,4,5,3,6,1];
  const code=params.has('lr')&&Number.isInteger(preset)&&preset>=1&&preset<=6?preset:params.has('d')?4:codes[Math.floor(Date.now()/1400)%codes.length];
  const counts={1:[0,0],2:[1,0],3:[0,1],4:[1,1],5:[2,0],6:[0,2]}[code];
  return{active:!!(counts[0]+counts[1]),available:true,spotter:true,sideSignal:{left:counts[0],right:counts[1]}};
}
function render(){
  root.style.setProperty('--thick',`${cfg.thickness}px`);root.classList.toggle('track',!!cfg.track);
  const m=FORCE?demoModel():model,known=!!m&&m.available!==false&&m.spotter===true&&
    ['left','right'].every(k=>Number.isInteger(m.sideSignal?.[k])&&m.sideSignal[k]>=0&&m.sideSignal[k]<=2);
  const redesign=getDesign()==='redesign';
  root.classList.toggle('hidden',!known&&!redesign);root.setAttribute('aria-hidden',String(!known&&!redesign));
  root.classList.toggle('bars-unavailable',redesign&&!known);capability.hidden=!redesign||known;
  capability.setAttribute('aria-hidden',String(capability.hidden));
  for(const side of ['l','r']){
    const count=known?spotterCount(m,side==='l'?'left':'right'):0;
    segs[side].forEach((el,i)=>{
      const visible=i<count;el.style.opacity=visible?'1':'0';el.setAttribute('aria-hidden',String(!visible));
      if(!visible){el.style.display='none';return;}
      el.style.display='';el.style.top=count===2?`${i===0?18:55}%`:'25%';el.style.height=count===2?'27%':'50%';
      el.setAttribute('aria-label',(side==='l'?'Машина слева':'Машина справа')+' (споттер, положение не измерено)'+(count===2?' '+(i+1)+' из 2':''));
    });
  }
}
onRadarBarsChange(obj=>{cfg={...DEFAULTS,...obj};render();});
onDesignChange(render);
const receiver=timingReceiver(m=>{model=m;render();},{acceptInactive:true});
connect('radarbars',receiver.push);setInterval(()=>receiver.expire(),100);render();
if(FORCE)setInterval(render,100);
