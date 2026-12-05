//
// 开关在后台（SOCIAL_SLIM，lib/social.js socialSlimOn），前端读不到 → /api/me 和访客页公开接口各带一个 socialSlim，
//   utils/api.js 收到就记进本机 mm_social_slim（1 / 0）。开着时藏：广场 / 附近 / 名片夹页、关注（按钮、粉丝数、名单里的关注）、
//   「公开到广场」、「我的动态」。不删代码不删数据，开关一关全回来。
// ⚠️ 别拿 SOCIAL_UI_ENABLED 顶替：那个一关，问候页整页没了（扫牌 / 照护卡 / 家人打卡提醒一起没），见 inbox.js。
// 关注按钮本身后台也不给了（canFollow / canFollowBack=false、POST 关注 403），这里管的是其余那些入口。
const KEY = 'mm_social_slim';

function remember(v) {
  if (typeof v !== 'boolean') return; // 老后台不带这个字段 → 不动（按没开算）
  try { wx.setStorageSync(KEY, v ? 1 : 0); } catch (e) {}
}

function slimOn() {
  try { return wx.getStorageSync(KEY) === 1; } catch (e) { return false; }
}

module.exports = { remember, slimOn };
