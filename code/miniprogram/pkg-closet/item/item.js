// 一件衣服。?g=g1..g4；扫吊牌进来带 from=scan（顶上说一句「扫到了这件的吊牌」，只在演示版）。
// 〔2026-10-14〕正式版也能进（不再 guard）：只有「我想要」；演示版照旧能扫吊牌、穿上同款。两种样子见 ../../utils/clothing.js 抬头。
const demo = require('../demo');
const clothing = require('../../utils/clothing');

Page({
  data: { safeTop: 20, demo: false, g: demo.GARMENTS[0], wearers: [], fromScan: false, wanted: false },
  onLoad(q) {
    q = q || {};
    const g = demo.garment(q.g) || demo.GARMENTS[0];
    const on = demo.demoOn();
    this.setData({ safeTop: demo.safeTop(), demo: on, g, wearers: demo.wearersFor(g.id), fromScan: on && q.from === 'scan', wanted: clothing.isWanted(g.id) });
    this._from = q.from || '';
  },
  onShow() {
    if (this.data.demo) return;
    // 后台查得到就以后台为准（别的手机上点过的也算）
    clothing.syncWanted().then((m) => this.setData({ wanted: !!(m && m[this.data.g.id]) }));
  },
  onBack() { demo.back(); },
  onWant() {
    if (this.data.wanted) return;
    clothing.want(this.data.g.id, this._from === 'shop' ? 'shop_item' : 'item');
    this.setData({ wanted: true });
    wx.showToast({ title: '记下了', icon: 'none' });
  },
  onWear() { if (this.data.demo) wx.navigateTo({ url: '/pkg-closet/wear/wear?g=' + this.data.g.id }); },
  onScan() { if (this.data.demo) demo.scanTag(); },
});
