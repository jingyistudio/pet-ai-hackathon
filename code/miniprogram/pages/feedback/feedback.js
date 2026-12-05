// 帮助与反馈 pages/feedback（2026-08-08）。
//
// 为什么有这一页：原来「设置 → 帮助与反馈」只弹一个框，写着"加我们微信 moodmold"——
//
// ⚠️ 本页零原生 <input>/<textarea>：iOS 18.4+ 微信的输入控件会留一层"幽灵命中层"吞掉它下方的点击，
//   而本页最重要的「发送」正好在下方（真机实锤两次，模拟器永远正常）。打字一律跳 pages/post-text。
//   见记忆 wechat-ios-whole-page-taps-dead / pet.js _openTextPage。
//
// 🔒 不采集设备信息：wx.getSystemInfoSync / getDeviceInfo 属于微信隐私接口，隐私指引里没声明就可能被拦，
//   而"iPhone 还是安卓"恰恰是排查最有用的一条 —— 所以改成用户自己在 chips 里点一下（用户主动告知 ≠ 我们去读）。
//   只有选了「遇到问题」才露出来问，别的类型不打扰。
const api = require('../../utils/api');

const KINDS = [
  { key: 'bug', label: '遇到问题' },
  { key: 'rough', label: '哪里不顺手' },
  { key: 'idea', label: '有个想法' },
  { key: 'praise', label: '想说好话' },
];

// 每种反馈换一句占位提示：空白框最难写，给一句"可以怎么说"比给一个空框有用得多。
const PH = {
  bug: '在哪一步、点了什么、然后发生了什么？',
  rough: '哪一步让你觉得麻烦或者绕？',
  idea: '你希望它能做什么？',
  praise: '哪里让你觉得好？',
  other: '想到什么写什么',
};

Page({
  data: {
    safeTop: 20,
    kind: '',
    kinds: KINDS.map((k) => Object.assign({ on: false }, k)),
    text: '',
    textPh: PH.other,
    contact: '',
    phoneOs: '',
    // 手机选项也带 on 属性重建：wx:for 里的 class 依赖外部数组 indexOf 时 setData 不会重渲染（已踩过）。
    oses: [{ key: 'ios', label: 'iPhone', on: false }, { key: 'android', label: '安卓', on: false }],
    canSend: false,
    sending: false,
    sent: false,
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });

    // 从哪个页面点进来的：报 bug 时这一条最省事，不用再追问"你当时在哪个界面"。
    this._fromPage = '';
    try {
      const stack = getCurrentPages() || [];
      if (stack.length > 1) this._fromPage = stack[stack.length - 2].route || '';
    } catch (e) {}
    // 小程序版本（正式 / 体验 / 开发）：这是我们自己的应用信息，不是设备信息。
    this._appVersion = '';
    try {
      const a = wx.getAccountInfoSync && wx.getAccountInfoSync();
      const mp = (a && a.miniProgram) || {};
      this._appVersion = [mp.envVersion || '', mp.version || ''].filter(Boolean).join(' ');
    } catch (e) {}

    // 这页转发出去没有意义（别人打开就是一张空白反馈表）。
    try { if (wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] }); } catch (e) {}
  },

  onBack() {
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) });
  },

  onPickKind(e) {
    const k = e.currentTarget.dataset.k;
    const kind = this.data.kind === k ? '' : k; // 再点一下取消，别把人锁死在一个分类里
    this.setData({
      kind,
      kinds: KINDS.map((x) => Object.assign({ on: x.key === kind }, x)),
      textPh: PH[kind] || PH.other,
      // 从「遇到问题」切走时把手机选择清掉，免得留下一个看不见的值
      phoneOs: kind === 'bug' ? this.data.phoneOs : '',
      oses: this.data.oses.map((o) => Object.assign({}, o, { on: kind === 'bug' && o.on })),
    });
  },

  onPickOs(e) {
    const k = e.currentTarget.dataset.k;
    const phoneOs = this.data.phoneOs === k ? '' : k;
    this.setData({ phoneOs, oses: this.data.oses.map((o) => Object.assign({}, o, { on: o.key === phoneOs })) });
  },

  // 正文 / 联系方式都跳独立写字页（本页零输入控件，见文件头）。
  _openTextPage(opts) {
    const o = opts || {};
    wx.navigateTo({
      url: '/pages/post-text/post-text',
      events: {
        done: (res) => {
          const text = String((res && res.text) || '').trim();
          if (typeof o.onDone === 'function') o.onDone(text);
        },
      },
      success: (r) => {
        if (r && r.eventChannel) {
          r.eventChannel.emit('init', {
            text: o.text || '', title: o.title || '', placeholder: o.placeholder || '',
            max: o.max || 500, multiline: o.multiline !== false, hints: o.hints || [],
          });
        }
      },
      fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }),
    });
  },

  onWrite() {
    this._openTextPage({
      text: this.data.text,
      title: '想说的话',
      placeholder: this.data.textPh,
      max: 500,
      onDone: (text) => this.setData({ text, canSend: !!text }),
    });
  },

  onWriteContact() {
    this._openTextPage({
      text: this.data.contact,
      title: '联系方式',
      placeholder: '微信号 / 手机号',
      max: 40,
      multiline: false,
      onDone: (contact) => this.setData({ contact }),
    });
  },

  onSend() {
    if (this.data.sending) return;
    const text = (this.data.text || '').trim();
    if (!text) { this.onWrite(); return; } // 还没写就点发送＝直接把写字页递到他面前，别只弹一句"请填写"

    this.setData({ sending: true });
    api.submitFeedback({
      kind: this.data.kind || 'other',
      text,
      contact: this.data.contact || '',
      phoneOs: this.data.phoneOs || '',
      fromPage: this._fromPage || '',
      appVersion: this._appVersion || '',
    }).then(() => {
      this.setData({ sending: false, sent: true });
    }).catch((err) => {
      this.setData({ sending: false });
      const msg = (err && err.message) || '';
      // 限流是"你刚说过了"，不是"出错了"——别把用户当成做错事的人。
      if ((err && err.status === 429) || /频繁/.test(msg)) wx.showToast({ title: '刚收到你的话啦，歇一会儿再说～', icon: 'none' });
      else wx.showToast({ title: '这会儿没发出去，待会再试一次', icon: 'none' });
    });
  },

  // 第二条路：加微信。留着是因为有些事（发截图、发视频）在这个框里说不清。
  onCopyWx() {
    wx.setClipboardData({
      data: 'moodmold',
      success: () => wx.showToast({ title: '微信号已复制', icon: 'none' }),
    });
  },
});
