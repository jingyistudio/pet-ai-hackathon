// 「最近的问候」有没有新的 —— 一份 60 秒缓存，全 App 共用（2026-10-11 从 components/tabbar 抽出来）。
//
//   于是这套「先看缓存、没有再慢半拍问一次后端」挪到这里，铃铛和好友页顶部那条问候条读写同一份。
//   缓存形状：app.globalData.mmInboxUnread = { n, capped, text, faces, at }（好友页 pkg-social/social 写的是同一份）。
// 🔴 规矩（问候页 inbox.js 抬头规矩③，07-19 定）：只说「有人来过」，永远是品牌淡紫小圆点，不做红色、不显示数字。
// 🔴 社交没开（build-flags SOCIAL_UI_ENABLED=false）整条链路不启动：提审包里冒出一颗「有消息」的点＝没申报类目却提供社交服务。
const api = require('./api');
const { SOCIAL_UI_ENABLED } = require('./build-flags');

const TTL = 60000;
function bag() { try { const app = getApp(); return (app && app.globalData) || null; } catch (e) { return null; } }
function read() {
  const g = bag();
  const c = g && g.mmInboxUnread;
  return (c && Date.now() - (c.at || 0) < TTL) ? c : null;
}
function write(v) { const g = bag(); if (g) g.mmInboxUnread = Object.assign({ at: Date.now() }, v || {}); }
// 宿主页正在问同一个数（好友页顶部的问候条）→ 别跟着再问一遍。旗子存的是时刻，8 秒后自动作废。
function busy() { const g = bag(); const t = (g && g.mmInboxUnreadBusy) || 0; return Date.now() - t < 8000; }

// 拿「有没有新的问候」：先看缓存，没有就慢半拍问一次后端。cb(n) 只会被调一次；问不到当 0（不亮点、不打扰）。
//   返回一个取消函数（页面卸载时调，别在死页面上 setData）。
function arm(cb) {
  if (!SOCIAL_UI_ENABLED) return function () {};
  let dead = false;
  let t = null;
  let waits = 0;
  const done = (n) => { if (!dead) cb(Math.max(0, Number(n || 0))); };
  const hit = read();
  if (hit) { done(hit.n); return function () { dead = true; }; }
  const tick = () => {
    if (dead) return;
    const again = read();
    if (again) { done(again.n); return; }
    if (busy() && waits < 4) { waits += 1; t = setTimeout(tick, 700); return; }
    api.getInboxUnread().then((r) => {
      const n = Math.max(0, Number((r && r.n) || 0));
      write({ n: n, capped: !!(r && r.capped) });
      done(n);
    }).catch(() => { write({ n: 0, capped: false }); done(0); });
  };
  // 慢半拍：让页面自己那一轮请求先走（首页先拉宠物、好友页先拉问候条），大多数时候这里不用再发一次。
  t = setTimeout(tick, 700);
  return function () { dead = true; clearTimeout(t); };
}

// 点开问候页那一刻就把点收起来（问候页自己会把已读推给后端）。
function markSeen() { write({ n: 0, capped: false }); }

module.exports = { arm, read, write, markSeen, enabled: SOCIAL_UI_ENABLED };
