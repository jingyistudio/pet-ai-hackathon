// 生成宠物主页 sc-create · 表单 + 照片选择
// 生成调用走 /api/genai/image（收口 request.js）；供应商在后端适配层切换（CLAUDE.md line 27 国产优先）。
const { request } = require('../../utils/request');
const { backOrHome } = require('../../utils/home-nav');
const { track } = require('../../utils/track');
const config = require('../../utils/config');
const store = require('../../utils/store');
const imgCheck = require('../../utils/img-check');
// 压图走全 App 唯一入口 utils/img-upload.js（2026-08-07 收口）。
//   本页原先自带一份弱化版（单档 384px + 最多两次降档），和唯一入口那份早已分叉：
//   那份是 1000/820/680/560/440/360 六档【逐档实测 base64 长度】，而且带 isRemoteUrl()——
//   开发者工具里本地文件路径长得像网址（http://tmp/xxx.jpg），只用 /^https?:\/\// 判「是不是远端」
//   会直接跳过压缩（真机不复现，只在工具里炸）。别再在页面里养第二份压缩逻辑。
const imgUpload = require('../../utils/img-upload');

// 草稿（2026-09-07 · 漏斗 create→generating 掉 47.6% 的应对）：
//   本页原是主链路上【唯一】零本地暂存的页面——用户选完照片、填了名字，翻相册翻到一半退出小程序，
//   回来落在首页从头再来，照片和名字全丢。现在选完照片 / 名字失焦 / 切物种 / 页面隐藏时把草稿写进本机缓存，
//   24 小时内再进本页自动带回，并在页面上明明白白告诉他「上次那张还在」（不是一闪而过的 toast）。
//   🔴 存的是压后小图的 base64（dataUrl，<~90KB），**绝不存 tempFilePath**——临时文件在小程序被杀后就失效，存了等于没存。
//   🔴 内容安全送检结论（_photoCheck 里的 Promise）存不进缓存，恢复回来是空的 → 点生成前必须**重新送检**
//      （见 _ensurePrechecks），跳过 = 埋一个「照片没进内容安全检测」的审核驳回（2026-08-04 审核 3.2 驳回的正是这条）。
//   草稿在 candidate 页 _finishAndGo（这一只建完）时清掉，不在跳 generating 时清：生成中把小程序杀掉的人回来还能一键重试。
const DRAFT_KEY = 'mm_create_draft';
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

// §6.3 去 emoji：物种按钮改纯文字（干净排版），不再用 🐱🐶 当图标。
// ⚠️ 这是 utils/field-chips.js SPECIES_CHIPS 的**第二份副本**（建档页用，那边是档案表单用）。
//   2026-08-21 两边一起从 6 项扩到 11 项，改一边必须改另一边——两份分叉过一次。
const SPECIES = [
  { sp: 'cat', label: '猫' }, { sp: 'dog', label: '狗' }, { sp: 'rabbit', label: '兔' },
  { sp: 'hamster', label: '仓鼠' }, { sp: 'guineapig', label: '豚鼠' }, { sp: 'chinchilla', label: '龙猫' },
  { sp: 'bird', label: '鸟' }, { sp: 'turtle', label: '龟' }, { sp: 'reptile', label: '蜥蜴 / 蛇' },
  { sp: 'fish', label: '鱼' }, { sp: 'other', label: '还没有你家的' },
];

// 物种软提示用：把豆包返回的 subject(自由文本，如「橘猫」「柯基」)归一到所选物种之一；认不出则空(→不提示，放行)。
const SP_LABEL = { cat: '猫', dog: '狗', rabbit: '兔子', hamster: '仓鼠', guineapig: '豚鼠', chinchilla: '龙猫', bird: '鸟', turtle: '龟', reptile: '蜥蜴 / 蛇', fish: '鱼' };
const SPECIES_SET = SPECIES.reduce((m, it) => { m[it.sp] = 1; return m; }, {});
// 🔴 判定顺序很要紧，别按"常见程度"重排（2026-08-21 实测踩过三个）：
//   ① 「龙猫」含"猫"字但它是啮齿类 → 必须排在猫前面，否则被判成猫
//   ② 「孔雀鱼」含"雀"字 → 鱼必须排在鸟前面，且鸟不许用光秃秃的"雀"做关键词
//   ③ 「球蟒」不含"蛇"字 → 蟒/蚺这些要单独列，别以为一个"蛇"能盖住
//   通则：**先认最具体的词，再认宽泛的**；宽泛的"鼠"放最后兜底。
function detectSpecies(subject) {
  const s = String(subject || '').toLowerCase();
  if (!s || s === 'unknown') return '';
  if (/龙猫|chinchilla/.test(s)) return 'chinchilla';
  if (/豚鼠|荷兰猪|guinea/.test(s)) return 'guineapig';
  if (/仓鼠|金丝熊|hamster/.test(s)) return 'hamster';
  if (/龟|turtle|tortoise/.test(s)) return 'turtle';
  if (/蛇|蟒|蚺|蜥蜴|守宫|壁虎|变色龙|石龙子|鬃狮|snake|python|lizard|gecko/.test(s)) return 'reptile';
  if (/鱼|虾|fish|shrimp/.test(s)) return 'fish';
  if (/鹦鹉|鸟|文鸟|金丝雀|bird|parrot/.test(s)) return 'bird';
  if (/兔|rabbit/.test(s)) return 'rabbit';
  if (/猫|cat|布偶|英短|美短|暹罗|狸花|加菲|折耳|缅因|橘/.test(s)) return 'cat';
  if (/狗|犬|dog|柯基|泰迪|金毛|博美|哈士奇|萨摩耶|柴|拉布拉多|贵宾|边牧|比熊|阿拉斯加|德牧|斗牛|雪纳瑞|约克夏|可卡|马尔济斯|蝴蝶犬|腊肠|喜乐蒂|古牧/.test(s)) return 'dog';
  if (/鼠/.test(s)) return 'hamster';
  return '';
}


