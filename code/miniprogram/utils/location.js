/**
 * utils/location.js · 单次【模糊】定位 + 本机粗化（阶段3「附近」用）。
 * 流程：微信隐私授权(requirePrivacyAuthorize) → wx.getFuzzyLocation({type:'wgs84'}) → 本机编码成 geohash5 →
 *   只返回 { ok, geohash }。🔒 精确经纬度只在本机停留、编码后即弃，绝不返回/上报/落库(隐私红线①)。
 * ⚠️ 改用 getFuzzyLocation（微信驳回了 getLocation 精确位置）：附近推荐只需模糊位置，getFuzzyLocation
 *   给的本就是「模糊到街道/城市级」的坐标，我们再叠加 geohash5(≈5km 网格)二次粗化，双重保护、更合规。
 * 🔒 只做【单次】定位(getFuzzyLocation)，绝不用 startLocationUpdateBackground(后台/连续) —— 无后台定位红线④。
 *
 * ⚠️ 依赖：mp 后台需先申请开通「wx.getFuzzyLocation 接口」。未开通时会 fail →
 *   本函数返回 { ok:false, reason }，页面据此温和降级(手选城市 / 不推荐附近)，绝不崩、绝不卡。
 *
 * 手选城市兜底：用户拒授权 / 接口没开通时，从 CITIES 里手选一个城市 → 用其代表 geohash 参与「同城」匹配。
 */
var geohash = require('./geohash');

// 常见城市代表 geohash5（离线预算，见 utils/geohash 同套算法）。手选城市兜底用；只到城市级、非精确点。
var CITIES = [
  { name: '北京', geohash: 'wx4g0' },
  { name: '上海', geohash: 'wtw3s' },
  { name: '广州', geohash: 'ws0e9' },
  { name: '深圳', geohash: 'ws105' },
  { name: '成都', geohash: 'wm6jb' },
  { name: '杭州', geohash: 'wtmkn' },
  { name: '武汉', geohash: 'wt3q1' },
  { name: '西安', geohash: 'wqj7q' },
  { name: '南京', geohash: 'wtsqr' },
  { name: '重庆', geohash: 'wm7b0' },
  { name: '天津', geohash: 'wwgry' },
  { name: '苏州', geohash: 'wttdp' },
  { name: '长沙', geohash: 'wt029' },
  { name: '郑州', geohash: 'ww0v9' },
  { name: '青岛', geohash: 'wwmt5' },
];

// 微信隐私授权(__usePrivacyCheck__ 开了才需)：确保用户已同意隐私协议，再调需授权接口。失败也放行(旧库/未开)。
function ensurePrivacy() {
  return new Promise(function (resolve) {
    if (typeof wx.requirePrivacyAuthorize !== 'function') return resolve();
    wx.requirePrivacyAuthorize({ complete: function () { resolve(); } });
  });
}

// 单次【模糊】定位并本机粗化。resolve { ok:true, geohash } 或 { ok:false, reason:'denied'|'unavailable'|'error' }。
function acquireCoarseLocation() {
  return ensurePrivacy().then(function () {
    return new Promise(function (resolve) {
      wx.getFuzzyLocation({
        type: 'wgs84', // 模糊定位；只单次取，不连续、不后台。5km 网格下 wgs84/gcj02 偏差可忽略
        success: function (r) {
          var gh = geohash.encodeGeohash(r.latitude, r.longitude, geohash.PRECISION);
          // 坐标 r.latitude/longitude 到此为止：只用于本机编码成粗网格，不外传。
          if (gh) resolve({ ok: true, geohash: gh });
          else resolve({ ok: false, reason: 'error' });
        },
        fail: function (err) {
          var msg = (err && err.errMsg) || '';
          // 用户拒授权 vs 接口没开通/系统定位不可用 → 分开，页面文案不同
          if (msg.indexOf('auth deny') >= 0 || msg.indexOf('authorize') >= 0 || msg.indexOf('deny') >= 0) {
            resolve({ ok: false, reason: 'denied' });
          } else {
            resolve({ ok: false, reason: 'unavailable' }); // 多为 mp 后台未开通「getFuzzyLocation 接口」
          }
        },
      });
    });
  });
}

module.exports = { acquireCoarseLocation: acquireCoarseLocation, CITIES: CITIES };
