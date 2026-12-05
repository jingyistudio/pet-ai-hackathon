// 购物车 sc-cart · 本地 store 驱动（增删改规格/数量持久化；云托管后由 /api/cart 替换）
const store = require('../../utils/store');
const { productImg } = require('../../utils/products');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

Page({
  data: {
    safeTop: 20,
    items: [],
    totalYuan: '0',
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
  },

  onShow() { this.refresh(); },

  refresh() {
    const petId = ((store.getMyPet && store.getMyPet()) || {}).id || '';
    const items = store.getCart().map((it) => Object.assign({}, it, {
      priceYuan: it.priceYuan || String(it.priceFen / 100),
      img: productImg(it.id, petId) || it.img,   // 生成过该周边 → 购物车也显示我的版本
    }));
    this.setData({ items });
    this.recalc();
  },
  recalc() {
    this.setData({ totalYuan: String(store.cartTotalFen() / 100) });
  },
  onQty(e) {
    const { i, d } = e.currentTarget.dataset;
    store.setQty(Number(i), Number(d));
    this.refresh();
  },
  onRemove(e) {
    store.removeAt(Number(e.currentTarget.dataset.i));
    this.refresh();
  },
  onCheckout() { wx.navigateTo({ url: '/pages/order/order?from=cart' }); },
  onShop() { tabNav.goTab('shop'); }, // 商店是底栏标签页（2026-10-20）：switchTab，别的标签页留着（reLaunch 会全清掉、下次切每格又要等）
});
