// 商品详情 sc-product · 成熟电商交互（对齐 小红书 / 淘宝）：
//   详情页 = 大图为主 + 卖点（只看不选）；点「加入购物车 / 立即购买」才弹出「规格弹层」选规格+数量；
//   收货地址 / 联系方式留到「结算」收集。规格选项各带产品图/价格，选时弹层内的图与价实时切换。
const store = require('../../utils/store');
const api = require('../../utils/api');
const { track } = require('../../utils/track');
const { getProduct } = require('../../utils/products');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 联系客服＝微信原生客服（wxml 里的 <button open-type="contact">）。2026-10-18 起不再让用户去加客服微信。

// 2026-08-10 起商店不再有「我想要这个」意向登记，统一改成「找客服定制」（见下方 _openService 的整段说明）。
// 版本判断同社交页(getAccountInfoSync)，release=正式版。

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
    // 🧾 预约金模式（2026-08-18）：体验版和正式版**一视同仁**都能下单付预约金，不再按版本分流。
    //    payable=false（后端没这个 SKU / 被锁）时才回落到「找客服定制」半屏，是兜底不是主路径。
    payable: false,     // 这件商品能不能在小程序里下单
    isDeposit: false,   // true=定制品(先付预约金) / false=标准品(全款直购)
    payYuan: '',        // 按钮上显示"这一下要付多少"——别让用户点下去才知道
    p: null,
    sel: {},            // { 规格组key: 选中label }
    qty: 1,
    curImg: '',         // 弹层内随规格切换的图
    curPriceFen: 0,
    curPriceYuan: '0',
    curPriceLabel: '',
    specLabel: '',
    showSku: false,     // 规格弹层开关
    showService: false, // 客服半屏开关（「找客服定制」→ 直接在小程序里联系客服）
    servicePicked: '',  // 用户已挑好的规格/毛孩子，展示在半屏里提示他一起告诉客服
    skuMode: '',        // 'cart' | 'buy'
    // ── 「看我的版本」个性化 mockup ──
    canMock: false,     // 该商品是否支持个性化(有 mockupSku)
    petName: '',        // 当前用户宠物名(无则空)
    myImg: '',          // 生成好的「我的宠物」效果图 URL
    mockState: 'idle',  // idle | loading | done | error
    showMine: false,    // 主图显示「我的版本」还是官方样品
    mockChecking: false,// 进页静默查"是否已做过"中（避免按钮闪一下）
    // ── 多宠物：给谁定制这个（用户有 ≥2 只宠物时才出现切换条）──
    pets: [],           // [{ id, name, avatar }] 用户的宠物列表（来自 /api/me）
    selectedPetId: '',  // 当前正在预览的是哪只
    showPetSwitch: false,// 是否显示切换条（≥2 只才显示）
    // ── gallery 版（名片牌）：4:5 产品图 + 「制作给哪位毛孩子」选择 ──
    gIndex: 0,          // 当前轮播下标（驱动分页圆点）
  },

  onLoad(query) {
    // 全封闭邀请制大门：商品页可被分享深链直达(绕过 home/pet)，深链兜底判一次；开关关(默认)时零动作。
    try { require('../../utils/circle').guardGate('product'); } catch (e) {}
    query = query || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    let p = getProduct(query.id) || getProduct('nfc_kit');
    // 身份牌权益里「一块牌，一个家」只在入场券开关开着时出现（首页 F 六.1）；拷一份再筛，别改 products.js 里那份共用的
    if ((p.highlights || []).some((h) => h && h.entryOnly)) {
      let on = false;
      try { on = require('../../utils/entry-gate').ticketOn(); } catch (e) {}
      p = Object.assign({}, p, { highlights: p.highlights.filter((h) => h && (!h.entryOnly || on)) });
    }
    const sel = {};
    (p.specGroups || []).forEach((g) => { if (g.opts && g.opts[0]) sel[g.key] = g.opts[0].label; });
    // 当前用户宠物（本地缓存秒取，决定「看我的版本」是否可点）
    let pet = null;
    try { pet = store.getMyPet(); } catch (e) {}
    const petId = (pet && (pet.id || pet.petId)) || '';
    const hasPetImg = !!pet && !!(pet.id || pet.imageUrl || pet.avatar);
    // ① 先读本地缓存：这只宠物的这个周边做过 → 立刻显示自己那张（不调后台、不重新生成）
    const local = (p.mockupSku && hasPetImg) ? store.getMockup(petId, p.mockupSku) : '';
    const willPeek = !!p.mockupSku && hasPetImg && !local; // 本地没有，才去后台静默查（跨设备/换机时）
    this.setData({
      safeTop: top, p, sel, qty: 1,
      // 停售品（salesStopped，2026-10-04 商店下架）一律不给下单按钮、走「找客服定制」——
      //   ⚠️ payable 只看前端映射，后端 leadOnly 改了这里不会自己变，所以要单独挡。
      payable: !p.salesStopped && !!backendSkuId({ id: p.id }),
      // 有预约金字段＝定制品(要出效果图、要跟客服确认款式)；没有＝标准品，直接全款买。
      isDeposit: !!p.depositFen,
      payYuan: p.depositFen ? (p.depositYuan || '') : (p.priceYuan || ''),
      canMock: !!p.mockupSku,
      petName: (pet && pet.name) || '',
      selectedPetId: petId,
      myImg: local || '',
      showMine: !!local,
      mockState: local ? 'done' : 'idle',
      mockChecking: willPeek,   // 要静默查时先压住 CTA，查完再决定
    }, () => this._recompute());
    this._pet = pet || null;
    this._petId = petId;
    track('product_view', { source: 'shop', sku: p.id });
    // ② 本地没有才去后台静默查（只取不生成、不花钱）
    if (willPeek) this._peekMockup(pet, p.mockupSku);
    // ③ 多宠物：拉「我的宠物」列表，≥2 只才显示「给谁定制」切换条。
    //   2026-09-19（shop-11）：原来只在能「看我的版本」时才拉（mockupSku）——那个功能关掉后（MERCH_MOCKUP_ENABLED=false）
    //   「给谁定制」跟着没了，多宠家庭想给第二只做手办，结算页只能固定第一只。现在定制品（非名片牌版）都拉。
    if (!p.gallery) this._loadPets(petId);
    // ④ gallery 版（名片牌）：预加载 4:5 产品图（本地图，切换无白屏）。
    //   2026-09-27 起这里不再初始化「制作给哪位毛孩子」——牌是空白件、收到自己绑，页面不问了（见 wxml 那条注释）。
    if (p.gallery && p.gallery.length) {
      p.gallery.forEach((src) => { try { wx.getImageInfo({ src }); } catch (e) {} });
    }
  },

  // gallery 轮播：滑动同步分页圆点
  onGallerySwipe(e) { this.setData({ gIndex: e.detail.current }); },
  // 点分页圆点 → 跳到那一张
  onDot(e) { const i = parseInt(e.currentTarget.dataset.i, 10) || 0; if (i !== this.data.gIndex) this.setData({ gIndex: i }); },

  // 多宠物：拉「我的宠物」列表（≥2 只才显示切换条）。默认选中进页时那只（defId）。
  //   列表来自 /api/me 的 pets[]；失败 / 只有 1 只 → 不显示切换条，行为与从前完全一致。
  async _loadPets(defId) {
    let me = null;
    try { me = await api.getMe(); } catch (e) { return; }
    if (this._dead || !me) return;
    const list = (Array.isArray(me.pets) && me.pets.length) ? me.pets : (me.pet ? [me.pet] : []);
    const pets = list.filter((p) => p && p.id).map((p) => ({
      id: p.id,
      name: p.name || '我的宝贝',
      avatar: p.avatar || p.imageUrl || '',
    }));
    if (pets.length < 2) return; // 只有一只（或没有）→ 不出切换条，保持原样
    this._petsRaw = list;        // 存原始形状（带 imageUrl），切换时生成 mockup 要用
    const sel = pets.some((p) => p.id === defId) ? defId : pets[0].id;
    this.setData({ pets, showPetSwitch: true, selectedPetId: sel });
    // 默认选中的不是进页那只（通常相等）→ 切过去，显示 TA 的成品/按钮
    if (sel !== this._petId) {
      const raw = list.find((p) => p && p.id === sel);
      if (raw) this._switchToPet(raw);
    }
  },

  // 点某只宠物 → 预览「TA 做成这个」的样子（切到 TA 已做好的成品；没做过则回到「看看 TA 做成这个」按钮）。
  onPickPet(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || id === this.data.selectedPetId) return;
    if (this.data.mockState === 'loading') { wx.showToast({ title: '定制中，稍候再切换', icon: 'none' }); return; }
    const raw = (this._petsRaw || []).find((p) => p && p.id === id);
    if (!raw) return;
    this._switchToPet(raw);
    track('mockup_switch_pet', { sku: this.data.p.id, petId: id });
  },

  // 切到某只宠物（pet 为 /api/me 原始形状，带 imageUrl）：读本地缓存秒显 TA 的成品；
  //   没有则回到「看看 TA 做成这个」+ 静默查后台（跟进页首次加载同一套逻辑，键都带 petId 互不覆盖）。
  _switchToPet(pet) {
    const sku = this.data.p && this.data.p.mockupSku;
    const petId = (pet && (pet.id || pet.petId)) || '';
    const hasPetImg = !!pet && !!(pet.id || pet.imageUrl || pet.avatar);
    const local = (sku && hasPetImg) ? store.getMockup(petId, sku) : '';
    const willPeek = !!sku && hasPetImg && !local;
    this._pet = pet;
    this._petId = petId;
    this.setData({
      selectedPetId: petId,
      petName: (pet && pet.name) || '',
      myImg: local || '',
      showMine: !!local,
      mockState: local ? 'done' : 'idle',
      mockChecking: willPeek,
    }, () => this._recompute());
    if (willPeek) this._peekMockup(pet, sku);
  },

  // 后台静默查"是否已做过该周边"，做过就显示并写入本地缓存（checkOnly：只取不生成）
  async _peekMockup(pet, sku) {
    const pid = (pet && pet.id) || ''; // 捕获这次查的是哪只，避免查回来时用户已切走 → 写错键/显示到别只
    try {
      const r = await api.request('/api/genai/image', {
        method: 'POST', data: { mode: 'mockup', productType: sku, petId: pid, imageUrl: (pet && (pet.imageUrl || pet.avatar)) || '', checkOnly: true },
      });
      if (this._dead) return;
      if (r && r.url) store.setMockup(pid, sku, r.url); // 无论是否还停在这只，都写到「这只的键」缓存
      if (this._petId !== pid) return;                  // 用户已切到别只 → 不动当前显示
      if (r && r.url) this.setData({ myImg: r.url, mockState: 'done', showMine: true, mockChecking: false }, () => this._recompute());
      else this.setData({ mockChecking: false });
    } catch (e) { if (this._petId === pid) this.setData({ mockChecking: false }); }
  },
  // 「我的版本」图加载失败（如临时地址过期）→ 清本地缓存、回退到样品 + CTA
  onMyImgError() {
    if (!this.data.showMine || !this.data.myImg) return;
    try { store.setMockup(this._petId, this.data.p.mockupSku, ''); } catch (e) {}
    this.setData({ myImg: '', showMine: false, mockState: 'idle' });
  },

  // 「看看我家 XX 做成这个」：拿用户宠物 → 后端双图 mockup → 主图换成他自己的
  async onTryMine() {
    if (this.data.mockState === 'loading') return;
    if (this.data.myImg) { this.setData({ showMine: true }); return; } // 已生成，直接切「我的版本」
    this._runMockup(false);
  },
  // 重新生成：用 TA【现在的形象】重做一张（换了形象后才需要，主动触发，force 绕过缓存并覆盖旧图）
  onRegenerate() {
    if (this.data.mockState === 'loading') return;
    wx.showModal({
      title: '重新生成', content: '用 TA 现在的形象重新做一张？约 40 秒。',
      confirmText: '重新生成', cancelText: '取消',
      success: (r) => { if (r.confirm) this._runMockup(true); },
    });
  },
  // 生成 mockup（force=true 重做并覆盖缓存；普通进入只生成一次、之后命中缓存）
  async _runMockup(force) {
    let pet = this._pet;
    if (!pet) { try { const me = await api.getMe(); pet = me && me.pet; this._pet = pet; } catch (e) {} }
    if (!pet || (!pet.id && !(pet.imageUrl || pet.avatar))) {
      wx.showModal({ title: '先做一个 TA 的形象', content: '上传一张照片，先生成 TA 的专属形象，就能预览做成周边的样子啦～', confirmText: '去创建', success: (r) => { if (r.confirm) wx.reLaunch({ url: '/pages/home/home' }); } });
      return;
    }
    const sku = this.data.p.mockupSku;
    this._petId = (pet && (pet.id || pet.petId)) || this._petId || '';
    // 重做会覆盖同一存储地址，URL 不变 → 加版本号强制 <image> 重新拉，避免显示旧图
    const bust = (u) => (force && u) ? (u + (u.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now()) : u;
    const done = (u) => { store.setMockup(this._petId, sku, u); this.setData({ myImg: bust(u), mockState: 'done' }, () => this._recompute()); }; // 存干净 URL、显示加版本号、刷新规格弹层图
    this.setData({ mockState: 'loading', showMine: true });
    track('mockup_try', { sku: this.data.p.id, force: !!force });
    try {
      const start = await api.request('/api/genai/image', {
        method: 'POST', data: { mode: 'mockup', productType: sku, petId: pet.id || '', imageUrl: pet.imageUrl || pet.avatar || '', async: true, force: !!force },
      });
      // 缓存命中：后端直接回 url（无 taskId）
      if (start && start.url) { done(start.url); return; }
      const taskId = start && start.taskId;
      if (!taskId) { this.setData({ mockState: 'error', showMine: false }); wx.showToast({ title: '生成失败，稍后再试', icon: 'none' }); return; }
      for (let i = 0; i < 50; i++) {           // mockup ~40-60s，留足轮询(50×1.5s=75s)
        if (this._dead) return;
        await wait(1500);
        const t = await api.request('/api/genai/image?taskId=' + encodeURIComponent(taskId)).catch(() => null);
        if (t && t.status === 'done' && t.url) { done(t.url); track('mockup_done', { sku: this.data.p.id, force: !!force }); return; }
        if (t && t.status === 'error') { this.setData({ mockState: 'error', showMine: false }); wx.showToast({ title: '生成失败，稍后再试', icon: 'none' }); return; }
      }
      this.setData({ mockState: 'error', showMine: false }); wx.showToast({ title: '生成有点慢，稍后再试', icon: 'none' });
    } catch (e) {
      this.setData({ mockState: 'error', showMine: false }); wx.showToast({ title: '网络不太好，稍后再试', icon: 'none' });
    }
  },
  // 主图「我的版本 / 官方样品」切换
  onShowMine() { if (this.data.myImg) this.setData({ showMine: true }); },
  onShowSample() { this.setData({ showMine: false }); },

  onUnload() { this._dead = true; },

  // 选规格 → 重算弹层内的图 / 价 / 展示串
  onSpec(e) {
    const k = e.currentTarget.dataset.k;
    const v = e.currentTarget.dataset.v;
    this.setData({ sel: Object.assign({}, this.data.sel, { [k]: v }) }, () => this._recompute());
  },
  _recompute() {
    const p = this.data.p; const sel = this.data.sel;
    // 有「我的版本」就用它做主图（规格弹层 / 加购 / 立即购买都带上生成图）
    let img = this.data.myImg || p.img, priceFen = p.priceFen, priceYuan = p.priceYuan, priceLabel = '¥' + p.priceYuan;
    const labels = [];
    (p.specGroups || []).forEach((g) => {
      const v = sel[g.key];
      (g.opts || []).forEach((o) => {
        if (o.label !== v) return;
        labels.push(o.label);
        if (!g.compact && o.img) img = o.img;
        if (g.priced && typeof o.priceFen === 'number') {
          priceFen = o.priceFen; priceYuan = o.priceYuan || String(Math.round(o.priceFen) / 100); priceLabel = '¥' + priceYuan;
        }
      });
    });
    // 🔁 排 bug 6-3（2026-10-13）：按钮上那个价跟着规格走——以前进页就定死 ¥29，选了「2 只 ¥39」按钮还写 ¥29（扣的钱是对的）。
    //   定制品按钮上是预约金，不随规格变。
    this.setData({ curImg: img, curPriceFen: priceFen, curPriceYuan: priceYuan, curPriceLabel: priceLabel, specLabel: labels.join(' · '),
      payYuan: p.depositFen ? (p.depositYuan || '') : (priceYuan || '') });
  },
  onQty(e) {
    const d = parseInt(e.currentTarget.dataset.d, 10) || 0;
    this.setData({ qty: Math.max(1, Math.min(99, this.data.qty + d)) });
  },

  // 底栏：加购 / 立即购买 → 先弹规格层（成熟电商交互）
  onOpenCart() { this.setData({ showSku: true, skuMode: 'cart' }); },
  onOpenBuy() { this.setData({ showSku: true, skuMode: 'buy' }); },
  onCloseSku() { this.setData({ showSku: false }); },
  noop() {}, // 吃掉弹层内部点击，避免冒泡到遮罩关闭
  // 体验版「立即购买（测试支付）」：有规格（NFC 套装等）→ 先弹规格层选好，确认时带 spec/qty/价格进结算；
  // 无规格（手办预约金）→ 直接进结算。
  onPreorder() {
    const p = this.data.p;
    // 2026-09-27：名片牌不再有「先选一只、把 petId 带进结算」这条特例——牌是空白件、收到自己绑。
    //   现在它和别的有规格的商品走同一条路：先弹规格层选「做给几只」，再进结算（多只装照样能选）。
    if (p && p.specGroups && p.specGroups.length) {
      this.setData({ showSku: true, skuMode: 'buy' });
    } else {
      wx.navigateTo({ url: '/pages/order/order?id=' + p.id + this._petQuery() });
    }
  },

  // 「给谁定制」选中的那只 → 带到结算页（2026-09-19 · shop-11）。只在出了切换条（≥2 只、来自 /api/me）时才带：
  //   单只 / 列表没拉到时照旧不带，结算页用当前宝贝——别把本地缓存里可能过期的 id 写进订单。
  _petQuery() {
    const id = this.data.showPetSwitch ? this.data.selectedPetId : '';
    return id ? '&petId=' + encodeURIComponent(id) : '';
  },

  // 规格层确认：体验版买/加购模式 → 走支付流（带规格进结算）；其余 = 挑好规格后开客服半屏。
  onSkuConfirm() {
    if (this.data.skuMode === 'buy' || this.data.skuMode === 'cart') { this._skuConfirmPay(); return; }
    this._openService(this.data.specLabel || '');
  },

  // 底栏主按钮「找客服定制」：有规格的商品先弹规格层挑规格（挑好了给客服，省一轮来回问）；其余直接开客服半屏。
  //   2026-09-27：名片牌原来在这里也要先选一只（`_wantTag`）——牌是空白件之后没有意义了，已删，
  //   它现在和别的有规格商品走同一条路（挑「做给几只」）。
  onWant() {
    const p = this.data.p;
    if (p && p.specGroups && p.specGroups.length) {
      this.setData({ showSku: true, skuMode: 'interest' });
    } else {
      this._openService('');
    }
  },

  // 「找客服定制」：打开客服半屏，让用户直接在小程序里联系客服（原生客服按钮）。
  //
  //   原来是「我想要这个」意向登记——弹一句「已记下你的心愿，我们会联系你」就结束。
  //   问题是**我们联系不上他**：后台只存了商品和时间，没有任何界面能看到是谁，商店里也没有
  //   客服入口。那句话是一句我们做不到的承诺。现在改成用户主动来加客服，客服直接对款式、
  //   收款和发货（自助支付要存真实收货地址，而线上库还在境外，见 PAY_GOLIVE_2026-08-10.md）。
  //
  // 后端那条记录**保留**（静默，不再弹提示）：它是「哪个商品有人问」的唯一数据来源，零成本。
  _openService(spec, petId, petName) {
    const p = this.data.p;
    track('merch_interest', { sku: p.id, spec: spec || '', petId: petId || '' });
    const data = { productId: p.id, sku: spec || '' };
    if (petId) { data.petId = petId; data.petName = petName || ''; }
    api.request('/api/merch/interest', { method: 'POST', data }).catch(() => {});
    // 把用户已经挑好的信息带进半屏（也随客服消息卡片一起发过去）—— 客服少问一轮
    const picked = [spec || '', petName ? '做给「' + petName + '」' : ''].filter(Boolean).join(' · ');
    this.setData({ showSku: false, showService: true, servicePicked: picked });
  },
  onCloseService() { this.setData({ showService: false }); },

  // 支付流规格确认：加购留本页 toast / 立即购买带规格进结算。体验版规格层（skuMode='buy'）走这里；
  // v2 接通正式支付后，底栏加购/立即购买入口也改回这里（代码保留不删）。
  _skuConfirmPay() {
    const p = this.data.p;
    if (this.data.skuMode === 'cart') {
      store.addToCart({ id: p.id, name: p.name, priceFen: this.data.curPriceFen, priceYuan: this.data.curPriceYuan, img: this.data.curImg, spec: this.data.specLabel, qty: this.data.qty });
      track('add_to_cart', { sku: p.id, source: 'detail' });
      this.setData({ showSku: false });
      wx.showToast({ title: '已加入购物车', icon: 'none' });
    } else {
      const q = '&spec=' + encodeURIComponent(this.data.specLabel || '') + '&qty=' + this.data.qty + '&priceFen=' + this.data.curPriceFen + this._petQuery();
      this.setData({ showSku: false });
      wx.navigateTo({ url: '/pages/order/order?id=' + p.id + q });
    }
  },

  // 分享到朋友圈（2026-09-19 · M-SHARE）：朋友圈卡只能带参数、点开落回这一页本身。原来走全局兜底只带 from=timeline，
  //   丢了商品 id → 这页找不到商品就退回防丢牌，分享什么都变成防丢牌。只带商品 id：宝贝、规格这些都不往外带。
  onShareTimeline() {
    const p = this.data.p || {};
    try { track('share_to_timeline', { source: 'product', sku: p.id || '' }); } catch (e) {}
    const card = { title: p.name || 'Moodmold', query: 'id=' + encodeURIComponent(p.id || '') + '&from=timeline' };
    // 复核补（09-19）：朋友圈卡不给图默认是小程序 logo；商品主图是线上的正方形图，正好当封面（本地 /assets 图真机会失效，不用）。
    if (/^https:\/\//.test(p.img || '')) card.imageUrl = p.img;
    return card;
  },

  onCart() { wx.navigateTo({ url: '/pages/cart/cart' }); },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/shop/shop' }) }); },
});
