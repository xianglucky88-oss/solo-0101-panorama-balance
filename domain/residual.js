export function residual(goal,actual,coverage) {
  let max=0,sum=0,missing=0,overlap=0;
  const values=Float32Array.from(actual,(light,i)=>{const delta=Math.abs(light-goal[i]);max=Math.max(max,delta);sum+=delta*delta;return delta;});
  for(const count of coverage) {missing+=Number(count===0);overlap+=Number(count>1);}
  return {values,max,rms:Math.sqrt(sum/values.length),missing,overlap};
}
