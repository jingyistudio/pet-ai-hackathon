// components/my-timeline —「我的记录时间轴」(§6.1)
// 把【当前 active 宠物】的 私密日记(logs) + 已公开动态(posts) 合并、按日期倒序，每条带可见范围徽章：
//   · 仅自己(紫锁)   —— 私密日记，带「公开到广场」按钮
//   · 已公开(绿罗盘) —— 已发到广场(可能审核中)，点开看动态；可「设为私密」
// 去重：靠 log.publishedPostId 回链——一条日记公开后，只显示这条 log(标已公开)，不再单列它对应的 post。
//   独立发到广场(无对应 log)的动态，也并进来标「已公开」。
// 内容块组件：无自带滚动，宿主页(profile)提供滚动；宿主 onShow 调 reload() 刷新。
const { request } = require('../../utils/request');
const api = require('../../utils/api');
const store = require('../../utils/store');
const { track } = require('../../utils/track');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags'); // 家人那一档开没开（关着就不摆「家人」）
// 改谁能看的三档（2026-10-22 · 1.4.2 ①）：和发日常时选的那三颗一个说法（pkg-social/post-new「只有你 / 家人 / 所有人」）
const RANGE_LABEL = { private: '只有你', family: '家人', public: '所有人（公开到广场）' };

const LOG_PAGE_SIZE = 20;     // 与 api/logs.js 的 PAGE_SIZE 一致（后端按 OFFSET 分页，页号要靠它换算）
const MAX_RELOAD_PAGES = 6;   // 刷新时最多重新拉回这么多页，别让一次返回变成十几个请求
const AUTO_FILL_MIN = 8;      // 显示不到这么多条、后面还有 → 自己再翻一页（不够一屏时滚不到底）

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function ymdToTs(ymd) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : 0; }
function tsToYmd(ts) { if (!ts) return ''; const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function todayYmd() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function dateLabel(ymd) {
  if (!ymd) return '';
  const today = todayYmd();
  if (ymd === today) return '今天';
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (ymd === (y.getFullYear() + '-' + pad(y.getMonth() + 1) + '-' + pad(y.getDate()))) return '昨天';
  const p = ymd.split('-');
  return (p[0] === today.slice(0, 4) ? '' : p[0] + '年') + parseInt(p[1], 10) + '月' + parseInt(p[2], 10) + '日';
}
function snippet(s, n) { s = (s || '').trim().replace(/\s+/g, ' '); n = n || 48; return s.length > n ? s.slice(0, n) + '…' : s; }
// 月份标签：当年只显「7月」，跨年显「2025年12月」。给时间轴按月分隔用。
function monthLabel(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '年') + (d.getMonth() + 1) + '月';
}

