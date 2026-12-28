// Presentation-only helpers. No source frames, timers, model calculations or settings writes.
export function fitRedesignBox(root,baseWidth,baseHeight,{fillHeight=false,minScale=.31}={}){
 const W=window.innerWidth,H=window.innerHeight;if(!(W>0&&H>0))return;
 root.style.width=W+'px';root.style.height=fillHeight?H+'px':'auto';
 let k=Math.min(3,Math.max(.82,Math.min(W/baseWidth,H/baseHeight)));
 root.style.setProperty('--scale',k.toFixed(4));
 for(let i=0;i<34;i++){const r=root.getBoundingClientRect();const over=Math.max(r.height-H,root.scrollHeight-H,root.scrollWidth-W);if(over<=.55||k<=minScale)break;k=Math.max(minScale,k*.965);root.style.setProperty('--scale',k.toFixed(4));}
 return k;
}
export function readableLevel({W,fixed,levels,measure},{floor=.62}={}){
 const target=Math.min(fixed??1,floor);
 for(let i=0;i<levels.length;i++){if(W/Math.max(1,measure(i).width)>=target)return i;}
 return levels.length-1;
}
export function projectionNotice(root,levels,level,enabled){
 const missing=enabled?levels[0].cols.filter(id=>!level.cols.includes(id)):[];
 let note=root.querySelector?.('.hud-projection');
 if(!missing.length){note?.remove?.();return;}
 if(!note){note=document.createElement('div');note.className='hud-projection';root.insertBefore(note,root.children[1]||null);}
 note.textContent='+'+missing.length+' · по размеру';note.title='Временно скрытые колонки: '+missing.join(', ')+'. Увеличьте окно. Настройки не изменены.';
}
// A row is made only of native shared cellHtml output. No reconstructed names or status values.
export function ledgerRow(classes,pos,name,metadata,inline='',time='',extra=''){
 return '<div class="'+classes.join(' ')+' a2-ledger-row'+(pos?'':' no-pos')+(time?'':' no-time')+'"'+extra+'>'+(pos?'<div class="a2-ledger-pos">'+pos+'</div>':'')+'<div class="a2-ledger-id"><div class="a2-driver-top">'+name+(inline?'<span class="a2-inline-status">'+inline+'</span>':'')+'</div><div class="a2-driver-meta">'+metadata+'</div></div>'+(time?'<div class="a2-ledger-time">'+time+'</div>':'')+'</div>';
}
export function inlineNativeStatus(html){
 if(!/status-(?:badge|out)/.test(html))return '';
 return html.includes('status-furled')?html.replace('</span></span>','<span class="status-text" aria-hidden="true">!</span></span></span>'):html;
}
// Measure exactly the shared formatted side-cell text at a standard font, retaining original user size multiplier.
let ctx2d=null,tmp=null;
export function sideLaneWidths(ids,rows,{defs,head,cell}){
 if(!ctx2d){ctx2d=document.createElement('canvas').getContext('2d');tmp=document.createElement('template');}
 if(ctx2d)ctx2d.font='700 14px Montserrat';
 const width=s=>ctx2d?ctx2d.measureText(s).width/14:String(s).length*.65;
 return Object.fromEntries(ids.map(id=>{
   const floor=id==='gap'||id==='int'?4.4:id==='last'||id==='best'?6.4:defs[id].w;
   let w=Math.max(floor,width(head(id))+.4);
   for(const r of rows){tmp.innerHTML=cell(id,r);w=Math.max(w,width(tmp.content.textContent||'')+1.15);}
   return [id,w];
 }));
}

// Only measure presentation width, not telemetry; names may ellipsize by design.
export function metadataFits(root){
  for(const meta of root.querySelectorAll('.a2-driver-meta')){
    const rail=meta.closest('.a2-ledger-id')?.getBoundingClientRect();if(!rail)continue;
    for(const child of meta.children){
      const box=child.getBoundingClientRect();
      if(box.width>0&&box.right>rail.right+.65)return false;
    }
  }
  return true;
}
// A change of digit/sign/atom availability invalidates the geometric cache,
// while unchanged tabular digit widths don't force a refit on each race tick.
export function metadataShape(rows){
  const shape=v=>String(v??'').replace(/\d/g,'8');
  return rows.map(r=>[shape(r.number),r.brand?.file?'brand':'',r.className||'',r.license?.name||'',Number.isFinite(r.license?.safetyRating)?'sr':'',shape(r.irating),shape(r.iratingDelta),shape(r.posChange),r.onPitRoad?'pit':'',Object.keys(r.status||{}).filter(k=>r.status[k]).sort().join(','),r.isOutLap?'out':''].join('|')).join(';');
}
