// 候选形象 sc-candidate · 生成结果选择（生成流的一环）
const BLOB = 'https://blob.example.com';
const { track } = require('../../utils/track');
const { backOrHome } = require('../../utils/home-nav');
const store = require('../../utils/store');
const api = require('../../utils/api');
const { PERSONAS, getPersona, resolvePersona } = require('../../utils/personas');
const subscribeUtil = require('../../utils/subscribe'); // 微信一次性订阅：在「就是 TA」这一下顺手攒推送票（2026-09-13）
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

// ① 反馈芯片选项（与 H5 REROLL_REASONS 保持一致）
const REROLL_REASONS = [
  { id: 'fur', label: '毛色不对' },
  { id: 'face', label: '脸不像' },
  { id: 'body', label: '体型不对' },
  { id: 'eyes', label: '眼睛不像' },
  { id: 'style', label: '风格不喜欢' },
  { id: 'other', label: '其他' },
];

// ② 毛色预填(SPEC §5「AI 预填、用户确认」)：从 AI 照片识别到的品种/外观描述文字(gen.breed=豆包 vision 的 subject)里，
//   稳妥地推断毛色 → 映射到「编辑主页」毛色芯片的 8 个枚举值之一。命中才预填，认不出留空('')——绝不乱填/填错。
//   ⚠️ 返回值必须落在 pet.js openPetEdit 对应物种的毛色芯片(_colorsFor)里，否则芯片不会被选中(会当成「其他自定义」)。
//   顺序：先判复合/花色(黑白→奶牛色，须在纯黑/纯白之前)，再判单色。三花/狸花/奶牛色是猫特有花色，仅物种=猫时启用
//   (狗/兔用这些词是误判)；橘/黑/白/灰/奶油各物种都成立。通用色 pet.js `_colorsFor` 每个物种组都含、cat 组另含这 3 个猫花色，改一处两处都要改。
function deriveColorFromText(text, species) {
  const s = String(text || '');
  if (!s) return '';
  const UNIVERSAL = [
    [/奶油|米白|米黄|米色|cream/i, '奶油色'],
    [/橘|桔|orange|ginger/i, '橘色'],
    [/蓝猫|蓝灰|银灰|灰白|灰色|gr[ae]y/i, '灰色'],
    [/纯黑|全黑|乌黑|墨色|黑色|黑猫|黑狗/i, '纯黑'],
    [/纯白|全白|雪白|白色|白猫|白狗/i, '纯白'],
  ];
  const CAT_ONLY = [
    [/三花|玳瑁|calico|tortoise/i, '三花'],
    [/狸花|虎斑|狸猫|tabby/i, '狸花'],
    [/奶牛|黑白|牛奶/i, '奶牛色'],
  ];
  const rules = species === 'cat' ? CAT_ONLY.concat(UNIVERSAL) : UNIVERSAL;
  for (let i = 0; i < rules.length; i++) if (rules[i][0].test(s)) return rules[i][1];
  return '';
}

