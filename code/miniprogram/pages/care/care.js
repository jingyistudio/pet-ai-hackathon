// 寄养交接卡 sc-care：寄养人/寄养店打开看到的照护卡（零门槛看卡；拿着限时码的朋友可以「记一笔」）。
//   店家场景走【限时交接 token】(冷启动§C)：扫码 scene=token 或链接 ?token=；主人自己预览兼容 ?petId=。
//   拉 api/pet/boarding（🔒只含 profile.boarding 快照 + 身份 + 现算的健康要点 / 照看记录，绝不含私密日记/无关隐私）。
//   token 过期/被主人作废 → 显式「卡已收回」态；未部署/主人没填 → 友好兜底，绝不报错白屏。软传播：底部「也给你家宝贝做一张」。
const api = require('../../utils/api');
const fieldChips = require('../../utils/field-chips');
const { pickAnim } = require('../../utils/petMedia'); // 会动版按平台选 webp(iOS) / gif(安卓)，同首页、访客页
const { getPersona } = require('../../utils/personas'); // 性格卡整块在 components/persona-card 里算，这里只用来决定名字下面那行要不要带性格字
const { lightTap } = require('../../utils/haptics');
const careNote = require('../../utils/care-note');
const { backOrHome } = require('../../utils/home-nav'); // 左上角 ‹ 在最底层时回自己家（2026-09-19 M-BACK）

// 健康要点 → 一行一件事（哪类 · 名字 · 什么时候 / 还剩几天），每行配一个线性图标；「这几天要做的」先摆 3 行。
//   提醒色只分一档：已过期 / 3 天内到期标暖色，其余照常——不做诊断式的红黄绿（医疗红线：只报事实）。
//   h 是后端现算的（lib/pet-facts careHealthFor）；老后端没有 → 全空，「身体」那一段照旧显示做卡那一刻的旧快照。
const HEALTH_ICON = { '疫苗': 'vaccine', '驱虫': 'bug', '护理': 'comb', '在吃的药': 'pill', '过敏 / 忌口': 'alert', '病史': 'clipboard' };
function buildHealthView(h) {
  const out = { rows: [], todo: [], todoMore: 0, vetName: '', vetPhone: '', hasMeds: false };
  if (!h || typeof h !== 'object') return out;
  const md = (ymd) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(ymd || ''); return m ? (+m[1]) + '月' + (+m[2]) + '日' : ''; };
  const push = (k, v, s, warn) => out.rows.push({ k, v, s, warn, icon: HEALTH_ICON[k] || 'stethoscope' });
  const dated = (list, label) => (Array.isArray(list) ? list : []).slice(0, 3).forEach((x) => {
    const when = x.next ? (x.due || ('下次 ' + md(x.next))) : (x.date ? md(x.date) + '做的' : '');
    push(label, x.name || label, when, x.days != null && x.days <= 3);
  });
  dated(h.vaccines, '疫苗');
  dated(h.deworming, '驱虫');
  dated(h.cares, '护理');
  const meds = Array.isArray(h.meds) ? h.meds : [];
  meds.slice(0, 4).forEach((m) => push('在吃的药', [m.name, m.dosage].filter(Boolean).join(' '), m.cycle || '', false));
  if (h.allergies) push('过敏 / 忌口', h.allergies, '', false);
  if (h.history) push('病史', h.history, '', false);
  out.hasMeds = meds.length > 0;
  const vet = h.vet || {};
  out.vetName = vet.name || '';
  out.vetPhone = vet.phone || '';
  const todo = Array.isArray(h.todo) ? h.todo : [];
  // tag：只给「写的是日期」的那几条补一句明天 / 后天（「已过期 2 天」「今天到期」字里已经说了，不重复）
  const TAG = { 1: '明天', 2: '后天', 3: '3 天后' };
  out.todo = todo.slice(0, 3).map((t) => ({ text: t.text, warn: t.days != null && t.days <= 3, tag: TAG[t.days] || '' }));
  out.todoMore = Math.max(0, todo.length - 3);
  return out;
}
const { normalizeSkills, skillLine } = require('../../utils/pet-skills');

