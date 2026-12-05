// 「改资料」页（2026-08-08 定版）——朋友会看到的那张主页，内容都在这儿填。
//
// 这一页取代了原来的「装修」：主页的版式我们定死，主人只提供内容，填了哪块就长出哪块。
//   为什么不再做拖拽装修：那些块的内容全部来自这里的字段（悄悄话/性格/心情/标签/小传），
//   拖拽只决定「怎么摆」、不决定「有什么」——对朋友能不能看懂这只宠物零帮助，
//
// 🔴 本页零原生输入控件：iOS 18.4+ 上 textarea 的幽灵命中层会吞掉它下方的点击，
//    整页点不动（宠物房为此拔掉过 6 个输入框）。要打字一律跳 pages/post-text，回来再落库。
//
// 边改边存：每改一样立刻 PATCH，没有「保存」按钮。「完成」只是返回。
const api = require('../../utils/api');
const store = require('../../utils/store');
const personas = require('../../utils/personas');
const { MOOD_CHOICES, moodBy } = require('../../utils/moods');
const { track } = require('../../utils/track');

Page({
  data: {
    safeTop: 20,
    capsuleReserve: 96, // 顶栏右侧给微信胶囊让位（不让位「完成」会被压在胶囊底下点不到）
    ready: false,
    petId: '',
    petName: '',
    moodChoices: MOOD_CHOICES, // 每项自带 on：wx:for 的选中态必须挂在项自己身上，
    tags: [],                  //   不能在 wxml 里对外部数组做 indexOf——那样 setData 后不重渲染（踩过）
    tagSuggest: [],
    declaration: '',
    bio: '',
    personaText: '',
    placeText: '',
    saving: false,
  },

  onLoad() {
    let top = 20;
    let capsuleReserve = 96;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      top = i.statusBarHeight || 20;
      const w = i.windowWidth || 375;
      const r = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (r && r.left != null) { top = r.top; capsuleReserve = Math.max(84, (w - r.left) + 4); }
    } catch (e) {}
    this.setData({ safeTop: top, capsuleReserve });
    this._load();
  },

  _load() {
    api.getMe().then((me) => {
      const pet = (me && me.pet) || null;
      if (!pet || !pet.id) { this._noPet(); return; }
      this._applyPet(pet);
      track('card_edit_view', { petId: pet.id });
    }).catch(() => {
      // 拿不到就用本地那份先渲染，别让人对着白屏等——本地没有才认输
      const mp = store.getMyPet && store.getMyPet();
      if (mp && mp.id) { this._applyPet(mp); return; }
      this._noPet();
    });
  },
  _noPet() {
    wx.showToast({ title: '先给 TA 做一张主页吧', icon: 'none' });
    setTimeout(() => wx.navigateBack({ delta: 1 }), 1200);
  },

  _applyPet(pet) {
    const tags = (pet.tags || []).filter(Boolean).slice(0, 6);
    // ⚠️ /api/me 的 pet 是 lib/pets.js rowToPet 的原始形状：性格平铺成 personaType/personaName，
    //    不是宠物房里那个转换过的 persona:{type,name}。照抄宠物房的写法会拿到 undefined，
    //    表现为「性格名片」这一行永远空着、还不报错——最难自查的那种。两种形状都认一下。
    const pType = pet.personaType || (pet.persona && pet.persona.type) || '';
    const pName = pet.personaName || (pet.persona && pet.persona.name) || '';
    this.setData({
      ready: true,
      petId: pet.id,
      petName: pet.name || 'TA',
      tags,
      tagSuggest: this._suggest(tags, pType),
      declaration: pet.declaration || '',
      bio: pet.bio || '',
      personaText: [pType, pName].filter(Boolean).join(' · '),
      placeText: (pet.profile && pet.profile.city) || '',
      moodChoices: MOOD_CHOICES.map((c) => Object.assign({}, c, { on: c.mood === pet.mood })),
    });
    this._pet = pet;
  },

  // 候选标签：本型的排最前，其余型补齐（与宠物房 _tagSuggest 同一套 personas 数据源，逻辑一致）
  _suggest(chosen, myType) {
    const picked = {};
    (chosen || []).forEach((t) => { picked[t] = 1; });
    const mine = [];
    const rest = [];
    (personas.PERSONAS || []).forEach((p) => {
      (p.tags || []).forEach((t) => { if (!picked[t]) (p.type === myType ? mine : rest).push(t); });
    });
    return mine.concat(rest).slice(0, 12);
  },

  // 边改边存：写后端 + 同步本地那份，两处都不落下（本地那份是别的页面秒开时读的）
  _save(patch, okTip) {
    const id = this.data.petId;
    if (!id) return;
    this.setData({ saving: true });
    api.updatePet(id, patch).then(() => {
      const mp = store.getMyPet && store.getMyPet();
      if (mp && mp.id === id) { Object.assign(mp, patch); mp._editedAt = Date.now(); store.setMyPet(mp); }
      if (okTip) wx.showToast({ title: okTip, icon: 'none' });
    }).catch(() => {
      // 🔴 不静默吞：存不上却显示成功，用户会以为改好了，回头发现白填（本项目 P2-11 同族问题）
      wx.showToast({ title: '这会儿没存上，待会再改一次', icon: 'none' });
    }).then(() => this.setData({ saving: false }));
  },

  onPickMood(e) {
    const m = e.currentTarget.dataset.m;
    const c = moodBy(m);
    if (!c) return;
    this.setData({ moodChoices: MOOD_CHOICES.map((x) => Object.assign({}, x, { on: x.mood === m })) });
    this._save({ mood: c.mood, moodEmoji: c.emoji }, '今天 ' + c.word); // emoji 只走后端契约，界面零 emoji
    track('card_edit_mood', { petId: this.data.petId });
  },

  onToggleTag(e) {
    const t = String(e.currentTarget.dataset.t || '');
    if (!t) return;
    let list = (this.data.tags || []).slice();
    const i = list.indexOf(t);
    if (i >= 0) list.splice(i, 1);
    else {
      if (list.length >= 6) { wx.showToast({ title: '最多挑 6 个', icon: 'none' }); return; }
      list.push(t);
    }
    const p = this._pet || {};
    const myType = p.personaType || (p.persona && p.persona.type) || '';
    this.setData({ tags: list, tagSuggest: this._suggest(list, myType) });
    this._save({ tags: list });
  },

  onEditDecl() {
    const cur = this.data.declaration || '';
    wx.navigateTo({
      url: '/pages/post-text/post-text',
      events: {
        done: (res) => {
          const val = String((res && res.text) || '').trim();
          if (val === cur.trim()) return;
          this.setData({ declaration: val });
          this._save({ declaration: val }, '改好啦');
        },
      },
      success: (r) => {
        if (r && r.eventChannel) {
          r.eventChannel.emit('init', {
            text: cur, title: '一句悄悄话',
            placeholder: '替 TA 说一句，如「晒太阳，是我今天的大事」',
            max: 30, multiline: false,
          });
        }
      },
      fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }),
    });
  },

  // 灵魂小传：与「一句悄悄话」同一套（本页零输入控件，打字一律跳写字页）。
  //   ⚠️ 这个字段原来的唯一入口是主页积木块，积木块 2026-08-09 撤下后它会变成孤儿——
  //      主人写过的那段话再也改不了、新用户永远填不上，所以这一行必须在。
  onEditBio() {
    const cur = this.data.bio || '';
    wx.navigateTo({
      url: '/pages/post-text/post-text',
      events: {
        done: (res) => {
          const val = String((res && res.text) || '').trim();
          if (val === cur.trim()) return;
          this.setData({ bio: val });
          this._save({ bio: val }, '改好啦');
        },
      },
      success: (r) => {
        if (r && r.eventChannel) {
          r.eventChannel.emit('init', {
            text: cur, title: '灵魂小传',
            placeholder: '如「怕打雷却敢偷袜子，头上的小鸭伙伴从不离开」',
            max: 60, multiline: true,
          });
        }
      },
      fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }),
    });
  },
  onGoPersona() {
    wx.navigateTo({ url: '/pages/persona/persona', fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }) });
  },
  // ⚠️ 暂无入口（2026-08-09）：「常出没在」这一行已从本页和装修面板撤掉——查下来项目里
  //   根本没有对应字段(profile 无 city)，是设计稿上想当然加的。位置真要做，该接「附近」那套
  //   geohash 粗网格 + 它自己的隐私开关，而不是在主页编辑里随手填一下就公开。方法留着当记号。
  onGoPlace() {
    wx.navigateTo({ url: '/pkg-social/nearby/nearby', fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }) });
  },
  onDone() { wx.navigateBack({ delta: 1 }); },
  onBack() { wx.navigateBack({ delta: 1 }); },

  // 这一页是主人自己的编辑台，转发出去对方只会看到一张空表单
  onShareAppMessage() {
    return { title: '认识一下我家宝贝', path: '/pages/home/home?from=share', imageUrl: '' };
  },
});
