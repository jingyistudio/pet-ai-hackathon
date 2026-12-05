// 广场 · 独立页（深链 / 我的动态）。列表逻辑收进 feed-panel 组件（社交页「广场」栏复用同一组件）。
const { track } = require('../../utils/track');
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags');

Page({
  data: {
    safeTop: 20,
    socialUiEnabled: SOCIAL_UI_ENABLED,
    mode: 'recommend', // recommend(广场) | follow(关注动态) | mine(我的动态)
    // 🔴 圈子门已撤（2026-08-06 提审前体检，理由见 feed.wxml 同日注释）：广场对所有人开放，
    //   circleMember/hasFollows 等判定字段与 _syncAccess/_checkFollows 一并移除——它们此前
    //   只服务于「圈外拦门/强制切关注动态」的渲染与交互，门一撤就全成死代码。
  },

  onLoad(options) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    if (!SOCIAL_UI_ENABLED) { this.setData({ safeTop: top }); return; }
    // 社交减法（后台 SOCIAL_SLIM，utils/social-slim.js）开着：不要广场——广场 / 关注动态的旧链接回首页；
    //   「我发布的动态」(mine=1，设置→账号与隐私进来) 留着：那是删除 / 撤回自己公开内容的合规通道，只是不能再切去广场。
    const mine = !!(options && options.mine);
    this._slim = require('../../utils/social-slim').slimOn();
    if (this._slim && !mine) { wx.redirectTo({ url: '/pages/home/home', fail: () => wx.reLaunch({ url: '/pages/home/home' }) }); return; }
    this.setData({ safeTop: top, mode: mine ? 'mine' : 'recommend' });
  },

  onSwitchTab(e) {
    const t = e.currentTarget.dataset.t;
    if (t === this.data.mode) return;
    this.setData({ mode: t }); // feed-panel 监听 mode 变化自动重载
  },
  onToggleMode() {
    if (this._slim) { this.onBack(); return; } // 社交减法开着：右上「返回」就是返回，不切去广场
    this.setData({ mode: this.data.mode === 'mine' ? 'recommend' : 'mine' });
  },

  onReachBottom() {
    const fp = this.selectComponent('#fp');
    if (fp) fp.loadMore();
  },
  onPullDownRefresh() {
    const fp = this.selectComponent('#fp');
    if (fp) fp.reload();
    wx.stopPullDownRefresh();
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: this._slim ? '/pages/home/home' : '/pkg-social/social/social' }) }); },

  // 「关注动态」为空时的「认识三位官方伙伴」（2026-09-19 · contract-4）：去社交页的「名片夹」栏（tab=official
  //   在社交页 onLoad 里就是落到名片夹，三位官方伙伴在那儿）。
  //   用 navigateTo 留着广场这一页，返回还回得来；栈满 10 层 navigateTo 会失败 → 退回 reLaunch（底栏进社交页也是这么进的）。
  onMeetPartners() {
    const url = '/pkg-social/social/social?tab=official&from=feed';
    wx.navigateTo({ url, fail: () => wx.reLaunch({ url }) });
  },

  // 分享某条动态（数据来自 feed-panel 内 share 按钮的 dataset）→ 分享该宠物的公开主页
  onShareAppMessage(e) {
    const d = (e && e.target && e.target.dataset) || {};
    track('share_to_chat', { source: 'feed' });
    if (d.petid) {
      return { title: d.title || '来看看这位宝贝的日常～', path: '/pages/visitor/visitor?petId=' + d.petid + '&from=feed', imageUrl: d.img || '' };
    }
    return { title: '宠小传 · 广场，来看看大家的日常', path: '/pages/feed/feed?from=share', imageUrl: '' };
  },
});
