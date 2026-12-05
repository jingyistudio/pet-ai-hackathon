// 社交收成三个一级入口：广场、名片夹、附近。
// 广场只看公开动态；名片夹收好官方伙伴、已关注和最近遇见的宠物。
const { ASSET_BASE } = require('../../utils/tokens');
const api = require('../../utils/api');
const store = require('../../utils/store');
const { track } = require('../../utils/track');
const { lightTap } = require('../../utils/haptics');
const { OFFICIAL_PETS, personaLine, petAnim, canonicalId, getActionClips } = require('../../utils/official-pets');
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags');

const A = ASSET_BASE;
// 主推卡舞台＝软光舞台底图（暖白→淡紫柔光），不再用饱和的 home-bg-v4 场景图（2026-07-20 名片夹改版）。
const STAGE_BG = '/assets/soft-light/soft-light-stage-v1.jpg';
// 首次进名片夹弹一次「摸摸我呀」：舞台右排虽有文字标签，这句仍作首访的一次友好招呼。
const STAGE_HINT_KEY = 'mm_cardcase_hint_v1';
const STAGE_HINT = '摸摸我呀';
// 主推卡舞台第三行的「今日一句」（每只官方伙伴一句，纯前端、不接后端推荐算法）。
const TODAY_LINE = { 'off-mimi': '今天也想晒太阳', 'off-buding': '今天也想认识新朋友', 'off-naitang': '今天也想搞点新花样' };
function todayLine(id, fallback) { return TODAY_LINE[canonicalId(id || '')] || fallback || '今天也想认识新朋友'; }

// ── 「最近的问候」未读数 · 一份缓存两处用（T-ECHO 2026-08-08）────────────────────
// 顶部问候条和底栏那颗小圆点问的是同一个数。底栏挂在 宠物房/社交/周边/我的 四个页面上，
// 每次 onShow 直接问后端＝按量计费白烧钱 → 统一走 app.globalData.mmInboxUnread 的 60 秒缓存。
// 缓存形状（必须与 components/tabbar/tabbar.js 里那份保持一致）：
//   { n: 未读条数, capped: 是否被截断(显示 99+), text: 首条那句话, faces: 最多 3 个头像, at: 写入时刻 }
// 底栏只取 n；text / faces 由本页写进去（底栏用不到，也就不为它多发一次请求）。
const ECHO_TTL = 60000;
function echoBag() { try { const app = getApp(); return (app && app.globalData) || null; } catch (e) { return null; } }
function echoRead() {
  const g = echoBag();
  const c = g && g.mmInboxUnread;
  return (c && Date.now() - (c.at || 0) < ECHO_TTL) ? c : null;
}
function echoWrite(v) { const g = echoBag(); if (g) g.mmInboxUnread = Object.assign({ at: Date.now() }, v || {}); }
// 正在问的时候插个旗：底栏看到旗子就先不问，等这一次的结果写进缓存 → 同一屏只发一次请求。
// 存的是时刻不是 true：万一页面半路被销毁、旗子没收回来，过几秒它自己就作废，不会把底栏永久堵死。
function echoBusy(on) { const g = echoBag(); if (g) g.mmInboxUnreadBusy = on ? Date.now() : 0; }

