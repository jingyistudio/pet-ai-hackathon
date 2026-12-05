// 「最近的问候」= 社交回音闭环 T-ECHO 第一刀的落点页。
//
// 🔴 这页【不叫「消息」也不能变成消息】：社交类目 2026-08-04 才被删过一次，"消息"容易被审核当私信。
//    本页只呈现「有人来过 / 有人给了心心」，**没有任何回复能力**（不发消息、不私聊、不 @），
//    所有互动只有两个出口：去看那条动态、去看那位朋友的主页。
//
// 三条不能翻的规矩（都写在计划书里，改之前先回去读）：
//   ① 每条的整句人话由后端拼好放在 item.text —— 前端只渲染、绝不再拼一遍（文案在一处收口，
//      否则同一件事在问候页和别处说法不一样）。
//   ② 高亮顺序不能反：先按【旧】水位把「本次新增」的条目渲染出来，渲染完了才推新水位。
//      反了 = 用户点进来看到一片一模一样的灰列表，外面那颗圆点白亮一场。
//   ③ 提示一律【品牌淡紫小圆点】，绝不做红色数字角标（EXECUTION_BOARD 2026-07-19 定：红点永久不做），
//      文案只说「有人来过」，绝不出现「你还没回关 TA」这类催促。
const pageCache = require('../../utils/page-cache');
const api = require('../../utils/api');
const sighting = require('../../utils/sighting');
const store = require('../../utils/store');
const { track } = require('../../utils/track');
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags');
const homeNav = require('../../utils/home-nav');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）
// 照护卡相关的两类问候：点下去去做卡页（看照看记录、收回卡），见 onTapItem。
const CARE_TYPES = ['boarding_open', 'care_note'];
// 家里的事（打卡 / 本领做好了）：点了回 TA 的首页（2026-10-11 · E7 C①，见 onTapItem）；家人发的日常去日常页（排 bug 4-13）。
const HOME_TYPES = ['family_checkin', 'family_post', 'skill_done'];

// 四个筛选栏：内部 key 与后端已读水位的 kind 同名（all / like / follow / comment），
// 切换只在本地过滤已经拉回来的这批，不跳页、不重拉。
const CHIPS = [
  { key: 'all', label: '全部' },
  { key: 'like', label: '心心' },
  { key: 'follow', label: '关注' },
  { key: 'comment', label: '评论' },
];
//   社交减法的开关（后台 SOCIAL_SLIM）前端读不到，所以不看开关、看有没有这类问候：没人再关注了，这一格自然就没了；
//   以前的关注问候在「全部」里照样看得到。正停在「关注」这一格时不藏（免得点着点着格子没了）。
// ⚠️ 循环项的选中态必须每项自带 on 属性重建：class 里去查外部数组，setData 后微信不会重渲染（本仓踩过）。
function chipsOf(kind, items) {
  const hasFollow = (items || []).some((x) => x && x.type === 'follow');
  return CHIPS.filter((c) => c.key !== 'follow' || hasFollow || kind === 'follow')
    .map((c) => ({ key: c.key, label: c.label, on: c.key === kind }));
}

// 时间：后端给 ISO 串。⚠️ 不能直接 new Date(字符串) 了事——非标准格式在 iOS 上会得到 Invalid Date，
// 表现是全列表时间空着却不报错，所以这里做两道解析兜底。
function parseAt(v) {
  if (!v) return 0;
  let t = Date.parse(v);
  if (!isNaN(t)) return t;
  t = Date.parse(String(v).replace(/-/g, '/').replace('T', ' ').replace(/\.\d+/, '').replace('Z', ''));
  return isNaN(t) ? 0 : t;
}

function relTime(iso) {
  const t = parseAt(iso);
  if (!t) return '';
  const diff = Date.now() - t;
  if (diff < 0) return '刚刚';
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
  if (diff < 172800000) return '昨天';
  if (diff < 604800000) return Math.floor(diff / 86400000) + ' 天前';
  const d = new Date(t);
  return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
}

