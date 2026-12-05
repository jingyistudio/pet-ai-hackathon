// 我的 sc-profile(me)
const api = require('../../utils/api');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab）
const store = require('../../utils/store');
const { track } = require('../../utils/track');
const { ASSET_BASE } = require('../../utils/tokens');
const { personaLine } = require('../../utils/official-pets');
const fieldChips = require('../../utils/field-chips'); // 到期红点的「同名只认最新那条」口径（2026-09-19 · M-DUE-LATEST）
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags'); // 「一起照顾的」那组跟家人界面总开关走（排 bug 5-15）
const pageCache = require('../../utils/page-cache');
const A = ASSET_BASE;
const TAG_SUM_AVS = 6; // 总览卡那排小头像最多摆几个，多的写「+N」（390 宽一行放得下 6 个）
//   以前一进来先摆本机存的那一只（不带「已挂牌」）、身份牌那张卡不在，等 /api/me 回来再变成 4 只 + 挂牌 + 总览卡，
//   之后才去问「一起照顾的」（家人名单 → 每只再问一次名字，串着等）——整页分三四下才长全，中间还有「先错后改」。
//   现在：上一次摆好的这几块存在本机（utils/page-cache，按账号），一进来先摆；
//   本机没有（第一次 / 换手机）就先摆骨架，不摆那一只「没挂牌」的；/api/me 首页刚拉过就直接用（getMeCached）；
//   邀请名额 / 交接开没开 / 一起照顾的 晚一步、一起发；从别的页回来，别处没写过东西、也没超过 3 分钟就不重拉。
const CACHE_KEY = 'profile';
const STALE_MS = 3 * 60 * 1000;
const SNAP_KEYS = ['user', 'ccList', 'tagSum', 'petDataDue', 'canAddPet', 'watching', 'boardingOut', 'boardingLine', 'coRaised', 'invite', 'transferAvailable'];

