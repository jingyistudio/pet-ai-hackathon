// utils/entry-gate.js — 「身份牌＝入场券」前端那一半（2026-10-11 · E7 跟进 ④ · 10-07 草图 ⑥a）
//
// 🔴 真闸在后台 lib/entry-ticket.js（建宠物接口 + 出图「新宠物第一张」），这里只管「别让没牌的人走到最后一步才被拦」：
//   ① /api/me 回 canCreatePet → utils/api.js getMe 顺手记进本机 mm_can_create_pet（1 / 0）
//   ② 建档页一进来问 blocked()：记着「不能建」、手里又没有一小时内扫到的空白牌 → 换成说明页
//   ③ 出图回包说「需要身份牌」/「这块牌有主人了」→ 也去说明页（本机记的是旧的、或从没拉过 /api/me 也兜得住）
// 开关（后台 ENTRY_TAG_REQUIRED_FROM）没开时 canCreatePet 永远是 true → 这里一次都不拦，和以前一模一样。
// 一小时内扫到的空白牌（pages/claim onCreate 记的 mm_pending_tag）＝凭据，带着它照常进建档（草图 ⑥b）。
const KEY = 'mm_can_create_pet';
const PAGE = '/pkg-shop/entry/entry';
const PENDING_MS = 3600 * 1000; // 和 pages/candidate 带 entryTagId 那一段同一个时限

function pendingTag() {
  let p = null;
  try { p = wx.getStorageSync('mm_pending_tag'); } catch (e) {}
  return (p && p.tag && Date.now() - (p.at || 0) < PENDING_MS) ? String(p.tag) : '';
}

function remember(can) {
  if (typeof can !== 'boolean') return; // 老后台不带这个字段 → 不动（按能建算）
  try { wx.setStorageSync(KEY, can ? 1 : 0); } catch (e) {}
}

// 本机记过没有（拉过一次 /api/me 就有）：新人头一回打开时是 false，建档页拿它决定要不要先问一次（首页 F ⑩）
function known() {
  let v;
  try { v = wx.getStorageSync(KEY); } catch (e) {}
  return v === 0 || v === 1;
}

// 入场券开关开着没有（就本机所知）：/api/me 说过「不能不带牌新建」＝开着。只拿来决定「一块牌，一个家」那类字出不出现；
//   手里有没有空白牌不影响（那是 blocked() 管的事）。从没拉过 /api/me → 当没开（照旧的字）。
function ticketOn() {
  let v;
  try { v = wx.getStorageSync(KEY); } catch (e) {}
  return v === 0;
}

function blocked() {
  let v;
  try { v = wx.getStorageSync(KEY); } catch (e) {}
  return v === 0 && !pendingTag();
}

module.exports = { PAGE, pendingTag, remember, blocked, known, ticketOn };
