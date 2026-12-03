import {list, number, requireValue} from '../core/validation.js';
export function transform(values) {
  const [a,b,c,d,tx,ty]=list(values,6,6,'设备仿射').map(v=>number(v,-512,512,'仿射系数'));
  const det=a*d-b*c;
  requireValue(Math.abs(det)>=1e-3,'设备足迹退化');
  return {a,b,c,d,tx,ty,det};
}
export function wallPoint(t,u,v) { return [t.a*u+t.b*v+t.tx,t.c*u+t.d*v+t.ty]; }
export function devicePoint(t,x,y) {const dx=x-t.tx,dy=y-t.ty;return [(t.d*dx-t.b*dy)/t.det,(-t.c*dx+t.a*dy)/t.det];}
