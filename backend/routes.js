/**
 * 路由表：路径 → 处理函数文件（相对 backend/），写法对齐 code/server.js 的 STATIC_ROUTES。
 * 新接口在这里登记一行；比赛后合并时整表搬进 STATIC_ROUTES。
 * @type {Record<string, string>}
 */
export const ROUTES = {
  '/api/health': './api/health.js',
};
