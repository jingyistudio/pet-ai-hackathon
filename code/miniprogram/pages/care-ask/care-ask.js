// 寄养专用 AI「问问 TA」沙箱对话页 sc-care-ask（NEXT-1）。
//   寄养人凭交接 token 问「怎么照顾这只」——AI 只答照护卡上已有信息（健康/过敏/性格/习惯/急诊），绝不读私密日记。
//   复用 assistant 的聊天壳（消息流/输入栏/typing/紧急卡），但砍掉：引导填档案/顺手记/档案写回（寄养人只读，不写主人档案）。
//   零登录看卡不破：onLoad 只静默 wx.login 拿 code（不弹窗、失败不阻断）供后端内容安全用；红旗急诊按钮的电话从照护卡拿、不从 store。
const api = require('../../utils/api');
const { backOrHome } = require('../../utils/home-nav'); // 左上角 ‹ 在最底层时回自己家（2026-09-19 M-BACK）

// 从一段文字里抠出可拨打的电话号（急诊字段可能是「宠医院 400-xxx」这类混排文本）；抠不出返回空。
function extractPhone(s) {
  const m = String(s || '').match(/\+?\d[\d\s\-]{4,}\d/);
  return m ? m[0].replace(/[^\d+]/g, '') : '';
}

Page({
  data: {
    safeTop: 20,
    token: '',
    petName: 'TA', petImg: '/assets/mimi-avatar.png',
    ready: false, expired: false, loadError: false, loading: true,
    msgs: [],           // { id, role:'ai'|'me', text, typing, urgent, callPhone, callLabel }
    inputVal: '',
    sending: false,
    sugs: ['能吃这个吗', '怕什么怎么哄', '疫苗到期没', '今天没胃口正常吗'],
    scrollTo: '',
  },

  _msgSeq: 0,
  _code: '',          // 进页静默 wx.login 拿的 code（后端内容安全用；可空）
  _urgentPhone: '', _urgentLabel: '', // 红旗时一键拨打：优先 24h 急诊、退主人电话（从照护卡拿）

  onLoad(options) {
    options = options || {};
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    const token = String(options.token || options.scene || '').trim();
    this.setData({ safeTop: top, token });
    // 静默登录：拿 code 存着（不弹窗），发消息时带上给后端做内容安全；失败不阻断（零登录看卡红线）。
    try { wx.login({ success: (r) => { this._code = (r && r.code) || ''; }, fail: () => {} }); } catch (e) {}
    if (!token) { this.setData({ loading: false, loadError: true }); return; }
    // 2026-09-19 care-5：从照护卡页点「问问」进来的，名字 / 头像 / 电话那边直接交过来（eventChannel），不再拉一遍整张卡——
    //   拉一次后台就记一次「照护卡被打开」，主人那边的打开数会被抬高。
    //   只有扫码 / 分享链接直接进这页（没人交东西过来）才自己拉；等一小会儿还没收到也自己拉，绝不空着。
    //   卡还开着没，每次提问后端都会实时判，过期了照样会切到「到期」那一态。
    if (options.from === 'card') {
      let ch = null;
      try { ch = this.getOpenerEventChannel && this.getOpenerEventChannel(); } catch (e) { ch = null; }
      if (ch && typeof ch.on === 'function') {
        ch.on('card', (c) => this._applyHandedCard(c));
        this._cardT = setTimeout(() => { if (!this._gotCard) this.load(); }, 800);
        return;
      }
    }
    this.load();
  },
  // 照护卡页交过来的那份（只认同一张卡的）
  _applyHandedCard(c) {
    if (this._gotCard || this._dead) return;
    if (!c || String(c.token || '') !== this.data.token) return;
    this._gotCard = true;
    clearTimeout(this._cardT);
    this._setUrgent(c.emergencyVet, c.phone);
    this.setData({ loading: false, loadError: false, expired: false, ready: true, petName: c.name || 'TA', petImg: c.avatar || this.data.petImg });
    this.start();
  },
  // 红旗时一键拨打：优先 24h 急诊，退主人电话（都从照护卡上拿，不从 store）
  _setUrgent(emergencyVet, phone) {
    const vet = extractPhone(emergencyVet);
    if (vet) { this._urgentPhone = vet; this._urgentLabel = '24h 急诊'; }
    else if (phone) { this._urgentPhone = String(phone); this._urgentLabel = '主人'; }
  },

  // 拉照护卡：拿宝贝名字/头像 + 急诊联系方式（红旗一键拨打用，从卡上拿不从 store）；顺便判 token 是否有效。
  load() {
    this._gotCard = true; // 已经自己在拉了：照护卡页那份再晚到也不用了
    clearTimeout(this._cardT);
    this.setData({ loading: true, loadError: false, expired: false });
    api.getBoardingCard({ token: this.data.token })
      .then((r) => {
        if (!r) { this.setData({ loading: false, loadError: true }); return; }
        if (r.expired) { this.setData({ loading: false, ready: false, expired: true }); return; }
        // 主人还没填卡也允许问（AI 会如实说「主人还没记这个」）；但至少要有名字兜底。
        const b = (r.boarding && typeof r.boarding === 'object') ? r.boarding : {};
        const owner = (b.owner && typeof b.owner === 'object') ? b.owner : {};
        this._setUrgent(owner.emergencyVet, owner.phone);
        this.setData({
          loading: false, ready: true,
          petName: r.name || 'TA',
          petImg: r.avatar || this.data.petImg,
        });
        this.start();
      })
      .catch(() => this.setData({ loading: false, loadError: true }));
  },
  onRetry() { if (this.data.token) this.load(); },

  start() {
    if (this._started) return;
    this._started = true;
    const name = this.data.petName;
    this.pushAi('你好呀，我是 ' + name + ' 的小助手。TA 的照护要点我都清楚，怎么喂、怕什么、能不能吃什么都可以问我～');
  },

  // 从分享链接直接打开时这页在最底层：有宝贝的人回自己的宠物房，没有的去首页（2026-09-19 M-BACK）
  onBack() { backOrHome(); },
  onUnload() { this._dead = true; clearTimeout(this._cardT); },

  // ── 对话 ─────────────────────────────────────────────
  onInput(e) { this.setData({ inputVal: e.detail.value }); },
  onSugTap(e) {
    const q = String(e.currentTarget.dataset.q || '');
    if (q) this.sendText(q);
  },
  onSend() {
    const t = String(this.data.inputVal || '').trim();
    if (!t) return;
    this.setData({ inputVal: '' });
    this.sendText(t);
  },

  sendText(text) {
    if (this.data.sending) { wx.showToast({ title: '等我回完这条～', icon: 'none' }); return; }
    if (!this.data.token) { wx.showToast({ title: '这张卡打不开了', icon: 'none' }); return; }
    this.pushMe(text);
    const typingId = this.pushAi('', { typing: true });
    this.setData({ sending: true });

    // 只带真实问答轮次（欢迎语/报错台词标 isSystemLine，不进上下文）。
    const history = this.data.msgs
      .filter((m) => !m.typing && m.text && !m.isSystemLine)
      .map((m) => ({ role: m.role === 'me' ? 'user' : 'assistant', content: m.text }))
      .slice(-10);

    api.boardingAssistantChat(this.data.token, history, this._code)
      .then((r) => {
        if (r && r.ok && r.reply) {
          const patch = { text: r.reply, typing: false };
          if (r.urgent) {
            patch.urgent = true;
            if (this._urgentPhone) { patch.callPhone = this._urgentPhone; patch.callLabel = this._urgentLabel; }
          }
          this.replaceMsg(typingId, patch);
        } else if (r && r.reason === 'expired') {
          // token 失效/过期：切失效态，别继续假装能聊。
          this.replaceMsg(typingId, { text: '这张照护卡到期了，想继续了解 TA 请让主人再发一次～', typing: false, isSystemLine: true });
          this.setData({ ready: false, expired: true });
        } else {
          const errText = (r && r.error) || '我这会儿有点忙不过来，稍后再问我一次～';
          this.replaceMsg(typingId, { text: errText, typing: false, isSystemLine: true });
        }
      })
      //   err.status 由 utils/request.js 挂上（非 2xx 才有；没有＝请求本身没回来）。
      .catch((err) => {
        const st = err && err.status;
        const text = st === 429 ? '问得有点快，歇一会儿再问我～'
          : (st >= 500 ? '小助手这会儿没接上，稍后再问我一次～' : '网络不太顺，稍后再试一次～');
        this.replaceMsg(typingId, { text: text, typing: false, isSystemLine: true });
      })
      .then(() => { this.setData({ sending: false }); });
  },

  // 红旗紧急：一键拨打照护卡上的急诊/主人电话（从卡上拿，不从 store）。
  onCallUrgent(e) {
    const mid = e.currentTarget.dataset.mid;
    const msg = this.data.msgs.find((m) => m.id === mid);
    const phone = (msg && msg.callPhone) || this._urgentPhone;
    if (!phone) return;
    wx.makePhoneCall({ phoneNumber: String(phone), fail: () => {} });
  },

  // ── 消息流小工具 ──────────────────────────────────────
  pushAi(text, extra) {
    const id = 'a' + (++this._msgSeq);
    const msg = Object.assign({ id: id, role: 'ai', text: text || '', typing: false, urgent: false, callPhone: '', callLabel: '' }, extra || {});
    this.data.msgs.push(msg);
    this.setData({ msgs: this.data.msgs, scrollTo: 'm' + id });
    return id;
  },
  pushMe(text, extra) {
    const id = 'u' + (++this._msgSeq);
    this.data.msgs.push(Object.assign({ id: id, role: 'me', text: text, typing: false }, extra || {}));
    this.setData({ msgs: this.data.msgs, scrollTo: 'm' + id });
    return id;
  },
  replaceMsg(id, patch) {
    const msgs = this.data.msgs.map((m) => (m.id === id ? Object.assign({}, m, patch) : m));
    this.setData({ msgs: msgs, scrollTo: 'm' + id });
  },

  onShareAppMessage() {
    // 缩略图给宠物头像；不给的话微信兜底截「当前页」= 问答对话界面，分享出去是聊天截图不是宝贝。
    //   只认 https 静态图、排除会动 webp/gif（分享缩略图不支持动图）。
    const u = this.data.petImg || '';
    const imageUrl = (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) ? u : '';
    return { title: (this.data.petName || 'TA') + ' 的照护卡', path: '/pages/care/care?token=' + this.data.token, imageUrl };
  },
});
