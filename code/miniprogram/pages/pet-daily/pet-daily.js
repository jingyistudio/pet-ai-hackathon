// 「TA 的日常」完整时间线页（宠物主页三层架构·中层：朋友圈式时间线）。
//   主页只露最近 3 张精选，点「看全部」进这里看该宠物全部动态；点任一张 → 朋友圈式动态详情(pages/post)。
//   权威：EXECUTION_BOARD §3 2026-07-05「宠物主页三层架构」。
const api = require('../../utils/api');
const { track } = require('../../utils/track');
const { demoPetPosts } = require('../../utils/social-demo');
const { getPetById, momentsAsPosts } = require('../../utils/official-pets');
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags');
// 版本判定：仅开发/体验版给兜底示例真照；正式版严格只显真实已发布内容（与 pet.js 一致）。
let _env = 'release';
try { const a = wx.getAccountInfoSync && wx.getAccountInfoSync(); _env = (a && a.miniProgram && a.miniProgram.envVersion) || 'release'; } catch (e) {}
const ALLOW_DEMO = _env !== 'release';

Page({
  data: {
    petId: '',
    name: '',
    mine: false,      // 是不是主人看自己宠物（含审核中、可删）
    posts: [],
    loading: true,
    canManage: false, // 主人自己的真实动态 → 可长按删除
  },

  onLoad(q) {
    q = q || {};
    const petId = q.petId || '';
    const name = q.name ? decodeURIComponent(q.name) : '';
    const mine = q.mine === '1';
    this.setData({ petId, name, mine });
    if (name) wx.setNavigationBarTitle({ title: name + '的日常' });
    // 主人自己 → 交给 my-timeline 组件自拉(私密+公开合并、按 petId)；朋友来访 → 本页拉公开动态九宫格。
    if (mine) { this.setData({ loading: false }); return; }
    // 本次提审不带社交：朋友来访这一支（看别人公开动态）先关掉，直接空着，别拉后端数据。
    if (!SOCIAL_UI_ENABLED) { this.setData({ loading: false, posts: [] }); return; }
    this.load();
  },
  // 从发帖/详情返回时刷新（刚发的、删掉的即时反映）。主人视图刷新组件，访客视图重拉本页。
  onShow() {
    // 分享菜单（2026-09-19 · nav-10 / M-SHARE）：全局兜底在这之前已经把两个菜单都打开了，这里按身份改：
    //   · 主人自己看（mine=1）：这一屏混着私密日记，没自定义封面时微信拿当前屏幕截图当卡片封面 → 两个菜单都收起；
    //   · 朋友来访：朋友圈卡带上 petId，朋友圈里点开就是这只宝贝的公开动态（见 onShareTimeline）。
    //     显式再开一次朋友圈菜单：全局兜底以后若改成「默认不开朋友圈」，这一页照样能发。
    try {
      if (this.data.mine) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'], fail() {} });
      else wx.showShareMenu({ withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'], fail() {} });
    } catch (e) {}
    if (this.data.mine) { const c = this.selectComponent('#mtl'); if (c) c.reload(); return; }
    if (!this.data.loading) this.load();
  },

  // 滚到底：主人视图让时间轴往前翻一页（2026-09-19 · social-1）。
  //   页面本身不滚（整页固定 + 内层 scroll-view），真正触发的是 wxml 里 scroll-view 的 bindscrolltolower。
  onReachBottom() {
    if (!this.data.mine) return;
    const c = this.selectComponent('#mtl');
    if (c && c.loadMore) c.loadMore();
  },

  // 朋友圈卡（2026-09-19 · M-SHARE）：朋友圈卡只能带参数、落点就是这一页本身，所以只带「看谁」，
  //   【不带 mine】——朋友圈里点开永远是访客视图，只显示这只宝贝已公开的动态。
  //   主人视图的菜单已在 onShow 收起；老基础库收不起时走到这里，发出去的也只是公开视图，不会露私密日记。
  onShareTimeline() {
    const { petId, name } = this.data;
    track('share_to_timeline', { source: 'pet_daily' });
    return {
      title: name ? ('来看看' + name + '的日常') : '来看看这位宝贝的日常',
      query: petId ? ('petId=' + encodeURIComponent(petId) + (name ? '&name=' + encodeURIComponent(name) : '') + '&from=timeline') : 'from=timeline',
    };
  },

  load() {
    const { petId, name, mine } = this.data;
    // 官方伙伴（布丁/奶糖/咪咪）：日常＝主页同一份精选真实照片（official-pets.js MOMENTS），
    if (getPetById(petId)) { this._apply(momentsAsPosts(petId), false); return; }
    const fallback = ALLOW_DEMO ? demoPetPosts(name) : [];
    if (!petId) { this._apply(fallback, false); return; }
    if (mine) {
      api.getMyPosts().then((r) => {
        const all = (r && Array.isArray(r.items)) ? r.items : [];
        const list = all.filter((p) => p && String(p.petId) === String(petId) && p.images && p.images.length && (p.status === 'public' || p.status === 'reviewing'));
        this._apply(list.length ? list : fallback, list.length > 0);
      }).catch(() => {
        api.getPetPosts(petId).then((r) => {
          const items = (r && Array.isArray(r.items)) ? r.items : [];
          this._apply(items.length ? items : fallback, false);
        }).catch(() => this._apply(fallback, false));
      });
      return;
    }
    api.getPetPosts(petId).then((r) => {
      const items = (r && Array.isArray(r.items)) ? r.items : [];
      this._apply(items.length ? items : fallback, false);
    }).catch(() => this._apply(fallback, false));
  },
  _apply(list, canManage) {
    this.setData({ posts: Array.isArray(list) ? list : [], canManage: !!canManage, loading: false });
  },

  // 点动态 → 朋友圈式详情（配文/评论/关注）。兜底示例照(id 前缀 pd-)无真实后端帖 → 退回看大图。
  onTapPost(e) {
    const i = e.currentTarget.dataset.i;
    const p = (this.data.posts || [])[i];
    if (!p || !p.images || !p.images.length) return;
    if (p.id && !/^pd-/.test(String(p.id))) {
      wx.navigateTo({ url: '/pages/post/post?id=' + encodeURIComponent(p.id) });
      return;
    }
    wx.previewImage({ current: p.images[0], urls: p.images });
  },
  // 长按删除（仅主人自己的真实动态）
  onDeletePost(e) {
    if (!this.data.canManage) return;
    const i = e.currentTarget.dataset.i;
    const p = (this.data.posts || [])[i];
    if (!p || !p.id || /^pd-/.test(String(p.id))) return;
    wx.showModal({
      title: '删掉这条动态？', content: '删掉后，你和朋友都看不到这条了。',
      confirmText: '删除', confirmColor: '#d65b5b',
      success: (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '删除中…', mask: true });
        api.deletePost(p.id).then(() => {
          wx.hideLoading();
          const list = (this.data.posts || []).slice(); list.splice(i, 1);
          this.setData({ posts: list });
          wx.showToast({ title: '已删掉', icon: 'success' });
        }).catch((err) => {
          wx.hideLoading();
          wx.showToast({ title: '没删掉，歇一下再试试～', icon: 'none' });
        });
      },
    });
  },
  // 记一笔 / 发一条：统一走 compose，默认「仅自己」，发布那步可改「公开」发到广场。
  onAdd() {
    if (!this.data.mine) return;
    track('post_new_enter', { from: 'pet_daily' });
    wx.navigateTo({ url: '/pkg-social/post-new/post-new?petId=' + encodeURIComponent(this.data.petId || '') });
  },
});
