/**
 * WGS84（GPS、OpenStreetMap）→ GCJ-02（高德）。高德底图上画团队步道、实走轨迹前都要换一次，
 * 否则在杭州会偏出约 500 米。公开的标准算法，境外坐标原样返回。
 */

/** @typedef {[number, number]} LngLat */

const A = 6378245.0;
const EE = 0.00669342162296594323;
const PI = Math.PI;

/** @param {number} lng @param {number} lat */
export function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

/** @param {number} x @param {number} y */
function transformLat(x, y) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  r += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
  r += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
  return r;
}

/** @param {number} x @param {number} y */
function transformLng(x, y) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  r += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
  r += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
  return r;
}

/**
 * @param {LngLat} point WGS84 [经度, 纬度]
 * @returns {LngLat} GCJ-02 [经度, 纬度]
 */
export function wgs84ToGcj02([lng, lat]) {
  if (outOfChina(lng, lat)) return [lng, lat];
  let dLat = transformLat(lng - 105, lat - 35);
  let dLng = transformLng(lng - 105, lat - 35);
  const radLat = (lat / 180) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return [lng + dLng, lat + dLat];
}

/**
 * 把 WGS84 外接框换成 GCJ-02，四周再放宽 margin 度（约 0.001° ≈ 100 米）。
 * @param {[number, number, number, number]} bbox [西, 南, 东, 北]
 * @param {number} [margin]
 * @returns {[number, number, number, number]}
 */
export function bboxToGcj02([west, south, east, north], margin = 0) {
  const [w, s] = wgs84ToGcj02([west, south]);
  const [e, n] = wgs84ToGcj02([east, north]);
  return [w - margin, s - margin, e + margin, n + margin];
}
