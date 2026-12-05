// 统一结算 sc-order · 单页结算（对齐 小红书/淘宝：收货地址 + 商品 + 合计 + 去支付，一页搞定）
// 金额一律「分」整数（CLAUDE.md）。真实支付：后端权威下单 → JSAPI 拉起微信付款 → 查单确认。
const api = require('../../utils/api');
const store = require('../../utils/store');
const { track } = require('../../utils/track');
const { PRODUCTS, productImg } = require('../../utils/products');
const af = require('../../utils/address-flow');

// 《购买须知》点开看的那几句（2026-10-20 晚）：和商品页「购买须知」那块逐字一致（pkg-shop/product/product.wxml .pd-buyinfo），改一处几处一起改。
const BUY_INFO_PARAS = [
  '全国包邮，发货后可以在订单里看物流、确认收货。',
  '宠物身份牌是标准商品，收到后未使用、未损坏的，7 天内可以无理由退货（寄回运费由你承担）；有质量问题（如破损、印错、发错货）的，联系客服补发或退款，运费由我们承担。未发货前可以申请取消。',
];


function orderNo() {
  const d = new Date();
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  const stamp = '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
  return 'MM' + stamp + String(d.getTime()).slice(-5);
}

// 前端商品(+规格) → 后端可支付 skuId（lib/products.js）。返回 null = 这件不能下单，整单被拦。
//    金额是后端按 depositCents 算的，前端传什么都不作数——这里只负责把商品对上号。
// ⚠️ 三处必须同时对得上，缺一处就是「点了付不了」或者「扣错钱」：
//    ① 这里的 skuId 　② lib/products.js 有同名 SKU 且 leadOnly:false 　③ 两边 priceCents/depositCents 逐分相等
// ⚠️ 另一处有逐字节相同的副本（商品页 pkg-shop/product/product.js ↔ 结算页 pages/order/order.js；
//    小程序页面文件不能互相 require）——改一处必须同步改另一处，对账脚本会逐字节比对。
function backendSkuId(item) {
  const id = item && item.id;
  const spec = (item && item.spec) || '';
  // 防丢牌有三档（多宠套装，2026-08-21）：规格串里的「2 只 / 3 只」决定 SKU。
  // 没有规格串＝老订单 / 老购物车 / 没选规格 → 一律按 1 只，绝不能落到贵的那档去扣钱。
  if (id === 'nfc_kit') {
    if (/3\s*只/.test(spec)) return 'nfc-silicone-3';  // 3 只装 ¥49
    if (/2\s*只/.test(spec)) return 'nfc-silicone-2';  // 2 只装 ¥39
    return 'nfc-silicone';                             // 1 只 ¥29（沿用历史 SKU id；全款直购）
  }
  if (id === 'keychain') return 'keychain';      // 宠物肖像钥匙扣 ¥29.9（预约金 ¥9.9）
  if (id === 'figurine') return 'figurine';      // 3D 树脂彩色手办 ¥399（预约金 ¥99）
  // 帽子有两档价：规格串（如「奶油白 · 名字款」）里带「名字」＝ ¥199，否则按头像款 ¥169。
  // 规格串由 product.js 的 specLabel 拼出（labels.join(' · ')），购物车项也原样带着它。
  if (id === 'cap') return /名字/.test(spec) ? 'cap-name' : 'cap-avatar';
  return null;
}

