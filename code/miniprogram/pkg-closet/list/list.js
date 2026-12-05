// 给 TA 穿上同款 · 4 件：点一件进详情。正式版只看、去详情点「我想要」；演示版照旧「扫吊牌上的码」认演示码、有衣橱。
// 数据和规矩见 ../demo.js、../../utils/clothing.js 抬头。
const demo = require('../demo');
const clothing = require('../../utils/clothing');

Page({
  data: { safeTop: 20, demo: false, garments: demo.GARMENTS, wanted: {} },
  onLoad(q) {
    const on = demo.demoOn();
    this.setData({ safeTop: demo.safeTop(), demo: on, wanted: clothing.wantedMap() });
    // 商店那块「扫吊牌上的码」进来（只有演示版有这颗）：直接开相机
    if (on && q && q.scan === '1') setTimeout(() => demo.scanTag(), 300);
  },
  onShow() {
    if (this.data.demo) return;
    this.setData({ wanted: clothing.wantedMap() });
    clothing.syncWanted().then((m) => this.setData({ wanted: m || {} }));
  },
  onBack() { demo.back(); },
  onItem(e) { wx.navigateTo({ url: '/pkg-closet/item/item?g=' + e.currentTarget.dataset.g + '&from=list' }); },
  onScan() { if (this.data.demo) demo.scanTag(); },
  onCloset() { if (this.data.demo) wx.navigateTo({ url: '/pkg-closet/closet/closet' }); },
});
