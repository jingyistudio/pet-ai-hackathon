// 附近的毛孩子（独立页·深链兜底）。发现逻辑全在 pkg-social/components/nearby-panel，本页只提供顶栏 + 滚动容器 + 分享。
//   主路径走社交页「附近」栏(方案A 三分栏)；本页保留供分享深链/旧入口直达。
const { track } = require('../../utils/track');
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags');

Page({
  // 圈子门已撤（2026-08-06 提审前体检，理由见 nearby.wxml）：本页只剩顶栏+滚动容器+分享。
  data: { safeTop: 20, socialUiEnabled: SOCIAL_UI_ENABLED },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    //   旧链接 / 旧入口进来的直接回首页——别显示「即将开放」：那是替一个已经决定不做的东西许诺。
    if (SOCIAL_UI_ENABLED && require('../../utils/social-slim').slimOn()) { wx.redirectTo({ url: '/pages/home/home', fail: () => wx.reLaunch({ url: '/pages/home/home' }) }); }
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pkg-social/social/social' }) }); },

  // 专属分享卡（全局兜底不覆盖）：招呼朋友来附近一起玩。
  onShareAppMessage() {
    track('share_to_chat', { source: 'nearby' });
    return { title: '来看看附近有哪些萌宠小伙伴～', path: '/pages/home/home?from=nearby-share' };
  },
});