Page({
  data: {
    safeTop: 20,
    fromCart: false,
    items: [], primaryType: 'nfc', delivery: '现货 · 付款后 1–2 天内发出',
    totalYuan: '0',       // 商品总价（只展示）
    depositYuan: '0',     // 现在这一笔真正要付的钱（定制品＝预约金；标准品＝全款）
    isDeposit: false,     // true=定制品(先付预约金) / false=标准品(全款直购)
    balanceYuan: '0',     // 尾款，客服确认款式后在微信里收
    payLabel: '支付预约金',
    requestedPetId: '',   // 详情页明确指定「做给哪只」（防丢牌要印 TA 的二维码）
    pet: null, petLine: '',   // 真实宠物：onLoad 立即用本地缓存 + getMe 刷新（绝不默认 demo 咪咪）
    pets: [],             // 账号下的宝贝（≥2 只时定制素材卡出「换一只 ›」，2026-09-19 · shop-11）
    engrave: '',
    addr: null, // 收货地址（本机记住，选完 / 从手填页回来时刷新）{ name, phone, detail }
    needAddr: false, // 全款实物单要收货地址（定制品预约金单不收，见 onPay）
    // 点《购买须知》《隐私说明》时只读摆全文的半屏（逻辑在 utils/consent-flow.js）
    consent: { show: false, busy: false, viewOnly: false, version: '', title: '', paras: [], agree: '', decline: '', link: '', declineTip: '' },
    buyAgree: { ready: false, checked: false, accepted: false, version: '', title: '', paras: [], link: '' },
    agreeFlash: false, payShake: false,
  },

  onLoad(query) {
    query = query || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}

    // 名片牌详情页可显式传来「做给哪只」；未传时才用当前默认宠物，避免多宠家庭绑错主页。
    const cachedPet = (store.getMyPet && store.getMyPet()) || null;
    const requestedPetId = query.petId || '';
    // 存进 data：下单时要用它，**不能只依赖页面上显示出来的那只**——见 onPay 里的说明。
    const petId = requestedPetId || (cachedPet && cachedPet.id) || '';
    let items, fromCart = false;
    if (query.from === 'cart') {
      fromCart = true;
      items = store.getCart().map((it) => ({ id: it.id, name: it.name, priceFen: it.priceFen, qty: it.qty || 1, img: productImg(it.id, petId) || it.img, spec: it.spec || '' }));
      if (!items.length) { wx.showToast({ title: '购物车是空的', icon: 'none' }); setTimeout(() => wx.reLaunch({ url: '/pages/shop/shop' }), 800); }
    } else {
      const p = PRODUCTS[query.id] || PRODUCTS.nfc_kit;
      // 详情页带过来的规格 / 数量 / 当前价（没带则用默认）
      const qd = parseInt(query.qty, 10);
      const qty = (qd && qd > 0) ? qd : 1;
      const spec = query.spec ? decodeURIComponent(query.spec) : '';
      const fen = parseInt(query.priceFen, 10);
      const priceFen = (fen && fen > 0) ? fen : p.priceFen;
      items = [{ id: p.id, name: p.name, priceFen: priceFen, qty: qty, img: productImg(p, petId) || p.img, spec: spec }];
    }
    // 每件补展示价
    items = items.map((it) => Object.assign({}, it, { priceYuan: String(it.priceFen / 100) }));

    const hasNfc = items.some((it) => it.id === 'nfc_kit');
    const totalFen = store.cartTotalFen(items);
    // 预约金＝逐项取商品的 depositFen（没配的商品回落成全款，等于老行为）。
    // ⚠️ 这里算出来的只是【展示用】的数；真正扣多少由后端 lib/products.js 的 depositCents 决定，
    //    前端传什么金额后端都不认。两边对不上会被对账脚本抓出来。
    const depositFen = items.reduce((sum, it) => {
      const prod = PRODUCTS[it.id] || {};
      const d = typeof prod.depositFen === 'number' ? prod.depositFen : it.priceFen;
      return sum + d * (it.qty || 1);
    }, 0);
    const balanceFen = Math.max(0, totalFen - depositFen);
    const yuan = (fen) => String(Math.round(fen) / 100);
    this.setData({
      safeTop: top, fromCart, items, requestedPetId,
      primaryType: hasNfc ? 'nfc' : 'physical',
      delivery: (PRODUCTS[items[0] && items[0].id] || PRODUCTS.nfc_kit).delivery,
      totalYuan: yuan(totalFen),
      depositYuan: yuan(depositFen),
      balanceYuan: yuan(balanceFen),
      // 标准品(没有 depositFen)：预约金 == 总价，按钮就是「支付 ¥29.9」；定制品才说"预约金"。
      isDeposit: depositFen < totalFen,
      needAddr: depositFen >= totalFen, // 2026-10-18：全款实物单在这一页选收货地址（预约金老单不收，也已下架）
      addr: store.getAddress() || null,
      payLabel: (depositFen < totalFen ? '支付预约金 ¥' : '支付 ¥') + yuan(depositFen),
    });
    // 收货地址那份同意：拉一下这个人同意过当前这一版没有（同意过 → 这一行直接显示已勾）。拉不到不要紧，点付款时会再拉。
    if (depositFen >= totalFen) af.agreeLoad(this, api, 'buyAgree').catch(() => {});
    // 漏斗：进入结算
    if (items.length) track('checkout_start', { from: fromCart ? 'cart' : 'shop', count: items.length, amount_fen: totalFen });
    // 真实宠物：先用本地缓存（秒显你自己的），再 getMe 刷新；都没有也不退回 demo 咪咪
    if (cachedPet && (!requestedPetId || cachedPet.id === requestedPetId) && (cachedPet.avatar || cachedPet.imageUrl)) this.applyPet(cachedPet);
    api.getMe().then((me) => {
      const pets = (me && Array.isArray(me.pets)) ? me.pets : [];
      const byId = (id) => (id && pets.find((x) => x && x.id === id)) || null;
      // 2026-09-19（shop-11）：没指定时尊重首页选好的当前宝贝；账号默认那只（me.pet）只在本地没有时兜底。
      //   原来一律换成 me.pet —— 多宠家庭在首页切到第二只，到这里又被换回第一只，「将用这张形象图来制作」写的是别的宝贝。
      const selected = byId(requestedPetId) || byId(cachedPet && cachedPet.id) || (me && me.pet) || pets[0];
      if (selected && (selected.avatar || selected.imageUrl)) this.applyPet(selected);
      // 详情页带来的那只不在这个账号下（本地缓存过期之类）→ 以页面上显示的那只为准，别拿一个对不上的 id 去下单。
      const patch = { pets: pets.filter((x) => x && x.id && (x.avatar || x.imageUrl)) };
      if (requestedPetId && pets.length && !byId(requestedPetId)) patch.requestedPetId = '';
      this.setData(patch);
    }).catch(() => {});
  },

  // 「换一只 ›」（2026-09-19 · shop-11）：多只宝贝时，定制素材换成另一只。选中的就是下单时写进订单的那只。
  onSwitchPet() {
    const pets = this.data.pets || [];
    if (pets.length < 2) return;
    // ⚠️ showActionSheet 最多 6 项，超了整个面板不弹 → 只列前 6 只（养 7 只以上的极少，可以回详情页挑）。
    const list = pets.slice(0, 6);
    wx.showActionSheet({
      itemList: list.map((x) => x.name || '我的宝贝'),
      fail: api.sheetFailToast,
      success: (r) => {
        const x = list[r.tapIndex];
        if (!x) return;
        this.applyPet(x);
        this.setData({ requestedPetId: x.id });
      },
    });
  },

  // 2026-10-18 恢复收货地址：全款实物单在这一页选地址（微信地址簿优先；调不起来回退手填页 pages/address）。
  //   从手填页保存回来时，onShow 把本机记住的那条地址摆回来。
  onShow() { if (this.data.needAddr) this.setData({ addr: store.getAddress() || null }); },

  //   第一次读地址，微信自己会弹官方隐私提示（app.json __usePrivacyCheck__）；选好只记在本机，
  //   真正交给后台是在点付款、勾过下面那一行同意之后（后台照旧：没有同意记录不收地址）。
  async onPickAddress() {
    if (this._picking) return;
    this._picking = true;
    try {
      const r = await af.pick();
      if (r.ok) { store.setAddress(r.addr); this.setData({ addr: r.addr }); return; }
      if (r.cancel) return;
      if (r.denied) {
        wx.showModal({
          title: '需要你的允许', content: '选收货地址要用到微信地址簿。可以去设置里打开，也可以手动填写。',
          confirmText: '手动填写', cancelText: '去设置',
          success: (m) => { if (m.confirm) this.onManualAddress(); else if (wx.openSetting) wx.openSetting({}); },
        });
        return;
      }
      this.onManualAddress(); // 地址簿调不起来（接口没开通 / 版本低 / 那条地址不完整）→ 手填页，不卡住下单
    } finally {
      this._picking = false;
    }
  },
  onManualAddress() { wx.navigateTo({ url: '/pages/address/address?from=checkout' }); },
  // 付款按钮上方那一行勾：点勾 / 点「我已阅读并同意」都能勾上、再点取消；点《购买须知》《隐私说明》只读看全文，不替用户打勾。
  onAgreeChange(e) { af.setChecked(this, 'buyAgree', ((e && e.detail && e.detail.value) || []).length > 0); },
  onAgreeTap() { af.setChecked(this, 'buyAgree', !(this.data.buyAgree && this.data.buyAgree.checked)); },
  onOpenBuyInfo() { af.view(this, { title: '购买须知', paras: ['发货：' + (this.data.delivery || '付款后尽快发出') + '。'].concat(BUY_INFO_PARAS), link: '' }); },
  onOpenPrivacyInfo() { af.agreeView(this, api, 'buyAgree'); },
  // 半屏的点击（逻辑在 utils/address-flow.js → consent-flow.js；只读看全文时「知道了」就是关掉）
  onConsentAgree() { af.onAgree(this, api); },
  onConsentDecline() { af.onDecline(this); },
  onConsentLink() { af.onReadMore(); },

  applyPet(pet) {
    if (!pet) return;
    const p = pet.persona || {};
    const line = [p.type, p.name].filter(Boolean).join(' ') || pet.petLine || '可收藏社交主页';
    this.setData({ pet: Object.assign({}, pet, { avatar: pet.avatar || pet.imageUrl || '' }), petLine: line });
  },

  onEngrave(e) { this.setData({ engrave: e.detail.value }); },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/shop/shop' }) }); },

  // 去支付：先校验收货地址 → 后端权威下单 → JSAPI 付款 → 查单确认 → 结果页。
  // 🔒 绝不伪造成功：无可支付 SKU / 下单失败 / 支付未完成 一律真实提示，不再本地模拟。
  async onPay() {
    if (this._paying) return; // 防连点：避免重复建单
    this._paying = true;
    try {
      const d = this.data;
      // 2026-10-18：全款实物单必须先选收货地址；预约金老单（已下架）不收。
      //    2026-10-20 晚起：送地址之前要勾付款按钮上方那一行同意（没勾 → 这一行闪一下、按钮抖一下、一句话，跟建档页一样）；
      //    勾着但后台还没记过这一版 → 这时候记一笔再下单。后端也会再核一遍（没记录回 428，下面重新拉、照勾着的再记）。
      if (d.needAddr && !(d.addr && d.addr.name && d.addr.phone && d.addr.detail)) {
        wx.showToast({ title: '先选一下收货地址', icon: 'none' });
        return;
      }
      if (d.needAddr && !(d.buyAgree && d.buyAgree.checked)) {
        af.nudge(this, '先勾一下上面的同意', 'agreeFlash', 'payShake');
        return;
      }
      if (d.needAddr && !(await af.agreeEnsure(this, api, 'buyAgree'))) return;

      const rawItems = (d.items && d.items.length) ? d.items : [];
      const backendItems = rawItems.map((it) => {
        const sku = backendSkuId(it);
        return sku ? { skuId: sku, qty: it.qty || 1, options: { spec: it.spec || '' } } : { _bad: it };
      });
      const bad = backendItems.filter((x) => x._bad);
      if (!backendItems.length || bad.length) {
        const names = bad.map((x) => (x._bad && x._bad.name) || '').filter(Boolean).join('、');
        wx.showModal({
          title: '这一单暂时下不了', showCancel: false, confirmText: '知道了',
          content: (names ? '「' + names + '」' : '这一单里有商品') + '还没开放预约。回到商品页点「联系客服」，我们直接帮你安排～',
        });
        return;
      }

      // 买了什么 + 给哪只宠物做；全款实物单再加收货人 / 手机 / 地址（后端 lib/orders.js 校验，并要求有单独同意的记录）。
      const payload = {
        items: backendItems,
        options: { engrave: d.engrave || '' }, // 整单级备注（刻字，单件详情页填）
        // 🔴 以详情页明确选的那只为准，只有没指定时才用页面上显示的那只。
        //    只依赖 d.pet 是不够的：applyPet 依赖 getMe() 成功，网络抖一下就会回落成
        //    本地缓存里的默认宠物 —— 防丢牌印的是特定宠物的二维码，绑错＝做出一块寄错的牌子。
        petId: d.requestedPetId || (d.pet && d.pet.id) || '',
      };
      if (d.needAddr) { payload.name = d.addr.name; payload.contact = d.addr.phone; payload.address = d.addr.detail; }
      const sig = JSON.stringify(payload);

      wx.showLoading({ title: '下单中…', mask: true });
      // 2026-09-19（shop-10）：这一页上已经建过、还没付成的那张单，再点支付就接着付它。
      //   原来每点一次都新建一张：在收银台取消两次，「待付款」里就多出两张一样的、要一张张手动取消。
      //   同一个商户单号、同样的金额再下单，微信返回原来那张付款单，不会重复扣钱。
      //   下单内容变了（换了宝贝 / 改了刻字）才另建一张，旧的那张先取消（后端会先问微信付没付、再关单）。
      //   上一次接着付被微信拒了（stale，见下面 catch）→ 这次也走「先取消旧单、再建新单」，别一直撞同一张。
      const reused = !!(this._pending && !this._pending.stale && this._pending.sig === sig);
      let orderId = '';
      let no = '';
      if (reused) {
        orderId = this._pending.id;
        no = this._pending.no;
      } else {
        if (this._pending) {
          const old = this._pending;
          this._pending = null;
          try {
            await api.cancelOrder(old.id);
          } catch (e) {
            // 409＝上一张其实已经付成了（后端刚问过微信）→ 按已付处理，绝不再建一张让人重复付钱。
            if (e && e.status === 409) { wx.hideLoading(); this.afterPaid(old.no); return; }
            // 其它失败（网络）→ 照样建新单；旧单留在「待付款」里，可以自己取消。
          }
        }
        let res;
        try {
          res = await api.createOrder(payload);
        } catch (e) {
          wx.hideLoading();
          // 428：后端没有这个人当前这一版的同意记录（记录没落地 / 说明刚更新）→ 重新拉：版本变了就取消勾、请用户再看一眼；
          //   没变就照勾着的记一笔，接着下单（只重来一次，绝不在这里打转）。
          if (af.isConsentRequired(e)) {
            if (this._consentRetried) { wx.showToast({ title: '没记上，再点一次', icon: 'none' }); return; }
            if (!(await af.agreeRecheck(this, api, 'buyAgree'))) return;
            this._consentRetried = true;
            this._paying = false;
            try { return await this.onPay(); } finally { this._consentRetried = false; }
          }
          // 400：收货信息不合格（后端逐条给了人话）→ 让用户换一个地址
          if (e && e.status === 400 && e.message) {
            wx.showModal({ title: '收货信息有点问题', content: e.message, showCancel: false, confirmText: '知道了' });
            return;
          }
          console.warn('[order] 后端下单失败：', e);
          wx.showToast({ title: '下单失败，请重试', icon: 'none' });
          return;
        }
        if (!res || !res.order || !res.order.id) { wx.hideLoading(); wx.showToast({ title: '下单失败，请重试', icon: 'none' }); return; }
        orderId = res.order.id;
        no = res.order.orderNo || '';
        this._pending = { id: orderId, no: no, sig: sig };
      }

      try {
        // 真实支付：拿 JSAPI 参数 → wx.requestPayment
        const pay = await api.payOrder(orderId, 'wechat');
        wx.hideLoading();
        if (!pay || pay.mode !== 'jsapi' || !pay.payParams) { wx.showToast({ title: '支付没能发起，再试一下吧～', icon: 'none' }); return; }
        await new Promise((resolve, reject) => {
          wx.requestPayment(Object.assign({}, pay.payParams, { success: resolve, fail: reject }));
        });
        // 付款成功 → 查单权威确认。只有后端确认 ok 才算成功；到账偶有几秒延迟，重试几次。
        wx.showLoading({ title: '确认中…', mask: true });
        let confirmed = false;
        for (let i = 0; i < 3 && !confirmed; i++) {
          try {
            const ck = await api.confirmOrder(orderId);
            if (ck && ck.ok) { confirmed = true; break; }
          } catch (e) { /* 网络抖动 → 下一轮重试 */ }
          if (i < 2) await new Promise((r) => setTimeout(r, 1500));
        }
        wx.hideLoading();
        this._pending = null; // 已经付过款了，这张单不再拿来接着付
        if (confirmed) {
          this.afterPaid(no);
        } else {
          // 已发起付款但查单暂未 SUCCESS（到账延迟/未付全）→ 绝不伪造成功，引导去订单页稍后同步
          wx.showModal({
            title: '支付确认中', showCancel: false, confirmText: '查看订单',
            content: '已收到你的付款，正在与微信核对到账（偶有几秒延迟）。可在「我的订单」查看，到账后会自动更新为已支付。',
            success: () => wx.redirectTo({ url: '/pages/my-orders/my-orders' }),
          });
        }
      } catch (err) {
        wx.hideLoading();
        if (err && err.errMsg && /cancel/i.test(err.errMsg)) { wx.showToast({ title: '已取消支付', icon: 'none' }); return; }
        console.warn('[order] 支付/确认失败：', err);
        // 接着付的那张单已经不是「待付款」了（别处付掉了 / 取消了）→ 先问一次付没付成，没付成就下次重新建一张。
        if (reused && err && err.status === 409) {
          this._pending = null;
          let paid = false;
          try { const ck = await api.confirmOrder(orderId); paid = !!(ck && ck.ok); } catch (e) {}
          if (paid) { this.afterPaid(no); return; }
          wx.showToast({ title: '这一单刚刚有了变化，再点一次支付', icon: 'none' });
          return;
        }
        // 2026-09-19 复核补：微信拒了这张单的付款（502：放太久付款单过期关掉了 / 其实刚付成了…）→ 下次别再接着付它，
        //   改走「先取消旧单（后端先问微信付没付，付了就按已付处理）、再建新单」。原来不标的话，这一页再怎么点都是「支付未完成」。
        if (this._pending && this._pending.id === orderId && err && err.status === 502) this._pending.stale = true;
        // 真实支付环节失败：绝不伪造成功。提示去订单页，已扣款会由回调自动同步。
        wx.showModal({
          title: '支付未完成', showCancel: false, confirmText: '知道了',
          content: '没有收到支付成功。若你已扣款，订单会稍后自动同步，可在「我的订单」查看。',
        });
      }
    } finally {
      this._paying = false;
    }
  },

  // 跳支付结果页（真实收款成功后）
  afterPaid(no) {
    const d = this.data;
    if (d.fromCart) store.clearCart();
    // ⚠️ 带过去的是【预约金】不是总价——用户刚扣的就是这个数。写成 totalYuan 会在结果页显示
    //    「已支付 ¥399」而他实际只付了 ¥99，是最容易引发客诉的那种错。
    track('pay_success', { stub: false, amount_fen: Math.round(Number(d.depositYuan) * 100), count: d.items.length, deposit: true });
    // deposit=1 只在定制品时传（支付结果页据此决定说哪段话）。
    const q = `status=ok&orderNo=${encodeURIComponent(no)}&amount=${d.depositYuan}&balance=${d.balanceYuan}&deposit=${d.isDeposit ? 1 : 0}`;
    wx.redirectTo({ url: `/pages/pay-result/pay-result?${q}` });
  },
});
