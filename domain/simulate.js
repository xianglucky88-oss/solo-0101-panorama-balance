import {sampleComposition} from './compose.js';
import {visible} from './transfer.js';
export function simulate(screen,projectors,panels) {
  const length=screen.width*screen.height;
  const coverage=new Uint8Array(length), linear=new Float32Array(length*3);
  for(let y=0;y<screen.height;y+=1) for(let x=0;x<screen.width;x+=1) {
    const i=y*screen.width+x, sample=sampleComposition(projectors,panels,x,y);
    linear.set(sample.linear,i*3); coverage[i]=sample.lights.length;
  }
  return {coverage,linear,rgb:Uint8Array.from(linear,visible)};
}
