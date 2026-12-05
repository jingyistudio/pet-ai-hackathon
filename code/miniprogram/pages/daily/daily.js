//
// 看什么：全家所有宠物的日常放在一条里，按今天 / 昨天往下排，一列大图（像朋友圈）。
//   · 自己的每只：帖子（三档都在）+ 自己的私密日记（只有你）；一起养的别人家那只：只有帖子（后台只给家人 / 所有人两档）。
//   · 一条可以同时属于两只（后台 also_pet_ids）：同一条只出现一次，右上角标出是哪几只。
//   · 养了两只以上：顶上一排小头像，点一只就只看它；只养一只不出这一排、也不标是哪只。
//   · 家人只看到他一起养的那几只，看不到主人「只有你」的那些（后台 listPetPosts 按身份给，这里不再筛）。
// 怎么拉：每只、每一路（帖子 / 日记）各自翻页，只显示「每一路都已经拉到」的那一段——
//   和首页 E7 那份日常流 / components/my-timeline 同一个道理：不然先显示 3 月的帖、再翻一页日记，5 月的日记会插到它上面，列表乱跳。
// 2026-10-12 先放在 pkg-social 分包（主包只剩约 59KB）；2026-10-19 底栏改成微信原生标签，标签页必须在主包 → 挪进 pages/daily
//   （管理员那 5 页挪去 pkg-admin 腾的地方，见 TAB_SWITCH_PLAN_2026-10-19.md §4.1）。
//   慢网实测（每个请求 2.5 秒、4 只）：第一屏 13.8 秒，十来个请求三段接力（我 + 一起养的名单 → 每只一起养的 → 每只帖子 + 日记）。
//   这次只改前端：① 上一次的那屏存在本机，一进来先摆出来，后台悄悄刷新；② 「我」用首页刚拉过的那份（api.getMeCached）；
//   ③ onShow 不再每次整页重拉——写过一条 / 点进过一条、或离上次超过 3 分钟才拉；④ 自动往下补页 4 轮 → 2 轮；⑤ 第一次空着时摆骨架。
//   「写一条」：宠物名单还没回来时不再当成「一只都没有」带去建档——先说一句、等名单回来再进写一条页。
const api = require('../../utils/api');
const { track } = require('../../utils/track');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

const VIS_TEXT = { private: '只有你', family: '家人可见', public: '所有人可见' };
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
// 一屏不满几条就自己再往下拉、最多拉几轮（排 bug 4-7）
const AUTO_FILL_MIN = 6;
const AUTO_FILL_ROUNDS = 2; // 2026-10-14：4 → 2（慢网上每补一轮就是好几秒；第一屏够了就停）
// 本机缓存上一次那屏（2026-10-14）：按账号存，换了账号不认；只存「全部」那一屏的前 40 行
const CACHE_KEY = 'mm_daily_cache_v1';
const CACHE_ROWS = 40;
const STALE_MS = 3 * 60 * 1000; // 回到这一页时，离上次拉超过 3 分钟才刷新
function myUid() { try { return String(wx.getStorageSync('mm_user_id') || ''); } catch (e) { return ''; } }
function readCache() {
  try { const c = wx.getStorageSync(CACHE_KEY); return (c && c.uid === myUid() && Array.isArray(c.pets) && c.pets.length && Array.isArray(c.rows)) ? c : null; } catch (e) { return null; }
}
// 一路「已经拉到哪儿」＝拉回来的最早那条（含没显示出来的）；还没拉过＝无穷大
function edgeOf(s) { return (s && s.edge != null) ? s.edge : Infinity; }
function noteEdge(s, ts) { if (s.edge == null || ts < s.edge) s.edge = ts; }
function dayStart(t) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
function dayLabel(t) {
  const dd = Math.round((dayStart(Date.now()) - dayStart(t)) / 86400000);
  if (dd === 0) return '今天';
  if (dd === 1) return '昨天';
  const d = new Date(t);
  return (d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + ' 年 ' : '') + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
}
function hm(t) { const d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
function ymdTs(ymd) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : 0; }