// 一条问候 → 一行的渲染模型。后端字段全部按契约取，缺字段一律安全回落，绝不让一行渲染不出来。
function toRow(raw) {
  if (!raw || !raw.id) return null;
  const actor = raw.actor || null;
  // 头像叠放最多 3 张：优先用后端给的 actors（合并后的多人），只有一个人时回落到 actor 本身。
  let faces = Array.isArray(raw.actors) ? raw.actors.slice(0, 3) : [];
  if (!faces.length && actor) faces = [actor];
  const avatars = faces.map((a, i) => ({ k: (a && a.petId) || ('f' + i), u: (a && a.avatar) || '' }));
  if (!avatars.length) avatars.push({ k: 'ph', u: '' });
  const subject = raw.subject || null;
  return {
    id: String(raw.id),
    type: raw.type || '',
    text: raw.text || '',
    timeText: relTime(raw.at),
    isNew: !!raw.isNew,
    official: !!raw.official,
    avatars,
    // 「也关注 TA」只在后端说可以时才出现（我还没关注 TA、TA 也不是官方）。
    canFollowBack: !!raw.canFollowBack,
    followed: !!(actor && actor.isFollowing),
    busy: false,
    muted: false,          // 举报成功后就地置灰
    actorPetId: (actor && actor.petId) || '',
    actorName: (actor && actor.name) || '',
    // ⚠️ 拉黑要的是「人」的 id，不是宠物 id。后端如果没带，长按菜单里就不出现拉黑那一项（不猜、不瞎传）。
    actorUserId: (actor && (actor.userId || actor.ownerId)) || raw.actorUserId || '',
    postId: (subject && subject.postId) || '',
    thumb: (subject && subject.image) || '',
    // 照护卡那两类点下去去做卡页（2026-09-15），要知道是哪只。
    petId: raw.petId || '',
    // 点下去真有地方可去才给按压反馈；两样都没有的合并条（"还有 N 位朋友…"）保持安静，别假装可点。
    tappable: !!((subject && subject.postId) || (actor && actor.petId) || ((CARE_TYPES.indexOf(raw.type) >= 0 || HOME_TYPES.indexOf(raw.type) >= 0) && raw.petId)),
  };
}

