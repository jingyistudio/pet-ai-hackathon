// 已退休的独立「名片夹」页（零入口孤儿页 · 2026-07-19 清账）。
//   名单已并进 pages/social 的名片夹栏——那边有 canonicalId 去重、跨组去重、分组与唯一主 CTA；
//   这里那套是旧设计的另一份实现，两套并存只会让下一个人改错地方。
// 本页只剩一件事：兜住历史深链 / 分享卡，进来立刻换到社交页名片夹，不渲染任何内容。
// ⚠️ 别从 app.json 的 pages 里摘掉——摘了这条重定向就永远执行不到，老链接会撞微信的「页面不存在」。
const TARGET = '/pkg-social/social/social?tab=cardcase';

Page({
  onLoad() {
    wx.redirectTo({ url: TARGET, fail: () => wx.reLaunch({ url: TARGET }) });
  },
});
