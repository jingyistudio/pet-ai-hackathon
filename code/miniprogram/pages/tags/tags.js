// 「身份牌」· 主人侧管理页（2026-08-04 起；2026-10-14 改成「权益都在这一页」）
//
//   以前每只一张的「TA 的权益」卡全挪到这里，按宝贝排：
//   ① 挂了牌的每只一张卡：挂牌日期 · 牌号尾号 + 五行（能点的照旧能点：去开 / 还剩 N 段 / 解绑…）；
//   ② 「还没挂牌」一组：一句挂上就有什么，每只一行「扫牌绑上 ›」——点了直接开相机，扫到的牌进绑定页时已经选好是这一只；
//   ③ 「其他的牌」：手里还没绑给谁的 / 之前绑的主页已删掉的 / 挂失过的，动作和以前一样；
//   底部只放一个主按钮「还没有牌，去看看」（去商店）。
//
// 🔴 两个动作性质完全不同，界面必须说清楚，不能长得一样：
//   · 解绑 = 牌还在你手里，只是先不跟这只宠物了 —— 可逆，随时能再绑回来（也能绑给别的宝贝）
//   · 挂失 = 牌丢了/被偷 —— **终态，不可逆**（数据库层 `WHERE status <> LOST` 挡死），
//     挂失后这块牌永远作废，别人捡到扫码只会看到「该身份牌已停用」，看不到任何宠物或主人信息。
//   所以挂失走两段确认 + 说明后果，解绑只轻确认。挂了牌的卡上这几样收在「牌丢了 / 换一块」那一行里，一样没丢。
//
// ⚠️ 后端 listTagsForOwner 只回 { tag_id, status, pet_id, ... }，**不含宠物名字/头像** ——
//   名字要前端拿 pet_id 去 /api/me 的 pets 列表里匹配。匹配不上（宠物被删了）也要能显示，
//   不能让那一行变成空白。
const { request } = require('../../utils/request');
const api = require('../../utils/api');
const store = require('../../utils/store');
const subscribe = require('../../utils/subscribe');
const { track } = require('../../utils/track');
const pageCache = require('../../utils/page-cache');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

//   以前一进来整页「正在找你的身份牌…」，三个请求（牌列表 / 我 / 主人电话）全回来才摆，回到这页每次都重拉。
//   现在：上一次摆好的先摆（本机快照，按账号）；「我」用首页 / 「我的」刚拉过的那份；
//   主人电话不再拖住整页，晚一步回来只补那一行（没问到之前那行空着，不先说「开着」再改）；
//   回来时别处没写过东西（绑牌 / 解绑 / 挂失 / 改电话都是写）、也没超过 3 分钟就不重拉。
const CACHE_KEY = 'tags';
const STALE_MS = 3 * 60 * 1000;
const SNAP_KEYS = ['bound', 'unbound', 'giftLine', 'others', 'hasAny'];

// 只截尾 6 位给人看：牌上印的 tag_id 很长，完整显示既占地方又没意义，
// 主人核对"是不是手里这块"看尾号就够了。
function shortId(tagId) {
  const s = String(tagId || '');
  return s.length > 6 ? '…' + s.slice(-6) : s;
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}
// 「10 月 12 日」（今年）/「2025 年 10 月 12 日」（往年）——权益卡的挂牌日期；拿不到就空着，不编
function cnDate(iso, now) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return '';
  const md = (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  return d.getFullYear() === (now || new Date()).getFullYear() ? md : d.getFullYear() + ' 年 ' + md;
}
function movesOf(p) {
  const sp = String((p && p.species) || '').toLowerCase();
  return sp === 'cat' || sp === 'dog'; // 动作只有猫狗能做（lib/skill-anim animatableSkills）
}

