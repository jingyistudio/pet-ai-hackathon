/**
 * 统一请求层（CLAUDE.md 架构决策 line 18）——所有业务请求必须收口于此。
 * 回滚或日后调整只动这一个文件：config.js 里 USE_CLOUD 切 false 即切回 HTTP 直连。
 *
 * 生产走 wx.cloud.callContainer：免合法域名、微信链路自动注入 x-wx-openid（后端用户主键，line 19）。
 */
const { USE_CLOUD, CLOUD_ENV, CLOUD_SERVICE, API_BASE } = require('./config');

// 非 2xx 一律 reject，但必须把「后端到底说了什么」一起带出去。
// ⚠️ 约束（改这里前先看完）：全站几十处 .catch 都假设自己拿到的是一个 Error（读 e.message / e.errMsg），
//    所以这里只能【往 Error 上挂字段】，绝不能改成 reject 一个裸对象。
// 为什么非要带：后端用 422 + 业务码表达「这条内容没通过安全检测，请改了再来」这类
//    「重试一万次也不会好」的结论。丢掉 status/body 之后，页面只能一律显示成「网络可能不太稳」，
//    用户会照着提示无限重试、却永远存不上（建宠物就踩过：名字撞词库 → 宠物只活在本机）。
function settle(resolve, reject, res) {
  const ok = res.statusCode >= 200 && res.statusCode < 300;
  if (ok) return resolve(res.data);
  const body = res.data;
  const err = new Error((body && body.error) || ('HTTP ' + res.statusCode));
  err.status = res.statusCode;
  err.data = body;                        // 后端返回的完整 body（业务码 / 原因都在里面）
  err.code = (body && body.code) || '';   // 取用最频繁，提到一级省得每个调用方自己剥
  reject(err);
}

// 最后一次「写」（POST / PUT / DELETE；埋点 /api/events、问候「看过了」水位 /api/social/inbox 不算——都不改别的页摆的东西）
//   发出去的时间（2026-10-14 · 页面加载提速）：
//   各页「先摆上一次的、回来不整页重拉」靠它判断数据是不是可能变了——别处写过东西，回来才重拉；没写过就照旧。
//   只在内存里，小程序关掉就归零（重开本来就会重拉）。
let _lastWriteAt = 0;
function lastWriteAt() { return _lastWriteAt; }

function request(path, options) {
  options = options || {};
  const m = String(options.method || 'GET').toUpperCase();
  const ps = String(path || '');
  if (m !== 'GET' && ps.indexOf('/api/events') !== 0 && ps.indexOf('/api/social/inbox') !== 0) _lastWriteAt = Date.now();
  const token = wx.getStorageSync('mm_token') || '';
  const header = Object.assign(
    { 'content-type': 'application/json' },
    token ? { Authorization: 'Bearer ' + token } : {},
    options.header || {}
  );

  if (USE_CLOUD) {
    return wx.cloud
      .callContainer({
        config: { env: CLOUD_ENV },
        path,
        method: options.method || 'GET',
        header: Object.assign({ 'X-WX-SERVICE': CLOUD_SERVICE }, header),
        data: options.data,
        timeout: options.timeout || 60000, // 防云通道默认超时过短把"其实在出图"的请求掐断
      })
      .then((res) => new Promise((resolve, reject) => settle(resolve, reject, res)));
  }

  // 回滚路径：HTTP 直连（仅开发者工具关“校验合法域名”时可用，不进入大陆用户验证）
  return new Promise((resolve, reject) => {
    wx.request({
      url: API_BASE + path,
      method: options.method || 'GET',
      data: options.data,
      header,
      success: (res) => settle(resolve, reject, res),
      fail: reject,
    });
  });
}

module.exports = { request, lastWriteAt };
