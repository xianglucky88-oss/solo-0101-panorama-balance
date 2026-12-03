import {integer} from '../core/validation.js';
import {sampleComposition} from './compose.js';
export function inspect(output,x,y) {
  const {width,height}=output.screen;
  integer(x,0,width-1,'幕面横坐标'); integer(y,0,height-1,'幕面纵坐标');
  const offset=(y*width+x)*3;
  const measured=sampleComposition(output.projectors,output.panels,x,y);
  return {x,y,...measured,target:Array.from(output.target.linear.subarray(offset,offset+3))};
}