Page({
  data: {
    safeTop: 20,
    ready: false, // 「我的宝贝 / 身份牌」两块有数了（本机快照或 /api/me 回来）；没有之前摆骨架
    user: { name: '宠小传 用户', sub: '宠小传 用户 · 微信已绑定', avatar: A + '/mm-icon-user-v4.png' },
    ccList: [],
    // 身份牌总览（2026-10-14）：以前「TA 的权益」每只一张卡，全收进身份牌页了，这里只剩一张总览。
    //   { show, n, title, go, avs:[{id,img,on}], more, line }；一只自己的宝贝都没有就整块不渲染。
    tagSum: { show: false, n: 0, title: '', go: '', avs: [], more: 0, line: '' },
    watching: [],
    coRaised: [], // 「一起照顾的」：我是家人的那几只（排 bug 5-15）。自己一只没养的家人，以前被同意后没有固定入口回 TA 的页
    boardingOut: [], // 「托人照看中」：我发出去、还开着的照护卡（后端 /api/me boardingOut）。空＝整块不渲染
    boardingLine: '', // 那一行的副标（一张显天数，多张显张数） // 「我帮看的」临时货架(NEXT-2)：帮朋友看的宠物(纯引用)，与自有「我的宝贝」分开摆、空则不渲染
    canAddPet: false, // 多宠物：未满 12 只时显示「＋ 再养一只」
    // 删除前的分岔屏（仅交接白名单开着时出现；见 confirmDeletePet）
    petGo: { show: false, id: '', name: '' },
    transferAvailable: false, // 交接功能开没开：2026-09-28 起人人都开（后台总闸关了才藏，那时删除路一步不变）
    manageMode: false, // 「管理」就地编辑模式：开着时每只宠物右边露出「删除」、点行本身不再切换宠物
    callbackLeft: false, // 「新功能先问你」那一行：这台手机上留过电话没有（onShow 读本机记号，2026-10-20 · 1.4.2 B）
    petDataDue: false, // 养宠数据：有疫苗/驱虫/护理到期项时，入口标红点（口径见 computePetDataDue）
    adminUnlocked: false, // 隐藏管理后台入口：连点头像 5 下解锁（普通用户无感；解锁后本会话有效）
    fbNew: 0,             // 「用户反馈」还没处理的条数（解锁管理后台后才去拉）
    // 邀请朋友（冷启动 §A）：显式入口卡 + 半屏面板。回报仅「稀缺名额 + 社交反馈」，🔴 绝不给生成次数/积分/红包。
    //   与 lib/quota.js 生成额度完全隔离；接口 api.getInviteInfo() 现成（GET /api/invite→{quotaLeft,invitedCount}）。
    showInvite: false,
    invite: {
      quotaLeft: 0, invitedCount: 0,
      sub: '给在乎的人留个位置', // 未拿到数据前的中性副标（.catch 静默退化用它，不显数字、不报错）
      dots: [{ on: false }, { on: false }, { on: false }, { on: false }, { on: false }],
    },
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    // 先摆上一次的（本机快照，按账号）；没有就留着骨架——🔁 以前先摆本机那一只，它不带「已挂牌」、身份牌卡也不在，
    //   等 /api/me 回来才变，是「先错后改」。离线又没快照时，下面 loadMine 的 catch 再退回本机那一只。
    const c = pageCache.read(CACHE_KEY);
    const snap = c ? this._fromSnap(c.v) : null;
    this.setData(Object.assign({ safeTop: top }, snap || {}));
    if (snap) this._mine = snap.ccList || [];
    // 排 bug 低（2026-10-13）：这里不再拉——onShow 紧跟着就会拉一次，以前一进「我的」/api/me 等四个请求各发两遍
  },
  onShow() {
    tabNav.syncTabBar(this); // 底栏亮「我的」（2026-10-19 原生标签）
    tabNav.takeIntent('me');
    if (this.data.manageMode) this.setData({ manageMode: false }); // 离开再回来时退出编辑模式，别让「删除」一直挂着
    // 「新功能先问你」那一行的小字：这台手机上留过没有（那一页存 / 删时记；只是一行小字，不为它多发请求）
    let cbLeft = false;
    try { cbLeft = !!wx.getStorageSync('mm_callback_left'); } catch (e) {}
    if (cbLeft !== !!this.data.callbackLeft) this.setData({ callbackLeft: cbLeft });
    // 新建 / 删除 / 绑牌…都是「写」：别处写过东西或者隔了 3 分钟以上才重拉；否则只按本机记号对一下「使用中」是哪只
    //   （在首页切换宠物不发请求，回来要跟上）。
    if (!this._fetchedAt || !pageCache.fresh(this._fetchedAt, STALE_MS)) this.loadMine();
    else this._syncActive();
  },
  // 快照 → 页面数据：「使用中」那只按本机记号重算（快照里那份可能是切换前的）
  _fromSnap(v) {
    const out = {};
    SNAP_KEYS.forEach((k) => { if (v[k] !== undefined) out[k] = v[k]; });
    if (Array.isArray(out.ccList)) out.ccList = this._withActive(out.ccList);
    out.ready = true;
    return out;
  },
  _withActive(list) {
    const activeId = store.getActivePetId();
    const mine = (list || []).map((m) => Object.assign({}, m, { active: !!m.id && m.id === activeId }));
    if (mine.length && !mine.some((m) => m.active)) mine[0].active = true;
    return mine;
  },
  _syncActive() {
    const ccList = this._withActive(this.data.ccList);
    this._mine = ccList;
    this._set({ ccList });
  },
  // 只把真变了的几块 set 进去（同样的再 set 一遍，列表会整块重排、看着闪一下）
  _set(next) {
    const d = pageCache.changed(this, next);
    if (Object.keys(d).length) this.setData(d);
  },
  _saveSnap() {
    const v = {};
    SNAP_KEYS.forEach((k) => { v[k] = this.data[k]; });
    pageCache.write(CACHE_KEY, v);
  },

  // 拉「我的宠物」全部（多宠物）：/api/me 返回 pets[]，构建列表 + 标出当前在玩的那只。
  loadMine() {
    this._fetchedAt = Date.now();
    // 首页 60 秒内拉过、之后没写过就直接用；正在路上就等同一个（api.getMeCached）
    api.getMeCached(60000).then((me) => {
      const user = Object.assign({}, this.data.user);
      if (me && (me.displayName || me.email)) {
        user.name = me.displayName || '宠小传 用户';
        user.sub = (me.email || '宠小传 用户') + ' · 微信已绑定';
      }
      const pets = (me && Array.isArray(me.pets)) ? me.pets.filter((p) => p && (p.avatar || p.imageUrl)) : [];
      // 「我的账号识别码」面板用：只存内存，不落本地缓存/不上传到别处。
      this._myOpenid = (me && me.openid) || '';
      // 第一屏的几块一次摆好：头部 + 我的宝贝 + 身份牌总览（+ 托人照看 / 我帮看的，都在 /api/me 里、不多发请求）
      this._set(Object.assign({ user, ready: true },
        this.buildMine(pets), this._buildTagSum(pets),
        // 「我帮看的」货架：getMe 顶层独立 watching（已 JOIN token 判活，作废/过期不返回）。
        this.buildWatching(me && Array.isArray(me.watching) ? me.watching : []),
        // 「托人照看中」：老后端不返回这个字段 → 空数组 → 整块不渲染（优雅退化，不报错不占位）
        this.buildBoardingOut(me && Array.isArray(me.boardingOut) ? me.boardingOut : [])));
      this._saveSnap();
      // 「一起照顾的」：/api/me 本来就带着（sharedPets，家人一起养第二期 2026-09-30 起；线上 v122 核过有），直接摆，不再另发两轮请求；老后台没有才晚一步去问
      const shared = (FAMILY_UI_ENABLED && me && Array.isArray(me.sharedPets)) ? me.sharedPets : null;
      if (shared) this._set({ coRaised: shared.filter((p) => p && p.id).map((p) => ({ id: p.id, name: p.name || '一起照顾的', avatar: p.imageUrl || p.poster || '' })) });
      // 晚一步、一起发：不急的几样（都在第一屏下面），别拖住上面那几块
      this._loadLater((pets[0] && pets[0].id) || '', !!shared);
    }).catch(() => {
      if (this.data.ready) return; // 有上一次的就留着上一次的，不退成一只
      const p = store.getMyPet();
      this._set(Object.assign({ ready: true, watching: [] }, this.buildMine(p && p.avatar ? [p] : []))); // 离线/未登录 → 本地兜底单只
    });
    // （顶部「N 次遇见 / N 笔订单」两个计数已随那行一起删掉，对应的 getOrders / getCollections 两个请求
    //   也跟着撤了——每次进「我的」少发两个请求，页面还快一点。）
  },
  // 不急的三样：邀请名额（「带一位朋友进来」那行副标）、交接开没开（只在点删除时用）、一起照顾的。
  //   以前邀请名额和 /api/me 抢着一起发，「一起照顾的」要等 /api/me 回来才问家人名单、再一只一只问名字。
  _loadLater(anyId, coDone) {
    const jobs = [];
    // 「我的邀请名额/已带进来几位」→ 填入口行副标。.catch 静默退化（不显数字、不报错）。
    jobs.push(api.getInviteInfoCached().then((info) => this._applyInvite(info)).catch(() => {}));
    // 顺带问一次交接白名单：放在这儿而不是点删除时才查——不然用户点完删除还要等一次网络，
    //   而且网络慢/失败时会退化成"有时分岔有时不分岔"，比稳定地不分岔更让人困惑。
    //   白名单是按账号的，随便拿一只宠物问即可；失败一律当没开（宁可少一屏，不可误拦删除）。
    if (anyId) jobs.push(api.getPetTransfersCached(anyId).then((r) => this._set({ transferAvailable: !!(r && r.available) })).catch(() => this._set({ transferAvailable: false })));
    if (!coDone) jobs.push(this._loadCoRaised());
    Promise.all(jobs).then(() => this._saveSnap());
  },

  // 把 {quotaLeft:N, invitedCount:M} 换成入口卡副标 + 5 圆点（前 M 个实心=已带进来，其余虚线=还留着的位置）。
  _applyInvite(info) {
    const N = Math.max(0, Number(info && info.quotaLeft) || 0);
    const M = Math.max(0, Math.min(5, Number(info && info.invitedCount) || 0));
    let sub;
    if (N <= 0) sub = '名额已用完 · 已带 ' + M + ' 位好友进来';
    else if (M <= 0) sub = '你还有 ' + N + ' 个名额，给在乎的人留个位置';
    else sub = '你还有 ' + N + ' 个名额 · 已带 ' + M + ' 位进来';
    const dots = [];
    for (let i = 0; i < 5; i++) dots.push({ on: i < M });
    this._set({ invite: { quotaLeft: N, invitedCount: M, sub, dots } });
  },
  openInvite() { this.setData({ showInvite: true }); },
  closeInvite() { this.setData({ showInvite: false }); },

  // 分享卡带 ?invite=<我的userId>：朋友落地(visitor)自动建立邀请关系。仅登录态已知 userId 才带，否则退化普通分享。
  _inviteSuffix() {
    try {
      const uid = wx.getStorageSync('mm_user_id');
      return uid ? ('&invite=' + uid) : '';
    } catch (e) { return ''; }
  },
  // 当前可分享的宠物 id：优先「在玩」的那只，退到本地缓存的当前宠物；都没有→退化成「来做一张」的首页邀请卡。
  _sharePetId() {
    const active = (this._mine || []).find((m) => m.active && m.id && m.id !== 'mine');
    if (active) return active.id;
    const aid = store.getActivePetId();
    if (aid) return aid;
    const lp = store.getMyPet();
    return (lp && lp.id && lp.id !== 'mine') ? lp.id : '';
  },
  // 面板 CTA <button open-type="share"> 触发：显式覆盖成带 &invite= 的分享卡（否则全局兜底只给默认分享）。
  onShareAppMessage() {
    const suffix = this._inviteSuffix();
    const id = this._sharePetId();
    track('invite_sent', { source: 'profile_panel' });
    //   别的页为合规都已经留空（pages/pet onShareAppMessage 2026-07-06 那条）。留空＝微信用当前页截图。
    if (id) {
      return { title: '认识一下我家宝贝', path: '/pages/visitor/visitor?petId=' + id + '&from=share' + suffix, imageUrl: '' };
    }
    return { title: '我给我家宝贝做了张专属主页，你也来做一张～', path: '/pages/home/home?from=share' + suffix };
  },

  // 构建「我的宠物」列表：每只一卡，标出 active=当前在玩的那只（宠物房显示的就是它）。
  buildMine(pets) {
    const activeId = store.getActivePetId();
    const mine = (pets || []).map((pet) => {
      const per = pet.persona
        ? personaLine({ mbti: pet.persona.type, personaName: pet.persona.name })
        : [pet.personaType, pet.personaName].filter(Boolean).join(' · ');
      return {
        name: pet.name || '我的宝贝', sub: per || '专属宠物',
        img: pet.avatar || pet.imageUrl, id: pet.id || 'mine', mine: true,
        active: !!pet.id && pet.id === activeId,
        tagged: !!pet.animUnlocked, // 名字后面「已挂牌」（animUnlocked＝绑着牌，lib/pets.js tag_bound）
        // 会动版的三样（2026-10-19 · 豆豆闪跳）：点这只进首页时一起写进秒开缓存，首页第一屏就摆对（store.setMyPetLite）
        idleWebp: pet.idleWebp || '', idleGif: pet.idleGif || '', poster: pet.poster || '',
      };
    });
    if (mine.length && !mine.some((m) => m.active)) mine[0].active = true; // 没标记过 → 默认第一只是当前
    this._mine = mine;
    // 只算出来交回去，由调用方一次 set（第一屏几块一起出来，不分几下跳）
    return { canAddPet: mine.length < 12, ccList: mine, petDataDue: this.computePetDataDue(mine, pets) };
  },

  // 养宠数据到期红点：读各宠物 health 的疫苗/驱虫/护理「下次到期日」，已过期 60 天内或 14 天内即标红点。
  //   优先用 /api/me 带回的服务器档案（换手机、本地没缓存也能算）；本地改过还没推上去(dirty)时以本地为准。
  // 🔴 2026-09-19（M-DUE-LATEST）：口径和「照顾 TA」页「要按时做的」完全一致，三处以前都漏了：
  //   ① 同名只认日期最新那条（fieldChips.currentDueRecords）——今年补记了新的一针狂犬，去年那条的旧 next 不再算；
  //   ② 过期超过 60 天不再算（和档案页 OVERDUE_FLOOR_DAYS 一样）——以前只有「≤14 天」一头，
  //      任何一条几百天前的老记录都让红点常亮、怎么点都消不掉；
  //   ③ 护理（洗澡 / 剪指甲…）也算——档案页早就在提醒它们了，这里的红点却不亮。
  computePetDataDue(mine, rawPets) {
    try {
      const serverHealth = {};
      (rawPets || []).forEach((p) => {
        if (p && p.id && p.profile && typeof p.profile === 'object' && p.profile.health) serverHealth[p.id] = p.profile.health;
      });
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      let due = false;
      (mine || []).forEach((m) => {
        if (!m || !m.id || m.id === 'mine') return;
        const d = store.getPetData(m.id);
        const h = (d && d.dirty) ? ((d && d.health) || {}) : (serverHealth[m.id] || (d && d.health) || {});
        [h.vaccines, h.deworming, h.cares].forEach((list) => fieldChips.currentDueRecords(list).forEach((r) => {
          const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec((r && r.next) || '');
          if (!mm) return;
          const nd = new Date(Number(mm[1]), Number(mm[2]) - 1, Number(mm[3]));
          const days = Math.round((nd - today) / 86400000);
          if (days <= 14 && days >= -60) due = true;
        }));
      });
      return due;
    } catch (e) { return false; }
  },
  // 「我帮看的」货架：把 getMe.watching 换成卡片（帮 XX 看着 · 还剩 N 天）。数据全实时回源，作废/过期后端已过滤掉。
  // 「一起照顾的」（排 bug 5-15 · 2026-10-13）：我是家人的那几只，点了进 TA 的家人版首页。
  //   自己一只都没养的家人，首页落的是「先做一只」那一页，切换半屏也没有——以前被同意后只能等推送 / 问候才回得去。
  //   和首页切换半屏里那组同一个取法（pages/pet _loadCoRaised）。
  //   🔁 10-14：两段都走 60 秒内存（首页切换半屏刚问过就不再问）；返回一个 Promise，晚一步那批等它一起存快照。
  _loadCoRaised() {
    if (!FAMILY_UI_ENABLED || typeof api.myCoRaisedPets !== 'function') return Promise.resolve();
    return api.myCoRaisedPets().then((mems) => {
      const ids = (mems || []).map((m) => m && m.petId).filter(Boolean);
      if (!ids.length) { this._set({ coRaised: [] }); return null; }
      return Promise.all(ids.map((pid) => api.familyForPetCached(pid)
        .then((r) => (r && r.role === 'member' && r.pet) ? { id: r.pet.id, name: r.pet.name || '一起照顾的', avatar: r.pet.imageUrl || r.pet.poster || '' } : null)
        .catch(() => null))).then((pets) => this._set({ coRaised: pets.filter(Boolean) }));
    }).catch(() => {});
  },
  onCoPet(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    track('profile_co_pet_tap', { petId: id });
    wx.navigateTo({ url: '/pkg-social/pet-view/pet-view?role=family&petId=' + encodeURIComponent(id) }); // 家人版首页走非标签页（2026-10-19）
  },
  buildWatching(list) {
    const now = Date.now();
    const items = (list || []).map((w) => {
      let daysText = '';
      const t = w.expiresAt ? new Date(String(w.expiresAt).replace(' ', 'T')).getTime() : 0;
      if (t) {
        const d = Math.ceil((t - now) / 86400000);
        if (d <= 0) daysText = '照护卡到期了';
        else if (d <= 1) daysText = '今天最后一天照看';
        else daysText = '还剩 ' + d + ' 天';
      }
      return {
        token: w.token, petId: w.petId, name: w.name || 'TA', avatar: w.avatar || '',
        metaText: '帮 ' + (w.ownerName || '朋友') + ' 看着' + (daysText ? ' · ' + daysText : ''),
      };
    });
    return { watching: items };
  },
  // 点货架卡 → 只读照护页(带 token)。绝不接 setActivePetId/宠物房/对外主页/社交页(这不是你的宝贝)。
  onWatchCard(e) {
    const token = (e.currentTarget.dataset && e.currentTarget.dataset.token) || '';
    if (token) wx.navigateTo({ url: '/pages/care/care?token=' + token });
  },
  // 长按货架卡 → 不再帮看（软移除；主人那边不受影响）。
  onWatchManage(e) {
    const token = (e.currentTarget.dataset && e.currentTarget.dataset.token) || '';
    const name = (e.currentTarget.dataset && e.currentTarget.dataset.name) || 'TA';
    if (!token) return;
    wx.showActionSheet({
      itemList: ['不再帮看「' + name + '」'],
      itemColor: '#d65b5b',
      success: (r) => {
        if (r.tapIndex !== 0) return;
        api.unwatchPet(token).then(() => {
          this.setData({ watching: this.data.watching.filter((w) => w.token !== token) });
          wx.showToast({ title: '已移出', icon: 'none' });
        }).catch(() => wx.showToast({ title: '没弄成，稍后再试', icon: 'none' }));
      },
    });
  },
  onCard(e) {
    if (this.data.manageMode) return; // 编辑模式下点行只是想删，不该顺手把宠物切走
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    // 我的宠物 → 切到这只(设为当前在玩的) + 进宠物房。
    if (id && id !== 'mine') {
      store.setActivePetId(id);
      // 顺手把这只写进秒开缓存 → 宠物房进去先显这只、不闪上一只
      const m = (this._mine || []).find((x) => x.id === id);
      try { store.setMyPetLite(Object.assign({ id: id }, m || {})); } catch (e2) {} // 有会动版就一起带上；不知道就不冒充完整（2026-10-19）
    }
    // 首页是底栏标签页（2026-10-19）：switchTab，不再整个小程序重开；首页 onShow 比对「当前在玩的是哪只」、不同就换
    tabNav.goTab('home');
  },
  // 「管理」= 就地编辑模式开关：开着时每行右边露出「删除」，标题右侧变「完成」。
  //   （旧版是弹一屏红色的「删除「X」」列表——一打开满眼删除、还得先认名字，既吓人又难挑，已弃。）
  onManagePets() {
    this.setData({ manageMode: !this.data.manageMode });
  },
  // 编辑模式下点某行右边的「删除」→ 走和长按同一条确认路。catchtap 已挡住冒泡，不会顺手切到这只。
  onDeletePet(e) {
    const d = (e.currentTarget && e.currentTarget.dataset) || {};
    const id = d.id || '';
    if (!id || id === 'mine') { wx.showToast({ title: '这只还没存好，删不了', icon: 'none' }); return; }
    this.confirmDeletePet(id, d.name || 'TA');
  },
  // 长按一只宠物 → 管理(删除)。删除搬到这里统一管(和「＋再养一只」一处)，主页里不再放删除。
  onManagePet(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id || id === 'mine') return; // 本地兜底占位(未落库)不可删
    const m = (this._mine || []).find((x) => x.id === id);
    const name = (m && m.name) || 'TA';
    wx.showActionSheet({
      itemList: ['删除「' + name + '」的资料'],
      itemColor: '#d65b5b',
      success: (r) => { if (r.tapIndex === 0) this.confirmDeletePet(id, name); },
    });
  },
  //   🔴 为什么插在这儿：要送养宠物的人心里的句子是「我不养 TA 了，App 里这只怎么办」——
  //      TA 会去找【删除】，而删除的提示写着「删完就找不回来了」。数字交接这个功能的全部价值，
  //      就漏在那一颗按钮上。我们不需要用户找得到「交接」，我们在他去删除的路上等他。
  //   ⚠️ 只在交接对这个账号开着时才分岔（2026-09-28 起人人都开）；后台总闸关了就原样走删除确认，一步没变。
  //   ⚠️ 不用 wx.showModal 做这一屏：它只有两颗按钮，摆不下「交接 / 收起 / 再想想」三个出口，
  //      而且部分 iOS 真机上 showModal 不回调（transfer.js 已为此踩过）。
  confirmDeletePet(id, name) {
    if (this.data.transferAvailable) { this.setData({ petGo: { show: true, id: id, name: name } }); return; }
    this._reallyDeletePet(id, name);
  },
  // 分岔屏 → 交给新家人
  onGoTransfer() {
    const g = this.data.petGo || {};
    this.setData({ 'petGo.show': false });
    if (!g.id) return;
    wx.navigateTo({ url: '/pkg-shop/transfer/transfer?petId=' + encodeURIComponent(g.id), fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }) });
  },
  // 分岔屏 → 收起这张主页（＝今天原样的删除确认，一个字没改）
  onGoRemove() {
    const g = this.data.petGo || {};
    this.setData({ 'petGo.show': false });
    if (g.id) this._reallyDeletePet(g.id, g.name || 'TA');
  },
  noop() {}, // 面板内点击吃掉冒泡，只有点蒙版才关
  // 「托人照看中」那一行：一张卡就说是谁、还剩几天；多张只说几张（一行摆不下三只名字，
  //   而且真要看细节点进去就有——这一行的职责是"提醒它还开着"，不是列清单）。
  buildBoardingOut(list) {
    const arr = (list || []).filter((x) => x && x.petId);
    const notes = arr.reduce((s, x) => s + (Number(x.notesToday) || 0), 0);
    let line = '';
    if (arr.length === 1) line = notes ? ('朋友今天记了 ' + notes + ' 笔 · 还有 ' + arr[0].daysLeft + ' 天') : ('还有 ' + arr[0].daysLeft + ' 天 · 点这里能看能收回');
    else if (arr.length > 1) line = notes ? (arr.length + ' 张还开着 · 朋友今天记了 ' + notes + ' 笔') : (arr.length + ' 张还开着 · 点这里能看能收回');
    return { boardingOut: arr, boardingLine: line };
  },
  // 点它 → 寄养卡那页（能看还剩几天、能再发一次、能立刻收回，也能看这几天的照看记录）。
  //   多张时先切到今天有人记过的那只，没有就最早到期的那只，免得点进去看到的是另一只的卡。
  onOpenBoarding() {
    const list = this.data.boardingOut || [];
    const first = list.find((x) => Number(x.notesToday) > 0) || list[0];
    if (first && first.petId) { try { store.setActivePetId(first.petId); } catch (e) {} }
    wx.navigateTo({ url: '/pkg-shop/boarding/boarding', fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }) });
  },
  closePetGo() { this.setData({ 'petGo.show': false }); },
  _reallyDeletePet(id, name) {
    wx.showModal({
      title: '删除「' + name + '」？',
      content: '删完就找不回来了，之前分享出去的主页 / 照护卡链接也会一起失效。',
      confirmText: '狠心删除', cancelText: '再想想', confirmColor: '#d65b5b',
      success: (m) => {
        if (!m.confirm) return;
        api.deletePet(id).then(() => {
          if (store.getActivePetId() === id) store.setActivePetId(''); // 删的是当前在玩的 → 清掉,下次默认第一只
          const lp = store.getMyPet(); if (lp && lp.id === id) store.setMyPet(null); // 删的是本地缓存那只 → 清掉
          // 🔴 mm_pet_id / mm_pet_created 这两个本地标记只有「写」没有「擦」：store.setMyPet(null) 里那段
          //    只在 pet.id 存在时才写，传 null 是不清的（store.js 是公共模块，别为这一处去改它）。
          //    不擦干净的后果：底栏「首页」凭它判断这台手机上有没有宠物 → 删光宠物之后每次点首页，
          //    都要先跳进一间空宠物房、等 /api/me 回包才被弹回首页，闪一下（2026-08-07 查出）。
          const rest = (this._mine || []).filter((m) => m && m.id !== id);
          try {
            if (wx.getStorageSync('mm_pet_id') === id) wx.removeStorageSync('mm_pet_id');
            if (!rest.length) {                       // 一只都不剩了才算「这台手机上没有宠物」
              wx.removeStorageSync('mm_pet_id');      // 可能存着更早删掉那只的残留 id，一并擦掉
              wx.removeStorageSync('mm_pet_created');
            }
          } catch (e2) {}
          wx.showToast({ title: '已删除', icon: 'none' });
          this.loadMine();
        }).catch(() => wx.showToast({ title: '删除失败，稍后再试', icon: 'none' }));
      },
    });
  },
  // ＋ 再养一只：走创建流程、显式【新建一只】(createNew，旧的留着)。
  //   出图成本闸门在后端 lib/quota.js——第二只通常就到顶了，届时 generating 页会引导去输码，这里不前置拦。
  onAddPet() {
    wx.navigateTo({ url: '/pages/create/create?createNew=1' });
  },

  // 点身份行：单点=去「主人信息」（原来单独一行的入口已并进这里，点自己的名字去改自己的资料最顺手）；
  // 连点 5 下=解锁隐藏管理后台入口（管理员用，普通用户无感）。
  // 用防抖区分「单点想进主人信息」和「连点想解锁」：每次点先攒计数，350ms 内没有下一次点才当单点跳页；
  // 攒到 5 次直接解锁、不跳页。
  onUser() {
    if (this._adminTapTimer) { clearTimeout(this._adminTapTimer); this._adminTapTimer = null; }
    this._adminTaps = (this._adminTaps || 0) + 1;
    if (this._adminTaps >= 5) {
      this._adminTaps = 0;
      if (!this.data.adminUnlocked) {
        this.setData({ adminUnlocked: true });
        wx.showToast({ title: '管理后台已解锁', icon: 'none' });
        this._loadFeedbackCount(); // 顺手把「用户反馈」还没处理的条数拿回来，别让新反馈躺着没人看见
      }
      return;
    }
    this._adminTapTimer = setTimeout(() => {
      const wasSingle = this._adminTaps === 1;
      this._adminTaps = 0;
      this._adminTapTimer = null;
      if (wasSingle) this.onOwnerInfo();
    }, 350);
  },
  // 隐藏管理后台入口（连点头像 5 下后出现）：
  //   自己点一下就能拿到、复制、发给执行框。openid 只在内存里(_myOpenid，loadMine 时顺路带回)，
  onAdminMyOpenid() {
    const code = this._myOpenid || '';
    if (!code) { wx.showToast({ title: '还没拿到，下拉刷新页面再试一次', icon: 'none' }); return; }
    wx.showModal({
      title: '我的账号识别码',
      content: code,
      confirmText: '复制', cancelText: '关闭',
      success: (m) => { if (m.confirm) wx.setClipboardData({ data: code, success: () => wx.showToast({ title: '已复制，发给执行框即可', icon: 'none' }) }); },
    });
  },
  // 用户反馈收件箱：大家在「设置 → 帮助与反馈」写的话都落在这儿。
  //   计数只在解锁后拉一次（普通用户永远不会触发这个请求）；没配管理员名单/口令时后端回 403，
  //   这里静默吞掉——入口照常显示，点进去那一页会引导输口令。
  onAdminFeedback() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  onAdminCallback() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  _loadFeedbackCount() {
    api.adminFeedbackCount()
      .then((r) => this.setData({ fbNew: (r && r.newCount) || 0 }))
      .catch(() => {});
  },
  onAdminModeration() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  onAdminOrders() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  onAdminStats() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  onAdminProvision() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  onAdminTagMint() { wx.showToast({ title: '演示版未包含此页', icon: 'none' }); },
  // 领取入口：不带 token 进 claim 页 = 直接显示输码界面（claim.js:56）。
  onClaim() { wx.navigateTo({ url: '/pages/claim/claim' }); },

  onPetData() { wx.navigateTo({ url: '/pages/petdata/petdata' }); },
  //   「AI 生成」角标（.hc-ai → onOpenLook）。pet.js 仍认 ?look=1 深链（留门，当前没有页面在用）。

  //   以前「TA 的权益」每只一张卡，4 只就是 4 张。权益卡全挪进身份牌页（pages/tags），这里只剩一张总览：
  //   几只挂上了（animUnlocked＝绑着牌）+ 一排小头像（挂了的带勾）+ 谁还没挂、挂上有什么用。
  //   只算自己的宝贝（/api/me pets），一起照顾的不算。一只都没有就整块不渲染。
  _buildTagSum(pets) {
    const own = (pets || []).filter((p) => p && p.id);
    if (!own.length) return { tagSum: { show: false, n: 0, title: '', go: '', avs: [], more: 0, line: '' } };
    const on = own.filter((p) => p.animUnlocked);
    const off = own.filter((p) => !p.animUnlocked);
    const n = on.length;
    const why = '挂上之后，走丢了别人扫一下就能打给你。';
    let line;
    if (!n) line = why;
    else if (!off.length) line = (own.length > 1 ? '都挂上了。' : '') + '走丢了别人扫一下，就能打给你。';
    else {
      const names = off.map((p) => p.name || 'TA');
      line = (names.length > 3 ? names.slice(0, 3).join('、') + ' 等 ' + names.length + ' 只' : names.join('、')) + '还没挂。' + why;
    }
    // 挂了的排前面，小头像最多 TAG_SUM_AVS 个，多的写 +N
    const ordered = on.concat(off);
    const avs = ordered.slice(0, TAG_SUM_AVS).map((p) => ({ id: p.id, img: p.avatar || p.imageUrl || '', on: !!p.animUnlocked }));
    return { tagSum: {
      show: true, n,
      title: n ? n + ' 只挂上了' : '还没有挂牌',
      go: n ? '看权益' : '看看怎么挂',
      avs, more: Math.max(0, ordered.length - TAG_SUM_AVS), line,
    } };
  },
  onTagSum() {
    track('perks_tap', { k: 'open', n: (this.data.tagSum && this.data.tagSum.n) || 0 });
    this.onTags();
  },
  onTags() { wx.navigateTo({ url: '/pages/tags/tags' }); }, // 身份牌页：每只的权益、解绑 / 挂失、扫牌绑上
  onOrders() { wx.navigateTo({ url: '/pages/my-orders/my-orders' }); }, // 订单：「常用」里的「我的订单」一行
  onOwnerInfo() { wx.navigateTo({ url: '/pages/owner-info/owner-info' }); }, // 主人信息(填一次,寄养/走失都带)：点顶部身份行进
  // 设置：独立页面（原来是底部弹出的系统 action sheet——最多只能放 6 条、多一条整个弹窗都不弹，
  //   样式也和我们自己的界面割裂）。改成页面后条数不再受限、外观统一，附近功能的开关现状也能直接显出来。
  //   隐私政策 / 用户协议 / 账号与隐私（注销 / 删除数据）三条提审必查项都在那一页里。
  onSettings() { wx.navigateTo({ url: '/pages/settings/settings' }); },
  // 「新功能先问你」（2026-10-20 · 1.4.2 B）：自愿留回访电话那一页在 pkg-social（不占主包）
  onCallback() { wx.navigateTo({ url: '/pkg-social/callback/callback' }); },
});
