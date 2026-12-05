// 性格报告页 sc-persona · 宠物人格身份证（常驻、可反复查看）。
//   入口：① 宠物房「性格」卡点击进入；② 性格测试完成后 redirect 落到这页（不再做完就消失）。
//   显示优先级（与宠物房一致 §7.4）：quiz 结果 > AI 初判。详见 UI_DEAI_DESIGN §7。
const store = require('../../utils/store');
const api = require('../../utils/api');
const { resolvePersona, getPersona, getCompat, freshTags } = require('../../utils/personas');
const { track } = require('../../utils/track');
const alongUtil = require('../../utils/persona-along');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

// ── 测试结果按宠物读（mm_persona_<petId>）────────────────────────────────
// 多宠家庭以前共用一个不带宠物的全局键 mm_persona，给第二只测出来的性格会顶掉第一只的。
// 🔴 这一页只【读】不【写】：报告页是「看结果」的地方，不做任何不可逆的归属认领。
//    老用户存的是那份不带宠物的旧结果——若在这里把它并给「当前这只」并落盘，
//    另一只的结果就再也回不来了（用户无从恢复）。所以老数据只【借来显示这一次】，一个字都不落盘；
//    等用户下次真去测一测，quiz 会把结果正正经经写到该写的那只名下（见 pages/quiz/quiz.js savePersona）。
const PERSONA_KEY = 'mm_persona';

// 当前是哪一只：切宠记忆 → 本地宠物 → 落过库的 mm_pet_id（'mine' 是占位、不算真 id）。
// ⚠️ 同一份逻辑现在有三份，改一处必须三处一起改（等哪次动 utils/store.js 时抽成一个导出函数收口）：
//    ① 这里　② pages/quiz/quiz.js 的 myPetId()　③ pages/visitor/visitor.js 的 _myPetId()
//    优先级与 components/pet-switcher 保持一致，别另起一套。
function myPetId() {
  const clean = (v) => { const s = String(v || '').trim(); return (s && s !== 'mine') ? s : ''; };
  let id = '';
  try { id = clean(store.getActivePetId && store.getActivePetId()); } catch (e) {}
  if (!id) { try { const mp = (store.getMyPet && store.getMyPet()) || null; id = clean(mp && mp.id); } catch (e) {} }
  if (!id) { try { id = clean(wx.getStorageSync('mm_pet_id')); } catch (e) {} }
  return id;
}

// 这台设备上还有【别的】宠物测过吗——纯本地判断，不发请求：
//   只要存在另一只的 mm_persona_<别的 id>，就说明这台设备不止一只 → 那份「没记是哪只」的老结果归属存疑，
//   宁可不用、回落 AI 判断，也绝不张冠李戴。判不出（拿不到 keys）→ 当作只有一只，
//   维持老用户原来看到的结果（与宠物房 pet.js `_onlyOnePet()` 同一口径：不确定就不收紧）。
function hasOtherTestedPet(petId) {
  try {
    const keys = ((wx.getStorageInfoSync && wx.getStorageInfoSync()) || {}).keys || [];
    const pre = PERSONA_KEY + '_';
    return keys.some((k) => k.indexOf(pre) === 0 && k.slice(pre.length) !== petId);
  } catch (e) { return false; }
}

// 读这一只的测试结果；没有 → null（调用方回落 AI 判断）。⚠️ 全程只读，绝不 setStorage（见文件顶部说明）。
function readQuizPersona(petId) {
  try {
    if (petId) {
      const own = wx.getStorageSync(PERSONA_KEY + '_' + petId);
      if (own && own.type) return own;
    }
    const legacy = wx.getStorageSync(PERSONA_KEY);
    if (!legacy || !legacy.type) return null;
    if (!petId) return legacy;                                   // 还认不出是哪只（宠物没落库）→ 维持老行为
    if (legacy.petId) return legacy.petId === petId ? legacy : null; // 记着是别人的 → 不是这只的
    // 老数据（没记是哪只）：只在这台设备上没有别的宠物测过时借来显示，且不写回、不打 petId 认领标记。
    return hasOtherTestedPet(petId) ? null : legacy;
  } catch (e) { return null; }
}

