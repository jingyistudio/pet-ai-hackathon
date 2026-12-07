import { json } from '../lib/http.js';

const SERVICE = '/_AMapService';
const ROUTE_IDS = ['route_bailu', 'route_yuhu_shore'];
const WALK_PATHS = new Set(['/v3/direction/walking', '/v5/direction/walking']);
const PLACE_PATHS = new Set(['/v3/place/text', '/v5/place/text']);
const AREA_QUERIES = new Set(['白鹭公园', '玉鸟集', '良渚古城遗址公园南访客中心', '玉湖公园']);
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function isLocalPoint(point) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) return false;
  const [lng, lat] = point;
  // 良渚演示片区及邻近公共入口，经度在前。这里仅检查范围，核实工作由录入人完成。
  return lng >= 119.95 && lng <= 120.14 && lat >= 30.32 && lat <= 30.42;
}

function walkingRoutes(raw) {
  if (!raw) return {};
  let records;
  try {
    records = JSON.parse(raw);
  } catch {
    return {};
  }
  const routes = {};
  for (const id of ROUTE_IDS) {
    const { origin, destination } = records?.[id] ?? {};
    if (isLocalPoint(origin) && isLocalPoint(destination) &&
        (origin[0] !== destination[0] || origin[1] !== destination[1])) {
      routes[id] = { origin, destination };
    }
  }
  return routes;
}

function publicConfig(env) {
  const key = env.AMAP_JS_KEY?.trim();
  if (!key || !env.AMAP_JS_SECURITY_CODE?.trim()) return { enabled: false };
  const style = (env.AMAP_MAP_STYLE || '').trim().replace(/^amap:\/\/styles\//, '');
  const routes = walkingRoutes(env.AMAP_WALK_ENDPOINTS);
  return {
    enabled: true, key, serviceHost: SERVICE,
    mapStyle: 'amap://styles/' + (/^[\w-]{1,80}$/.test(style) ? style : 'fresh'),
    ...(Object.keys(routes).length ? { walkingRoutes: routes } : {}),
  };
}

function matchesPoint(input, point) {
  if (!input) return false;
  const values = input.split(',').map(Number);
  return values.length === 2 && values.every((n, i) => Math.abs(n - point[i]) <= 0.00001);
}

function upstreamFor(path) {
  if (path === '/v4/map/styles' || /^\/v4\/map\/styles\/[\w/-]+$/.test(path)) {
    return 'https://webapi.amap.com';
  }
  if (WALK_PATHS.has(path) || PLACE_PATHS.has(path) || path === '/v3/assistant/coordinate/convert' || path === '/v3/log/init') {
    return 'https://restapi.amap.com';
  }
  return null;
}

async function readUpstream(body) {
  const chunks = [];
  let bytes = 0;
  if (!body) return Buffer.alloc(0);
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) throw new Error('map response size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Same-origin JS SDK requests only. The security code is appended to a fixed HTTPS upstream. */
export function createAmapHandler({ env = process.env, fetcher = fetch } = {}) {
  return async function amap(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return json(res, 405, { code: 'method_not_allowed' });
    }
    const config = publicConfig(env);
    const request = new URL(req.url, 'http://localhost');
    if (request.pathname === '/api/amap/config') return json(res, 200, config);
    if (!config.enabled) return json(res, 503, { code: 'amap_not_configured' });

    const path = request.pathname.slice(SERVICE.length);
    const host = upstreamFor(path);
    if (!host) return json(res, 404, { code: 'amap_path_not_supported' });
    const source = req.headers.referer || req.headers.origin;
    const referer = source && URL.canParse(source) ? new URL(source) : null;
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        (source && (!referer || !['http:', 'https:'].includes(referer.protocol) || referer.host !== req.headers.host))) {
      return json(res, 403, { code: 'amap_origin_mismatch' });
    }
    const query = request.searchParams;
    if (request.search.length > 8192 ||
        query.getAll('callback').some(name => !/^[$\w]+(?:\.[$\w]+)*$/.test(name))) {
      return json(res, 400, { code: 'amap_invalid_query' });
    }
    const keys = query.getAll('key');
    if (keys.length > 1 || (keys.length && keys[0] !== config.key) || query.has('jscode')) {
      return json(res, 403, { code: 'amap_key_mismatch' });
    }
    if (WALK_PATHS.has(path) && !Object.values(config.walkingRoutes || {}).some(({ origin, destination }) =>
      matchesPoint(query.get('origin'), origin) && matchesPoint(query.get('destination'), destination))) {
      return json(res, 400, { code: 'amap_walk_endpoints_not_registered' });
    }
    const upstream = new URL(host + path);
    upstream.search = request.search;
    if (PLACE_PATHS.has(path)) {
      const terms = query.getAll('keywords');
      if (terms.length !== 1 || !AREA_QUERIES.has(terms[0])) {
        return json(res, 400, { code: 'amap_place_not_registered' });
      }
      // Only look up the four public place names in Yuhang. Pin scope/page even if the SDK omits them.
      const v5 = path === '/v5/place/text';
      upstream.searchParams.set(v5 ? 'region' : 'city', '330110');
      upstream.searchParams.set(v5 ? 'city_limit' : 'citylimit', 'true');
      upstream.searchParams.set(v5 ? 'page_num' : 'page', '1');
      upstream.searchParams.set(v5 ? 'page_size' : 'offset', '8');
    }
    if (!keys.length) upstream.searchParams.set('key', config.key);
    const secret = env.AMAP_JS_SECURITY_CODE.trim();
    upstream.searchParams.set('jscode', secret);
    try {
      const response = await fetcher(upstream, {
        redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: referer ? { Referer: referer.origin + '/' } : {},
      });
      const contentType = response.headers.get('content-type') || 'application/octet-stream';
      // Don't pass through arbitrary provider error pages, redirects, cookies or debug URLs.
      if (!response.ok || /text\/html|application\/xhtml/i.test(contentType)) {
        await response.body?.cancel();
        return json(res, 502, { code: 'amap_upstream_error' });
      }
      const data = await readUpstream(response.body);
      if (data.includes(secret)) return json(res, 502, { code: 'amap_upstream_error' });
      // JS SDK 的地点检索、步行规划走 JSONP（<script> 加载）。上游把 JSONP 正文标成 application/json，
      // 加上 nosniff 后浏览器会拒绝执行，回调不触发，页面只能等到超时（12-07 复现）。
      // 只有正文确实以本次请求的回调名开头时，才按 JavaScript 返回。
      const callback = query.get('callback');
      const isJsonp = !!callback && data.subarray(0, callback.length + 1).toString('utf8') === callback + '(';
      res.setHeader('Content-Type', isJsonp ? 'application/javascript; charset=utf-8' : contentType);
      res.end(data);
    } catch {
      return json(res, 502, { code: 'amap_upstream_error' });
    }
  };
}

export default createAmapHandler();