// 后端 expiresAt（token 路才有）→「X月X日」；解析不了就不显示，绝不报错。
function fmtExpiry(v) {
  if (!v) return '';
  const t = new Date(String(v).replace(' ', 'T'));
  if (isNaN(t.getTime())) return '';
  return (t.getMonth() + 1) + '月' + t.getDate() + '日';
}

// 从交接卡响应里解析出人格四字母代号：优先显式字段，退回从 persona 串里抓四字母（"INFP · 敏感小诗人"→INFP）；
// 不是 8 型之一就返回空 → 「性格」那一格不出，绝不显示半张卡。personas.js 已随小程序打包，寄养人本地即可算全套。
function derivePersonaType(r) {
  let t = String((r && r.personaType) || '').trim().toUpperCase();
  if (!getPersona(t)) {
    const m = String((r && r.persona) || '').match(/[A-Za-z]{4}/);
    t = m ? m[0].toUpperCase() : '';
  }
  return getPersona(t) ? t : '';
}

// 把「性别：男 · 生日：… · 体重：… · 绝育：…」拆成 k/v；某段没冒号就整段当值。
function parseBasics(line) {
  const out = [];
  String(line || '').split(/\s*·\s*/).forEach((seg) => {
    seg = seg.trim();
    if (!seg) return;
    const i = seg.search(/：|:/);
    if (i > 0) out.push({ k: seg.slice(0, i).trim(), v: seg.slice(i + 1).trim() });
    else out.push({ k: '', v: seg });
  });
  return out.filter((x) => x.v);
}
// 名字下面一行：品种年龄（没有性格类型时再带上那串性格字）+ 性别 / 生日 / 体重 / 绝育，一行说完。
function factLineOf(parts, basics) {
  const SEX = { '男': '男孩', '女': '女孩', '公': '男孩', '母': '女孩' };
  const vals = (basics || []).map((x) => (x.k === '性别' ? (SEX[x.v] || x.v) : (x.k === '生日' ? '生日 ' + x.v : x.v)));
  return parts.concat(vals).filter(Boolean).join(' · ');
}
function splitCautions(t) {
  const s = String(t || '').trim();
  const fear = /怕[：:]\s*([^；;]+)/.exec(s);
  const soothe = /安抚[：:]\s*([^；;]+)/.exec(s);
  if (fear || soothe) return { fear: fear ? fear[1].trim() : '', soothe: soothe ? soothe[1].trim() : '' };
  return { fear: s, soothe: '' };
}
// 「厕所 / 遛弯」那一条的图标按物种换（小标题的字由 field-chips.careLabelFor 按物种给）
const TOILET_ICON = { dog: 'paw', turtle: 'droplet', fish: 'droplet' };

//   名字 +「这几天要做的」下面一排：照顾 / 身体 / 记录 / 急事 / 性格，一次只看一段；段里是图标小圆 + 小标题 + 正文（和性格卡「相处」同一种样子）。
//   · 有时效的事（这几天要做的）放在切换条上面，切到哪段都看得到；「千万别喂」是默认那段第一条。
//   · 一段没内容就不出那一格：老后端没有照看记录 → 没有「记录」；不是 8 型之一 → 没有「性格」；身体一个字都没有 → 没有「身体」。
//   · 切段时如果切换条已经滑出屏幕上沿，把它滚回顶上，新那段从头看（不然短段一换，人停在页面半中间）。
const SEG_ALL = [
  { k: 'care', t: '照顾' }, { k: 'health', t: '身体' }, { k: 'notes', t: '记录' }, { k: 'em', t: '急事' }, { k: 'persona', t: '性格' },
];
function buildSegs(d, cur) {
  const has = {
    care: true,
    health: !!((d.hasHealth && (d.healthRows.length || d.vetName || d.vetPhone)) || (d.b && (d.b.careLine || d.b.recap))),
    notes: !!d.hasNotes,
    em: true,
    persona: !!d.personaType,
  };
  const list = SEG_ALL.filter((s) => has[s.k]);
  const seg = list.some((s) => s.k === cur) ? cur : 'care';
  // 每一格自带 on（wx:for 项的样式只看自己的属性，外部变量变了不会重渲染——见 memory wechat-wxfor-external-array）
  return { seg, segs: list.map((s) => ({ k: s.k, t: s.t, on: s.k === seg })) };
}