// ── 「怎么跟 TA 相处」五行（2026-09-23 · 第三刀 · 规则见 utils/persona-along.js）───────────────────
//   访客态：只摆主人没关的那几行，字由公开接口给（关掉的行后台连字都不出）。
//   ⚠️ 这一页不挂任何原生输入框：「自己写一个」跳独立写字页 pages/post-text（iOS 18.4+ 整页点不动那个坑，见 pet.js _openTextPage）。
const ALONG_CACHE = 'mm_along_'; // + petId → { texts, hidden }：下次进来先摆这份，不先摆默认句再跳（防闪）
function draftHasContent(d) {
  const sel = (d && d.sel) || {};
  return Object.keys(sel).some((k) => Array.isArray(sel[k]) && sel[k].length) || !!String((d && (d.feedWhat || d.note)) || '').trim();
}
// 这台手机上照护卡草稿里的小习惯 / 怕什么 / 怎么安抚 / 厕所遛弯（草稿有正文时它最新：照护卡编辑页改完 700ms 才推到服务端）
//   所以照护卡那边写服务端必须可靠（pkg-shop/boarding：离开页面先存、确认身份后补存、失败重试并提示），否则又是「我看得到、朋友看不到」。
function careFromDraft(d) {
  if (!draftHasContent(d)) return null;
  const sel = d.sel || {};
  return { habit: alongUtil.joinLabels(sel.habit), fears: alongUtil.joinLabels(sel.fears), comfort: alongUtil.joinLabels(sel.comfort), toilet: alongUtil.joinLabels(sel.toilet) };
}
function withCare(rows, care) {
  if (!care) return rows;
  const base = rows || { texts: {}, hidden: [] };
  return { texts: Object.assign({}, base.texts, { habit: care.habit, fears: care.fears, comfort: care.comfort, toilet: care.toilet }), hidden: base.hidden || [] };
}

