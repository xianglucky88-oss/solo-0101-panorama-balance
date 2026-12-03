import {devicePoint} from './transform.js';
export function footprint(projectors,x,y) {
  return projectors.flatMap(p=>{
    const [u,v]=devicePoint(p.transform,x,y);
    return u>=0&&u<1&&v>=0&&v<1?[{p,u,v}]:[];
  });
}
