// 单独同意半屏（2026-10-18 · 小程序内收货地址）——结算页 / 订单详情共用。
//   文案由服务端下发（lib/consent.js，按版本号固定、哈希留痕），这里只负责摆出来、把三种点击交给所在页。
//   所在页用 utils/address-flow.js 的 askConsent / onAgree / onDecline / onReadMore 接事件。
//   点蒙版不关（隐私说明必须明确点一下同意或不同意，不能误触关掉就当没说过）。
Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    paras: { type: Array, value: [] },
    agree: { type: String, value: '同意' },
    decline: { type: String, value: '不同意' },
    link: { type: String, value: '' },
    busy: { type: Boolean, value: false },
  },
  methods: {
    onAgree() { this.triggerEvent('agree'); },
    onDecline() { this.triggerEvent('decline'); },
    onLink() { this.triggerEvent('link'); },
    noop() {}, // 吃掉面板体内点击冒泡
  },
});
