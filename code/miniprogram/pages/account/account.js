// 账号与隐私 · 删除内容 / 撤回 / 账号注销通道（合规 · PIPL 删除权与撤回同意）。
const api = require('../../utils/api');
const store = require('../../utils/store');

Page({
  data: { safeTop: 20 },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
  },

  onMyPosts() { wx.navigateTo({ url: '/pages/feed/feed?mine=1' }); },
  onOpenPolicy() { wx.navigateTo({ url: '/pages/policy/policy' }); },
  onOpenPrivacy() {
    if (wx.openPrivacyContract) {
      wx.openPrivacyContract({ fail: () => wx.showToast({ title: '稍等一下再打开看看～', icon: 'none' }) });
    } else {
      wx.showToast({ title: '请在最新版微信查看', icon: 'none' });
    }
  },

  // 账号注销：不可逆 → 二次确认（第二次要求手动确认），成功后清本地 + 回首页。
  onDeleteAccount() {
    wx.showModal({
      title: '注销账号',
      content: '注销后，你的宠物、公开动态、关注 / 收藏等数据将被永久删除，且不可恢复。确定继续吗？',
      confirmText: '继续注销',
      confirmColor: '#e8547a',
      success: (r) => { if (r.confirm) this.confirmDelete(); },
    });
  },
  confirmDelete() {
    wx.showModal({
      title: '再次确认',
      content: '这是最后一步。确认要永久注销账号并删除全部数据吗？',
      confirmText: '确认注销',
      confirmColor: '#e8547a',
      success: (r) => {
        if (!r.confirm) return;
        wx.showLoading({ title: '注销中…', mask: true });
        api.deleteAccount().then(() => {
          wx.hideLoading();
          try { store.logout(); } catch (e) {}
          try { wx.clearStorageSync(); } catch (e) {}
          wx.showModal({
            title: '已注销', content: '你的账号与数据已删除。感谢曾经的陪伴。', showCancel: false, confirmText: '好的',
            success: () => wx.reLaunch({ url: '/pages/home/home' }),
          });
        }).catch(() => {
          wx.hideLoading();
          wx.showToast({ title: '注销失败，稍后再试', icon: 'none' });
        });
      },
    });
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }); },
});
