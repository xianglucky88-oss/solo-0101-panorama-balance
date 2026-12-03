import {inspect} from '../domain/inspect.js';
import {showTable} from './table.js';
export function bindProbe(canvas,output,caption,table) {
  function show(x,y){
    const reading=inspect(output,x,y);
    const rgb=(v)=>v.map(n=>n.toFixed(3)).join(' / ');
    caption.textContent=`(${x}, ${y})　目标 ${rgb(reading.target)}　合成 ${rgb(reading.linear)}`;
    showTable(table,['光机','信号 RGB','线性光'],reading.lights.map(p=>[p.id,p.signal.join(' / '),rgb(p.emission)]));
  }
  canvas.onclick=(event)=>{
    const box=canvas.getBoundingClientRect();
    const x=Math.max(0,Math.min(canvas.width-1,Math.floor((event.clientX-box.left)/box.width*canvas.width)));
    const y=Math.max(0,Math.min(canvas.height-1,Math.floor((event.clientY-box.top)/box.height*canvas.height)));
    show(x,y);
  };
  show(Math.floor(output.screen.width/2),Math.floor(output.screen.height/2));
}
