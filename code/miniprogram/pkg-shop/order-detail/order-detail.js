// 订单详情 sc-order-detail · 交易类小程序合规必备页（订单号/金额/状态/发货进度/售后）
// T-ORD：横向发货步骤条 + 售后守则。
//   没发货「申请取消」、发了货「申请退款」：半屏点一个原因就能发，商家在订单管理里同意（＝原路退款）或拒绝（写理由）。
//   结果回到这页的「售后」小卡和顶部状态上。
const api = require('../../utils/api');
const store = require('../../utils/store');
const af = require('../../utils/address-flow');
const { mapOrder } = require('../../utils/order-status');

// 联系客服＝微信原生客服（wxml 里的 <button open-type="contact">，2026-10-18 起不再让用户加客服微信）。

// 后端的拒绝理由是写给用户看的中文（比如「已经发货了，收到后可以申请退款」）→ 原样给；英文 / 状态码就换成温柔的兜底。
function userMsg(e, fallback) {
  const m = (e && e.message) || '';
  return /[一-龥]/.test(m) ? m : fallback;
}

Page({
  data: {
    safeTop: 20,
    no: '',
    order: null,
    loading: true,
    loadError: false, // 网络/服务器错误（可重试）；与「订单不存在(404)」区分：后者走干净兜底
    // 申请取消 / 申请退款半屏
    applyOpen: false,
    applyKind: '',     // 'cancel' | 'refund' | 'return'（已收货 7 天内两种都能选，起初是空的，用户先选一种）
    applyReasons: [],
    applyReason: '',
    applyBusy: false,
    // 无理由退货：商家同意后，买家填寄回的快递（半屏）
    returnOpen: false,
    returnCarrier: '',
    returnNo: '',
    returnBusy: false,
    // 单独同意半屏（补 / 改收货地址前要先点同意；逻辑在 utils/address-flow.js）
    consent: { show: false, busy: false, version: '', title: '', paras: [], agree: '', decline: '', link: '', declineTip: '' },
  },

  onLoad(query) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}

    // 兼容微信账单深链参数名 order_num，以及内部 no
    const raw = (query && (query.no || query.order_num)) || '';
    // 2026-09-19（M-OLDPATH）：微信「我 → 订单」、发货通知里点尾款那一笔「查看详情」，带来的是尾款的商户单号
    //   （`<订单号>-B` / `-B2`），按它查必然「没找到这笔订单」→ 剥掉尾款后缀再查原单（后端只查本人的单，不越权）。
    //   新后端也会剥一次；这里先剥，线上 v98 后端也能找到。
    const no = raw ? decodeURIComponent(raw).replace(/-B\d*$/, '') : '';
    this.setData({ safeTop: top, no: no });
    this.loadOrder(no);
  },

  async loadOrder(no) {
    if (!no) { this.setData({ loading: false, loadError: false, order: null }); return; }
    this.setData({ loading: true, loadError: false });
    try {
      const res = await api.getOrderByNo(no);
      this.setData({ order: mapOrder(res && res.order), loading: false, loadError: false });
      this.loadLogistics();
    } catch (e) {
      console.warn('[order-detail] 拉取订单详情失败：', e);
      // 后端 404 返回 error:'Order not found' → 干净「没找到」兜底；其余(网络/500)→ 可重试错误态
      const notFound = /not found/i.test((e && e.message) || '');
      this.setData({ order: null, loading: false, loadError: !notFound });
    }
  },

  onRetry() { this.loadOrder(this.data.no); },

  // 物流一行（已发货 / 已收货且有快递单号才问）：微信物流消息给的运单状态（已揽收 / 运输中 / 已签收…，官方只给状态码、没有逐站轨迹）。
  //   问不到（老单没绑运单 / 接口没放行 / 网络）就不显示这一行，不影响别的。
  async loadLogistics() {
    const o = this.data.order;
    if (!o || !o.trackingNo || (o.statusType !== 'shipped' && o.statusType !== 'delivered')) return;
    try {
      const r = await api.getOrderLogistics(o.id);
      if (r && r.text && this.data.order && this.data.order.id === o.id) this.setData({ 'order.logisticsText': r.text });
    } catch (e) { /* 物流状态只是锦上添花 */ }
  },

  // 从手填地址页回来 / 从官方确认收货组件回来，都在这里接着办。
  onShow() { this._afterReturn(); },
  async _afterReturn() {
    // ① 手填地址页保存后回来：把本机那条地址送给后台
    if (this._wantSubmitAddr) {
      this._wantSubmitAddr = false;
      const a = store.getAddress();
      if (a && a.name && a.phone && a.detail) await this._submitAddress(a);
      return;
    }
    // ② 官方确认收货组件回来：status 在 App.onShow 里记下了。success 或没拿到状态 → 让后台向微信核一遍；cancel 不打扰；fail 说一句。
    let pending = '';
    try { pending = wx.getStorageSync('mm_confirm_pending') || ''; } catch (e) {}
    if (!pending) return;
    try { wx.removeStorageSync('mm_confirm_pending'); } catch (e) {}
    const app = getApp();
    const res = (app && app.globalData && app.globalData.orderConfirmResult) || null;
    if (app && app.globalData) app.globalData.orderConfirmResult = null;
    const st = res && res.status;
    if (st === 'cancel') return;
    if (st === 'fail') { wx.showToast({ title: '没能确认，稍后再试', icon: 'none' }); return; }
    try {
      const r = await api.confirmReceiptOrder(pending, 'wx');
      this.setData({ order: mapOrder(r && r.order) });
      wx.showToast({ title: '已确认收货', icon: 'success' });
    } catch (e) {
      // 没拿到 success 就退出来的（点了返回）核不到是正常的，不打扰；明明 success 却核不到才说一句
      if (st === 'success') wx.showModal({ title: '没能确认', showCancel: false, confirmText: '知道了', content: userMsg(e, '这一步没走通，稍等一下再试试～') });
    }
  },

  //   下单时已经勾过同意（同一版）的，存地址后台直接收；后台回 428（没付款就没勾过的老单 / 说明刚更新）才弹一次半屏兜底，见 _submitAddress。
  async onSetAddress() {
    const o = this.data.order;
    if (!o || this._picking) return;
    this._picking = true;
    try {
      const r = await af.pick();
      if (r.ok) { store.setAddress(r.addr); await this._submitAddress(r.addr); return; }
      if (r.cancel) return;
      if (r.denied) {
        wx.showModal({
          title: '需要你的允许', content: '选收货地址要用到微信地址簿。可以去设置里打开，也可以手动填写。',
          confirmText: '手动填写', cancelText: '去设置',
          success: (m) => { if (m.confirm) this._goManual(); else if (wx.openSetting) wx.openSetting({}); },
        });
        return;
      }
      this._goManual();
    } finally {
      this._picking = false;
    }
  },
  _goManual() {
    this._wantSubmitAddr = true;
    wx.navigateTo({ url: '/pages/address/address?from=order' });
  },
  async _submitAddress(addr) {
    const o = this.data.order;
    if (!o) return;
    wx.showLoading({ title: '保存中…', mask: true });
    try {
      const res = await api.setOrderAddress(o.id, addr);
      wx.hideLoading();
      this.setData({ order: mapOrder(res && res.order) });
      wx.showToast({ title: '收货地址已保存', icon: 'success' });
    } catch (e) {
      wx.hideLoading();
      if (af.isConsentRequired(e)) { // 少见兜底：后台没有这一版的同意记录（老单 / 说明刚更新）→ 弹一次同意半屏，同意了接着保存
        let again = false;
        try { again = await af.askConsent(this, api); } catch (err) { /* 网络 */ }
        if (again) await this._submitAddress(addr);
        return;
      }
      wx.showModal({ title: '没能保存', showCancel: false, confirmText: '知道了', content: userMsg(e, '这一步没走通，稍等一下再试试～') });
    }
  },
  onConsentAgree() { af.onAgree(this, api); },
  onConsentDecline() { af.onDecline(this); },
  onConsentLink() { af.onReadMore(); },

  // 去支付（pending_pay）：拿 JSAPI 参数 → wx.requestPayment → 查单权威确认（绝不伪造成功）。
  // 付预约金（订单本身）
  onPay() { return this._doPay(false); },
  // 付尾款（客服确认款式后生成的第二笔）。两条路只差调哪两个接口，其余逻辑完全一样，
  // 所以合并成一个函数——分开写两遍必然会有一边忘了改（查单重试、取消支付、绝不伪造成功都要一致）。
  onPayBalance() { return this._doPay(true); },

  async _doPay(isBalance) {
    const o = this.data.order;
    if (!o || this._paying) return;
    if (isBalance ? !o.balanceDue : !o.canPay) return;
    this._paying = true;
    wx.showLoading({ title: '发起支付…', mask: true });
    try {
      const pay = isBalance ? await api.payOrderBalance(o.id) : await api.payOrder(o.id, 'wechat');
      wx.hideLoading();
      if (!pay || pay.mode !== 'jsapi' || !pay.payParams) { wx.showToast({ title: '支付没能发起，再试一下', icon: 'none' }); return; }
      await new Promise((resolve, reject) => {
        wx.requestPayment(Object.assign({}, pay.payParams, { success: resolve, fail: reject }));
      });
      // 到账偶有几秒延迟：查单确认，只有后端 ok 才算成功
      wx.showLoading({ title: '确认中…', mask: true });
      let confirmed = false;
      for (let i = 0; i < 3 && !confirmed; i++) {
        try {
          const ck = isBalance ? await api.confirmOrderBalance(o.id) : await api.confirmOrder(o.id);
          if (ck && ck.ok) { confirmed = true; break; }
        } catch (e) {}
        if (i < 2) await new Promise((r) => setTimeout(r, 1500));
      }
      wx.hideLoading();
      if (confirmed) {
        wx.showToast({ title: isBalance ? '尾款已付清' : '支付成功', icon: 'success' });
        this.loadOrder(this.data.no);
      } else {
        wx.showModal({
          title: '支付确认中', showCancel: false, confirmText: '知道了',
          content: '已收到你的付款，正在与微信核对到账（偶有几秒延迟），稍后会自动更新为已支付。',
        });
      }
    } catch (err) {
      wx.hideLoading();
      if (err && err.errMsg && /cancel/i.test(err.errMsg)) { wx.showToast({ title: '已取消支付', icon: 'none' }); return; }
      console.warn('[order-detail] 支付失败：', err);
      // 2026-09-19（shop-1 / shop-5）：尾款下单被后端挡下（这单已经取消了 / 尾款刚改过价 / 已经付过了）→
      //   线上 v98 后端不会回这些 409，走不到这里，照旧弹下面那句。
      // 🔁 排 bug 6-1（2026-10-13 · 后台 v120 起）：停售 / 改过价的老待付款单，后台拒付（409 discontinued / price_changed）——
      //   照说后台那句人话（「这件已经停售了，这笔不用再付，取消就好」），刷新这一单；不再说「支付未完成」让人反复点。
      if (!isBalance && err && err.status === 409 && (err.code === 'discontinued' || err.code === 'price_changed')) {
        wx.showModal({ title: '这一单付不了了', showCancel: false, confirmText: '知道了', content: userMsg(err, '这件已经停售或调过价了，取消这一单就好，没有扣款。') });
        this.loadOrder(this.data.no);
        return;
      }
      if (isBalance && err && err.status === 409) {
        wx.showModal({ title: '这笔尾款现在付不了', showCancel: false, confirmText: '知道了', content: userMsg(err, '这一单刚刚有了变化，刷新看看。') });
        this.loadOrder(this.data.no);
        return;
      }
      if (isBalance && err && err.status === 502) {
        wx.showModal({ title: '这笔尾款要客服重新开一下', showCancel: false, confirmText: '知道了', content: '点右上角联系客服，客服重新开好后再来付。这次没有扣款。' });
        return;
      }
      wx.showModal({
        title: '支付未完成', showCancel: false, confirmText: '知道了',
        content: '没有收到支付成功。若你已扣款，订单会稍后自动同步，可下拉刷新查看。',
      });
    } finally {
      this._paying = false;
    }
  },

  // 取消未支付订单（不想买了）：只对 pending_pay 可点，后端再次校验状态。
  // 付过款的单不能直接取消——走下面的「申请取消」，由商家确认后原路退回。
  onCancel() {
    const o = this.data.order;
    if (!o || !o.canCancel) return;
    wx.showModal({
      title: '取消订单',
      content: '确定不买了吗？取消后这笔订单会作废。',
      confirmText: '确定取消',
      cancelText: '再想想',
      success: async (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '取消中…', mask: true });
        try {
          const res = await api.cancelOrder(o.id);
          wx.hideLoading();
          this.setData({ order: mapOrder(res && res.order) });
          wx.showToast({ title: '订单已取消', icon: 'success' });
        } catch (e) {
          wx.hideLoading();
          console.warn('[order-detail] 取消订单失败：', e);
          // 典型：刚好在另一个窗口付完了款 → 后端会说清楚，并已记成已付，刷新就能看到
          wx.showModal({ title: '没能取消', showCancel: false, confirmText: '知道了', content: userMsg(e, '这一步没走通，稍等一下再试试～') });
          this.loadOrder(this.data.no);
        }
      },
    });
  },

  // ── 申请取消 / 申请退款（2026-09-14）─────────────────────────────
  onApplyOpen() {
    const o = this.data.order;
    if (!o || !(o.canApplyCancel || o.canApplyRefund || o.canApplyReturn)) return;
    // 已收货 7 天内：先让用户选「无理由退货 / 质量问题」（不替人选，选错了运费谁出就不一样）；其余只有一种，直接选原因
    const kind = o.canApplyCancel ? 'cancel' : (o.canApplyReturn ? '' : 'refund');
    this.setData({
      applyOpen: true,
      applyKind: kind,
      applyReasons: kind ? ((o.reasonsByKind || {})[kind] || o.applyReasons || []) : [],
      applyReason: '',
    });
  },
  onPickKind(e) {
    const o = this.data.order;
    const kind = (e.currentTarget.dataset && e.currentTarget.dataset.k) || '';
    if (!o || !kind) return;
    this.setData({ applyKind: kind, applyReasons: (o.reasonsByKind || {})[kind] || [], applyReason: '' });
  },
  onApplyClose() { if (!this.data.applyBusy) this.setData({ applyOpen: false }); },
  noop() {},
  onPickReason(e) { this.setData({ applyReason: (e.currentTarget.dataset && e.currentTarget.dataset.r) || '' }); },

  async onApplySubmit() {
    const o = this.data.order;
    const reason = this.data.applyReason;
    if (!o || this.data.applyBusy) return;
    if (!this.data.applyKind) { wx.showToast({ title: '先选一种情况', icon: 'none' }); return; }
    if (!reason) { wx.showToast({ title: '先选一个原因', icon: 'none' }); return; }
    this.setData({ applyBusy: true });
    try {
      const res = await api.applyAftersale(o.id, this.data.applyKind, reason);
      this.setData({ order: mapOrder(res && res.order), applyOpen: false, applyBusy: false });
      wx.showToast({ title: '已发给商家', icon: 'success' });
    } catch (e) {
      console.warn('[order-detail] 申请没发出去：', e);
      this.setData({ applyBusy: false, applyOpen: false });
      wx.showModal({ title: '这次没发出去', showCancel: false, confirmText: '知道了', content: userMsg(e, '稍等一下再试试～') });
      this.loadOrder(this.data.no);
    }
  },

  // ── 无理由退货：商家同意后，买家把牌寄回去、在这里填快递单号（2026-10-18）──
  onCopyReturnTo() {
    const o = this.data.order;
    if (!o || !o.returnTo) return;
    wx.setClipboardData({ data: o.returnTo, success: () => wx.showToast({ title: '已复制', icon: 'success' }) });
  },
  onReturnOpen() {
    const o = this.data.order;
    if (!o || !o.canSubmitReturnShip) return;
    this.setData({ returnOpen: true, returnCarrier: '', returnNo: '' });
  },
  onReturnClose() { if (!this.data.returnBusy) this.setData({ returnOpen: false }); },
  onPickCarrier(e) { this.setData({ returnCarrier: (e.currentTarget.dataset && e.currentTarget.dataset.c) || '' }); },
  onReturnNoInput(e) { this.setData({ returnNo: e.detail.value }); },
  async onReturnSubmit() {
    const o = this.data.order;
    if (!o || this.data.returnBusy) return;
    const carrier = this.data.returnCarrier;
    const no = String(this.data.returnNo || '').replace(/\s+/g, '');
    if (!carrier) { wx.showToast({ title: '先选一下用的哪家快递', icon: 'none' }); return; }
    // 和后端同一条规则（5–40 位字母 / 数字 / 横线）；后端还会再核一次
    if (!/^[A-Za-z0-9-]{5,40}$/.test(no)) { wx.showToast({ title: '快递单号看起来不太对，再核对一下', icon: 'none' }); return; }
    this.setData({ returnBusy: true });
    try {
      const res = await api.submitReturnShip(o.id, carrier, no);
      this.setData({ order: mapOrder(res && res.order), returnOpen: false, returnBusy: false });
      wx.showToast({ title: '已告诉商家', icon: 'success' });
    } catch (e) {
      console.warn('[order-detail] 寄回单号没发出去：', e);
      this.setData({ returnBusy: false });
      wx.showModal({ title: '这次没发出去', showCancel: false, confirmText: '知道了', content: userMsg(e, '稍等一下再试试～') });
      this.loadOrder(this.data.no);
    }
  },

  onWithdraw() {
    const o = this.data.order;
    if (!o || !o.canWithdraw) return;
    wx.showModal({
      title: '撤回申请',
      content: (o.asReturning ? '撤回后这次退货就不办了，这笔订单照常算。' : '撤回后这笔订单照常进行。') + '之后还想' + o.asKindLabel + '，可以再申请。',
      confirmText: '撤回',
      cancelText: '再想想',
      success: async (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '撤回中…', mask: true });
        try {
          const res = await api.withdrawAftersale(o.id);
          wx.hideLoading();
          this.setData({ order: mapOrder(res && res.order) });
          wx.showToast({ title: '已撤回', icon: 'success' });
        } catch (e) {
          wx.hideLoading();
          wx.showModal({ title: '没能撤回', showCancel: false, confirmText: '知道了', content: userMsg(e, '稍等一下再试试～') });
          this.loadOrder(this.data.no);
        }
      },
    });
  },

  // 确认收货：shipped→delivered。只对已发货订单可点。
  // 2026-10-18：优先用微信官方「确认收货组件」(wx.openBusinessView weappOrderConfirm)——用户在微信里点了确认，微信才会提前结算；
  //   回到这页后由 _afterReturn 让后台向微信核一遍再改状态。组件开不了（基础库太低 / 要不到交易单号）→ 退回老办法：
  //   弹窗确认 + 只改我们自己的库（微信那边发货满 10 天也会自动确认）。
  async onConfirmReceipt() {
    const o = this.data.order;
    if (!o || !o.canConfirmReceipt || this._confirming) return;
    this._confirming = true;
    try {
      let info = null;
      try { info = await api.getConfirmInfo(o.id); } catch (e) { /* 走老办法 */ }
      if (info && info.transactionId && typeof wx.openBusinessView === 'function') {
        try { wx.setStorageSync('mm_confirm_pending', o.id); } catch (e) {}
        wx.openBusinessView({
          businessType: 'weappOrderConfirm',
          extraData: { transaction_id: info.transactionId },
          fail: () => {
            try { wx.removeStorageSync('mm_confirm_pending'); } catch (e) {}
            this._legacyConfirm(o);
          },
        });
        return;
      }
      this._legacyConfirm(o);
    } finally {
      this._confirming = false;
    }
  },
  _legacyConfirm(o) {
    wx.showModal({
      title: '确认收货',
      content: '确认收到货了吗？确认后这笔订单会标记为已完成。',
      confirmText: '确认收货',
      cancelText: '再想想',
      success: async (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '确认中…', mask: true });
        try {
          const res = await api.confirmReceiptOrder(o.id);
          wx.hideLoading();
          this.setData({ order: mapOrder(res && res.order) });
          wx.showToast({ title: '已确认收货', icon: 'success' });
        } catch (e) {
          wx.hideLoading();
          console.warn('[order-detail] 确认收货失败：', e);
          wx.showModal({ title: '没能确认', showCancel: false, confirmText: '知道了', content: userMsg(e, '这一步没走通，稍等一下再试试～') });
        }
      },
    });
  },

  // 删除订单：仅本人列表隐藏，不真删记录；只对终态(已完成/已退款/已取消)或已付虚拟商品可点。
  onDelete() {
    const o = this.data.order;
    if (!o || !o.canDelete) return;
    wx.showModal({
      title: '删除订单',
      content: '删除后这笔订单会从你的订单列表移除，确定删除吗？',
      confirmText: '确定删除',
      cancelText: '再想想',
      confirmColor: '#d65b5b',
      success: async (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '删除中…', mask: true });
        try {
          await api.deleteOrder(o.id);
          wx.hideLoading();
          wx.reLaunch({ url: '/pages/my-orders/my-orders' });
        } catch (e) {
          wx.hideLoading();
          console.warn('[order-detail] 删除订单失败：', e);
          wx.showModal({ title: '没能删除', showCancel: false, confirmText: '知道了', content: userMsg(e, '这一步没走通，稍等一下再试试～') });
        }
      },
    });
  },

  // 复制订单号 / 快递单号（wx.setClipboardData 会自带「已复制」系统提示，不重复弹）
  onCopyNo() {
    const o = this.data.order;
    if (!o || !o.no) return;
    wx.setClipboardData({ data: o.no });
  },
  onCopyTracking() {
    const o = this.data.order;
    if (!o || !o.trackingNo) return;
    wx.setClipboardData({ data: o.trackingNo });
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/my-orders/my-orders' }) }); },
  onOrders() { wx.reLaunch({ url: '/pages/my-orders/my-orders' }); },
});
