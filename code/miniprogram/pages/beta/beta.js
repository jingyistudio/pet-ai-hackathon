// 内测码门槛 sc-beta
Page({
  data: { safeTop: 20, code: '', contact: '', wlDone: false, returnTo: '' },

  onLoad(query) {
    // 全封闭邀请制大门(方案A)：兑码是"门内福利"，本页也在门后——未进门的人不该走到这（否则变相"码开门"）。
    try { require('../../utils/circle').guardGate('beta'); } catch (e) {}
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top, returnTo: (query && query.returnTo) || '' });
    // 上次候补没送达后端的（离线/失败），进页静默补发一次
    try {
      const pending = wx.getStorageSync('mm_wl_pending');
      if (pending) this.submitWaitlist(pending);
    } catch (e) {}
    //   它的前提是「没码的人按 default 档（6 张）」，07-28 上了 free 档以后，没码＝free 档（lib/quota.js），
    //   「不用体验码 · 直接开始」已经兑现不了：从朋友分享进来的人次数用完来这儿输码，先被告知「不用码」，
    //   点「直接开始」回生成页立刻又是「次数用完」，像被骗了一次。来这一页的人就是来输码的，不再拦他。
  },

  onCode(e) { this.setData({ code: e.detail.value }); },
  onContact(e) { this.setData({ contact: e.detail.value }); },
  // §3-52 无码先体验 → 与 home 试玩入口统一：直达官方示例宠物（pet?demo=1），不再绕回 home 多点一步
  onDemo() { wx.reLaunch({ url: '/pkg-social/pet-view/pet-view?demo=1' }); }, // 示例房走非标签页（2026-10-19）

  // 内测码真校验闸门（红线⑤：无码/无效码都不得触发真实 AI 出图）：
  //   后端就绪 → 仅 valid===true 放行；valid===false 拒绝。
  //   后端不可达(开发预览/404)或返回结构非预期 → 落本地白名单判定，未知码一律拒绝（绝不"任意非空即放行"）。
  onActivate() {
    const code = (this.data.code || '').trim();
    if (!code) { wx.showToast({ title: '把体验码填在这儿', icon: 'none' }); return; }
    const { request } = require('../../utils/request');
    wx.showLoading({ title: '校验中…', mask: true });
    request('/api/beta/redeem', { method: 'POST', data: { code } })
      .then((r) => {
        wx.hideLoading();
        if (r && r.valid === true) {
          // 2026-09-19 create-12：码是真的，但没比现在的码高（后台不再用低档码覆盖高档码，回 kept）→
          //   说清楚「次数没有变多」，不跳回生成页（跳回去还是「次数用完」），也不把这个码记到本机
          //   （冷启动会把本机的码再兑一次）。老后台不回 kept，照旧放行。
          if (r.kept) { this.kept(r.message); return; }
          // ⚠️ 方案A(EXEC_BRIEF_INVITE_ONLY_GATE)：兑码≠进门——这里【不写】mm_circle_member。
          //   码只是门内福利(生成档/带人额度)，进门凭据只有"被邀请/已有宠物"，由后端 /api/circle 判。
          this.pass(code); return;                                   // 仅后端明确通过才放行
        }
        if (r && r.valid === false) { this.reject(r.message); return; }
        this.localCheck(code);                                       // 返回结构非预期 → 本地白名单，不盲放
      })
      .catch(() => { wx.hideLoading(); this.localCheck(code); });    // 后端不可达 → 本地白名单，不盲放
  },
  // 后端校验未就绪时的成本护栏：仅内置白名单码放行；未知码=无效码=无码（红线⑤）。云托管接 /api/beta/redeem 后以后端为准。
  localCheck(code) {
    const WL = ['DEMO2026', 'DEMOCODE', 'DEMOMIMI', 'DEMOREVIEW', 'DEMOTEST', 'DEMOVIP', 'DEMOAMB', 'DEMOTEAM', 'DEMODEV'];
    if (WL.indexOf(code.toUpperCase()) >= 0) this.pass(code);
    else this.reject();
  },
  kept(msg) {
    wx.showModal({ title: '留着你现在的码', content: msg || '你现在的码额度更高，已经帮你留着啦', showCancel: false, confirmText: '知道了' });
  },
  reject(msg) {
    wx.showModal({ title: '这个码对不上', content: msg || '再核对一下，或在下方留联系方式等新名额', showCancel: false, confirmText: '知道了' });
  },
  // 置「内测已通过」标记：本地持久 + 全局内存，供 create.onGenerate 闸门校验
  pass(code) {
    try { wx.setStorageSync('mm_beta_ok', 1); wx.setStorageSync('mm_beta_code', code); } catch (e) {}
    const app = getApp(); app.globalData = app.globalData || {}; app.globalData.betaOk = true;
    this._enterCreate();
  },
  // 通过后的去向：半路被拦的回生成页续跑，否则进创建页
  _enterCreate() {
    const app = getApp();
    const input = (app.globalData && app.globalData.genInput) || {};
    if (this.data.returnTo === 'generating' && input.photo) {
      wx.redirectTo({ url: '/pages/generating/generating?name=' + encodeURIComponent(input.name || '宝贝') });
      return;
    }
    wx.navigateTo({ url: '/pages/create/create' });
  },
  onWaitlist() {
    const contact = this.data.contact.trim();
    if (!contact) { wx.showToast({ title: '请留个联系方式', icon: 'none' }); return; }
    this.setData({ wlDone: true });   // 本地已收到，先温柔确认；后端提交在下面异步补
    this.submitWaitlist(contact);
  },
  // 候补联系方式落库 POST /api/leads：先存 pending 再发，成功才清；
  // 失败不打扰用户（本地已存），下次进本页 onLoad 自动补发一次。
  submitWaitlist(contact) {
    const { createLead } = require('../../utils/api');
    try { wx.setStorageSync('mm_wl_pending', contact); } catch (e) {}
    createLead({ contact: contact, source: 'beta_waitlist' })
      .then(() => { try { wx.removeStorageSync('mm_wl_pending'); } catch (e) {} })
      .catch(() => {});
  },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }); },
});
