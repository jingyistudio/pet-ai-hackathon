// 分享 sc-exchange · 数据驱动（真实宠物来自本地缓存 + /api/me，回退 DEMO 仅限无宠物）
const api = require('../../utils/api');
const store = require('../../utils/store');
const { track } = require('../../utils/track');
const { getPetById } = require('../../utils/official-pets');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

// 占位（getMe 拿到真实宠物前）：用官方咪咪，不再页内写死 ISFP（§7.1）。
const MIMI = getPetById('mimi');
const DEMO_PET = {
  name: MIMI.name,
  avatar: '/assets/mimi-avatar.png',
  persona: MIMI.persona,
};
// 二维码加载前/失败的装饰占位点阵（5×5，非真实二维码）；真码就绪后用 qrImage 覆盖。
const QR = [1,1,1,0,1, 1,0,1,0,1, 1,1,0,1,1, 0,1,1,0,1, 1,0,1,1,1];

Page({
  data: { safeTop: 20, pet: DEMO_PET, petLine: '可收藏社交主页', qr: QR, qrImage: '', qrReady: false, qrLoading: false, qrDbg: '', nfcLink: '', nfcReady: false, nfcLoading: false, nfcDbg: '' },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    // 先用本地缓存的真实宠物秒显（避免闪一下官方咪咪），再 getMe 刷新
    const myPet = (store.getMyPet && store.getMyPet()) || null;
    if (myPet && (myPet.avatar || myPet.imageUrl)) this.applyPet(myPet);
    // 立刻用本地已知 id 起跑：缓存过的码「秒显」，没缓存才转圈取——不等 getMe 的网络往返，二维码更快出来
    let localId = (myPet && myPet.id) || '';
    try { if (!localId) localId = wx.getStorageSync('mm_pet_id') || ''; } catch (e) {}
    if (localId) { this.setData({ 'pet.id': localId }); this.loadQr(localId); }
    api.getMe()
      .then((me) => {
        const pet = (me && me.pet) || null;
        if (pet && (pet.avatar || pet.imageUrl)) this.applyPet(pet);
        const id = (pet && pet.id) || localId;
        if (id && id !== localId) this.ensureIdThenQr(id, pet || myPet); // 后端给了不同 id → 以它为准重取
        else if (!localId) this.ensureIdThenQr(id, pet || myPet);        // 本地没 id → 走落库换真 id 流程
      })
      .catch(() => { if (!localId) this.ensureIdThenQr(myPet && myPet.id, myPet); });
    if (localId) this.loadNfcLink(localId);
  },

  // 取码前先确保有「真实后端 petId」：扫码只带一个编号给朋友，朋友手机靠它去后端拉你的主页。
  // 有真 id → 直接取码；本地宠物还没落库(无 id) → 立刻 createPet 落库换真 id(按微信号幂等：已存原样返回)；
  // 都拿不到 → 给清晰提示，绝不发指向官方 mimi 的码(那会让朋友看到咪咪而不是你的宝贝)。
  ensureIdThenQr(id, petForCreate) {
    if (id) {
      try { wx.setStorageSync('mm_pet_id', id); } catch (e) {}
      this.setData({ 'pet.id': id });
      this.loadQr(id);
      return this.loadNfcLink(id);
    }
    const lp = petForCreate || (store.getMyPet && store.getMyPet()) || null;
    if (!lp || !(lp.avatar || lp.imageUrl)) { this.setData({ qrDbg: '还没有主页呀，先给 TA 做一张再来分享吧～' }); return; }
    if (typeof api.createPet !== 'function') { this.setData({ qrDbg: '主页还在准备中，稍等一下再试～' }); return; }
    // 取一张可公网访问(http)的形象图交后端落库；本地临时图传不了 → 留空，至少深链/身份(名字/人格/场景)是对的
    const httpImg = [lp.imageUrl, lp.avatar].find((u) => typeof u === 'string' && u.indexOf('http') === 0) || '';
    api.createPet({ name: lp.name || '我的宝贝', imageUrl: httpImg, species: lp.species || 'cat', persona: lp.persona || {} })
      .then((r) => {
        const newId = r && r.pet && (r.pet.id || r.pet.petId);
        if (!newId) { this.setData({ qrDbg: '主页没能保存，退出小程序重进一下就好啦～' }); return; }
        try { wx.setStorageSync('mm_pet_id', newId); } catch (e) {}
        const p = (store.getMyPet && store.getMyPet()) || lp; if (p) { p.id = newId; if (store.setMyPet) store.setMyPet(p); }
        this.setData({ 'pet.id': newId });
        this.loadQr(newId);
        this.loadNfcLink(newId);
      })
      .catch((e) => { this.setData({ qrDbg: '主页没能保存，稍后再试一次～' }); });
  },

  loadNfcLink(petId) {
    const id = petId || (this.data.pet && this.data.pet.id) || '';
    if (!id || typeof api.getNfcLink !== 'function') return;
    this.setData({ nfcLoading: true, nfcDbg: '' });
    api.getNfcLink(id).then((r) => {
      if (r && r.ready && r.urlLink) {
        this.setData({ nfcLink: r.urlLink, nfcReady: true, nfcLoading: false, nfcDbg: '' });
      } else {
        this.setData({ nfcLoading: false, nfcDbg: (r && r.note) || '链接暂未生成，请稍后再试。' });
      }
    }).catch(() => this.setData({ nfcLoading: false, nfcDbg: '网络有点慢，请稍后再试。' }));
  },

  // 拉真实可扫小程序码（扫码直达该宠物 visitor 主页，与 NFC/复制链接同一落点）；失败/未配置则保留装饰占位。
  loadQr(petId) {
    const id = petId || (this.data.pet && this.data.pet.id) || '';
    if (!id) { this.setData({ qrDbg: '主页还没准备好，稍等一下再试～' }); return; }
    // 防御：若 api 为旧编译缓存(无 getPetQr)，别抛红色崩溃，给可操作提示
    if (typeof api.getPetQr !== 'function') {
      this.setData({ qrDbg: '二维码还在准备中，稍等一下再试～' });
      return;
    }
    // 本地缓存秒显：上次取过的码立即显示，避免每次都等后端→微信往返
    const cacheKey = 'mm_qr_' + id;
    let hasCache = false;
    try { const c = wx.getStorageSync(cacheKey); if (c) { hasCache = true; this.setData({ qrImage: c, qrReady: true, qrDbg: '', qrLoading: false }); } } catch (e) {}
    if (!hasCache) this.setData({ qrLoading: true }); // 没缓存 → 显示「生成中」转圈，而非假点阵
    api.getPetQr(id)
      .then((r) => {
        this.setData({ qrLoading: false });
        if (r && r.ready && r.qrImage) {
          this.setData({ qrImage: r.qrImage, qrReady: true, qrDbg: '' });
          try { wx.setStorageSync(cacheKey, r.qrImage); } catch (e) {} // 存起来，下次秒显
          return;
        }
        if (hasCache) return; // 已有可用缓存码 → 后台刷新失败不打扰
        // 没出码：把后端给的原因透出来(临时体检线)，便于一眼看出是「未配置/未就绪」还是别的
        const why = (r && (r.errmsg || r.note)) || '后端返回未就绪';
        this.setData({ qrDbg: '二维码还没准备好，稍后再打开这页试试～' });
      })
      .catch((e) => {
        this.setData({ qrLoading: false });
        if (!hasCache) this.setData({ qrDbg: '网络有点慢，二维码稍后再试～' });
      });
  },

  applyPet(pet) {
    if (!pet) return;
    const persona = pet.persona || {};
    const tag = [persona.type, persona.name].filter(Boolean).join(' ');
    this.setData({ pet: Object.assign({}, pet, { avatar: pet.avatar || pet.imageUrl || '' }), petLine: (tag ? tag + ' · ' : '') + '可收藏社交主页' });
  },

  // 最底层时回自己家（2026-09-19 · M-BACK）：有宝贝 → 宠物房（和原来一样）；没有 → 首页，不再先进宠物房再被弹回。
  onBack() { require('../../utils/home-nav').backOrHome(); },
  // 预览访客效果时带 petId，让 visitor.onLoad 拉真实主页而非回退 DEMO
  onPreview() {
    // from=preview：visitor 直接渲染本地「我的宠物」，无需 id；故不再用 mimi 兜底
    const id = (this.data.pet && this.data.pet.id) || '';
    wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + id + '&from=preview' });
  },
  // 复制给聊天/运营说明用的文案；NFC Tools 请使用下方「复制 NFC 链接」。
  onCopy() {
    const pet = this.data.pet || {};
    const name = pet.name || '我家宝贝';
    const text = '「' + name + '」的专属主页在 宠小传 等你看～打开微信搜小程序「宠小传」，进去搜 TA，或让我把主页直接分享给你';
    wx.setClipboardData({ data: text, success: () => wx.showToast({ title: '文案已复制', icon: 'none' }) });
  },
  onCopyNfcLink() {
    if (!this.data.nfcLink) {
      wx.showToast({ title: this.data.nfcDbg || '链接还没准备好', icon: 'none' });
      return;
    }
    wx.setClipboardData({ data: this.data.nfcLink, success: () => wx.showToast({ title: '链接已复制', icon: 'success' }) });
  },
  onNfc() { tabNav.goTab('shop'); }, // 商店是底栏标签页（2026-10-20）：switchTab，别的标签页留着（reLaunch 会全清掉、下次切每格又要等）

  // 微信会话分享（右上角胶囊 / 分享菜单触发）：带真实 petId 直达访客主页；无 id 退邀请卡。回报纯社交（红线）
  onShareAppMessage() {
    const pet = this.data.pet || {};
    const id = pet.id;
    track('share_to_chat', { source: 'share_page' });
    const img = (pet.avatar && pet.avatar.indexOf('http') === 0) ? pet.avatar : '';
    if (!id) {
      return { title: '我给我家宝贝做了张专属主页，你也来做一张～', path: '/pages/home/home?from=share', imageUrl: img };
    }
    return {
      title: '认识一下 ' + (pet.name || '我家宝贝'),
      path: '/pages/visitor/visitor?petId=' + id + '&from=share',
      imageUrl: img,
    };
  },
  // 朋友圈卡已收掉（2026-09-19 · M-SHARE）：朋友圈只能落回这一页本身，而这一页只会显示【打开的人自己】的宠物（或官方咪咪），
  //   朋友点开看不到卡上那只。菜单由 utils/share.js 的 NO_TIMELINE_ROUTES 藏起来；万一老基础库藏不住，
  //   全局兜底卡是不点名任何宠物的通用卡。要发朋友圈，去「朋友看到的样子」（visitor）那页发。
});
