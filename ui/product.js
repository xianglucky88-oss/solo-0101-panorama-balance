import {demo} from '../domain/demo.js';
import {calibrate} from '../domain/engine.js';
import {view} from '../domain/view.js';
import {encodeBmp} from '../domain/bitmap.js';
import {byId} from './document.js';
import {drawPixels} from './preview.js';
import {bindProbe} from './probe.js';
import {showDownloads} from './actions.js';
export {demo};
export const run=calibrate;
export function mount(result) {
  const canvas=byId('screen'),mode=byId('mode');
  mode.onchange=()=>drawPixels(canvas,view(result,mode.value));mode.onchange();
  bindProbe(canvas,result,byId('probe'),byId('lights'));
  const {missing,overlap,rms,max}=result.error;
  byId('summary').textContent=`未覆盖 ${missing} 像素 · 重叠 ${overlap} 像素 · 线性光 RMS ${rms.toFixed(4)} · 最大 ${max.toFixed(4)}`;
  showDownloads(byId('downloads'),result.panels.map((panel,index)=>({label:`下载 ${panel.id} BMP`,file:()=>({name:`panel-${index+1}.bmp`,mime:'image/bmp',bytes:encodeBmp(panel)})})));
}