Page({
  data: {
    safeTop: 20,
    persona: null,   // {type,name,emoji,icon,tagline,tags,quote,match,source}（显示用 icon，emoji 仅数据字段）
    petAvatar: '',   // hero 头像：优先用宠物真实头像(http url)，无则前端回退 persona.icon 线性图标
    isGuess: false,  // 还没测过 → 温柔邀请「做个小测试更准」；测过 → 「重新测一测」
    fromQuiz: false, // 刚测完进来 → 顶部庆祝态
    // 访客态(viewer=1)：从别人家主页的性格块点进来看「TA 是什么性子」。
    //   这时这一页讲的是**别人家**的宠物，所以：头像用带进来的那只（不能读本机自己的，
    //   否则朋友会在别人的报告上看到自己家宠物的脸）、藏掉「重新测一测」（测了会覆盖
    //   他自己那只的结果）、分享文案不能说「我家宝贝」。
    isViewer: false,
    viewerName: '',
    viewerPetId: '', // 退无可退时回到他刚才看的那张主页（visitor 页零登录、不挂邀请制大门）
    // 2026-09-22 换成朋友主页那张性格卡（components/persona-card）：四条长条 axes / 四段小作文 essays 已拿掉，
    //   性格图、ENFP、名字、一句话、小标签、「怎么跟 TA 相处」都由组件按类型算。
    petName: '',     // 顶栏名字（主人态＝自己这只；访客态＝链接带来的那只）
    personaCode: '', // 8 型代号；不在 8 型里（官方定制宠物）＝空 → 组件不出，页面退回名字 + 一句话
    tags: [],        // 主人自己的小标签（别的型自带的那组按现在这一型显示，personas.freshTags）；空 → 组件用性格默认的
    // 「怎么跟 TA 相处」：rows＝{ texts, hidden }（主人态从自己的资料拼，访客态从公开接口拿）；
    //   alongReady＝能摆了（还不知道主人写过什么时先不摆，免得先出默认句再跳成主人的字）
    rows: null,
    alongReady: false,
    sheetShow: false,
    sheet: null,     // { key, title, multi, care, chips:[{t,on}], share, hasOwn, preview, saving }
    compat: null,    // 谁和 TA 最来电（最佳拍档 + 也聊得来）
  },

  onLoad(q) {
    q = q || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const persona = this.pickPersona(q);
    // from=persona 只会从这一页自己发出去的朋友圈卡带进来（进这一页的其它入口都不带它）→ 打开的人一定是在看别人家那只。
    //   2026-09-19（M-SHARE）：1.2.2 及更早发到朋友圈的老卡只有 pt、没有 viewer=1，还挂在朋友圈里；
    //   不认它的话，朋友点开还是「他自己宠物的头像 + 别人的性格 + 重新测一测」。
    const isViewer = q.viewer === '1' || q.from === 'persona';
    // hero 头像：只在拿到真实宠物头像 URL 时用，避免把本地 icon 塞进圆形头像位；无则 wxml 回退 persona.icon。
    //   访客态用 URL 带进来的那只的头像，绝不回落到 store 里自己的宠物（会张冠李戴）。
    // 参数解码兜一层（2026-09-19 · M-SHARE）：这串参数现在也会从朋友圈卡进来。微信有时已经解过码，
    //   名字里带「%」的再解一次会抛错、整页白掉——解不开就用原样（同 visitor.js 回赠卡名字的做法）。
    const dec = (v) => { const s = String(v || ''); try { return decodeURIComponent(s); } catch (e) { return s; } };
    let petAvatar = '';
    let petName = '';
    let tags = [];
    if (isViewer) {
      const av = q.av ? dec(q.av) : '';
      if (/^https?:/i.test(av)) petAvatar = av;
      petName = q.name ? dec(q.name) : '';
    } else {
      try {
        const my = store.getMyPet();
        if (my && /^https?:/i.test(my.avatar || '')) petAvatar = my.avatar;
        petName = String((my && my.name) || '').trim();
        // 和主页名字下面那排一字不差（pet.js stageTags 同一个判据）
        tags = freshTags(persona.type, my && my.tags).slice(0, 3);
      } catch (e) {}
    }
    const code = getPersona(persona.type) ? String(persona.type).toUpperCase() : '';
    this.setData({
      safeTop: top, persona: persona, petAvatar: petAvatar, petName: petName, isGuess: !isViewer && persona.source === 'ai_guess', fromQuiz: q.from === 'quiz',
      isViewer: isViewer, viewerName: isViewer && q.name ? dec(q.name) : '',
      viewerPetId: isViewer && q.pid ? dec(q.pid) : '',
      personaCode: code, tags: tags, compat: getCompat(persona.type),
    });
    if (isViewer) this._loadPublicRows(); else this._loadRows(true);
    wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
    track('persona_report_view', { source: persona.source, from: q.from || 'room' });
  },

  // 取要展示的人格：宠物房带 pt（房里已按 quiz>AI 初判解析好，原样补全）；
  // 测试完成/直接进 → 读【这一只】的测试结果 > 本地宠物 persona(AI 判断)。绝不写死 ISFP。
  pickPersona(q) {
    if (q.pt) return resolvePersona({ type: q.pt, source: q.guess === '1' ? 'ai_guess' : 'quiz' });
    const quiz = readQuizPersona(myPetId());
    if (quiz && quiz.type) return resolvePersona(Object.assign({}, quiz, { source: 'quiz' }));
    const p = store.getMyPet();
    const raw = p && p.persona;
    return resolvePersona(raw ? Object.assign({ seed: p.name || p.id }, raw) : { seed: (p && p.name) || 'mimi' });
  },

  // 从照护卡编辑页回来：照护卡草稿可能刚改过小习惯 / 怕什么，只把这两行按草稿重摆（别的行手上这份就是最新的）
  onShow() {
    if (!this._rowsLoaded || !this.data.rows) return;
    let d = null;
    try { d = store.getBoarding(this._pid) || null; } catch (e) {}
    const care = careFromDraft(d);
    if (care) this.setData({ rows: withCare(this.data.rows, care) });
  },

  // 主人态：先用手边的（缓存 / 主页那一页手里的服务端资料 / 照护卡草稿 / 本机宠物的招牌动作）秒出，再问一次服务端校正。
  //   🔒 访客态绝不读：那是看别人家宠物，本机这些都是他自己家的。
  _loadRows(askServer) {
    if (this.data.isViewer || !this.data.personaCode) return;
    this._rowsLoaded = true;
    const pid = myPetId();
    this._pid = pid;
    let draft = null;
    try { draft = store.getBoarding(pid) || null; } catch (e) {}
    let rows = null;
    // ① 上次在这页从服务端拿到 / 存完的那份（最新的已知状态）
    try { const c = wx.getStorageSync(ALONG_CACHE + pid); if (c && c.texts) rows = { texts: c.texts, hidden: c.hidden || [] }; } catch (e) {}
    // ② 没有的话，主页那一页手里的服务端资料（同一只才用）
    if (!rows) try {
      const stack = getCurrentPages();
      const prev = stack[stack.length - 2];
      if (prev && prev.route === 'pages/pet/pet' && prev.data && prev.data.pet && prev.data.pet.id === pid && prev._serverProfile) {
        rows = alongUtil.rowsOfPet({ profile: prev._serverProfile, signatureMove: prev.data.pet.signatureMove });
      }
    } catch (e) {}
    // 只有「服务端那份」（缓存 / 主页手里）时才先摆；手边只有照护卡草稿的话，初次见面 / 最爱这些还不知道，
    //   先摆会出默认句、服务端回来再跳成主人的字——等一下服务端（拿不到再用草稿兜底）。
    if (rows) this.setData({ rows: withCare(rows, careFromDraft(draft)), alongReady: true });
    if (!askServer) return;
    const fallback = () => { if (!this.data.alongReady) this.setData({ rows: withCare(this.data.rows, careFromDraft(draft)), alongReady: true }); };
    Promise.resolve().then(() => api.getMe()).then((me) => {
      const pets = (me && Array.isArray(me.pets)) ? me.pets : [];
      const pet = (pid && pets.find((p) => p && p.id === pid)) || null;
      if (!pet) { fallback(); return; }
      this._species = pet.species || '';
      let d = null;
      try { d = store.getBoarding(pid) || null; } catch (e) {}
      this._applyServerRows(pid, pet, careFromDraft(d));
    }).catch(fallback);
  },
  _applyServerRows(pid, pet, care) {
    const rows = withCare(alongUtil.rowsOfPet(pet), care);
    this.setData({ rows: rows, alongReady: true });
    try { wx.setStorageSync(ALONG_CACHE + pid, rows); } catch (e) {}
  },

  // 访客态：朋友主页那一份（公开接口，按主人的开关已经过滤好）。拿不到（单页模式 / 网络）就摆性格默认句。
  _loadPublicRows() {
    const pid = this.data.viewerPetId;
    if (!pid) { this.setData({ alongReady: true }); return; }
    Promise.resolve().then(() => api.getPublicPet(pid)).then((pub) => {
      const al = pub && pub.along;
      this.setData({ rows: al ? { texts: al.rows || {}, hidden: al.hidden || [] } : null, alongReady: true });
    }).catch(() => this.setData({ alongReady: true }));
  },

  // ── 改一行：半屏 ──────────────────────────────────────────────
  onEditRow(e) {
    const key = e && e.detail && e.detail.key;
    const def = alongUtil.rowDef(key);
    if (!def || this.data.isViewer) return;
    const rows = this.data.rows || { texts: {}, hidden: [] };
    const cur = String((rows.texts || {})[key] || '').trim();
    let species = this._species || '';
    if (!species) { try { const my = store.getMyPet(); species = (my && my.id === this._pid && my.species) || ''; } catch (err) {} }
    const labels = alongUtil.chipsFor(key, this.data.personaCode, species);
    const picked = def.multi ? alongUtil.splitLabels(cur) : (cur ? [cur] : []);
    picked.forEach((l) => { if (labels.indexOf(l) < 0) labels.push(l); }); // 自己写过的也摆出来、能点掉
    this._sheetFrom = { text: cur, share: (rows.hidden || []).indexOf(key) < 0 };
    this.setData({
      sheetShow: true,
      sheet: {
        key: key, title: def.title, multi: def.multi, care: !!def.care,
        chips: labels.map((t) => ({ t: t, on: picked.indexOf(t) >= 0 })),
        share: this._sheetFrom.share, hasOwn: !!cur, preview: '', saving: false,
      },
    });
    this._sheetPreview();
    track('persona_along_open', { key: key, own: cur ? 1 : 0 });
  },
  _sheetPicked() { return ((this.data.sheet && this.data.sheet.chips) || []).filter((c) => c.on).map((c) => c.t); },
  _sheetPreview() {
    const sh = this.data.sheet;
    if (!sh) return;
    const text = alongUtil.joinLabels(this._sheetPicked());
    this.setData({ 'sheet.preview': text || alongUtil.defaultText(this.data.personaCode, sh.key) });
  },
  onSheetChip(e) {
    const sh = this.data.sheet;
    const i = +e.currentTarget.dataset.i;
    if (!sh || !sh.chips[i]) return;
    const chips = sh.chips.map((c, j) => (j === i ? { t: c.t, on: !c.on } : (sh.multi ? c : { t: c.t, on: false })));
    this.setData({ 'sheet.chips': chips });
    this._sheetPreview();
  },
  // 自己写一个 → 独立写字页，回来当成一颗选上的 chip（和照护卡「＋ 自定义」一样）
  onSheetWrite() {
    const sh = this.data.sheet;
    const def = sh && alongUtil.rowDef(sh.key);
    if (!def) return;
    wx.navigateTo({
      url: '/pages/post-text/post-text',
      events: {
        done: (res) => {
          const t = String((res && res.text) || '').replace(/[、\n\r]+/g, ' ').trim();
          const cur = this.data.sheet;
          if (!t || !cur || cur.key !== def.key) return;
          const chips = cur.chips.filter((c) => c.t !== t).map((c) => (cur.multi ? c : { t: c.t, on: false }));
          chips.push({ t: t, on: true });
          this.setData({ 'sheet.chips': chips });
          this._sheetPreview();
        },
      },
      success: (r) => {
        if (r && r.eventChannel) r.eventChannel.emit('init', { text: '', title: '自己写一个', placeholder: def.key === 'signature' ? '比如：听到开罐头就跳起来' : '想到什么就写什么', max: def.key === 'signature' ? def.max : 30, multiline: false });
      },
      fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }),
    });
  },
  onSheetShare() { if (this.data.sheet) this.setData({ 'sheet.share': !this.data.sheet.share }); },
  // 用回性格里的说法＝这一行主人的字清空（照护卡那两行也一起清，照护卡上会跟着变——半屏里写着）
  onSheetReset() {
    const sh = this.data.sheet;
    if (!sh) return;
    this.setData({ 'sheet.chips': sh.chips.map((c) => ({ t: c.t, on: false })) });
    this._sheetPreview();
  },
  onSheetClose() { if (!(this.data.sheet && this.data.sheet.saving)) this.setData({ sheetShow: false }); },
  noop() {},
  onSheetSave() {
    const sh = this.data.sheet;
    if (!sh || sh.saving) return;
    const def = alongUtil.rowDef(sh.key);
    const text = alongUtil.joinLabels(this._sheetPicked());
    if (text.length > def.max) { wx.showToast({ title: '有点长了，少挑一两个吧', icon: 'none' }); return; }
    const from = this._sheetFrom || {};
    const change = { key: sh.key };
    if (text !== from.text) change.text = text;
    if (sh.share !== from.share) change.share = sh.share;
    if (change.text === undefined && change.share === undefined) { this.setData({ sheetShow: false }); return; }
    const pid = this._pid || myPetId();
    this.setData({ 'sheet.saving': true });
    alongUtil.saveRow(api, pid, change).then((pet) => {
      // 照护卡草稿跟上（只在这台手机上本来就有草稿时）：不然照护卡编辑页拿旧草稿当最新的，下次一改就把这里的盖回去
      if (change.text !== undefined && def.care) this._syncCareDraft(pid, sh.key, this._sheetPicked());
      if (change.text !== undefined && sh.key === 'signature') this._syncMyPet(pid, text);
      let d = null;
      try { d = store.getBoarding(pid) || null; } catch (e) {}
      this._applyServerRows(pid, pet, careFromDraft(d));
      this.setData({ sheetShow: false, 'sheet.saving': false });
      wx.showToast({ title: '改好啦', icon: 'success' });
      track('persona_along_save', { key: sh.key, own: text ? 1 : 0, share: sh.share ? 1 : 0 });
    }).catch((err) => {
      this.setData({ 'sheet.saving': false });
      wx.showToast({ title: alongUtil.failText(err), icon: 'none', duration: 2400 });
      track('persona_along_fail', { key: sh.key, kind: (err && err.kind) || '' });
    });
  },
  _syncCareDraft(pid, key, picked) {
    try {
      const d = store.getBoarding(pid);
      if (!draftHasContent(d)) return;
      const sel = Object.assign({}, d.sel || {});
      const custom = Object.assign({}, d.custom || {});
      const presets = alongUtil.chipsFor(key, this.data.personaCode, this._species || '');
      sel[key] = picked.slice();
      const extra = (custom[key] || []).slice();
      picked.forEach((l) => { if (presets.indexOf(l) < 0 && extra.indexOf(l) < 0) extra.push(l); });
      custom[key] = extra;
      store.setBoarding(pid, Object.assign({}, d, { sel: sel, custom: custom }));
    } catch (e) {}
  },
  _syncMyPet(pid, text) {
    try {
      const my = store.getMyPet();
      if (my && my.id === pid) store.setMyPet(Object.assign({}, my, { signatureMove: text, _editedAt: Date.now() }));
    } catch (e) {}
  },

  // 看看朋友看到的样子：就是朋友扫码打开的那一页（公开接口按开关过滤过的），主人自己核对
  onPreviewFriend() {
    const pid = this._pid || myPetId();
    if (!pid) return;
    track('persona_along_preview', {});
    wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + encodeURIComponent(pid) + '&from=preview', fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }) });
  },

  // 测一测 / 重新测：进性格测试。用 redirectTo 避免 persona↔quiz 反复堆栈；测完 quiz 再 redirect 回本页。
  onTest() {
    track('persona_quiz_enter', { from: 'persona_report', retake: !this.data.isGuess });
    wx.redirectTo({ url: '/pages/quiz/quiz' });
  },
  // 用 TA 的性格定制周边（转化钩子）
  onShop() { track('product_view', { source: 'persona_report' }); tabNav.goTab('shop'); }, // 商店是底栏标签页（2026-10-20）：switchTab，别的标签页留着（reLaunch 会全清掉、下次切每格又要等）
  // 访客态没有「自己的宠物房」可回。退无可退时回他刚看的那张主页——
  //   ⚠️ 不能落 /pages/home：那一页挂着邀请制大门，还没被邀请的朋友会被直接弹到引导页，
  //      正是这次要修的「点进去被弹走」同款。visitor 是零登录白名单页，永远进得去。
  onBack() {
    const pid = this.data.viewerPetId;
    if (!this.data.isViewer) {
      // 主人态在最底层（朋友从朋友圈「来测测你家宝贝」那张卡直接进测试、测完被 redirect 到这页）（2026-09-19 · M-BACK）：
      //   原来一律送进宠物房——没宝贝的朋友先看到加载遮罩、再被弹回首页说「还没有主页」。按 utils/home-nav.js 回自己家。
      require('../../utils/home-nav').backOrHome();
      return;
    }
    const back = pid ? '/pages/visitor/visitor?petId=' + encodeURIComponent(pid) : '/pages/visitor/visitor';
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: back }) });
  },

  // 分享人格卡（社交货币：测测你家宠物）。回报纯社交，禁解锁/换次数（红线）。
  onShareAppMessage() {
    const p = this.data.persona || {};
    const card = '「' + (p.type || '') + ' · ' + (p.name || '') + '」';
    track('share_to_chat', { source: 'persona', viewer: this.data.isViewer ? 1 : 0 });
    return {
      // 访客看的是别人家的宠物，不能替他说「我家宝贝」。
      title: this.data.isViewer
        ? (this.data.viewerName ? this.data.viewerName + ' 是' + card + '，测测你家的 →' : '这只是' + card + '，测测你家的 →')
        : '我家宝贝是' + card + '，测测你家的 →',
      // 🔁 排 bug 2-5（2026-10-13）：「测测你家的 →」落到测一测，不落首页（首页没有测一测入口）
      path: '/pages/quiz/quiz?from=persona',
      imageUrl: '',
    };
  },
  // 朋友圈（单页模式）：同样晒人格 + 拉朋友来测。query 带 pt 让单页能复原这张人格卡。回报纯社交（红线）
  //   🔴 2026-09-19（M-SHARE · nav-1）：原来 query 只带 pt，朋友点开后这页按【他自己】渲染——头像取的是
  //   他自己宠物的、下面还挂着「重新测一测」，等于给他的宠物安上了分享者那只的性格。
  //   现在和 visitor 进性格报告是同一套参数：viewer=1 + 是哪只（pid / name / av），朋友看到的就是卡上那只。
  onShareTimeline() {
    const p = this.data.persona || {};
    const card = '「' + (p.type || '') + ' · ' + (p.name || '') + '」';
    track('share_to_timeline', { source: 'persona', viewer: this.data.isViewer ? 1 : 0 });
    const q = [];
    if (p.type) {
      let pid = this.data.viewerPetId || '';
      let name = this.data.viewerName || '';
      if (!this.data.isViewer) {
        // 主人自己发：页面上显示的就是 store 里这只（头像同 onLoad 的取法），名字 / id 跟着它走。
        let my = null;
        try { my = store.getMyPet(); } catch (e) {}
        pid = (my && my.id && my.id !== 'mine') ? String(my.id) : myPetId();
        name = String((my && my.name) || '').trim();
      }
      const av = this.data.petAvatar || '';
      q.push('pt=' + encodeURIComponent(p.type), 'viewer=1');
      if (pid) q.push('pid=' + encodeURIComponent(pid));
      if (name) q.push('name=' + encodeURIComponent(name));
      // 只带公网 https 头像、太长的不带（卡片参数越短越稳）；不带时朋友那边显示性格图标，不会张冠李戴。
      if (/^https:\/\//i.test(av) && av.length < 512) q.push('av=' + encodeURIComponent(av));
    }
    q.push('from=persona');
    return {
      title: this.data.isViewer
        ? (this.data.viewerName ? this.data.viewerName + ' 是' + card + '，测测你家的 →' : '这只是' + card + '，测测你家的 →')
        : '我家宝贝是' + card + '，测测你家的 →',
      query: q.join('&'),
      imageUrl: '',
    };
  },
});