// 本领：主人在自己主页右排「加本领」里从清单挑的最拿手几样（坐下 / 握手 / 作揖…），舞台右边竖排，样子和主人页右排一模一样的圆形小钮。
//   清单、图标、最多 3 样、点了说的那句都在 utils/pet-skills.js（主人主页 / 朋友主页 / 这里三处共用一份）。
//   后台 api/pet/boarding.js 只带清单里的词；没挑＝空数组，整块不显示。

//   ① 点 TA：轻轻晃一下 + 身体两边冒几颗爪印（和朋友主页「摸摸」同一套素材、同一种晃法），手机轻震一下。
//   ② 点本领圆钮：TA 蹦一下 + 圆钮左边冒一句「我会握手哦」，1.8 秒后自己收起。
//   ③ 头顶气泡（这页唯一的主入口）：进页 2.6 秒后轻轻跳两下；点过 TA 之后再跳一下，把人引到「问问 ›」。
//      点过一次气泡（进过小助手）就再也不跳——这台手机记住，下次打开别的照护卡也不跳。
//      主人自己预览（没有限时码，气泡点了没反应）不跳：跳了等于骗人去点一个点不开的东西。
//   点 TA 的反应绝不碰气泡里的字：气泡永远是「怎么喂我、怕什么 · 问问 ›」，入口不会被换掉。
const STAGE = {
  nudgeFirst: 2600,  // 进页多久气泡第一次跳（先让人看清 TA，再引到气泡）
  nudgeAfterTap: 700, // 点完 TA、晃完再跳（晃 .62s）
  nudgeGap: 4000,    // 两次跳至少隔这么久：连点 TA 时气泡不跟着抖个不停
  react: 800,        // 晃 / 蹦 播完收回 class
  parts: 1300,       // 爪印飘完清掉
  say: 1800,         // 「我会握手哦」停留多久
};
const ASKED_KEY = 'care_ask_tapped'; // 这台手机点过照护卡气泡没有（点过就不再跳）
function askedBefore() { try { return !!wx.getStorageSync(ASKED_KEY); } catch (e) { return false; } }
const PART_ICON = { pet: '/assets/social-ill-paw.png', skill: '/assets/mm-p5-energy-star-v5.png' }; // 现成的，主包里本来就有