Page({
  data: {
    safeTop: 20,
    socialUiEnabled: SOCIAL_UI_ENABLED,
    kind: 'all',
    chips: chipsOf('all', []),
    items: [],       // 已拉回来的全量（真值）
    viewItems: [],   // 当前筛选后用于渲染
    loading: true,   // 首屏骨架
    loadingMore: false,
    noMore: false,
    loadError: false,
    hasPet: false,
    myPetName: '',
  },

  onLoad() {
    // 从微信服务通知点进来的（订阅消息：场景 1014 / 1107）：返回不走 navigateBack——小程序在后台挂着时，
    //   栈里还是上次那几页，一返回落到不相干的旧页（排 bug 低 · 2026-10-13）。这种直接回自己家。
    try {
      const o = (wx.getEnterOptionsSync && wx.getEnterOptionsSync()) || {};
      this._fromPush = [1014, 1107].indexOf(Number(o.scene)) >= 0;
    } catch (e) { this._fromPush = false; }
    let top = 20;
    try {
      const info = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (info.statusBarHeight) top = info.statusBarHeight;
    } catch (e) {}
    // 🔴 页面级早退：这一版不申报社交类目时，本页整块不渲染社交内容、也不打任何社交接口
    //    （照 pkg-social/social/social.js 的写法；恢复见 utils/build-flags.js）。
    if (!SOCIAL_UI_ENABLED) { this.setData({ safeTop: top, loading: false }); return; }
    this._read = {};       // 本次进页面已经推过水位的栏目，别重复 POST
    this._cursor = '';
    const mine = this._readMyPet();
    // 🔁 2026-10-14 页面加载提速：上一次那一屏先摆（本机快照，按账号；「新」那道标都去掉——上次已经看过了），
    //   后台悄悄刷新。以前每次都是 4 行灰的、等列表回来才出。
    const c = pageCache.read('inbox');
    const items = (c && Array.isArray(c.v.items)) ? c.v.items.map((x) => Object.assign({}, x, { isNew: false, busy: false })) : [];
    this.setData({ safeTop: top, hasPet: mine.hasPet, myPetName: mine.name, items }, () => { if (items.length) this._applyFilter(); });
    track('inbox_view');
    this.load();
  },

  onShow() {
    if (!SOCIAL_UI_ENABLED) return;
    // 从主页/动态返回时刷新；首次进入由 onLoad 拉，别拉两遍。
    // 🔁 2026-10-14：别处写过东西（关注了、点了心…）或者隔了 1 分钟以上才重拉，不是每回来一次就拉一次。
    if (this._shownOnce && !pageCache.fresh(this._fetchedAt, 60000)) { this._read = {}; this.load(); }
    this._shownOnce = true;
  },

  // 本地已知的「我的宠物」：只读缓存，空态那个分享按钮不值得再发一次网络请求（同 social.js 判据）。
  _readMyPet() {
    const pet = (store.getMyPet && store.getMyPet()) || null;
    let id = (pet && pet.id) || '';
    let created = false;
    try { if (!id) id = wx.getStorageSync('mm_pet_id') || ''; } catch (e) {}
    try { created = wx.getStorageSync('mm_pet_created') === 1; } catch (e) {}
    return { pet, id, name: (pet && pet.name) || '', hasPet: !!(id || created || (pet && (pet.avatar || pet.imageUrl))) };
  },

  // ── 拉数据 ──────────────────────────────────────────────────────────────
  load() {
    if (this._loading) return;
    this._loading = true;
    this._cursor = '';
    this._fetchedAt = Date.now();
    this.setData({ loading: true, loadError: false, noMore: false });
    api.getInbox().then((r) => {
      const rows = ((r && r.items) || []).map(toRow).filter(Boolean);
      this._cursor = (r && r.nextCursor) || '';
      pageCache.write('inbox', { items: rows.slice(0, 30) });
      this.setData({ items: rows, loadError: false, noMore: !this._cursor }, () => {
        this._applyFilter();
        // ✅ 顺序：列表（含「本次新增」高亮）已经渲染出来了，这才去推新水位。
        //   🔁 2026-10-14：一条新的都没有就不推（以前每回来一次都 POST 一次）。
        if (rows.some((x) => x.isNew)) this._pushRead(this.data.kind);
      });
    }).catch(() => {
      if (!this.data.items.length) this.setData({ loadError: true });
    }).then(() => {
      this._loading = false;
      this.setData({ loading: false });
    });
  },

  onReachBottom() {
    if (!SOCIAL_UI_ENABLED) return;
    if (this._loading || this.data.loadingMore || this.data.noMore || !this._cursor) return;
    this.setData({ loadingMore: true });
    api.getInbox(this._cursor).then((r) => {
      const rows = ((r && r.items) || []).map(toRow).filter(Boolean);
      this._cursor = (r && r.nextCursor) || '';
      const seen = {};
      const merged = this.data.items.concat(rows).filter((x) => {
        if (seen[x.id]) return false;
        seen[x.id] = 1;
        return true;
      });
      this.setData({ items: merged, noMore: !this._cursor }, () => this._applyFilter());
    }).catch(() => {
      wx.showToast({ title: '没翻出更早的，稍后再来看看', icon: 'none' });
    }).then(() => this.setData({ loadingMore: false }));
  },

  onRetry() { this.load(); },

  // ── 筛选：只过滤，不跳页、不重拉 ────────────────────────────────────────
  onSwitchChip(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.kind) return;
    const chips = chipsOf(key, this.data.items);
    this.setData({ kind: key, chips }, () => {
      this._applyFilter();
      // 同样先渲染再推水位：各自清各自的那一栏。
      this._pushRead(key);
    });
  },

  _applyFilter() {
    const kind = this.data.kind;
    const list = this.data.items || [];
    const viewItems = kind === 'all' ? list.slice() : list.filter((x) => x.type === kind);
    this.setData({ viewItems, chips: chipsOf(kind, list) }); // 列表变了（首屏 / 翻更早的）→「关注」那格跟着有没有
  },

  // 推已读水位。all 会把三栏一起清掉，所以推过 all 之后其余三栏不必再推。
  _pushRead(kind) {
    const k = kind || 'all';
    if (!this._read || this._read[k] || this._read.all) return;
    this._read[k] = true;
    api.readInbox(k).then(() => {
      if (k === 'all') { this._read.like = true; this._read.follow = true; this._read.comment = true; }
      this._clearUnreadCache(k);
    }).catch(() => {});
  },

  // 顺手把全局未读缓存清零，免得用户看完退出来、底部那颗小圆点还亮着（缓存 60s）。
  // 只做「清零」这一个动作，永远不会凭空造出未读；宿主没有这个字段时是一次无害的写入。
  _clearUnreadCache(kind) {
    if (kind !== 'all') return;
    try {
      const app = getApp();
      if (app && app.globalData) app.globalData.mmInboxUnread = { n: 0, capped: false, at: Date.now() };
    } catch (e) {}
  },

  // ── 点一条 ──────────────────────────────────────────────────────────────
  // 有那条动态就去动态详情；否则去 TA 的主页；两样都没有（比如"还没做主页的朋友"合并条）就不响应。
  onTapItem(e) {
    const row = (this.data.viewItems || [])[e.currentTarget.dataset.i];
    if (!row) return;
    // 照护卡那两类（朋友打开了卡 / 朋友记了一笔）→ 做卡页：那里看得到这几天的照看记录，也能收回卡（2026-09-15）。
    //   原来这两条点下去没反应——「朋友打开了你留的照护卡」一直是条死胡同。
    if (CARE_TYPES.indexOf(row.type) >= 0 && row.petId) {
      track('inbox_item_tap', { type: row.type });
      try { store.setActivePetId(row.petId); } catch (err) {}
      wx.navigateTo({ url: '/pkg-shop/boarding/boarding?from=inbox' });
      return;
    }
    // 〔2026-10-11 · E7 C①〕家里的事（打卡 / 本领做好了）→ 回 TA 的首页。
    //   问候页现在从首页左上角铃铛进来，回去就是 navigateBack 的那一页；但也可能是从微信推送直接打开的，所以按宠物重开首页。
    //   收件人可能是主人，也可能是家人（别人家的 TA）：先问一下自己是谁（myRoleForPet），家人走家人版首页。
    // 🔁 排 bug 4-13（2026-10-13）：「家人发了一条日常」→ 日常页，先只看这一只。以前回首页带 focus=feed，
    //   可首页那段日常流 10-12 已经搬去底部「日常」那一格，首页不认这个参数，落下去什么也看不到。
    //   日常页自己会把一起养的那只也列进来（myCoRaisedPets），主人、家人都走这一条。
    if (row.type === 'family_post' && row.petId) {
      track('inbox_item_tap', { type: row.type });
      tabNav.goTab('daily', { petId: row.petId }); // 日常是底栏标签页（2026-10-19）：先只看这一只走意图
      return;
    }
    if (HOME_TYPES.indexOf(row.type) >= 0 && row.petId) {
      track('inbox_item_tap', { type: row.type });
      const pid = encodeURIComponent(row.petId);
      // 排 bug 低（2026-10-13）：已经被移出 / 自己退出的家人点旧问候——以前不认得是谁就把「当前在看的」悄悄换成那只，
      //   回首页又落不上（不是自己的），只好退回第一只，看起来像点了没反应。现在：后台明确说「不是你的、也不是你家人的」（404）
      //   就说一句、留在这页；网络没通（分不清）照旧回首页，但不动「当前在看的」。
      api.familyForPet(row.petId).then((r) => (r && r.role) || '').catch((e) => (e && e.status === 404 ? 'none' : '')).then((role) => {
        if (role === 'member') { wx.navigateTo({ url: '/pkg-social/pet-view/pet-view?role=family&petId=' + pid }); return; } // 家人版首页走非标签页（2026-10-19）
        if (role === 'none') { wx.showToast({ title: '现在看不到 TA 了', icon: 'none' }); return; }
        if (role === 'owner') { try { store.setActivePetId(row.petId); } catch (err) {} }
        // 首页是底栏标签页（2026-10-20 补）：以前 reLaunch 带 ?petId= 过去——标签页 reLaunch 不能带参数，还会把常驻的标签页清掉。
        //   「当前在看的」上一行已经换好，首页 onShow 比对、不同就换；同一只就重拉一次（家人刚打了卡 / 记了一笔，回去要看到）
        tabNav.goTab('home', { reload: 1 });
      });
      return;
    }
    // 路人告诉你在哪里看到了 TA（2026-10-19）：点开直接在微信地图里看那个位置；位置过期删了就不响应
    if (row.type === 'sighting') {
      if (row.sighting) { track('inbox_item_tap', { type: row.type }); sighting.openOnMap(row.sighting); }
      return;
    }
    if (row.postId) {
      track('inbox_item_tap', { type: row.type });
      wx.navigateTo({ url: '/pages/post/post?id=' + encodeURIComponent(row.postId) });
      return;
    }
    if (row.actorPetId) {
      track('inbox_item_tap', { type: row.type });
      wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(row.actorPetId) + '&from=inbox' });
    }
  },

  // ── 也关注 TA ───────────────────────────────────────────────────────────
  // 真实宠物的关注路径（名片夹那条只放行官方伙伴）。乐观更新 + 失败回滚；
  // 点完只做就地按钮态变化 + 轻提示，本次会话不重排列表（列表跳动比不刷新更难受）。
  onFollowBack(e) {
    const i = e.currentTarget.dataset.i;
    const row = (this.data.viewItems || [])[i];
    if (!row || !row.actorPetId || row.followed || row.busy) return;
    this._patchRow(row.id, { busy: true, followed: true });
    api.followPet(row.actorPetId, true).then((r) => {
      const rel = (r && r.relationship) || {};
      const next = typeof rel.isFollowing === 'boolean' ? rel.isFollowing : true;
      this._patchRow(row.id, { busy: false, followed: next });
      wx.showToast({ title: next ? '已关注 TA' : '刚刚没成功，再试一下', icon: 'none' });
      track('inbox_follow_back', { petId: row.actorPetId, following: next });
    }).catch(() => {
      this._patchRow(row.id, { busy: false, followed: false });
      wx.showToast({ title: '刚刚没成功，歇一下再试试', icon: 'none' });
    });
  },

  // 改某一行：全量数组与筛选后的视图一起改，避免两份数据对不上。
  _patchRow(id, patch) {
    const items = (this.data.items || []).map((x) => (x.id === id ? Object.assign({}, x, patch) : x));
    this.setData({ items }, () => this._applyFilter());
  },
  _dropRowsByPet(petId) {
    if (!petId) return;
    const items = (this.data.items || []).filter((x) => x.actorPetId !== petId);
    this.setData({ items }, () => this._applyFilter());
  },

  // ── 长按一条：不让 TA 再关注我 / 举报 TA ─────────────────────────────────
  onLongPressItem(e) {
    const row = (this.data.viewItems || [])[e.currentTarget.dataset.i];
    if (!row || row.muted) return;
    const actions = [];
    // 拉黑要的是「人」的 id；后端没带就不放这一项出来（宁可少一个入口，也不发一次注定失败的请求）。
    if (row.actorUserId) actions.push({ key: 'block', label: '不让 TA 再关注我' });
    if (row.actorPetId) actions.push({ key: 'report', label: '举报 TA' });
    if (!actions.length) return;
    wx.showActionSheet({
      itemList: actions.map((a) => a.label),
      fail: api.sheetFailToast,
      success: (r) => {
        const act = actions[r.tapIndex];
        if (!act) return;
        if (act.key === 'block') this._doBlock(row);
        else this._doReport(row);
      },
    });
  },

  _doBlock(row) {
    const who = row.actorName ? ('不让 ' + row.actorName + ' 再关注我？') : '不让 TA 再关注我？';
    wx.showModal({
      title: who,
      content: '以后 TA 关注不到你的宝贝，也不会收到任何提示。想改回来随时可以。',
      confirmText: '不让关注',
      success: (m) => {
        if (!m.confirm) return;
        api.blockFollower(row.actorUserId, true).then(() => {
          this._dropRowsByPet(row.actorPetId);
          wx.showToast({ title: '好了，TA 不会再关注你', icon: 'none' });
        }).catch(() => wx.showToast({ title: '刚刚没成功，歇一下再试试', icon: 'none' }));
      },
    });
  },

  _doReport(row) {
    api.getReportReasons().then((r) => (r && r.reasons) || []).catch(() => []).then((list) => {
      // 必须走 reportSheetItems：itemList 超 6 项面板整个不弹、不报错、不回调（举报会静默失效）。
      const reasons = api.reportSheetItems(list);
      wx.showActionSheet({
        itemList: reasons,
        fail: api.sheetFailToast,
        success: (s) => {
          const reason = reasons[s.tapIndex];
          if (!reason) return;
          wx.showModal({
            title: '要举报 TA 吗？',
            content: '理由：' + reason + '。我们会尽快看一看。',
            confirmText: '举报',
            success: (m) => {
              if (!m.confirm) return;
              api.reportPetOwner(row.actorPetId, reason, '').then(() => {
                this._patchRow(row.id, { muted: true });
                wx.showToast({ title: '已经收到，我们会看一看', icon: 'none' });
              }).catch(() => wx.showToast({ title: '刚刚没送出去，再试一下', icon: 'none' }));
            },
          });
        },
      });
    });
  },

  // ── 空态的主行动 ────────────────────────────────────────────────────────
  // 🔁 2026-10-14：hasPet 是本机记号算的，换了新手机的有宝贝的人这里也是 false——点「做一张主页」先问服务器，
  //   真没有才去建档；有的话就地换成「送出我的主页」那颗（utils/pet-check.js）。
  onCreatePet() {
    track('inbox_cta_create');
    require('../../utils/pet-check').goCreateIfNone('/pages/create/create?from=inbox', () => {
      this.setData({ hasPet: true });
      wx.showToast({ title: '找到你的宝贝了，再点一下就能送出', icon: 'none' });
    });
  },

  onBack() {
    if (this._fromPush) { homeNav.goMyHome(); return; }
    // 2026-09-19（M-BACK · nav-6）：原来带的是 tab=cards，社交页的对照表里没有这个名字，落到了广场；
    //   名片夹在那边认的是 cardcase。
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pkg-social/social/social?tab=cardcase' }) });
  },

  // ── 分享 ────────────────────────────────────────────────────────────────
  // ⚠️ 封面必须显式给：不给 imageUrl 微信会拿【当前页截图】当缩略图（本仓已实锤），
  //    那样发出去的就是一张问候列表，而不是宝贝。只认 https 静图——webp/gif 微信不接受当封面。
  _shareImage(pet) {
    const cands = [(pet && pet.imageUrl) || '', (pet && pet.avatar) || '', (pet && pet.poster) || ''];
    for (let i = 0; i < cands.length; i++) {
      const u = cands[i];
      if (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) return u;
    }
    return '';
  },

  onShareAppMessage() {
    const mine = this._readMyPet();
    const imageUrl = this._shareImage(mine.pet);
    track('share_to_chat', { source: 'inbox' });
    if (!mine.id) {
      return { title: '朋友家的宝贝，就是这样做出来的', path: '/pages/home/home?from=share', imageUrl };
    }
    track('invite_sent', { source: 'inbox_share' });
    return {
      title: '认识一下 ' + (mine.name || '我家宝贝'),
      path: '/pages/visitor/visitor?petId=' + encodeURIComponent(mine.id) + '&from=share',
      imageUrl,
    };
  },

  // 朋友圈卡已收掉（2026-09-19 · M-SHARE）：朋友圈只能落回这一页本身，而这一页只会显示【打开的人自己】的问候（而且要登录才拉得到），
  //   朋友点开看不到卡上那只。菜单由 utils/share.js 的 NO_TIMELINE_ROUTES 藏起来；万一老基础库藏不住，
  //   全局兜底卡是不点名任何宠物的通用卡。要发朋友圈，去「朋友看到的样子」（visitor）那页发。
});