Component({
  properties: {
    petId: { type: String, value: '' },
    petName: { type: String, value: '' },
  },
  data: {
    items: [],
    loading: false,
    empty: false,
    hasMore: false,      // 两路里还有没拉完的（日记 / 动态）
    loadingMore: false,  // 正在往前翻
    //   「设为私密」照样有——那是把已经公开的收回来，合规通道不能藏。
    slim: false,
  },
  lifetimes: {
    attached() {
      try { this.setData({ slim: require('../../utils/social-slim').slimOn() }); } catch (e) {}
    },
  },
  observers: {
    petId(id) {
      // 切宠 → 重载（首次属性赋值也走这里；_loadedFor 防同一只重复拉）。
      if (id && id !== this._loadedFor) this.reload();
    },
  },
  methods: {
    // 宿主(pet-daily)在 onShow 里调它刷新（发完记录/公开后返回能立即看到最新）。
    // 翻页（2026-09-19 · social-1）：以前只拉日记第 0 页（20 条）+ 所有宠物合起来最近 30 条动态，
    //   更早的记录往下滑也出不来，看起来就是「记录丢了」；养两只的，一只发得多就把另一只的动态挤没了。
    //   现在两路各自翻页：日记按 page 翻到 hasMore=false；动态按这只宠物 + 游标翻（后端 ownPetId/before，
    //   线上老后端不认这两个参数时照旧回最近 30 条、没有 nextBefore = 动态这一路只有一页，日记照样能翻）。
    // 刷新时按「之前翻到第几页」重新拉回同样深度（最多 MAX_RELOAD_PAGES 页），
    //   否则点开一张照片 / 一条动态再回来，列表缩回第一页、滚动位置整个丢掉。
    reload() {
      const petId = this.data.petId;
      if (!petId) { this.setData({ items: [], empty: true, loading: false, hasMore: false, loadingMore: false }); return; }
      if (petId !== this._depthFor) { this._depthFor = petId; this._wantLogPages = 1; this._wantPostPages = 1; }
      this._loadedFor = petId;
      const gen = (this._gen = (this._gen || 0) + 1); // 期间又切宠 / 又刷新 → 旧结果一律作废
      const logPages = Math.min(MAX_RELOAD_PAGES, Math.max(1, this._wantLogPages || 1));
      const postPages = Math.min(MAX_RELOAD_PAGES, Math.max(1, this._wantPostPages || 1));
      this._busyMore = false;
      this.setData({ loading: true, loadingMore: false });
      Promise.all([
        this._fetchLogPagesUpTo(petId, logPages),
        this._fetchPostPagesUpTo(petId, postPages),
      ]).then(([logPagesGot, postPagesGot]) => {
        if (gen !== this._gen || this.data.petId !== petId) return; // 期间又切宠了 → 丢弃这次结果
        this._resetLists();
        logPagesGot.forEach((r, i) => this._ingestLogs(r, i));
        postPagesGot.forEach((r) => this._ingestPosts(r, petId));
        this._render(false); // 刷新 = 以后端这一刻为准，整列重建
        this.setData({ loading: false });
        this._autoFill();
        // 弱网补同步：本地还没同步上后端的日记(synced:false)静默补发（store 内限 3 条/次+防重入）；
        // 本时间轴只显示后端数据 → 补上了(n>0)就再拉一次，让它出现；n=0 不再拉，防循环。
        store.resyncPendingLogs(petId).then((n) => {
          if (n > 0 && this.data.petId === petId) this.reload();
        }).catch(() => {});
      }).catch(() => { if (gen === this._gen) this.setData({ loading: false }); });
    },

    // 宿主滚到底时调（pet-daily 的 scroll-view bindscrolltolower）。只拉「挡住下一段」的那一路：
    //   能显示到哪儿 = 两路都已经拉到的时间段（见 _render 的 cutoff），所以拉「边界更靠新」的那一路才会多露出东西。
    loadMore() {
      const petId = this.data.petId;
      if (!petId || this._busyMore || this.data.loading || petId !== this._loadedFor) return;
      if (!this._logsMore && !this._postsMore) return;
      const logF = this._logFrontier();
      const postF = this._postFrontier();
      const cutoff = Math.max(logF, postF);
      const wantLogs = this._logsMore && logF >= cutoff;
      const wantPosts = this._postsMore && postF >= cutoff;
      if (!wantLogs && !wantPosts) return;
      const gen = this._gen;
      const logPage = this._nextLogPage();
      this._busyMore = true;
      this.setData({ loadingMore: true });
      // failed：这一轮有一路没拉到（断网 / 后端报错）。这时绝不能再自动补翻——
      //   _autoFill → loadMore → 又失败 → _autoFill… 会变成每一帧一个请求的死循环（2026-09-19 复核实测 300ms 打了 221 次）。
      //   失败就停在这儿，等用户再滑到底或下次刷新时再试。
      let failed = false;
      Promise.all([
        wantLogs ? this._fetchLogPage(petId, logPage).catch(() => null) : null,
        wantPosts ? this._fetchPostPage(petId, this._postCursor).catch(() => null) : null,
      ]).then(([lr, pr]) => {
        if (gen !== this._gen || this.data.petId !== petId) return;
        failed = (wantLogs && !lr) || (wantPosts && !pr);
        if (lr) { this._ingestLogs(lr, logPage); this._wantLogPages = Math.max(this._wantLogPages || 1, logPage + 1); }
        if (pr) { this._ingestPosts(pr, petId); this._wantPostPages = (this._wantPostPages || 1) + 1; }
        this._render(true);
      }).catch(() => { failed = true; }).then(() => {
        if (gen !== this._gen) return;
        this._busyMore = false;
        this.setData({ loadingMore: false });
        if (!failed) this._autoFill();
      });
    },

    // 一屏都没铺满、但后面还有 → 自己再往下翻一页（scroll-view 不够长时根本触发不了「滚到底」）。
    _autoFill() {
      if ((this.data.items || []).length >= AUTO_FILL_MIN) return;
      if (!this._logsMore && !this._postsMore) return;
      setTimeout(() => this.loadMore(), 0);
    },

    // ── 两路数据的拉取 / 入账 ───────────────────────────────────────────────────────
    _fetchLogPage(petId, page) {
      return request('/api/logs?petId=' + encodeURIComponent(petId) + '&page=' + page, {});
    },
    // 依次拉第 0..n-1 页，遇到失败就停在那儿（中间缺一页会让「已经拉到的时间段」里凭空少几条）。
    _fetchLogPagesUpTo(petId, n) {
      const out = [];
      const step = (i) => this._fetchLogPage(petId, i).then((r) => {
        out.push(r || { logs: [], hasMore: false });
        if (r && r.hasMore && i + 1 < n) return step(i + 1);
        return out;
      });
      return step(0).catch(() => out);
    },
    _fetchPostPage(petId, before) {
      return request('/api/posts?mine=1&ownPetId=' + encodeURIComponent(petId) + (before ? '&before=' + encodeURIComponent(before) : ''), {});
    },
    _fetchPostPagesUpTo(petId, n) {
      const out = [];
      const step = (i, before) => this._fetchPostPage(petId, before).then((r) => {
        out.push(r || { items: [] });
        const next = r && r.nextBefore;
        if (next && i + 1 < n) return step(i + 1, next);
        return out;
      });
      return step(0, null).catch(() => out);
    },
    _resetLists() {
      this._logList = []; this._logIds = {}; this._logsMore = false; this._logPageFloor = 0;
      this._postList = []; this._postIds = {}; this._postsMore = false; this._postCursor = null;
    },
    _ingestLogs(r, page) {
      const logs = (r && r.logs) || [];
      let added = 0;
      logs.forEach((l) => {
        if (!l || !l.id || this._logIds[l.id]) return; // 按 id 去重：刷新和翻页撞车、或页边界挪动时不出重复卡
        this._logIds[l.id] = 1; this._logList.push(l); added += 1;
      });
      this._logsMore = !!(r && r.hasMore);
      // 这一页一条新的都没有、后端又说还有 → 下次直接跳过这一页，保证一定往前走（别原地打转）。
      if (!added && this._logsMore) this._logPageFloor = Math.max(this._logPageFloor || 0, page + 1);
    },
    _ingestPosts(r, petId) {
      ((r && r.items) || []).forEach((p) => {
        if (!p || !p.id || p.petId !== petId || this._postIds[p.id]) return; // 老后端回的是所有宠物的，照旧按 petId 过滤
        this._postIds[p.id] = 1; this._postList.push(p);
      });
      this._postCursor = (r && r.nextBefore) || null;
      this._postsMore = !!this._postCursor;
    },
    // 下一页日记从第几页拉：后端按 OFFSET 分页，本地删掉几条后要往回挪，否则会跳过几条。
    //   按「还在的条数」算页号，重叠的部分靠 id 去重。
    _nextLogPage() {
      return Math.max(Math.floor((this._logList || []).length / LOG_PAGE_SIZE), this._logPageFloor || 0);
    },
    // 每一路「已经拉到哪儿」：还有更多时 = 已拉到的最早那条的时间；拉完了 = 负无穷（不挡）。
    _logFrontier() {
      if (!this._logsMore || !(this._logList || []).length) return -Infinity;
      return this._logList.reduce((m, l) => Math.min(m, ymdToTs(l.date)), Infinity);
    },
    _postFrontier() {
      if (!this._postsMore || !(this._postList || []).length) return -Infinity;
      return this._postList.reduce((m, p) => Math.min(m, new Date(p.createdAt).getTime() || 0), Infinity);
    },

    // 把两路合成时间轴。只显示「两路都已经拉到」的时间段（cutoff 之后），还没拉到的留到下一次，
    //   否则会出现「先显示 3 月的动态、翻一页日记后 5 月的日记又插到它上面」这种跳动。
    // keepPatched=true（翻页时）：已经显示的卡沿用当前那份（公开/私密刚切过、正在处理中的状态不被冲掉）。
    _render(keepPatched) {
      const logs = this._logList || [];
      const posts = this._postList || [];
      const cutoff = Math.max(this._logFrontier(), this._postFrontier());
      const prevByKey = {};
      if (keepPatched) (this.data.items || []).forEach((it) => { if (it && it.key) prevByKey[it.key] = it; });
      const linked = {};
      const postMap = {};
      logs.forEach((l) => { if (l && l.publishedPostId) linked[l.publishedPostId] = 1; });
      posts.forEach((p) => { if (p && p.id) postMap[p.id] = p; });
      // 公开态 → 徽章文案 + 是否遮封面。removed=管理员下架 / rejected=没过审:都不渲染封面(否则拿失效URL显破图框),
      //   改成一句温和说明。reviewing/public 正常显示。
      const labelPublic = (st) => {
        if (st === 'reviewing') return { statusText: '审核中', hideCover: false, note: '' };
        if (st === 'removed') return { statusText: '已下架', hideCover: true, note: '这条已经从广场撤下了' };
        if (st === 'rejected') return { statusText: '没通过审核', hideCover: true, note: '这条没通过审核，改一改可以重新公开' };
        return { statusText: '已公开', hideCover: false, note: '' };
      };
      const items = [];
      logs.forEach((l) => {
        if (!l || !l.id) return;
        // 新后端直接带回那条公开动态的真实状态（publishedPostStatus）；老后端没有 → 退回老办法：去「我的动态」里对。
        const realSt = l.publishedPostId ? (l.publishedPostStatus || '') : '';
        // 在广场上被主人自己「设为私密」的那条：对外已经看不到了，按「仅自己」显示，点「公开到广场」后端会直接翻回公开。
        const pub = !!l.publishedPostId && realSt !== 'private';
        const photos = Array.isArray(l.photos) ? l.photos : [];
        const linkedPost = pub ? postMap[l.publishedPostId] : null;
        // 已公开的私密日记:读它对应 post 的真实状态(审核中/已下架/没通过),别一律标「已公开」误导。
        const lab = pub ? labelPublic(realSt || (linkedPost ? linkedPost.status : 'public')) : { statusText: '仅自己', hideCover: false, note: '' };
        items.push({
          key: 'log-' + l.id, kind: 'log', logId: l.id, postId: pub ? l.publishedPostId : '',
          ts: ymdToTs(l.date), dateLabel: dateLabel(l.date),
          text: snippet(l.text), photos, photoCount: photos.length,
          // ⚠️ 封面只由【这条日记自己的私密照片】决定：公开副本被下架/没过审时,私密照片本身仍然有效,
          //    不该跟着一起遮掉(那样时间轴看不到、点进详情却还在,自相矛盾)。lab 只管徽章文案与说明。
          thumb: photos[0] || '', hideCover: false, stateNote: lab.note,
          vis: pub ? 'public' : 'private', statusText: lab.statusText,
          editableVis: true,                 // 私密日记 / 由日记公开出去的 → 都能双向切换
          canPublish: !pub, canUnpublish: pub,
          busy: false,
        });
      });
      posts.forEach((p) => {
        if (!p || !p.id || linked[p.id]) return;              // 已由 log 代表 → 不重复显示
        if (p.status === 'deleted') return;                   // 自己删掉的独立帖不复活(后端也已排除,双保险);
        // 被管理员下架的(removed)仍显示为「已下架」让作者知道(与后端 listMyPosts 保留 admin 下架一致),下方 labelPublic 收起破图框
        const photos = Array.isArray(p.images) ? p.images : [];
        const isPriv = p.status === 'private';               // 降级私密:图仍有效,正常显示
        // 🔁 排 bug 5-1（2026-10-13 · 后台 v120 起报 'family'）：「家人可见」那条以前被报成 public，标「已公开」还给「设为私密」开关。
        //   现在独立日常一律给一颗「改谁能看」，三档互改；私密日记（上面 kind='log'）照旧只有公开 / 私密两档。
        const isFam = p.status === 'family';
        const lab = isPriv ? { statusText: '仅自己', hideCover: false, note: '' } : (isFam ? { statusText: '家人可见', hideCover: false, note: '' } : labelPublic(p.status));
        // 独立公开动态(无私密日记副本)现在也能切:public/reviewing/private 之间靠 setPostVisibility 直接翻，
        //   不重传图/不重新送审。removed(admin下架)/rejected(没过审) 不给切——那要走另一条产品路径(重新提交/申诉)。
        const editable = p.status === 'public' || p.status === 'reviewing' || isPriv || isFam;
        items.push({
          key: 'post-' + p.id, kind: 'post', logId: '', postId: p.id,
          ts: new Date(p.createdAt).getTime() || 0, dateLabel: dateLabel(tsToYmd(new Date(p.createdAt).getTime())),
          text: snippet(p.title ? (p.title + ' · ' + p.text) : p.text), photos, photoCount: photos.length,
          thumb: lab.hideCover ? '' : (photos[0] || ''), hideCover: lab.hideCover, stateNote: lab.note,
          vis: isPriv ? 'private' : (isFam ? 'family' : 'public'), statusText: lab.statusText,
          editableVis: editable,
          canRange: editable, canPublish: false, canUnpublish: false, // 独立日常：一颗「改谁能看」（onRange），不再是公开 / 私密两颗
          busy: false,
        });
      });
      const shown = items
        .filter((it) => it.ts >= cutoff)
        .map((it) => (prevByKey[it.key] ? Object.assign({}, prevByKey[it.key]) : it));
      shown.sort((a, b) => b.ts - a.ts);
      // 月份分组：每个月第一条打 monthHead(如「7月」)，wxml 据此在该条前插一行月份分隔，像相册/朋友圈按月看。
      let lastMonth = '';
      shown.forEach((it) => {
        const d = it.ts ? new Date(it.ts) : null;
        const mk = d ? (d.getFullYear() + '-' + (d.getMonth() + 1)) : '';
        if (mk && mk !== lastMonth) { it.monthHead = monthLabel(it.ts); lastMonth = mk; }
        else it.monthHead = '';
      });
      const more = !!(this._logsMore || this._postsMore);
      this.setData({ items: shown, empty: shown.length === 0 && !more, hasMore: more });
    },

    // 点整条：公开的 → 进动态详情；私密的 → 预览照片。
    onOpen(e) {
      const d = e.currentTarget.dataset;
      if (d.pid) { wx.navigateTo({ url: '/pages/post/post?id=' + d.pid }); return; }
      const it = (this.data.items || []).find((x) => x.key === d.key);
      if (it && it.photos && it.photos.length) wx.previewImage({ current: it.photos[0], urls: it.photos });
    },

    // 记录卡内定位 + 局部更新助手：切可见范围只改这一条(不整列表 reload → 不闪不跳)。
    _idxByKey(key) { return (this.data.items || []).findIndex((x) => x.key === key); },
    _patchItem(idx, patch) {
      const out = {}; Object.keys(patch).forEach((k) => { out['items[' + idx + '].' + k] = patch[k]; }); return out;
    },

    // 封面图加载失败(私图代理URL过期 / 公开图失效)→ 收起封面退化成干净文字卡,绝不留一片破图框。
    //   ⚠️ 绝不静默收起：静默会把「后端根本没存照片」和「照片存了但加载不出来」压成同一个外观(纯文字卡),
    //   真相被吞掉、只能靠猜(2026-07-25 踩过)。所以先重试一次,仍失败就留一句人话 + 埋点。
    onCoverError(e) {
      const key = e.currentTarget.dataset.key;
      const idx = this._idxByKey(key);
      if (idx < 0) return;
      const it = this.data.items[idx] || {};
      if (!it._retried && it.thumb) { // 慢网/瞬时失败先重试一次(拼个参数强制重取,私图代理URL的签名不受影响)
        this.setData(this._patchItem(idx, { _retried: true, thumb: it.thumb + (it.thumb.indexOf('?') > 0 ? '&' : '?') + 'r=1' }));
        return;
      }
      try { track('timeline_img_load_fail', { key: key, url: String(it.thumb || '').slice(0, 60) }); } catch (e2) {}
      this.setData(this._patchItem(idx, { thumb: '', hideCover: true, stateNote: it.stateNote || '照片没能加载出来，下拉刷新再试试' }));
    },

    // 「处理中…」占位块吞掉点击(catchtap),别让它冒泡到整卡 onOpen(此时 postId 已被乐观清空,会误弹照片预览)。
    onBusyTap() {},

    // 私密 → 公开：确认(有照片时带敏感信息提示) → 乐观切 + 后台提交 + 失败回滚。
    //   ⚠️ 全程按 key 定位、不按 idx——确认框弹着时列表若被 reload 重排(如弱网补同步成功触发的自发 reload),
    //   裸 idx 会指到【另一张卡】→ 可能把别人的私密日记公开出去(隐私事故)。照 onCoverError 的 key 模式来。
    //   guard 用 editableVis(不用 logId)——独立公开动态(kind='post')没有 logId 也能切。
    onPublish(e) {
      const key = e.currentTarget.dataset.key;
      const it = (this.data.items || []).find((x) => x.key === key);
      if (!it || !it.editableVis || it.busy) return;
      const hasPhoto = !!it.photoCount;
      // 独立动态是「重新翻开」之前已发布过的内容(不重传图/不重新送审)，措辞别再提「先经过审核」。
      const reopening = it.kind === 'post';
      wx.showModal({
        title: '公开到广场？',
        content: reopening
          ? '公开后大家又能在广场看到这条了。'
          : (hasPhoto
            ? '公开后大家都能在广场看到这条（照片会先经过审核）。请确认照片里没有他人隐私、也没有未成年人隐私。'
            : '公开后大家都能在广场看到这条。'),
        confirmText: '公开', cancelText: '再想想',
        success: (m) => { if (m.confirm) this._setVisibility(key, 'public', hasPhoto); },
      });
    },

    // 公开 → 私密：撤回可逆,轻确认防误点 → 乐观切 + 后台提交 + 失败回滚。
    onUnpublish(e) {
      const key = e.currentTarget.dataset.key;
      const it = (this.data.items || []).find((x) => x.key === key);
      if (!it || !it.editableVis || it.busy) return;
      wx.showModal({
        title: '设为私密？', content: '这条会从广场撤下，只有你自己能看到（记录本身留着）。',
        confirmText: '设为私密', cancelText: '取消',
        success: (m) => { if (m.confirm) this._setVisibility(key, 'private', false); },
      });
    },

    // 独立日常「改谁能看」（2026-10-22 · 1.4.2 ①）：列出另外两档（家人那档看开关；精简模式不摆「所有人」）→ 确认 → 共用 _setVisibility。
    onRange(e) {
      const key = e.currentTarget.dataset.key;
      const it = (this.data.items || []).find((x) => x.key === key);
      if (!it || !it.editableVis || it.busy || it.kind !== 'post') return;
      const opts = [];
      if (it.vis !== 'private') opts.push('private');
      if (FAMILY_UI_ENABLED && it.vis !== 'family') opts.push('family');
      if (!this.data.slim && it.vis !== 'public') opts.push('public');
      if (!opts.length) return;
      wx.showActionSheet({
        itemList: opts.map((v) => RANGE_LABEL[v]),
        success: (r) => { const v = opts[r.tapIndex]; if (v) this._confirmRange(key, v); },
      });
    },
    _confirmRange(key, v) {
      const it = (this.data.items || []).find((x) => x.key === key);
      if (!it) return;
      const hasPhoto = !!it.photoCount;
      const m = v === 'public'
        ? { title: '公开到广场？', content: hasPhoto ? '公开后喜欢小动物的人都能在广场看到这条。请确认照片里没有他人隐私、也没有未成年人隐私。' : '公开后喜欢小动物的人都能在广场看到这条。', confirmText: '公开' }
        : (v === 'family'
          ? { title: '改成家人可见？', content: '这条只有你和家人能看到，不会出现在广场上。', confirmText: '改成家人' }
          : { title: '改成只有你？', content: '这条只有你自己能看到，家人和朋友都看不到了（记录本身留着）。', confirmText: '改成只有你' });
      wx.showModal({ title: m.title, content: m.content, confirmText: m.confirmText, cancelText: '再想想',
        success: (r) => { if (r.confirm) this._setVisibility(key, v, hasPhoto); } });
    },

    // 双向切换共用一段：乐观更新(立刻变徽章/按钮·不 reload·不全屏 loading·不闪) → 请求 → 成功定妆 / 失败整条回滚。
    //   按 key 定位:每次 setData 前现求下标并校验仍是当初那张卡(reload 可能重排/替换 items),命中不到就安全放弃——
    //   杜绝"切错卡 / 公开错私密日记"。请求只认 logId/postId 快照,不受移位影响。
    //   kind='log'(私密日记/由日记公开出去的) 走 /api/logs/publish；kind='post'(独立公开动态) 直接翻 visibility，
    //   不重传图/不重新送审——两条链路语义不同，落地是唯一区别点，乐观更新与回滚逻辑完全共用。
    _setVisibility(key, target, agreeSensitive) {
      const it0 = (this.data.items || []).find((x) => x.key === key);
      if (!it0 || it0.busy || !it0.editableVis) return;
      const isPost = it0.kind === 'post';
      const logId = it0.logId;
      const postId = it0.postId;
      const prev = { vis: it0.vis, statusText: it0.statusText, postId: it0.postId, canPublish: it0.canPublish, canUnpublish: it0.canUnpublish };
      const isRange = !!it0.canRange; // 独立日常（三档）：按钮一直是「改谁能看」，不翻公开 / 私密两颗
      // 只对"仍是这张 key"的卡打补丁;卡没了/换位了就放弃这次 setData(返回是否命中)。
      const patch = (p) => {
        const i = this._idxByKey(key);
        if (i < 0 || (this.data.items[i] || {}).key !== key) return false;
        this.setData(this._patchItem(i, p));
        return true;
      };
      const optimistic = target === 'public'
        ? { vis: 'public', statusText: (!isPost && it0.photoCount > 0) ? '审核中' : '已公开', canPublish: false, canUnpublish: !isRange, busy: true }
        : (target === 'family'
          ? { vis: 'family', statusText: '家人可见', busy: true }
          : { vis: 'private', statusText: '仅自己', postId: isPost ? it0.postId : '', canPublish: !isRange, canUnpublish: false, busy: true });
      if (!patch(optimistic)) return;
      const req = isPost
        ? api.setPostVisibility(postId, target)
        : (target === 'public'
          ? request('/api/logs/publish', { method: 'POST', data: { logId: logId, agreeSensitive: !!agreeSensitive } })
          : request('/api/logs/publish?logId=' + encodeURIComponent(logId), { method: 'DELETE' }));
      req.then((r) => {
        const done = target === 'public'
          // isPost：postId 本就没变(同一条动态被重新翻开，不是新建)，别被 setPostVisibility 回包里没有的字段清空。
          ? { busy: false, postId: isPost ? postId : ((r && r.postId) || ''), statusText: (r && r.status === 'reviewing') ? '审核中' : '已公开', canPublish: false, canUnpublish: !isRange }
          : { busy: false };
        patch(done);
        wx.showToast({
          title: target === 'public'
            ? ((r && r.status === 'reviewing') ? '已提交，审核通过大家就能看到啦' : '已公开到广场')
            : (target === 'family' ? '已改成家人可见' : '已设为私密，只有你能看到'),
          icon: 'none',
        });
      }).catch((err) => {
        patch(Object.assign({ busy: false }, prev)); // 失败整条回滚,不留半切状态
        // 优先用后端给的原因(如"广场还没正式开放"这类不是"重试就行"的情况)，没有才用通用兜底文案。
        const msg = (err && err.message) || (target === 'public' ? '没能公开，歇一下再试试～' : (target === 'family' ? '没能改，歇一下再试试～' : '没能撤回，歇一下再试试～'));
        wx.showToast({ title: msg, icon: 'none', duration: 2400 });
      });
    },

    // 每条右上「···」→ 只留「删除」(公开/私密切换已做成卡上可见按钮,不再藏进菜单)。
    onMore(e) {
      const idx = this._idxByKey(e.currentTarget.dataset.key);
      if (idx < 0) return;
      const it = this.data.items[idx];
      // 独立日常多一项「改文字」（2026-10-22 · 1.4.2 ②）：跳详情页、直接打开改文字半屏（只改字，照片不动）；私密日记照旧只有删除。
      const acts = it.kind === 'post' && it.postId && it.editableVis ? ['改文字', '删除'] : ['删除'];
      wx.showActionSheet({
        itemList: acts,
        success: (r) => {
          const a = acts[r.tapIndex];
          if (a === '改文字') wx.navigateTo({ url: '/pages/post/post?id=' + encodeURIComponent(it.postId) + '&edit=1' });
          else if (a === '删除') this._confirmDelete(it);
        },
      });
    },

    // 删除这条记录：先二次确认(红字·防手滑) → 删后端(私密日记走 /api/logs；独立/已公开的顺手删广场那条) → 本地清 + 列表移除。
    _confirmDelete(it) {
      wx.showModal({
        title: '删除这条记录？',
        content: it.vis === 'public' ? '删掉后你和朋友都看不到这条了，删了找不回。' : (it.vis === 'family' ? '删掉后你和家人都看不到这条了，删了找不回。' : '删掉后就找不回了哦。'),
        confirmText: '删除', confirmColor: '#d65b5b', cancelText: '再想想',
        success: (m) => { if (m.confirm) this._doDelete(it); },
      });
    },
    _doDelete(it) {
      wx.showLoading({ title: '删除中…', mask: true });
      // 主删：有私密日记就删日记；否则(独立公开动态)删 post。主删失败=报错不动列表。
      const primary = it.logId
        ? request('/api/logs?id=' + encodeURIComponent(it.logId), { method: 'DELETE' })
        : api.deletePost(it.postId);
      primary.then(() => {
        // 若这条是「已公开的私密记录」(既有 log 又有 post) → 顺手把广场那条也撤(best-effort)。
        if (it.logId && it.postId) return api.deletePost(it.postId).catch(() => {});
      }).then(() => {
        try { if (it.logId) { store.delLog(this.data.petId, it.logId); store.markLogDeleted(this.data.petId, it.logId); } } catch (e) {}
        wx.hideLoading();
        wx.showToast({ title: '已删除', icon: 'none' });
        // 翻页用的两份底账也要一起划掉（2026-09-19）：不划的话，下一次翻页重建时它会原样回来；
        //   日记公开出去的那条动态也要划——日记没了，它就不再被「由日记代表」，会冒成一张独立的「已公开」卡。
        const dropPostIds = {};
        if (it.postId) dropPostIds[it.postId] = 1;
        if (it.logId && this._logIds && this._logIds[it.logId]) {
          (this._logList || []).forEach((l) => { if (l.id === it.logId && l.publishedPostId) dropPostIds[l.publishedPostId] = 1; });
          delete this._logIds[it.logId];
          this._logList = (this._logList || []).filter((l) => l.id !== it.logId);
        }
        if (this._postIds) {
          Object.keys(dropPostIds).forEach((pid) => { delete this._postIds[pid]; });
          this._postList = (this._postList || []).filter((p) => !dropPostIds[p.id]);
        }
        const items = (this.data.items || []).filter((x) => x.key !== it.key);
        this.setData({ items, empty: items.length === 0 && !this.data.hasMore });
      }).catch(() => {
        wx.hideLoading();
        wx.showModal({ title: '没能删除', content: '刚刚没成功，歇一下再试试～', showCancel: false, confirmText: '知道了' });
      });
    },

    // 周边转化钩子：从「我的记录」直接去周边(用该宠物形象做帽/手办)，挂本月「周边转化」目标。
    // 带 petId 上下文给商店(后续商店可据此做「用你家宝贝的形象」个性化)。
    onMakeMerch() {
      tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）：switchTab；商店页从来没读过 from / petId
    },
  },
});
