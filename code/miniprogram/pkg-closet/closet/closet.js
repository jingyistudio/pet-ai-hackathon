// 衣橱（演示版）：从结果页、商店那块、衣服列表都能进。数据只存在这台手机里（../demo.js closetList）。
const demo = require('../demo');

Page({
  data: { safeTop: 20, groups: [], big: '' },
  onLoad() {
    if (!demo.guard()) return;
    this.setData({ safeTop: demo.safeTop() });
  },
  onShow() { this._build(); },
  _build() {
    const by = {};
    const order = [];
    demo.closetList().forEach((x) => {
      if (!by[x.name]) { by[x.name] = []; order.push(x.name); }
      const g = demo.garment(x.g);
      by[x.name].push({ id: x.id, img: demo.wornImg(x.key, x.g), gName: g ? g.name : '' });
    });
    this.setData({ groups: order.map((name) => ({ name, items: by[name] })) });
  },
  onBack() { demo.back(); },
  onView(e) {
    const id = e.currentTarget.dataset.id;
    for (const grp of this.data.groups) {
      const it = grp.items.find((x) => x.id === id);
      if (it) { this.setData({ big: it.img }); return; }
    }
  },
  onClose() { this.setData({ big: '' }); },
  onRemove(e) {
    demo.closetRemove(e.currentTarget.dataset.id);
    this._build();
    wx.showToast({ title: '拿出来了', icon: 'none' });
  },
  onShop() { wx.navigateTo({ url: '/pkg-closet/list/list' }); },
});