Page({
  data: {
    safeTop: 20,
    loading: true,
    errMsg: '',
    bound: [],       // 挂了牌的宝贝：[{ id, name, avatar, tagId, line, rows:[{k,t,v,go}] }]
    unbound: [],     // 自己的、还没挂牌的宝贝：[{ id, name, avatar }]
    giftLine: '',    // 「还没挂牌」那一句：挂上就有什么
    others: [],      // 其他的牌：手里还没绑给谁 / 之前绑的主页已删掉 / 挂失过的（和以前的牌卡一样）
    hasAny: false,   // 有宝贝或有牌：false＝整页空态
    busyTag: '',     // 正在处理的那块牌（防重复点）
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const c = pageCache.read(CACHE_KEY);
    const snap = {};
    if (c) { SNAP_KEYS.forEach((k) => { if (c.v[k] !== undefined) snap[k] = c.v[k]; }); snap.loading = false; }
    this.setData(Object.assign({ safeTop: top }, snap));
  },

  // 回到这一页：从别处扫牌绑定完回来要立刻是新的——绑定是「写」，写过就重拉；没写过、也没超过 3 分钟就不拉
  onShow() {
    if (!this._fetchedAt || !pageCache.fresh(this._fetchedAt, STALE_MS)) this.load();
  },

  load() {
    const self = this;
    this._fetchedAt = Date.now();
    // 已经摆着上一次的（本机快照）就别翻回骨架，后台悄悄刷新
    if (!(this.data.loading === false && this.data.hasAny && !this.data.errMsg)) this.setData({ loading: !this._loadedOnce, errMsg: '' });
    // 牌列表本身没有宠物名字，得靠 /api/me 的 pets 补上（首页 / 「我的」刚拉过就直接用）。
    // ⚠️ `?mine=1` 不能省：GET /api/tag 有两条分支——带 mine=1 才是"我的牌列表"，
    //    不带则被当成"解析某一块牌"、要求 ?tag=xxx，会直接回 400 'tag required'
    //    （2026-08-04 真机踩到：页面整屏显示 "tag required"）。
    // 主人电话决定「走丢了别人扫一下能打给你」那行说「开着」还是「先留个电话」——只管那一行，不拖住整页，单独回来补。
    if (typeof api.getOwnerContactCached === 'function') {
      api.getOwnerContactCached()
        .then((owner) => { self._ownerPhone = owner ? String((owner.contact && owner.contact.phone) || '').trim() : null; })
        .catch(() => { self._ownerPhone = null; })
        .then(() => { if (self._loadedOnce) self._build(); });
    }
    Promise.all([
      request('/api/tag?mine=1'),
      api.getMeCached(60000).catch(() => null),
    ])
      .then(([r, me]) => {
        self._loadedOnce = true;
        self._pets = (me && Array.isArray(me.pets)) ? me.pets.filter((p) => p && p.id) : [];
        self._tags = (r && r.tags) || [];
        self._build();
      })
      .catch((e) => {
        if (self.data.loading === false && self.data.hasAny && !self.data.errMsg) return; // 有上一次的就留着，不翻成报错页
        self.setData({ loading: false, errMsg: (e && e.message) || '没读到你的身份牌，稍后再试' });
      });
  },

  _build() {
    const pets = this._pets || [];
    const tags = this._tags || [];
    const byId = {};
    pets.forEach((p) => { byId[p.id] = p; });
    const now = new Date();
    // 每只宝贝认它现在绑着的那块牌（同一只绑过两块的，只认第一块）
    const tagByPet = {};
    tags.forEach((t) => { if (t && t.status === 'bound' && t.pet_id && byId[t.pet_id] && !tagByPet[t.pet_id]) tagByPet[t.pet_id] = t; });
    const phone = (typeof this._ownerPhone === 'string') ? this._ownerPhone : null;
    // 🔁 排 bug 3-4（2026-10-13）：看扫牌那张票（以前看的是回访提醒那张），而且不说「开着」——
    //   一次性订阅一次管一条，推完就没了，「开着」是假话。同意过＝「再允许一次」，没同意过＝「去开」。
    const scanOk = typeof subscribe.scanEverAccepted === 'function' && subscribe.scanEverAccepted();

    // ① 挂了牌的（animUnlocked＝tag_bound，和「我的」总览同一个口径）；牌列表里明明绑着这只的也算——
    //   两边对不上时宁可当挂着，不然那块牌既不在这只的卡上、也不在「其他的牌」里，主人就解不开了
    const isOn = (p) => !!(p.animUnlocked || tagByPet[p.id]);
    const bound = pets.filter(isOn).map((p) => {
      const tag = tagByPet[p.id] || null;
      const since = tag ? cnDate(tag.bound_at, now) : '';
      const tail = tag ? String(tag.tag_id || '').slice(-4) : '';
      const lost = (p.profile && p.profile.lost) || {};
      // 电话还没问到（null）那一行先空着——不先说「开着」、回来又变「先留个电话」（先错后改）
      const call = lost.tagCall === false ? { v: '关着 ›', go: 'call' } : (phone === '' ? { v: '先留个电话 ›', go: 'phone' } : (phone === null ? { v: '', go: '' } : { v: '开着', go: '' }));
      const rows = [
        { k: 'call', t: '走丢了别人扫一下能打给你', v: call.v, go: call.go },
        { k: 'notify', t: '有人扫牌微信告诉你', v: scanOk ? '再允许一次 ›' : '去开 ›', go: 'notify' },
        { k: 'anim', t: 'TA 会动', v: '开着', go: '' },
      ];
      const sg = p.skillGen;
      if (sg) rows.push({ k: 'gift', t: '送的动作', v: sg.pending ? '正在做' : (sg.left > 0 ? '还剩 ' + sg.left + ' 段 ›' : '都做好了'), go: (!sg.pending && sg.left > 0) ? 'make' : '' });
      // 牌丢了 / 换一块：解绑、还回去、挂失都在这一行里（点开先问是哪一种）。牌还没对上（后台刚绑、列表没回来）就先不摆
      if (tag) rows.push({ k: 'unbind', t: '牌丢了 / 换一块', v: '解绑 ›', go: 'unbind' });
      return {
        id: p.id, name: p.name || '我的宝贝', avatar: p.avatar || p.imageUrl || '', tagId: tag ? tag.tag_id : '',
        line: [since ? since + '挂上' : '', tail ? '牌号尾号 ' + tail : ''].filter(Boolean).join(' · '), rows,
      };
    });

    // ② 还没挂牌的（只算自己的宝贝）
    const offPets = pets.filter((p) => !isOn(p));
    const unbound = offPets.map((p) => ({ id: p.id, name: p.name || '我的宝贝', avatar: p.avatar || p.imageUrl || '' }));
    const nMoves = offPets.filter(movesOf).length;
    const gift = !nMoves ? '送 1 段呼吸' : (nMoves === offPets.length ? '送 1 段呼吸 + 2 段动作' : '送 1 段呼吸，猫狗再加 2 段动作');
    const giftLine = '挂上就有：扫码联系你、扫牌微信告诉你、TA 会动、' + gift + '。';

    // ③ 其他的牌：没挂在上面任何一只身上的（手里还没绑 / 之前绑的已删掉 / 挂失过 / 绑着但宝贝不在列表里）
    const shown = {};
    Object.keys(tagByPet).forEach((pid) => { shown[tagByPet[pid].tag_id] = true; });
    const others = tags.filter((t) => t && !shown[t.tag_id]).map((t) => {
      const status = String(t.status || '');
      const isLost = status === 'lost';
      const isBound = status === 'bound' && !!t.pet_id;
      // 🔴 2026-09-19 visitor-1：「绑着」却没有 pet_id ＝ 之前绑的那只被删掉了（线上 v98 删宠物时没解绑牌，
      //   外键把 pet_id 清空、状态还停在 bound）。当成可解绑的一行——后端 unbindTag（status=bound 且 owner_id=本人）本来就解得开。
      const isOrphan = status === 'bound' && !t.pet_id;
      const pet = t.pet_id ? byId[t.pet_id] : null;
      return {
        tagId: t.tag_id, shortId: shortId(t.tag_id), status, isBound, isOrphan, isLost,
        // 宠物可能已被删除 → 名字兜底成「那只宝贝」，绝不留空白行
        petName: isBound ? ((pet && pet.name) || '那只宝贝') : '',
        petAvatar: (pet && (pet.avatar || pet.imageUrl)) || '',
        dateText: isLost
          ? (fmtDate(t.lost_at) ? '挂失于 ' + fmtDate(t.lost_at) : '已停用')
          : isOrphan ? '解绑后可以绑给别的宝贝'
          : (isBound
            ? (fmtDate(t.bound_at) ? '绑定于 ' + fmtDate(t.bound_at) : '')
            : (fmtDate(t.unbound_at) ? '解绑于 ' + fmtDate(t.unbound_at) : '还没绑给谁')),
      };
    });

    const next = { loading: false, errMsg: '', bound, unbound, giftLine, others, hasAny: !!(pets.length || tags.length) };
    const d = pageCache.changed(this, next);
    if (Object.keys(d).length) this.setData(d);
    // 快照里不存电话那一行的「问到没」：下次先摆的时候那行照上一次的样子（上一次问到了就是问到的结果）
    const v = {};
    SNAP_KEYS.forEach((k) => { v[k] = next[k]; });
    pageCache.write(CACHE_KEY, v);
  },

  // ── 挂了牌那张卡上能点的几行（原来在「我的」权益卡上，2026-10-14 挪过来，落点一样）──
  onPerkRow(e) {
    const { go, id, name, tag } = e.currentTarget.dataset;
    if (!go) return;
    track('perks_tap', { k: go, petId: id || '', from: 'tags' });
    if (go === 'notify') {
      // 🔴 同步发起：能弹就弹（一次两张票：回访 + 扫牌），弹不出来（关掉过 / 一周内拒过）就去设置页自己开
      if (subscribe.canAskNow()) {
        subscribe.maybeAskReminderSub('perks').then(() => {
          const ok = typeof subscribe.scanEverAccepted === 'function' && subscribe.scanEverAccepted();
          if (ok) wx.showToast({ title: '好了，下次有人扫牌会告诉你', icon: 'none' });
          this._build();
        });
      } else if (wx.openSetting) {
        wx.openSetting({ withSubscriptions: true, complete: () => this._build() });
      }
      return;
    }
    if (go === 'call') { wx.navigateTo({ url: '/pages/petdata/petdata?petId=' + encodeURIComponent(id) }); return; } // 那个开关在资料页概览
    if (go === 'phone') { wx.navigateTo({ url: '/pages/owner-info/owner-info' }); return; } // 主人信息页填电话
    if (go === 'make') { // 切到这只、进 TA 的主页，本领列里点「做成动作」
      const p = (this._pets || []).find((x) => x.id === id);
      store.setActivePetId(id);
      try { store.setMyPetLite(Object.assign({ id, name: (p && p.name) || name || '我的宝贝' }, p || {})); } catch (e2) {} // 同上（2026-10-19）
      tabNav.goTab('home', { reload: 1 }); // 首页是底栏标签页（2026-10-20）：switchTab + 重新加载，别的标签页留着
      return;
    }
    if (go === 'unbind') this.onUnbind({ currentTarget: { dataset: { id: tag, name, lostToo: '1' } } });
  },

  // ── 还没挂牌的那只：扫牌绑上（2026-10-14）──
  //   点了直接开相机；认出是我们的牌，就带着 pick=这只 进绑定页——那边一进来就问「把这块牌绑给 X？」，不用再挑一遍。
  onScanFor(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    track('tag_buy_scan', { petId: id, from: 'tags' });
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode', 'wxCode'],
      success: (r) => {
        const path = String((r && r.path) || '');
        const res = String((r && r.result) || '');
        let url = '';
        if (/^\/?pages\/claim\/claim/.test(path)) url = '/' + path.replace(/^\//, '');
        else if (/\/[nt]\/[^/?#\s]+/.test(res)) url = '/pages/claim/claim?q=' + encodeURIComponent(res);
        if (!url) { wx.showToast({ title: '没认出这块牌，换个角度再扫一次', icon: 'none' }); return; }
        if (id) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'pick=' + encodeURIComponent(id);
        wx.navigateTo({ url });
      },
    });
  },

  // 底部唯一的主按钮：还没有牌，去商店看看
  onShop() {
    track('tag_buy_shop', { from: 'tags' });
    tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）：switchTab，失败自己退 reLaunch
  },

  // ── 解绑（可逆）──
  //   2026-09-22：点「解绑」先问是哪一种——
  //     · 解绑，牌还是我的：和以前一样，之后只有他能再绑（防捡到的人占用）；
  //     · 这块牌不是我的，还回去：店员试扫、捡到别人的牌时点错了 → 牌退回出厂新牌，谁都能重新绑（见 onRelease）。
  //   2026-10-14：挂了牌那张卡上只有「牌丢了 / 换一块」一行（lostToo），挂失也收在这里——三样一样都没丢。
  onUnbind(e) {
    const d = (e.currentTarget && e.currentTarget.dataset) || {};
    const tagId = d.id;
    if (!tagId || this.data.busyTag) return;
    const self = this;
    const items = ['换一块：先解绑这块，牌还是我的', '这块牌不是我的，还回去'];
    if (d.lostToo) items.push('牌丢了：停用这块（不能撤销）');
    wx.showActionSheet({
      itemList: items,
      success: (r) => {
        if (r.tapIndex === 0) self._confirmUnbind(e);
        else if (r.tapIndex === 1) self.onRelease(e);
        else if (r.tapIndex === 2) self.onLost(e);
      },
    });
  },

  _confirmUnbind(e) {
    const tagId = e.currentTarget.dataset.id;
    const name = e.currentTarget.dataset.name || '这只';
    const orphan = !!e.currentTarget.dataset.orphan; // 之前绑的那只已经删掉了（visitor-1）
    if (!tagId || this.data.busyTag) return;
    const self = this;
    wx.showModal({
      title: '解绑这块牌？',
      // 会动是跟着牌走的（animUnlocked＝tag_bound），解绑以后主页上的样子就不动了，不说清楚就是骗人
      content: orphan
        ? '之前绑的那张主页已经删掉了。解绑后牌还在你手里，可以绑给别的宝贝。'
        : `解绑后这块牌就先不跟 ${name} 了，TA 学会的动作会先收起来；换一块牌绑上就回来。牌还在你手里，以后也能再绑。`,
      confirmText: '解绑',
      success: (m) => {
        if (!m.confirm) return;
        self.setData({ busyTag: tagId });
        request('/api/tag', { method: 'POST', data: { op: 'unbind', tagId } })
          .then(() => { self.setData({ busyTag: '' }); wx.showToast({ title: '已解绑', icon: 'none' }); self.load(); })
          .catch((err) => {
            self.setData({ busyTag: '' });
            wx.showToast({ title: (err && err.message) || '没解成，再试一下', icon: 'none' });
          });
      },
    });
  },

  // ── 这块牌不是我的，还回去（2026-09-22）──
  //   退回出厂新牌：从他的列表里消失，谁扫到都能重新绑。已挂失的牌不给这个出口（挂失是终态）。
  onRelease(e) {
    const tagId = e.currentTarget.dataset.id;
    if (!tagId || this.data.busyTag) return;
    const self = this;
    wx.showModal({
      title: '这块牌不是你的？',
      content: '还回去以后，这块牌就和你没关系了：会从你的列表里消失，谁扫到都能重新绑。店员试扫、或者捡到别人的牌时点错了，就选这个。',
      confirmText: '还回去',
      success: (m) => {
        if (!m.confirm) return;
        self.setData({ busyTag: tagId });
        request('/api/tag', { method: 'POST', data: { op: 'release', tagId } })
          .then(() => { self.setData({ busyTag: '' }); wx.showToast({ title: '还回去了', icon: 'none' }); self.load(); })
          .catch((err) => {
            self.setData({ busyTag: '' });
            const msg = (err && err.message) || '';
            // 后台还没更新到有这个动作的那一版时，会回「不认识的操作」——别把这句原样甩给用户
            wx.showToast({ title: /不认识的操作/.test(msg) ? '这个还没开通，过几天再试' : (msg || '没还回去，再试一下'), icon: 'none' });
          });
      },
    });
  },

  // ── 挂失（🔴 终态，不可逆）──
  // 用两段确认：第一段说清后果，第二段要求再点一次。不做成一步——这一下按下去就再也回不来了。
  onLost(e) {
    const tagId = e.currentTarget.dataset.id;
    if (!tagId || this.data.busyTag) return;
    const self = this;
    wx.showModal({
      title: '这块牌丢了？',
      content: '挂失之后这块牌会永久停用，别人捡到扫码只会看到「已停用」，看不到宝贝和你的任何信息。\n\n这一步不能撤销，牌只是暂时没在手边的话，先别挂失。',
      confirmText: '牌确实丢了',
      confirmColor: '#d65b5b',
      success: (m) => {
        if (!m.confirm) return;
        wx.showModal({
          title: '再确认一次',
          content: '挂失后无法恢复，也无法重新绑定。确定吗？',
          confirmText: '确定挂失',
          confirmColor: '#d65b5b',
          success: (m2) => {
            if (!m2.confirm) return;
            self.setData({ busyTag: tagId });
            request('/api/tag', { method: 'POST', data: { op: 'lost', tagId } })
              .then(() => { self.setData({ busyTag: '' }); wx.showToast({ title: '已挂失', icon: 'none' }); self.load(); })
              .catch((err) => {
                self.setData({ busyTag: '' });
                wx.showToast({ title: (err && err.message) || '没挂失成，再试一下', icon: 'none' });
              });
          },
        });
      },
    });
  },

  // 绑新牌只能靠扫牌进来（tag_id 在牌上，页面里没法凭空造一个），所以这里只做说明
  onHowToBind() {
    wx.showModal({
      title: '怎么绑一块牌',
      showCancel: false,
      confirmText: '知道了',
      content: '拿到牌之后，用微信扫一扫牌子背面的二维码，就会打开绑定页，选一只宝贝绑上就好。',
    });
  },

  onBack() {
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) });
  },
});