Page({
  data: {
    safeTop: 20,
    pets: [],        // [{id,name,avatar,role}]：自己的在前，一起养的在后
    multi: false,    // 两只以上才出头像那一排、才标是哪只
    filter: '',      // 只看哪一只（空＝全部）
    netErr: false,   // 第一次就没连上（排 bug 4-11）：不说「先有一只宝贝」，给「再试一次」
    rows: [],        // [{kind:'day',key,label} | {kind:'post'|'log',key,...}]
    loading: true,
    hasMore: false,
    noPet: false,
    petsReady: false, // 宠物名单回来了没有（本机缓存那份也算）：没回来时「写一条」不带去建档
  },

  onLoad(q) {
    q = q || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    this._want = String(q.petId || ''); // 从首页气泡「日常 ›」进来：先只看那一只
    // 先把上一次那屏摆出来（秒出），下面 load() 拉回来再整屏换掉；只看某一只进来的不摆（那一屏缓存里没有）
    const c = !this._want ? readCache() : null;
    if (c) {
      this._pets = c.pets;
      this.setData({ pets: c.pets, multi: c.pets.length > 1, rows: c.rows, petsReady: true, noPet: false });
    }
    this.load();
  },
  // 从「写一条」/ 帖子详情回来：按后台重拉一次（刚发的、刚删的、刚点的心心都对得上）
  // 〔2026-10-14〕不再每次回来都整页重拉：写过一条 / 点进过一条（_dirty）、或离上次超过 3 分钟才拉
  onShow() {
    this._visible = true;
    tabNav.syncTabBar(this); // 底栏亮「日常」
    // 别处要「先只看这一只」（问候页「家人发了一条日常」、首页「日常 ›」）：switchTab 带不了参数，走意图（以前的 ?petId=）
    const it = tabNav.takeIntent('daily');
    if (it && it.petId) {
      this._want = String(it.petId);
      if (this._shownOnce) { this._dirty = false; this.load(); return; } // 已经开着：按这一只重摆
      // 第一次打开：onLoad 刚发出去的那一轮回来就按 _want 摆
    }
    if (this._shownOnce && !this.data.loading && (this._dirty || Date.now() - (this._loadedAt || 0) > STALE_MS)) { this._dirty = false; this.load(true); }
    this._shownOnce = true;
  },
  onHide() { this._visible = false; },
  onUnload() { this._visible = false; this._writeWhenReady = false; },
  onRetry() { this.setData({ netErr: false }); this.load(true); },
  onPullDownRefresh() { this.load(true).then(() => wx.stopPullDownRefresh(), () => wx.stopPullDownRefresh()); },

  load(keepFilter) {
    const gen = (this._gen = (this._gen || 0) + 1);
    this._autoLeft = AUTO_FILL_ROUNDS;
    this.setData({ loading: true });
    const getMe = typeof api.getMeCached === 'function' ? api.getMeCached : api.getMe; // 首页刚拉过就不再拉
    return getMe().catch(() => null).then((me) => {
      // 🔁 排 bug 4-11（2026-10-13）：拉「我」没成功＝没连上，不是没有宝贝。以前当成一只都没有，
      //   网络一抖就整页「先有一只宝贝，才有 TA 的日常 · 去做一只」，点进去还会带去建新的一只。
      if (!me) return null;
      const own = ((me && me.pets) || (me && me.pet ? [me.pet] : [])).filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || '宝贝', avatar: p.imageUrl || p.avatar || '', role: 'owner' }));
      // 🔁 2026-10-14 页面加载提速：一起养的那几只 /api/me 本来就带着（sharedPets，家人一起养第二期 2026-09-30 起，线上 v122 核过）——
      //   直接用，不再另发「家人名单 → 每只名字」（以前第二次打开也要多串一轮）。老后台没有这个字段才退回原来那条路。
      if (Array.isArray(me.sharedPets)) {
        return own.concat(me.sharedPets.filter((p) => p && p.id && !own.some((o) => o.id === p.id))
          .map((p) => ({ id: p.id, name: p.name || '一起养的', avatar: p.imageUrl || p.poster || '', role: 'member' })));
      }
      const famOf = typeof api.familyForPetCached === 'function' ? api.familyForPetCached : api.familyForPet;
      return api.myCoRaisedPets().catch(() => []).then((mems) => {
        const ids = (mems || []).map((m) => m && m.petId).filter(Boolean).filter((id) => !own.some((p) => p.id === id));
        return Promise.all(ids.map((pid) => famOf(pid)
          .then((r) => (r && r.role === 'member' && r.pet) ? { id: r.pet.id, name: r.pet.name || '一起养的', avatar: r.pet.imageUrl || '', role: 'member' } : null)
          .catch(() => null))).then((co) => own.concat(co.filter(Boolean)));
      });
    }).then((pets) => {
      if (gen !== this._gen) return null;
      if (!pets) {
        // 已经有在看的（下拉刷新 / 从别页回来那次没连上）：留着原来那屏，说一句；第一次就没连上：给一个能点的「再试一次」
        if ((this.data.rows || []).length) { this.setData({ loading: false }); wx.showToast({ title: '刚才没连上，下拉再试试', icon: 'none' }); }
        else this.setData({ loading: false, netErr: true });
        if (this._writeWhenReady) { this._writeWhenReady = false; if (!this._pets) wx.showToast({ title: '刚才没连上，再点一次试试', icon: 'none' }); }
        return null;
      }
      if (this.data.netErr) this.setData({ netErr: false });
      const want = keepFilter ? this.data.filter : this._want;
      const filter = pets.some((p) => p.id === want) ? want : '';
      this._pets = pets;
      this._src = [];
      pets.forEach((p) => {
        this._src.push({ petId: p.id, kind: 'post', cursor: null, more: true, items: [] });
        if (p.role === 'owner') this._src.push({ petId: p.id, kind: 'log', page: 0, more: true, items: [] });
      });
      this._loadedAt = Date.now();
      this.setData({ pets, multi: pets.length > 1, filter, noPet: !pets.length, petsReady: true });
      // 刚才名单没回来时点过「写一条」：现在接着走（人还在这一页才走）
      if (this._writeWhenReady) { this._writeWhenReady = false; if (this._visible !== false) this.onWrite(); }
      // 一只都没有：不留缓存（不然下次一进来先摆出「有宝贝」那屏，或者反过来把有宝贝的人当成没有）
      if (!pets.length) { this.setData({ loading: false, rows: [] }); try { wx.removeStorageSync(CACHE_KEY); } catch (e) {} return null; }
      return this._fetch(gen, true);
    }).catch(() => { if (gen === this._gen) this.setData({ loading: false }); });
  },

  // 🔁 排 bug 4-7（2026-10-13）：显示边界（cut）只按「现在在看的」那几路算——
  //   以前筛到某一只也按全部宠物算：另一只帖子多、边界停在最近几天，这一只稍早的日常一条都不出来，往下翻也只翻那一只的。
  //   一路「拉到哪儿了」按拉回来的全部条目算（edge），不按留下来显示的算：日记里已经发成帖子的那几条会被跳过，
  //   整页都被跳过时 items 是空的，以前当成「还没拉」＝边界无穷大，整页什么都不显示。
  _inView() {
    const src = this._src || [];
    const f = this.data.filter;
    return f ? src.filter((s) => s.petId === f) : src;
  },
  _cut(view) {
    const open = view.filter((s) => s.more);
    return open.length ? Math.max.apply(null, open.map(edgeOf)) : -Infinity;
  },
  // 每一路往下拉一页（第一次全拉；以后只拉「在看的、还有更多、而且正卡着显示边界」的那几路）
  _fetch(gen, first) {
    const src = this._src || [];
    const view = this._inView();
    const cut = this._cut(view);
    const todo = first ? src.filter((s) => s.more) : view.filter((s) => s.more && edgeOf(s) >= cut);
    return Promise.all(todo.map((s) => (s.kind === 'post'
      ? api.getPetPosts(s.petId, s.cursor).then((r) => {
        ((r && r.items) || []).forEach((p) => { const it = this._post(p, s.petId); s.items.push(it); noteEdge(s, it.ts); });
        s.cursor = (r && r.nextBefore) || null; s.more = !!s.cursor;
      })
      : api.getPetLogs(s.petId, s.page).then((r) => {
        ((r && r.logs) || []).forEach((l) => { const it = this._log(l, s.petId); noteEdge(s, it.ts); if (!l.publishedPostId) s.items.push(it); });
        s.page += 1; s.more = !!(r && r.hasMore);
      })).catch(() => { s.more = false; }))).then(() => {
      if (gen !== this._gen) return;
      this._render();
    });
  },

  _post(p, srcPet) {
    const ts = new Date(p.createdAt).getTime() || 0;
    const pets = [p.petId].concat(Array.isArray(p.alsoPetIds) ? p.alsoPetIds : [], srcPet).filter(Boolean);
    const vis = p.visibility === 'family' ? 'family' : (p.visibility === 'private' ? 'private' : 'public');
    const who = p.who || (p.mine ? '你' : '家里人');
    return {
      kind: 'post', key: 'p:' + p.id, id: p.id, ts, petIds: pets,
      who, whoInit: String(who).slice(0, 1), time: hm(ts), vis, visText: VIS_TEXT[vis],
      img: (p.images && p.images[0]) || '', text: String(p.text || '').trim(),
      reply: String(p.petReply || '').trim(), replyBy: p.petName || '',
      likes: Number(p.likes || 0), comments: Number(p.comments || 0), liked: !!p.liked,
      canInteract: p.canInteract !== false,
    };
  },
  _log(l, petId) {
    const ts = ymdTs(l.date) + 1; // 日记只有日期：当天 0 点后一点点，排在当天帖子后面
    const photos = Array.isArray(l.photos) ? l.photos : [];
    return {
      kind: 'log', key: 'l:' + l.id, id: l.id, ts, petIds: [petId],
      who: '你', whoInit: '你', time: '', vis: 'private', visText: VIS_TEXT.private,
      img: photos[0] || '', text: String(l.text || '').trim(), reply: '', likes: 0, comments: 0, liked: false, canInteract: false,
    };
  },

  _render() {
    const src = this._src || [];
    const view = this._inView();
    const open = view.filter((s) => s.more);
    const cut = this._cut(view);
    // 同一条帖子从几只那边都拉到了：合成一条，「是谁的」并起来
    const byKey = {};
    src.forEach((s) => s.items.forEach((it) => {
      if (it.ts < cut) return;
      const had = byKey[it.key];
      if (had) { it.petIds.forEach((id) => { if (had.petIds.indexOf(id) < 0) had.petIds.push(id); }); return; }
      byKey[it.key] = Object.assign({}, it, { petIds: it.petIds.slice() });
    }));
    const petOf = {};
    (this._pets || []).forEach((p) => { petOf[p.id] = p; });
    const f = this.data.filter;
    const list = Object.keys(byKey).map((k) => byKey[k])
      .filter((it) => !f || it.petIds.indexOf(f) >= 0)
      .sort((a, b) => b.ts - a.ts);
    const rows = [];
    let lastDay = '';
    list.forEach((it) => {
      const d = dayLabel(it.ts);
      if (d !== lastDay) { rows.push({ kind: 'day', key: 'd:' + d, label: d }); lastDay = d; }
      const all = this.data.multi ? it.petIds.filter((id, i, a) => a.indexOf(id) === i && petOf[id]).map((id) => petOf[id]) : [];
      // 🔁 排 bug 4-18（2026-10-13）：一条标了 3 只以上 / 名字长，右上角那排把卡片挤歪、整页能横着拖——最多摆 2 只，多的收成「+N」
      const tags = all.length > 2 ? all.slice(0, 2) : all;
      // 「TA 回的一句」是谁说的：后台帖子里不带宠物名字（lib/social.js 只给 petReply）——用这条主人那只的名字，
      //   拿不到就不写名字（2026-10-14 截图看到「：它跑得没我快」前面空着；那个开关现在关着，开之前先补上）
      const owner = petOf[it.petIds[0]];
      const replyBy = it.replyBy || (owner && owner.name) || '';
      rows.push(Object.assign({}, it, { tags, tagMore: all.length - tags.length, replyBy }));
    });
    this.setData({ rows, loading: false, hasMore: open.length > 0 });
    if (!f) this._saveCache(rows);
    // 刚切到某一只、或这一只拉到的太少，一屏都不满 → 页面滚不动、onReachBottom 永远不来：自己再往下拉几页（有上限，不无限拉）
    if (open.length && list.length < AUTO_FILL_MIN && (this._autoLeft || 0) > 0) {
      this._autoLeft -= 1;
      this.setData({ loading: true });
      this._fetch(this._gen, false);
    }
  },

  onReachBottom() {
    if (this.data.loading || !this.data.hasMore) return;
    this.setData({ loading: true });
    this._fetch(this._gen, false);
  },

  onPickFilter(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (id === this.data.filter) return;
    this._autoLeft = AUTO_FILL_ROUNDS;
    this.setData({ filter: id }, () => this._render());
    track('daily_filter', { petId: id || 'all' });
  },

  // 存这一屏（只存「全部」那一屏的前 40 行 + 宠物名单），下次一进来先摆它
  _saveCache(rows) {
    try { wx.setStorageSync(CACHE_KEY, { uid: myUid(), at: Date.now(), pets: this._pets || [], rows: (rows || []).slice(0, CACHE_ROWS) }); } catch (e) {}
  },

  onOpen(e) {
    const key = e.currentTarget.dataset.key || '';
    this._dirty = true; // 点进去可能点了心心 / 删了 / 改了谁能看：回来要刷新
    const it = (this.data.rows || []).find((x) => x.key === key);
    if (!it) return;
    if (it.kind === 'post') { wx.navigateTo({ url: '/pages/post/post?id=' + encodeURIComponent(it.id) }); return; }
    const p = (this._pets || []).find((x) => x.id === it.petIds[0]) || {};
    wx.navigateTo({ url: '/pages/pet-daily/pet-daily?petId=' + encodeURIComponent(p.id || '') + '&name=' + encodeURIComponent(p.name || '') + '&mine=1' });
  },

  // 心心：先变过去，失败退回（家人和主人都能点；路人进不来这一页）
  onLike(e) {
    const key = e.currentTarget.dataset.key || '';
    const rows = (this.data.rows || []).slice();
    const i = rows.findIndex((x) => x.key === key);
    if (i < 0 || rows[i].kind !== 'post' || !rows[i].canInteract) return;
    const it = rows[i];
    const on = !it.liked;
    rows[i] = Object.assign({}, it, { liked: on, likes: Math.max(0, it.likes + (on ? 1 : -1)) });
    this.setData({ rows });
    try { wx.vibrateShort({ type: 'light', fail() {} }); } catch (err) {}
    // 合并前的那份也改掉，免得一翻页又变回去
    (this._src || []).forEach((s) => s.items.forEach((x) => { if (x.key === key) { x.liked = on; x.likes = rows[i].likes; } }));
    api.likePost(it.id, on).catch(() => {
      (this._src || []).forEach((s) => s.items.forEach((x) => { if (x.key === key) { x.liked = it.liked; x.likes = it.likes; } }));
      this._render();
      wx.showToast({ title: '没点上，再试一下', icon: 'none' });
    });
  },

  // 「＋ 写一条」：默认是现在正在看的那只（没筛就是第一只）；一起养的那只只能写「家人」那档（post-new 按 role=family 收）。
  //   现在：名单没回来 → 说一句「稍等」，回来了自动接着走；只有后台明确说一只都没有（noPet）才去建档。
  onWrite() {
    if (!this._pets) {
      this._writeWhenReady = true;
      wx.showToast({ title: '稍等，正在找你的宝贝', icon: 'none' });
      return;
    }
    const pets = this._pets;
    const p = pets.find((x) => x.id === this.data.filter) || pets[0];
    if (!p) { if (this.data.noPet) wx.navigateTo({ url: '/pages/create/create' }); return; }
    this._dirty = true; // 写完回来要刷新
    track('home_write_daily', { petId: p.id, from: 'daily' });
    wx.navigateTo({ url: '/pkg-social/post-new/post-new?petId=' + encodeURIComponent(p.id) + '&from=home&name=' + encodeURIComponent(p.name || '')
      + (p.role === 'member' ? '&role=family' : '') });
  },
  onCreate() { wx.navigateTo({ url: '/pages/create/create' }); },
});
