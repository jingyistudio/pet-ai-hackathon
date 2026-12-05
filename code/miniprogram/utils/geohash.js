/**
 * utils/geohash.js · 前端 geohash 编码（阶段3「附近」用）。
 * 🔒 隐私红线①：wx.getFuzzyLocation 拿到的坐标【只在本机】编码成 geohash 前缀(粗网格)后再上报，
 *   精确经纬度绝不出本机、绝不上报/落库。默认精度 5(≈5km 网格，比 3km 更粗=更保护隐私)。
 * 与后端 lib/geohash.js 同一套算法，保证同点编码一致(匹配才对得上)。
 */
var BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
var PRECISION = 5;

// 经纬度 → geohash(precision 位)。上报前在本机粗化用。
function encodeGeohash(lat, lng, precision) {
  precision = precision || PRECISION;
  if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) return '';
  var latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
  var hash = '', bit = 0, ch = 0, even = true;
  while (hash.length < precision) {
    if (even) {
      var midLng = (lngMin + lngMax) / 2;
      if (lng >= midLng) { ch = (ch << 1) | 1; lngMin = midLng; } else { ch = ch << 1; lngMax = midLng; }
    } else {
      var midLat = (latMin + latMax) / 2;
      if (lat >= midLat) { ch = (ch << 1) | 1; latMin = midLat; } else { ch = ch << 1; latMax = midLat; }
    }
    even = !even;
    if (++bit === 5) { hash += BASE32[ch]; bit = 0; ch = 0; }
  }
  return hash;
}

module.exports = { encodeGeohash: encodeGeohash, PRECISION: PRECISION };