Page({
  data: {
    safeTop: 20,
    // 正面照=大 hero（页面里单独渲染）。侧面/特写的折叠区已撤（2026-07-26，见 wxml 注释）：
    //   出图只用 photos.front，多传两张对结果零影响。side/closeup 两个键留着（onPick/onClear 通用、
    //   track 也还在报 hasSide/hasCloseup），恒为空，等哪天出图真的用上再把入口加回来。
    photos: { front: '', side: '', closeup: '' },
    name: '',
    species: 'cat',
    speciesList: SPECIES,
    speciesTouched: false,    // §6.2：用户是否手动改过物种（改过则不自动覆盖）
    speciesAuto: false,       // §6.2：当前物种是否来自自动识别
    detectedLabel: '',        // §6.2：识别到的物种中文名（提示用）
    recognizing: false,       // §6.4：上传后「正在认识 TA…」
    customSpecies: '',
    canGen: false,
    agreePrivacy: false,
    consentFlash: false, // 被拦时高亮一下勾选块（只做可发现性，不改合规行为） // M0 §1.5-7：上传前须单独勾选「同意所含影像传第三方（火山）生成」
    isRegen: false,
    //   「唤醒＋诞生」在中文里是一条完整的复活语义链，把用户送进"给去世宠物做 AI 陪伴"的误读
    pageTitle: '做一张 TA 的主页',
    stepText: '第 1 步 · 上传 TA 的照片',
    subText: '传一张正面照，一分钟左右就能拿到一张能发给朋友的专属主页',
    heroTitle: '正面照 · 必填',
    heroHint: '脸和身体拍完整，光线自然、背景干净，TA 会更像本人',
    ctaText: '开始做 TA 的主页',
    ctaHint: '点一下，稍等一会儿就能看到成品',
    ctaMiss: '还差：上传一张正面照', // §3-53 灰按钮已禁点：hint 动态说还差什么（缺照片优先）
    regenName: '',
    regenMeta: '',
    regenAvatar: '',
    resumed: false,       // 本次进页带回了上次的草稿 → 页面顶部显示一条「上次那张还在」提示（用户点「重新来」或换/删照片后收起）
    resumedText: '',
  },

  onAgreePrivacy(e) {
    // checkbox-group 变化：有任一勾选即视为同意
    const vals = (e.detail && e.detail.value) || [];
    this.setData({ agreePrivacy: vals.length > 0 });
    // 草稿带回来的照片一直等到用户在本次会话里勾了同意才送检（勾之前不把照片发出去）；
    //   正常选图流程里每张照片选完就检过了，这里对它们是空操作。
    if (vals.length > 0) this._ensurePrechecks();
  },
  // 《隐私政策》= 微信已发布的「用户隐私保护指引」；《用户协议》= App 内正式页（提审必修#3）。
  onOpenPrivacy() {
    if (typeof wx.openPrivacyContract === 'function') {
      wx.openPrivacyContract({ fail: () => wx.showToast({ title: '没打开，稍后再试一下', icon: 'none' }) });
    } else {
      wx.showToast({ title: '请更新微信后查看', icon: 'none' });
    }
  },
  onOpenTerms() { wx.navigateTo({ url: '/pages/policy/policy' }); },

  onLoad(query) {
    query = query || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    // 多宠物：从「我的页 · ＋再养一只」进来带 createNew=1 → 这次生成【新建一只】(旧的留着)；
    //   从「编辑主页 · 重新画一版」进来带 regenPetId=<id> → 这次生成【只覆盖那一只】。都没带 = 第一只 / 默认覆盖当前。
    this._createNew = query.createNew === '1' || query.createNew === 1;
    this._regenPetId = query.regenPetId ? decodeURIComponent(query.regenPetId) : '';
    // 「这只新宠物已经生成过候选图、这次是换照片重来」的标记（免费额度 §改样子 vs §前3只免费 的判定用，
    //   见 generating.js）：candidate 页「换照片」按钮带 reroll=1 传回来；没带 = 真·第一次提交。
    this._forceReroll = query.reroll === '1' || query.reroll === 1;
    const isRegen = !!this._regenPetId;
    // 入场券（2026-10-11 · 10-07 草图 ⑥a）：没牌的新用户点「建档」→ 先去「一块身份牌，一个 TA 的家」，不让他填完传完才被拦。
    //   只拦【真·新建】：重画一版（给已有的那只换样子）、换照片回来（这只已经走到候选图了）都不拦。
    //   一小时内扫到过空白牌的照常进（建档时带着那块牌，草图 ⑥b）。真闸在后台 lib/entry-ticket.js。
    if (!isRegen && !this._forceReroll) {
      try {
        const gate = require('../../utils/entry-gate');
        // 🔁 排 bug 2-3（2026-10-13）：本机记着「不能建」也先再问一次 /api/me——开关回退了（或刚绑上牌）本机还记着旧的，
        //   以前直接送去要牌页、再也回不来。问到了照新的判；问不到（断网）照旧送去说明页（反正这会儿也建不了）。
        if (gate.blocked()) {
          require('../../utils/api').getMe().then(() => {
            if (this._gone || !gate.blocked()) return;
            wx.redirectTo({ url: gate.PAGE + '?from=create' });
          }).catch(() => { if (!this._gone) wx.redirectTo({ url: gate.PAGE + '?from=create' }); });
        } else
        // 新人头一回（本机还没记过能不能建，欢迎页 / 访客页只好先显示旧字）：这里拉一次 /api/me 再判，
        //   不让他传完照片、等完出图才被拦（首页 F ⑩）。开关关着时它回「能建」，什么都不发生。
        //   只在建档页拉：走到这一步的人本来就要建账号，不像欢迎页 / 访客页那样会给只看一眼的路人建号。
        if (!gate.known() && !gate.pendingTag()) {
          require('../../utils/api').getMe().then(() => {
            if (this._gone || !gate.blocked()) return;
            wx.redirectTo({ url: gate.PAGE + '?from=create' });
          }).catch(() => {});
        }
      } catch (e) {}
    }
    // 2026-09-19 create-11：这是一次【新的】建卡（不是候选页「换照片 / 去改名字」带 reroll=1 回来的）→
    //   把上一次没走完的「人格表态 + 画过的几版」清掉。那两份记录挂在 app.globalData 上、以名字为键，
    //   没起名的宝贝全都共用 'n:' 这一个键：放弃一只、同一次打开里再做另一只，候选页会带出上一只的
    //   版本条和「你说，TA 的性子是…」，点「就是 TA」还会当成主人亲选存进新宝贝。
    //   reroll=1 回来的是同一只的同一次建卡，要留着（换照片之后第 1 版还得找得回来）。
    if (!this._forceReroll) {
      try { const app = getApp(); if (app && app.globalData) { app.globalData.personaVote = null; app.globalData.candVersions = null; } } catch (e) {}
    }
    this.setData({
      safeTop: top,
      isRegen,
      // ⚠️ 冷启那一支的四句必须与上面 data 里的默认值逐字一致（两处同名串，改一处必须改另一处）
      pageTitle: isRegen ? '重新画一版 TA' : '做一张 TA 的主页',
      stepText: isRegen ? '换一张新照片' : '第 1 步 · 上传 TA 的照片',
      subText: isRegen ? '只替换形象，名字、物种和资料都会保留' : '传一张正面照，一分钟左右就能拿到一张能发给朋友的专属主页',
      heroTitle: isRegen ? '新照片 · 必填' : '正面照 · 必填',
      heroHint: isRegen ? '选一张更像 TA 的清晰正面照，生成后会覆盖原形象' : '脸和身体拍完整，光线自然、背景干净，TA 会更像本人',
      ctaText: isRegen ? '重新画这一版' : '开始做 TA 的主页',
      ctaHint: isRegen ? '不会要求重新填写名字和种类' : '点一下，稍等一会儿就能看到成品',
    });
    // 草稿只在【新建】时存/取：重画一版那条线的照片是给某一只旧宠物换脸的，带到下一次新建会张冠李戴。
    //   candidate 页「换照片」带 reroll=1 回来的人是【特意来换照片的】，也不给他带回上一张。
    this._draftOn = !isRegen;
    // 2026-09-19 M-CREATE-RETRY：生成页「换一张照片」/ 照片被拦时留下的标记（见 onShow）。
    //   这一页是新开的（上一页不是建档页时生成页只能 redirectTo 过来）→ 草稿里只带回名字和物种，不带那张照片。
    const dropPhoto = this._takeDropPhoto();
    if (isRegen) this.loadRegenPet();
    else if (!this._forceReroll) this._restoreDraft(dropPhoto);
  },

  // 2026-09-19 M-CREATE-RETRY：从生成页回到这一页（navigateBack 回来的还是原来那页，照片格里还是那张）。
  //   生成页「换一张照片」、或照片被判定没有小动物 / 画不了时，会在 app.globalData 上放 createDropPhoto：
  //   看到就把那张清掉（名字、物种都留着）。以前回来还是那张 +「上次的照片还在，直接开始就行」，照做再失败一次。
  //   ⚠️ 独立标记，不借用 reroll=1：那个管额度判定（新宠物第一次免费 vs 改样子），两件事别搅在一起。
  onShow() {
    // create-14：从生成页回到这一页＝上一次「开始」已经走完，放开按钮。
    //   只认「真的跳走过」：检查照片那几秒里切到后台再切回来也会触发 onShow，那时上一下还没走完，不能放开。
    if (this._navigated) {
      this._navigated = false; this._going = false;
      // 2026-09-19 M-CREATE-RETRY 复核补：生成页「换一张照片」现在是 navigateBack 回到【这一页】，不再 redirectTo 带着 reroll=1 新开。
      //   这一页当初可能是不带 reroll 打开的；可候选页「再试一次」已经在同一份 genInput 上标了 isReroll（这只看过候选图了）。
      //   不把它接回来，下一次「开始」又会被当成「新宠物第一次」——等于绕一圈失败页就把「免费那一张」刷回来了
      //   （generating.js _redirectCreate 那段注释说的就是这个）。只延续、不新加：没标过的照旧算第一次。
      try {
        const gi = getApp().globalData && getApp().globalData.genInput;
        if (gi && gi.isReroll) this._forceReroll = true;
      } catch (e) {}
    }
    if (this._takeDropPhoto()) this._dropPhoto();
  },
  _takeDropPhoto() {
    try {
      const app = getApp();
      if (app && app.globalData && app.globalData.createDropPhoto) { app.globalData.createDropPhoto = false; return true; }
    } catch (e) {}
    return false;
  },
  _dropPhoto() {
    const prevCheck = this._photoCheck && this._photoCheck.front;
    if (this._photoCheck) delete this._photoCheck.front;
    if (this._photoData) delete this._photoData.front;
    this._frontSubject = ''; this._frontPersona = '';
    this._cancelValidate('front');
    // 物种保留（可能是主人自己点的），但「已认出是猫」这句是那张照片认出来的，一起收起
    this.setData({ 'photos.front': '', resumed: false, resumedText: '', speciesAuto: false, detectedLabel: '' }, this.refreshCanGen);
    this._releaseCheck(prevCheck);
    this._saveDraft(); // 草稿里也别留那张（只剩名字就只存名字）
  },

  // ── 草稿：存 / 取 / 清 ────────────────────────────────────────────────
  // noPhoto：只带回名字和物种（2026-09-19 M-CREATE-RETRY：刚失败 / 被拦的那张不再带回来）
  _restoreDraft(noPhoto) {
    let d = null;
    try { d = wx.getStorageSync(DRAFT_KEY) || null; } catch (e) { d = null; }
    if (!d || typeof d !== 'object') return;
    const fresh = !!d.ts && (Date.now() - d.ts) < DRAFT_TTL_MS;
    const photo = (!noPhoto && d.photoData && typeof d.photoData.front === 'string' && /^data:image\//.test(d.photoData.front)) ? d.photoData.front : '';
    const name = String(d.name || '').trim().slice(0, 20);
    if (!fresh || (!photo && !name)) { this._clearDraft(); return; } // 过期 / 空壳草稿：清掉，别让它一直躺着
    const species = SPECIES_SET[d.species] ? d.species : 'cat';
    if (photo) {
      this._photoData = this._photoData || {};
      this._photoData.front = photo; // 出图时复用，免重新压缩；送检见 _ensurePrechecks
    }
    // 上次照片识别出来的品种 / 人格一起带回（纯字符串），免得再花一次识别调用
    this._frontSubject = photo ? String(d.frontSubject || '').slice(0, 30) : '';
    this._frontPersona = photo ? String(d.frontPersona || '') : '';
    const speciesAuto = !!photo && !!d.speciesAuto && !!SP_LABEL[species];
    this.setData({
      // 压后小图的 base64 直接当 <image> 的 src：上次那个临时文件路径进程一死就没了
      'photos.front': photo,
      name,
      species,
      customSpecies: String(d.customSpecies || '').slice(0, 12),
      speciesTouched: !!d.speciesTouched,
      speciesAuto,
      detectedLabel: speciesAuto ? (SP_LABEL[species] || '') : '',
      resumed: true,
      resumedText: photo && name ? '上次的照片和名字都还在' : (photo ? '上次的照片还在，直接开始就行' : '上次填的名字还在，再传一张正面照就能开始'),
    }, this.refreshCanGen);
    try { track('create_draft_restore', { hasPhoto: !!photo, hasName: !!name, ageMin: Math.round((Date.now() - d.ts) / 60000) }); } catch (e) {}
  },

  _saveDraft() {
    if (!this._draftOn) return;
    const d = this.data;
    const photo = (d.photos && d.photos.front && this._photoData && this._photoData.front) || '';
    const name = String(d.name || '').trim();
    if (!photo && !name) { this._clearDraft(); return; }
    try {
      wx.setStorageSync(DRAFT_KEY, {
        photoData: { front: photo },
        name,
        species: d.species || 'cat',
        customSpecies: String(d.customSpecies || ''),
        speciesTouched: !!d.speciesTouched,
        speciesAuto: !!d.speciesAuto,
        frontSubject: this._frontSubject || '',
        frontPersona: this._frontPersona || '',
        ts: Date.now(),
      });
    } catch (e) {} // 缓存写不进（满了/异常）就当没存，绝不影响建档主流程
  },

  _clearDraft() { try { wx.removeStorageSync(DRAFT_KEY); } catch (e) {} },

  // 草稿带回来的照片只有图、没有送检结论（Promise 存不进缓存）。凡是「有图但没结论」的格子，在这里补送检；
  //   _gatePhotos 照常等结论——违规照片一样在点生成时被拦下，和正常流程一个闸门。
  _ensurePrechecks() {
    const photos = this.data.photos || {};
    this._photoCheck = this._photoCheck || {};
    this._photoData = this._photoData || {};
    Object.keys(photos).forEach((k) => {
      if (photos[k] && this._photoData[k] && !this._photoCheck[k]) this._photoCheck[k] = imgCheck.precheck(this._photoData[k]);
    });
  },

  // 提示条上的「重新来」：不要上次那份了 → 照片、名字、识别结果一起清掉，草稿删除
  onDiscardDraft() {
    const map = this._photoCheck || {};
    Object.keys(map).forEach((k) => this._releaseCheck(map[k]));
    this._photoCheck = {};
    this._photoData = {};
    this._frontSubject = ''; this._frontPersona = '';
    this._cancelValidate('front'); // create-13：那张的识别结果回来也不许再动页面
    this.setData({
      photos: { front: '', side: '', closeup: '' }, name: '', customSpecies: '',
      species: 'cat', speciesTouched: false, speciesAuto: false, detectedLabel: '',
      resumed: false, resumedText: '',
    }, this.refreshCanGen);
    this._clearDraft();
    try { track('create_draft_discard', {}); } catch (e) {}
  },

  // 输入框失焦（名字 / 自定义物种）→ 存一次草稿。逐字打字时不存（bindinput 只更新 data）
  onFieldBlur() { this._saveDraft(); },
  // 切到后台（去翻相册 / 被电话打断 / 手动切走）时也存一次：名字还在输入框里没失焦就被杀掉的情况靠它兜住
  onHide() { this._saveDraft(); },

  loadRegenPet() {
    const pid = this._regenPetId;
    const local = store.getMyPet && store.getMyPet();
    if (local && (!pid || local.id === pid)) this.applyRegenPet(local);
    request('/api/me', {}).then((me) => {
      const pets = (me && Array.isArray(me.pets) && me.pets.length) ? me.pets : (me && me.pet ? [me.pet] : []);
      const pet = pets.find((p) => p && p.id === pid) || pets[0];
      if (pet) this.applyRegenPet(pet);
    }).catch(() => {});
  },

  applyRegenPet(pet) {
    pet = pet || {};
    const rawSpecies = (pet.species || 'cat').trim();
    const species = SPECIES_SET[rawSpecies] ? rawSpecies : 'other';
    const tags = Array.isArray(pet.tags) ? pet.tags : (pet.persona && Array.isArray(pet.persona.tags) ? pet.persona.tags : []);
    const meta = [SP_LABEL[species] || rawSpecies || '', pet.breed, pet.age].filter(Boolean).join(' · ');
    this.setData({
      name: pet.name || this.data.name || '宝贝',
      species,
      customSpecies: species === 'other' ? rawSpecies : this.data.customSpecies,
      regenName: pet.name || '这只宠物',
      regenMeta: meta || (tags.length ? tags.slice(0, 2).join(' · ') : '资料会继续保留'),
      regenAvatar: pet.imageUrl || pet.avatar || '',
    }, this.refreshCanGen);
  },

  onPick(e) {
    // M0 §1.5-7：上传照片前须单独同意「影像传第三方（火山）生成」
    if (!this.data.agreePrivacy) {
      //   勾选框在上传区【下方】、样式刻意弱化、且每次进页面都重置成未勾选——
      //   反复建卡/重画的人每次都要撞一遍，只看到一个小 toast 一闪而过。
      // ⚠️ 合规红线：M0 §1.5-7 要求「上传前须单独勾选」，所以**不许默认勾上、不许跨会话记住**，
      this._nudgeConsent('先勾一下下面的同意，就能选照片啦');
      return;
    }
    const key = e.currentTarget.dataset.key;
    const doChoose = () => wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'],
      success: (res) => {
        const path = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!path) return;
        // 选完立刻压成小图：识别 + 出图都用它（两处都走 callContainer，请求体必须 <~100KB）。压一次复用。
        imgUpload.compressForUpload(path).then((r) => {
          const dataUrl = (r && r.dataUrl) || '';
          // 🔴 压不出来就【绝不】把这张收下（2026-08-07 修）：以前失败时把**原图路径**当压后路径收进
          //   photos[key]，按钮随即可点，而 dataUrl 是空的 → 一路走到底会「照片没送到、按默认形象建档」，
          //   而且这张照片**完全没进过内容安全检测**（送检要 dataUrl，空的等于没检）。宁可让用户换一张。
          if (!dataUrl) {
            wx.showToast({ title: '这张照片没读出来，换一张试试', icon: 'none' });
            return;
          }
          // 这一格原来那张的送审原图不用了 → 主动释放（见 _releaseCheck），别在 COS 留孤儿
          const prevCheck = this._photoCheck && this._photoCheck[key];
          // resumed:false —— 换了新照片，「上次那张还在」这条提示就不成立了，收起
          this.setData({ ['photos.' + key]: r.path || path, resumed: false }, this.refreshCanGen);
          this._photoData = this._photoData || {};
          this._photoData[key] = dataUrl; // 出图时复用，免重复压缩
          // 内容安全（微信 media_check_async）：选完照片就在后台送检，结果几秒后回来；
          //   用户填名字/选性格的这几十秒里早检完了 → 正常照片完全无感，点「生成」时不用等。
          //   ⚠️ 这条和下面的「是不是宠物」识别是两码事：那个是我们自己的豆包 vision（省钱护栏），
          //      微信要的内容安全检测是这一条，两个都得有（2026-08-04 审核 3.2 驳回的正是缺了这条）。
          this._photoCheck = this._photoCheck || {};
          this._photoCheck[key] = imgCheck.precheck(dataUrl);
          this._releaseCheck(prevCheck);
          this._saveDraft(); // 照片一到手就存草稿（识别结果回来后会再存一次）
          // 宠物识别开关（config.ENABLE_PET_VALIDATE）：关 = 省 token，直接放行不调豆包 vision
          if (config.ENABLE_PET_VALIDATE) this.validatePhoto(key, dataUrl);
        });
      },
    });
    // 微信隐私授权（基础库支持时）：未同意小程序《隐私保护指引》会弹窗，授权后再选图
    if (typeof wx.requirePrivacyAuthorize === 'function') {
      wx.requirePrivacyAuthorize({ success: doChoose, fail: () => wx.showToast({ title: '需同意隐私授权后才能上传照片', icon: 'none' }) });
    } else {
      doChoose();
    }
  },

  //   ② 非宠物：仅「确定不是(confidence=high)」才硬拦清空 + 温和弹窗；模型也不确定(medium/low/未知)→
  //      「继续用/换一张」双选、默认放行（少误杀真宠物照）。
  //   ③ 物种不符：不硬拦。subject 与所选物种明显不符且 confidence=high 才软提示「改/继续用」，继续则放行不清空。
  //   服务不可用(未部署/网络) → 放行不阻塞用户。
  validatePhoto(key, dataUrl) {
    if (!dataUrl) return; // 压缩失败则不识别（放行，不阻塞）
    // 2026-09-19 create-13：每次识别记一个递增序号。「正在认识 TA…」那几秒里照片区照样能点，
    //   换了一张以后，上一张的结果才回来——以前不看是不是当前这张：会把新选的好照片清掉并弹「换张照片试试」，
    //   或者按上一张改物种、把上一张的品种 / 人格写进这一只。现在过期的结果直接丢掉，
    //   也不去收「识别中」——留给最新那一次自己收。
    const seq = this._nextValSeq(key);
    const stale = () => seq !== this._valSeq[key] || !this._photoData || this._photoData[key] !== dataUrl;
    // 换正面照先清旧识别结果：否则上一张的品种/人格会「粘住」——第二张识别失败/认不出时，
    //   旧值仍随建宠带走（审查揪出：猫照换狗照后建出 breed='橘猫' 的狗）。
    if (key === 'front') { this._frontSubject = ''; this._frontPersona = ''; }
    // §6.4：正面照识别时在 hero 上显示「正在认识 TA…」（不再用全屏 loading 盖住期待感）
    if (key === 'front') this.setData({ recognizing: true });
    else wx.showLoading({ title: '识别中…', mask: true });
    const done = () => {
      if (key === 'front') this.setData({ recognizing: false });
      else wx.hideLoading();
    };
    request('/api/genai/validate', {
      method: 'POST',
      data: { imageBase64: dataUrl, slot: key, species: this.data.species },
    }).then((r) => {
      if (stale()) return; // 已经换了别的照片 / 这张已被清掉：这份结果作废（create-13）
      done();
      if (!r) return;
      const conf = String(r.confidence || '').toLowerCase();
      // 清这一格时把压好的小图也一起丢掉（以前只清了显示、_photoData 里那份还留着 → 草稿会把它存回去）
      const clear = () => { if (this._photoData) delete this._photoData[key]; this.setData({ ['photos.' + key]: '' }, this.refreshCanGen); this._saveDraft(); };

      // §7.2 AI 初判人格：正面照顺手记下豆包给的人格代号（复用同一次 vision，成本≈0），
      // 出图后揭晓「AI 觉得 TA 是…」。给了才记；没给/认不出→留空，生成端按名字 hash 稳定兜底。
      if (key === 'front' && r.suggestedPersona) this._frontPersona = r.suggestedPersona;
      // SPEC §5 品种预填：subject=识别到的物种/品种自由文本(如「橘猫」「柯基」)。只做【档案预填】、
      //   不直接落库(用户在宠物档案点确认才算数)。认不出(unknown)/纯物种码(mock 兜底会回 'cat')不记。
      if (key === 'front' && r.subject && !/^(unknown|cat|dog|rabbit|bird|hamster|other)$/i.test(String(r.subject).trim())) {
        this._frontSubject = String(r.subject).trim().slice(0, 30);
      }
      this._saveDraft(); // 识别出的品种 / 人格进草稿，恢复时不用再识别一遍

      // ② 非宠物 / 出图前一定会被后台拦下的照片
      // 2026-09-19 create-7：照搬后台出图前那道闸的判定（lib/pet-photo-gate.js decidePetPhoto）——
      //   画面里没有动物（hasAnimal===false），或主体是人且不算宠物照（humanMain && valid===false），
      //   后台【一定】拦（上传时这份判定会被缓存 30 分钟、出图时原样复用，不看把握程度）。
      //   以前这里只看 confidence：模型说「中等把握」时弹「可以继续用」，点了继续、到生成那一步照样被拦，
      //   那句「可以继续用」兑现不了。现在这两种一律按硬拦处理；只有「拿不准、但可能是动物」才给「继续用」。
      //   ⚠️ 别为了让「继续用」成立去给后台加绕过开关——那会把人脸宠物的洞重新打开。
      const gateBlocks = r.hasAnimal === false || (r.humanMain === true && r.valid === false);
      if (r.valid === false || gateBlocks) {
        if (conf === 'high' || gateBlocks) {
          clear(); // 确定不是宠物 → 硬拦清空（省火山钱的护栏），文案温和
          wx.showModal({
            title: '换张照片试试',
            content: r.message || '这张好像不是宠物照片，换一张更清楚的 TA 的照片试试？',
            showCancel: false, confirmText: '好的',
          });
        } else {
          // 模型也不确定 → 不清空，交给用户，默认放行
          wx.showModal({
            title: '这张能用吗？',
            content: '这张没太看清是不是小动物～可以继续用，也可以换一张更清楚的。',
            cancelText: '换一张', confirmText: '继续用这张',
            success: (m) => { if (!m.confirm && !stale()) clear(); },
          });
        }
        return;
      }

      // ③ 是宠物：物种处理
      if (this.data.isRegen) {
        wx.showToast({ title: '照片可以用 ✓', icon: 'success', duration: 800 });
        return;
      }
      const detected = detectSpecies(r.subject);
      const sel = this.data.species;
      // §6.2 自动识别预选：用户没手动改过 → 直接帮 TA 选好，给「它好聪明」的魔法感
      if (detected && !this.data.speciesTouched) {
        this.setData({ species: detected, speciesAuto: true, detectedLabel: SP_LABEL[detected] || '' });
        this._saveDraft();
        wx.showToast({ title: '已认出是' + (SP_LABEL[detected] || 'TA') + ' ✓', icon: 'none', duration: 1200 });
        return;
      }
      // 用户手动选过、但与识别明显不符（且模型很确定）→ 软提示「改/继续用」，绝不清空
      if (detected && sel !== 'other' && detected !== sel && conf === 'high') {
        wx.showModal({
          title: '物种对一下？',
          content: `你选了「${SP_LABEL[sel] || sel}」，这张看着像「${SP_LABEL[detected]}」，要改成${SP_LABEL[detected]}吗？`,
          cancelText: '继续用', confirmText: '改成' + SP_LABEL[detected],
          success: (m) => { if (m.confirm && !stale()) { this.setData({ species: detected, speciesAuto: true, detectedLabel: SP_LABEL[detected] || '' }); this._saveDraft(); } },
        });
        return;
      }
      wx.showToast({ title: '已识别 ✓', icon: 'success', duration: 800 });
    }).catch(() => { if (!stale()) done(); }); // 校验服务不可用则放行（过期的请求不去收「识别中」）
  },
  // create-13：识别序号。每发一次识别 +1；照片被清掉 / 换掉时也 +1，让还在路上的那次回来就作废。
  _nextValSeq(key) {
    this._valSeq = this._valSeq || {};
    this._valSeq[key] = (this._valSeq[key] || 0) + 1;
    return this._valSeq[key];
  },
  // 照片被清掉时：作废还在路上的识别，并把「正在认识 TA…」收起（没有新的识别会来替它收）。
  _cancelValidate(key) {
    this._nextValSeq(key);
    if (key === 'front') { if (this.data.recognizing) this.setData({ recognizing: false }); }
    else { try { wx.hideLoading(); } catch (e) {} }
  },
  onClear(e) {
    const key = e.currentTarget.dataset.key;
    const prevCheck = this._photoCheck && this._photoCheck[key];
    if (this._photoCheck) delete this._photoCheck[key]; // 图删了，它那次送检的结论也不该再拦人
    if (this._photoData) delete this._photoData[key];
    this._cancelValidate(key); // create-13：这张的识别结果回来也不许再动页面
    if (key === 'front') { this._frontSubject = ''; this._frontPersona = ''; } // 换/删正面照，旧识别结果不能粘住
    this.setData({ ['photos.' + key]: '', resumed: false }, this.refreshCanGen);
    this._releaseCheck(prevCheck);
    this._saveDraft(); // 图删了，草稿里也别留（只剩名字就只存名字；都没了就清掉）
  },

  // 用户点了需要「同意」的按钮但没勾同意：闪一下勾选块 + 一句话告诉他去哪点（onPick / onGenerate 共用）
  _nudgeConsent(msg) {
    wx.showToast({ title: msg, icon: 'none' });
    this.setData({ consentFlash: true });
    setTimeout(() => { try { this.setData({ consentFlash: false }); } catch (e) {} }, 1600);
  },

  // 送审用的那份原图只为内容安全存在 COS（私有 ACL，不进相册、不改任何宠物字段）：
  //   后端在【结论落定】时会顺手把它删掉，而结论是被前端查回来的那一刻才算数——
  //   所以用户换照片 / 清掉 / 中途走人时，主动去查一次，别让这份原图无限期躺着。
  //   这是纯清理动作（不是用户数据的写入），查不到就算了，不打扰用户；后端另有事后兜底。
  _releaseCheck(p) {
    if (!p) return;
    Promise.resolve(p).then((id) => (id ? imgCheck.waitCheck(id) : null)).catch(() => {});
  },

  onUnload() {
    this._gone = true; // 建档页一进来那次 /api/me 回来时人已经走了，就别再转说明页
    // 用户中途放弃建档：把还没用上的送审原图都释放掉（见 _releaseCheck）。
    const map = this._photoCheck || {};
    Object.keys(map).forEach((k) => this._releaseCheck(map[k]));
    this._photoCheck = {};
  },
  onName(e) { this.setData({ name: e.detail.value }, this.refreshCanGen); },
  onCustom(e) { this.setData({ customSpecies: e.detail.value }); },
  // 用户手动选物种 → 记下 touched，之后识别不再自动覆盖；并清掉「自动识别」标记。
  onSpecies(e) { this.setData({ species: e.currentTarget.dataset.sp, speciesTouched: true, speciesAuto: false }); this._saveDraft(); },

  refreshCanGen() {
    const d = this.data;
    // §3-53 按钮置灰时（.disabled 已 pointer-events:none 真禁点），hint 直接说缺什么，缺照片优先
    this.setData({
      // 2026-09-13：名字不再是开始的前提——先看到 TA，点「就是 TA」那一下再起（候选页会问）。
      //   09-06 漏斗：进创建页 82 人、真的点生成 43 人，掉的 39 人卡在全流程唯一一处强制打字 + 同意书这一屏。
      canGen: !!d.photos.front,
      ctaMiss: '还差：上传一张正面照',
    });
  },

  // 🔁 排 bug 2-10（2026-10-13）：在最底层（候选页「换一张照片」redirect 过来的）点返回，以前一律去宠物房——
  //   还没宝贝的新人进去又被弹回首页、闪一下。统一走 home-nav.backOrHome：有宝贝回宠物房、没有去首页。
  onBack() { backOrHome(); },

  onGenerate() {
    // 成本闸门已整体挪到后端（lib/quota.js）：没兑过码的新朋友有 1 张免费额度，用完后端返回 limit，
    //   generating 页会温柔引导去输码。这里不再前置拦人——正式版对外开放后，
    const d = this.data;
    if (!d.photos.front) { wx.showToast({ title: '请先上传正面照', icon: 'none' }); return; }
    // （2026-09-13 起不再要求先起名字：没起的话，候选页点「就是 TA」那一下会问。）
    // 同意勾选在【本次会话】里必须是勾着的：草稿带回来的照片没经过本次的 onPick 那道检查，
    //   而且用户选完图后也可能又把勾取消掉。照片要发给第三方生成，勾没勾以点生成这一刻为准。
    if (!d.agreePrivacy) { this._nudgeConsent('先勾一下下面的同意，就能开始啦'); return; }
    // 2026-09-19 create-14：防连点。「检查中…」的遮罩要等画出来才挡得住，手快的第二下可能落在它之前，
    //   开出两个生成页、各发一次出图（扣两次）。候选页「就是 TA」、宠物房「让 TA 动起来」早就有同样的标记。
    //   复位：检查没过 / 照片没读出来 / 跳页失败 / 回到本页（onShow）。
    if (this._going) return;
    this._going = true;
    // 漏斗顶端：真正发起生成的点击（守卫之后，缺照片不计入）
    track('click_generate', { species: d.species, hasSide: !!d.photos.side, hasCloseup: !!d.photos.closeup, mode: d.isRegen ? 'regen' : (this._createNew ? 'create_new' : 'create') });
    // 内容安全闸（微信审核 3.2 整改）：违规照片在这里就被拦下，既不生成也不落库；
    //   顺带省钱——违规图不会白烧一次出图。正常照片选图时早已检完，这一步瞬间通过。
    //   草稿带回来的照片在勾同意那一刻已补送检（_ensurePrechecks）；这里再兜一次，保证没有一张图能绕过闸门。
    this._ensurePrechecks();
    this._gatePhotos().then((ok) => {
      if (!ok) { this._going = false; return; }
      // 直接复用 onPick 时已压好的小图（this._photoData.front，已保证 <~90KB）；兜底再压一次。
      const ready = this._photoData && this._photoData.front;
      if (ready) { this._toGen(d, ready); return; }
      // 兜底再压一次；压不出来就【不往下走】——照片是空的时候继续生成，出来的会是默认形象，
      //   用户会以为「它把我家宝贝画丢了」，而且这张也没进过内容安全检测。
      imgUpload.compressForUpload(d.photos.front).then((r) => {
        const dataUrl = (r && r.dataUrl) || '';
        if (!dataUrl) { this._going = false; wx.showToast({ title: '这张照片没读出来，换一张试试', icon: 'none' }); return; }
        this._toGen(d, dataUrl);
      });
    });
  },

  // 等这一单里所有照片的内容安全判定。命中违规 → 提示用户 + 把那张清掉（不清的话再点一次还是同一张）。
  //   逐张单独等（不合并成一次查）：这样才知道是哪一张违规，只清那一张，别把用户另外两张好照片也误删。
  _gatePhotos() {
    const photos = this.data.photos || {};
    const keys = Object.keys(photos).filter((k) => photos[k] && this._photoCheck && this._photoCheck[k]);
    if (!keys.length) return Promise.resolve(true);
    wx.showLoading({ title: '检查中…', mask: true });
    return Promise.all(keys.map((k) => Promise.resolve(this._photoCheck[k])
      .then((id) => imgCheck.waitCheck(id))
      .then((status) => ({ k: k, status: status }))
      .catch(() => ({ k: k, status: 'skip' }))))
      .then((results) => {
        wx.hideLoading();
        const bad = results.filter((r) => imgCheck.isBlocked(r.status));
        if (!bad.length) return true;
        const patch = { resumed: false };
        bad.forEach((r) => {
          patch['photos.' + r.k] = '';
          delete this._photoCheck[r.k];
          if (this._photoData) delete this._photoData[r.k];
          if (r.k === 'front') { this._frontSubject = ''; this._frontPersona = ''; }
          this._cancelValidate(r.k); // create-13：清掉的这张，识别结果回来也作废
        });
        this.setData(patch, this.refreshCanGen);
        this._saveDraft(); // 违规那张不能留在草稿里，下次进来又带回来还是同一张
        try { track('photo_blocked', { slot: bad.map((r) => r.k).join(','), stage: 'create' }); } catch (e) {}
        imgCheck.showViolation();
        return false;
      })
      .catch(() => { wx.hideLoading(); return true; }); // 闸门自身出错不该挡住用户建主页
  },

  _toGen(d, dataUrl) {
    const app = getApp();
    app.globalData = app.globalData || {};
    // personaType = 正面照 AI 初判人格代号（§7.2）；空则生成端按名字 hash 兜底。
    // 没起名字就传空串（2026-09-13）：生成页显示「TA」，候选页点「就是 TA」时再问。
    //   ⚠️ 别兜底成「宝贝」——兜了，候选页就判断不出「这只还没起名字」，再也问不到了。
    const name = d.name.trim() || d.regenName || '';
    // 物种选「其他」时用户手填的种类（如 龙猫 / 刺猬）：以前只留在这一页，提交时被整个丢掉，
    //   建出来的档案只剩一个 species='other'，主页上连 TA 是什么都看不出。
    //   pets 表没有「自定义物种」这一列，最接近的落点就是 breed（主页身份行读的正是它）。
    //   ⚠️ 只在【新建】时用：重画一版那条分支 customSpecies 是从旧宠物的 species 字段回填的（可能就是
    //      'other' 这个码本身），拿去当品种会把人家原来的品种覆盖掉。同理过滤掉纯物种码。
    const customSpRaw = (!d.isRegen && d.species === 'other') ? String(d.customSpecies || '').trim() : '';
    const customSp = /^(unknown|cat|dog|rabbit|bird|hamster|guineapig|chinchilla|turtle|reptile|fish|other)$/i.test(customSpRaw) ? '' : customSpRaw.slice(0, 30);
    app.globalData.genInput = {
      photo: dataUrl || '',
      name,
      species: d.species || 'cat',
      breed: this._frontSubject || customSp, // 优先 AI 照片识别的品种自由文本，其次用户手填的自定义种类
      personaType: this._frontPersona || '',
      // 来源标记（REDESIGN §5.1 必补的数据位）：区分「这一条是看照片得来的」还是「照片没给、后面按名字算的」。
      //   personaType 为空时 generating.js 会用名字 hash 兜底出一个人格；不留来源标记的话，
      //   宠物主页那条确认条会顶着「看照片，TA 像是…」印出一个和照片毫无关系的结论——用户当场就能识破。
      personaFrom: this._frontPersona ? 'photo' : 'seed',
      breedFrom: this._frontSubject ? 'photo' : (customSp ? 'user' : ''),
      createNew: !!this._createNew,
      regenPetId: this._regenPetId || '',
      mode: d.isRegen ? 'regen' : (this._createNew ? 'create_new' : 'create'),
      // 免费额度判定用（generating.js 据此算 isNewPetFirstShot）：这只新宠物是不是已经看过一版候选图、
      // 这次是换照片重来——是则不该再算「免费」，得走「改样子」共享池子，否则「换照片」能无限刷免费额度。
      isReroll: this._forceReroll,
    };
    // 2026-09-19 M-CREATE-RETRY：页面栈满 10 层时 navigateTo 会失败——以前没接 fail，点「开始」毫无反应。
    //   满了就把本页换成生成页（生成页那边「换一张照片」发现上一页不是建档页，会 redirectTo 新开一页回来）。
    const url = '/pages/generating/generating?name=' + encodeURIComponent(name);
    this._navigated = true;
    wx.navigateTo({
      url,
      fail: () => wx.redirectTo({ url, fail: () => { this._navigated = false; this._going = false; } }),
    });
  },
});
