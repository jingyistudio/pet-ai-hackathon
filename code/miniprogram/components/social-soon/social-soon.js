// 「毛孩子社交 · 即将开放」占位组件（EXEC_BRIEF §5a）。
// 「开放后通知我」= 记录用户意向（复用已部署的 /api/events 埋点端点，零后端改动）；点后轻反馈 + 变「已记下」。
const { track } = require('../../utils/track');

Component({
  data: { notified: false },
  methods: {
    onNotify() {
      if (this.data.notified) return;
      this.setData({ notified: true });
      try { track('social_notify_intent', { from: 'social_placeholder' }); } catch (e) {}
      wx.showToast({ title: '已记下，开放第一时间通知你', icon: 'none' });
    },
    // 先去逛逛我的主页：回「我的宝贝」主页
    onGoCard() { wx.reLaunch({ url: '/pages/pet/pet' }); },
  },
});
