import {footprint} from './footprint.js';
import {devicePixel} from './panel-lookup.js';
import {emission} from './transfer.js';
export function sampleComposition(projectors,panels,x,y) {
  const linear=[0,0,0];
  const lights=footprint(projectors,x+.5,y+.5).map(({p,u,v})=>{
    const signal=Array.from(devicePixel(panels[p.index],u,v));
    const emissionRGB=signal.map((byte,i)=>{const light=emission(byte,p);linear[i]+=light;return light;});
    return {id:p.id,signal,emission:emissionRGB};
  });
  return {linear,lights};
}
