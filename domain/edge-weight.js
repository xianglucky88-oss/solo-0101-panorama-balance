export function edgeWeight(hit) {
  const distance=Math.min(hit.u,1-hit.u,hit.v,1-hit.v);
  const fade=Math.min(1,distance/hit.p.feather);
  return Math.max(1e-6,fade*fade*(3-2*fade));
}
