// 动态详情 · 真实照片社交（执行端 A）。图为主 + 标题/正文 + 评论闭环 + 赞/藏/认识/举报/删除。
const api = require('../../utils/api');
const { track } = require('../../utils/track');
const { lightTap } = require('../../utils/haptics');
const { demoPost } = require('../../utils/social-demo');
const { SOCIAL_UI_ENABLED, FAMILY_UI_ENABLED } = require('../../utils/build-flags');
// 改谁能看的三档（2026-10-22 · 1.4.2 ①）：和发日常时选的那三颗一个说法（pkg-social/post-new），时间线里同一套（components/my-timeline）
const RANGE_LABEL = { private: '只有你', family: '家人', public: '所有人（公开到广场）' };

Page({
  data: {
    safeTop: 20,
    petOwnerView: false, // 我是这只的主人、帖不是我写的（家人发的）→ ··· 里多「撤下」（排 bug 5-17）
    socialUiEnabled: SOCIAL_UI_ENABLED,
    followUi: true, // 社交减法（utils/social-slim.js）开着＝false：心心名单里不摆「关注 TA」；顶上「＋ 关注」后台本来就不给（canFollow=false）
    postId: '',
    demo: false,
    loaded: false,
    loadError: false,
    post: null,
    comments: [],
    commentText: '',
    sending: false,
    rel: { isFollowing: false, canFollow: false, busy: false },
    reasons: [],
    // 心心名单（T-ECHO 第三刀）：只有动态的主人看得到。
    //   页面上只占一行（头像叠放 + 一句话 + ›），点这一行才从底部弹半屏名单——
    //   规矩与评论一致：外面只显示数字，点进去才看内容（页面不能再被拉长）。
    likersLine: '',
    likerFaces: [],
    lk: { show: false, items: [], anon: 0, cursor: '', loading: false, noMore: false, loaded: false },
    // 改文字半屏（2026-10-22 · 1.4.2 ②）：只改标题 + 正文，照片不动
    edit: { show: false, title: '', text: '', busy: false },
  },

  onLoad(options) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const postId = (options && options.id) ? String(options.id) : '';
    const demo = !!(options && options.demo);
    this._wantEdit = !!(options && options.edit === '1'); // 时间线 ··· 「改文字」跳进来：加载完直接打开改文字半屏
    let followUi = true;
    try { followUi = !require('../../utils/social-slim').slimOn(); } catch (e) {}
    this.setData({ safeTop: top, postId, demo, followUi });
    if (!demo) api.getReportReasons().then((r) => { if (r && r.reasons) this.setData({ reasons: r.reasons }); }).catch(() => {});
    this.load();
  },

  load() {
    if (this.data.demo) { this.loadDemo(); return; }
    if (!this.data.postId) { this.setData({ loadError: true }); return; }
    api.getPostDetail(this.data.postId).then((r) => {
      const post = r && r.post;
      if (!post) { this.setData({ loadError: true }); return; }
      this.setData({ post, loaded: true, loadError: false });
      if (this._wantEdit) { this._wantEdit = false; if (this._canEdit()) this._openEdit(); }
      this._syncTimelineMenu();
      this._checkPetOwner(post);
      this.loadComments();
      this.loadFollow(post.petId);
      this.loadLikers(true);
    }).catch(() => this.setData({ loadError: true }));
  },

  // 示例预览：本地示例内容直出（无后端），赞/评论仅本地演示。
  loadDemo() {
    const d = demoPost(this.data.postId);
    if (!d) { this.setData({ loadError: true }); return; }
    this.setData({ post: d.post, comments: d.comments, loaded: true, loadError: false, rel: { isFollowing: false, canFollow: false, busy: false } });
  },

  loadComments() {
    if (!SOCIAL_UI_ENABLED) return; // 不拉评论，省一次请求

    api.getComments(this.data.postId).then((r) => {
      this.setData({ comments: (r && r.comments) || [] });
    }).catch(() => {});
  },

  loadFollow(petId) {
    if (!petId) return;
    api.request('/api/pet/follow?petId=' + encodeURIComponent(petId)).then((r) => {
      const rel = (r && r.relationship) || {};
      this.setData({ rel: { isFollowing: !!rel.isFollowing, canFollow: rel.canFollow !== false && !!rel.canFollow, busy: false } });
    }).catch(() => {});
  },

  // ── 心心名单（只有动态的主人拿得到；后端对非作者直接 403）──────────────────────────
  // reset=true → 从头拉第一页并重算那一行摘要；reset=false → 半屏触底翻页。
  loadLikers(reset) {
    if (!SOCIAL_UI_ENABLED || this.data.demo) return;
    const post = this.data.post;
    if (!post || !post.mine) return;                       // 不是自己的动态：这一行根本不渲染，也不发请求
    if (reset && !(Number(post.likes) > 0)) return;        // 一颗心心都还没有：省一次请求
    if (this.data.lk.loading) return;
    if (!reset && this.data.lk.noMore) return;
    const cursor = reset ? '' : this.data.lk.cursor;
    this.setData({ 'lk.loading': true });
    api.getPostLikers(this.data.postId, cursor).then((r) => {
      const raw = (r && r.items) || [];
      // 还没做主页的朋友不单独占一行，合并成一句不点名的话（防匿名号刷曝光位）。
      const named = raw.filter((it) => it && it.petId).map((it) => ({
        petId: it.petId,
        name: it.name || '一位朋友',
        avatar: it.avatar || '/assets/mimi-avatar.png',
        sub: it.persona || '',
        official: !!it.official,
        isFollowing: !!it.isFollowing,
        busy: false,
      }));
      const items = reset ? named : this.data.lk.items.concat(named);
      const anon = (reset ? 0 : this.data.lk.anon) + (raw.length - named.length);
      const next = (r && r.nextCursor) || '';
      this.setData({
        'lk.items': items, 'lk.anon': anon, 'lk.cursor': next,
        'lk.noMore': !next, 'lk.loading': false, 'lk.loaded': true,
      });
      this.buildLikersLine();
    }).catch(() => this.setData({ 'lk.loading': false }));
  },

  // 那一行摘要：「谬谬、小白 和另外 3 位给了心心」。
  // 全部拉完时人数以名单为准（作者给自己点的那颗心心后端已排除，用 likes 会多算一个）；
  // 还有下一页时才回落到公开的 likes 数。
  buildLikersLine() {
    const lk = this.data.lk;
    const known = lk.items.length + lk.anon;
    const total = lk.noMore ? known : Math.max(Number((this.data.post || {}).likes) || 0, known);
    if (!total) { this.setData({ likersLine: '', likerFaces: [] }); return; }
    const names = lk.items.slice(0, 2).map((it) => it.name);
    const faces = lk.items.slice(0, 3).map((it, i) => ({ id: it.petId, url: it.avatar, ov: i > 0 }));
    let line;
    if (!names.length) {
      line = total + ' 位朋友给了心心';
    } else {
      const rest = Math.max(0, total - names.length);
      line = rest > 0 ? (names.join('、') + ' 和另外 ' + rest + ' 位给了心心') : (names.join('、') + ' 给了心心');
    }
    this.setData({ likersLine: line, likerFaces: faces });
  },

  onOpenLikers() {
    if (!SOCIAL_UI_ENABLED) return;
    const post = this.data.post;
    if (!post || !post.mine) return;
    lightTap();
    this.setData({ 'lk.show': true });
    track('post_likers_open', { postId: this.data.postId });
    if (!this.data.lk.loaded) this.loadLikers(true);
  },
  onCloseLikers() { this.setData({ 'lk.show': false }); },
  onLikersMore() { this.loadLikers(false); },
  noop() {},

  onFollowLiker(e) {
    const i = Number(e.currentTarget.dataset.index);
    const item = this.data.lk.items[i];
    if (!item || item.busy) return;
    const next = !item.isFollowing;
    const key = 'lk.items[' + i + ']';
    const patch = {};
    patch[key + '.busy'] = true;
    patch[key + '.isFollowing'] = next;       // 先就地变态，失败再回滚
    this.setData(patch);
    lightTap();
    api.followPet(item.petId, next).then((r) => {
      const rel = (r && r.relationship) || {};
      const on = typeof rel.isFollowing === 'boolean' ? rel.isFollowing : next;
      const done = {};
      done[key + '.isFollowing'] = on;
      done[key + '.busy'] = false;
      this.setData(done);
      track('pet_follow', { petId: item.petId, following: on, from: 'likers' });
      wx.showToast({ title: on ? '已关注 TA' : '已取消关注', icon: 'none' });
    }).catch(() => {
      const back = {};
      back[key + '.isFollowing'] = item.isFollowing;
      back[key + '.busy'] = false;
      this.setData(back);
      wx.showToast({ title: '没成功，再试一下～', icon: 'none' });
    });
  },

  onOpenLikerPet(e) { this._openPet(e.currentTarget.dataset.id); },

  onOpenPet(e) { this._openPet(e.currentTarget.dataset.id); },

  // 点头像 / 心心名单 → 进这只的主页（2026-09-19 · nav-12）：
  //   主页 ⇄ 动态来回点，页面栈叠到 10 层后 navigateTo 会静默失败＝点了没反应、像卡死。
  //   上一页就是这只的主页 → 直接退回去（不再叠一层）；否则照常打开，栈满了就换掉当前这一页。
  _openPet(id) {
    if (!id) return;
    try {
      const pages = getCurrentPages();
      const prev = pages.length > 1 ? pages[pages.length - 2] : null;
      const prevId = (prev && prev.route === 'pages/visitor/visitor')
        ? String((prev.data && prev.data.petId) || (prev.options && prev.options.petId) || '') : '';
      if (prevId && prevId === String(id)) { wx.navigateBack({ delta: 1 }); return; }
    } catch (e) {}
    const url = '/pages/visitor/visitor?petId=' + encodeURIComponent(id);
    wx.navigateTo({ url, fail: () => wx.redirectTo({ url }) });
  },

  onPreview(e) {
    const ii = e.currentTarget.dataset.img || 0;
    const imgs = (this.data.post && this.data.post.images) || [];
    if (!imgs.length) return;
    wx.previewImage({ current: imgs[ii] || imgs[0], urls: imgs });
  },

  onLike() {
    if (!SOCIAL_UI_ENABLED) return; // 社交关闭：UI 已不渲染，这里再兜一层
    const post = this.data.post; if (!post) return;
    const next = !post.liked;
    this.setData({ 'post.liked': next, 'post.likes': Math.max(0, post.likes + (next ? 1 : -1)) });
    lightTap();
    if (this.data.demo) return; // 示例预览：只本地演示
    api.likePost(post.id, next).then((r) => {
      if (r && typeof r.likes === 'number') this.setData({ 'post.likes': r.likes, 'post.liked': r.liked });
      track('post_like', { postId: post.id, on: next, from: 'detail' });
    }).catch(() => { this.setData({ 'post.liked': post.liked, 'post.likes': post.likes }); wx.showToast({ title: '没成功，再试一下～', icon: 'none' }); });
  },

  onFav() {
    if (!SOCIAL_UI_ENABLED) return; // 社交关闭：UI 已不渲染，这里再兜一层
    const post = this.data.post; if (!post) return;
    const next = !post.faved;
    this.setData({ 'post.faved': next, 'post.favs': Math.max(0, post.favs + (next ? 1 : -1)) });
    if (this.data.demo) return; // 示例预览：只本地演示
    api.favPost(post.id, next).then((r) => {
      if (r && typeof r.favs === 'number') this.setData({ 'post.favs': r.favs, 'post.faved': r.faved });
    }).catch(() => { this.setData({ 'post.faved': post.faved, 'post.favs': post.favs }); wx.showToast({ title: '没成功，再试一下～', icon: 'none' }); });
  },

  onFollow() {
    if (!SOCIAL_UI_ENABLED) return;
    const rel = this.data.rel; const petId = this.data.post && this.data.post.petId;
    if (!petId || !rel.canFollow || rel.busy) return;
    const next = !rel.isFollowing;
    this.setData({ 'rel.busy': true });
    api.followPet(petId, next).then((r) => {
      const relationship = (r && r.relationship) || {};
      this.setData({ rel: { isFollowing: !!relationship.isFollowing, canFollow: relationship.canFollow !== false, busy: false } });
      track('pet_follow', { petId, following: next, from: 'detail' });
      wx.showToast({ title: next ? '已关注 TA' : '已取消关注', icon: 'none' });
    }).catch(() => { this.setData({ 'rel.busy': false }); wx.showToast({ title: '没成功，再试一下～', icon: 'none' }); });
  },

  onInput(e) { this.setData({ commentText: e.detail.value }); },

  onSend() {
    if (!SOCIAL_UI_ENABLED) return; // 社交关闭：UI 已不渲染，这里再兜一层
    if (this.data.sending) return;
    const text = (this.data.commentText || '').trim();
    if (!text) { wx.showToast({ title: '说点什么吧', icon: 'none' }); return; }
    if (this.data.demo) {
      const c = { id: 'me-' + text.length, name: '我', avatar: '/assets/mimi-avatar.png', text: text, timeText: '刚刚', mine: false };
      this.setData({ comments: this.data.comments.concat([c]), commentText: '', 'post.comments': (this.data.post.comments || 0) + 1 });
      wx.showToast({ title: '更多真实评论马上就来', icon: 'none' });
      return;
    }
    this.setData({ sending: true });
    api.addComment(this.data.postId, text).then((r) => {
      const c = r && r.comment;
      if (c) {
        const comments = this.data.comments.concat([c]);
        this.setData({ comments, commentText: '' });
        if (this.data.post) this.setData({ 'post.comments': (this.data.post.comments || 0) + 1 });
      }
      this.setData({ sending: false });
      track('post_comment', { postId: this.data.postId });
    }).catch((err) => {
      this.setData({ sending: false });
      const msg = (err && err.message) || '评论失败，稍后再试';
      wx.showModal({ title: '没发出去', content: msg, showCancel: false, confirmText: '知道了' });
    });
  },

  onCommentLong(e) {
    if (!SOCIAL_UI_ENABLED) return;
    const i = e.currentTarget.dataset.index;
    const c = this.data.comments[i];
    if (!c) return;
    if (c.mine) { this.doDelComment(i); return; }
    // 别人的评论长按 → 举报（2026-08-06 提审前体检：社区类目要求 UGC 皆可举报，评论此前是盲区）
    this.doReportComment(c);
  },
  onReportComment(e) {
    if (!SOCIAL_UI_ENABLED) return;
    const c = this.data.comments[e.currentTarget.dataset.index];
    if (c && !c.mine) this.doReportComment(c);
  },
  doReportComment(c) {
    if (this.data.demo) return;
    const post = this.data.post || {};
    api.getReportReasons().then((r) => (r && r.reasons) || []).catch(() => []).then((list) => {
      const reasons = api.reportSheetItems(list); // 必须走它：itemList 超 6 项面板整个不弹
      wx.showActionSheet({
        itemList: reasons,
        fail: api.sheetFailToast,
        success: (r) => {
          api.reportPost(post.id, reasons[r.tapIndex], '评论：' + String(c.text || '').slice(0, 80), c.id)
            .then(() => wx.showToast({ title: '已收到举报，感谢反馈', icon: 'none' }))
            .catch(() => wx.showToast({ title: '举报失败', icon: 'none' }));
        },
      });
    });
  },
  onDelComment(e) { if (!SOCIAL_UI_ENABLED) return; this.doDelComment(e.currentTarget.dataset.index); },
  doDelComment(i) {
    const c = this.data.comments[i];
    if (!c || !c.mine) return;
    wx.showModal({
      title: '删除评论', content: '确定删除这条评论吗？', confirmColor: '#e8547a',
      success: (r) => {
        if (!r.confirm) return;
        api.deleteComment(c.id).then(() => {
          const comments = this.data.comments.slice(); comments.splice(i, 1);
          this.setData({ comments });
          if (this.data.post) this.setData({ 'post.comments': Math.max(0, (this.data.post.comments || 1) - 1) });
        }).catch(() => wx.showToast({ title: '没删掉，再试一下～', icon: 'none' }));
      },
    });
  },

  // 🔁 排 bug 5-17（2026-10-13）：别人（多半是家人）发在我家宝贝名下的帖，主人得能撤——后台早有（DELETE /api/posts 不是作者时
  //   走 removePostOnMyPet，只认这只的主人），界面一直只给作者删。帖子详情不告诉「看的人是不是主人」，拿「我的宠物」对一下。
  _checkPetOwner(post) {
    if (!post || post.mine || this.data.demo) return;
    const ids = [post.petId].concat(Array.isArray(post.alsoPetIds) ? post.alsoPetIds : []).filter(Boolean).map(String);
    if (!ids.length) return;
    api.getMe().then((me) => {
      const mine = ((me && me.pets) || []).map((p) => String(p && p.id));
      if (ids.some((id) => mine.indexOf(id) >= 0)) this.setData({ petOwnerView: true });
    }).catch(() => {});
  },
  // ⋯：自己的帖 → 删除；我家宝贝名下别人发的 → 撤下 / 举报；别人的 → 举报
  onMore() {
    const post = this.data.post; if (!post) return;
    if (this.data.demo) { wx.showToast({ title: '这条还在准备中，先看看就好～', icon: 'none' }); return; }
    if (post.mine) {
      // 自己的帖（2026-10-22 · 1.4.2）：改文字 / 改谁能看 / 删除。从私密日记公开出去的那条只有删除（见 _canEdit）。
      const acts = [];
      if (this._canEdit()) acts.push({ k: 'edit', t: '改文字' });
      if (this._canRange()) acts.push({ k: 'range', t: '改谁能看' });
      acts.push({ k: 'del', t: '删除这条动态' });
      wx.showActionSheet({ itemList: acts.map((a) => a.t), success: (r) => {
        const a = acts[r.tapIndex]; if (!a) return;
        if (a.k === 'edit') this._openEdit();
        else if (a.k === 'range') this._rangeSheet();
        else this.doDeletePost();
      } });
    } else if (this.data.petOwnerView) {
      wx.showActionSheet({ itemList: ['从 TA 的页上撤下这条', '举报'], success: (r) => {
        if (r.tapIndex === 0) this.doRemoveAsOwner();
        else if (r.tapIndex === 1) this._report();
      } });
    } else {
      this._report();
    }
  },
  _report() {
    const post = this.data.post; if (!post) return;
    const reasons = api.reportSheetItems(this.data.reasons); // 必须走它：itemList 超 6 项面板整个不弹
    wx.showActionSheet({ itemList: reasons, fail: api.sheetFailToast, success: (r) => {
      api.reportPost(post.id, reasons[r.tapIndex]).then(() => wx.showToast({ title: '已收到举报，感谢反馈', icon: 'none' })).catch(() => wx.showToast({ title: '举报失败', icon: 'none' }));
    } });
  },
  // 主人撤下别人发在自家宝贝名下的帖（排 bug 5-17）：后台软删（removed_by='pet_owner'），写的人那边也不再出现。
  doRemoveAsOwner() {
    const post = this.data.post; if (!post) return;
    wx.showModal({
      title: '撤下这条？', content: '撤下后，这条不会再出现在 TA 的页上，写的人那边也看不到了。',
      confirmText: '撤下', confirmColor: '#e8547a',
      success: (r) => {
        if (!r.confirm) return;
        api.deletePost(post.id).then(() => {
          wx.showToast({ title: '撤下了', icon: 'none' });
          setTimeout(() => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }), 400);
        }).catch(() => wx.showToast({ title: '没撤下来，再试一下', icon: 'none' }));
      },
    });
  },
  doDeletePost() {
    const post = this.data.post;
    wx.showModal({ title: '删除动态', content: '删除后不可恢复，确定吗？', confirmColor: '#e8547a', success: (r) => {
      if (!r.confirm) return;
      api.deletePost(post.id).then(() => {
        wx.showToast({ title: '已删除', icon: 'none' });
        setTimeout(() => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/feed/feed' }) }), 400);
      }).catch(() => wx.showToast({ title: '没删掉，再试一下～', icon: 'none' }));
    } });
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/feed/feed' }) }); },

  //   只给作者、只给独立日常：从私密日记公开出去的那条（post.fromDiary）文字和范围都以日记那套为准，这里不给。
  _canEdit() { const p = this.data.post; return !!(p && p.mine && !this.data.demo && !p.fromDiary && p.status !== 'removed'); },
  _canRange() { const p = this.data.post; return this._canEdit() && p.status !== 'rejected'; },
  _openEdit() {
    const p = this.data.post || {};
    this.setData({ edit: { show: true, title: p.title || '', text: p.text || '', busy: false } });
  },
  onEditTitle(e) { this.setData({ 'edit.title': e.detail.value }); },
  onEditText(e) { this.setData({ 'edit.text': e.detail.value }); },
  _editChanged() {
    const p = this.data.post || {}; const ed = this.data.edit || {};
    return String(ed.title || '').trim() !== String(p.title || '').trim() || String(ed.text || '').trim() !== String(p.text || '').trim();
  },
  onEditCancel() {
    if (this.data.edit.busy) return;
    if (!this._editChanged()) { this.setData({ 'edit.show': false }); return; }
    wx.showModal({ title: '改的还没保存', content: '现在关掉，刚改的字就不要了。', confirmText: '不要了', cancelText: '接着改',
      success: (m) => { if (m.confirm) this.setData({ 'edit.show': false }); } });
  },
  onEditSave() {
    const ed = this.data.edit || {}; const p = this.data.post || {};
    if (ed.busy) return;
    if (!this._editChanged()) { this.setData({ 'edit.show': false }); return; }
    const title = String(ed.title || '').trim(); const text = String(ed.text || '').trim();
    if (!title && !text && !(p.images && p.images.length)) { wx.showToast({ title: '至少留一句话', icon: 'none' }); return; }
    this.setData({ 'edit.busy': true });
    api.editPost(p.id, { title, text }).then((r) => {
      this.setData({ 'post.title': (r && r.title != null) ? r.title : title, 'post.text': (r && r.text != null) ? r.text : text, 'post.edited': true, edit: { show: false, title: '', text: '', busy: false } });
      wx.showToast({ title: '改好了', icon: 'none' });
      track('post_edit_text', { postId: p.id });
    }).catch((err) => {
      this.setData({ 'edit.busy': false });
      const m = String((err && err.message) || '');
      wx.showToast({ title: /[一-龥]/.test(m) ? m : '没改成，歇一下再试试～', icon: 'none', duration: 2400 });
    });
  },
  _rangeSheet() {
    const p = this.data.post || {};
    const cur = p.status === 'family' ? 'family' : (p.status === 'private' ? 'private' : (p.visibility || 'public'));
    const opts = [];
    if (cur !== 'private') opts.push('private');
    if (FAMILY_UI_ENABLED && cur !== 'family') opts.push('family');
    if (SOCIAL_UI_ENABLED && this.data.followUi && cur !== 'public') opts.push('public');
    if (!opts.length) return;
    wx.showActionSheet({ itemList: opts.map((v) => RANGE_LABEL[v]), success: (r) => { const v = opts[r.tapIndex]; if (v) this._confirmRange(v); } });
  },
  _confirmRange(v) {
    const p = this.data.post || {};
    const hasPhoto = !!(p.images && p.images.length);
    const m = v === 'public'
      ? { title: '公开到广场？', content: hasPhoto ? '公开后喜欢小动物的人都能在广场看到这条。请确认照片里没有他人隐私、也没有未成年人隐私。' : '公开后喜欢小动物的人都能在广场看到这条。', confirmText: '公开' }
      : (v === 'family'
        ? { title: '改成家人可见？', content: '这条只有你和家人能看到，不会出现在广场上。', confirmText: '改成家人' }
        : { title: '改成只有你？', content: '这条只有你自己能看到，家人和朋友都看不到了（记录本身留着）。', confirmText: '改成只有你' });
    wx.showModal({ title: m.title, content: m.content, confirmText: m.confirmText, cancelText: '再想想', success: (r) => {
      if (!r.confirm) return;
      api.setPostVisibility(p.id, v).then((res) => {
        const vis = (res && res.visibility) || v;
        this.setData({ 'post.visibility': vis, 'post.status': vis });
        this._syncTimelineMenu();
        wx.showToast({ title: vis === 'public' ? '已公开到广场' : (vis === 'family' ? '已改成家人可见' : '已设为私密，只有你能看到'), icon: 'none' });
      }).catch((err) => {
        const msg = String((err && err.message) || '');
        wx.showToast({ title: /[一-龥]/.test(msg) ? msg : '没能改，歇一下再试试～', icon: 'none', duration: 2400 });
      });
    } });
  },

  // 朋友圈菜单跟着这条动态走（2026-09-19 · M-SHARE / nav-2）：只有别人也看得到的动态才开朋友圈——
  //   自己的私密 / 审核中 / 没过审的动态发出去，朋友点开只会看到「加载失败」。
  //   全局兜底（utils/share.js）每次 onShow 都会先把朋友圈打开，所以 onShow 和加载完之后各收一次。
  //   post.status 只有作者本人拿得到（后端 getPost），别人看到的都是能对外展示的，不用收。
  onShow() { this._syncTimelineMenu(); },
  _syncTimelineMenu() {
    const st = this.data.post && this.data.post.status;
    if (this.data.demo || !st || st === 'public') return;
    try {
      // 顺序不能换：老基础库不认 menus 会把转发也一起藏掉，藏完再把转发开回来（同 care.js）。
      if (wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareTimeline'], fail() {} });
      if (wx.showShareMenu) wx.showShareMenu({ menus: ['shareAppMessage'] });
    } catch (e) {}
  },

  // 朋友圈卡（2026-09-19 · M-SHARE / nav-2）：原来这页没写，走的是全局兜底卡，query 只有 from=timeline、
  //   丢了动态 id，朋友点开就是「加载失败」。朋友圈只能落回这一页本身，所以 query 必须带 id。
  //   封面同 onShareAppMessage 的合规口径：含 AI 图的动态不拿原图当封面（原图上没有标识）；
  //   朋友圈卡 imageUrl 留空时微信用的是小程序 Logo，不是截图——不会把没标识的 AI 图带出去。
  onShareTimeline() {
    const post = this.data.post || {};
    track('share_to_timeline', { source: 'post', aigc: post.aigc ? 1 : 0 });
    const cover = post.aigc ? '' : ((post.images && post.images[0]) || '');
    return {
      title: post.title || ('来看看 ' + (post.petName || '这位宝贝') + ' 的日常'),
      query: 'id=' + encodeURIComponent(this.data.postId || '') + (this.data.demo ? '&demo=1' : '') + '&from=timeline',
      imageUrl: cover,
    };
  },

  onShareAppMessage() {
    const post = this.data.post || {};
    track('share_to_chat', { source: 'post', aigc: post.aigc ? 1 : 0 });
    if (post.petId) {
      // 🔴 合规：含 AI 生成图的动态，分享卡**不能**直接用原图——原图上没有任何标识，转发出去
      //   就成了一张不带标的 AI 图（《AI 生成合成内容标识办法》要求标识随内容传播）。
      //   这时留空 imageUrl，让微信截当前页：页面上的 .po-ai 角标会一起进缩略图。
      //   真实照片（非 AI）不受影响，照旧用原图当封面——那是最好看的卡。
      const cover = post.aigc ? '' : ((post.images && post.images[0]) || '');
      return { title: (post.title || ('来看看 ' + (post.petName || '这位宝贝') + ' 的日常')), path: '/pages/visitor/visitor?petId=' + post.petId + '&from=post', imageUrl: cover };
    }
    return { title: '宠小传 · 广场', path: '/pages/feed/feed?from=share', imageUrl: '' };
  },
});
