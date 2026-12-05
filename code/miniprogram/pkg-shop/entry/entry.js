// pkg-shop/entry/entry — 「一块身份牌，一个 TA 的家」（10-07 草图 ⑥a · 2026-10-11 写）
//   谁会来：没牌的新用户点了「建档」（pages/create 一进来问 utils/entry-gate.js blocked()），
//   或者出图时后台回「需要身份牌 / 这块牌有主人了」（pages/generating）。
//   三条路：① 我有牌，扫一扫 → 领取页（空白牌 →「给 TA 新建一个档」，草图 ⑥b）② 还没有牌 → 商店那块牌
//          ③ 有领取码 → 领取页输码（领取卡是把商家建好的档转给他，本来就不经过新建）。
//   开关（后台 ENTRY_TAG_REQUIRED_FROM）没开时谁也到不了这一页。
const { track } = require('../../utils/track');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

Page({
  data: { safeTop: 20 },

  onLoad(query) {
    query = query || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    this._from = String(query.from || '');
    track('entry_explain_view', { from: this._from });
    // 出图时才发现扫的那块牌已经有主人了：说一句，别让人以为是这页自己弹出来的
    if (query.taken === '1') wx.showToast({ title: '这块牌已经有主人了，换一块试试', icon: 'none', duration: 2600 });
  },

  onBack() { require('../../utils/home-nav').backOrHome(); },

  // 扫牌：wx.scanCode 不限相机（也能从相册选牌子的照片）。认出来的交给领取页，和用微信直接扫码进来走同一条路
  //   （pages/claim _extractToken：小程序码给 scene、方形二维码 / NFC 短链给 q＝整段网址 …/t/<牌号>、…/n/<牌号>）。
  onScan() {
    track('entry_scan_cta', { from: this._from });
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode', 'wxCode'],
      success: (r) => {
        const url = this._claimUrl(r);
        if (!url) { wx.showToast({ title: '没认出这块牌，换个角度再扫一次', icon: 'none' }); return; }
        wx.navigateTo({ url });
      },
      // 取消扫码不说话；真失败（没给相机权限之类）微信自己会提示
    });
  },
  _claimUrl(r) {
    const path = String((r && r.path) || '');
    if (/^\/?pages\/claim\/claim/.test(path)) return '/' + path.replace(/^\//, '');
    const res = String((r && r.result) || '');
    if (/\/[nt]\/[^/?#\s]+/.test(res)) return '/pages/claim/claim?q=' + encodeURIComponent(res);
    return '';
  },

  // 还没有牌 → 商店那块牌（和「会动按绑定解锁」那颗「还没有身份牌？去看看」同一个落点：pages/pet goShopTag）
  onShop() {
    track('entry_shop_cta', { from: this._from });
    tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）
  },

  // 有领取码 → 领取页不带牌号＝直接输码那一屏
  onClaimCode() { wx.navigateTo({ url: '/pages/claim/claim' }); },
});
