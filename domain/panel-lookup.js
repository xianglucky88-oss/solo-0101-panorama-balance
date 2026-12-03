export function devicePixel(panel,u,v) {
  const x=Math.floor(u*panel.width),y=Math.floor(v*panel.height);
  return panel.pixels.subarray((y*panel.width+x)*3,(y*panel.width+x)*3+3);
}
