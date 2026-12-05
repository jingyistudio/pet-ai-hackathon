//   养宠数据自动带 健康/基础(只读、去改)；寄养专有的 怎么喂/厕所遛弯/怕什么/怎么安抚 全改成
const api = require('../../utils/api');
const store = require('../../utils/store');
const { request } = require('../../utils/request');
const { track } = require('../../utils/track');
const petSkills = require('../../utils/pet-skills'); // 会的本领（2026-09-18）：和主人主页「加本领」同一张清单、存同一份 pets.profile.skills
//   词表已抽成公共常量 utils/field-chips.js（唯一事实来源，宠物主页「怕什么/怎么哄/怎么喂」用同一批词）——加词只改那里。
const { CARE_GROUPS } = require('../../utils/field-chips');
const fieldChips = require('../../utils/field-chips');
const careNote = require('../../utils/care-note');
const alongUtil = require('../../utils/persona-along');

function val(s) { return String(s || '').trim(); }
function join(parts, sep) { return parts.map(val).filter(Boolean).join(sep || ' · '); }
function labeled(label, value) { value = val(value); return value ? label + '：' + value : ''; }
function profileBasics(profile) {
  profile = profile || {};
  return join([labeled('性别', profile.sex), labeled('生日', profile.birthday), labeled('体重', profile.weight), labeled('绝育', profile.sterilized)], ' · ');
}
function profileCare(profile) {
  profile = profile || {};
  return join([labeled('疫苗/驱虫', profile.vaccine), labeled('过敏/忌口', profile.allergies), labeled('用药', profile.medication), labeled('病史', profile.history), labeled('常去医院', profile.vet)], '\n');
}
// 「养宠数据」录入的健康资料(挂 profile.health 嵌套)优先带入寄养卡；主页旧扁平字段兜底(填一次到处带)。
function unifyProfile(profile) {
  profile = profile || {};
  const h = (profile.health && typeof profile.health === 'object') ? profile.health : {};
  const out = Object.assign({}, profile);
  if (Array.isArray(h.weights) && h.weights.length) {
    const w = h.weights.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).pop();
    if (w && (w.value || w.value === 0)) out.weight = w.value + ' kg';
  }
  if (val(h.allergies)) out.allergies = h.allergies;
  if (val(h.history)) out.history = h.history;
  if (Array.isArray(h.medications) && h.medications.length) out.medication = h.medications.map((m) => [m.name, m.dosage, m.cycle].map(val).filter(Boolean).join(' ')).filter(Boolean).join('；');
  const vs = [].concat(h.vaccines || [], h.deworming || []).filter((r) => r && (val(r.name) || val(r.date)));
  if (vs.length) out.vaccine = vs.slice(0, 4).map((r) => [r.name, r.date].map(val).filter(Boolean).join(' ')).filter(Boolean).join('；');
  if (val(h.vetName) || val(h.vetPhone)) out.vet = [h.vetName, h.vetPhone].map(val).filter(Boolean).join(' ');
  return out;
}

