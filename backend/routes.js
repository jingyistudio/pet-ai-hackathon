/**
 * 路由表：路径 → 处理函数文件（相对 backend/），写法对齐 code/server.js 的 STATIC_ROUTES。
 * 新接口在这里登记一行；比赛后合并时整表搬进 STATIC_ROUTES。
 * 以「/」结尾的键是前缀路由，例：'/api/routes/' 接住 /api/routes/route_bailu。
 * @type {Record<string, string>}
 */
export const ROUTES = {
  '/api/health': './api/health.js',
  '/api/amap/config': './api/amap.js',
  '/_AMapService/': './api/amap.js',
  '/api/walk-conditions': './api/walk-conditions.js',
  '/api/route-explanation': './api/route-explanation.js',
  '/api/agent/say': './api/agent-say.js',
  '/api/public-data': './api/public-data.js',
  '/api/map-data': './api/map-data.js',
  '/api/routes': './api/route.js',
  '/api/routes/': './api/route.js',
  '/api/trips': './api/trips.js',
  '/api/asr': './api/asr.js',
};