// 性格串前端兜底去 emoji：后端 api/follows、api/nearby 已经不拼 persona_emoji 了，但
// ① 老后端没部署前线上仍会回「🔥ENFJ · 团宠领袖」这种串；② 库里 persona_emoji 老数据还在。
// 全 App 一个 emoji 都不留（UI_ICON_PLAYBOOK），所以这里再挡一道，部署与否都干净。
// 只删表情符号，保留中英文、数字和「·」这类排版符号。
function noEmoji(str) {
  if (!str) return '';
  return String(str)
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function encounterLabel(at) {
  const diff = Date.now() - new Date(at || 0).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '最近遇见';
  if (diff < 3600000) return '刚刚遇见';
  if (diff < 86400000) return '今天遇见';
  if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + ' 天前遇见';
  return '前些天遇见';
}

function getOfficial(id) {
  const canonical = canonicalId(id || '');
  return OFFICIAL_PETS.find((pet) => canonicalId(pet.id) === canonical) || null;
}

function stageGreeting(kind, official) {
  if (kind === 'recent') return '上次见面很开心，再来摸摸我吧～';
  if (kind === 'following') return '又见面啦，今天也来看看我～';
  return official ? '初次见面，可以摸摸我～' : '很高兴在这里遇见你～';
}

function relationPet(item, kind, followIds, busy) {
  const id = canonicalId((item && (item.petId || item.id)) || '');
  const official = getOfficial(id);
  const avatar = official
    ? (official.mini || official.avatar || '/assets/mimi-avatar.png')
    : ((item && (item.image || item.avatar)) || '/assets/mimi-avatar.png');
  const stageIdle = official ? (petAnim(official) || official.mini || official.gif || avatar) : avatar;
  return {
    id,
    name: official ? official.name : ((item && item.name) || '这位朋友'),
    persona: official ? personaLine(official) : noEmoji((item && item.persona) || ''),
    avatar,
    stageImg: stageIdle,
    stageIdle,
    // 底层首帧（2026-10-14）：官方伙伴的会动图下好之前先摆包内同构图首帧，不空着；本来就是静态图的不用（不换就不会跳）
    stageStill: (official && official.mini && stageIdle !== official.mini) ? official.mini : '',
    stageFallback: official ? (official.gif || avatar) : avatar,
    actionClips: official ? getActionClips(official.id) : null,
    bg: STAGE_BG,
    quote: official ? (official.quote || '') : '',
    official: !!official,
    isFollowing: !!(followIds && followIds[id]),
    busy: !!(busy && busy[id]),
    // 关系态与「今天有新动态」都只认后端给的字段，后端还没给就一律不亮——
    // 宁可少一个小圆点，也不编一条根本没发生的事（对外文案铁律）。
    mutual: !!(item && (item.mutual || item.followsMe)),
    fresh: !!(item && item.fresh),
    // 关注关系优先展示，避免已经关注的官方伙伴在名片夹里看起来像未关注。
    label: kind === 'following' ? '已关注' : (official ? '官方伙伴' : '最近遇见'),
    greeting: stageGreeting(kind, !!official),
    todayLine: todayLine(id, official ? official.quote : ''),
    kind,
    // 「已关注」两列卡片要把性格拆成两行（代号 + 人格名，照效果图）：官方从字段拆，真实用户有 persona 串就整串当人格名。
    personaType: official ? (official.mbti || '') : '',
    personaWord: official ? (official.personaName || '') : noEmoji((item && item.persona) || ''),
    // 每行只留一条副信息：遇见过的说时间，关注/官方说性格。关系本身已由所在分组说明。
    sub: kind === 'recent'
      ? encounterLabel(item && item.seenAt)
      : ((official ? personaLine(official) : noEmoji((item && item.persona) || '')) || (kind === 'following' ? '你关注了 TA' : '一直在这里')),
  };
}

function officialPet(pet, followIds, busy) {
  return relationPet({ petId: pet.id, name: pet.name, persona: personaLine(pet), image: pet.mini || pet.avatar }, 'official', followIds, busy);
}

Page({
  data: {
    safeTop: 20,
    socialUiEnabled: SOCIAL_UI_ENABLED,
    // plaza=公开动态；cards=我的宠物名片夹；nearby=位置发现。
    activeTab: 'plaza',
    // 有没有自己的宠物 → 决定唯一主 CTA 是「送出我的主页」还是「30 秒做一张」。
    hasPet: false,
    cardFeature: {},
    myPetName: '',        // 我的宠物名（喂主 CTA「把 {name} 的主页送给新朋友」）
    ctaText: '做一张主页', // 左侧实心按钮文案：有宠 = 送出我的主页；无宠 = 做一张主页
    // 顶部问候条＝「最近的问候」的常驻入口（两态：有新的＝白卡＋淡紫点＋头像＋一句话；没有＝一行更淡的入口）。
    echo: { n: 0, text: '', faces: [] },
    // 「我关注的」＝正方形卡两两并排。收起态固定只露 2 只【真人】朋友，官方三只收到最末、
    following: [], followingTotal: 0, followingMore: false, followingExpanded: false,
    // 「认识新朋友」＝推荐位（还没关注的官方 + 最近遇见过的），比上面轻一档，用横向长条卡 + 换一批。
    discover: [], discoverMore: false,
    // 背景图解码完成前先透明，解码好淡入；stagePreload = 互动切片的隐藏预加载节点。
    stageBgReady: false,
    stageIdleReady: false,  // 会动图加载好了没：好了才淡入盖上、底层首帧淡出（2026-10-14）
    stagePreload: [],
    stageBubble: '',
    stageBubbleTick: 0,
    stageParticles: [],
  },

  onLoad(options) {
    let top = 20;
    try {
      const info = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync();
      top = info.statusBarHeight || top;
    } catch (e) {}
    // 本次提审不带社交：不拉任何关系/广场数据，只显示「即将开放」占位。
    if (!SOCIAL_UI_ENABLED) { this.setData({ safeTop: top }); return; }
    //   旧链接 / 旧入口进来的直接回首页——别显示「即将开放」：那是替一个已经决定不做的东西许诺。
    if (require('../../utils/social-slim').slimOn()) { this._slim = true; wx.redirectTo({ url: '/pages/home/home', fail: () => wx.reLaunch({ url: '/pages/home/home' }) }); return; }
    options = options || {};
    this._followIds = {};
    this._followBusy = {};
    this._rawFollowing = [];
    this._rawRecent = [];
    this._followOrder = {};
    this._discoverBase = null;
    this._discoverPage = 0;
    this._stageBubble = '';

    const tab = options.tab;
    let activeTab = 'plaza';
    // 旧的「我认识的／最近遇见／官方伙伴」链接，统一落到新的名片夹。
    if (tab === 'following' || tab === 'friends' || tab === 'circle' || tab === 'cardcase' || tab === 'recent' || tab === 'official') { activeTab = 'cards'; }
    else if (tab === 'plaza' || tab === 'recommend') { activeTab = 'plaza'; }
    else if (tab === 'nearby') { activeTab = 'nearby'; }
    this.setData({ safeTop: top, activeTab, hasPet: this._readMyPet().hasPet });
    this.loadRelations();
    this.loadEcho();
    if (activeTab === 'cards') { this._armStageBg(); this._maybeHintStage(); }
  },

  onShow() {
    if (!SOCIAL_UI_ENABLED || this._slim) return;
    // 期间可能刚建好宠物：回来重算一次主 CTA 该显示哪一个。
    const hasPet = this._readMyPet().hasPet;
    if (hasPet !== this.data.hasPet) this.setData({ hasPet });
    if (this._shownOnce) this.loadRelations();
    this._shownOnce = true;
    // 从问候页回来要马上反映"已经看过了"；有缓存时这一下不发请求。
    this.loadEcho();
  },

  onUnload() {
    clearTimeout(this._stageClipTimer);
    clearTimeout(this._stageParticleTimer);
    clearTimeout(this._stageHintTimer);
    clearTimeout(this._stageBubbleTimer);
    clearTimeout(this._stageBgTimer);
    clearTimeout(this._stageIdleT);
    clearTimeout(this._stageIdleCap);
  },

  // 背景淡入的兜底闸：进名片夹时先按"没准备好"起跑，600ms 内 bindload/binderror 没来也强制显示，
  // 绝不让一次加载软失败变成永久白舞台。
  _armStageBg() {
    clearTimeout(this._stageBgTimer);
    if (this.data.stageBgReady) this.setData({ stageBgReady: false });
    this._stageBgTimer = setTimeout(() => {
      if (!this.data.stageBgReady) this.setData({ stageBgReady: true });
    }, 600);
    this._armStageIdle();  // 切 tab 舞台整棵重建、会动图要重解码 → 底层首帧先顶上
  },

  // 会动图淡入的兜底（同朋友主页 _armLoadedFallback）：部分 iPhone 上会动 webp 的 bindload 不触发 → 上层一直不盖上。
  //   2.5 秒还没好先问一下这张图下完没有（getImageInfo，下完才回），下完才切；最晚 12 秒照旧切。没有底层首帧的直接算好了。
  _armStageIdle() {
    clearTimeout(this._stageIdleT); clearTimeout(this._stageIdleCap);
    const f = this.data.cardFeature || {};
    if (!f.stageStill) { if (!this.data.stageIdleReady) this.setData({ stageIdleReady: true }); return; }
    if (this.data.stageIdleReady) this.setData({ stageIdleReady: false });
    const id = f.id, src = f.stageImg;
    const ready = () => {
      clearTimeout(this._stageIdleCap);
      const cur = this.data.cardFeature || {};
      if (!this.data.stageIdleReady && cur.id === id) this.setData({ stageIdleReady: true });
    };
    this._stageIdleT = setTimeout(() => {
      if (this.data.stageIdleReady) return;
      if (typeof wx.getImageInfo === 'function') wx.getImageInfo({ src, success: ready, fail() {} });
      else ready();
    }, 2500);
    this._stageIdleCap = setTimeout(ready, 12000);
  },

  onStageBgReady() {
    clearTimeout(this._stageBgTimer);
    if (!this.data.stageBgReady) this.setData({ stageBgReady: true });
  },

  // 待机图加载完 → 才开始预热互动切片（只有咪咪有切片，其它宠物这里是空动作）。
  onStageIdleLoad() {
    if (!this.data.stageIdleReady) { clearTimeout(this._stageIdleT); clearTimeout(this._stageIdleCap); this.setData({ stageIdleReady: true }); }
    if (this._preloaded || this.data.activeTab !== 'cards') return;
    const clips = (this.data.cardFeature || {}).actionClips || {};
    const list = [];
    [clips.feed, clips.play, clips.talk].forEach((u) => {
      if (u && list.indexOf(u) < 0) list.push(u);
    });
    if (!list.length) return;
    this._preloaded = true;
    this.setData({ stagePreload: list });
  },

  // 本地已知的「我的宠物」：只读缓存，不为了一个按钮文案再发一次网络请求。
  // 判据取宽的一档（同 tabbar）：本地没缓存不等于没宠物，换新设备的有宠用户不该被劝去重新做一张。
  _readMyPet() {
    const pet = (store.getMyPet && store.getMyPet()) || null;
    let id = (pet && pet.id) || '';
    let created = false;
    try { if (!id) id = wx.getStorageSync('mm_pet_id') || ''; } catch (e) {}
    try { created = wx.getStorageSync('mm_pet_created') === 1; } catch (e) {}
    return { pet, id, hasPet: !!(id || created || (pet && (pet.avatar || pet.imageUrl))) };
  },

  // 舞台上已经没有任何文字说明互动怎么用 → 第一次进名片夹让主角自己开口说一次，之后不再打扰。
  _maybeHintStage() {
    if (this._hinted) return;
    this._hinted = true;
    // 互动怎么用已由右侧竖排的 摸摸/打招呼/送心心 文字标签说明，不需要再弹气泡。
  },

  // ── 顶部问候条 ──────────────────────────────────────────────────────────
  // 有新的＝白卡 + 淡紫小圆点 + 最多三个头像 + 后端拼好的那句话；没有＝同一位置一行更淡的入口。
  // 一句话由后端拼好（文案在一处收口），这里只负责渲染，不再自己拼人名。
  loadEcho() {
    if (!SOCIAL_UI_ENABLED || this._slim) return;
    const hit = echoRead();
    if (hit) {
      this._applyEcho(hit);
      // 有数、但那句话还没取过（底栏先问过一次未读数）→ 补取一次列表首条。
      if (!hit.n || hit.text) return;
    }
    if (this._echoBusy) return;
    this._echoBusy = true;
    echoBusy(true);
    api.getInboxUnread().then((r) => {
      const n = Math.max(0, Number((r && r.n) || 0));
      const capped = !!(r && r.capped);
      if (!n) { this._echoDone({ n: 0, capped: capped, text: '', faces: [] }); return null; }
      return api.getInbox().then((d) => {
        const first = ((d && d.items) || [])[0] || {};
        const faces = ((first.actors || []).map((a) => (a && a.avatar) || '').filter(Boolean)).slice(0, 3);
        this._echoDone({ n: n, capped: capped, text: first.text || this._echoFallback(n, capped), faces: faces });
      }).catch(() => {
        this._echoDone({ n: n, capped: capped, text: this._echoFallback(n, capped), faces: [] });
      });
    }).catch(() => {
      // 问不到就安安静静退回「没有新的」那一态：这是个锦上添花的入口，绝不为它弹一次错。
      // 同时写一份空缓存，免得每次 onShow 都再撞一次墙。
      this._echoDone({ n: 0, capped: false, text: '', faces: [] });
    });
  },

  _echoDone(v) {
    this._echoBusy = false;
    echoBusy(false);
    echoWrite(v);
    this._applyEcho(v);
  },

  // 后端那句话没拿到时的兜底：只说「有人来过」，不点名、不催（回音闭环规格 §7）。
  _echoFallback(n, capped) {
    return '有 ' + (capped || n > 99 ? '99+' : n) + ' 位朋友来过';
  },

  _applyEcho(v) {
    const n = Math.max(0, Number((v && v.n) || 0));
    // 头像带一个自己的 key 再进模板：几位朋友很可能共用同一张默认头像，
    // 直接拿 url 当 wx:key 会重复、控制台一路刷警告。
    const faces = (n ? ((v && v.faces) || []) : []).slice(0, 3).map((u, i) => ({ k: i, u: u }));
    const echo = {
      n: n,
      text: n ? ((v && v.text) || this._echoFallback(n, v && v.capped)) : '',
      faces: faces,
    };
    const prev = this.data.echo || {};
    const same = prev.n === echo.n && prev.text === echo.text
      && (prev.faces || []).map((f) => f.u).join(',') === faces.map((f) => f.u).join(',');
    if (!same) this.setData({ echo: echo });
    // 底栏那颗小圆点跟这条问候条说的是同一件事，顺手同步，别一个亮着一个不亮。
    const bar = this.selectComponent && this.selectComponent('#tabbar');
    if (bar && bar.syncUnread) bar.syncUnread(n);
  },

  onOpenEcho() {
    track('echo_open', { from: 'social_top', n: (this.data.echo || {}).n || 0 });
    // 进了问候页就当看过了：本地先把点收起来（问候页自己会把已读推给后端），
    // 免得回来时点还亮着，看着像没读进去。
    this._echoDone({ n: 0, capped: false, text: '', faces: [] });
    wx.navigateTo({
      url: '/pages/inbox/inbox',
      fail: () => wx.showToast({ title: '刚刚没打开，等一下再试试～', icon: 'none' }),
    });
  },

  // 最近遇见只来自本机回访记录；关注名单只来自真实关系接口，两者绝不混写。
  loadRelations() {
    this._rawRecent = store.listRecentEncounters();
    this._applyCardView();
    return api.getFollows().then((r) => {
      const raw = ((r && r.items) || []).filter((item) => item && item.petId);
      const followIds = {};
      const order = {};
      raw.forEach((item, i) => {
        const id = canonicalId(item.petId);
        followIds[id] = true;
        // 关注时间倒序＝后端已经排好的顺序，本次会话内锁住它：
        // 中途点关注不该让眼前这两张卡跳来跳去（回音闭环规格 §4「本次会话不重排列表」）。
        if (order[id] === undefined) order[id] = i;
      });
      this._rawFollowing = raw;
      this._followIds = followIds;
      this._followOrder = order;
      this._discoverBase = null;  // 关系变了 → 推荐位重新选一批
      this._applyCardView();
      return raw;
    }).catch(() => {
      this._rawFollowing = [];
      this._followIds = {};
      this._followOrder = {};
      this._discoverBase = null;
      this._applyCardView();
      return [];
    });
  },

  _applyCardView() {
    const official = OFFICIAL_PETS.map((pet) => officialPet(pet, this._followIds, this._followBusy));
    const followingAll = (this._rawFollowing || []).map((item) => relationPet(item, 'following', this._followIds, this._followBusy));
    const recentAll = (this._rawRecent || []).map((item) => relationPet(item, 'recent', this._followIds, this._followBusy));
    // 咪咪固定是主推舞台（「今日想认识 TA」）。
    // ⚠️ 舞台只放官方：互动切片(actionClips)只有官方素材有，换成真实宠物 = 摸摸/打招呼/送心心 全部失效、
    //    会动的主角变成一张静态图（回音闭环规格 §4「大舞台不动」）。
    const feature = official[0] || {};
    feature.todayLine = todayLine(feature.id, feature.quote);

    const officialIds = {};
    official.forEach((o) => { if (o.id) officialIds[o.id] = true; });

    // ① 「我关注的」：真人朋友在前（后端的关注时间倒序，本次会话内锁住不重排），官方三只接在最末。
    const realSeen = {};
    const real = [];
    followingAll.forEach((it) => {
      if (!it.id || officialIds[it.id] || realSeen[it.id]) return;
      realSeen[it.id] = true; real.push(it);
    });
    const order = this._followOrder || {};
    const rank = (it) => (order[it.id] === undefined ? 9999 : order[it.id]);
    real.sort((a, b) => rank(a) - rank(b));
    const officialFollowed = official.filter((o) => o.isFollowing);
    const followingAllList = real.concat(officialFollowed);
    // 一个真人朋友都还没有时，收起态退回展示已关注的官方伙伴——否则这一段就是个空框。
    // （有真人朋友时永远真人优先，官方只在展开后排在最末。）
    const head = real.length ? real.slice(0, 2) : officialFollowed.slice(0, 2);
    // 名字右边的小标：只在【真的多说了一件事】时才有值。
    //   · 互关 → 「TA 也关注了你」（人对人的说法：「互相关注」容易被读成"这只对这只"）
    //   · 官方 → 「官方伙伴」
    //   · 其余 → 空（不写「已关注」：这一段就叫「我关注的」，每张卡再标一次是把分组名抄了一遍，
    // ⚠️ 复制一份再挂：官方那三只跟主推舞台 feature 是同一个对象，直接改会顺手污染舞台那份数据。
    const followingShown = (this.data.followingExpanded ? followingAllList : head)
      .map((it) => Object.assign({}, it, { mark: it.mutual ? 'TA 也关注了你' : (it.official ? '官方伙伴' : '') }));

    // ② 「认识新朋友」＝推荐位：还没关注的官方 + 最近遇见过、还没关注的。
    //    ⚠️ 这一批在进页面时【定下来就不动】：点了关注只翻按钮态，那一行不能当场消失
    //    在这一屏静默拉会当场弹权限框 → 留在「附近」那一栏里，不并进来。
    const byId = {};
    official.forEach((o) => { if (o.id && !byId[o.id]) byId[o.id] = o; });
    recentAll.forEach((it) => { if (it.id && !byId[it.id]) byId[it.id] = it; });
    if (!this._discoverBase) {
      const base = [];
      // 主推舞台那只不再进推荐位：同一屏上面已经是一张大卡，下面再来一行＝同一只出现两次。
      official.forEach((o) => { if (o.id && o.id !== feature.id && !o.isFollowing) base.push(o.id); });
      recentAll.forEach((it) => {
        if (!it.id || officialIds[it.id] || realSeen[it.id] || base.indexOf(it.id) >= 0) return;
        base.push(it.id);
      });
      this._discoverBase = base;
    }
    const pool = this._discoverBase.map((id) => byId[id]).filter(Boolean);
    const PER = 3;
    const offset = pool.length ? ((this._discoverPage || 0) * PER) % pool.length : 0;
    const discover = [];
    for (let i = 0; i < Math.min(PER, pool.length); i++) discover.push(pool[(offset + i) % pool.length]);
    const discoverMore = pool.length > PER;

    // 主 CTA 文案（照效果图，动态带名字）
    const my = this._readMyPet();
    const myPetName = (my.pet && my.pet.name) || '';
    // 拆成左右两个按钮后，实心按钮文案收短（放得进半个宽度）：有宠＝送出我的主页；无宠＝做一张主页。
    const ctaText = my.hasPet ? '送出我的主页' : '做一张主页';

    const stageBubble = this._stageBubble || '';

    // 互动切片正在播时别被一次后台刷新打回待机图（会当场闪一下、动作也被截断）。
    const prev = this.data.cardFeature || {};
    if (feature.id && prev.id === feature.id && prev.stageImg && prev.stageImg !== feature.stageIdle) {
      feature.stageImg = prev.stageImg;
    }

    // 无实质变化就不 setData：省掉第二次全量重排。
    const sig = JSON.stringify([
      feature.id, feature.stageImg, feature.isFollowing, feature.busy, stageBubble, ctaText,
      this.data.followingExpanded, this._discoverPage || 0,
      followingShown.map((i) => i.id + '|' + i.avatar + '|' + i.pill + '|' + i.fresh + '|' + i.busy),
      discover.map((i) => i.id + '|' + i.sub + '|' + i.isFollowing + '|' + i.busy),
    ]);
    if (sig === this._cardSig) return;
    this._cardSig = sig;

    this.setData({
      cardFeature: feature,
      myPetName, ctaText, stageBubble,
      following: followingShown, followingTotal: followingAllList.length, followingMore: followingAllList.length > followingShown.length || this.data.followingExpanded,
      discover, discoverMore,
    });
    if (feature.id !== prev.id) this._armStageIdle();  // 换了一只主推：底层首帧先顶上，会动图好了再淡入
  },
  // 「查看全部 / 收起」：只翻展开位、就地重算，不跳页、不左右滑。
  onToggleFollowing() { this.setData({ followingExpanded: !this.data.followingExpanded }); this._cardSig = ''; this._applyCardView(); },
  // 推荐位「换一批」：在同一个池子里往后转一格，转完一圈再从头来。
  onShuffleDiscover() {
    this._discoverPage = (this._discoverPage || 0) + 1;
    this._cardSig = '';
    this._applyCardView();
    track('social_discover_shuffle');
  },

  onSwitchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab || tab === this.data.activeTab) return;
    // 切进名片夹 = 整棵舞台重新挂载，背景要重解码 → 和 activeTab 同一次 setData 重置淡入起点，避免竞态。
    this.setData({ activeTab: tab, stageBgReady: tab === 'cards' ? false : this.data.stageBgReady });
    if (tab === 'cards') { this._armStageBg(); this._maybeHintStage(); }
    track('social_tab', { tab });
  },

  // 还没有自己的宠物：主 CTA 直接带去做一张，别在这一屏再多绕一层。
  // 🔁 2026-10-14：hasPet 按本机记号算——先问服务器，真没有才去建档；有的话换成「送出我的主页」（utils/pet-check.js）
  onCreatePet() {
    track('cardcase_cta_create');
    require('../../utils/pet-check').goCreateIfNone('/pages/create/create?from=social', () => {
      this.setData({ hasPet: true, ctaText: '送出我的主页' });
      wx.showToast({ title: '找到你的宝贝了，再点一下就能送出', icon: 'none' });
    });
  },

  onOpenFeature() { this.onView({ currentTarget: { dataset: { id: this.data.cardFeature.id } } }); },

  onView(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(id) + '&from=social' });
  },

  // 主舞台右上的「关注」和推荐位上的「关注」共用同一条真实关系写入路径（写 pet_follows）。
  onFeatureFollow(e) { this._toggleFollow(e.currentTarget.dataset.id, 'social_cardcase'); },
  onDiscoverFollow(e) { this._toggleFollow(e.currentTarget.dataset.id, 'social_discover'); },

  // 方卡右上角那颗关系 pill：已经关注了 → 点它是「不再关注」，必须二次确认
  //（按钮在关注前后占同一个位置，误触率高）；还没关注的 → 一键关注，不拦。
  onCardUnfollow(e) {
    const d = (e.currentTarget && e.currentTarget.dataset) || {};
    const id = canonicalId(d.id || '');
    if (!id || this._followBusy[id]) return;
    if (!this._followIds[id]) { this._toggleFollow(id, 'social_following'); return; }
    wx.showModal({
      title: '不再关注' + (d.name || ' TA') + '？',
      content: 'TA 的新动态就不会再出现在这里了，想再关注随时可以。',
      confirmText: '不再关注',
      cancelText: '再想想',
      confirmColor: '#6E5AAE',
      success: (res) => { if (res && res.confirm) this._toggleFollow(id, 'social_following'); },
    });
  },

  // 关注 / 取消关注：官方伙伴和真实宠物走同一条路（原来对非官方 id 直接 return，真人朋友根本关不了）。
  // 乐观更新先翻状态，失败再原样回滚；埋点分开记，官方和真人不要混在一个名字里。
  _toggleFollow(rawId, from) {
    const id = canonicalId(rawId || '');
    if (!id || this._followBusy[id]) return;
    const seed = this._findKnown(id);
    const isOfficial = !!getOfficial(id);
    const wasFollowing = !!this._followIds[id];
    this._followBusy[id] = true;
    this._followIds[id] = !wasFollowing;
    this._patchFollowRow(id, !wasFollowing, seed);
    this._cardSig = '';
    this._applyCardView();
    api.followPet(id, !wasFollowing).then((r) => {
      const relationship = (r && r.relationship) || {};
      const next = typeof relationship.isFollowing === 'boolean' ? relationship.isFollowing : !wasFollowing;
      this._followIds[id] = next;
      this._followBusy[id] = false;
      this._patchFollowRow(id, next, seed);
      this._cardSig = '';
      this._applyCardView();
      wx.showToast({ title: next ? '已关注 TA' : '已取消关注', icon: 'none' });
      track(isOfficial ? 'official_pet_follow' : 'pet_follow', { petId: id, following: next, from });
    }).catch(() => {
      this._followIds[id] = wasFollowing;
      this._followBusy[id] = false;
      this._patchFollowRow(id, wasFollowing, seed);
      this._cardSig = '';
      this._applyCardView();
      wx.showToast({ title: '刚刚没成功，歇一下再试试～', icon: 'none' });
    });
  },

  // 找这只宠物眼下已经在页面上的那份资料：真人朋友的名字/头像后端不会在关注接口里再回一遍，
  // 关注后要把 TA 补进名单，只能拿手里这份。
  _findKnown(id) {
    const pools = [this.data.discover || [], this.data.following || [], [this.data.cardFeature || {}]];
    for (let i = 0; i < pools.length; i++) {
      const hit = pools[i].filter((it) => it && it.id === id)[0];
      if (hit) return hit;
    }
    return null;
  },

  _patchFollowRow(id, following, seed) {
    const rows = (this._rawFollowing || []).filter((item) => canonicalId(item.petId) !== id);
    if (following) {
      const pet = getOfficial(id);
      const row = pet
        ? { petId: pet.id, name: pet.name, persona: personaLine(pet), image: pet.mini || pet.avatar, official: true }
        : (seed ? { petId: id, name: seed.name, persona: seed.personaWord || seed.persona || '', image: seed.avatar, official: false } : null);
      // 新关注的排在名单最末（_followOrder 里没有它 → rank 9999），眼前这两张卡不会当场跳位。
      if (row) { row.followedAt = new Date().toISOString(); rows.push(row); }
    }
    this._rawFollowing = rows;
  },

  onStagePetError() {
    const feature = this.data.cardFeature || {};
    if (!feature.stageFallback || feature.stageImg === feature.stageFallback) return;
    this.setData({ 'cardFeature.stageImg': feature.stageFallback });
  },

  // 轻互动只让此刻的主页更有生命力：不发送私信、不改关注关系，也不暴露任何额外信息。
  onStageAction(e) {
    const action = e.currentTarget.dataset.action;
    const feature = this.data.cardFeature || {};
    if (!action || !feature.id) return;
    // 飘起来的是立体插画 PNG，与访客主页 visitor.js 的同名互动共用同一套素材；
    // assets/icons/*.svg 是线性 UI 图标，只给右侧按钮用——飘在宠物身上会变成一堆几何线框。
    const cfg = {
      paw: { bubble: '蹭蹭你～好舒服', icon: A + '/social-ill-paw.png' },
      hi: { bubble: '嗨！很高兴认识你～', icon: A + '/mm-icon-chat-v4.png' },
      heart: { bubble: '收到你的心心啦', icon: A + '/mm-p5-mood-heart-v5.png' },
    }[action];
    if (!cfg) return;
    this._stageBubble = cfg.bubble;
    lightTap();
    this.setData({ stageBubble: cfg.bubble, stageBubbleTick: this.data.stageBubbleTick ? 0 : 1 });
    // 回应说完也自动散去，让猫恢复干净、不常驻挡脸（效果图里就是干净的猫）。
    clearTimeout(this._stageBubbleTimer);
    this._stageBubbleTimer = setTimeout(() => {
      if (this._stageBubble !== cfg.bubble) return;
      this._stageBubble = '';
      this.setData({ stageBubble: '' });
    }, 4500);
    this._emitStageParticles(cfg.icon, action === 'heart' ? 6 : 5);
    this._playStageAction(action, feature);
    track('social_stage_interact', { action, petId: feature.id, section: 'cardcase' });
  },

  _playStageAction(action, feature) {
    const clips = feature.actionClips || {};
    const clip = { paw: clips.feed, hi: clips.talk, heart: clips.play }[action];
    if (!clip || !feature.stageIdle) return;
    this.setData({ 'cardFeature.stageImg': clip });
    clearTimeout(this._stageClipTimer);
    this._stageClipTimer = setTimeout(() => {
      const current = this.data.cardFeature || {};
      if (current.id === feature.id) this.setData({ 'cardFeature.stageImg': current.stageIdle || feature.stageIdle });
    }, 10000);
  },

  _emitStageParticles(icon, count) {
    this._stageParticleId = (this._stageParticleId || 0) + 1;
    const particles = [];
    for (let i = 0; i < count; i++) {
      particles.push({
        id: this._stageParticleId * 100 + i,
        icon,
        left: 38 + Math.round(Math.random() * 24),
        dx: Math.round((Math.random() - .5) * 76),
        delay: i * 70,
        size: 20 + Math.round(Math.random() * 10),
      });
    }
    this.setData({ stageParticles: particles });
    clearTimeout(this._stageParticleTimer);
    this._stageParticleTimer = setTimeout(() => this.setData({ stageParticles: [] }), 1300);
  },

  onReachBottom() {
    const id = this.data.activeTab === 'plaza' ? '#plaza-feed' : '';
    const panel = id && this.selectComponent(id);
    if (panel) panel.loadMore();
  },

  // 分享封面必须显式给：不给 imageUrl 微信会截当前页 UI 当缩略图（本仓已实锤）。
  // 只认 https 静态图 —— webp/gif 微信不接受当封面。
  _shareImage(pet) {
    const cands = [(pet && pet.imageUrl) || '', (pet && pet.avatar) || ''];
    for (let i = 0; i < cands.length; i++) {
      const u = cands[i];
      if (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) return u;
    }
    return '';
  },

  // 「送出我的主页」= 本月的病毒主路：送出去的是【用户自己的】主页，不是舞台上的官方咪咪。
  _shareMyCard() {
    const my = this._readMyPet();
    const img = this._shareImage(my.pet);
    track('share_to_chat', { source: 'social_cardcase' });
    // 还没落库拿到真 petId → 不伪装成谁的主页深链，退回邀请卡（同 visitor / share 页的既定契约）。
    if (!my.id) return { title: '在 宠小传 给宝贝做了张专属主页，你也来～', path: '/pages/home/home?from=share', imageUrl: img };
    return {
      title: '认识一下 ' + ((my.pet && my.pet.name) || '我家宝贝'),
      path: '/pages/visitor/visitor?petId=' + encodeURIComponent(my.id) + '&from=share',
      imageUrl: img,
    };
  },

  onShareAppMessage(e) {
    const d = (e && e.target && e.target.dataset) || {};
    if (d.petid) return {
      title: d.title || '来看看这位宝贝的日常～',
      path: '/pages/visitor/visitor?petId=' + d.petid + '&from=social',
      imageUrl: d.img || '',
    };
    // 主 CTA(open-type=share) 与右上角胶囊转发走同一张卡：这一屏的主行动就是把自己的主页送出去。
    return this._shareMyCard();
  },

  // 朋友圈卡已收掉（2026-09-19 · M-SHARE）：朋友圈只能落回这一页本身，而这一页只会显示【打开的人自己】的广场和名片夹，
  //   朋友点开看不到卡上那只。菜单由 utils/share.js 的 NO_TIMELINE_ROUTES 藏起来；万一老基础库藏不住，
  //   全局兜底卡是不点名任何宠物的通用卡。要发朋友圈，去「朋友看到的样子」（visitor）那页发。
});
