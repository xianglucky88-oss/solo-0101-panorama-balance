import {integer, list, number, requireValue, text} from '../core/validation.js';
import {transform} from './transform.js';
export function projectors(input) {
  const seen=new Set();
  return list(input,1,5,'投影设备').map((p,index)=>{
    const id=text(p.id,'设备编号');
    requireValue(!seen.has(id),'设备编号重复'); seen.add(id);
    return {id,index,width:integer(p.width,4,192,'设备宽'),height:integer(p.height,4,144,'设备高'),transform:transform(p.transform),feather:number(p.feather,.01,.5,'羽化宽度'),black:number(p.black,0,.25,'黑位'),range:number(p.range,.05,1,'可调亮度'),gamma:number(p.gamma,.5,4,'伽马')};
  });
}
