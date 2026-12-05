// 收货地址 sc-address · 编辑一份收货地址（收货人 / 手机 / 详细地址）
// 中等方案：单条地址本地记住；「我的」和结算页都进这页编辑，存完返回。
const store = require('../../utils/store');

Page({
  data: { safeTop: 20, name: '', phone: '', detail: '', fromCheckout: false },

  onLoad(q) {
    q = q || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const a = store.getAddress() || {};
    this.setData({ safeTop: top, name: a.name || '', phone: a.phone || '', detail: a.detail || '', fromCheckout: q.from === 'checkout' });
  },

  onName(e) { this.setData({ name: e.detail.value }); },
  onPhone(e) { this.setData({ phone: e.detail.value }); },
  onDetail(e) { this.setData({ detail: e.detail.value }); },

  onSave() {
    const name = (this.data.name || '').trim();
    const phone = (this.data.phone || '').trim();
    const detail = (this.data.detail || '').trim();
    if (!name) { wx.showToast({ title: '填一下收货人', icon: 'none' }); return; }
    if ((phone.replace(/\D/g, '')).length < 7) { wx.showToast({ title: '手机号看起来不太对', icon: 'none' }); return; }
    if (!detail) { wx.showToast({ title: '填一下详细地址', icon: 'none' }); return; }
    store.setAddress({ name: name, phone: phone, detail: detail });
    wx.showToast({ title: '已保存', icon: 'success' });
    setTimeout(() => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }), 450);
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }); },
});
