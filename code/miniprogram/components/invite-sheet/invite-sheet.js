// 邀请面板 half-sheet 组件（profile / pet 共用）。
//   数据只吃两个数：quotaLeft(还剩几个名额 N) + invitedCount(已带进来几位 M)，接口 api.getInviteInfo() 现成。
//   脸谱墙 5 位：前 M 个实心（已带进来的人），其余虚线空圈（还留着的位置）。
//   CTA 是 <button open-type="share">：真正的分享走「所在页」的 onShareAppMessage（已带 &invite=），组件不重复发分享。
//   🔴 红线：邀请只换「稀缺名额 + 社交反馈」，绝不给生成次数/积分/红包/优惠券。
Component({
  properties: {
    show: { type: Boolean, value: false },
    quotaLeft: { type: Number, value: 0 },
    invitedCount: { type: Number, value: 0 },
  },
  data: { slots: [], quotaLine: '', full: false },
  observers: {
    'quotaLeft, invitedCount': function (n, m) {
      const N = Math.max(0, Number(n) || 0);
      const M = Math.max(0, Math.min(5, Number(m) || 0));
      const slots = [];
      for (let i = 0; i < 5; i++) slots.push({ filled: i < M });
      this.setData({
        slots,
        full: N <= 0,
        quotaLine: N > 0 ? ('你还有 ' + N + ' 个名额') : '你的名额都用在了在乎的人身上',
      });
    },
  },
  methods: {
    onMask() { this.triggerEvent('close'); },
    noop() {}, // 面板体内点击：吃掉冒泡，避免点到面板把自己关掉（点蒙版才关）
  },
});
