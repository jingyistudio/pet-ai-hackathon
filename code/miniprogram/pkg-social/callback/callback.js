// 「新功能先问你」（2026-10-20 · 1.4.2 B）：自愿留一个电话，我们做新功能之前打给 TA 聊几分钟。
//   一个手机号框（数字键盘，只留数字、最多 11 位）+ 一行勾 + 一颗「留下电话」：没勾 → 闪一下 + 抖一下 + 一句话（同下单那一行勾）；
//   号码不像大陆手机号 → 说一句；都对 → 先记同意（ensure）再交后台存。后台也会核：没同意 428 什么都不存，格式不对 400。
//   ⚠️ 隐私话保持严肃：用来做什么、存在哪、怎么删，《说明》里写全（文案服务端下发，lib/consent.js CALLBACK_CONSENT）。
const api = require('../../utils/api');
const consentFlow = require('../../utils/consent-flow');
const tabNav = require('../../utils/tab-nav');

const LEFT_KEY = 'mm_callback_left'; // 「我的」那一行小字用：这台手机上留过没有（真正算数的是后台那份，进这一页会再问一次）

function callbackKind() {
  return {
    id: 'callback',
    get: () => api.getCallbackConsent(),
    accept: (v) => api.acceptCallbackConsent(v),
    declineTitle: '', declineTip: '',
  };
}
// 和后台同一条规则（lib/callback-phone.js normalizePhone）：去掉空格 / 横线 / +86，1 开头的 11 位
function normalizePhone(raw) {
  const d = String(raw == null ? '' : raw).replace(/[\s-]/g, '').replace(/^\+?86/, '');
  return /^1[3-9]\d{9}$/.test(d) ? d : '';
}
function rememberLeft(on) { try { wx.setStorageSync(LEFT_KEY, on ? 1 : 0); } catch (e) {} }
function humanError(e, fallback) {
  const m = String((e && e.message) || '');
  return /[一-龥]/.test(m) ? m : fallback;
}

Page({
  data: {
    safeTop: 20,
    loading: true,      // 还没问到后台留没留过：先不摆输入框，免得留过的人先看到「留下电话」
    left: false, masked: '',
    phone: '',          // 正在填的号（只留数字）
    busy: false,
    agree: { ready: false, checked: false, accepted: false, version: '', title: '', paras: [], link: '' },
    agreeFlash: false, btnShake: false,
    consent: { show: false, busy: false, viewOnly: false, version: '', title: '', paras: [], agree: '', decline: '', link: '', declineTip: '' },
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    this._refresh();
    // 同意过当前这一版 → 这一行直接显示已勾（进这一页的人本来就登录着，可以问后台）
    consentFlow.load(this, callbackKind(), 'agree').catch(() => {});
  },

  _refresh() {
    return api.getCallbackPhone().then((r) => {
      const left = !!(r && r.left);
      this.setData({ loading: false, left, masked: (r && r.masked) || '' });
      rememberLeft(left);
    }).catch(() => { this.setData({ loading: false }); });
  },

  onAgreeChange(e) { consentFlow.setChecked(this, 'agree', ((e && e.detail && e.detail.value) || []).length > 0); },
  onAgreeTap() { consentFlow.setChecked(this, 'agree', !(this.data.agree && this.data.agree.checked)); },
  onInfo() { consentFlow.viewKind(this, callbackKind(), 'agree'); },
  // 没勾就点「留下电话」：这一行闪一下、按钮抖一下、一句话——和下单那一行勾一样
  onNeedAgree() { consentFlow.nudge(this, '先勾一下上面的同意', 'agreeFlash', 'btnShake'); },

  onPhoneInput(e) { this.setData({ phone: String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11) }); },

  // 「留下电话」：没勾 → 闪 + 抖 + 一句话；号码不对 → 说一句；都对 → 先记同意（ensure）→ 交后台存。
  async onSave() {
    if (this._busy) return;
    if (!(this.data.agree && this.data.agree.checked)) { this.onNeedAgree(); return; }
    const phone = normalizePhone(this.data.phone);
    if (!phone) { wx.showToast({ title: '手机号好像不太对，再看一眼', icon: 'none' }); return; }
    this._busy = true;
    this.setData({ busy: true });
    try {
      if (!(await consentFlow.ensure(this, callbackKind(), 'agree'))) return; // 同意没落地就不交号（ensure 自己会说为什么）
      let r = null;
      try {
        r = await api.saveCallbackPhone(phone);
      } catch (err) {
        if (consentFlow.isRequired(err) && (await consentFlow.recheck(this, callbackKind(), 'agree'))) {
          try { r = await api.saveCallbackPhone(phone); } catch (err2) { wx.showToast({ title: humanError(err2, '没留上，歇一下再试试'), icon: 'none' }); return; }
        } else {
          if (!consentFlow.isRequired(err)) wx.showToast({ title: humanError(err, '没留上，歇一下再试试'), icon: 'none' });
          return;
        }
      }
      this.setData({ left: true, masked: (r && r.masked) || '', phone: '' });
      rememberLeft(true);
      wx.showToast({ title: '留好了，做新功能会先问你', icon: 'none' });
    } finally {
      this._busy = false;
      this.setData({ busy: false });
    }
  },

  // 删掉：删了就真没了，先问一句（不可逆动作保持严肃）
  onDelete() {
    wx.showModal({
      title: '删掉这个号码？', content: '删掉以后，我们就不会再打给你了。想留随时可以再留。',
      confirmText: '删掉', cancelText: '先留着', confirmColor: '#6E5AAE',
      success: (m) => { if (m && m.confirm) this._doDelete(); },
    });
  },
  _doDelete() {
    if (this._busy) return;
    this._busy = true;
    api.deleteCallbackPhone().then(() => {
      this.setData({ left: false, masked: '' });
      rememberLeft(false);
      wx.showToast({ title: '已经删掉了', icon: 'none' });
    }, () => {
      wx.showToast({ title: '没删成，再点一次', icon: 'none' });
    }).then(() => { this._busy = false; });
  },

  // 半屏（只读看《说明》时「知道了」就是关掉）
  onConsentAgree() { consentFlow.agree(this, callbackKind()); },
  onConsentDecline() { consentFlow.decline(this, callbackKind()); },
  onConsentLink() { wx.navigateTo({ url: '/pages/policy/policy' }); },

  onBack() { wx.navigateBack({ fail: () => tabNav.goTab('me') }); },
});
