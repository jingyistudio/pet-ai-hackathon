// 设置 sc-settings
// 从「我的 → 设置」进来。原来这些是一个从底部弹出的系统 action sheet，有两个硬伤：
//   ① 微信限死最多 6 条，多一条整个弹窗都不弹（点了没反应）；② 长得是微信的样子，和我们自己的界面割裂。
// 改成独立页面后：条数不再受限、外观统一、还能把「附近功能」的开关现状直接显在右边。
const api = require('../../utils/api');
const store = require('../../utils/store');
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags'); // 社交收起的版本里不露「附近功能」

Page({
  data: {
    safeTop: 20,
    socialUiEnabled: SOCIAL_UI_ENABLED,
    nearbyUi: true, // 社交减法（utils/social-slim.js）开着＝false：「附近功能」那一行不摆
    nearbyText: '', // 附近功能现状：进页面异步查，查不到就空着不显（不瞎猜开还是关）
    version: '',
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    let version = '';
    try {
      const acc = wx.getAccountInfoSync && wx.getAccountInfoSync();
      version = (acc && acc.miniProgram && acc.miniProgram.version) || '';
    } catch (e) {}
    this.setData({ safeTop: top, version: version });
  },
  onShow() {
    this.loadNearby(); // 从别处改过再回来也是最新的
  },

  onBack() { wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }); },

  // 附近功能现状：拉后端；拉不到就把这一格空着（宁可不显，也不显错的开关状态）。
  loadNearby() {
    api.getNearbySettings().then((s) => {
      // 社交减法开着：后台回 closed（附近整个关了）→ 这一行不摆；本机记的开关同样算（拉 /api/me 时记下的）
      if ((s && s.closed) || require('../../utils/social-slim').slimOn()) { this.setData({ nearbyUi: false }); return; }
      const on = !(s && s.enabled === false);
      this._nearbyOn = on;
      this.setData({ nearbyUi: true, nearbyText: on ? '已开启' : '已关闭' });
    }).catch(() => {
      this._nearbyOn = undefined;
      this.setData({ nearbyText: '' });
    });
  },
  // 附近功能总开关（隐私红线：可随时关）。
  onNearbySetting() {
    if (this._nearbyOn === undefined) {
      wx.showLoading({ title: '正在查看', mask: true });
      api.getNearbySettings().then((s) => {
        wx.hideLoading();
        const on = !(s && s.enabled === false);
        this._nearbyOn = on;
        this.setData({ nearbyText: on ? '已开启' : '已关闭' });
        this._askNearbyToggle(on);
      }).catch(() => {
        wx.hideLoading();
        wx.showToast({ title: '暂时查不到，稍后再试', icon: 'none' });
      });
      return;
    }
    this._askNearbyToggle(this._nearbyOn);
  },
  _askNearbyToggle(on) {
    wx.showModal({
      title: on ? '附近功能：已开启' : '附近功能：已关闭',
      content: on
        ? '附近的朋友能在「附近」里看到你家宝贝（只用大致位置，不存精确定位）。关闭后不再出现在别人的附近里，也会清掉已保存的位置。'
        : '现在你不会出现在别人的「附近」里。重新开启后，去社交页的「附近」就能看到同城的 TA 们。',
      confirmText: on ? '关闭' : '开启',
      cancelText: '先不动',
      success: (m) => {
        if (!m.confirm) return;
        api.setNearbySettings(!on).then(() => {
          this._nearbyOn = !on;
          this.setData({ nearbyText: !on ? '已开启' : '已关闭' });
          wx.showToast({ title: !on ? '附近功能已开启' : '已关闭', icon: 'none' });
        }).catch(() => wx.showToast({ title: '没弄成，稍后再试', icon: 'none' }));
      },
    });
  },

  onAccountNote() {
    wx.showModal({
      title: '宠小传 用户',
      content: '用微信身份自动登录，无需账号密码。资料默认仅自己可见，主人联系方式默认隐藏。',
      showCancel: false, confirmText: '知道了',
    });
  },
  // 输入体验码：内测码闸门挪到后端(free 档)后，这是唯一一条「不用先撞额度上限」的主动换码入口。
  onBeta() { wx.navigateTo({ url: '/pages/beta/beta' }); },
  // 帮助与反馈（原来在「我的」页最底部，那个位置被底栏「＋」压住点不动，已挪到这里）
  // 🔴 2026-08-08 改掉「弹框让用户自己去加微信」：那版用户写的话哪儿都没存，我们事实上一条也收不到，
  //   而肯为吐槽专门去加个号的人极少——想说话的那一下没接住，人就走了。现在跳 pages/feedback
  //   当场写一句就发出去（落后端 user_feedback），微信号降级成那一页里的第二条路。
  onFeedback() { wx.navigateTo({ url: '/pages/feedback/feedback' }); },
  // 「账号与隐私」= 注销账号 / 删除数据 / 撤回同意的合规页（PIPL「便捷行使删除权」，审核员按惯例在设置里找）
  onOpenAccount() { wx.navigateTo({ url: '/pages/account/account' }); },
  // 《隐私政策》= 微信公众平台已发布的「用户隐私保护指引」
  onOpenPrivacy() {
    if (typeof wx.openPrivacyContract === 'function') {
      wx.openPrivacyContract({ fail: () => wx.showToast({ title: '稍等一下再打开看看～', icon: 'none' }) });
    } else {
      wx.showToast({ title: '把微信更新到新版就能看啦～', icon: 'none' });
    }
  },
  // 《用户协议》= App 内正式页
  onOpenTerms() { wx.navigateTo({ url: '/pages/policy/policy' }); },
  // 退出登录 · 返回访客模式（清本地宠物+内测码 → 新用户首页）。
  onLogout() {
    wx.showModal({
      title: '退出登录？', content: '会清掉这台手机上存的资料和体验码，回到新用户首页（云端的记录不受影响）。',
      confirmText: '退出', cancelText: '取消',
      success: (m) => {
        if (!m.confirm) return;
        store.logout();
        wx.reLaunch({ url: '/pages/home/home' });
      },
    });
  },
});
