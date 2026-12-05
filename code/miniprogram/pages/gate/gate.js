// pages/gate — 全封闭邀请制大门引导页（方案A · EXEC_BRIEF_INVITE_ONLY_GATE_2026-07-08）。
//   被门挡下的人落这：温柔说明"被邀请才进的小圈子"，进门只有一条路=打开朋友分享的宠物主页。
//   onShow 每次都重验一次成员身份：打开过朋友主页(受邀成功)再回来 → 自动放行回首页，绝不是死路。
//   🔴 红线：无奖励/无利诱/无稀缺贩卖字眼；【不出现"输入内测码"——方案A 码不开门】；与生成额度无关。
const api = require('../../utils/api');
const circle = require('../../utils/circle');
const { track } = require('../../utils/track');

Page({
  data: {
    safeTop: 20,
    inviterName: '', // 社交背书：visitor 接受邀请时存的宠物名；拿不到就不显，绝不造假
    checking: false,
  },

  onLoad(query) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    let inviterName = '';
    try { inviterName = (wx.getStorageSync('mm_inviter_name') || '').toString().slice(0, 12); } catch (e) {}
    this.setData({ safeTop: top, inviterName });
    try { track('gate_view', { source: (query && query.from) || 'unknown' }); } catch (e) {}
  },

  // 每次露脸都重验：在 beta 兑了码 / 打开过朋友主页再回来 → 已是 member → 直接放行进 App。
  onShow() {
    if (circle.cachedMember()) { this._enter(); return; }
    api.getCircleStatus().then((st) => {
      if (st && st.member) { circle.setCachedMember(true); this._enter(); }
    }).catch(() => {}); // 网络失败 → 留在本页，有「刷新」出路
  },

  // 放行落点：有自己宠物的回宠物房，其他人回首页大片（和冷启动分流一致）。
  _enter() {
    let hasPet = false;
    try { hasPet = wx.getStorageSync('mm_pet_created') === 1; } catch (e) {}
    wx.reLaunch({ url: hasPet ? '/pages/pet/pet' : '/pages/home/home?from=gate' });
  },

  onAskFriend() {
    try { track('gate_ask_friend_tap', {}); } catch (e) {}
    wx.showModal({
      title: '请朋友带你进来',
      content: '让朋友打开 宠小传，把自己家宝贝的主页分享给你——你点开那张主页，就自动进来了。',
      confirmText: '复制一句话发给朋友',
      cancelText: '知道了',
      success: (m) => {
        if (!m.confirm) return;
        wx.setClipboardData({
          data: '帮我一下～把你家宝贝在 宠小传 的主页分享给我，我点开就能进来啦',
          success: () => wx.showToast({ title: '已复制，发给朋友吧', icon: 'none' }),
        });
      },
    });
  },

  // 「刷新」出路：已被朋友邀请/网络刚恢复的人手动重验一次
  onRetry() {
    if (this.data.checking) return;
    this.setData({ checking: true });
    api.getCircleStatus().then((st) => {
      this.setData({ checking: false });
      if (st && st.member) { circle.setCachedMember(true); this._enter(); return; }
      wx.showToast({ title: '还没找到你的邀请，打开朋友发你的主页就能进来', icon: 'none', duration: 2600 });
    }).catch(() => {
      this.setData({ checking: false });
      wx.showToast({ title: '网络不太顺，稍后再试试', icon: 'none' });
    });
  },
});
