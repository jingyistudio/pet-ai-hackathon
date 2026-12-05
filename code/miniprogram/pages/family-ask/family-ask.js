// 家人版 AI「问问 TA」沙箱对话页 sc-family-ask（2d·Seg D4）。
//   一起照顾的家里人问「怎么照顾这只」——走 api.familyAssistant（后端 family-assistant.js，只家人、
//   绝不读主人的私密日记/记忆/声音设定；那些是主人专属 assistant.js 的事）。聊天壳照 care-ask 同款。
//   🔴 急诊一键拨打只用照护信息里的【24h 急诊电话】（familyPetView 给的 boarding.owner.emergencyVet），
//      绝不是主人的私人电话（白名单根本不给主人手机/微信）。
const api = require('../../utils/api');
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags');
const { backOrHome } = require('../../utils/home-nav');
const { request } = require('../../utils/request');
const { track } = require('../../utils/track');

// 从一段文字里抠出可拨打的电话号；抠不出返回空。
function extractPhone(s) {
  const m = String(s || '').match(/\+?\d[\d\s\-]{4,}\d/);
  return m ? m[0].replace(/[^\d+]/g, '') : '';
}

Page({
  data: {
    safeTop: 20,
    petId: '',
    petName: 'TA', petImg: '/assets/mimi-avatar.png',
    ready: false, loadError: false, loading: true, notOpen: false,
    msgs: [],           // { id, role:'ai'|'me', text, typing, urgent, callPhone, callLabel, record }
    inputVal: '',
    sending: false,
    sugs: ['能吃这个吗', '怕什么怎么哄', '疫苗到期没', '今天没胃口正常吗'],
    scrollTo: '',
  },

  _msgSeq: 0,
  _urgentPhone: '', _urgentLabel: '', // 红旗时一键拨打：只用 24h 急诊（照护信息里的），没有就不给按钮

  onLoad(options) {
    // 家人界面关着（utils/build-flags FAMILY_UI_ENABLED · 2026-10-07 提审闸）：从链接 / 推送直接点进来的也回首页。
    if (!FAMILY_UI_ENABLED) { wx.reLaunch({ url: '/pages/home/home' }); return; }
    options = options || {};
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    const petId = String(options.petId || '').trim();
    this.setData({ safeTop: top, petId });
    if (!petId) { this.setData({ loading: false, loadError: true }); return; }
    this.load();
  },

  // 拉家人那份（familyForPet 白名单）：名字 / 头像 + 24h 急诊电话（红旗一键拨打用）。不是家人 / 宠物没了 → 打不开。
  load() {
    this.setData({ loading: true, loadError: false, notOpen: false });
    api.familyForPet(this.data.petId)
      .then((r) => {
        // 后端：家人 → { role:'member', me, pet }。不是家人就 404/其它 → 打不开（不告诉对方这只存不存在）。
        if (!r || r.role !== 'member' || !r.pet) { this.setData({ loading: false, loadError: true }); return; }
        const pet = r.pet;
        this._setUrgent(pet);
        this.setData({
          loading: false, ready: true,
          petName: pet.name || 'TA',
          petImg: pet.imageUrl || this.data.petImg,
        });
        this.start();
      })
      .catch(() => this.setData({ loading: false, loadError: true }));
  },
  // 红旗一键拨打：只认照护信息里的 24h 急诊电话；白名单不给主人私人电话，所以没有就不给按钮（AI 回答里仍会提醒联系主人/兽医）。
  _setUrgent(pet) {
    const b = (pet && pet.profile && pet.profile.boarding) || {};
    const owner = (b.owner && typeof b.owner === 'object') ? b.owner : {};
    const vet = extractPhone(owner.emergencyVet);
    if (vet) { this._urgentPhone = vet; this._urgentLabel = '24h 急诊'; }
  },
  onRetry() { if (this.data.petId) this.load(); },

  start() {
    if (this._started) return;
    this._started = true;
    this.pushAi('你好呀，我是 ' + this.data.petName + ' 的小助手。TA 的照护要点我都清楚，怎么喂、怕什么、能不能吃什么都可以问我～');
  },

  onBack() { backOrHome(); },
  onUnload() { this._dead = true; },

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
    if (!this.data.petId) return;
    this.pushMe(text);
    const typingId = this.pushAi('', { typing: true });
    this.setData({ sending: true });

    // 只带真实问答轮次（欢迎语/报错台词标 isSystemLine，不进上下文）。后端要求以 user 结尾。
    const history = this.data.msgs
      .filter((m) => !m.typing && m.text && !m.isSystemLine)
      .map((m) => ({ role: m.role === 'me' ? 'user' : 'assistant', content: m.text }))
      .slice(-10);

    api.familyAssistant(this.data.petId, history)
      .then((r) => {
        if (r && r.ok && r.reply) {
          const patch = { text: r.reply, typing: false };
          if (r.record && r.record.text) patch.record = { text: r.record.text, saved: false };
          if (r.urgent) {
            patch.urgent = true;
            if (this._urgentPhone) { patch.callPhone = this._urgentPhone; patch.callLabel = this._urgentLabel; }
          }
          this.replaceMsg(typingId, patch);
        } else if (r && r.reason === 'not_open') {
          // 总闸关着（FAMILY_AI_ENABLED=false）：切「休息中」态，别继续假装能聊。
          this.replaceMsg(typingId, { text: (r.error || '问问 TA 正在休息，稍后再试～'), typing: false, isSystemLine: true });
          this.setData({ ready: false, notOpen: true });
        } else {
          const errText = (r && r.error) || '我这会儿有点忙不过来，稍后再问我一次～';
          this.replaceMsg(typingId, { text: errText, typing: false, isSystemLine: true });
        }
      })
      .catch(() => { this.replaceMsg(typingId, { text: '网络不太顺，稍后再试一次～', typing: false, isSystemLine: true }); })
      .then(() => { this.setData({ sending: false }); });
  },

  // 顺手记 → TA 的日常（家人档）。要人点一下才记，不自动记；家人只能发「家人」档（api/posts 那边也卡着）。
  //   家人没有自己的私密日记可退（那是主人的），所以存不上就说一声、留着按钮让 TA 再点。
  onSaveRecord(e) {
    const mid = e.currentTarget.dataset.mid;
    const msg = this.data.msgs.find((m) => m.id === mid);
    if (!msg || !msg.record || msg.record.saved || this._recSaving) return;
    this._recSaving = true;
    request('/api/posts', { method: 'POST', data: { petId: this.data.petId, text: msg.record.text, visibility: 'family' } })
      .then((r) => {
        if (!r || r.ok === false || !r.post) throw new Error('not_saved');
        this.replaceMsg(mid, { record: Object.assign({}, msg.record, { saved: true }) });
        track('assistant_record', { source: 'family_ask', petId: this.data.petId, kind: 'diary', visibility: 'family' });
        wx.showToast({ title: '记进 TA 的日常了', icon: 'none' });
      })
      .catch(() => { wx.showToast({ title: '没记上，再点一下试试', icon: 'none' }); })
      .then(() => { this._recSaving = false; });
  },

  // 红旗紧急：一键拨打照护信息里的 24h 急诊电话（不是主人私人电话）。
  onCallUrgent(e) {
    const mid = e.currentTarget.dataset.mid;
    const msg = this.data.msgs.find((m) => m.id === mid);
    const phone = (msg && msg.callPhone) || this._urgentPhone;
    if (!phone) return;
    wx.makePhoneCall({ phoneNumber: String(phone), fail: () => {} });
  },

  // ── 消息流小工具（照 care-ask 同款）──────────────────────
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
    const u = this.data.petImg || '';
    const imageUrl = (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) ? u : '';
    return { title: (this.data.petName || 'TA') + ' 的小助手', path: '/pages/home/home', imageUrl };
  },
});
