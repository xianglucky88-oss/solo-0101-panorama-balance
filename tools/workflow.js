import assert from 'node:assert/strict';

import {demo} from '../domain/demo.js';
import {calibrate} from '../domain/engine.js';
import {inspect} from '../domain/inspect.js';
import {encodeBmp} from '../domain/bitmap.js';
import {view} from '../domain/view.js';
import {runSubtitleProof} from './subtitle-scenarios.js';
const asset=demo(), out=calibrate(asset);
const checks={
  load(){assert.throws(()=>calibrate({...asset,rgb:[1]}),/长度/);assert.equal(out.panels.length,2);},
  projection(){assert.throws(()=>calibrate({...asset,projectors:[{...asset.projectors[0],transform:[0,0,0,0,0,0]}]}),/退化/);assert.equal(inspect(out,60,20).lights.length,2);},
  solo(){assert.equal(inspect(out,5,10).lights.length,1);},
  overlap(){const value=inspect(out,63,32);assert.equal(value.lights.length,2);assert.ok(value.linear.every((v,i)=>Math.abs(v-value.target[i])<.06));},
  blackout(){const black=calibrate({...asset,rgb:asset.rgb.map(()=>0)});const value=inspect(black,63,32);assert.ok(Math.abs(value.linear[0]-.043)<.00001);},
  limit(){const white=calibrate({...asset,rgb:asset.rgb.map(()=>255)});assert.ok(inspect(white,5,10).linear[0]<.67);},
  gaps(){const one=calibrate({...asset,projectors:asset.projectors.slice(0,1)});assert.ok(one.error.missing>0);assert.equal(inspect(one,126,10).lights.length,0);},
  residual(){assert.ok(out.error.rms>0&&out.error.rms<.12);assert.equal(view(out,'coverage').rgba.length,asset.width*asset.height*4);},
  probe(){assert.throws(()=>inspect(out,-1,2));assert.equal(inspect(out,1,2).target.length,3);},
  export(){const b=encodeBmp(out.panels[0]);assert.deepEqual([...b.slice(0,2)],[66,77]);assert.equal(new DataView(b.buffer).getInt32(18,true),out.panels[0].width);},
  subtitle(){runSubtitleProof();}
};

const aliases={proof:'subtitle','subtitle-proof':'subtitle','subtitle_proof':'subtitle','burn':'subtitle','readback':'subtitle'};
const requested=process.argv[2];
const selected=aliases[requested]??requested;
if(selected&&!Object.hasOwn(checks,selected))throw new Error(`未知检查 ${requested}`);
for(const [name,check] of Object.entries(checks)){
  if(!selected||name===selected){check();console.log(`OK ${name}`);}
}
