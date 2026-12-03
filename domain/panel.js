import {wallPoint} from './transform.js';
export function bakePanel(screen,projector,grid) {
  const {width,height}=projector;
  const pixels=new Uint8Array(width*height*3);
  for(let y=0;y<height;y+=1) for(let x=0;x<width;x+=1) {
    const point=wallPoint(projector.transform,(x+.5)/width,(y+.5)/height);
    const [wx,wy]=point.map(Math.floor);
    if(wx<0||wy<0||wx>=screen.width||wy>=screen.height) continue;
    const offset=(wy*screen.width+wx)*3;
    pixels.set(grid.subarray(offset,offset+3),(y*width+x)*3);
  }
  return {width,height,pixels,id:projector.id};
}
