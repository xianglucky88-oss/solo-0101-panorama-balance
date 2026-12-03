import {distribute} from './allocation.js';
import {footprint} from './footprint.js';
import {drive} from './transfer.js';
export function planGrid(screen,target,projectors) {
  const fields=projectors.map(()=>new Uint8Array(screen.width*screen.height*3));
  for(let y=0;y<screen.height;y+=1) for(let x=0;x<screen.width;x+=1) {
    const hits=footprint(projectors,x+.5,y+.5);
    const offset=(y*screen.width+x)*3;
    for(let channel=0;channel<3;channel+=1) {
      const shares=distribute(hits,target.linear[offset+channel]);
      hits.forEach(({p}, i)=>{fields[p.index][offset+channel]=drive(shares[i],p);});
    }
  }
  return fields;
}
