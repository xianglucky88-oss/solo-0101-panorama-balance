import {edgeWeight} from './edge-weight.js';
export function distribute(hits,target) {
  const black=hits.reduce((sum,hit)=>sum+hit.p.black,0);
  let remaining=Math.max(0,target-black);
  const assigned=new Float64Array(hits.length);
  let open=hits.map((hit,i)=>({i,weight:edgeWeight(hit),cap:hit.p.range}));
  while (open.length && remaining>0) {
    const weight=open.reduce((sum,row)=>sum+row.weight,0);
    const scale=remaining/weight;
    const capped=open.filter(row=>scale*row.weight>=row.cap);
    if (!capped.length) {
      for(const row of open) assigned[row.i]=scale*row.weight;
      break;
    }
    for(const row of capped){assigned[row.i]=row.cap; remaining-=row.cap;}
    open=open.filter(row=>scale*row.weight<row.cap);
  }
  return assigned;
}