Page({
  data: {
    safeTop: 20,
    token: '', petId: '',
    loading: true, loadError: false, ready: false, expired: false,
    name: '', avatar: '', breedAge: '', persona: '', bio: '', b: null,
    toiletLabel: '厕所 / 遛弯',   // 按物种换（见 _applyCard）；先给猫狗口径当默认，加载前不留空标题
    toiletIcon: 'litter',
    factLine: '',           // 名字下面一行：品种 · 年龄 · 性别 · 体重 · 绝育
    fear: '', soothe: '',   // 「怕什么」「怎么安抚」拆成两条
    personaType: '',        // 8 型代号，交给 <persona-card>（性格卡 + 相处三段都在组件里算）
    expiryText: '', // 「X月X日」，名字上面「主人托付照顾 · X月X日前有效」；petId 预览无此值不显示
    // 舞台上的会动版（2026-09-14 照护卡改成会动的主页）：主人做过会动版、后端随卡带回 idleWebp / idleGif 才有；
    //   没有就只站静态形象，页面照样完整。animReady＝会动版下载好了，静态底图淡出（同首页 .hc-pet-base / .hc-pet-anim）。
    anim: '', animReady: false,
    baseFail: false,  // 底层那张会动图首帧（utils/pet-base.wxs 按出片命名推出来）没加载出来 → 退回形象图（2026-10-14）
    skills: [],             // 本领圆钮：[{label, icon}]，最多 3 样；空＝整块不显示
    petReact: '',           // 点 TA / 点本领时 TA 做哪个动作：'' / wiggle（晃）/ hop（蹦）
    particles: [],          // 从 TA 身上冒出来的小图标
    nudge: 0,               // 气泡轻跳：1 / 2 交替换 class 重播一次；0＝从没跳过
    skillSay: null,         // 本领圆钮左边那句 {i, text, tick}
    //   老后端没有这几样 → hasHealth / hasNotes 都是 false：「身体」照旧显示旧快照，也没有「记录」那一格（接口还不在）。
    hasHealth: false, healthRows: [], todo: [], todoMore: 0, vetName: '', vetPhone: '', hasMeds: false, species: '',
    hasNotes: false, notes: [], notesAll: false,
    sheet: { open: false, groups: [], text: '', label: '', saving: false }, // 「记一笔」半屏
    labelChips: [],
    seg: 'care', segs: [],  // C3 分段切换：当前那一段 + 这张卡有的那几格
    segFloat: false,        // 往下滑过切换条 → 顶上浮出一条小切换条（见 onBodyScroll），长的一段看到一半也能换
    scrollTop: 0,           // 从浮着的切换条换段时，把新那段滚回开头用
  },

  onLoad(options) {
    options = options || {};
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    // 扫码进来 scene = 限时交接 token；链接 ?token= 亦然。petId 仅主人自己预览/旧分享兼容。
    const token = String(options.token || options.scene || '').trim();
    const petId = String(options.petId || '').trim();
    this.setData({ safeTop: top, token, petId });
    wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
    if (!token && !petId) { this.setData({ loading: false, loadError: true }); return; }
    this.load();
  },

  // 🔴 关朋友圈必须放在 onShow，只在 onLoad 关是没用的：utils/share.js 劫持了全局 Page()，
  //    每次 onShow 都会重新 showShareMenu(['shareAppMessage','shareTimeline']) 把朋友圈打回来。
  //    这张卡的链接带着限时交接 token，点开就能看到主人手机号和急诊联系人 —— 只能一对一发给
  //    帮忙看宠的人，绝不能一键广播到朋友圈。（主人侧 pages/boarding 当时其实漏着同一个口子——
  //    它写了 onShareTimeline 且 query 里原样带 token，2026-08-07 体检时两边一起收掉。）
  //    另：本页刻意不写 onShareTimeline，全局兜底卡不带 token，万一菜单没藏住也泄不出去。
  onShow() {
    try {
      wx.hideShareMenu && wx.hideShareMenu({ menus: ['shareTimeline'] });
      // 老基础库（<2.11.3）不认 menus 参数会把「转发给朋友」也一起藏掉，这里再单独开回来兜底。
      wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
    } catch (e) {}
  },

  load() {
    const { token, petId } = this.data;
    this.setData({ loading: true, loadError: false, expired: false });
    api.getBoardingCard(token ? { token: token } : { petId: petId })
      .then((r) => this._applyCard(r))
      .catch(() => this.setData({ loading: false, loadError: true }));
  },
  // 接口回来的一张卡 → 页面数据（单独拎出来：开发者工具里可以直接喂一张卡看各种情况，不用真造一张交接卡）
  _applyCard(r) {
    if (!r) { this.setData({ loading: false, loadError: true }); return; }
    if (r.expired) { this.setData({ loading: false, ready: false, expired: true }); return; } // token 过期/作废
    if (!r.ready) { this.setData({ loading: false, ready: false, name: r.name || 'TA' }); return; } // 主人还没填
    const type = derivePersonaType(r);
    const b = r.boarding || {};
    const breedAge = r.breedAge || '';
    const persona = r.persona || '';
    const species = r.species || '';
    const cau = splitCautions(b.cautions);
    const hv = buildHealthView(r.health);
    const d = {
      loading: false, ready: true, name: r.name || 'TA', avatar: r.avatar || '', breedAge, persona, bio: r.bio || '', b,
      factLine: factLineOf([breedAge, type ? '' : persona], parseBasics(b.basicsLine)),
      fear: cau.fear, soothe: cau.soothe, personaType: type, species,
      // 分组标题按物种：鱼和蛇没有「厕所 / 遛弯」（后端 2026-08-21 起随卡带回 species）
      toiletLabel: fieldChips.careLabelFor(species, 'toilet') || '厕所 / 遛弯',
      toiletIcon: TOILET_ICON[species] || 'litter',
      expiryText: fmtExpiry(r.expiresAt),
      skills: normalizeSkills(r.skills),
      anim: (r.idleWebp || r.idleGif) ? pickAnim(r.idleWebp || '', r.idleGif || '') : '',
      animReady: false, baseFail: false,
      hasHealth: !!(r.health && typeof r.health === 'object'), healthRows: hv.rows, todo: hv.todo, todoMore: hv.todoMore,
      vetName: hv.vetName, vetPhone: hv.vetPhone, hasMeds: hv.hasMeds,
      hasNotes: Array.isArray(r.notes), notes: Array.isArray(r.notes) ? r.notes.map(careNote.noteView) : [], notesAll: false,
    };
    Object.assign(d, buildSegs(d, this.data.seg));
    this._segAt = null; // 切换条上面的东西变了（重试 / 换卡）→ 下次滑动重新量
    this.setData(d);
    this._armNudge(STAGE.nudgeFirst);
  },
  onRetry() { if (this.data.token || this.data.petId) this.load(); },
  // 会动版下载好了 → 盖上、静态底图淡出；下载失败 → 丢掉会动版，只留静态形象（绝不留空白舞台）。
  onAnimLoad() { this.setData({ animReady: true }); },
  // 底层首帧没加载出来（老宠物没存首帧）→ 退回形象图，不空着
  // 只认当前在要的那张：空地址那一下不算（2026-10-19，同首页）
  onBaseErr(e) { const src = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.src) || ''; if (src && !this.data.baseFail) this.setData({ baseFail: true }); },
  onAnimError() { this.setData({ anim: '', animReady: false }); },

  // ── C3 分段切换 ──
  //   切换条在页面里（.cc-seg）；往下滑到它钻进顶栏那一带之后，顶上浮出一条同样的小切换条（.cc-fbar，和朋友主页滑动顶栏同一个做法），
  //   长的一段（性格）看到一半也能直接换。从浮着的那条换段 → 把页面滚到「页面里那条切换条正好藏在浮条底下」，新那段从开头看。
  onSeg(e) {
    const k = e.currentTarget.dataset.k;
    if (!k || k === this.data.seg) return;
    this.setData(buildSegs(this.data, k));
    if (!this.data.segFloat || this._segAt == null) return; // 切换条还在眼前：不动页面
    // scroll-top 设成和上次一样的数不会再滚（人中间自己滑过也一样）→ 每次交替差 1px，保证一定生效
    this._stFlip = !this._stFlip;
    this.setData({ scrollTop: Math.max(0, this._segAt - this.data.safeTop) + (this._stFlip ? 1 : 0) });
  },
  onBodyScroll(e) {
    const y = (e && e.detail && e.detail.scrollTop) || 0;
    if (!this.data.ready) return;
    if (this._segAt == null) { if (!this._segMeasuring) this._measureSeg(y); return; }
    const on = y > this._segAt - this._fbarBottom();
    if (on !== this.data.segFloat) this.setData({ segFloat: on });
  },
  _fbarBottom() { return this.data.safeTop + 44; },
  // 量页面里那条切换条离页面顶多远（和滑动距离同一刻量，别拿回调之前的 y 去加——同朋友主页 _measureNav）
  _measureSeg(y) {
    this._segMeasuring = true;
    wx.createSelectorQuery().in(this)
      .select('.cc-seg').boundingClientRect()
      .select('.care-body').scrollOffset()
      .exec((res) => {
        this._segMeasuring = false;
        const r = res && res[0]; const s = res && res[1];
        if (!r || !r.height) return; // 还没渲染出来：下次滑动再量
        this._segAt = Math.round(r.top + ((s && s.scrollTop != null) ? s.scrollTop : y));
      });
  },

  onCall() { const p = this.data.b && this.data.b.owner && this.data.b.owner.phone; if (p) wx.makePhoneCall({ phoneNumber: String(p), fail: () => {} }); },
  onCopyWx() { const w = this.data.b && this.data.b.owner && this.data.b.owner.wechat; if (w) wx.setClipboardData({ data: String(w), success: () => wx.showToast({ title: '微信号已复制', icon: 'none' }) }); },
  onCallVet() { const p = this.data.vetPhone; if (p) wx.makePhoneCall({ phoneNumber: String(p), fail: () => {} }); },
  onToggleNotesAll() { this.setData({ notesAll: !this.data.notesAll }); },
  onMakeOwn() { wx.reLaunch({ url: '/pages/home/home?from=care' }); },
  // 问问 TA 的小助手（寄养 AI 沙箱）：带 token 进对话页；只答卡上已有信息、绝不读私密日记。
  //   点过一次 → 这台手机记住，气泡以后不再跳（见上面 STAGE 抬头）。
  //   2026-09-19 care-5：名字、头像、主人电话、急诊电话直接交给小助手页（eventChannel），它就不用再拉一遍整张卡——
  //   以前每点一次「问问」，后台就多记一次「照护卡被打开」，主人那边的打开数被抬高、第一期要看的比例也跟着失真。
  //   这张卡还开着没，小助手每次提问后端都会实时再判一次，不靠这里。
  onAskAI() {
    const token = this.data.token;
    if (!token) return;
    this._asked = true;
    clearTimeout(this._nudgeT);
    try { wx.setStorageSync(ASKED_KEY, 1); } catch (e) {}
    const owner = (this.data.b && this.data.b.owner && typeof this.data.b.owner === 'object') ? this.data.b.owner : {};
    const card = { token, name: this.data.name || 'TA', avatar: this.data.avatar || '', phone: owner.phone || '', emergencyVet: owner.emergencyVet || '' };
    wx.navigateTo({
      url: '/pages/care-ask/care-ask?token=' + token + '&from=card',
      success: (res) => { try { if (res && res.eventChannel) res.eventChannel.emit('card', card); } catch (e) {} },
      // 页面叠满 10 层时 navigateTo 会失败 → 原地换成小助手页（收不到上面那份，它会自己拉卡）
      fail: () => wx.redirectTo({ url: '/pages/care-ask/care-ask?token=' + token, fail: () => {} }),
    });
  },

  // ① 点 TA：晃一下 + 冒爪印 + 轻震；晃完气泡跳一下（有限时码、没点过气泡、离上次跳够久才跳）
  onPetTap() {
    lightTap();
    this._react('wiggle');
    this._emit('pet', 5);
    this._armNudge(STAGE.nudgeAfterTap);
  },
  // ② 点本领圆钮：TA 蹦一下 + 圆钮左边冒一句「我会握手哦」
  onSkillTap(e) {
    const i = Number(e.currentTarget.dataset.i) || 0;
    const sk = (this.data.skills || [])[i];
    if (!sk) return;
    lightTap();
    this._react('hop');
    this._emit('skill', 4);
    const tick = ((this.data.skillSay && this.data.skillSay.tick) || 0) + 1;
    this.setData({ skillSay: { i, text: skillLine(sk.label), tick } });
    clearTimeout(this._sayT);
    this._sayT = setTimeout(() => this.setData({ skillSay: null }), STAGE.say);
  },
  // 先清掉再下一帧加回：连点也能从头再播一遍
  _react(kind) {
    clearTimeout(this._reactT);
    this.setData({ petReact: '' });
    wx.nextTick(() => {
      this.setData({ petReact: kind });
      this._reactT = setTimeout(() => this.setData({ petReact: '' }), STAGE.react);
    });
  },
  _emit(kind, n) {
    this._pid = (this._pid || 0) + 1;
    const parts = [];
    for (let k = 0; k < n; k++) {
      parts.push({
        id: this._pid * 100 + k,
        icon: PART_ICON[kind],
        // 左右两侧轮流冒（20%~32% / 62%~74%），往外飘一点：从 TA 身边升起来，不从脸上飘过去挡住眼睛，也碰不到右边的本领圆钮
        left: k % 2 ? 62 + Math.round(Math.random() * 12) : 20 + Math.round(Math.random() * 12),
        dx: (k % 2 ? 1 : -1) * Math.round(4 + Math.random() * 12),
        delay: k * 80,
        size: 20 + Math.round(Math.random() * 10),   // 20~30px
      });
    }
    this.setData({ particles: parts });
    clearTimeout(this._partT);
    this._partT = setTimeout(() => this.setData({ particles: [] }), STAGE.parts);
  },
  // 气泡轻跳一次（1 / 2 交替换 class 才会重播）。条件：有限时码（气泡点得开）、这台手机没点过气泡、离上次跳够久。
  _armNudge(ms) {
    clearTimeout(this._nudgeT);
    this._nudgeT = setTimeout(() => {
      if (this._dead || !this.data.token || this._asked || askedBefore()) return;
      const now = Date.now();
      if (this._nudgeAt && now - this._nudgeAt < STAGE.nudgeGap) return;
      this._nudgeAt = now;
      this.setData({ nudge: this.data.nudge === 1 ? 2 : 1 });
    }, ms);
  },
  onUnload() {
    this._dead = true;
    clearTimeout(this._nudgeT); clearTimeout(this._reactT); clearTimeout(this._partT); clearTimeout(this._sayT);
  },

  // 放进「我帮看的」(NEXT-2)：点了才登录(onLoad 保持零登录)。先一句大白话说明，确认后静默用微信身份记住这只。
  //   生产走 callContainer 会自动带上微信身份(x-wx-openid)，无需弹窗登录；失败温柔 toast、不阻断看卡。
  onWatch() {
    const token = this.data.token;
    if (!token) return;
    wx.showModal({
      title: '放进「我帮看的」',
      content: '需要用你的微信账号记住这只，方便下次直接在「我的」页找到，随时可以移除。',
      confirmText: '好的', cancelText: '再想想',
      success: (m) => {
        if (!m.confirm) return;
        api.watchPet(token).then((r) => {
          if (r && r.ok) wx.showToast({ title: '好了，去「我的」页就能找到 TA', icon: 'none' });
          else if (r && r.reason === 'expired') wx.showToast({ title: '这张卡到期了', icon: 'none' });
          else wx.showToast({ title: '没弄成，稍后再试', icon: 'none' });
        }).catch(() => wx.showToast({ title: '没弄成，稍后再试', icon: 'none' }));
      },
    });
  },
  // 从聊天卡片 / 扫码直接打开时这页在最底层：有宝贝的人回自己的宠物房，没有的去首页（2026-09-19 M-BACK，
  //   以前一律去首页，有宝贝的人要先看 2.4 秒介绍页）。
  onBack() { backOrHome(); },

  //   只有拿着限时交接卡（token）才能记；主人自己预览时不出这个按钮。
  onOpenNote() {
    if (!this.data.token) return;
    const label = careNote.savedLabel() || '朋友';
    this._picked = {};
    this.setData({
      sheet: { open: true, groups: careNote.sheetGroups({ species: this.data.species, hasMeds: this.data.hasMeds, picked: {} }), text: '', label: label, saving: false },
      labelChips: careNote.LABEL_PRESETS.map((l) => ({ t: l, on: l === label })),
    });
  },
  onCloseNote() { if (!this.data.sheet.saving) this.setData({ 'sheet.open': false }); },
  onNoop() {}, // 半屏里的点击不穿透到蒙版
  onPickNote(e) {
    const d = e.currentTarget.dataset;
    this._picked = careNote.togglePick(this._picked, d.k, d.v);
    this.setData({ 'sheet.groups': careNote.sheetGroups({ species: this.data.species, hasMeds: this.data.hasMeds, picked: this._picked }) });
  },
  onNoteText(e) { this.setData({ 'sheet.text': e.detail.value }); },
  onPickLabel(e) {
    const label = e.currentTarget.dataset.t;
    this.setData({ 'sheet.label': label, labelChips: careNote.LABEL_PRESETS.map((l) => ({ t: l, on: l === label })) });
  },
  onSubmitNote() {
    const s = this.data.sheet;
    if (s.saving || !this.data.token) return;
    const items = Object.assign({}, this._picked || {});
    const text = String(s.text || '').trim();
    if (!Object.keys(items).length && !text) { wx.showToast({ title: '点一下 TA 今天怎么样，或者写一句话', icon: 'none' }); return; }
    this.setData({ 'sheet.saving': true });
    careNote.saveLabel(s.label);
    const send = (code) => api.addCareNote(this.data.token, { items: items, text: text, label: s.label }, code)
      .then((r) => {
        if (r && r.ok && r.note) {
          this.setData({ 'sheet.open': false, 'sheet.saving': false, notes: [careNote.noteView(r.note)].concat(this.data.notes || []) });
          wx.showToast({ title: '记好了，主人那边能看到', icon: 'none' });
          return;
        }
        this.setData({ 'sheet.saving': false });
        if (r && r.reason === 'expired') { this.setData({ 'sheet.open': false, ready: false, expired: true }); return; }
        wx.showToast({ title: (r && r.error) || '没记上，稍后再试', icon: 'none' });
      })
      .catch((err) => {
        this.setData({ 'sheet.saving': false });
        const tip = (err && err.status === 429) ? '记得有点快，歇一会儿再记' : ((err && err.status === 400 && err.message) || '没记上，稍后再试');
        wx.showToast({ title: tip, icon: 'none' });
      });
    // 零登录看卡的规矩不破：只在点「记好了」这一刻静默拿一次 code（给后端内容安全用），拿不到也照样发。
    try { wx.login({ success: (x) => send((x && x.code) || ''), fail: () => send('') }); } catch (e) { send(''); }
  },

  // 缩略图给宠物头像；不给的话微信兜底截「当前页」，分享出去不是宝贝。只认 https 静态图、排除会动 webp/gif。
  _shareImg() {
    const u = this.data.avatar || '';
    return (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) ? u : '';
  },
  // 分享凭 token（限时）优先，无 token 才退 petId（旧分享兼容）。
  onShareAppMessage() {
    const { token, petId, name } = this.data;
    const path = token ? '/pages/care/care?token=' + token : (petId ? '/pages/care/care?petId=' + petId : '/pages/home/home');
    return { title: (name || 'TA') + ' 的寄养照护卡', path: path, imageUrl: this._shareImg() };
  },
  // ⚠️ 这里【故意没有】onShareTimeline：朋友圈卡只能带 query，一带就得把限时交接 token 带上，
  //    等于把主人手机号和急诊联系人公开广播。谁再补这个方法，先想清楚这一条。见上面 onShow。
});
