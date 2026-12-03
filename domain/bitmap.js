export function encodeBmp({width,height,pixels}) {
  const row=Math.ceil(width*3/4)*4;
  const result=new Uint8Array(54+row*height), header=new DataView(result.buffer);
  result.set([66,77]); header.setUint32(2,result.length,true); header.setUint32(10,54,true);
  header.setUint32(14,40,true); header.setInt32(18,width,true); header.setInt32(22,height,true);
  header.setUint16(26,1,true); header.setUint16(28,24,true); header.setUint32(34,row*height,true);
  for(let y=0;y<height;y+=1) for(let x=0;x<width;x+=1) {
    const src=(y*width+x)*3,dst=54+(height-y-1)*row+x*3;
    result.set([pixels[src+2],pixels[src+1],pixels[src]],dst);
  }
  return result;
}
