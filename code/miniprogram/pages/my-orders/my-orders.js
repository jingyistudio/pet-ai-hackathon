// 这里的 store.getOrders() 仅作离线/接口失败时的秒显兜底，正常情况下会被后端数据覆盖）。
const api = require('../../utils/api');
const store = require('../../utils/store');
const { mapOrder } = require('../../utils/order-status');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

// 状态筛选分组由 utils/order-status.js 的 filterGroup 给出（2026-09-14）：
//   待付款 / 待收货(待发货+已发货) / 售后(在申请取消·退款、退款中、已退款) / 已完成(已送达、已取消)。
//   原来「退款中」被分进「已完成」——钱还没到账就说完成了。

// 后端的拒绝理由是写给用户看的中文 → 原样给；英文 / 状态码就换成温柔的兜底（同 order-detail.js）。
function userMsg(e, fallback) {
  const m = (e && e.message) || '';
  return /[一-龥]/.test(m) ? m : fallback;
}

Page({
  data: {
    safeTop: 20,
    orders: [], // 全量（真值）
    viewOrders: [], // 当前筛选后用于渲染
    filter: 'all',
    filters: [
      { key: 'all', label: '全部' },
      { key: 'pending', label: '待付款' },
      { key: 'receiving', label: '待收货' },
      { key: 'aftersale', label: '售后' },
      { key: 'done', label: '已完成' },
    ],
    loading: true, // 首屏先显骨架，避免加载前闪一下空态（有缓存/返回时 loading&&!orders.length 守卫不会盖住列表）
    loadError: false,
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
  },

  onShow() {
    // 秒显：本地缓存兜底（正常流程本地已无新订单写入，通常为空，后端拉回来即覆盖）
    try { this.setData({ orders: store.getOrders() }); this._applyFilter(); } catch (e) {}
    this.loadOrders();
  },

  async loadOrders() {
    if (this._loading) return;
    this._loading = true;
    this.setData({ loading: true, loadError: false });
    try {
      const res = await api.getOrders();
      const orders = ((res && res.orders) || []).map(mapOrder).filter(Boolean);
      this.setData({ orders: orders, loadError: false });
      this._applyFilter();
    } catch (e) {
      console.warn('[my-orders] 拉取订单失败：', e);
      // 有本地兜底就静默保留；没有可显示的单才亮「加载失败·重试」，别让用户对着空白
      if (!this.data.orders || !this.data.orders.length) this.setData({ loadError: true });
    } finally {
      this._loading = false;
      this.setData({ loading: false });
    }
  },

  onRetry() { this.loadOrders(); },

  // 按当前筛选从全量 orders 派生 viewOrders（每次 orders 变动后调用）。
  _applyFilter() {
    const f = this.data.filter;
    const list = f === 'all'
      ? this.data.orders
      : this.data.orders.filter((o) => o.filterGroup === f);
    this.setData({ viewOrders: list });
  },

  onFilter(e) {
    const key = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || 'all';
    if (key === this.data.filter) return;
    this.setData({ filter: key });
    this._applyFilter();
  },

  onDetail(e) {
    const no = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.no) || '';
    if (!no) return;
    wx.navigateTo({ url: '/pkg-shop/order-detail/order-detail?no=' + encodeURIComponent(no) });
  },

  // 列表快捷取消（仅待支付卡片可见）：不用先进详情页，catchtap 防止冒泡触发 onDetail。
  onCancelOrder(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    wx.showModal({
      title: '取消订单',
      content: '确定不买了吗？取消后这笔订单会作废。',
      confirmText: '确定取消',
      cancelText: '再想想',
      success: async (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '取消中…', mask: true });
        try {
          const res = await api.cancelOrder(id);
          wx.hideLoading();
          const updated = mapOrder(res && res.order);
          if (updated) { this.setData({ orders: this.data.orders.map((o) => (o.id === id ? updated : o)) }); this._applyFilter(); }
          wx.showToast({ title: '订单已取消', icon: 'success' });
        } catch (err) {
          wx.hideLoading();
          console.warn('[my-orders] 取消订单失败：', err);
          // 典型：刚好在另一个窗口付完了款 → 后端说清楚并已记成已付，刷新一下列表就对了
          wx.showModal({ title: '没能取消', showCancel: false, confirmText: '知道了', content: userMsg(err, '这一步没走通，稍等一下再试试～') });
          this.loadOrders();
        }
      },
    });
  },

  // 列表快捷删除（仅终态/已付虚拟商品卡片可见，见 order-status.js canDelete）：catchtap 防止冒泡触发进详情。
  onDeleteOrder(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    wx.showModal({
      title: '删除订单',
      content: '删除后这笔订单会从列表移除，确定删除吗？',
      confirmText: '确定删除',
      cancelText: '再想想',
      confirmColor: '#d65b5b',
      success: async (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '删除中…', mask: true });
        try {
          await api.deleteOrder(id);
          wx.hideLoading();
          this.setData({ orders: this.data.orders.filter((o) => o.id !== id) });
          this._applyFilter();
        } catch (err) {
          wx.hideLoading();
          console.warn('[my-orders] 删除订单失败：', err);
          wx.showModal({ title: '没能删除', showCancel: false, confirmText: '知道了', content: '这一步没走通，稍等一下再试试～' });
        }
      },
    });
  },

  // 左上角 ‹（2026-09-19 · M-BACK / nav-6）：从微信「订单中心」打开时这页就是最底层，原来兜底进了宠物房；
  //   订单是从「我的」进来的，退回「我的」才对得上。
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }); },
  onShop() { tabNav.goTab('shop'); }, // 商店是底栏标签页（2026-10-20）：switchTab，别的标签页留着（reLaunch 会全清掉、下次切每格又要等）
});
