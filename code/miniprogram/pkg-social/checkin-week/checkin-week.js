// pkg-social/checkin-week — 最近 7 天谁做了什么（G1 · 2026-10-12 · 草图 drafts/2026-10-12-checkin-G1 第④屏）
//
// 从哪进：首页打卡「明细 ›」半屏最底下那行；资料页「要按时做的」→「每天的（打卡）」那行。家人也能进。
// 看什么：按天往下排（今天在最上），每天每件写「喂饭 2 次」，后面跟谁、几点。
// 🔴 只列事实：不算连续天数、不打分、不排谁做得多（「别把产品做成打卡」）。
// 数据：GET /api/pet/checkin?petId=&view=week（lib/pet-checkins.js weekBoard）；只有主人和家人拿得到，别人一律 404。
// 放在 pkg-social 分包：主包只剩约 30KB（2026-10-12）。
const api = require('../../utils/api');
const ckView = require('../../utils/checkin-view');

Page({
  data: { safeTop: 20, name: '', days: [], state: 'loading' }, // state: loading | ok | gone | fail

  onLoad(q) {
    q = q || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this._petId = String(q.petId || '');
    this.setData({ safeTop: top, name: decodeURIComponent(q.name || '') });
    this.load();
  },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  load() {
    if (!this._petId) { this.setData({ state: 'gone' }); return Promise.resolve(); }
    return api.request('/api/pet/checkin?petId=' + encodeURIComponent(this._petId) + '&view=week').then((r) => {
      this.setData({ days: ckView.weekRows(r), state: 'ok' });
    }).catch((e) => {
      this.setData({ state: e && (e.statusCode === 404 || e.status === 404) ? 'gone' : 'fail' });
    });
  },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }); },
});
