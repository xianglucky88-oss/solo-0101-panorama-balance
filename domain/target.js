import {raster} from './raster.js';
import {linear} from './transfer.js';
export function target(input,screen) {
  const bytes=raster(input,screen.width,screen.height);
  return {bytes,linear:Float32Array.from(bytes,linear)};
}
