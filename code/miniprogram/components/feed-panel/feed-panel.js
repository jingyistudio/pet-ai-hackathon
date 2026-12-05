// feed-panel · 广场动态流「内容块」组件（无顶栏、无自带 scroll-view，宿主提供滚动 —— 同 nearby-panel 模式）。
// 复用于：pages/feed（独立页，带顶栏/分栏）+ pages/social「广场」栏（一进社交直接刷，像朋友圈）。
// mode: recommend(广场/推荐) | follow(关注/我认识的) | mine(我的动态)。宿主滚到底 → 调 loadMore()。
// 🔒 红线：只展示后端过审可展示的帖；发帖/互动无任何奖励；含 AI 形象帖带「AI生成」角标。后端未部署/为空→本地示例兜底。
const api = require('../../utils/api');
const { track } = require('../../utils/track');
const { lightTap } = require('../../utils/haptics');
const { demoFeed } = require('../../utils/social-demo');

const STATUS_LABEL = { reviewing: '审核中', public: '已公开', rejected: '未通过', removed: '已下架', deleted: '已删除' };

// 示例内容点赞/收藏的轻提示：模块级旗标=本次进小程序只提示一次（组件在切栏时会销毁重建，别每次重弹）。
let _demoHinted = false;

// 懒初始化缓存 · 防「切 tab 回来整列重刷」。
//   宿主(社交页/feed 页)用 wx:if 挂载本组件 → 切走即销毁、切回即重建 → attached 又打一次接口，
//   列表先空一下再填回来，看起来就是"闪"。实例上的标记活不过一次销毁，所以缓存必须挂模块级。
//   只缓存 recommend / follow（内容变化慢）；mine=自己的动态，永远拉新的，别给人看旧的。
//   示例内容(demo)也一并缓存：它本来就是本地常量，重挂载重拉只会白闪一次。
const _listCache = {};                    // mode → { items, nextBefore, hasMore, demo, empty, ts }
const LIST_CACHE_TTL = 5 * 60 * 1000;     // 过了就当没缓存，正常重拉
const CACHEABLE = { recommend: true, follow: true };

