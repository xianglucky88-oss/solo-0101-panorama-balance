// 监测点分类：几何覆盖数决定单照/搭接（role 仅作显式提示）。
export function lapProbes(order) {
  return order.probes.filter((p) => p.hits.length >= 2 || p.role === 'lap');
}

export function soloProbes(order, deviceId = null) {
  return order.probes.filter((p) => p.hits.length === 1 && (deviceId == null || p.hits[0].deviceId === deviceId));
}

export function deviceSoloProbes(order, device) {
  return order.probes.filter((p) => p.hits.length === 1 && p.hits[0].deviceIndex === device.index);
}