Page({
  data: {
    safeTop: 20,
    candImg: '/assets/mimi-avatar.png', // 真实生成结果由 generating 传入
    imgLoading: false, // 真实生成结果(COS 透明大图)加载中 → 显示加载态，避免空白
    imgFailed: false,  // 自动重试都失败 → 显示「点此重新加载」入口
    // §7.3 AI 初判揭晓：emoji + 四字母 + 人格名 + tagline 一句（写死 ISFP 已删）
    personaType: '', personaName: '', personaEmoji: '', personaTagline: '',
    // 人格就地确认（REDESIGN §5.1「顺手做」）：用户此刻正在端详这张脸，「像不像」的语境已经建立好，
    //   在这里问一句＝零新增屏幕、零 AI 调用、零新接口。结果跟着 onAccept 的建档流程一起落库。
    // ⚠️⚠️ 铁律：用户点的每一下，结果必须等于他【屏幕上看到的那句话】。
    //   ① 这一行永远显示「当前认定的那一型」——没表态时＝这一版 AI 的判断，表态过＝他自己认下的那一型；
    //   ② 认下之后两颗 chip 收成一颗「换一个 ›」：「像 / 不太像」是对着 AI 那一版说的，
    //      屏幕上已经换成他挑的型时还留着它，点下去就会把他的选择悄悄换回 AI 那版（上一版的真 bug，实跑复现过）。
    //   引子 / chip 形态 / 落库来源三者永远由 _personaPatch 一次算齐，别在各处分别改。
    //   点过「像」也不说「记下了」：后端只存人格代号、不存「谁定的」，宠物房还会照旧问一次——
    //   界面不许许一个自己兑现不了的承诺（对外文案铁律）。
    // 引子留空：三句文案的唯一出处是 _personaPatch，这里不放第二份（两份迟早会各改各的）。
    //   onLoad 必定先跑一遍 _personaPatch 才首屏渲染，且没有 personaType 时整块 wx:if 掉，空值不会露出来。
    personaLead: '',
    personaCanAgree: false, // 是否还能点「像」（＝屏幕上还是 AI 那一版）；false 时两颗 chip 收成一颗「换一个 ›」
    personaPicking: false,  // 8 型 chips 是否展开
    personaList: [],        // 8 型 chips：{ type, name, on }。⚠️ 选中态必须挂在项自身 on 上——
                            //   wx:for 里用「外部数组.indexOf(item)」判 class，setData 后不重渲染（微信通病，已踩过）

    // 「再试一次」剩余次数 = 后端按内测码分级的权威剩余（由 generating 出图后带过来）。
    //   不再写死；缺省 0（拿不到后端剩余时不放开免费重试，真正拦截在后端出图闸门）。
    rerollLeft: 0,
    petId: '',
    feedbackChip: '',  // ① 当前选中的反馈芯片 id

    //   为什么要有：我们锁不住随机性——同一张照片每次画出来都不一样（实测同一只柯基跑三次，
    //   两次有舌头、一次没有）。而原来的规则是「新的顶掉旧的」，于是会出现：第 1 版其实挺好，
    //   想再试试，第 2 版更差，**而第 1 版已经没了**，只能继续抽或者认了。
    //   ⚠️ 只存这一次建卡过程（走完/放弃就清），不做「历史相册」——那是另一个功能，会把这页撑爆。
    //   ⚠️ 画过 2 版以上才露出来：第一次生成看不到，不给新用户添乱。
    versions: [],      // [{ url, n, on }]。选中态必须挂在项自身 on 上——
                       //   wx:for 里用「外部变量比对」判 class，setData 后不重渲染（微信通病，本页上面已踩过一次）
    versionsShow: false,
  },

  onLoad(query) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const patch = { safeTop: top };
    if (query.img) { patch.candImg = decodeURIComponent(query.img); patch.imgLoading = true; }
    if (query.petId) patch.petId = query.petId;
    // 后端权威剩余次数（generating 出图后带过来）。注意不能用 `|| 1`：那会把真实的「剩 0 次」误显示成 1。
    if (query.rerollLeft !== undefined) { const n = parseInt(query.rerollLeft, 10); patch.rerollLeft = isNaN(n) ? 0 : Math.max(0, n); }
    // §7.2/7.3：generating 传来人格代号 pt（新）；兼容旧链路传的 persona="代号 · 名"字符串。
    // 代号→补全全套文案；缺/认不出→按 petId/名字 hash 稳定兜底（绝不写死 ISFP）。
    const ptFromLegacy = query.persona ? decodeURIComponent(query.persona).split('·')[0].trim() : '';
    const gen0 = (getApp().globalData && getApp().globalData.genInput) || {};
    const persona = resolvePersona({ type: query.pt || ptFromLegacy, seed: query.petId || gen0.name, source: 'ai_guess' });
    this._aiPersona = persona; // 这一版的原始判断：点「像」要能原样恢复
    // 这一版人格是「看照片得来的」还是「名字兜底算的」——create.js 已把来源标进 genInput。
    //   埋点 guess_from 用它区分：seed 兜底占比多高、照片识别到底准不准。
    this._personaFrom = gen0.personaFrom || '';
    // 人格是这只宠物的属性，不是这张图的属性：主人上一版认下的那一型，「再试一次 / 换一张照片」重进本页要还在。
    //   （存在 app.globalData.personaVote 里，跨 create/generating 都活着；换一只宠物自动重开一份。）
    //   ⚠️ 重画后 AI 可能改判成另一型：屏幕继续显示【他上一版认下的那一型】，既不把新判断顶上来偷偷替换他的选择，
    //   也不给他一颗「像」去确认一个他压根没见过的型（换一个 › 随时能改）。
    Object.assign(patch, this._personaPatch(this._voteSession().type, false));
    this.setData(patch);
    // 版本条：把这一版记进本次建卡的版本列表（每次「再试一次」都会重进本页 onLoad，天然攒齐）
    if (patch.candImg) this._pushVersion(patch.candImg);
    // 漏斗：候选形象已展示。hasResult 区分真实生成 vs 回退 DEMO
    track('candidate_shown', { hasResult: !!query.img });
    // aha 当下即想晒 → 启用右上角分享
    wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
  },

  // 透明大图(COS)加载完成 → 撤掉加载态，露出宠物。
  // 顺手把重试时挂上去的 ?t=<时间戳> 摘干净：这个地址会被原样存进 pets.image_url，
  //   后端拿「URL 字符串一不一样」当「是不是换了形象」的判据（换形象要清会动主页），
  //   带时间戳的脏地址会让同一张图看起来像换了一张。
  // ⚠️ 还原后 <image> 会再请求一次干净地址；万一它又抖失败，_imgRetry 这次【不清零】——
  //   最多再补一次带时间戳的重试就收手，绝不会「加时间戳 → 还原 → 再加」地转圈。
  onImgLoaded() {
    const clean = this._cleanImg(this.data.candImg);
    const patch = {};
    if (clean && clean !== this.data.candImg) patch.candImg = clean;
    else this._imgRetry = 0; // 干净地址本身就加载成功 = 真的稳了
    if (this.data.imgLoading) { patch.imgLoading = false; patch.imgFailed = false; }
    if (patch.candImg !== undefined || patch.imgLoading !== undefined) this.setData(patch);
  },
  // 去掉重试用的缓存穿透参数，拿回原始地址（落库 / 本地镜像一律用它）
  _cleanImg(u) { return String(u || '').replace(/[?&]t=\d+$/, ''); },

  // ══ 版本条 ══
  // 存哪：app.globalData.candVersions，和 personaVote 同一套「跨 create/generating 都活着」的做法
  //   （每次「再试一次」是 redirectTo 新建页面实例，页面级字段留不住）。
  // 存什么：只存【干净的图片地址】。重试用的 ?t=<时间戳> 必须洗掉——那是缓存穿透参数，
  //   带着它同一张图会被当成两版（而且落库时是脏地址，后端拿 URL 判「换没换形象」会误判）。
  _verSession() {
    const app = getApp() || {};
    app.globalData = app.globalData || {};
    const gen = app.globalData.genInput || {};
    // 与 _voteSession 同一个 key：重画=那只的 id，新建=名字。换一只自动重开一份。
    const key = gen.regenPetId ? ('r:' + gen.regenPetId) : ('n:' + (gen.name || ''));
    let s = app.globalData.candVersions;
    if (!s || s.key !== key) { s = { key: key, list: [] }; app.globalData.candVersions = s; }
    if (!Array.isArray(s.list)) s.list = [];
    return s;
  },

  // 渲染版本条。⚠️ on 必须挂在每一项自己身上、每次重建——
  //   wx:for 项的 class 依赖外部变量时 setData 后不重渲染（微信通病，本页人格 chips 已踩过一次）。
  _renderVersions(currentUrl) {
    const list = this._verSession().list;
    const cur = this._cleanImg(currentUrl || this.data.candImg);
    this.setData({
      versions: list.map((u, i) => ({ url: u, n: i + 1, on: u === cur })),
      versionsShow: list.length >= 2, // 只画过一版时整条不露面
    });
  },

  _pushVersion(url) {
    const clean = this._cleanImg(url);
    // 本地兜底图（还没真生成出来）不进版本条：那不是「一版形象」
    if (!clean || clean.indexOf('http') !== 0) return;
    const s = this._verSession();
    if (s.list.indexOf(clean) < 0) s.list.push(clean);
    this._renderVersions(clean);
  },

  onPickVersion(e) {
    const url = e.currentTarget.dataset.url;
    if (!url || url === this._cleanImg(this.data.candImg)) return;
    this.setData({ candImg: url, imgLoading: true, imgFailed: false });
    this._imgRetry = 0;
    this._renderVersions(url);
    const idx = this._verSession().list.indexOf(url);
    track('candidate_version_pick', { n: idx + 1, total: this._verSession().list.length });
  },
  // 加载失败/超时 → COS 大图真机偶发抖动(ERR_CONNECTION_CLOSED)→ 带时间戳【自动重试最多2次】绕过失败连接重拉,
  //   避免抖一下就永久空白；2 次仍失败才撤加载态 + 给「点此重新加载」手动入口。
  onImgError() {
    const url = this._cleanImg(this.data.candImg);
    if (/^https?:/i.test(url) && (this._imgRetry || 0) < 2) {
      this._imgRetry = (this._imgRetry || 0) + 1;
      this.setData({ imgLoading: true, candImg: url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now() });
      return;
    }
    if (this.data.imgLoading) this.setData({ imgLoading: false });
    this.setData({ imgFailed: true });
    track('candidate_img_error', { img: url.slice(0, 80) });
  },
  // 自动重试都失败后,用户手动「点此重新加载」：重置计数 + 带新时间戳重拉
  onImgReload() {
    const url = this._cleanImg(this.data.candImg);
    if (!/^https?:/i.test(url)) return;
    this._imgRetry = 0;
    this.setData({ imgFailed: false, imgLoading: true, candImg: url + (url.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now() });
  },

  // aha 分享：刚生成出形象就想晒给朋友。回报纯社交展示，禁解锁/换次数（红线）
  // 🔴 封面必须留空（2026-08-06 提审前体检）：candImg 是【无任何标识的 AI 裸图】——
  //   persistAndMatte 自 2026-07-06 起不再烧角标，可见标识只剩界面紫标。拿裸图当分享封面
  //   = AI 内容无标识外传，违反《AI 生成合成内容标识办法》。留空 → 微信截当前候选页，
  //   页面左下角的「AI 生成」角标（candidate.wxml .ai-badge）随截图带出去。与 pet.js:394、
  //   post.js:210 的既定策略对齐（此前只有这两处改了，本页漏改）。
  onShareAppMessage() {
    const id = this.data.petId;
    track('share_to_chat', { source: 'aha' });
    const img = '';
    // 还没有真实 petId（后端尚未回主页 id）→ 不伪装成真实主页深链(否则朋友打开是 DEMO 咪咪)，分享邀请卡
    if (!id) {
      return { title: '我给我家宝贝做了张专属主页，你也来做一张～', path: '/pages/home/home?from=share', imageUrl: img };
    }
    return { title: '我家宝贝的主页做好了，认识一下～', path: '/pages/visitor/visitor?petId=' + id + '&from=share', imageUrl: img };
  },
  // 朋友圈：这一页不发（2026-09-19 M-SHARE）。
  //   朋友圈卡只能带参数、落点永远是【这一页本身】——朋友点开看到的是官方咪咪和「就用这张」，
  //   点了还会用默认头像给他建一只宠物；这一页从来不按卡上的参数展示分享的那只。
  //   所以删掉本页自己的 onShareTimeline，并在 onShow 里把朋友圈菜单关掉（全局 utils/share.js 的 onShow
  //   先开两个菜单、再调本页 onShow，所以这里关得掉）。发给朋友（会话卡）照旧，落点是 visitor / 首页。
  onShow() {
    try { if (wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareTimeline'], fail() {} }); } catch (e) {}
  },

  // ① 反馈芯片点击：单选 + 打点
  onFeedbackChip(e) {
    const id = e.currentTarget.dataset.id;
    const prev = this.data.feedbackChip;
    // 再次点同一个 → 取消选中
    const next = prev === id ? '' : id;
    this.setData({ feedbackChip: next });
    if (next) {
      track('reroll_reason_submit', { reason: next, source: 'chip_select' });
    }
  },

  // ══ 人格就地确认（REDESIGN §5.1）══ 全部纯本地：零 AI 调用、零后端接口、零额度消耗。
  //   8 型只从 utils/personas.js 取（全 App 唯一权威常量），这里绝不另写一份。

  // 8 型 chips 数据：选中态挂在每一项自己的 on 上（外部数组 indexOf 判 class 在微信里不重渲染）。
  _buildPersonaList(sel) {
    return PERSONAS.map((p) => ({ type: p.type, name: p.name, on: p.type === sel }));
  },

  // ⚠️ 唯一的状态出口：引子 / chip 形态与选中态 / 落库用的 persona 全在这里一次算齐。
  //   任何一次点击都调它重算全部三项，绝不各改各的（曾经分头 setData → 标题说一套、底下 chip 高亮另一套）。
  //   voteType: 用户已经认下的那一型（''＝还没表态，不区分「他同意 AI」还是「他自己挑的」，
  //             那只影响引子怎么说，不该再存第二份状态）；picking: 8 型是否展开。
  _personaPatch(voteType, picking) {
    const ai = this._aiPersona || {};
    // ⚠️ 必须用 getPersona 校验「在不在 8 型内」：resolvePersona 对表外代号会原样保留、只把文案留空
    //   （优雅降级给官方定制宠用的），拿它当校验会放进一个没名字没 tagline 的空人格。
    //   顺便借它做大小写/空格归一，后面 === ai.type 的比较才作数。
    const known = getPersona(voteType);
    const settled = known ? known.type : '';
    const persona = !settled
      ? Object.assign({}, ai, { source: 'ai_guess' })
      : (settled === ai.type
        ? Object.assign({}, ai, { source: 'owner_pick' })          // 认下的就是这一版 AI 的判断
        : resolvePersona({ type: settled, source: 'owner_pick' })); // 认下的是他自己挑的另一型
    // 只展开、还没挑 → 引子留在「第一眼」：点开看看不算表态，更不能替用户说「就是它」。
    //   只写「像」不说宾语，用户会以为在说【画得像不像】，于是把「换一个 ›」当成换图。
    const lead = !settled ? '第一眼，TA 的性子像是' : (settled === ai.type ? '好，那 TA 的性子就是' : '你说，TA 的性子是');
    this._persona = persona;   // 接受时落库用（认下过任何一型 → source=owner_pick）
    this._voteType = settled;  // 他认下的那一型（没表态=空）＝屏幕上显示的那一型
    this._voteSession().type = settled;
    return {
      // 「像」只在【屏幕上还是 AI 那一版、且那一型确实在 8 型内】时出现：
      //   表态过 → 屏幕上已经是他自己认下的型，没有「像」可点（点了就会换回 AI 那版）；
      //   AI 给了表外代号（官方定制宠等优雅降级路径）→ 点「像」什么也认不下来，不放一颗点了没反应的 chip。
      //   两种情况都只留一颗「换一个 ›」。
      personaCanAgree: !settled && !!getPersona(ai.type),
      personaPicking: !!picking,
      personaLead: lead,
      personaType: persona.type, personaName: persona.name, personaEmoji: persona.emoji, personaTagline: persona.tagline,
      personaList: this._buildPersonaList(settled),
    };
  },
  _applyPersona(voteType, picking) { this.setData(this._personaPatch(voteType, picking)); },

  // 这次创建认的是「哪一只」：重画=那只的 id，新建=名字。换一只就重开一份，
  //   上一只的表态与埋点去重都不沿用。挂在 app.globalData 上 → 走 generating / create 再回来还在。
  _voteSession() {
    const app = getApp() || {};
    app.globalData = app.globalData || {};
    const gen = app.globalData.genInput || {};
    const key = gen.regenPetId ? ('r:' + gen.regenPetId) : ('n:' + (gen.name || ''));
    let s = app.globalData.personaVote;
    if (!s || s.key !== key) { s = { key: key, type: '', confirmed: {}, changed: {} }; app.globalData.personaVote = s; }
    // 老形状兜底（开发期热重载可能留着上一版的 confirmed:false）
    if (!s.confirmed || typeof s.confirmed !== 'object') s.confirmed = {};
    if (!s.changed || typeof s.changed !== 'object') s.changed = {};
    return s;
  },
  // 去重键＝【AI 这一版的型】，不是「一只宠物一次」：
  //   同一版来回点只报一条（「像→换一个→挑回同一型」是同一个态度，记两次会让准确率虚高）；
  //   而「再试一次」重画后 AI 换了一版判断，那一版的对错要重新算，所以换了型就允许再报一条
  //   （否则报上去的那条记的是上一版的型，新版本的对错永远没数据）。
  _reportConfirm(via) {
    const t = (this._aiPersona && this._aiPersona.type) || '';
    if (!t) return;
    const s = this._voteSession();
    if (s.confirmed[t]) return;
    s.confirmed[t] = true;
    track('guess_confirm', { field: 'persona', type: t, guess_from: this._personaFrom || '', via: via });
  },
  // 同上：去重键带上 AI 这一版的型 —— 「哪一版猜成什么、被改成什么」各报一次，来回点不重复。
  _reportChange(from, to) {
    const s = this._voteSession();
    const k = from + '>' + to;
    if (s.changed[k]) return;
    s.changed[k] = true;
    track('guess_change', { field: 'persona', from: from, to: to, guess_from: this._personaFrom || '' });
  },

  // 点「像」：认下屏幕上这一版 AI 的判断 → 引子换成「好，那 TA 就是」、chip 收成「换一个 ›」。
  //   ⚠️ 认的永远是【屏幕上那一型】：所以这颗 chip 只在「还没表态」时出现（见 wxml），
  //   用户挑过别的型之后屏幕上不再是 AI 那版，也就不该再有一颗「像」把它换回去。
  onPersonaYes() {
    // 双保险：屏幕上已经不是 AI 那一版时，这颗 chip 根本不该在（wxml 已 wx:if 掉）——
    //   万一渲染中途来一下残留点击，也绝不许把用户挑的型悄悄换回 AI 那版。
    if (!this.data.personaCanAgree) return;
    this._applyPersona((this._aiPersona && this._aiPersona.type) || '', false);
    this._reportConfirm('vote');
  },

  // 点「不太像 ›」/「换一个 ›」：就地展开 8 型 chips（再点一次收起）。开合本身不改变已认定的那一型——
  //   还没表态的收起后仍是未表态（点开看看不算确认）；已经认下某一型的收起后仍是那一型，
  //   屏幕上那句话一个字不变（上一版这里会自打脸：标题说「你说，TA 是 ISTP」、底下却高亮着「不太像」）。
  onPersonaMore() {
    this._applyPersona(this._voteType || '', !this.data.personaPicking);
  },

  // 挑了某一型：屏幕上换成这一型 + 收起面板（引子「你说，TA 是…」），标 owner_pick；「换一个 ›」可反复改。
  onPersonaPick(e) {
    const type = e.currentTarget.dataset.type;
    if (!getPersona(type)) return;
    const aiType = (this._aiPersona && this._aiPersona.type) || '';
    this._applyPersona(type, false);
    // 挑回这一版原本那一型 = 其实是同意，不是改判：埋点报确认，别把「用户同意」记成「AI 猜错了」。
    if (this._voteType === aiType) this._reportConfirm('pick');
    else this._reportChange(aiType, this._voteType);
  },

  onAccept() {
    if (this._accepting || this._asking) return; // 防连点：保存中 / 正在等订阅弹窗时不再重复触发
    // 2026-09-19 M-SHARE：本页没有真画出来的形象（从分享卡 / 朋友圈直接打开，屏幕上是官方咪咪）→ 不建宠物。
    //   以前照样调建宠接口，后台拿默认头像给他新建一只「咪咪」。请他先传自家宝贝的照片。
    if (this._cleanImg(this.data.candImg).indexOf('http') !== 0) { this._noResultYet(); return; }
    let gen = {};
    try { const app = getApp(); gen = (app && app.globalData && app.globalData.genInput) || {}; } catch (e) {}
    // 建档页不再强制先起名字（2026-09-13）：先看到 TA，这一下再起。重画一版的沿用原名，不问。
    if (!gen.regenPetId && !String(gen.name || '').trim()) { this._askNameThenAccept(); return; }
    // 顺手攒一张推送票（本轮第 02 项「让主动提醒真的发出去」）：这是全流程走到的人最多、
    //   也最想以后被 TA 提醒的一下——此前全 App 只有三个很深的地方会问用户要票，所以一条都发不出去。
    //   ⚠️ 必须在点击的同步流程里调（见 utils/subscribe 抬头）；有节流，一天最多问一次、拒过退避一周。
    //   ⚠️ 等弹窗有了结果再往下存：一边弹订阅框、一边弹「保存中」遮罩再跳页，订阅框会被跳页冲掉。
    let ask = Promise.resolve(false);
    try { ask = subscribeUtil.maybeAskReminderSub('candidate_accept') || ask; } catch (e) {}
    this._asking = true;
    const go = () => { this._asking = false; this._acceptNow(); };
    ask.then(go, go);
  },

  // 没起名字的那一只：先问名字再存。
  //   刻意【不】在这一下同时攒推送票——同一下只弹一个框，人刚看到自家宝贝，别让他连着应付两个弹窗。
  //   这些人的票在补资料页点「好了」那一下攒（pages/petinfo）。
  _askNameThenAccept() {
    wx.showModal({
      title: '给 TA 起个名字',
      editable: true,
      placeholderText: '比如「团子」',
      confirmText: '就叫这个',
      cancelText: '再想想',
      success: (res) => {
        if (!res.confirm) return; // 「再想想」＝留在这一页，想好了再点「就是 TA」
        const next = String(res.content == null ? '' : res.content).trim().slice(0, 20);
        if (!next) { wx.showToast({ title: '起个名字就能存好啦', icon: 'none' }); return; }
        try { const app = getApp(); if (app && app.globalData && app.globalData.genInput) app.globalData.genInput.name = next; } catch (e) {}
        try { track('candidate_name_later', { len: next.length }); } catch (e) {}
        this._acceptNow();
      },
    });
  },

  _acceptNow() {
    if (this._accepting) return; // 防连点：保存中不再重复触发
    // 漏斗终点：用户接受这张主页
    track('card_complete', {
      hasResult: this.data.candImg !== '/assets/mimi-avatar.png',
      personaSource: (this._persona && this._persona.source) || 'ai_guess', // 走出这一页时人格是谁定的
      // 「AI 这一版猜准没准」的定论：一只宠物只有这一条，比中途来回点的 confirm/change 更可信。
      personaType: (this._persona && this._persona.type) || '',
      aiPersonaType: (this._aiPersona && this._aiPersona.type) || '',
    });
    // 存「我的宠物」本地记录(建设期；云托管由 /api/me 替换)——供 pet 房渲染用户真实宠物，
    // video 留空，由 pet 房惰性发起 pipeline 生成会动主页(stub-safe，云托管 worker 跑全链)。
    let payload = null;
    let gen = {};
    try {
      const app = getApp();
      gen = (app && app.globalData && app.globalData.genInput) || {};
      // §7.2：落完整人格，供宠物房/主页展示 + 测试覆盖钩子。绝不写死 ISFP。
      //   source：用户在这一页点过「像」/自己挑过 → owner_pick（宠物房不再催「测一测」）；没表态 → ai_guess（原行为）。
      const persona = this._persona || resolvePersona({ seed: gen.name, source: 'ai_guess' });
      // 毛色预填(SPEC §5)：从 AI 识别的品种/外观描述稳妥推断毛色；新建才预填(重画不覆盖已确认的色)、认不出留空。
      //   与 breed(走养宠档案本地镜像)不同：主页「毛色」芯片读的是 pet.color，只有落进宠物记录/后端才能在编辑主页时自动选中。
      const guessColor = gen.regenPetId ? '' : deriveColorFromText(gen.breed, gen.species);
      // 兜底再洗一次地址：图一直没加载成功(onImgLoaded 没跑过)时 candImg 上还挂着重试的 ?t=<时间戳>，
      //   用户照样能点「就是 TA」——脏地址会顺着落进 pets.image_url 当送审地址用。
      const cleanImg = this._cleanImg(this.data.candImg);
      // 🔴 2026-09-19 create-6：本地「我的宠物」记录【不再在请求之前】就覆盖。
      //   以前先写一份没 id、没物种、没品种的新记录顶掉 mm_mypet：已经养过一只的人碰上「没保存上」
      //   点「先去看看」，宠物房会用服务器上那只把它覆盖掉，刚画好的这只（已经用掉一次）从此没地方记着；
      //   第一次建档的被补存时物种又被当成猫。现在拿到 id 再写（_rememberSaved），存不上另记一份完整请求（_goWithoutSaving）。
      const img = cleanImg.indexOf('http') === 0 ? cleanImg : '';
      // 多宠物：显式「重新画一版」→ 带 id 只覆盖那一只；其余一律 createNew 新建。
      // ⚠️ 别再留「都没带 = 让后端默认覆盖第一只」：已有宠物的用户从首页 CTA 等不带 createNew 的入口
      //   走创建流程时，会把新形象 UPDATE 到旧宠物身上(名字/资料还是旧的、新名字被丢弃、idle 动画被清)，
      payload = { name: gen.name || '我的宝贝', imageUrl: img, species: gen.species || 'cat', persona: persona };
      // 人格是谁定的：owner_pick=用户在这一页点过头 / ai_guess=没表态。
      //   ⚠️ 后端目前没有 persona_source 列（在方案第二刀），这个字段会被忽略；本地镜像(store.setMyPet)那份带得住。
      //   先带上，等后端加了列就零前端改动生效。
      payload.personaSource = persona.source || 'ai_guess';
      // 🔴 品种必须随建宠一起落库（2026-07-28 修）。
      //   之前 AI 从照片认出来的品种只写进了**本机缓存**（上面 store.setMyPet 那份 + petData 的 basic.breed），
      //   payload 里压根没有 breed → pets.breed 恒空 → 主人页身份行拼不出来整行不渲染、
      //   朋友那边的主页第一行也只剩「猫」一个字。后端 INSERT 早就支持 body.breed（api/pets/index.js:100）。
      //   ⚠️ 重画一版(regenPetId)时也带：那条分支走 UPDATE，品种本来就该跟着新照片的识别结果走。
      if (gen.breed) payload.breed = String(gen.breed).trim().slice(0, 30);
      if (gen.regenPetId) payload.id = gen.regenPetId;
      else payload.createNew = true;
      // 扫空白牌进来建档（入场券批 B）：一小时内扫过的那块空白牌 → 带上牌号，后台建档的同时把牌绑给这只。
      //   重画一版不带（那是给已经有档的那只换样子）。
      if (!gen.regenPetId) {
        let pend = null;
        try { pend = wx.getStorageSync('mm_pending_tag'); } catch (e) {}
        if (pend && pend.tag && Date.now() - (pend.at || 0) < 3600 * 1000) payload.entryTagId = String(pend.tag);
      }
      // 预填毛色随新建落库 pets.color(后端 INSERT 已支持 body.color)：getMe 回来后编辑主页「毛色」芯片即自动选中，
      //   用户在主页抽屉里点保存=确认(可改)。认不出(guessColor='')则不带，保持原行为。
      if (guessColor) payload.color = guessColor;
    } catch (e) {}
    // 极端兜底：payload 都没组出来(如 getApp 异常)→ 保持旧行为直接进宠物房。
    if (!payload) { this._finishAndGo(); return; }
    // 「确定存住再走」：落库到后端（云托管按 openid 建/取宠物）→ 拿到真实 petId 才跳宠物房，
    // 分享深链/NFC/会动版都依赖它。弱网/失败不再静默吞掉，弹窗让用户重试或先进去。
    this._accepting = true;
    wx.showLoading({ title: '保存中…', mask: true });
    this._savePetThenGo(payload, gen);
  },

  // 🔁 排 bug 2-9（2026-10-13）：「再试一次」之前先按图查一遍——「没保存上」可能只是回包丢了（弱网、超时），
  //   服务器其实已经建好；直接再发一次会建出两只一模一样的。查到同一张图的那只＝就是 TA，当存好了往下走。
  //   重画一版（带 regenPetId）改的是已有那只，不会多出一只，照旧直接再发。查不到 / 名单拿不到 → 照旧再发。
  //   比对口径同 pages/pet _resendPendingCreate（去掉 ?/# 后面的签名参数再比）。
  _retrySave(payload, gen) {
    if (gen && gen.regenPetId) { this._savePetThenGo(payload, gen); return; }
    const key = (u) => { const s0 = String(u == null ? '' : u).trim(); const cut = s0.search(/[?#]/); return cut < 0 ? s0 : s0.slice(0, cut); };
    const img = key(payload && payload.imageUrl);
    if (!/^https?:/i.test(img)) { this._savePetThenGo(payload, gen); return; }
    api.getMe().then((me) => {
      const same = ((me && me.pets) || []).find((p) => p && p.id && key(p.imageUrl || p.avatar) === img);
      if (!same) { this._savePetThenGo(payload, gen); return; }
      track('pet_create_retry_dedup', { petId: same.id });
      // 当作这次就存好了：和成功那条同一个收尾（不带牌号的结果，牌那句不说）
      this._savePetThenGo(payload, gen, { pet: same });
    }).catch(() => this._savePetThenGo(payload, gen));
  },

  // 后端落库 + 收尾（onAccept 与失败弹窗「再试一次」共用）。
  //   already＝「再试一次」前按图查到服务器已经建好的那只（排 bug 2-9）：不再发建档请求，直接走成功那条收尾。
  _savePetThenGo(payload, gen, already) {
    (already ? Promise.resolve(already) : api.createPet(payload)).then((r) => {
      wx.hideLoading();
      // 🔁 排 bug 2-4（2026-10-13）：入场券拦下（没牌 / 带的那块牌被别人抢先绑了）——以前当普通错误弹一句就 _finishAndGo：
      //   刚画好的形象丢了，还写上「已有宠物」标记（下次一开就进一个空的宠物房）。现在：这次的完整请求另存一份（宠物房以后补存，
      //   补存前会按图查重），建档草稿留着，不写「已有宠物」，去「一块身份牌，一个 TA 的家」说明页。
      if (r && (r.code === 'entry_ticket_required' || r.code === 'tag_taken')) {
        this._accepting = false;
        const keep = Object.assign({}, payload); delete keep.entryTagId; // 那块牌已经不能用了，补存时别再带
        try { wx.setStorageSync('mm_pending_create', { payload: keep, ts: Date.now() }); } catch (e) {}
        if (payload.entryTagId) { try { wx.removeStorageSync('mm_pending_tag'); } catch (e) {} }
        track('entry_ticket_block', { from: 'candidate', code: r.code });
        let page = '/pkg-shop/entry/entry';
        try { page = require('../../utils/entry-gate').PAGE || page; } catch (e) {}
        wx.redirectTo({ url: page + '?from=candidate' + (r.code === 'tag_taken' ? '&taken=1' : ''), fail: () => wx.showToast({ title: r.error || '给 TA 建档需要一块身份牌', icon: 'none' }) });
        return;
      }
      if (r && r.error) { wx.showToast({ title: r.error, icon: 'none' }); this._finishAndGo(); return; } // 如「最多养 12 只」
      const serverId = r && r.pet && (r.pet.id || r.pet.petId);
      // 🔴 2026-09-19 create-1：重画一版时，存完落到哪一只【只认我们自己带过去的那只】（gen.regenPetId）。
      //   线上后台重画完回的是账号里最早建的那只（getPetByOwner 取第一只）——拿它的 id 会跳到第一只的主页，
      //   后面「再认识 TA 一下」补的品种 / 生日 / 性别也写到第一只身上，第一只的物种还会被改成这只的。
      //   后台那边另修（按这只的 id 回）；这里先兜住，老后台也不会再跳错。
      const id = serverId ? (gen.regenPetId || serverId) : '';
      // 扫空白牌建档的那块牌（入场券批 B）：建好了就把记着的牌号擦掉；绑上了 → 首页第一次打开说一句「这块身份牌已经是 TA 的了」
      //   （pages/pet _showTagToast 读 mm_tag_bound_toast，十分钟内有效、读一次就删）。牌被别人抢先绑走了 → 档照样建好，换一句如实说。
      if (payload.entryTagId) {
        try { wx.removeStorageSync('mm_pending_tag'); } catch (e) {}
        if (id && r && r.tagBound) { try { wx.setStorageSync('mm_tag_bound_toast', { petId: id, at: Date.now() }); } catch (e) {} }
        else if (id && r && r.tagResult === 'tag_taken') {
          try { wx.setStorageSync('mm_tag_bound_toast', { petId: id, at: Date.now(), text: '这块身份牌刚被别人绑走了，TA 的档案已经建好' }); } catch (e) {}
        }
      }
      if (id) {
        try { wx.setStorageSync('mm_pet_id', id); } catch (e) {}
        try { store.setActivePetId(id); } catch (e) {} // 这只成为「当前在玩的」(新建/重画后宠物房显示这只)
        // 把后端真实 petId 连同这次的名字 / 形象 / 物种写进本地宠物 → pet 房分享深链才指向「这只」，朋友打开不再退回默认猫
        this._rememberSaved(id, payload, gen);
        // AI 识别的品种只做【预填】不直接落库(SPEC §5「预填、用户点确认」)：写进本地档案镜像，
        //   养宠数据「宠物档案」打开即预选，用户保存(=确认)才推真库；寄养卡/主页在确认前不会显示未证实品种。
        //   不标 dirty/basicDirty —— 猜测值绝不自动上传。
        if (gen.breed && !gen.regenPetId) {
          try { const pd = store.getPetData(id); if (!pd.basic.breed) { pd.basic.breed = String(gen.breed).slice(0, 30); store.setPetData(id, pd); } } catch (e) {}
        }
      }
      // 建好了 → 先去「再认识 TA 一下」补品种/生日/性别（那一页会自己跳宠物房）。
      //   只有【拿到真实 petId】才走这条；失败分支照旧直接进宠物房，别把用户堵在一个存不了的表单上。
      this._finishAndGo(id || '');
    }).catch((e) => {
      wx.hideLoading();
      // 「改了才可能成」和「再试一次多半就好」必须分开：两种都提示「网络可能不太稳」的话，
      //   名字撞了词库（含误杀）的用户会照着提示无限重试、却永远存不上——宠物只活在本机，
      //   分享深链打不开、做不了会动主页、换台手机就没了，而他从头到尾不知道为什么。
      if (this._isTextBlocked(e)) { this._askRename(payload, gen); return; }
      // 弱网/后端失败：不再静默吞掉。给「再试一次」；「先去看看」仍放行进宠物房
      // (别把用户堵死；这一只的完整请求另记一份，宠物房据此补存，见 _goWithoutSaving)。
      wx.showModal({
        title: '没保存上',
        content: '刚才没保存上，网络可能不太稳。可以再试一次，也可以先进去看看。',
        confirmText: '再试一次',
        cancelText: '先去看看',
        success: (res) => {
          if (res.confirm) {
            wx.showLoading({ title: '保存中…', mask: true });
            this._retrySave(payload, gen);
            return;
          }
          this._goWithoutSaving(payload, gen);
        },
        fail: () => { this._goWithoutSaving(payload, gen); },
      });
    });
  },

  // 存上了：把这一只写进本地「我的宠物」（2026-09-19 create-6 起只在拿到 id 之后写）。
  //   新建：名字 / 形象 / 性格 / 毛色 / 物种 / 品种一起写，宠物房秒开就是这一只。
  //   重画一版：后台只换了形象、清了会动版（名字资料都没动）→ 本地是同一只就只换这几项；不是就只写最少的。
  _rememberSaved(id, payload, gen) {
    try {
      if (gen && gen.regenPetId) {
        const old = store.getMyPet();
        const rec = (old && old.id === id)
          ? Object.assign({}, old, { avatar: payload.imageUrl, video: '', idleAnim: '', idleAnimGif: '', idleWebp: '', idleGif: '', poster: '' })
          : { id: id, name: payload.name, avatar: payload.imageUrl, persona: payload.persona, video: '' };
        store.setMyPet(rec);
        // 2026-09-19 M-LOOK-VIDEO：换了形象，这只之前还在做的会动版（旧样子）就不该再接回来。
        //   宠物房会按 mm_genv_task_<这只> 接着盯旧那单，成功后当成「第一次」存回——新形象上播的是旧样子。
        try { wx.removeStorageSync('mm_genv_task_' + id); } catch (e) {}
      } else {
        store.setMyPet({
          id: id,
          name: payload.name,
          avatar: payload.imageUrl,
          persona: payload.persona,
          color: payload.color || '', // 本地兜底：秒开时先带上预填毛色(getMe 回来的后端 color 会覆盖，二者一致)
          species: payload.species || '',
          breed: payload.breed || '',
          video: '',
        });
      }
      // 之前「没保存上」记下的那一份，要是就是这一张，已经存上了 → 删掉，别让宠物房再补存一只一样的
      const pend = wx.getStorageSync('mm_pending_create');
      if (pend && pend.payload && pend.payload.imageUrl === payload.imageUrl) wx.removeStorageSync('mm_pending_create');
    } catch (e) {}
  },

  // 没保存上、主人选了「先去看看」（2026-09-19 create-6）。刚画好的这一只已经用掉一次次数，不能就此丢掉：
  //   ① 完整请求另存 mm_pending_create（名字 / 形象 / 物种 / 品种 / 性格 / 毛色 / 新建还是重画哪只），
  //      宠物房据此补存（⚠️ 补存前要先拉一次 /api/me 按形象地址查有没有同一张——「没保存上」可能只是回包丢了、
  //      后台其实已经建好，不查会建出两只一样的）；
  //   ② 本机从没存过宠物 id 的（第一只）照旧写一份没 id 的本地记录——宠物房现有的补存兜底靠它，
  //      这次带上真实物种和品种，补存时不会再被存成猫。已经有宝贝的人不写：宠物房会拿服务器那只覆盖它，写了也留不住；
  //   ③ 建档草稿不清：真没补上，回建档页照片和名字都还在。
  _goWithoutSaving(payload, gen) {
    gen = gen || {};
    try { wx.setStorageSync('mm_pending_create', { payload: payload, ts: Date.now() }); } catch (e) {}
    this._keepLocalFirstPet(payload, gen);
    // 重画的那只照样是「当前在玩的」：进宠物房看到的还是 TA（旧样子），不是账号里第一只
    if (gen.regenPetId) { try { store.setActivePetId(gen.regenPetId); } catch (e) {} }
    this._finishAndGo('', true);
  },
  // 第一只（本机从没存过宠物 id）没存上时，留一份没 id 的本地记录：宠物房秒开先看到 TA，补存兜底也靠它。
  //   以前这份是在请求之前就写的；现在只在没存上时写，而且带上物种 / 品种。
  _keepLocalFirstPet(payload, gen) {
    if (!payload || (gen && gen.regenPetId)) return;
    let hadId = false;
    try { hadId = !!wx.getStorageSync('mm_pet_id'); } catch (e) {}
    if (hadId) return;
    try {
      store.setMyPet({
        name: payload.name, avatar: payload.imageUrl, persona: payload.persona, color: payload.color || '',
        species: payload.species || '', breed: payload.breed || '', video: '',
      });
    } catch (e) {}
  },

  // 本页没有真画出来的形象（从分享卡 / 朋友圈直接打开）时点「就用这张」：请他先传自家宝贝的照片（2026-09-19 M-SHARE）。
  _noResultYet() {
    wx.showModal({
      title: '先传一张 TA 的照片',
      content: '传一张你家宝贝的正面照，就能画出 TA 自己的样子。',
      confirmText: '去传照片',
      cancelText: '再看看',
      success: (m) => {
        if (!m.confirm) return;
        wx.reLaunch({ url: '/pages/create/create', fail: () => wx.showToast({ title: '打开小程序就能做啦', icon: 'none' }) });
      },
    });
  },

  // 这次没存上，是不是「填的文字没通过内容检测」——只有它才该拦住重试、请用户换个说法。
  //   收口层(utils/request.js)现在把后端的 status / body 一起挂在 error 上了，这里才判得出来。
  //   ⚠️ 同一个 422 也会盖住「检测服务自己不通 / 被限频」(sec_error，后端宁可误拦也不漏放)——
  //     那种过一会儿就好，必须留在「再试一次」那条路上，别冤枉用户去改名字。
  //     401 之类的其它状态码同理，一律走原来的重试弹窗。
  _isTextBlocked(e) {
    if (!e || e.status !== 422) return false;
    const d = (e.data && typeof e.data === 'object') ? e.data : {};
    if (d.reason === 'sec_error' || d.failClosed) return false;
    return (e.code || d.code) === 'content_blocked';
  },

  // 名字里有个词过不了 → 就地换一个再存。
  //   刻意不把人退回建宠页：形象已经生成好了，退回去要重传照片、再烧一次生成额度。
  //   文案只说「这个叫法用不了」——不出现「违规」这种吓人的词，也不解释是被什么拦的。
  _askRename(payload, gen) {
    const old = payload.name || '';
    // 弹不出输入框 / 用户没改 → 别把人困死在弹窗里，回建宠页去改（那里的输入框一定在）。
    //   这条路【不】把旧名字带回去：它正是过不了的那个，预填只会让人原样再交一次。
    const bail = () => this._goCreate(this._createQuery(gen), '');
    wx.showModal({
      title: '换个名字试试',
      content: '「' + old + '」这个叫法暂时用不了，给 TA 换一个就能存上啦。',
      editable: true,
      placeholderText: '给 TA 起个新名字',
      confirmText: '换好了',
      cancelText: '先去看看',
      success: (res) => {
        // 先去看看：和以前一样，第一只在本机留一份（名字过不了，不另记补存请求——补存也会被同一个词拦下）
        if (!res.confirm) { this._keepLocalFirstPet(payload, gen); this._finishAndGo(); return; }
        const next = String(res.content == null ? '' : res.content).trim().slice(0, 20);
        if (!next || next === old) { bail(); return; }
        payload.name = next;
        // 这次生成的上下文一起改名（本地「我的宠物」要等存上了才写，见 _rememberSaved——
        //   2026-09-19 起不再提前写，这里再去改 getMyPet() 改到的会是账号里原来那只）。
        try { const app = getApp(); if (app && app.globalData && app.globalData.genInput) app.globalData.genInput.name = next; } catch (e) {}
        wx.showLoading({ title: '保存中…', mask: true });
        this._savePetThenGo(payload, gen);
      },
      fail: bail,
    });
  },

  // 回建宠页时要保住的意图：新建一只 / 重画哪只 + reroll=1。
  //   reroll=1：走到候选页说明候选图已经生成过至少一次，换照片重来不该再算「新宠物第一次免费」，
  //   否则靠反复「换照片」就能无限刷免费额度。
  _createQuery(gen) {
    gen = gen || {};
    const base = gen.createNew ? 'createNew=1' : (gen.regenPetId ? 'regenPetId=' + encodeURIComponent(gen.regenPetId) : '');
    return (base ? base + '&' : '') + 'reroll=1';
  },

  // 回建宠页（换照片 / 去改名字共用）。
  // ⚠️ 名字只能等 create 页 onLoad 跑完之后再回填：那页只有「重画一版」分支会自己把名字拉回来，
  //    新建分支的输入框恒为空 —— 用户刚起好的名字得原样重打一遍。
  //    回填完【必须】调它的 refreshCanGen()：canGen 是派生值，不重算的话「开始做 TA 的主页」一直是灰的
  //    （.disabled 已 pointer-events:none，是真的点不动，不只是看着灰）。
  _goCreate(query, name) {
    wx.reLaunch({
      url: '/pages/create/create' + (query ? '?' + query : ''),
      success: () => {
        if (!name) return;
        try {
          const pages = getCurrentPages() || [];
          const p = pages[pages.length - 1];
          if (!p || typeof p.setData !== 'function') return;
          if (String(p.route || '').indexOf('pages/create/create') < 0) return;
          if (p.data.isRegen || p.data.name) return; // 重画分支自己会拉名字，别顶掉它
          p.setData({ name: name }, () => { if (typeof p.refreshCanGen === 'function') p.refreshCanGen(); });
        } catch (e) {}
      },
    });
  },

  // 收尾统一出口：写「已有宠物」标记 + 跳宠物房（成功/业务拒绝/用户放弃重试都走这）。
  // keepDraft：没保存上、先进去看看的那条路不清建档草稿（2026-09-19 create-6）。
  _finishAndGo(petId, keepDraft) {
    this._accepting = false;
    // 这一只已经建完 → 清掉人格表态记录 + 版本条，别让它跟着下一只走。
    //   版本条只服务「这一次建卡」；留着的话下一只宠物会看到上一只的几版形象。
    try { const app = getApp(); if (app && app.globalData) { app.globalData.personaVote = null; app.globalData.candVersions = null; } } catch (e) {}
    // ONBOARDING_UX §3-2：写「已有宠物」标记——routeBoot 判 B(回访落 pet)的唯一本地来源。
    try { wx.setStorageSync('mm_pet_created', 1); } catch (e) {}
    // 这一只建完 → 建档页存的草稿（照片 + 名字，见 create.js DRAFT_KEY）作废。
    //   刻意放在这里而不是跳 generating 那一刻：生成中把小程序杀掉的人回来还能带着照片和名字一键重试。
    if (!keepDraft) { try { wx.removeStorageSync('mm_create_draft'); } catch (e) {} }
    //   放在这里而不是建宠页之前，是刻意的：用户刚看到形象、最愿意多给两下的那一刻才问；
    //   而且这三项是品种养护知识库的入口——不问，36 个品种的内容对这只宠物一条都用不上。
    //   拿不到 petId（极端兜底/失败分支）就保持老行为直接进宠物房。
    // 2026-09-19 create-1：重画一版不进「再认识 TA 一下」——这只的品种生日性别本来就在，
    //   那一页只会把资料（连同物种）再写一遍；以前还写到了账号里第一只身上。直接回宠物房看新样子。
    const g = (getApp().globalData && getApp().globalData.genInput) || {};
    if (petId && !g.regenPetId) {
      // 🔴 把物种一起带过去（2026-08-11 修）：petinfo 原来只拿本机缓存的「第一只」推物种，
      //   拿不到就默认 'cat' —— 柯基被问「是英短还是布偶」。而这一刻我们【明明知道】是什么物种。
      //   ⚠️ 本函数没有 gen 形参（它是 _savePetThenGo 的），必须自己从 globalData 取（上面的 g）——
      //     直接写 gen 会在运行时 ReferenceError，而 node --check 查不出来（语法合法、跑到才炸）。
      const sp = g.species || '';
      wx.reLaunch({ url: '/pages/petinfo/petinfo?petId=' + encodeURIComponent(petId)
        + (sp ? '&species=' + encodeURIComponent(sp) : '') });
      return;
    }
    // 重画一版 / 拿不到 petId：直接回首页看新样子。首页是底栏标签页（2026-10-20）：switchTab + 重新加载，别的标签页留着
    tabNav.goTab('home', { reload: 1 });
  },

  // ② 再试一次：次数用完就点不动（按钮已置灰，见 .cand-retry.disabled），只记一条埋点
  onRetry() {
    if (this.data.rerollLeft <= 0) {
      track('reroll_limit_reached', {});
      return;
    }
    // 记录反馈并扣减次数
    const reason = this.data.feedbackChip || '';
    track('reroll_click', { reason });
    this.setData({ rerollLeft: this.data.rerollLeft - 1, feedbackChip: '' });
    // 标记「这只已经看过候选图了，这次是重做」——免费额度判定用（generating.js 的 isNewPetFirstShot）。
    //   不标的话，一只还没落库的新宠物反复点「再试一次」会一直命中「新宠物第一次免费」，等于无限白嫖。
    try {
      const gen = (getApp().globalData && getApp().globalData.genInput) || {};
      gen.isReroll = true;
      // 🔴 用户点的「哪里还不够像 TA」带去下一次生成（2026-08-10 接通）。
      //   在此之前 reason 只进埋点、打完就丢 → 「再试一次」发出去的请求与上次逐字段完全相同
      //   （同一张照片、同一段口令、无 seed），两版的差别纯粹是模型抽卡。用户以为自己在教 AI，其实没有。
      //   ⚠️ 只带 chip 的 id，绝不带自由文本；后端 api/genai/image.js 按白名单查表出句子。
      gen.rerollReason = reason;
      getApp().globalData.genInput = gen;
    } catch (e) {}
    wx.redirectTo({ url: '/pages/generating/generating' });
  },

  // 合规红线：禁「利诱分享」(分享给次数/解锁/积分/权益=封号雷)。分享一律纯自愿、不给任何回报。
  //   原 onShareUnlock「分享后多给 1 次」+ 用完面板已删；rerollLeft 用完即止，靠 onChange/onAccept 兜底。

  // 换一张照片：回建宠页保住「新建一只 / 重画哪只」的意图（不然会退回覆盖第一只），
  //   并把已经起好的名字带回去 —— 他只是想换张照片，没理由让他把名字重打一遍。
  onChange() {
    const gen = (getApp().globalData && getApp().globalData.genInput) || {};
    this._goCreate(this._createQuery(gen), gen.name || '');
  },
  // 🔁 排 bug 2-10（2026-10-13）：在最底层（候选页「换一张照片」redirect 过来的）点返回，以前一律去宠物房——
  //   还没宝贝的新人进去又被弹回首页、闪一下。统一走 home-nav.backOrHome：有宝贝回宠物房、没有去首页。
  onBack() { backOrHome(); },
});
