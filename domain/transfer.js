export function linear(byte) {const v=byte/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}
export function visible(light) {
  const v=Math.min(1,Math.max(0,light));
  return Math.round(255*(v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055));
}
export function drive(light,p) { return Math.round(255*(Math.max(0,Math.min(1,light/p.range)))**(1/p.gamma)); }
export function emission(byte,p) { return p.black+p.range*(byte/255)**p.gamma; }