Component({
  properties: {
    mode: { type: String, value: 'recommend' },   // recommend | follow | mine
    showComposer: { type: Boolean, value: false }, // 是否显示「发布」FAB
    raiseFab: { type: Boolean, value: false },     // 嵌进带底部 tabbar 的页(社交)时把 FAB 抬高，避开 tabbar
  },

  data: {
    items: [],
    loading: false,
    hasMore: true,
    nextBefore: null,
    empty: false,
    demo: false,
    reasons: [],
  },

  lifetimes: {
    attached() {
      this._inited = true; // 标记已初始化：避免 attached 首载 与 mode observer 初值触发 重复请求
      api.getReportReasons().then((r) => { if (r && Array.isArray(r.reasons) && r.reasons.length) this.setData({ reasons: r.reasons }); }).catch(() => {});
      if (!this.hydrateFromCache()) this.loadList(true);
    },
    // 被销毁前把当前列表（含本地点赞/收起等改动）留档，下次挂回来直接秒回同一屏。
    detached() { this.saveCache(); },
  },

  pageLifetimes: {
    show() {
      // 从详情页返回 → 只刷新点开的那一条计数/点赞态（不重载整列、不跳 scroll）
      if (this._reopenId == null) return;
      const id = this._reopenId; const idx = this._reopenIndex; this._reopenId = null;
      api.getPostDetail(id).then((r) => {
        const p = r && r.post; const items = this.data.items.slice();
        if (p && items[idx] && items[idx].id === id) {
          items[idx] = Object.assign({}, items[idx], { likes: p.likes, liked: p.liked, favs: p.favs, faved: p.faved, comments: p.comments });
          this.setData({ items });
        }
      }).catch(() => {});
    },
  },

  observers: {
    // 宿主切「广场/我认识的/我的」→ 改 mode → 重载（初值触发跳过，避免与 attached 首载重复）
    mode(next) {
      if (!this._inited) return;
      this.saveCache(this._lastMode);      // 先把上一栏留档，再换栏
      this._lastMode = next;
      if (!this.hydrateFromCache()) {
        // 没有留档 → 先把上一栏的帖清掉再拉（2026-09-19 · social-13 复核补）：不清的话，新栏转圈期间屏幕上还是上一栏的帖，
        //   这时再切走，saveCache 会把这份当成新栏的内容存档，5 分钟内切回来看到的还是别的栏（「关注」里显示推荐流）。
        this.setData({ items: [], nextBefore: null, hasMore: true, empty: false, demo: false });
        this.loadList(true);
      }
    },
  },

  methods: {
    decorate(item) {
      return Object.assign({}, item, { statusLabel: item.status ? (STATUS_LABEL[item.status] || '') : '' });
    },

    // 有新鲜缓存就直接铺上：不打接口、不空一帧。返回 true = 本次不用再拉。
    hydrateFromCache() {
      const mode = this.data.mode;
      this._lastMode = mode;
      if (!CACHEABLE[mode]) return false;
      const c = _listCache[mode];
      if (!c || !c.items.length || (Date.now() - c.ts) > LIST_CACHE_TTL) return false;
      this.setData({
        items: c.items, nextBefore: c.nextBefore, hasMore: c.hasMore,
        demo: c.demo, empty: c.empty, loading: false,
      });
      return true;
    },

    // ⚠️ 空列表【也要】覆盖留档：以前"没内容就不存"，于是最后一条被设私密/删掉/举报后列表空了，
    //   缓存里却还压着那条早已看不到的帖——切走再切回来它就"复活"，点进去是一片 404。
    //   存下空的那一份 → hydrateFromCache 判空回 false → 下次挂载老老实实重拉，永远不会拿旧的糊人。
    saveCache(mode) {
      const m = mode || this.data.mode;
      if (!CACHEABLE[m]) return;
      _listCache[m] = {
        items: this.data.items, nextBefore: this.data.nextBefore, hasMore: this.data.hasMore,
        demo: this.data.demo, empty: this.data.empty, ts: Date.now(),
      };
    },

    // 显式刷新（宿主下拉/重试）：必须绕过缓存去拿真数据，并把这份新的留档。
    reload() { if (CACHEABLE[this.data.mode]) delete _listCache[this.data.mode]; this.loadList(true); },

    // 这条帖不该再出现了（设私密 / 删除 / 举报）→ 整份留档作废，不只清当前这一栏：
    //   同一条帖可能同时躺在「广场」和「我认识的」两份缓存里，甚至是在「我的」里删的（那栏根本不缓存），
    //   只清当前栏的话，切过去照样看得到它、点进去就 404。缓存只是省一次请求，宁可多拉一次。
    invalidateCache() { Object.keys(_listCache).forEach((k) => { delete _listCache[k]; }); },

    // 🔴 请求序号（2026-09-19 · social-13）：以前「上一栏还在转圈时切到另一栏」，新栏的请求被 loading 挡住根本没发，
    //   旧栏的结果回来后又不看自己属于哪一栏，直接写进当前栏——点「关注」看到的是推荐流，往下翻两栏混在一起，
    //   切走时还会把这份错的存进「关注」的留档。现在：
    //   · reset（换栏 / 下拉刷新）不被 loading 挡：序号 +1，让还在路上的旧请求作废，立刻发新的；
    //   · 回来时序号或栏对不上 → 整个丢掉，不 setData、不碰 loading（loading 归最新那次管）；
    //   · done 回调照调，否则宿主的下拉刷新动画会一直转。
    loadList(reset, done) {
      if (this.data.loading && !reset) { if (done) done(); return; }
      const seq = (this._reqSeq = (this._reqSeq || 0) + 1);
      this.setData({ loading: true });
      const mode = this.data.mode;
      const stale = () => seq !== this._reqSeq || this.data.mode !== mode;
      const before = reset ? null : this.data.nextBefore;
      const p = mode === 'mine' ? api.getMyPosts()
        : api.getFeed(mode === 'follow' ? 'follow' : 'recommend', before);
      p.then((r) => {
        if (stale()) { if (done) done(); return; }
        const list = (r && Array.isArray(r.items) ? r.items : []).map((it) => this.decorate(it));
        const items = reset ? list : this.data.items.concat(list);
        if (this.applyDemoIfEmpty(reset, items.length)) { if (done) done(); return; }
        this.setData({
          items, demo: false, loading: false,
          nextBefore: mode === 'mine' ? null : (r && r.nextBefore) || null,
          hasMore: mode === 'mine' ? false : !!(r && r.nextBefore),
          empty: items.length === 0,
        });
        if (done) done();
      }).catch(() => {
        if (stale()) { if (done) done(); return; }
        if (this.applyDemoIfEmpty(reset, this.data.items.length)) { if (done) done(); return; }
        this.setData({ loading: false, empty: this.data.items.length === 0 });
        if (done) done();
      });
    },

    // 🔴 demo 兜底已停用（2026-08-06 提审前体检）：此前广场为空/拉不到时铺 7 条本地编造内容
    //   ——带「官方」角标却无「示例」标识、点赞收藏数是假的、举报/评论在 demo 态只弹「马上就来」
    //   =审核员一戳就是「点不动的假社区」。现在广场有真实种子内容（官方 6 条 + 手工铺的当日动态），
    //   空态/失败态就老实显示空态与重试，不再垫假内容。demoFeed/social-demo.js 保留未删，
    //   若要恢复只需把下面 return false 改回原判定（git 里有原逻辑）。
    applyDemoIfEmpty() {
      return false;
    },

    loadMore() {
      if (this.data.mode === 'mine' || this.data.demo) return;
      if (!this.data.hasMore || this.data.loading) return;
      this.loadList(false);
    },

    onOpenPet(e) {
      const id = e.currentTarget.dataset.id;
      if (id) wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(id) });
    },

    // 配图加载失败：留一句人话 + 埋点。否则 widthFix 会塌成 0 高度,看起来像「这条本来就没图」,
    //   把「图存了但打不开」和「压根没存图」压成同一个外观(2026-07-25 就是这样查了好几轮)。
    onImgError(e) {
      const ci = e.currentTarget.dataset.index;
      const it = this.data.items[ci];
      if (!it || it._imgFail) return;
      try { track('feed_img_load_fail', { postId: it.id, url: String((it.images || [])[0] || '').slice(0, 60) }); } catch (err) {}
      this.setData({ ['items[' + ci + ']._imgFail']: true });
    },

    onOpenPost(e) {
      const ci = e.currentTarget.dataset.index;
      const item = this.data.items[ci];
      if (!item) return;
      this._reopenIndex = ci;
      this._reopenId = this.data.demo ? null : item.id;
      wx.navigateTo({ url: '/pages/post/post?id=' + item.id + (this.data.demo ? '&demo=1' : '') });
    },

    onLike(e) {
      const ci = e.currentTarget.dataset.index;
      const item = this.data.items[ci];
      if (!item) return;
      const next = !item.liked;
      const items = this.data.items.slice();
      items[ci] = Object.assign({}, item, { liked: next, likes: Math.max(0, item.likes + (next ? 1 : -1)) });
      this.setData({ items });
      lightTap();
      if (this.data.demo) { this.demoHint(); return; }
      api.likePost(item.id, next).then((r) => {
        if (r && typeof r.likes === 'number') {
          const cur = this.data.items.slice();
          if (cur[ci] && cur[ci].id === item.id) { cur[ci] = Object.assign({}, cur[ci], { likes: r.likes, liked: r.liked }); this.setData({ items: cur }); }
        }
        track('post_like', { postId: item.id, on: next });
      }).catch(() => {
        const cur = this.data.items.slice();
        if (cur[ci] && cur[ci].id === item.id) { cur[ci] = Object.assign({}, cur[ci], { liked: item.liked, likes: item.likes }); this.setData({ items: cur }); }
        wx.showToast({ title: '没成功，再试一下～', icon: 'none' });
      });
    },

    onFav(e) {
      const ci = e.currentTarget.dataset.index;
      const item = this.data.items[ci];
      if (!item) return;
      const next = !item.faved;
      const items = this.data.items.slice();
      items[ci] = Object.assign({}, item, { faved: next, favs: Math.max(0, item.favs + (next ? 1 : -1)) });
      this.setData({ items });
      if (this.data.demo) { this.demoHint(); return; }
      api.favPost(item.id, next).then((r) => {
        if (r && typeof r.favs === 'number') {
          const cur = this.data.items.slice();
          if (cur[ci] && cur[ci].id === item.id) { cur[ci] = Object.assign({}, cur[ci], { favs: r.favs, faved: r.faved }); this.setData({ items: cur }); }
        }
        track('post_fav', { postId: item.id, on: next });
      }).catch(() => {
        const cur = this.data.items.slice();
        if (cur[ci] && cur[ci].id === item.id) { cur[ci] = Object.assign({}, cur[ci], { faved: item.faved, favs: item.favs }); this.setData({ items: cur }); }
        wx.showToast({ title: '没成功，再试一下～', icon: 'none' });
      });
    },

    onMore(e) {
      const ci = e.currentTarget.dataset.index;
      const item = this.data.items[ci];
      if (!item) return;
      if (this.data.demo) { wx.showToast({ title: '这条还在准备中，先看看就好～', icon: 'none' }); return; }
      if (item.mine) {
        // 广场里直接把自己的动态设为私密(不用跳去「我的记录」)：不重传图/不重新送审，只是从广场收起、只有自己能看。
        wx.showActionSheet({
          itemList: ['设为私密', '删除这条动态'], itemColor: '#e8547a',
          success: (r) => {
            if (r.tapIndex === 0) this.doSetPrivate(ci);
            else if (r.tapIndex === 1) this.doDelete(ci);
          },
        });
      } else {
        wx.showActionSheet({
          itemList: ['不感兴趣', '举报'],
          success: (r) => {
            if (r.tapIndex === 0) this.doDismiss(ci);
            else if (r.tapIndex === 1) this.doReport(ci);
          },
        });
      }
    },

    // 示例内容点赞/收藏：数字只在本地动一下、不落库——轻提示说明白，一次会话只弹一回。
    demoHint() {
      if (_demoHinted) return;
      _demoHinted = true;
      wx.showToast({ title: '更多真实互动马上就来', icon: 'none' });
    },

    // 不感兴趣：纯前端把这条收起（不请求后端，刷新后可能再出现），埋点留给后续推荐参考。
    doDismiss(ci) {
      const item = this.data.items[ci];
      if (!item) return;
      const items = this.data.items.slice(); items.splice(ci, 1);
      this.setData({ items, empty: items.length === 0 });
      track('post_dismiss', { postId: item.id });
      wx.showToast({ title: '已收起这条', icon: 'none' });
    },

    // 设为私密：确认(可逆，不重)→ 从广场收起(乐观) → 后台提交 → 失败把卡片放回原位并道歉。
    doSetPrivate(ci) {
      const item = this.data.items[ci];
      if (!item) return;
      wx.showModal({
        title: '设为私密？', content: '这条会从广场撤下，只有你自己能看到（在「我的记录」里随时能再公开）。',
        confirmText: '设为私密', cancelText: '取消',
        success: (r) => {
          if (!r.confirm) return;
          const items = this.data.items.slice(); items.splice(ci, 1);
          this.setData({ items, empty: items.length === 0 }); // 乐观：立刻从广场收起，不用等网络
          api.setPostVisibility(item.id, 'private').then(() => {
            this.invalidateCache(); // 别让留档把这条又端回广场
            track('post_set_private', { postId: item.id });
            wx.showToast({ title: '已设为私密，只有你能看到', icon: 'none' });
          }).catch(() => {
            const cur = this.data.items.slice(); cur.splice(ci, 0, item); // 失败放回原位置
            this.setData({ items: cur, empty: false });
            wx.showToast({ title: '没能设为私密，再试一下～', icon: 'none' });
          });
        },
      });
    },

    doDelete(ci) {
      const item = this.data.items[ci];
      if (!item) return;
      wx.showModal({
        title: '删除动态', content: '删除后不可恢复，确定吗？', confirmColor: '#e8547a',
        success: (r) => {
          if (!r.confirm) return;
          api.deletePost(item.id).then(() => {
            const items = this.data.items.slice(); items.splice(ci, 1);
            this.setData({ items, empty: items.length === 0 });
            this.invalidateCache(); // 删掉的帖绝不能从留档里复活（点进去只会是 404）
            track('post_delete', { postId: item.id });
            wx.showToast({ title: '已删除', icon: 'none' });
          }).catch(() => wx.showToast({ title: '没删掉，再试一下～', icon: 'none' }));
        },
      });
    },

    doReport(ci) {
      const item = this.data.items[ci];
      if (!item) return;
      const reasons = api.reportSheetItems(this.data.reasons); // 必须走它：itemList 超 6 项面板整个不弹
      wx.showActionSheet({
        itemList: reasons,
        fail: api.sheetFailToast,
        success: (r) => {
          const reason = reasons[r.tapIndex];
          api.reportPost(item.id, reason).then(() => {
            this.invalidateCache(); // 举报完切个栏又看到它，等于白举报
            track('post_report', { postId: item.id, reason });
            // 与删除一致：举报成功后把这条从列表收起，别让人举报完还盯着它（按 id 找位，防列表已变位）。
            const items = this.data.items.slice();
            const idx = items.findIndex((it) => it && it.id === item.id);
            if (idx >= 0) items.splice(idx, 1);
            this.setData({ items, empty: items.length === 0 });
            wx.showToast({ title: '已收到举报，先帮你收起了', icon: 'none' });
          }).catch(() => wx.showToast({ title: '没发出去，再试一下～', icon: 'none' }));
        },
      });
    },

    // 广场发布 = 直接公开：进统一 compose 预选「公开·发到广场」（tabBar「+」则默认私密）。
    onPublish() { wx.navigateTo({ url: '/pkg-social/post-new/post-new?visibility=public' }); },
    // follow 空态不把新用户扔去冷清的广场：社交首页滚回官方伙伴；独立 feed 页仍可用原来的广场切换。
    onGoPlaza() { this.triggerEvent('goplaza'); },
    onMeetPartners() { this.triggerEvent('meetpartners'); },
    onOpenAccount() { wx.navigateTo({ url: '/pages/account/account' }); },
  },
});
