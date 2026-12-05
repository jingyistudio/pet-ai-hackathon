// 支付结果 sc-pay-result
//
// 2026-10-18 小程序内完整购物流程：全款实物单的收货地址已经在结算页选好、存好了，这一页不再让用户“加客服微信发地址”。
//   主行动＝查看订单（物流、确认收货都在订单里）；客服＝微信原生客服（<button open-type="contact">，带订单消息卡片）。
//   预约金老单（商品已下架）还保留一句“联系客服确认款式”。

const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

Page({
  data: {
    safeTop: 20,
    ok: true,
    isDeposit: false,
    orderNo: '',
    paidYuan: '',
    balanceYuan: '',
  },

  onLoad(query) {
    query = query || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({
      safeTop: top,
      ok: query.status !== 'fail',
      isDeposit: query.deposit === '1',
      orderNo: query.orderNo || '',
      paidYuan: query.amount || '',
      balanceYuan: query.balance || '',
    });
  },

  // 直接进这一单的详情（看物流、确认收货都在那里）；没有订单号就回订单列表
  onOrder() {
    const no = this.data.orderNo;
    if (!no) { this.onOrders(); return; }
    wx.redirectTo({ url: '/pkg-shop/order-detail/order-detail?no=' + encodeURIComponent(no), fail: () => this.onOrders() });
  },
  onOrders() { wx.redirectTo({ url: '/pages/my-orders/my-orders' }); },
  onShop() { tabNav.goTab('shop'); }, // 商店是底栏标签页（2026-10-20）：switchTab，别的标签页留着（reLaunch 会全清掉、下次切每格又要等）
});
