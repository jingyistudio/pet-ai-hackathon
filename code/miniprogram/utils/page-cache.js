//   和日常那份（pages/daily mm_daily_cache_v1）同一个办法：上一次拉回来、摆好的那几块存在本机，
//   下次一进来先摆，后台悄悄刷新，回来只换有变化的块。
//   · 按账号存（mm_user_id），换了账号不认；没有账号号就不存不读。
//   · 只存「摆出来的样子」，不存 openid、手机号这类东西。
//   · fresh(at, ms)：拉过的时间没超过 ms、之后也没发过「写」（request.js lastWriteAt）→ 回来不用重拉。
const { lastWriteAt } = require('./request');

const PREFIX = 'mm_pc_';

function uid() {
  try { return String(wx.getStorageSync('mm_user_id') || ''); } catch (e) { return ''; }
}

function read(key) {
  const u = uid();
  if (!u) return null;
  try {
    const c = wx.getStorageSync(PREFIX + key);
    if (c && c.uid === u && c.v && typeof c.v === 'object') return { at: Number(c.at) || 0, v: c.v };
  } catch (e) {}
  return null;
}

function write(key, v) {
  const u = uid();
  if (!u || !v) return;
  try { wx.setStorageSync(PREFIX + key, { uid: u, at: Date.now(), v }); } catch (e) {}
}

function drop(key) {
  try { wx.removeStorageSync(PREFIX + key); } catch (e) {}
}

function fresh(at, ms) {
  return !!at && Date.now() - at < ms && at >= lastWriteAt();
}

// 只把真变了的几块交给 setData（同样的值再 set 一遍，列表会整块重排一下，看着像「闪」）。
function changed(page, next) {
  const out = {};
  Object.keys(next || {}).forEach((k) => {
    if (JSON.stringify(page.data[k]) !== JSON.stringify(next[k])) out[k] = next[k];
  });
  return out;
}

module.exports = { read, write, drop, fresh, changed, PREFIX };
