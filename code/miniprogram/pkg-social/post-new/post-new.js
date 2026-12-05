// 发帖 · 真实照片公开动态（执行端 A）。
// 🔒 红线：① 发布前必须勾选「同意公开」(不勾不能发)；② 发帖不给任何奖励/次数/积分；
//   ③ 真实照片走 media/upload(post_image → 公开+送审)，后端默认隐藏(pending)，过审后才进广场；
//   ④ 文本后端同步过审，不过直接被拒（本页把后端提示原样温柔展示）。
const { request } = require('../../utils/request');
const api = require('../../utils/api');
const store = require('../../utils/store');
const { track } = require('../../utils/track');
// 上传前压图【全 App 唯一入口】：必须压到云调用扛得住的 base64 大小，否则 -606001 传不上去（见该文件抬头血泪坑）
const { compressForUpload, isRemoteUrl } = require('../../utils/img-upload');
const imgCheck = require('../../utils/img-check'); // 图片内容安全闸：违规当场提示用户、不让发出去（微信审核 3.2）
const { SOCIAL_UI_ENABLED } = require('../../utils/build-flags');

const DEFAULT_AVATAR = '/assets/mimi-avatar.png';
const TAG_OPTIONS = ['日常', '遛狗', '晒太阳', '干饭', '新朋友', '求助', '睡姿', '出门玩'];

// 双版本自动分流（与 pages/social 同口径）：develop/trial 全功能可发「公开」；
// release 默认锁「仅自己」（不闪公开选项），待 /api/config 确认后端 SOCIAL_LAUNCHED 已翻开才放出。
let _env = 'release';
try { const _acc = wx.getAccountInfoSync && wx.getAccountInfoSync(); _env = (_acc && _acc.miniProgram && _acc.miniProgram.envVersion) || 'release'; } catch (e) {}
const SOCIAL_OPEN_DEFAULT = SOCIAL_UI_ENABLED && _env !== 'release';
// /api/config socialLaunched 的本地影子（写法照 utils/circle.js 的 mm_invite_only）：
//   config 拉失败时不能就此静默把「公开」锁死——上次后端确认过已开放，就先按已开放放出选项，
//   真正发的时候后端仍是最终闸门（被降级会走 downgraded 分支温柔说明）。从没存过 → 维持仅自己。
const SOCIAL_LAUNCHED_KEY = 'mm_social_launched';

