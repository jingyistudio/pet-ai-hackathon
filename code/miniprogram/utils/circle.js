// utils/circle.js — 邀请制门前端小工具：判"我是不是 member"（被邀请过 or 兑过码 or 已有宠物，后端 /api/circle 单一出处）。
//   ① checkCircle：圈子层各页(social/feed/nearby/visitor)原有判定，照旧共用。
//   ② guardGate：全封闭大门(EXEC_BRIEF_INVITE_ONLY_GATE_2026-07-08)——仅当 /api/config inviteOnly=true 时拦，
//      非 member 一律 reLaunch 到 pages/gate 引导页。接在冷启动落点(home/pet onShow)与深链门后页(product 等 onLoad)。
//   本地缓存 mm_circle_member（后端判过 true / visitor 接受邀请 / 兑码成功时写入）让老用户秒放行；后台仍重验校正。
//   ⚠️ 全封闭下"不误伤"比"严防"更要紧：开关状态未知/网络失败 → 一律当门没合（默认放行），绝不把老用户锁在门外。
//   🔴 与 lib/quota.js 生成额度完全无关：进得来 ≠ 生成更多。
const api = require('./api');

const KEY = 'mm_circle_member';
const CONF_KEY = 'mm_invite_only'; // /api/config inviteOnly 的本地影子（下次冷启动网络没回来前先用它）

function cachedMember() {
  try { return wx.getStorageSync(KEY) === true; } catch (e) { return false; }
}
function setCachedMember(v) {
  try { wx.setStorageSync(KEY, v === true); } catch (e) {}
}
// onChange(member:boolean) 可能回调 1~2 次：有缓存 true 先秒回一次，后端结果回来再校正。
//   无缓存时后端结果【必回调】（含圈外 false——页面靠它把"判定中"翻成引导页，绝不能吞掉）。
function checkCircle(onChange) {
  const cached = cachedMember();
  if (cached) onChange(true);
  api.getCircleStatus().then((st) => {
    const member = !!(st && st.member);
    setCachedMember(member);
    if (!cached || !member) onChange(member); // 无缓存→必回调；有缓存但被降级→回调 false 校正
  }).catch(() => {
    if (!cached) onChange(false);
  });
}

// ── 全封闭大门 ──────────────────────────────────────────────────────────────

// 拉 /api/config 的 inviteOnly（整个启动周期只真拉一次，结果落本地影子）。
//   拉失败 → 用上次影子；从没存过 → false（门不露面 = 防呆默认，绝不因网络错把人挡外面）。
let confPromise = null;
function fetchInviteOnly() {
  if (confPromise) return confPromise;
  confPromise = api.request('/api/config').then((c) => {
    const on = !!(c && c.inviteOnly);
    try { wx.setStorageSync(CONF_KEY, on); } catch (e) {}
    return on;
  }).catch(() => {
    confPromise = null; // 失败别缓存承诺，下个页面再试
    try { return wx.getStorageSync(CONF_KEY) === true; } catch (e) { return false; }
  });
  return confPromise;
}

// 弹去引导页（已在 gate 页就不再弹，防循环）。
function toGate(source) {
  try {
    const pages = getCurrentPages();
    const cur = pages[pages.length - 1];
    if (cur && cur.route && cur.route.indexOf('pages/gate/gate') >= 0) return;
  } catch (e) {}
  wx.reLaunch({ url: '/pages/gate/gate?from=' + encodeURIComponent(source || '') });
}

// 大门守卫：门后页在 onShow/onLoad 调一次 guardGate('home'/'pet'/'product'…)。
//   inviteOnly 关(默认) → 什么都不做；开 → 非 member reLaunch 到 gate 引导页。
//   member 有缓存的老用户秒放行，后台校正本次启动只跑一次（省请求；被后端降级仍会被请出去）。
//   白名单页（visitor / gate / care 照护卡）永远别调这个函数。
//   ⚠️ beta 兑码页【不是】白名单：方案A 下码是"门内福利"，beta.js 故意调 guardGate，别照这行注释去删它。
let revalidatedOnce = false;
function guardGate(source) {
  const run = () => {
    if (cachedMember() && revalidatedOnce) return; // 缓存放行 + 本次启动已校正过 → 零开销
    if (cachedMember()) revalidatedOnce = true;
    checkCircle((member) => { if (!member) toGate(source); });
  };
  let cachedOn = false;
  try { cachedOn = wx.getStorageSync(CONF_KEY) === true; } catch (e) {}
  if (cachedOn) { run(); fetchInviteOnly(); return; } // 上次确认过门是合的：立刻判，config 后台刷新影子
  fetchInviteOnly().then((on) => { if (on) run(); });
}

// 启动预热（app.js onLaunch 兜底）：只拉开关 + 成员判定、把结果写本地缓存，【不做任何拦截】——
//   深链落 visitor（白名单）时绝不能被启动兜底弹走，拦截只发生在各门后页自己的 guardGate。
function prefetchGate() {
  fetchInviteOnly().then((on) => { if (on) checkCircle(function () {}); }).catch(() => {});
}

module.exports = { checkCircle, cachedMember, setCachedMember, guardGate, prefetchGate };
