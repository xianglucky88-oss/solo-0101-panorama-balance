import {integer, requireValue} from '../core/validation.js';
export function raster(source,w,h) {
  requireValue(Array.isArray(source) && source.length===w*h*3,'目标 RGB 长度不符合幕面尺寸');
  return Uint8Array.from(source,value=>integer(value,0,255,'目标通道'));
}