function fmtToday() { const d = new Date(); const p = (n) => (n < 10 ? '0' + n : '' + n); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

// 从 media/upload 回包稳妥取「私域 COS key」用于落库。
//   优先 r.key（后端约定：私图 key=COS 对象键 pets/<petId>/private/...）；
//   兜底：万一后端只回了展示用代理地址 r.url（=<域名>/api/media/upload?p=<COS key>&e=&s=）而没回 key，
//   就从 p= 参数里把真实 key 抠回来——否则 /api/logs 落库时按 pets/<petId>/ 前缀校验会把代理地址当非法引用丢掉，
//   照片没了、若又没打字就成「空日记」被后端拒收，整条记录存不上（=「发布成功却看不到」的根因）。
function pickDiaryKey(r) {
  if (!r) return '';
  if (r.key) return r.key;                          // 正常路径：后端回的纯 COS key
  const u = String(r.url || '');
  const m = /[?&]p=([^&]+)/.exec(u);                // 私图代理展示地址 → 从 p= 抠回真实 COS key
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
  if (/^https?:\/\//i.test(u)) {                    // 公网直链(公开图) → 取路径当 key(后端 toKey 同款归一)
    try { return new URL(u).pathname.replace(/^\/+/, ''); } catch (e) { return ''; }
  }
  return /^pets\//.test(u) ? u : '';                // 已是 pets/ key 原样;其它一律空串——宁可让上层如实报错,
                                                     // 也绝不落一个注定被后端前缀校验丢掉的值(那会静默丢图变纯文字)
}

// 压图已统一收口到 utils/img-upload.js 的 compressForUpload（实测 base64 长度、不达标自动降档）。
//   ⚠️ 别再在本文件写「只按尺寸缩」的压缩：1280px 照片 base64 仍有 300–600KB，会 -606001 传不上去。

Page({
  data: {
    safeTop: 20,
    capsuleReserve: 96,
    noPet: false,
    petId: '',
    petName: '宝贝',
    petAvatar: DEFAULT_AVATAR,
    pets: [],
    photos: [],          // 本地临时路径
    title: '',
    text: '',
    textEditing: false, // 点一次正文假框 → 原地变成输入框(照 boarding「特别叮嘱」写法，点开后不再收起)
    tagOptions: TAG_OPTIONS,
    tags: [],
    // 话题 chip 的渲染数组：每个 chip 自带 on 选中态（照 boarding/create 的可点写法）。
    //   ⚠️ 别在 wxml 用 {{tags.indexOf(item)>=0 ? 'on':''}} 判选中——这种"外部数组 indexOf"表达式在 wx:for
    //   里不随 tags 变化重渲染：setData({tags}) 后 chip 的 .on 加不上（点了标签不变紫·模拟器+真机都复现，
    //   diag 实测坐实）。改成 chip 自带 on 属性、每次 tags/tagOptions 变就重建 tagChips。
    tagChips: TAG_OPTIONS.map(function (t) { return { t: t, on: false }; }),
    // §6.2 统一发布：可见范围。'private'=仅自己·私密日记(→/api/logs) / 'public'=公开·发到广场(→/api/posts)。
    // 默认「仅自己」= 合规红线（主动才公开）；从广场 FAB 进入预选「公开」。
    visibility: 'private',
    socialOpen: SOCIAL_OPEN_DEFAULT, // false=社交未开放→藏「公开」选项、强制仅自己（正式版待 /api/config 确认再放出）
    agreedPublic: false,
    submitting: false,
    canSubmit: false,
    // 公开发布成功后的「分享给朋友」成功页（审核中也可先分享会动主页）
    published: false,
    publishedReviewing: false,
    //   只有你（私密日记 /api/logs）/ 家人（默认 · 主人和一起养的人能看、能心心留言）/ 所有人（公开，要勾同意）。
    //   家人自己写（role=family）只有「家人」一档、没有「放在最上面」——对路人公开、置顶是主人的事（后台也只收家人档）。
    homeMode: false,
    familyRole: false,
    vis3: 'family',
    whose: [],     // 首页 F1：「这条是谁的」[{id,name,avatar,role,on}]（自己的 + 一起养的；两只以上才摆）
    whoseNote: '', // 那一排下面一句（选了一起养的只能发给家人 / 「只有你」记在哪一只名下）
    pinTop: false,
  },

  onLoad(options) {
    let top = 20, capsuleReserve = 96;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
      // 顶栏「发布」按钮给右上角微信胶囊让位：预留 胶囊左沿→屏右 的宽度，否则被胶囊压住
      const cap = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (cap && cap.left) capsuleReserve = (i.windowWidth || 375) - cap.left + 8;
    } catch (e) {}
    // 可见范围：入口带 visibility=public（广场 FAB）→ 预选公开；否则默认「仅自己」(tabBar「+」/记录)。
    // 社交未开放（正式版默认）→ 无论入口带什么都强制「仅自己」；待 /api/config 确认已开放再放出。
    this._wantPublic = !!(options && options.visibility === 'public');
    const visibility = (this._wantPublic && SOCIAL_OPEN_DEFAULT) ? 'public' : 'private';
    // 乐观：先用本地缓存的「我的宠物」秒显，再拉 /api/me 校正 + 拿多宠物列表
    const my = (store.getMyPet && store.getMyPet()) || {};
    const patch = { safeTop: top, capsuleReserve: capsuleReserve, visibility };
    // 首帧就带上身份：petId 兜底走「切宠记忆 → 我的宠物」，别只认 my.id——
    //   只认 my.id 时 getMyPet() 偶尔读空就整帧没身份，后续更易被 pet-switcher 的网络抖动接管。
    const localId = store.getActivePetId() || (my && my.id) || '';
    if (localId) {
      patch.petId = localId;
      patch.petName = my.name || '宝贝';
      patch.petAvatar = my.avatar || my.imageUrl || DEFAULT_AVATAR;
    }
    // 一次性同意（小红书式）：之前同意过《社区公约》→ 同意条默认勾好、直接发；没同意过 → 公开时勾一下即可。
    patch.agreedPublic = !!wx.getStorageSync('mm_agreed_community');
    // 首页「写一条」（E7 D①）：这条记给首页上那只（不出切换宠物，也不出话题）；家人写的是别人家的 TA。
    if (options && options.from === 'home' && options.petId) {
      patch.homeMode = true;
      patch.petId = String(options.petId);
      patch.familyRole = options.role === 'family';
      patch.vis3 = 'family';
      if (options.name) { try { patch.petName = decodeURIComponent(options.name); } catch (e) { patch.petName = String(options.name); } }
      // 三档里「只有你」走私密日记、「所有人」走公开；visibility 跟着 vis3 走（见 onPickVis3），默认「家人」时它不参与。
      patch.visibility = 'family';
    }
    this.setData(patch);
    if (patch.homeMode) this._loadWhose(patch.petId);
    // 正式版：问后端社交是否已开放。已开放 → 放出「公开」选项；明确未开放 → 维持仅自己；
    // 拉不到 → 回读本地影子（上次确认过开放才放出，从没确认过仍维持仅自己）。
    if (SOCIAL_UI_ENABLED && !SOCIAL_OPEN_DEFAULT) this.checkSocialLaunched();
    // 多宠物切换与「当前身份」由统一组件 <pet-switcher> 负责（§6.4）：它加载/切换后 bind:change → onPetChange。
  },

  // 后端 SOCIAL_LAUNCHED 已翻开 → 放出「公开」；入口本想预选公开且用户还没手动切过 → 帮忙切回公开。
  checkSocialLaunched() {
    request('/api/config').then((c) => {
      const on = !!(c && c.socialLaunched);
      try { wx.setStorageSync(SOCIAL_LAUNCHED_KEY, on); } catch (e) {}
      if (on) this._applySocialOpen();
    }).catch(() => {
      // 🔴 这里以前是空 catch：网络抖一下就等于「社交没开」，从广场点进来的人闷声被存成私密。
      //   改成回读影子缓存（见文件抬头 SOCIAL_LAUNCHED_KEY）。没存过影子仍维持仅自己。
      let shadow = false;
      try { shadow = wx.getStorageSync(SOCIAL_LAUNCHED_KEY) === true; } catch (e) {}
      if (shadow) this._applySocialOpen();
    });
  },
  _applySocialOpen() {
    if (this.data.socialOpen) return;
    const patch = { socialOpen: true };
    if (this._wantPublic && !this._visTouched && this.data.visibility !== 'public') patch.visibility = 'public';
    this.setData(patch, () => this.refreshCanSubmit());
  },

  onPickVis(e) {
    const v = e.currentTarget.dataset.v === 'public' ? 'public' : 'private';
    // 社交未开放：公开选项本已隐藏，这里再兜一层（防旧缓存/异常路径）。
    if (v === 'public' && !this.data.socialOpen) { wx.showToast({ title: '先帮你悄悄存下来，稍后再试试公开', icon: 'none' }); return; }
    this._visTouched = true; // 用户手动切过 → /api/config 回来后不再帮忙改选
    if (v === this.data.visibility) return;
    this.setData({ visibility: v }, () => this.refreshCanSubmit());
  },

  // 首页「写一条」三档（E7 D①）：只有你 / 家人 / 所有人。家人自己写时不出这一排（只有家人档）。
  //   「所有人」照旧受社交开没开放管着（socialOpen=false 时不摆这一档，见 wxml）。
  onPickVis3(e) {
    if (this.data.familyRole) return;
    const v = e.currentTarget.dataset.v;
    if (['private', 'family', 'public'].indexOf(v) < 0 || v === this.data.vis3) return;
    if (v === 'public' && !this.data.socialOpen) return;
    // visibility 是老逻辑认的那个字段：只有你＝private（私密日记）、所有人＝public（公开要勾同意）、家人＝family。
    // 「放在最上面」只给帖子：只有你（私密日记）不能置顶，切过去就把它关掉。
    this.setData({ vis3: v, visibility: v, pinTop: v === 'private' ? false : this.data.pinTop }, () => { this.refreshCanSubmit(); if (this.data.whose.length > 1) this._applyWhose(); });
  },

  // ── 这条是谁的（首页 F1 · 2026-10-12）────────────────────────────────────────────────
  //   列表＝我自己的宝贝 + 我一起养的别人家那几只，刚才在看的那只排第一、默认选中。两只以上才摆。
  //   排第一的选中那只＝这条的主人（petId：传图路径、TA 回的一句、置顶都按它），其余进 alsoPetIds（后台 also_pet_ids）。
  _loadWhose(curId) {
    Promise.all([api.getMe().catch(() => null), api.myCoRaisedPets().catch(() => [])]).then(([me, mems]) => {
      const own = ((me && me.pets) || (me && me.pet ? [me.pet] : [])).filter((p) => p && p.id)
        .map((p) => ({ id: p.id, name: p.name || '宝贝', avatar: p.imageUrl || p.avatar || DEFAULT_AVATAR, role: 'owner' }));
      const ids = (mems || []).map((m) => m && m.petId).filter(Boolean).filter((id) => !own.some((p) => p.id === id));
      return Promise.all(ids.map((pid) => api.familyForPet(pid)
        .then((r) => (r && r.role === 'member' && r.pet) ? { id: r.pet.id, name: r.pet.name || '一起养的', avatar: r.pet.imageUrl || DEFAULT_AVATAR, role: 'member' } : null)
        .catch(() => null))).then((co) => own.concat(co.filter(Boolean)));
    }).then((list) => {
      if (!list || list.length < 2 || !list.some((p) => p.id === curId)) return;
      list.sort((a, b) => (a.id === curId ? -1 : (b.id === curId ? 1 : 0)));
      this.setData({ whose: list.map((p) => Object.assign(p, { on: p.id === curId })) }, () => this._applyWhose());
    }).catch(() => {});
  },
  onToggleWhose(e) {
    const id = e.currentTarget.dataset.id;
    const list = (this.data.whose || []).map((p) => (p.id === id ? Object.assign({}, p, { on: !p.on }) : p));
    if (!list.some((p) => p.on)) { wx.showToast({ title: '至少选一只', icon: 'none' }); return; }
    // 排 bug 低（2026-10-13）：后台一条最多记 4 只（1 只 + also_pet_ids 3 只，api/posts slice(0, 3)）——以前 5 只全选能点上，发出去悄悄少一只
    if (list.filter((p) => p.on).length > 4) { wx.showToast({ title: '一条最多选 4 只', icon: 'none' }); return; }
    this.setData({ whose: list }, () => this._applyWhose());
  },
  _applyWhose() {
    const sel = (this.data.whose || []).filter((p) => p.on);
    const main = sel[0];
    if (!main) return;
    // 选了一起养的别人家那只：只能发「家人」档（后台也这么收，见 api/posts/index.js）——和家人自己写同一个样子。
    const anyMember = sel.some((p) => p.role === 'member');
    const patch = { petId: main.id, petName: main.name, familyRole: anyMember };
    if (anyMember) { patch.vis3 = 'family'; patch.visibility = 'family'; patch.pinTop = false; }
    const vis = anyMember ? 'family' : this.data.vis3;
    patch.whoseNote = anyMember ? '选了一起养的宝贝，这条只给家里人看'
      : ((sel.length > 1 && vis === 'private') ? ('「只有你」的记在' + main.name + '名下') : '');
    this.setData(patch, () => this.refreshCanSubmit());
  },
  _alsoPetIds() {
    const sel = (this.data.whose || []).filter((p) => p.on);
    return sel.slice(1).map((p) => p.id);
  },
  onTogglePin() {
    if (this.data.familyRole || this.data.vis3 === 'private') return;
    this.setData({ pinTop: !this.data.pinTop });
  },

  // 一行开关（2026-08-07 改版）：整行可点，开＝公开。默认关＝只给自己，公开是需要主动打开的动作。
  //   复用 onPickVis 的全部守卫（社交没开放时不许切公开、_visTouched 记号），别在这儿重写一遍判定。
  onToggleVis() {
    const next = this.data.visibility === 'public' ? 'private' : 'public';
    this.onPickVis({ currentTarget: { dataset: { v: next } } });
  },

  // 统一切换组件回调：更新当前记给哪只宝贝（petId 驱动上传 + 落库身份）。
  onPetChange(e) {
    const d = e.detail || {};
    this.setData({
      petId: d.petId || '', petName: d.petName || '宝贝',
      petAvatar: d.petAvatar || DEFAULT_AVATAR, noPet: !!d.noPet,
    }, () => this.refreshCanSubmit());
  },

  onAddPhoto() {
    const left = 9 - this.data.photos.length;
    if (left <= 0) return;
    wx.chooseMedia({
      count: left, mediaType: ['image'], sizeType: ['compressed'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath);
        this.setData({ photos: this.data.photos.concat(paths).slice(0, 9) }, () => this.refreshCanSubmit());
      },
    });
  },
  onDelPhoto(e) {
    const i = e.currentTarget.dataset.index;
    const photos = this.data.photos.slice();
    photos.splice(i, 1);
    this.setData({ photos }, () => this.refreshCanSubmit());
  },
  onPreview(e) {
    const i = e.currentTarget.dataset.index;
    wx.previewImage({ current: this.data.photos[i], urls: this.data.photos });
  },

  // 正文改成原地编辑（照 pages/boarding「特别叮嘱」的写法：点一次假框 → 换成 <textarea>，
  //   从此常驻显示、不做失焦卸载。本页没有 backdrop-filter，且项目里 boarding/petdata/address 等页
  //   都有正常在用的 <textarea>/<input>，此前"发布页文字挪独立页"是那次真机故障单页排查的产物，
  onStartEditText() { this.setData({ textEditing: true }); },
  onTextInput(e) { this.setData({ text: e.detail.value }, () => this.refreshCanSubmit()); },

  // 重建话题 chip 数组：每个 chip 自带 on。tags/tagOptions 一变就重建 → chip 的 .on 才可靠重渲染
  //   （见 data.tagChips 注释：wx:for 里用 {{tags.indexOf(item)>=0}} 判选中不随 tags 重渲染，选中态加不上）。
  _buildTagChips(tags, tagOptions) {
    const sel = tags || this.data.tags || [];
    const opts = tagOptions || this.data.tagOptions || [];
    return opts.map((t) => ({ t: t, on: sel.indexOf(t) >= 0 }));
  },
  onToggleTag(e) {
    const t = e.currentTarget.dataset.t;
    const tags = this.data.tags.slice();
    const i = tags.indexOf(t);
    if (i >= 0) tags.splice(i, 1);
    else { if (tags.length >= 6) { wx.showToast({ title: '最多 6 个话题', icon: 'none' }); return; } tags.push(t); }
    this.setData({ tags, tagChips: this._buildTagChips(tags, this.data.tagOptions) });
  },
  // 自定义话题：走 wx.showModal 弹框输入（系统级弹框，不在页面内挂原生 <input>——
  //   页面内常驻原生输入框会在 iOS 浮层盖住上方标签、让标签点不动，本页反复踩，故一律弹框收字）。
  onAddCustomTag() {
    wx.showModal({
      title: '自己写一个话题',
      editable: true,
      placeholderText: '比如 柯基 / 拆家现场',
      confirmText: '加上',
      success: (m) => {
        if (!m.confirm) return;
        const raw = (m.content || '').trim().replace(/^#+/, '').trim();
        if (!raw) return;
        const tags = this.data.tags.slice();
        if (tags.indexOf(raw) >= 0) return;
        if (tags.length >= 6) { wx.showToast({ title: '最多 6 个话题', icon: 'none' }); return; }
        tags.push(raw);
        const tagOptions = this.data.tagOptions.slice();
        if (tagOptions.indexOf(raw) < 0) tagOptions.push(raw);
        this.setData({ tags, tagOptions, tagChips: this._buildTagChips(tags, tagOptions) });
      },
    });
  },

  onOpenPolicy() { wx.navigateTo({ url: '/pages/policy/policy' }); },

  onToggleAgree() { this.setData({ agreedPublic: !this.data.agreedPublic }); },

  refreshCanSubmit() {
    const hasContent = this.data.photos.length > 0 || this.data.text.trim().length > 0 || this.data.title.trim().length > 0;
    if (this.data.visibility === 'private') {
      // 仅自己·私密日记：只需有内容，不需任何同意勾选（不公开、不送审）。
      this.setData({ canSubmit: hasContent && !this.data.submitting });
      return;
    }
    //   不把按钮置灰(置灰了反而看不出差哪步)。同意态不进 canSubmit 判定。
    this.setData({ canSubmit: hasContent && !this.data.submitting });
  },

  onSubmit() {
    //   这段时间 submitting 已经放开、按钮又能点——手快再点一下就发出第二条一模一样的。发成功就锁住，直到离开。
    if (this.data.submitting || this._sent) return;
    const text = this.data.text.trim();
    const title = this.data.title.trim();
    const photos = this.data.photos.slice();
    if (!photos.length && !text && !title) { wx.showToast({ title: '写一句话，或加张照片', icon: 'none' }); return; }
    if (!this.data.petId) { wx.showToast({ title: '先挑一只', icon: 'none' }); return; }
    // 首页「写一条」选的是「家人」：发成帖子、只给主人和一起养的人看（不用勾公开同意，后台也不收别的档给家人）。
    if (this.data.homeMode && this.data.vis3 === 'family') {
      this._publishPost({ text, title, photos, visibility: 'family' });
      return;
    }
    // 仅自己 → 私密日记（/api/logs，不送审、不公开）。
    if (this.data.visibility === 'private') {
      // 从广场点「发布」进来的人，心里想的是"发给大家看"。这会儿公开去处还没准备好 →
      if (this._wantPublic && !this.data.socialOpen) { return this.confirmSaveAsPrivate({ text, title, photos }); }
      return this.savePrivate({ text, title, photos });
    }

    //   该系统弹窗在部分 iOS 真机上不显示/不回调，会让「公开」永远发不出去(私密不弹窗故能发)。
    //   没勾 → 温柔提示点一下就能发；勾了 → 记住(下次默认勾好)、直接发。红线守住＝显式同意仍在。
    if (!this.data.agreedPublic) {
      wx.showToast({ title: '勾一下「同意《社区公约》」就能发～', icon: 'none' });
      return;
    }
    try { wx.setStorageSync('mm_agreed_community', 1); } catch (e) {} // 记住已同意 → 下次公开默认勾好、不再问
    if (this.data.homeMode) { this._publishPost({ text, title, photos, visibility: 'public' }); return; }
    this._publishPublic({ text, title, photos });
  },

  // 首页「写一条」发帖（家人 / 所有人两档共用）：传图 → 内容安全 → 建帖 →（勾了就）放在最上面 → 回首页。
  //   回首页后首页 onShow 会按后台刷新日常流，刚发的这条就在最上面。
  //   ⚠️ 照片走 post_image（和公开帖同一条路、同样送审）：家人档的图也要过内容安全，后台给家人看的也只给过审的。
  _publishPost({ text, title, photos, visibility }) {
    this.setData({ submitting: true, canSubmit: false });
    wx.showLoading({ title: photos.length ? '上传中…' : '发出去…', mask: true });
    const pub = visibility === 'public';
    this.uploadPhotos(photos).then((urls) => {
      if (photos.length && !urls.length) throw new Error(this._lastUploadErr ? ('照片没能上传：' + this._lastUploadErr) : '照片上传失败，换张试试');
      this._pubDrop = photos.length - urls.length;
      return imgCheck.gate(this._pendingChecks).then((ok) => {
        if (!ok) { try { track('photo_blocked', { petId: this.data.petId, stage: 'post_' + visibility }); } catch (e) {} return null; }
        return api.publishPost({
          petId: this.data.petId, alsoPetIds: this._alsoPetIds(), title, images: urls, text, tags: [], visibility,
          agreePublic: pub, agreeSensitive: pub,
        });
      });
    }).then((r) => {
      if (r === null) { wx.hideLoading(); this.setData({ submitting: false }, () => this.refreshCanSubmit()); return null; }
      const id = r && r.post && r.post.id;
      track('post_publish', { petId: this.data.petId, images: photos.length, hasText: !!text, visibility, from: 'home', family: this.data.familyRole });
      if (!(this.data.pinTop && id && !this.data.familyRole)) return r;
      // 放在最上面：满 3 条后台回 409 pin_full —— 帖子已经发出去了，只是没置顶上，说一句就行。
      return api.setPostPinned(id, true).then(() => r).catch((e) => {
        this._pinFull = !!(e && (e.code === 'pin_full' || e.status === 409));
        return r;
      });
    }).then((r) => {
      if (!r) return;
      wx.hideLoading();
      this._sent = true;
      this.setData({ submitting: false });
      let msg = pub && r.post && r.post.status === 'reviewing' ? '发出去了，照片审核过了大家就能看到' : '发出去了';
      if (pub && r.post && r.post.downgraded) msg = '先帮你悄悄存下来，稍后再试试公开';
      if (this._pinFull) msg = '发出去了 · 最上面已经放满 3 条，这条没放上去';
      else if (this._pubDrop > 0) msg = '发出去了，但有 ' + this._pubDrop + ' 张照片没传上';
      wx.showToast({ title: msg, icon: 'none', duration: 1800 });
      setTimeout(() => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }), 900);
    }).catch((err) => {
      wx.hideLoading();
      const msg = (err && err.message) ? err.message : '没发出去，稍后再试';
      this.setData({ submitting: false }, () => this.refreshCanSubmit());
      wx.showModal({ title: '没发出去', content: msg, showCancel: false, confirmText: '知道了' });
    });
  },

  //   ⚠️ 文案纪律：只说这一版真有的事，别预告「广场很快开放」（没申报社交类目却预告社区功能=对外宣传未申报服务，
  //   同 wxml 里那条注释）；也别提任何开关/后端字样。
  //   ⚠️ 本页历史上踩过「wx.showModal 在部分 iOS 真机不显示/不回调」——那次是把它当成【发布必经的关卡】
  //   （不回调＝永远发不出去）。这里只在"从广场来、又只能私存"这条支路上用，且 fail 兜底照常存，
  //   不挡住任何正常发布路径；submitting 也不提前置真，万一弹窗没露面，再点一次「发布」即可。
  confirmSaveAsPrivate(payload) {
    const name = this.data.petName || '宝贝';
    const go = () => { this._savedForSelfOnly = true; this.savePrivate(payload); };
    wx.showModal({
      title: '这条先存给你自己',
      content: '会悄悄存进 ' + name + ' 的记录，只有你翻得到。想给朋友看的时候，随时能在记录里改。',
      confirmText: '存起来', cancelText: '再想想',
      success: (r) => { if (r.confirm) go(); },
      fail: () => go(),
    });
  },

  _publishPublic({ text, title, photos }) {
    this.setData({ submitting: true, canSubmit: false });
    wx.showLoading({ title: photos.length ? '上传中…' : '发布中…', mask: true });

    this.uploadPhotos(photos).then((urls) => {
      if (photos.length && !urls.length) throw new Error(this._lastUploadErr ? ('照片没能上传：' + this._lastUploadErr) : '照片上传失败，换张试试');
      // 部分没传上也要如实说(照私密路径同款,别只在全挂时才报) —— "我明明传了图"之谜的另一半土壤
      this._pubDrop = photos.length - urls.length;
      if (this._pubDrop > 0) { try { track('post_photo_upload_fail', { petId: this.data.petId, n: this._pubDrop, err: String(this._lastUploadErr || '').slice(0, 80) }); } catch (e) {} }
      // 内容安全闸（微信审核 3.2 整改）：这一批图任一命中违规 → 提示用户，整条动态都不发。
      return imgCheck.gate(this._pendingChecks).then((ok) => {
        if (!ok) { try { track('photo_blocked', { petId: this.data.petId, stage: 'post_public' }); } catch (e) {} return null; }
        return api.publishPost({
          petId: this.data.petId, title, images: urls, text, tags: this.data.tags,
          agreePublic: true, agreeSensitive: true, // 合规双同意：由「同意《社区公约》」一次性确认统一置真(含图必须双真)
        });
      });
    }).then((r) => {
      // 被内容安全闸拦下（用户已看到提示）：把按钮恢复可点，让 TA 换张图重发。
      //   ⚠️ 判 === null（闸门的哨兵值）而不是 !r：发帖接口真返回空时得走下面的正常报错路径，别一起吞了。
      if (r === null) { this.setData({ submitting: false }, () => this.refreshCanSubmit()); return; }
      wx.hideLoading();
      this._sent = true;
      this.setData({ submitting: false });
      track('post_publish', { petId: this.data.petId, images: photos.length, hasText: !!text });
      // 服务端闸门兜底：社交未开放被降级成「仅自己可见」→ 温柔说明后返回，不走「已发布到广场」成功页。
      if (r && r.post && r.post.downgraded) {
        wx.showToast({ title: '先帮你悄悄存下来，稍后再试试公开', icon: 'none', duration: 2500 });
        setTimeout(() => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }), 2500);
        return;
      }
      if (this._pubDrop > 0) wx.showToast({ title: '发出去了，但有 ' + this._pubDrop + ' 张照片没传上', icon: 'none', duration: 2200 });
      const reviewing = r && r.post && r.post.status === 'reviewing';
      // 成功页(替代原来的纯提示弹窗)：刚发完=最想炫耀的一刻，给「分享给朋友」主按钮。
      // 审核中(照片待审)也能立刻分享——分享的是不需过审的「会动主页」深链，永远有内容可看。
      this.setData({ published: true, publishedReviewing: reviewing });
    }).catch((err) => {
      wx.hideLoading();
      const msg = (err && err.message) ? err.message : '发布失败，稍后再试';
      this.setData({ submitting: false }, () => this.refreshCanSubmit());
      wx.showModal({ title: '发布未成功', content: msg, showCancel: false, confirmText: '知道了' });
    });
  },

  // 逐张走 media/upload(assetType=post_image)，拿公开 http url；失败的丢弃。
  //   同时把每张的 checkId 攒进 this._pendingChecks —— 发布前统一等内容安全判定（见 _publishPublic）。
  uploadPhotos(paths) {
    const petId = this.data.petId;
    this._pendingChecks = [];
    if (!paths.length || !petId) return Promise.resolve([]);
    this._lastUploadErr = '';
    return Promise.all(paths.map((p) => new Promise((resolve) => {
      if (isRemoteUrl(p)) return resolve(p); // 已经是网址=之前传过的，直接用（⚠️ 工具里的 http://tmp 是本地文件，不算网址）
      // 压到云调用扛得住的大小（实测 base64 长度、不达标自动降档）——只按尺寸缩会 -606001 传不上去
      compressForUpload(p).then((c) => {
        if (!c.dataUrl) { this._lastUploadErr = '照片处理失败'; return resolve(''); }
        api.uploadPostImage(petId, c.dataUrl)
          .then((r) => { if (r && r.checkId) this._pendingChecks.push(r.checkId); resolve(r && r.url ? r.url : ''); })
          .catch((e) => { this._lastUploadErr = (e && e.message) || ''; resolve(''); });
      }).catch(() => { this._lastUploadErr = '照片处理失败'; resolve(''); }); // 压缩挂了也要落地，别让整个发布卡死
    }))).then((urls) => urls.filter((u) => /^https?:\/\//i.test(u))); // 只认真正的远端地址,本地临时路径一律不算「传上了」
  },

  // ── 仅自己·私密日记（→ /api/logs，diary_photo，不公开）────────────────────────
  //   ⚠️ 2026-08-04 起「不送审」这条不成立了：照片同样过微信内容安全（审核指引要求任意发布场景都生效）。
  // 复用日记页 store.mm_logs 机制：本地立即可见 + 后端异步落库为权威（与 pages/log 同源）。
  savePrivate({ text, title, photos }) {
    const petId = this.data.petId;
    if (!petId) { wx.showToast({ title: '先挑一只', icon: 'none' }); return; }
    this.setData({ submitting: true, canSubmit: false });
    wx.showLoading({ title: photos.length ? '保存中…' : '记录中…', mask: true });
    // 标题并入正文（日记无独立标题字段）：有标题则「标题\n正文」。
    const body = title ? (text ? (title + '\n' + text) : title) : text;
    const date = fmtToday();
    this.uploadDiaryPhotos(photos).then((keys) => {
      if (photos.length && !keys.length) {
        throw new Error(this._lastDiaryErr ? ('照片没能传上去：' + this._lastDiaryErr) : '照片没能传上去，检查一下网络再试一次');
      }
      this._partialDrop = photos.length - keys.length; // 部分没传上 → 存完提示，不瞒着
      // 内容安全闸（微信审核 3.2 整改）：私密日记照片以前完全不检——审核指引要求「任意发布场景」都生效，
      //   这里也补上。命中违规 → 提示用户、这条不存（本地也没 addLog，干净退出）。
      return imgCheck.gate(this._pendingChecks).then((ok) => {
        if (!ok) { try { track('photo_blocked', { petId: petId, stage: 'diary' }); } catch (e) {} return null; }
        return this._saveDiaryEntry({ petId, date, body, keys });
      });
    }).then((saved) => {
      // 被内容安全闸拦下（用户已看到提示）：恢复按钮，让 TA 换张图再记。
      if (saved === null) { this.setData({ submitting: false }, () => this.refreshCanSubmit()); return; }
      return this._afterDiarySaved({ petId, photos });
    }).catch((err) => {
      wx.hideLoading();
      const msg = (err && err.message) ? err.message : '保存失败，稍后再试';
      this.setData({ submitting: false }, () => this.refreshCanSubmit());
      wx.showModal({ title: '没能保存', content: msg, showCancel: false, confirmText: '知道了' });
    });
  },
  // 过审后才真正落地的那一段（本地 store + 后端 /api/logs）。抽出来是为了让上面的内容安全闸挡得干净。
  _saveDiaryEntry({ petId, date, body, keys }) {
    const clientId = 'l_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const entry = { id: clientId, petId, date, createdAt: new Date().toISOString(), type: 'other', text: body, photos: keys, tags: this.data.tags.slice(), source: 'manual', synced: false };
    try { store.addLog(petId, entry); } catch (e) {}
    return request('/api/logs', { method: 'POST', data: { petId, date, type: 'other', text: body, photos: keys, source: 'manual' } })
      .then((r) => { if (r && r.log) { try { store.updateLog(petId, clientId, Object.assign({}, r.log, { tags: entry.tags, synced: true })); } catch (e) {} } })
      .then(() => true);
    // ⚠️ 不再吞掉后端落库失败：吞掉会让用户看到假的「记下了」、而时间轴只读后端 → 这条永远不出现
    //   （正是「发布成功却看不到」的根因）。存不上就交给外层 catch 如实报错；本地已 addLog，
    //   联网后 my-timeline 的 resyncPendingLogs 仍会补同步，不会真丢。
  },
  // 存好之后的收场（提示 + 带去时间线）。
  _afterDiarySaved({ petId, photos }) {
    wx.hideLoading();
    this._sent = true;
    this.setData({ submitting: false });
    track('log_write', { petId, from: 'compose', images: photos.length });
    if (this._partialDrop > 0) wx.showToast({ title: '记下了，但有 ' + this._partialDrop + ' 张照片没传上', icon: 'none', duration: 2200 });
    else if (this._savedForSelfOnly) wx.showToast({ title: '存好了，只有你能翻到', icon: 'none', duration: 2000 });
    else wx.showToast({ title: '记下了', icon: 'success' });
    // 首页「写一条」进来的：回首页就好（日常流就在首页面板里，首页 onShow 会刷新，这条排在最前）。
    if (this.data.homeMode) {
      setTimeout(() => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }), 700);
      return;
    }
    // 发完直接带去「TA 的日常」时间线看到这条(addr ⑤：发了要能一眼看到，不用满世界找)。
    const petName = this.data.petName || '';
    setTimeout(() => wx.redirectTo({
      url: '/pages/pet-daily/pet-daily?petId=' + encodeURIComponent(petId) + '&name=' + encodeURIComponent(petName) + '&mine=1',
      fail: () => wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }),
    }), 700);
  },
  // 逐张走 media/upload(assetType=diary_photo)：私域，返回 COS key（非公网直链）。
  //   ⚠️ 2026-08-04 起私域图**也送**微信内容安全（此前不送）：checkId 攒进 _pendingChecks，存之前统一等判定。
  //   失败的记下真实原因(_lastDiaryErr)+埋点——绝不静默吞(照片消失之谜的解药)。
  uploadDiaryPhotos(paths) {
    const petId = this.data.petId;
    this._pendingChecks = [];
    if (!paths.length || !petId) return Promise.resolve([]);
    this._lastDiaryErr = '';
    return Promise.all(paths.map((p) => new Promise((resolve) => {
      if (isRemoteUrl(p)) return resolve(p); // 同上：工具里的本地临时路径也长得像网址，别误当"已传过"
      // 同公开路径：压到云调用扛得住的大小（实测 base64、自动降档），否则 -606001 根本传不上去
      compressForUpload(p).then((c) => {
        if (!c.dataUrl) { this._lastDiaryErr = '照片处理失败'; return resolve(''); }
        request('/api/media/upload', { method: 'POST', data: { petId, dataUrl: c.dataUrl, assetType: 'diary_photo' } })
          .then((r) => { if (r && r.checkId) this._pendingChecks.push(r.checkId); resolve(pickDiaryKey(r)); })
          .catch((e) => {
            this._lastDiaryErr = (e && e.message) || '上传失败';
            try { track('diary_photo_upload_fail', { petId, err: String(this._lastDiaryErr).slice(0, 80), size: c.b64len }); } catch (e2) {}
            resolve('');
          });
      }).catch(() => { this._lastDiaryErr = '照片处理失败'; resolve(''); }); // 压缩挂了也要落地，别让整个保存卡死
    }))).then((urls) => urls.filter(Boolean));
  },

  onGoCreate() { wx.reLaunch({ url: '/pages/create/create' }); },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/feed/feed' }) }); },

  // 发布成功页「完成」：关掉成功页，返回上一页（广场/主页）。
  onDoneClose() { this.setData({ published: false }); wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/feed/feed' }) }); },

  // 发布成功页「分享给朋友」：分享该宝贝的会动主页(不需过审、永远可看)，把发布高意向一刻转成传播。
  //   缩略图必须显式给宠物头像——否则微信兜底截「当前页」= 发布成功弹窗，分享出去是弹窗截图不是宝贝
  _shareImg() {
    const u = this.data.petAvatar || '';
    return (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) ? u : '';
  },
  onShareAppMessage() {
    const id = this.data.petId;
    const name = this.data.petName || '我家宝贝';
    const imageUrl = this._shareImg();
    track('share_to_chat', { source: 'publish' });
    if (id) return { title: name + ' 有新动态啦，来看看 TA 的日常～', path: '/pages/visitor/visitor?petId=' + id + '&from=publish', imageUrl };
    return { title: '在 宠小传 给宝贝做了张专属主页，你也来～', path: '/pages/home/home?from=share', imageUrl };
  },
});
