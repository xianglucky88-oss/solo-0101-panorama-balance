export function view(output, mode) {
  const {screen,target,simulation,error}=output;
  const rgba=new Uint8ClampedArray(screen.width*screen.height*4);
  for(let i=0;i<simulation.coverage.length;i+=1) {
    const offset=i*3;
    const errorLevel=255*Math.min(1,Math.max(...error.values.subarray(offset,offset+3))*3);
    const coverage=simulation.coverage[i];
    const rgb=mode==='composite'?simulation.rgb.subarray(offset,offset+3):mode==='target'?target.bytes.subarray(offset,offset+3):mode==='error'?[errorLevel,errorLevel*.35,0]:[coverage?25:220,50*coverage,60*coverage];
    rgba.set([...rgb,255],i*4);
  }
  return {...screen,rgba};
}
