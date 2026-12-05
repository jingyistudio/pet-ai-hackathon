// “和 TA 聊聊”的主人设置页。这里的每一条才是允许第一人称 AI 使用的资料；
// 私密记录不会自动出现在这里，也不会自动被模型读取。
const api = require('../../utils/api');
const { track } = require('../../utils/track');

const STYLES = [
  { id: 'gentle', label: '温柔慢慢说' },
  { id: 'playful', label: '元气爱接话' },
  { id: 'calm', label: '安静陪着你' },
  { id: 'proud', label: '有点小骄傲' },
  { id: 'shy', label: '慢热一点点' },
];

function blankProfile() {
  return { selfReference: '我', ownerReference: '', speakingStyle: 'gentle', likes: '', fears: '', comfort: '', phrases: [], boundaries: [], aiEnabled: false, adultConfirmed: false };
}
function chips(profile) {
  return STYLES.map((s) => Object.assign({}, s, { on: (profile && profile.speakingStyle) === s.id }));
}

Page({
  data: {
    safeTop: 20, loading: true, unavailable: false, saving: false,
    pet: { id: '', name: 'TA', avatar: '' }, profile: blankProfile(), styles: chips(blankProfile()), memories: [],
  },

  onLoad(options) {
    let safeTop = 20;
    try { const info = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync(); safeTop = info.statusBarHeight || safeTop; } catch (e) {}
    const petId = String((options && options.petId) || '').trim();
    this.setData({ safeTop: safeTop, 'pet.id': petId });
    if (!petId) { this.setData({ loading: false, unavailable: true }); return; }
    this.load();
  },

  load() {
    const petId = this.data.pet.id;
    this.setData({ loading: true });
    api.getVoiceProfile(petId).then((r) => {
      if (!r || !r.available) { this.setData({ loading: false, unavailable: true }); return; }
      const profile = Object.assign(blankProfile(), r.profile || {});
      const pet = Object.assign({}, this.data.pet, r.pet || {});
      this.setData({ loading: false, unavailable: false, pet: pet, profile: profile, styles: chips(profile), memories: Array.isArray(r.memories) ? r.memories : [] });
      track('pet_voice_profile_view', { source: 'voice_profile', petId: petId });
    }).catch(() => this.setData({ loading: false, unavailable: true }));
  },

  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }); },
  onField(e) {
    const key = e.currentTarget.dataset.k;
    const profile = Object.assign({}, this.data.profile, { [key]: e.detail.value });
    this.setData({ profile: profile });
  },
  onStyle(e) {
    const profile = Object.assign({}, this.data.profile, { speakingStyle: e.currentTarget.dataset.id });
    this.setData({ profile: profile, styles: chips(profile) });
  },
  onConsent(e) {
    const values = (e.detail && e.detail.value) || [];
    const profile = Object.assign({}, this.data.profile, { adultConfirmed: values.indexOf('adult') >= 0 });
    if (!profile.adultConfirmed) profile.aiEnabled = false;
    this.setData({ profile: profile });
  },
  onToggleEnabled() {
    const profile = Object.assign({}, this.data.profile);
    if (!profile.adultConfirmed) { wx.showToast({ title: '先确认已满 18 岁', icon: 'none' }); return; }
    profile.aiEnabled = !profile.aiEnabled;
    this.setData({ profile: profile });
  },
  onAddPhrase() {
    wx.showModal({ title: '留一句 TA 常说的话', editable: true, placeholderText: '例如：先让我闻闻你', confirmText: '存下', success: (r) => {
      const text = String(r.content || '').trim().slice(0, 36);
      if (!r.confirm || !text) return;
      const phrases = (this.data.profile.phrases || []).slice();
      if (phrases.indexOf(text) < 0 && phrases.length < 3) phrases.push(text);
      this.setData({ profile: Object.assign({}, this.data.profile, { phrases: phrases }) });
    }});
  },
  onRemovePhrase(e) {
    const value = String(e.currentTarget.dataset.value || '');
    const phrases = (this.data.profile.phrases || []).filter((item) => item !== value);
    this.setData({ profile: Object.assign({}, this.data.profile, { phrases: phrases }) });
  },
  onAddMemory() {
    // ⚠️ 标题与占位例句一起改：原为「让 TA 记住一件事 / 第一次去海边时，我一直追浪花」——
    //    "让 TA 记住 + 回忆往事"是数字永生叙事的标准组合。改成面向日常照护的例子（对外文案铁律）。
    wx.showModal({ title: '想让 TA 知道的事', editable: true, placeholderText: '例如：怕吹风机，剪指甲要先包毛巾', confirmText: '记下', success: (r) => {
      const text = String(r.content || '').trim();
      if (!r.confirm || !text) return;
      api.addPetMemory(this.data.pet.id, { text: text, aiScope: 'owner_only', transferScope: 'never' })
        .then((out) => {
          if (!out || !out.memory) throw new Error('empty');
          this.setData({ memories: [out.memory].concat(this.data.memories || []) });
          track('pet_voice_memory_add', { source: 'voice_profile', petId: this.data.pet.id });
        })
        .catch(() => wx.showToast({ title: '这件事暂时没记上', icon: 'none' }));
    }});
  },
  onDeleteMemory(e) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    wx.showModal({ title: '不让 TA 再引用这件事？', content: '删除后，“和 TA 聊聊”不会再使用它。', confirmText: '删除', confirmColor: '#8F5E78', success: (r) => {
      if (!r.confirm) return;
      api.deletePetMemory(this.data.pet.id, id).then((out) => {
        if (!out || !out.ok) throw new Error('failed');
        this.setData({ memories: (this.data.memories || []).filter((item) => item.id !== id) });
        track('pet_voice_memory_delete', { source: 'voice_profile', petId: this.data.pet.id });
      }).catch(() => wx.showToast({ title: '暂时没能删除', icon: 'none' }));
    }});
  },
  onSave() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    api.saveVoiceProfile(this.data.pet.id, this.data.profile).then((r) => {
      if (!r || !r.profile) throw new Error('empty');
      const profile = Object.assign(blankProfile(), r.profile);
      this.setData({ saving: false, profile: profile, styles: chips(profile) });
      track('pet_voice_profile_save', { source: 'voice_profile', petId: this.data.pet.id, enabled: profile.aiEnabled ? 1 : 0 });
      wx.showToast({ title: profile.aiEnabled ? 'TA 准备好和你聊天了' : 'TA 的说话方式已保存', icon: 'none' });
    }).catch(() => { this.setData({ saving: false }); wx.showToast({ title: '暂时没能保存', icon: 'none' }); });
  },
});
