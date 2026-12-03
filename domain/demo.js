export function demo() {
  const width=128,height=64,rgb=[];
  for(let y=0;y<height;y+=1) for(let x=0;x<width;x+=1) {
    const shade=30+120*x/width+30*Math.sin(x/12);
    rgb.push(Math.round(shade+22*(y%16<8)), Math.round(75+112*y/height), Math.round(155+70*Math.sin((x+y)/21)));
  }
  return {version:1,width,height,rgb,projectors:[{id:'左机',width:90,height:64,transform:[81,0,0,64,0,0],feather:.2,black:.018,range:.64,gamma:2.1},{id:'右机',width:90,height:64,transform:[80,1,0,64,48,0],feather:.22,black:.025,range:.74,gamma:2.35}]};
}
