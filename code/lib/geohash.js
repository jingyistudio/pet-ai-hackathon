// lib/geohash.js — 后端 geohash 工具（阶段3「附近」用）。
// 隐私红线①：位置只存/用 geohash 前缀(粗网格)，绝不落精确经纬度。
//   geohash 长度↔网格边长(约)：4≈39km、5≈4.9km、6≈1.2km。默认精度 5(≈5km)，比「3km」更粗=更保护隐私。
//   客户端已把坐标粗化成 geohash5 后上报；服务端仍会截断到 GEOHASH_PRECISION 兜底(即便客户端传更长也存不进精确点)。
// 无三方依赖、纯 JS：encode / decode(取网格中心，本身就是粗值) / neighbors(自身+8 相邻网格) / haversine(粗距离，用于排序)。

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
export const GEOHASH_PRECISION = 5; // 存储/匹配统一精度(≈5km 网格)

const DECODE_MAP = (() => {
  const m = {};
  for (let i = 0; i < BASE32.length; i++) m[BASE32[i]] = i;
  return m;
})();

// 经纬度 → geohash（precision 位）。lat∈[-90,90], lng∈[-180,180]。
export function encodeGeohash(lat, lng, precision = GEOHASH_PRECISION) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  let latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
  let hash = '';
  let bit = 0, ch = 0, even = true;
  while (hash.length < precision) {
    if (even) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) { ch = (ch << 1) | 1; lngMin = mid; } else { ch = ch << 1; lngMax = mid; }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) { ch = (ch << 1) | 1; latMin = mid; } else { ch = ch << 1; latMax = mid; }
    }
    even = !even;
    if (++bit === 5) { hash += BASE32[ch]; bit = 0; ch = 0; }
  }
  return hash;
}

// geohash → 网格【中心】经纬度（+误差半宽）。中心本身即粗值(全网格共用)，不还原用户精确点。
export function decodeGeohash(hash) {
  if (!hash || typeof hash !== 'string') return null;
  let latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
  let even = true;
  for (const c of hash.toLowerCase()) {
    const cd = DECODE_MAP[c];
    if (cd == null) return null;
    for (let mask = 16; mask > 0; mask >>= 1) {
      if (even) {
        const mid = (lngMin + lngMax) / 2;
        if (cd & mask) lngMin = mid; else lngMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (cd & mask) latMin = mid; else latMax = mid;
      }
      even = !even;
    }
  }
  return {
    lat: (latMin + latMax) / 2,
    lng: (lngMin + lngMax) / 2,
    latErr: (latMax - latMin) / 2,
    lngErr: (lngMax - lngMin) / 2,
  };
}

// 相邻网格查表（标准 geohash 邻居算法）。
const NEIGHBOR = {
  n: ['p0r21436x8zb9dcf5h7kjnmqesgutwvy', 'bc01fg45238967deuvhjyznpkmstqrwx'],
  s: ['14365h7k9dcfesgujnmqp0r2twvyx8zb', '238967debc01fg45kmstqrwxuvhjyznp'],
  e: ['bc01fg45238967deuvhjyznpkmstqrwx', 'p0r21436x8zb9dcf5h7kjnmqesgutwvy'],
  w: ['238967debc01fg45kmstqrwxuvhjyznp', '14365h7k9dcfesgujnmqp0r2twvyx8zb'],
};
const BORDER = {
  n: ['prxz', 'bcfguvyz'],
  s: ['028b', '0145hjnp'],
  e: ['bcfguvyz', 'prxz'],
  w: ['0145hjnp', '028b'],
};

function adjacent(hash, dir) {
  hash = hash.toLowerCase();
  const last = hash[hash.length - 1];
  let base = hash.slice(0, -1);
  const type = hash.length % 2; // 偶/奇位方向不同
  if (BORDER[dir][type].indexOf(last) !== -1 && base) {
    base = adjacent(base, dir);
  }
  return base + BASE32[NEIGHBOR[dir][type].indexOf(last)];
}

// 自身 + 8 个相邻网格（去重、去空）。用于「附近」查询：覆盖跨网格边界的邻居。
export function geohashNeighbors(hash) {
  if (!hash) return [];
  try {
    const n = adjacent(hash, 'n');
    const s = adjacent(hash, 's');
    const e = adjacent(hash, 'e');
    const w = adjacent(hash, 'w');
    const list = [
      hash, n, s, e, w,
      adjacent(n, 'e'), adjacent(n, 'w'),
      adjacent(s, 'e'), adjacent(s, 'w'),
    ];
    return Array.from(new Set(list.filter(Boolean)));
  } catch (e) {
    return [hash];
  }
}

// 两点粗距离(km)。仅用于「附近」排序/分档，输入为网格中心(粗值)，非精确点。
export function haversineKm(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Infinity;
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// 规整外部传入的 geohash：只留 base32、小写、截断到 precision(兜底防精确点入库)。
export function normalizeGeohash(raw, precision = GEOHASH_PRECISION) {
  if (!raw || typeof raw !== 'string') return '';
  const clean = raw.toLowerCase().split('').filter((c) => DECODE_MAP[c] != null).join('');
  return clean.slice(0, precision);
}

export default { encodeGeohash, decodeGeohash, geohashNeighbors, haversineKm, normalizeGeohash, GEOHASH_PRECISION };
