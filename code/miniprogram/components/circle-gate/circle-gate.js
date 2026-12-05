// 「邀请制小圈子」引导（方案A · EXEC_BRIEF_INVITE_ONLY_GATE_2026-07-08，沿用旧圈子层门位置）。
//   社交已上线但用户还不是 member（没被邀请过、也没有宠物）时显示：温柔说明 + 唯一的进来路=打开朋友主页。
//   两种形态：默认整页（social/feed/nearby 圈外态）；sheet=true 半屏弹层（visitor 点关注撞门用）。
//   🔴 红线：无奖励/无利诱/无稀缺贩卖；【不出现"输入内测码"——方案A 码不开门】；与 lib/quota.js 生成额度无关。
const { track } = require('../../utils/track');

Component({
  properties: {
    // 半屏形态：visitor 等页当弹层用（带遮罩，可关）；默认 false = 整页占位形态
    sheet: { type: Boolean, value: false },
    // 埋点来源：social / feed / nearby / visitor_follow
    source: { type: String, value: '' },
  },
  lifetimes: {
    attached() {
      try { track('circle_gate_view', { source: this.data.source || 'unknown' }); } catch (e) {}
    },
  },
  methods: {
    onAskFriend() {
      try { track('circle_gate_ask_friend_tap', { source: this.data.source || 'unknown' }); } catch (e) {}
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
    // 次链接：先回去逛主页层（主页人人可用）
    onGoCard() { wx.reLaunch({ url: '/pages/pet/pet' }); },
    onMask() { this.triggerEvent('close'); },
    noop() {}, // 面板体内点击吃掉冒泡（sheet 形态点蒙版才关）
  },
});