// 同一份词表的页内别名。2026-08-21 改成 let：预设词要按物种换一批——原来那份全是猫狗
//   （「每天遛 1 次」「用猫砂盆」「巧克力」），养蛇的人拿这张卡给朋友看一条都对不上。
//   ⚠️ 只换 presets，key 和结构一个不动，所以已经存过的选择不会失效。
//   一个页面只服务一只宠物，所以放模块级、在 pet 落地时赋一次就够。
let GROUP_DEFS = CARE_GROUPS;
const EMPTY = { feeding: '', forbidden: '', toilet: '', cautions: '', habit: '', feedWhat: '', returnDate: '', note: '' };
function normSel(s) { s = (s && typeof s === 'object') ? s : {}; const o = {}; GROUP_DEFS.forEach((g) => { o[g.key] = Array.isArray(s[g.key]) ? s[g.key].slice() : []; }); return o; }
function fmtYmd(d) { const p = (n) => (n < 10 ? '0' + n : '' + n); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

// 「这张卡有没有正文」：只看主人真的填过的照护内容。
//   🔴 电话【不算】内容（2026-08-07 修）：电话是从「主人信息」自动带出来的，几乎人人都有 →
//      以前 hasContent 里带上它，等于「只要填过电话就永远算有内容」，换设备后一张空卡也会被写回服务端，
//      把主人亲手填的那张整个换掉（后端是顶层浅合并，boarding 整个键被替换）。
//   returnDate 也不算：那只是个日期，单独存在时这张卡对寄养人毫无用处。
const CARD_KEYS = ['feeding', 'forbidden', 'toilet', 'cautions', 'habit', 'feedWhat', 'note'];
function cardHasContent(c) { c = c || {}; return CARD_KEYS.some((k) => val(c[k])); }
// 两张卡「是不是同一张」的比对指纹（含 returnDate，改日期也该算内容变了）
function cardSig(c) { c = c || {}; return CARD_KEYS.concat(['returnDate']).map((k) => val(c[k])).join('|'); }
// 服务端存的是 compose 好的文字（'、' 连接），拆回一个个标签；预设词里没有 '、'，拆得干净。
function splitLabels(s) { return String(s || '').split('、').map((x) => x.trim()).filter(Boolean); }
// 选中的标签 → 拼成给寄养人的文字（喂食/厕所/怕什么·安抚/习惯拼进 card；电话/叮嘱直接编辑）。
//   2026-09-19 抽成纯函数：认领老草稿时也要拿它算「这份草稿拼出来是不是服务端那张」（M-CARE-MIX）。
function composeCard(sel, base) {
  const s = sel || {};
  const arr = (k) => (Array.isArray(s[k]) ? s[k] : []);
  const card = Object.assign({}, base || {});
  card.feeding = arr('feeding').join('、');
  card.forbidden = arr('forbidden').join('、');
  card.toilet = arr('toilet').join('、');
  const p = [];
  if (arr('fears').length) p.push('怕：' + arr('fears').join('、'));
  if (arr('comfort').length) p.push('安抚：' + arr('comfort').join('、'));
  card.cautions = p.join('；');
  card.habit = arr('habit').join('、');
  return card;
}
// 一份本机草稿（{sel, custom, feedWhat, returnDate, note, recapOff}）拼出来的卡
function draftCard(d) { d = d || {}; return composeCard(d.sel, { feedWhat: d.feedWhat || '', returnDate: d.returnDate || '', note: d.note || '' }); }
// 这只宝贝在服务端的照护卡（pets.profile.boarding）；没有就是 null
function remoteCardOf(pet) {
  const prof = (pet && pet.profile && typeof pet.profile === 'object') ? pet.profile : null;
  return (prof && prof.boarding && typeof prof.boarding === 'object') ? prof.boarding : null;
}
const DEFAULT_PET = { id: '', name: '我的宝贝', avatar: '/assets/mimi-avatar.png', personaStr: '', breedAge: '', hasAuto: false };

// 「这只的照护卡改了、还没存上服务端」记号（2026-09-29）：key＝petId → 时间。写成功就清掉。
//   存在手机上而不是页面上：页面关了、小程序重开了都还在，下次打开照护卡据此补存（见 getMe 确认那段）。
// 照护卡里也会出现在朋友看的 TA 的主页上的几组（「怎么跟 TA 相处」，开关和性格页那一行共用 profile.along.share）
const ALONG_CARE_KEYS = ['fears', 'habit', 'comfort', 'toilet'];
const UNSYNCED_KEY = 'mm_board_unsynced';
function unsyncedOf(pid) { try { const m = wx.getStorageSync(UNSYNCED_KEY) || {}; return !!(pid && m[pid]); } catch (e) { return false; } }
function markUnsynced(pid, on) {
  if (!pid) return;
  try { const m = Object.assign({}, wx.getStorageSync(UNSYNCED_KEY) || {}); if (on) m[pid] = Date.now(); else delete m[pid]; wx.setStorageSync(UNSYNCED_KEY, m); } catch (e) {}
}

Page({
  data: {
    safeTop: 20,
    pet: Object.assign({}, DEFAULT_PET),
    groups: [], card: Object.assign({}, EMPTY),
    // 会的本领（2026-09-18 · 挑本领的第二个入口，见 _applySkills）：狗 / 猫、有真宠物时才出这一组
    skillOn: false, skillChips: [],
    owner: { phone: '', wechat: '', backup: '', emergencyVet: '', canTreat: false }, // 从「主人信息」带出(只读,去那改)
    showNote: false,
    aiRecap: '', aiRecapAt: '',
    //   原来会原样出现在朋友看的照护卡上，却没有地方能选「不带」。默认照旧带上。
    //   2026-09-19 care-4：这个选择跟着照护卡存到服务端（boarding.recapOff），按宝贝分开；本机那份只当秒开的缓存。
    recapOn: true,
    alongShare: { fears: true, habit: true, comfort: true, toilet: true }, // 这四组朋友能不能在 TA 的主页上看到（getMe 回来前不出开关：alongOn）
    alongOn: false,
    notes: [], notesNext: '', notesLoading: false,
    // 交接卡·限时二维码 sheet（冷启动§C）
    showHandoff: false,
    ho: { loading: false, token: '', qrImage: '', expiryText: '', daysLeft: -1 },
    hoDays: 7,        // 当前选定有效期(天)：7/14/30 预设，或自定义日期换算出的天数。
                      //   默认 7（2026-08-09 从 14 改，与 lib/boarding.js DEFAULT_DAYS 同批）：
                      //   两处必须一致，否则界面显示的天数和后端真正签发的对不上。
    hoCustomDate: '', // 自定义日期 picker 绑定值(YYYY-MM-DD)；选了自定义 → 三个预设 chip 都不再高亮
    hoMinDate: '', hoMaxDate: '', // 自定义日期 picker 的可选范围：明天 ~ 90 天后(与后端 clampDays 上限一致)
  },

  onLoad(options) {
    options = options || {};
    // 写回服务端的三道闸（2026-08-07 修「换设备后一张空卡覆盖主人亲手填的照护卡」）：
    //   _dirty            = 本次会话用户真的动过内容（点 chip / 改输入框 / 选日期）；
    //   _syncedWithRemote = 我们已经确认「手上这份 = 服务端那份」（服务端本来就没卡，或已从服务端读回来，
    //                       或本地这份和服务端逐字相同）→ 这时再写不会丢东西；
    //   _remoteHasCard    = 服务端到底有没有卡（null=还没问到）。
    // 只要两者都不成立（本地有一份来路不明的旧缓存、而服务端另有一张），就**宁可不写**。
    this._dirty = false;
    this._syncedWithRemote = false;
    this._remoteHasCard = null;
    // 第四道（2026-09-19 M-CARE-MIX）：getMe 还没确认「这一页到底在给哪只做卡」之前，一律不往服务端写。
    //   本机缓存的那只可能早就不是当前这只了——以前就是拿 A 的草稿、趁这段空档写进了 B 的照护卡。
    this._meConfirmed = false;
    // 全封闭邀请制大门：本页有「你也可以做一张」自荐深链可直达(绕过 home/pet)，深链兜底判一次。
    //   ⚠️ 朋友打开的照护卡是 pages/care(白名单·零登录)，不是这页——这里只挡"来做卡的陌生人"，不影响寄养人看卡。
    try { require('../../utils/circle').guardGate('boarding'); } catch (e) {}
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const hoMinDate = fmtYmd(new Date(today.getTime() + 86400000));
    const hoMaxDate = fmtYmd(new Date(today.getTime() + 90 * 86400000));
    this.setData({ safeTop: top, owner: store.getOwner(), hoMinDate, hoMaxDate });
    // 这次在给哪只做卡（2026-09-19 M-CARE-MIX / M-DEEPLINK）：通知「照护卡快到期」或别的页带 ?petId= 进来 → 先当目标，
    //   getMe 回来确认是自己的宝贝才切过去（别人转发的链接 / 旧推送里的 id 不许把当前宝贝切走）；没带就是当前在看的那只。
    this._wantPetId = String(options.petId || '').trim();
    const activeId = (store.getActivePetId && store.getActivePetId()) || '';
    const local = store.getMyPet();
    const targetId = this._wantPetId || activeId || (local && local.id) || '';
    this._loadDraft(targetId); // 只读这只自己的草稿
    // 宠物身份：本地秒显 → getMe 校正。本机缓存的那只不是这次要做卡的那只，就先不摆出来（不然头像名字是 A、草稿是 B）。
    if (local && local.id && local.id === targetId && (local.avatar || local.imageUrl)) this.applyPet(local);
    api.getMe().then((me) => {
      if (!me) return;
      const pets = Array.isArray(me.pets) ? me.pets.filter((p) => p && p.id) : [];
      const byId = (id) => (id ? pets.find((p) => p.id === id) : null) || null;
      let pet = byId(this._wantPetId);
      if (pet) { if (pet.id !== activeId) store.setActivePetId(pet.id); }
      else pet = byId(activeId) || me.pet || null;
      this._adoptLegacyDraft(pets); // 老版本那份不分宝贝的草稿：认清是哪只的才给，其余丢掉
      if (!pet || !pet.id) return;
      if (!this._draftPetId) {
        // 进来时本机不知道是哪只（换了新手机）：人要是已经先点了几下，就把这几下算给这只；没点就读这只自己的草稿
        this._draftPetId = pet.id;
        if (this._dirty) this._persistDraft(); else this._loadDraft(pet.id);
      } else if (pet.id !== this._draftPetId) {
        this._switchPet(pet.id); // 实际是另一只：页面上这份草稿整份换掉，绝不带过去
      } else if (this._legacyAdopted === pet.id && !this._dirty) {
        this._loadDraft(pet.id); // 刚认领了老草稿，给这只摆出来
      }
      this._meConfirmed = true;
      // 上次改了却没存上服务端（关页面时还在排队 / 网络失败）→ 这次把手机上这份当成要存的（见 _snapshotNow 的「没存上」记号）
      if (unsyncedOf(pet.id) && pet.id === this._draftPetId) this._dirty = true;
      if (pet.avatar || pet.imageUrl) this.applyPet(pet);
      this._considerRemoteCard(pet); // 服务端已有的照护卡：本地空就读回来展示，不让空白覆盖它
      this._applyAlongShare(pet);   // 只认 getMe 回来的那只：本地缓存的 pet 可能是旧的
      // 确认之前那次 onShow 的快照被第四道闸挡掉了：现在补排一次（写不写照旧由 _snapshotNow 的几道闸决定）
      this._snapshotBackend();
    }).catch(() => {});
    wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
  },
  // 从「主人信息」编辑回来 → 刷新带出的联系方式 + 快照最新到后端；
  // 顺带从云端补齐（换设备本地为空时找回主人信息，2026-07-04 主人信息上云）——本地有值以本地为准。
  //   ⚠️ 这里的快照【不是】无条件写：_snapshotNow 自己会挡（本次会话没编辑过、又没确认和服务端同源 → 不写）。
  //      以前是无条件写的，于是换手机后哪怕只是从「主人信息」返回一下，服务端整张照护卡就被空白顶掉了。
  onShow() {
    // utils/share.js 劫持了全局 Page()，每次 onShow 都会把朋友圈菜单重新打开 —— 只在 onLoad 里
    //   showShareMenu(['shareAppMessage']) 是拦不住的，必须每次 onShow 主动藏。
    try {
      wx.hideShareMenu && wx.hideShareMenu({ menus: ['shareTimeline'] });
      // 老基础库（<2.11.3）不认 menus 参数会把「转发给朋友」也一起藏掉，这里单独开回来兜底。
      wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
    } catch (e) {}
    this.setData({ owner: store.getOwner() });
    this._snapshotBackend();
    // 从别的页回来（比如从「我的」页那一行、或问候页那条消息点进来又退出去再回来）→ 照看记录刷新一次。第一次进来由 applyPet 拉。
    if (this._shownOnce && this.data.pet && this.data.pet.id) this.fetchNotes(this.data.pet.id, true);
    this._shownOnce = true;
    api.getOwnerContact().then((r) => {
      const c = r && r.contact; if (!c) return;
      const cur = store.getOwner() || {};
      const merged = Object.assign({}, cur);
      let changed = false;
      ['phone', 'wechat', 'backup', 'emergencyVet'].forEach((k) => { if (!merged[k] && c[k]) { merged[k] = c[k]; changed = true; } });
      if (changed) { store.setOwner(merged); this.setData({ owner: merged }); this._snapshotBackend(); }
    }).catch(() => {});
  },

  // 读这只宝贝自己的本机草稿，摆到页面上（M-CARE-MIX：只读这只的，绝不拿「不知道是哪只的」那份凑数）。
  _loadDraft(petId) {
    this._draftPetId = petId || '';
    const saved = store.getBoarding(this._draftPetId) || {};
    this._sel = normSel(saved.sel);
    this._custom = normSel(saved.custom);
    const card = Object.assign({}, EMPTY, { feedWhat: saved.feedWhat || '', returnDate: saved.returnDate || '', note: saved.note || '' });
    this.setData({ card, showNote: !!val(saved.note), recapOn: !saved.recapOff });
    this.setData({ groups: this._buildGroups(), card: this._compose() });
    // 开局本机有没有内容：换手机 / 清缓存 = 空。服务端那份读回来后要用它决定「读回展示」还是「以本机为准」。
    this._localWasEmpty = !cardHasContent(this.data.card);
  },
  // getMe 说这一页其实是另一只（M-CARE-MIX）：上一只的草稿、同步标记、AI 近况、照看记录、交接码全部清掉，换读这一只的。
  _switchPet(petId) {
    clearTimeout(this._snapTimer);
    this._dirty = false; this._syncedWithRemote = false; this._remoteHasCard = null;
    this._remoteRecap = null; this._recapTouched = false;
    this._recapFor = null; this._recapLoadedFor = null; this._notesFor = null;
    this._profileLine = ''; this._careLine = '';
    this.setData({
      pet: Object.assign({}, DEFAULT_PET), aiRecap: '', aiRecapAt: '', notes: [], notesNext: '',
      showHandoff: false, ho: { loading: false, token: '', qrImage: '', expiryText: '', daysLeft: -1 },
    });
    this._loadDraft(petId);
  },
  // 老版本留下的那份不分宝贝的草稿（M-CARE-MIX）：只有 1 只＝就是它的；养多只＝只给服务端那张和它拼出来一模一样的那只，
  //   都对不上就丢掉。服务端每只都有自己那张照护卡，丢的只是这台手机上的缓存——比串到另一只身上安全得多。
  _adoptLegacyDraft(pets) {
    const legacy = store.legacyBoarding && store.legacyBoarding();
    if (!legacy) return;
    let owner = null;
    if (pets.length === 1) owner = pets[0];
    else {
      const lc = draftCard(legacy);
      if (cardHasContent(lc)) owner = pets.find((p) => { const b = remoteCardOf(p); return cardHasContent(b) && cardSig(b) === cardSig(lc); }) || null;
    }
    if (owner && !Object.keys(store.getBoarding(owner.id)).length) {
      store.setBoarding(owner.id, { sel: legacy.sel, custom: legacy.custom, feedWhat: legacy.feedWhat || '', returnDate: legacy.returnDate || '', note: legacy.note || '', recapOff: legacy.recapOff === true });
      this._legacyAdopted = owner.id;
    }
    store.dropLegacyBoarding();
  },

  applyPet(pet) {
    const personaStr = pet.persona
      ? [pet.persona.type, pet.persona.name].filter(Boolean).join(' · ')
      : [pet.personaType, pet.personaName].filter(Boolean).join(' · ');
    GROUP_DEFS = fieldChips.careGroupsFor(pet.species || '');
    const profile = unifyProfile(pet.profile || {});
    const breedAge = [pet.breed, pet.age, profile.weight].filter(Boolean).join(' · ');
    this._profileLine = profileBasics(profile); // 进分享文字，编辑页只显示「已带·去改」
    this._careLine = profileCare(profile);
    this._applySkills(pet);
    this.setData({
      // 预设词按物种换了一批（GROUP_DEFS），chips 要跟着重摆——以前这里不重摆，要等点一下才换成这只的词（2026-09-19）
      groups: this._buildGroups(),
      pet: {
        id: pet.id || '', name: pet.name || '我的宝贝',
        avatar: pet.avatar || pet.imageUrl || '/assets/mimi-avatar.png',
        personaStr, breedAge, hasAuto: !!(this._profileLine || this._careLine),
      },
    });
    if (pet.id) this.fetchRecap(pet.id);
    if (pet.id) this.fetchNotes(pet.id);
  },

  //   老后端还没有这个接口 → 请求失败 → notes 保持空，这一块整块不出，不打扰。
  fetchNotes(petId, force) {
    if (!petId) return;
    if (!force && this._notesFor === petId) return;
    this._notesFor = petId;
    api.getOwnerCareNotes(petId).then((r) => {
      if (!r || !r.ok || this._notesFor !== petId) return;
      this.setData({ notes: (r.items || []).map(careNote.noteView), notesNext: r.nextBefore || '' });
    }).catch(() => {});
  },
  onMoreNotes() {
    const pid = this.data.pet && this.data.pet.id;
    const before = this.data.notesNext;
    if (!pid || !before || this.data.notesLoading) return;
    this.setData({ notesLoading: true });
    api.getOwnerCareNotes(pid, before).then((r) => {
      if (!r || !r.ok) { this.setData({ notesLoading: false }); return; }
      this.setData({ notes: (this.data.notes || []).concat((r.items || []).map(careNote.noteView)), notesNext: r.nextBefore || '', notesLoading: false });
    }).catch(() => this.setData({ notesLoading: false }));
  },
  // 藏起来＝照护卡上不再显示（朋友和小助手都看不到），这里还留着、随时放回去。先改界面，没弄成再改回来。
  onToggleNoteHidden(e) {
    const pid = this.data.pet && this.data.pet.id;
    const id = e.currentTarget.dataset.id;
    const row = (this.data.notes || []).find((n) => n.id === id);
    if (!pid || !row) return;
    const hide = !row.hidden;
    const apply = (hidden) => this.setData({ notes: (this.data.notes || []).map((n) => (n.id === id ? Object.assign({}, n, { hidden: hidden }) : n)) });
    apply(hide);
    api.setCareNoteHidden(pid, id, hide).then((r) => {
      if (!r || !r.ok) { apply(!hide); wx.showToast({ title: '没弄成，稍后再试', icon: 'none' }); return; }
      wx.showToast({ title: hide ? '藏起来了，照护卡上不再显示' : '放回去了', icon: 'none' });
    }).catch(() => { apply(!hide); wx.showToast({ title: '没弄成，稍后再试', icon: 'none' }); });
  },
  // 「AI 近况」放不放进照护卡（1f）：关掉＝照护卡上「最近状态」那段空着，复制出去的文字版也不带。
  onToggleRecap(e) {
    this._recapTouched = true; // 这次亲手拨过：服务端读回来的旧选择不再盖它（care-4）
    this.setData({ recapOn: !!(e && e.detail && e.detail.value) });
    this._save();
  },

  //   填的时候就得知道：两组旁边各一个开关，和性格页那一行是同一个开关（profile.along.share），改一处两边一起变。
  //   照护卡本身给帮忙照看的人，开关不管它。
  _applyAlongShare(pet) {
    const rows = alongUtil.rowsOfPet(pet);
    const share = {};
    ALONG_CARE_KEYS.forEach((k) => { share[k] = rows.hidden.indexOf(k) < 0; });
    this.setData({ alongShare: share, alongOn: !!(pet && pet.id) });
  },
  onToggleAlongShare(e) {
    const key = e.currentTarget.dataset.k;
    const on = !!(e.detail && e.detail.value);
    const pid = this.data.pet && this.data.pet.id;
    if (!pid || ALONG_CARE_KEYS.indexOf(key) < 0) return;
    const before = !on;
    this.setData({ ['alongShare.' + key]: on });
    alongUtil.saveRow(api, pid, { key: key, share: on }).then((pet) => {
      this._applyAlongShare(pet);
      wx.showToast({ title: on ? '朋友来主页也能看到了' : '朋友那边不显示了', icon: 'none' });
      track('persona_along_save', { key: key, share: on ? 1 : 0, from: 'boarding' });
    }).catch((err) => {
      this.setData({ ['alongShare.' + key]: before });
      wx.showToast({ title: alongUtil.failText(err), icon: 'none', duration: 2400 });
    });
  },

  // 服务端那份照护卡（pets.profile.boarding）：决定「能不能往回写」，以及本地空时把它读回来展示。
  //   ⚠️ 只认 getMe 拿回来的那只宠物；本地缓存的 pet 可能是旧的，不能拿它当服务端事实。
  _considerRemoteCard(pet) {
    const b = remoteCardOf(pet);
    this._remoteHasCard = cardHasContent(b);
    // 「AI 近况带不带」以服务端为准（2026-09-19 care-4）：换手机 / 清缓存 / 退出登录后本机那份没了，
    //   以前开关就回到「带」，一加载又把近况写回朋友手里的卡。
    this._remoteRecap = b ? { off: typeof b.recapOff === 'boolean' ? b.recapOff : null, empty: !val(b.recap), text: val(b.recap), has: this._remoteHasCard } : null;
    this._applyRemoteRecapChoice();
    if (!this._remoteHasCard) { this._syncedWithRemote = true; return; } // 服务端没卡 → 写什么都不会丢东西
    if (this._dirty) {
      // 服务端那份还没读回来，用户就已经先点上了。本机开局是空的 = 换设备/清缓存那种情况，
      //   这时直接用「刚点的那一两下」去覆盖整张卡最伤人 → 把服务端那份【并】进来（选项取并集，
      //   输入框以用户刚填的为准），一边都不丢；本机开局本来就有内容则维持原样，用户改的就是眼前这张。
      if (this._localWasEmpty) { this._hydrateFromRemote(b, true); this._save(); }
      return;
    }
    if (cardHasContent(this.data.card)) {
      // 本机也有一份：逐字一样才认「同一张」，此后允许继续同步（比如只是主人电话改了）。
      // 不一样 = 可能是另一台设备上更新过的，谁新谁旧我们判断不了 → 先不写，等用户真的编辑一次再说。
      if (cardSig(this.data.card) === cardSig(b)) this._syncedWithRemote = true;
      return;
    }
    this._hydrateFromRemote(b);
    this._syncedWithRemote = true;
  },
  //   而不是一张空白（更不会被空白覆盖）。没在预设词表里的词自动补成「自定义」chip，不会丢。
  //   反解不标脏：用户点了任意一个 chip 才算这次会话真的在编辑。
  //   merge=true 时保留本机已有的选项/已填文字（并集），只补服务端多出来的部分。
  _hydrateFromRemote(b, merge) {
    const sel = merge ? normSel(this._sel) : normSel(null);
    const custom = merge ? normSel(this._custom) : normSel(null);
    const put = (key, labels) => {
      const def = GROUP_DEFS.find((g) => g.key === key) || {};
      labels.forEach((l) => {
        if (sel[key].indexOf(l) < 0) sel[key].push(l);
        if ((def.presets || []).indexOf(l) < 0 && custom[key].indexOf(l) < 0) custom[key].push(l);
      });
    };
    put('feeding', splitLabels(b.feeding));
    put('forbidden', splitLabels(b.forbidden));
    put('toilet', splitLabels(b.toilet));
    put('habit', splitLabels(b.habit));
    // cautions 是「怕：… ；安抚：…」两段拼起来的（见 _compose），按同样的规则拆回去
    String(b.cautions || '').split('；').forEach((seg) => {
      seg = String(seg).trim(); if (!seg) return;
      if (seg.indexOf('怕：') === 0) put('fears', splitLabels(seg.slice(2)));
      else if (seg.indexOf('安抚：') === 0) put('comfort', splitLabels(seg.slice(3)));
    });
    this._sel = sel; this._custom = custom;
    const cur = this.data.card || {};
    const pick = (k) => (merge && val(cur[k]) ? cur[k] : (b[k] || ''));
    // 先把三个直填字段落进 data，_compose 读的是 this.data.card（setData 对 this.data 是同步生效的）
    this.setData({ card: Object.assign({}, cur, { feedWhat: pick('feedWhat'), returnDate: pick('returnDate'), note: pick('note') }) });
    this.setData({ groups: this._buildGroups(), card: this._compose(), showNote: this.data.showNote || !!val(this.data.card.note) });
  },

  // 2026-09-19 M-CARE-MIX：回来时核对还是不是这只（先后顺序一乱，上一只的近况会落到这一只、再被写进这一只的卡）；
  //   这只没有近况也要清空，不能留着上一只的。
  fetchRecap(petId) {
    if (this._recapFor === petId) return;
    this._recapFor = petId;
    request('/api/logs/summary?petId=' + encodeURIComponent(petId), {})
      .then((r) => {
        if (this._recapFor !== petId) return;
        this._recapLoadedFor = petId;
        const recap = (r && r.recap) || '';
        this.setData({ aiRecap: recap, aiRecapAt: recap ? ((r && r.at) || '') : '' });
        this._applyRemoteRecapChoice(); // 近况到了才推断得出「主人是不是选了不带」
      })
      .catch(() => {});
  },
  // 服务端记着的「带不带 AI 近况」→ 开关（care-4）。这次亲手拨过就不动它。
  //   新后端存了 recapOff 就照它；老后端存不下这个选择 → 服务端有卡、卡上近况是空的、这只又确实有近况，就当主人选了「不带」。
  //   猜错也只会往「不带」那边偏（更护着隐私），主人最多再手动打开一次。
  _applyRemoteRecapChoice() {
    const rr = this._remoteRecap;
    if (!rr || this._recapTouched) return;
    let off = rr.off;
    if (off === null && rr.has && rr.empty && val(this.data.aiRecap)) off = true;
    if (off === null || this.data.recapOn === !off) return;
    this.setData({ recapOn: !off });
    this._persistDraft(); // 本机缓存跟上；不标脏
  },

  // 分组视图模型：预设 + 用户自定义，标注选中态
  _buildGroups() {
    const s = this._sel || {}; const c = this._custom || {};
    return GROUP_DEFS.map((g) => {
      const labels = (g.presets || []).concat(c[g.key] || []);
      // 选中了、却既不在这只物种的预设里也不在自定义里的（比如换过物种），也要摆出来：
      //   拼进卡里的每个字都得看得见、点得掉（2026-09-19 M-CARE-MIX 顺带）
      (s[g.key] || []).forEach((l) => { if (labels.indexOf(l) < 0) labels.push(l); });
      return { key: g.key, label: g.label, hint: g.hint || '', chips: labels.map((l) => ({ label: l, on: (s[g.key] || []).indexOf(l) >= 0 })) };
    });
  },
  // 选中的标签 → 拼成给寄养人的文字（见顶上 composeCard）
  _compose() { return composeCard(this._sel, this.data.card); },
  // 只有这里会标脏——它的调用方全是用户亲手的动作（点 chip / 加自定义 / 改输入框 / 选日期）。
  _save() { this._dirty = true; this._persistDraft(); this._snapshotBackend(); },
  // 本机草稿只存在这只宝贝名下（M-CARE-MIX）；还不知道是哪只时（_draftPetId 空）不存。
  _persistDraft() {
    const c = this.data.card || {};
    store.setBoarding(this._draftPetId, { sel: this._sel, custom: this._custom, feedWhat: c.feedWhat, returnDate: c.returnDate, note: c.note, recapOff: this.data.recapOn === false });
  },
  // 立即快照（可 await）：照护卡内容马上写到后端(profile.boarding)，不走防抖——生成/换新交接码前必须先落库，
  //   否则生成瞬间店家扫码会看到「主人还没填」。写失败吞掉(resolve 继续)：快照挂了也放行生成，别把用户堵死，
  //   店家端最多暂时看到上一版内容。没内容不写、没部署也不崩。
  _snapshotNow() {
    clearTimeout(this._snapTimer); // 防抖里排队的那次不用再跑
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) return Promise.resolve();
    // 🔴 串卡保护（2026-09-19 M-CARE-MIX）：页面上这份草稿是哪只的，就只准写哪只；getMe 还没确认之前一律不写。
    //    挡的是 onShow 那个 700ms 定时器：以前它会拿上一只的草稿，趁 getMe 刚把宝贝换过来就写进这一只的照护卡。
    if (pid !== this._draftPetId || !this._meConfirmed) return Promise.resolve();
    // 🔴 覆盖保护（见 onLoad 三道闸）：本次会话没编辑过、也还没确认「手上这份就是服务端那份」时，
    //    一律不写。宁可服务端停在上一版，也绝不拿一份可能是空的/旧的本地卡去换掉主人亲手填的那张。
    if (!this._dirty && !this._syncedWithRemote) return Promise.resolve();
    const c = this.data.card || {}; const o = this.data.owner || {};
    if (!cardHasContent(c)) return Promise.resolve(); // 一片空白不写，寄养交接页会显示「主人还没填」
    // 这只的近况还没拉回来：先沿用服务端卡上现有的那段，别拿空串把它冲掉（2026-09-19 care-4：
    //   老后端存不下「不带」，下次进来是按「卡上近况空不空」推断的，冲掉了就会被误当成主人选了不带）
    const recap = this.data.recapOn === false ? ''
      : (this._recapLoadedFor === pid ? (this.data.aiRecap || '') : ((this._remoteRecap && this._remoteRecap.text) || ''));
    // 「带不带」这会儿还说不准（2026-09-19 care-4 复核补）：服务端没记这个选择、卡上近况是空的、这只的近况又还没拉回来
    //   ——等近况回来很可能推断成「不带」。这次就先不写 recapOff：写成 false，新后端会当成主人明确选了「带」，
    //   下次进来开关被翻回「带」，再写一次卡就把拿私密日记写的近况送回朋友手里。
    const rr = this._remoteRecap;
    const recapUnsure = this.data.recapOn !== false && !this._recapTouched && this._recapLoadedFor !== pid
      && !!rr && rr.off === null && rr.has && rr.empty;
    const boarding = {
      basicsLine: this._profileLine || '', careLine: this._careLine || '',
      feeding: c.feeding || '', forbidden: c.forbidden || '', toilet: c.toilet || '',
      cautions: c.cautions || '', habit: c.habit || '', feedWhat: c.feedWhat || '',
      returnDate: c.returnDate || '', note: c.note || '', recap,
      owner: { phone: o.phone || '', wechat: o.wechat || '', backup: o.backup || '', emergencyVet: o.emergencyVet || '', canTreat: !!o.canTreat },
    };
    // 「不带 AI 近况」跟着卡存到服务端（care-4）；老后端不认这个键会丢掉，前端另有推断兜底。说不准时不带这个键（见上）
    if (!recapUnsure) boarding.recapOff = this.data.recapOn === false;
    markUnsynced(pid, true);
    return api.updatePet(pid, { profile: { boarding } })
      // 写成功 → 手上这份就是服务端那份了，之后的同步（比如主人电话改了）可以照常写。
      .then((r) => { this._syncedWithRemote = true; this._remoteHasCard = true; this._retries = 0; markUnsynced(pid, false); return r; })
      // 写失败不打断用户（交接码照发，店家最多看到上一版）：_dirty 不清。
      // 🔴 2026-09-29 以前这里直接吞掉——「照护卡里填了，朋友主页看不到」的一半就在这（另一半是关页面时把排队的那次取消了，见 onUnload）。
      //   现在：隔 2 秒、6 秒各重试一次；还不行就提示一句，手机上记着「没存上」，下次打开照护卡自动补存。
      .catch(() => {
        this._retries = (this._retries || 0) + 1;
        if (this._retries <= 2) { clearTimeout(this._retryTimer); this._retryTimer = setTimeout(() => this._snapshotNow(), this._retries === 1 ? 2000 : 6000); return; }
        this._retries = 0;
        wx.showToast({ title: '照护卡还没存上，下次打开会自动补存', icon: 'none', duration: 2600 });
      });
  },
  // 防抖版（改即存场景用）：700ms 后走上面的立即快照。best-effort。
  _snapshotBackend() {
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) return;
    clearTimeout(this._snapTimer);
    this._snapTimer = setTimeout(() => this._snapshotNow(), 700);
  },

  onToggleChip(e) {
    const g = e.currentTarget.dataset.g; const label = e.currentTarget.dataset.label;
    const arr = (this._sel[g] || []).slice();
    const i = arr.indexOf(label);
    if (i >= 0) arr.splice(i, 1); else arr.push(label);
    this._sel[g] = arr;
    this.setData({ groups: this._buildGroups(), card: this._compose() });
    this._save();
  },
  onAddCustom(e) {
    const g = e.currentTarget.dataset.g;
    wx.showModal({
      title: '加一个', editable: true, placeholderText: '如 怕吸尘器 / 只吃湿粮', confirmText: '加上',
      success: (r) => {
        if (!r.confirm) return;
        const v = String(r.content || '').trim().slice(0, 12);
        if (!v) return;
        const def = GROUP_DEFS.find((x) => x.key === g) || {};
        this._custom[g] = this._custom[g] || [];
        if ((def.presets || []).indexOf(v) < 0 && this._custom[g].indexOf(v) < 0) this._custom[g].push(v);
        this._sel[g] = this._sel[g] || [];
        if (this._sel[g].indexOf(v) < 0) this._sel[g].push(v);
        this.setData({ groups: this._buildGroups(), card: this._compose() });
        this._save();
      },
    });
  },
  onField(e) {
    const k = e.currentTarget.dataset.k;
    const card = Object.assign({}, this.data.card, { [k]: e.detail.value });
    this.setData({ card });
    this._save();
  },
  onShowNote() { this.setData({ showNote: true }); },
  onReturnDate(e) { const card = Object.assign({}, this.data.card, { returnDate: e.detail.value }); this.setData({ card }); this._save(); },
  onGoPetData() { wx.navigateTo({ url: '/pages/petdata/petdata' }); },
  onGoOwner() { wx.navigateTo({ url: '/pages/owner-info/owner-info' }); },

  //   挑本领的第二个入口：做照护卡时主人正在想「帮忙照看的人要知道什么」，「听得懂坐下、等一下」这一刻最有用。
  //   和主人主页右排「加本领」同一张清单、存同一份（pets.profile.skills，后台只收清单里的词、最多 3 样）；
  //   照护卡舞台右边、朋友主页右排、主人主页右排读的都是这一份，这边改了那几处跟着变。
  //   跟这页别的选项一样点了就存、不用按保存（连着点几下只存一次）；
  //   🔴 存没存上以后台回包为准：回的对不上（后台还是老版本、不认这一项）就退回去、说「没挂上」，绝不假装挂好了。
  _applySkills(pet) {
    if (this._skillsTouched) return; // 主人已经在这页点过了：后到的那份（getMe）别把刚点的冲掉
    const saved = petSkills.cleanLabels(Array.isArray(pet.skills) ? pet.skills : (pet.profile && pet.profile.skills));
    const on = !!pet.id && petSkills.supportsSkills(pet.species);
    this._skillsSaved = saved;
    this.setData({ skillOn: on, skillChips: on ? this._skillChipsOf(pet.species, saved) : [] });
  },
  _skillChipsOf(species, picked) {
    const opts = petSkills.skillOptions(species);
    picked.forEach((l) => { if (opts.indexOf(l) < 0) opts.push(l); }); // 以前挑过、后来改了物种的也列出来，好让主人取消
    return opts.map((label) => ({ label, on: picked.indexOf(label) >= 0 }));
  },
  onSkillChip(e) {
    const label = e.currentTarget.dataset.label;
    const chips = this.data.skillChips || [];
    const hit = chips.filter((c) => c.label === label)[0];
    if (!hit) return;
    if (!hit.on && chips.filter((c) => c.on).length >= petSkills.MAX_SKILLS) {
      wx.showToast({ title: '最多挑 3 样，先取消一样', icon: 'none' });
      return;
    }
    this._skillsTouched = true;
    this.setData({ skillChips: chips.map((c) => (c.label === label ? { label: c.label, on: !c.on } : c)) });
    clearTimeout(this._skillTimer);
    this._skillTimer = setTimeout(() => this._saveSkills(), 600);
  },
  _saveSkills() {
    clearTimeout(this._skillTimer); this._skillTimer = null;
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) return;
    const labels = (this.data.skillChips || []).filter((c) => c.on).map((c) => c.label);
    if (labels.join('|') === (this._skillsSaved || []).join('|')) return;
    const seq = (this._skillSeq || 0) + 1; this._skillSeq = seq;
    api.updatePet(pid, { profile: { skills: labels } }).then((r) => {
      const got = r && r.pet && r.pet.profile && r.pet.profile.skills;
      if (!Array.isArray(got) || got.join('|') !== labels.join('|')) throw new Error('skills not stored');
      if (seq > (this._skillOkSeq || 0)) { this._skillOkSeq = seq; this._skillsSaved = labels; }
      // 本地「我的宠物」也记一份：回到主页，右排马上就是新挑的（主页读的是同一个字段）
      try { const mp = store.getMyPet(); if (mp && mp.id === pid) store.setMyPet(Object.assign({}, mp, { skills: labels })); } catch (e) {}
      track('pet_skills_save', { n: labels.length, petId: pid, from: 'boarding' });
    }).catch(() => {
      if (seq !== this._skillSeq) return; // 后面又点过、又存了一次：以最后那次为准
      const saved = this._skillsSaved || [];
      this.setData({ skillChips: (this.data.skillChips || []).map((c) => ({ label: c.label, on: saved.indexOf(c.label) >= 0 })) });
      wx.showToast({ title: '没挂上，等一会儿再试', icon: 'none' });
    });
  },

  // 照护卡纯文本（粘贴给寄养人）。文末带 Moodmold 品牌行做软传播。
  buildText() {
    const p = this.data.pet; const c = this.data.card; const o = this.data.owner || {};
    const ph = (s) => (s && String(s).trim()) || '（主人还没填）';
    const persona = p.personaStr ? ' · ' + p.personaStr : '';
    const breedAge = p.breedAge ? ' · ' + p.breedAge : '';
    const lines = ['━━ ' + p.name + ' 的寄养照护卡 ━━', '', '【宝贝】' + p.name + breedAge + persona];
    if (this._profileLine) lines.push('【基础资料】', this._profileLine);
    if (this._careLine) lines.push('【健康资料】', this._careLine);
    const feed = [val(c.feeding), val(c.feedWhat)].filter(Boolean).join('，');
    lines.push('', '【怎么喂】', feed || '（主人还没填）');
    if (val(c.forbidden)) lines.push('', '【千万别喂】', c.forbidden);
    lines.push('', '【厕所 / 遛弯】', ph(c.toilet), '', '【怕什么 / 怎么安抚】', ph(c.cautions));
    if (val(c.habit)) lines.push('', '【作息 · 习惯】', c.habit);
    const skills = (this.data.skillChips || []).filter((s) => s.on).map((s) => s.label);
    if (skills.length) lines.push('', '【TA 会的本领】', skills.join('、'));
    const em = ['主人电话：' + ph(o.phone)];
    if (val(o.wechat)) em.push('微信：' + o.wechat);
    if (val(o.backup)) em.push('备用联系人：' + o.backup);
    if (val(o.emergencyVet)) em.push('24h 急诊医院：' + o.emergencyVet);
    if (val(c.returnDate)) em.push('主人预计回来：' + c.returnDate);
    if (o.canTreat) em.push('【注意】紧急时可先送医，费用主人承担');
    lines.push('', '【紧急联系】');
    em.forEach((x) => lines.push(x));
    if (c.note && c.note.trim()) lines.push('', '【特别叮嘱】', c.note.trim());
    if (this.data.aiRecap && this.data.recapOn !== false) lines.push('', '【AI 近况小记】', this.data.aiRecap);
    lines.push('', '━━━━━━━━━━', '由 宠小传 生成 · 也给你家宝贝做张专属主页');
    return lines.join('\n');
  },
  onCopy() {
    track('boarding_share', { mode: 'copy' });
    wx.setClipboardData({ data: this.buildText(), success: () => wx.showModal({ title: '照护卡已复制', content: '打开微信，粘贴发送给寄养人就行～', showCancel: false, confirmText: '好的' }) });
  },
  onShareAppMessage() {
    track('boarding_share', { mode: 'wechat' });
    const name = this.data.pet.name || '我的宝贝';
    const img = (this.data.pet.avatar && this.data.pet.avatar.indexOf('http') === 0) ? this.data.pet.avatar : '';
    // 只有生成过【限时交接 token】才分享照护卡本身（限时+可撤销，红线不做永久公开链接）；
    // 没生成过 → 分享落到寄养卡引导页，不带任何可看的照护数据（petId 链接曾等于永久公开主人电话，已堵）。
    // 🔴 必须同时要求【面板正开着】（2026-08-09 修）：原来只看 ho.token，而 onCloseHandoff
    //   只关面板、不清 token —— 于是主人生成过一次卡、把面板关掉之后，这一页右上角
    //   「···→转发」随手发给任何人，发出去的都是那张【带手机号和微信号的照护卡】，
    //   而他以为自己在分享「寄养卡这个功能」。没有任何提示。
    //   微信右上角的转发是系统级手势，全 App 只该有一个含义（发公开的东西）；
    //   要发凭证，只能是用户在面板里明确按下「发给微信好友」那一刻。
    //   两道都上：这里加 open 判定（根本兜底，不依赖清理时机），onCloseHandoff 同批清 token。
    const open = this.data.showHandoff;
    const tok = open && this.data.ho && this.data.ho.token;
    if (tok) return { title: '拜托你照顾一下 ' + name + '（附 TA 的照护卡）', path: '/pages/care/care?token=' + tok, imageUrl: img };
    return { title: '我在用寄养交接卡，你也可以给宝贝做一张', path: '/pkg-shop/boarding/boarding?from=share', imageUrl: img };
  },
  // 本页刻意不写 onShareTimeline：交接卡链接带着限时 token，点开就能看到主人手机号和急诊联系人，
  //   只能一对一发给帮忙看宠的人，一键广播到朋友圈＝把这些直接公开。原来这里是有的（query 里原样带
  //   token），朋友侧 pages/care 也漏着同一个口子，2026-08-07 体检时两边一起收掉。
  //   不写这个函数是根本兜底：全局兜底卡（utils/share.js）不带 token，万一菜单没藏住也泄不出去。

  // ── 交接卡·限时二维码（冷启动§C）───────────────────────────────
  onNoop() {}, // sheet 内部点击不穿透关闭
  // 关面板时把 token 从内存里清掉（2026-08-09）：它是这一页唯一会被微信「转发」手势
  //   顺走的敏感载荷。上面 onShareAppMessage 已经加了「面板开着才发卡」的根本兜底，
  //   这里再清一次是第二道——面板关了就没有任何路径能再把它发出去。
  //   ⚠️ 清的只是本地这一份，卡本身在后端照常有效（要作废走 onRevokeHandoff）；
  //      下次点开面板 onOpenHandoff 会重新 GET 回来，用户看不出差别。
  onCloseHandoff() { this.setData({ showHandoff: false, 'ho.token': '', 'ho.qrImage': '' }); },
  // 打开 sheet：先查是否已有有效交接码，有则直接显示 + 拉二维码，没有则显示「生成」态。
  onOpenHandoff() {
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) { wx.showToast({ title: '先做好宝贝主页再生成交接卡', icon: 'none' }); return; }
    // 先确保照护卡内容已快照到后端（否则店家打开会是「主人还没填」）。
    this._snapshotBackend();
    this.setData({ showHandoff: true, ho: { loading: true, token: '', qrImage: '', expiryText: '', daysLeft: -1 } });
    api.getBoardingToken(pid).then((r) => {
      if (r && r.active && r.token) this._applyHandoffToken(r.token, r.expiresAt);
      else this.setData({ ho: { loading: false, token: '', qrImage: '', expiryText: '', daysLeft: -1 } });
    }).catch(() => this.setData({ 'ho.loading': false }));
  },
  // 有效期：点预设 chip(7/14/30) 或选自定义日期，生成/换新都用当前选定的 hoDays。
  onPickHoDays(e) {
    const d = +(e.currentTarget.dataset.d);
    if (!d) return;
    this.setData({ hoDays: d, hoCustomDate: '' }); // 选预设 → 清掉自定义日期，避免 chip 和日期同时"选中"
  },
  onPickHoDate(e) {
    const v = e.detail.value; // YYYY-MM-DD
    if (!v) return;
    const picked = new Date(v + 'T00:00:00');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = Math.max(1, Math.min(90, Math.round((picked.getTime() - today.getTime()) / 86400000)));
    this.setData({ hoDays: days, hoCustomDate: v });
  },
  onGenHandoff() {
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) return;
    this.setData({ 'ho.loading': true });
    // 先等快照落库再生成 token（_snapshotNow 自吞错误，快照失败也放行生成）。
    this._snapshotNow()
      .then(() => api.createBoardingToken(pid, this.data.hoDays))
      .then((r) => {
        if (r && r.token) this._applyHandoffToken(r.token, r.expiresAt);
        else { this.setData({ 'ho.loading': false }); wx.showToast({ title: '生成失败，稍后再试', icon: 'none' }); }
      })
      .catch(() => { this.setData({ 'ho.loading': false }); wx.showToast({ title: '生成失败，稍后再试', icon: 'none' }); });
  },
  onRegenHandoff() {
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) return;
    wx.showModal({
      title: '换一张新的？', content: '会生成一张 ' + this.data.hoDays + ' 天有效的新交接码，之前发出去的旧码立刻失效——记得把新的重新发一次给对方。', confirmText: '换新', cancelText: '取消',
      success: (m) => {
        if (!m.confirm) return;
        this.setData({ 'ho.loading': true });
        // 同 onGenHandoff：先等快照落库再换新（快照失败也放行）。
        this._snapshotNow()
          .then(() => api.revokeBoardingToken(pid))
          .then(() => api.createBoardingToken(pid, this.data.hoDays))
          .then((r) => { if (r && r.token) this._applyHandoffToken(r.token, r.expiresAt); else this.setData({ 'ho.loading': false }); })
          .catch(() => { this.setData({ 'ho.loading': false }); wx.showToast({ title: '操作失败，稍后再试', icon: 'none' }); });
      },
    });
  },
  onRevokeHandoff() {
    const pid = this.data.pet && this.data.pet.id;
    if (!pid) return;
    wx.showModal({
      title: '作废这张交接卡？', content: '作废后，已经发出去的码 / 链接都打不开了（找不回来）。需要时可重新生成一张。', confirmText: '作废', cancelText: '再想想', confirmColor: '#d65b5b',
      success: (m) => {
        if (!m.confirm) return;
        api.revokeBoardingToken(pid).then(() => {
          this.setData({ ho: { loading: false, token: '', qrImage: '', expiryText: '', daysLeft: -1 } });
          wx.showToast({ title: '已作废', icon: 'none' });
        }).catch(() => wx.showToast({ title: '作废失败，稍后再试', icon: 'none' }));
      },
    });
  },
  // 拿到 token → 算有效期文案 + 拉二维码。
  _applyHandoffToken(token, expiresAt) {
    let expiryText = ''; let daysLeft = -1;
    if (expiresAt) {
      const t = new Date(String(expiresAt).replace(' ', 'T'));
      if (!isNaN(t.getTime())) {
        const p = (n) => (n < 10 ? '0' + n : '' + n);
        expiryText = t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
        daysLeft = Math.max(0, Math.ceil((t.getTime() - Date.now()) / 86400000));
      }
    }
    this.setData({ ho: { loading: false, token: token, qrImage: '', expiryText: expiryText, daysLeft: daysLeft } });
    api.getBoardingQr(token).then((r) => {
      if (r && r.ready && r.qrImage) this.setData({ 'ho.qrImage': r.qrImage });
    }).catch(() => {}); // 二维码拿不到不影响「发给微信好友」
  },
  // 保存二维码到相册（dataURL → 临时文件 → 保存；失败退回预览让用户长按保存）。
  onSaveQr() {
    const dataUrl = this.data.ho && this.data.ho.qrImage;
    if (!dataUrl || dataUrl.indexOf('base64,') < 0) return;
    const base64 = dataUrl.split('base64,')[1];
    const ext = dataUrl.indexOf('image/png') >= 0 ? 'png' : 'jpg';
    const fp = `${wx.env.USER_DATA_PATH}/handoff_qr.${ext}`;
    const fsm = wx.getFileSystemManager();
    fsm.writeFile({
      filePath: fp, data: base64, encoding: 'base64',
      success: () => {
        wx.saveImageToPhotosAlbum({
          filePath: fp,
          success: () => wx.showToast({ title: '已保存到相册', icon: 'none' }),
          fail: () => wx.previewImage({ urls: [fp], fail: () => {} }), // 拒授权/失败 → 预览长按保存
        });
      },
      fail: () => wx.showToast({ title: '保存失败，可截图代替', icon: 'none' }),
    });
  },

  // 🔴 2026-09-29：关页面时排队的那次照护卡写入以前是直接取消的——改完马上点返回，改动就只留在手机上，
  //   主人自己看得到（性格页叠了本机草稿）、朋友主页永远看不到。现在有没存的就立刻写（写不上会记「没存上」，下次打开补存）。
  onUnload() { if (this._dirty) this._snapshotNow(); else clearTimeout(this._snapTimer); clearTimeout(this._retryTimer); if (this._skillTimer) this._saveSkills(); }, // 点完本领马上返回：没等到的那次存盘现在补上
  onHide() { if (this._dirty && this._snapTimer) this._snapshotNow(); }, // 切到别的页 / 小程序退到后台：排队的那次别等了
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/profile/profile' }) }); },
});
