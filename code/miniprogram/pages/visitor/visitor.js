// 访客主页 sc-visitor · 朋友打开后的认识页（病毒传播入口）
// U-1：解析深链 petId/nfcToken 拉公开主页 + 原生分享；无参数才回退 DEMO。
// U-4：去数值化（删 mood:98/energy:62），认识关系用 pet_follows；收藏接口仅作历史兼容。
const { ASSET_BASE } = require('../../utils/tokens');
const api = require('../../utils/api');
const store = require('../../utils/store');
const circle = require('../../utils/circle'); // 仅同步旧邀请成功后的会员缓存；关注本身不再受圈子门限制。
const { track } = require('../../utils/track');
const { lightTap } = require('../../utils/haptics');
const { getPetById, sceneBg, getCardData } = require('../../utils/official-pets');
const { pickAnim } = require('../../utils/petMedia'); // 会动版按平台选 webp(iOS)/gif(安卓)
const clipPlayer = require('../../utils/clip-player'); // 动作片：计时从片子露出来起、按它自己的长度；第二次点用本机新文件从头放（2026-10-19，同首页）
const consentFlow = require('../../utils/consent-flow'); // 路人发位置之前的「单独同意」（和收货地址同一套，2026-10-20；晚上改成按钮上方一行勾）
// 发位置之前那份同意：位置存在境外（美国）、到期自动删——文案以服务端为准（lib/consent.js SIGHTING_CONSENT，按版本号固定）
function whereConsent() {
  return {
    id: 'sighting',
    get: () => api.getSightingConsent(),
    accept: (v) => api.acceptSightingConsent(v),
    declineTitle: '先不发了', declineTip: '不发位置也没关系，谢谢你留意 TA。',
  };
}
const { demoPetPosts } = require('../../utils/social-demo'); // 主页动态兜底真照(仅开发/体验版预览)
const petBlocks = require('../../utils/pet-blocks'); // 主页装修积木块（只读展示，与宠物房同一套解析）
const { SOCIAL_UI_ENABLED, FAMILY_UI_ENABLED } = require('../../utils/build-flags');
const { getPersona, freshTags, freshQuote } = require('../../utils/personas');
const lostWin = require('../../utils/lost-window'); // 走丢求助「还开着吗」——和主人主页 / 资料页同一份判法
// 走丢开着时，封面上 TA 头顶那句话（2026-09-19 · USER-2）：TA 自己开口求助，朋友第一眼就知道这是在找主人。
const LOST_BUBBLE = '我走丢了，帮我找找主人好吗';
const { normalizeSkills, skillLine } = require('../../utils/pet-skills'); // 会的本领：清单 / 图标 / 那句「我会X哦」三处共用
// 开场那句跟着右边那排走（2026-09-18）：主人挑了本领，右排就换成本领，「可以摸摸我」对不上了（摸摸那颗已经不在）。见 _syncGreet。
const GREET = '初次见面，可以摸摸我～';
const GREET_SKILLS = '初次见面，看看我会什么～';
//   整张卡挪到白卡最后（visitor.wxml .v-persona），往下滑就到。
function personaCodeOf(s) {
  const m = String(s || '').match(/[A-Za-z]{4}/);
  const t = m ? m[0].toUpperCase() : '';
  return getPersona(t) ? t : '';
}
const A = ASSET_BASE;
const DEFAULT_BG = 'grad:dawn';
// 版本判定：仅开发/体验版给「动态宫格」兜底示例真照，正式版严格只显真实已过审内容。
let _vEnv = 'release';
try { const _a = wx.getAccountInfoSync && wx.getAccountInfoSync(); _vEnv = (_a && _a.miniProgram && _a.miniProgram.envVersion) || 'release'; } catch (e) {}
const V_ALLOW_DEMO = _vEnv !== 'release';

// 「TA 会的把戏」只展示这只宠物**真实解锁**的把戏。
//   撒娇/蹦跳那两枚曾经写死给每只宠物，朋友看到的其实是同一份，占着主页一块显眼位置却零信息量，
//   还会稀释「这只很独特」的观感——已撤（2026-07-26）。主人花券教的把戏，价值就在于朋友能看到，
//   所以这块不删：解锁一个显示一个，零解锁整块隐藏。Phase 2 接 pet.skills 时往这里加。
const ALIVE_TRICK = { slot: 'alive', name: '会动', icon: A + '/icons/sparkle.svg' };
// 来源标签：按打开渠道(options.from)显示这张主页怎么到朋友手上的；没带/不认识的渠道按扫码算
// 来源标签(SOURCE_TEXT)已删（2026-07-28）：舞台上不再显示「你是怎么点进来的」，见 visitor.wxml .v-hero-source 注释。
// 已下线的「记住 TA」本地收藏：[{petId,name}]。和「关注」在用户脑子里是同一件事，不复活。
//   老用户手机上可能还留着一份 → 首次打开主页时并进「最近遇见」再清掉，不直接丢用户数据。
const LEGACY_REMEMBER_KEY = 'mm_remembered_pets';

Page({
  data: {
    familyUi: FAMILY_UI_ENABLED, // 家人一起养入口总开关（utils/build-flags.js · 2026-10-07 提审闸）
    safeTop: 20,
    socialUiEnabled: SOCIAL_UI_ENABLED,
    // 社交减法（后台 SOCIAL_SLIM，utils/social-slim.js）开着时＝false：藏「已关注」和「N 个朋友关注 TA」。
    //   「关注 TA」按钮后台本来就不给（canFollow=false）；拉到公开接口那一刻再按它刷新一次（见 _mergeKnownSocial）。
    followUi: true,
    icon: {
      nfc: A + '/mm-p5-nfc-tap-v5.png',
      star: A + '/mm-p5-energy-star-v5.png',
      heart: A + '/mm-p5-mood-heart-v5.png',
      paw: A + '/social-ill-paw.png',
      chat: A + '/mm-icon-chat-v4.png',
      gift: A + '/social-ill-gift.png',
      share: A + '/mm-p5-share-nodes-v5.png',
    },
    petId: '',
    nfcToken: '',
    tagId: '',      // 扫防丢牌进来时手里那块牌的 id（凭据，只送后端，不进分享链接）
    tagContact: null, // 后端核过牌之后才给的「打给主人」：{phone(真号，只喂拨号), masked(页面显示), hasChip}
    tagged: false, // 名字旁「已挂牌」小标（首页 F 六.2）：后端 p.tagged，或后端核过手里这块牌（tagContact）
    ownerTagOn: false, // 主人扫自己的牌时，后端有没有给出拨号（=留了号且没关）。决定兜底那句说哪一版，见 wxml
    loadError: false, // M0 §1.5-8：带 petId 但拉取失败 → 显式错误态，绝不用 DEMO 冒充用户宠物
    loading: false,   // 带 petId/nfcToken 拉取中 → 显示空白骨架，不预置 mimi 头像(否则朋友以为宠物错了)
    pet: { name: '', type: '', quote: '', avatar: '', avatarFallback: '', bg: DEFAULT_BG, bgGrad: /^grad:/.test(DEFAULT_BG) },
    lost: null, // 走失模式开启时=主人联系方式{phone,wechat,note}，显示「帮我回家」卡；否则 null
    // 去数值化：认识=真实社交计数；情绪一律情绪词，不出现养成型分数
    stats: { collected: 0, followers: 0, following: 0 },
    relationship: { isFollowing: false, canFollow: false, busy: false },
    followLabel: '关注 TA',
    followIcon: A + '/social-ill-paw.png',
    today: { moodWord: '', mood: '', note: '' },
    bubble: GREET,                 // 互动气泡：点摸摸/打招呼/送心心（挑了本领＝点本领）会换话；开场那句见 _syncGreet
    bubbleTick: 0,                 // 换话「噗」地弹入：每次换台词在 0/1 间交替重放弹入动画（对齐主人页 .pet-says）
    petReact: '',                  // 点互动时宠物做哪个动作：'' / paw(蹭) / hi(点头) / heart(跳)
    particles: [],                 // 互动时从宠物身上升起的小图标
    moments: [],                   // 「TA 的日常」官方种子动态（只读 + 点爱心）
    posts: [],                     // A-4 公开动态：该宠物已过审的真实照片动态（后端 /api/posts?petId）
    momentImages: [],              // 「动态」卡片：最新一条的前 3 张图（朋友看=完整卡片，主人自己看=收起一行，见 pet.js）
    // 「动态」摘要条：真实用户读后端 posts，官方伙伴读本地种子 moments —— 统一成同一份形状喂给 WXML，
    //   页面模板不用再分两套判断（也就不会出现"官方页动态是空的"这种漏）。
    momentTop: null,               // {img,text,time,aigc}：最新一条
    momentTotal: 0,                // 「全部 N 条」里的 N
    momentPics: [],                // 「TA 的日常」照片墙：最近几条动态的首图，最多 3 张（见 _picsOf）
    picsMode: '',                  // '' | 'one' | 'two' | 'three'：照片墙按张数换排法，空＝整块不出现
    momentKind: '',                // 'post'=后端动态 | 'moment'=官方种子 | ''=没有动态，整条不显示
    isOfficial: false,             // 官方伙伴：显示「官方伙伴」标、隐去 AI 角标、第三行显示自我介绍
    fromName: '',                  // 犬舍署名「来自 ××」（2026-09-13）：从犬舍交接领走的宠物才有；空＝整行不渲染
    toonAvatar: '',                // 白卡骑缝圆头像=该宠物「自己生成的」卡通数字形象(静态白底)；没有就空(隐藏，绝不串成 mimi/别的宠物)
    heroTags: [],                  // 舞台「TA 的小标签」（前 3 个；与主人主页 stageTags 同口径）
    whoLine: '',                   // 身份行「3 岁 · 敏感小诗人」（见 _whoLine；品种刻意不带）
    personaType: '',               // 性格卡的 8 型代号（有 → 白卡最后出整张性格卡；名字下面那行性格字和小标签照常显示）
    // 「怎么跟 TA 相处」五行（2026-09-23）：公开接口给了 along（主人写的 + 关掉的行）才用五行；
    //   老后台没这个字段 / 官方伙伴 / 本机预览 → alongMode 空＝照旧三段小作文。
    alongMode: '',
    alongRows: null,
    clipPreload: [],               // 本领真动作切片的隐藏预加载（见 applyPublicPet 里 _skillClips）
    consent: { show: false, busy: false, viewOnly: false, version: '', title: '', paras: [], agree: '', decline: '', link: '', declineTip: '' }, // 点《说明》只读看全文的半屏（2026-10-20 晚起不再先弹）
    whereAgree: { ready: false, checked: false, accepted: false, version: '', title: '', paras: [], link: '' },
    whereFlash: false, whereShake: false,
    // 底部引导（名下没宠物的访客，2026-10-22 · 1.4.2 ③）：做是免费的、挂上牌才会动。入场券开着时照旧老字（见 wxml）。
    ctaHint: '免费做一个，挂上身份牌 TA 就会动',
    ctaBtn: '给我家宝贝也做一个',
    clipSrc: '', clipOn: false, clipFx: false, // 动作片那一层（舞台最上面）：地址 / 已经露出来 / 切换那几下不淡入淡出（见 _playClip）
    petLoaded: false,              // 上层（会动图）加载好了没：好了才淡入盖上、底层首帧淡出（2026-10-14）
    baseFail: false,               // 底层那张会动图首帧没加载出来 → 退回静态形象
    skills: [],                    // 会的本领 [{label, icon}]（主人挑的最多 3 样；有＝舞台右排换成本领，没挑＝照旧摸摸 / 打招呼 / 送心心）
    navSolid: false,               // 往下滑过名字那一行 → 顶上浮出奶白顶栏（见 onBodyScroll）
    bodyTop: 0,                    // 点封面上「TA 走丢了」→ 滚到「帮我回家」那一组（见 onLostJump）
    identity: { line: '', solo: false }, // 身份行「柯基 · 3 岁 · 男孩子」：服务端 buildIdentity 算好后原样用，前端不重算
    isMine: false,                 // 主人预览自己主页(from=preview)：空日常给引导、隐藏「自己也做一张」裂变卡
    canModerate: false, petHidden: false, // 管理员才看得到的「藏起这只 / 恢复展示」（2026-09-14 · 人脸宠物，api/admin/pet-hide.js）
    copyLook: { open: false, loading: false, pets: [], pickId: '', pickName: '', pickLook: '', name: '', busy: false }, // 复制形象到我的宝贝（2026-10-01 · 仅管理员，api/admin/pet-copy-look.js）
    homeBlocks: [],                // 主人在宠物房「装修」摆好的主页积木块（只读展示；photo 已由服务端按白名单解析出真实图）
    hasPersonaBlock: false,        // 画布里已经有「性格报告」块 → 舞台那行性格串让位，别一屏说两遍
    showBio: false,                // 小传该不该单独成卡：有小传 且 画布里没摆「灵魂小传」块时才显示
    fromTag: false,                // 从实体牌(扫码/碰一下 NFC)进来 → 才显示联系主人那一块（拨号卡 / 兜底一句，见 wxml）
    whereSent: false,              // 路人已经告诉主人位置了（按钮换成「再发一个位置」）
    // 「TA 会的把戏」只读展示（炫耀/传播点）：只放真实解锁的，零解锁整块不出现（见 _setTricks）。
    //   Phase 2 才把该宠物真实解锁的特别把戏(pet.skills)一起显示、可点看动作视频。见 EXEC_BRIEF_SKILLS。
    tricks: [],
    // 回赠横幅：朋友按了底栏「回赠我的主页」→ 分享卡带 gift=1 & name=<发送方宠物名>，打开即在顶部致意一句 + 一键关注。
    //   纯读 URL 参数渲染：不建 gift 表、不写后端状态、不做「待回赠」小红点（社交欠债感与「温柔治愈」定位相斥）。
    gift: false,
    giftName: '',           // 发送方宠物名；拿不到就走「朋友回赠了一张主页给你」兜底，绝不露空字符串
    isPreview: false,       // 主人从分享页预览(from=preview)：吸底 CTA 不打扰
    hasOwnPet: false,
    ticket: false, // 入场券开着、手里没牌（utils/entry-gate blocked()）→ 底下那颗按钮写「挂一块牌」、去说明页
    clipPreload: [],        // 官方咪咪：待机图加载完后隐藏预下载三段互动切片，点摸摸/打招呼/送心心才不会空一下
  },

  // 主人装修的主页块（只读）：布局 + 该宠物实时字段 → 展示块。photo 若布局自带 img(公开接口已解析)直接用，
  //   否则按 postId 从已加载的动态里取（主人本地预览）。keepEmpty=false：内容为空/图取不到的块悄悄不显示。
  _buildHomeBlocks(layout, ctx) {
    const photoById = {};
    (this.data.posts || []).forEach((p) => { if (p && p.id && p.images && p.images[0]) photoById[p.id] = { img: p.images[0], text: p.text || '' }; });
    return petBlocks.resolveBlocks(layout || [], Object.assign({ photoById }, ctx || {}), { keepEmpty: false });
  },
  _applyHomeBlocks(layout, ctx) {
    let lay = Array.isArray(layout) ? layout : [];
    // 主人从没进过「装修」→ 后端存的布局是空的（pet.js _initBlocks 只给官方示例宠物兜默认摆法）。
    //   那正是主页最常被分享的时刻：刚做完宠物立刻发给朋友。此时画布空、小传空、没动态，
    //   白卡里剩下的 100% 是产品自己的东西，关于这只宠物一个字都没有——而这恰恰是朋友判断
    //   「值不值得我也做一张」的那一屏。这里现算一套默认摆法兜底：只用于渲染，不落库、不回写后端
    //   （"只存怎么摆、不存内容快照"的契约没破）。内容都是公开接口本来就返回的：宣言(空则该块
    //   自动消失)、性格(AI 初判恒有)、今日心情(后端恒兜底)。
    if (!lay.length) {
      try { lay = petBlocks.defaultLayout(ctx || {}) || []; } catch (e) { lay = []; }
    }
    this._homeLayout = lay;
    this._homeCtx = ctx || {};
    const blocks = this._buildHomeBlocks(this._homeLayout, this._homeCtx);
    // 舞台/小传要不要让位，取决于画布里已经摆了什么 —— 同一句话不在一屏里说两遍。
    const has = (t) => blocks.some((b) => b && b.type === t);
    // ⚠️ bio 两个来源都要认：走公开接口那条路 ctx 里带 bio；主人本地预览/官方伙伴那两条
    //    调用点的 ctx 没有 bio，只能回落到已经 setData 进去的 pet.bio（三条路都是先 setData(pet)
    //    再调本函数，取得到）。只认其中一个都会让某条路的小传凭空消失。
    const bio = (ctx && ctx.bio) || (this.data.pet && this.data.pet.bio) || '';
    this.setData({
      homeBlocks: blocks,
      hasPersonaBlock: has('persona'),
      // 🔴 2026-08-08：判断从 `!!bio && !has('bio')` 改回 `!!bio`。
      //    原判断是为了「画布里已经摆了小传，就别在下面再渲一遍」——而画布(.v-deco)当天已撤下，
      //    再留着这个条件，凡是曾经把小传摆上主页的宠物，has('bio') 恒真 → 小传两处都不显示，
      //    主人写的那段话彻底消失且毫无提示。画布不在了，唯一的家就是这张卡。
      showBio: !!bio,
    });
  },
  // 点「链接」块（小红书/Instagram/网站…）：微信打不开外部链接/App，复制账号名或网址 + 提示去对应 App 打开
  onBlockTapLink(e) {
    const d = e.detail || {};
    const b = (this.data.homeBlocks || []).find((x) => x && x.id === d.id);
    if (!b || !b.value) return;
    wx.setClipboardData({
      data: b.value,
      success: () => wx.showToast({ title: '已复制' + (b.sub || 'TA 的主页') + '，去 App 里粘贴打开吧', icon: 'none' }),
    });
  },

  // 点主页上的块 → 往里走一层。以前这页除了外链块什么都点不动：朋友刚对这只宠物起兴趣，
  //   却只能返回或分享，主页是条断头路。现在性格块进性格报告、照片块进那条动态。
  //   ⚠️ 性格报告要带上「这是谁」（名字 + 头像），否则那一页会去读本机自己的宠物，
  //      朋友会在别人家的报告上看到自己家宠物的脸；viewer=1 同时关掉「重新测一测」
  //      （不能邀请朋友去测别人家的宠物，那还会覆盖他自己的测试结果）。
  onBlockTap(e) {
    const d = e.detail || {};
    const pet = this.data.pet || {};
    if (d.type === 'persona') {
      const type = (pet.persona && pet.persona.type) || '';
      if (!type) return;
      const q = ['pt=' + encodeURIComponent(type), 'viewer=1', 'from=visitor', 'pid=' + encodeURIComponent(this.data.petId || '')];
      if (pet.name) q.push('name=' + encodeURIComponent(pet.name));
      if (/^https?:/i.test(pet.avatar || '')) q.push('av=' + encodeURIComponent(pet.avatar));
      track('visitor_interact', { petId: this.data.petId, kind: 'block_persona' });
      this._push('/pages/persona/persona?' + q.join('&'));
      return;
    }
    if (d.type === 'photo' && d.postId) {
      track('visitor_interact', { petId: this.data.petId, kind: 'block_photo' });
      this._push('/pages/post/post?id=' + encodeURIComponent(d.postId));
    }
  },

  onLoad(options) {
    options = options || {};
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });

    let petId = options.petId || options.scene; // 扫码场景可能从 scene 带入
    // 预览按钮（pet.js onPreviewCard）每次都会带上真实 petId，这里只是兜个万一的底：
    // 要是哪天真出现「预览但 URL 没带 petId」的入口，退回本地宠物的 id，而不是让下面 loadPublic 空转。
    if (!petId && (options.from || '') === 'preview') {
      const _m = store.getMyPet && store.getMyPet();
      if (_m && _m.id) petId = _m.id;
    }
    const nfcToken = options.nfcToken;
    // 防丢牌 id：扫牌进来时由 claim 页透传过来。后端用它核对「这块牌绑的就是这只」，
    //   核过了才给「打给主人」那颗按钮。⚠️ 它是凭据，只往后端送，绝不写进任何分享链接。
    const tagId = String(options.tag || '').trim();
    const from = options.from || '';
    // 回赠卡带来的发送方宠物名：微信一般已解码，这里再兜一层（含 % 的名字二次解码会抛错→保留原样）。
    let giftName = String(options.name || '');
    try { giftName = decodeURIComponent(giftName); } catch (e) {}
    this.setData({
      petId: petId || '',
      nfcToken: nfcToken || '',
      tagId,
      isPreview: from === 'preview',
      // 手里拿着实体牌扫码/碰一下的人，才会真的想联系主人 → 只对他显示联系主人那一块。
      fromTag: !!nfcToken || !!tagId || from === 'nfc',
      // 必须真指向某张主页才致意：无 petId/nfcToken 时页面回退成官方示例，那儿说「回赠给你」是假的。
      gift: String(options.gift || '') === '1' && from !== 'preview' && !!(petId || nfcToken),
      giftName: giftName.trim().slice(0, 12), // 名字过长会把横幅撑变形，收一收（只是展示，不影响数据）
      hasOwnPet: !!(store.getMyPet && store.getMyPet()),
      // 只读本机记下的（用过小程序、拉过 /api/me 的人）；路人第一次扫进来不知道 → 照旧那句、照旧去建档页，建档页自己再问一次。
      //   这里刻意不为它去拉 /api/me：扫牌的路人大多只看一眼，不该因为一颗按钮的字给每个路人建一个账号。
      ticket: (() => { try { return require('../../utils/entry-gate').blocked(); } catch (e) { return false; } })(),
    });
    if (String(options.gift || '') === '1' && from !== 'preview') track('gift_card_opened', { petId: petId || '' }); // 回赠环漏斗：发出→打开→关注
    // 发位置那一行勾：这台手机同意过哪一版就先显示已勾。只看本机、不请求后台（同上：不为一行字给每个只看一眼的路人建账号）；
    //   真正核不核得上，点「在地图上选位置」那一下 consentFlow.ensure 会向服务端再核一遍（版本变了会取消勾、请路人再看一眼）。
    if (this.data.fromTag) {
      const seen = consentFlow.remembered(whereConsent());
      if (seen) this.setData({ 'whereAgree.checked': true, 'whereAgree.version': seen });
    }
    this._migrateRemembered();
    // 邀请制(冷启动 §A)：分享卡带 ?invite=<inviterUserId>，朋友打开落地页(本页)即静默建立邀请关系。
    //   主人自己预览(from=preview)不算；同一个邀请人只本机调一次(server 端也幂等，这里只省一次网络请求)。
    // _invitedHere：本次是被邀请落地 → 宠物数据到手后顺手存邀请人宠物名(mm_inviter_name)，
    //   全封闭大门引导页(pages/gate)拿它做「{宠物名}」邀请你进来 的社交背书；拿不到就不显，绝不造假。
    this._invitedHere = !!(options.invite && from !== 'preview');
    if (options.invite && from !== 'preview') this._acceptInvite(options.invite);
    // 主人「预览朋友看到的样子」→ 有真实 petId 就走跟朋友【完全同一条】真接口（下面 loadPublic）。
    //   🔴 2026-07-28 改：以前这里无条件走 applyMine（纯本地拼一份假数据）——心情写死"开朗"、
    //   核对时，看到的其实是另一套代码渲出来的另一份数据，不是朋友真会收到的响应。
    //   预览要回答的问题只有一个：「朋友打开这个链接会看到什么」——答案只能来自朋友真正会打的那个接口。
    //   applyMine 只留给唯一站得住脚的场景：本地宠物压根还没落到后端(没有 petId)，那时候
    //   loadPublic 根本发不出请求，退回本地渲染好过白屏。
    if (from === 'preview' && !petId) {
      // 真的连本地 id 都没有(宠物还没落到后端)：loadPublic 发不出请求，退回本地渲染，好过白屏。
      const mine = store.getMyPet && store.getMyPet();
      if (mine && (mine.avatar || mine.imageUrl)) { this.applyMine(mine); return; }
    }
    // 走到这里：有 petId（无论从 URL 还是上面补的本地兜底），下面 loadPublic() 会用它 —— 预览和
    // 朋友真打开走的是同一条真实数据路径，isMine 由后端 isOwner 判定（见 applyPublicPet）。
    // 官方示例宠物(mimi/puding/naitang)→本地直出正确那只(后端没种这几只，避免点谁都退回 mimi/报错)。
    // 真实用户主页(其它 id / nfcToken)→走后端公开接口。都没有→回退 DEMO。
    const known = petId ? getPetById(petId) : null;
    if (known) this.applyKnownPet(known);
    else if (petId || nfcToken) this.loadPublic();
    else this.fallbackDemo();
  },

  // 主人预览自己的主页：用本地「我的宠物」渲染（字段对齐 visitor 形状）。
  applyMine(mp) {
    const persona = mp.persona || {};
    const type = [persona.type, persona.name].filter(Boolean).join(' · '); // 零 emoji 红线：性格串不带表情
    this.setData({
      loadError: false,
      loading: false,
      isMine: true,
      petId: mp.id || '',
      pet: {
        name: mp.name || '我的宝贝',
        type: type,
        quote: persona.tagline || persona.quote || mp.declaration || '初次见面，多多关照～',
        avatar: mp.avatar || mp.imageUrl || '/assets/mimi-avatar.png',
        avatarFallback: '',
        bg: mp.scene ? sceneBg(mp.scene) : DEFAULT_BG,
        bgGrad: /^grad:/.test(mp.scene ? sceneBg(mp.scene) : DEFAULT_BG), // 纯色渐变舞台→渲染 CSS 渐变而非图
        bio: mp.bio || '', // P0-4 灵魂小传（主人预览自己主页：取本地）
      },
      stats: { collected: 0, followers: 0, following: 0 },
      relationship: { isFollowing: false, canFollow: false, busy: false },
      today: { moodWord: '开朗', mood: '', note: '' },
      moments: [],
      toonAvatar: mp.avatar || mp.imageUrl || '', // 主人预览：圆头像=自己宠物的卡通静态形象
      // 同上：三条路径都要给 whoLine/heroTags，否则这一态的舞台会缺一行（2026-08-09）
      personaType: personaCodeOf(persona.type),
      skills: normalizeSkills(mp.skills), // 主人主页挑本领时顺手写进本地「我的宠物」（pet.js _saveSkills）
      whoLine: [persona.type, persona.name].filter(Boolean).join(' · '),
      // 别的型自带的那组（性格换过、标签没跟上）按现在这一型显示——和主人主页 stageTags 同一个判据（personas.freshTags，2026-09-22）
      heroTags: ((mp.tags && mp.tags.length ? freshTags(persona.type, mp.tags) : (persona.tags || [])) || []).filter(Boolean).slice(0, 3),
      // 主人自己预览也能看到走失卡（验证用）。只认「开着且没到时限」，和后台对外的判法一致（到点了朋友那边就没有了）。
      lost: (function () { try { const l = store.getPetData(mp.id).lost; return lostWin.isActive(l) ? l : null; } catch (e) { return null; } })(),
    });
    if (this.data.lost) this.setData({ bubble: LOST_BUBBLE });
    this._setTricks(!!(mp.idleAnim || mp.idleWebp || mp.idleGif)); // 本地宠物做过会动版 → 把戏加「会动」
    this._syncGreet();
    // 主人预览：用本地布局 + 本地字段拼装置修块（photo 图在 loadPetPosts 拉到动态后再补齐）
    this._applyHomeBlocks(Array.isArray(mp.homeLayout) ? mp.homeLayout : [], {
      declaration: mp.declaration || (persona.tagline || ''),
      signatureMove: mp.signatureMove || '',
      persona: { type: persona.type || '', name: persona.name || '' },
      moodWord: '开朗',
      tags: (mp.tags && mp.tags.length ? mp.tags : (persona.tags || [])),
    });
    this.loadPetPosts(mp.id, mp.name); // 主人预览自己主页：也带上自己的公开动态宫格
  },

  // 官方示例宠物：本地权威数据直出（会动透明形象 + 人设 + 台词 + 该宠物的场景背景）
  applyKnownPet(p) {
    // 官方咪咪带整套互动切片(摸摸蹭/打招呼歪头/送心心蹦)→存起来，onParticle 点互动时切到对应切片再回待机
    this._clips = p.clips || null;
    this._idleClip = p.avatar || '';
    const bg = p.bg || DEFAULT_BG;
    this.setData({
      loadError: false,
      loading: false,
      petId: p.id,
      // bgGrad：官方三只的 scene 已统一成 'grad:dawn' → 顶部渲软光舞台而不是森林/卧室实景（2026-07-19）
      // idle / still：底层双层用（会动待机 + 和它同构图的包内首帧 mini），见 wxml .v-pet-base（2026-10-14）
      pet: { name: p.name, type: p.type, quote: p.quote, avatar: p.avatar, avatarFallback: p.avatarFallback, idle: p.avatar || '', still: p.mini || '', bg: bg, bgGrad: /^grad:/.test(bg), bio: p.bio || '' },
      petLoaded: false, baseFail: false,
      isOfficial: !!p.official, // 官方伙伴：显示「官方伙伴」标、隐去 AI 角标；舞台第三行显示自我介绍而不是来源
      fromName: '',             // 官方伙伴不是犬舍交的
      stats: { collected: 0, followers: 0, following: 0 },
      relationship: { isFollowing: false, canFollow: false, busy: false },
      today: { moodWord: '开朗', mood: '', note: '' },
      moments: p.moments || [],
      toonAvatar: p.poster || '', // 官方宠物：圆头像=各自的静态卡通头像(poster)，不用真照
      // 🔴 2026-08-09 补：舞台那行性格串原来靠 .v-hero-type 渲染（读 pet.type），
      //    同日改版把那一行换成了 whoLine，但只在 applyPublicPet（真实用户那条路）里算了 whoLine ——
      //    官方宠物走的是本分支，没跟上 → 咪咪页上「INFP · 敏感小诗人」整行消失，
      //    官方宠物没有生日，所以 whoLine 就是性格串本身（p.type 已是「INFP · 敏感小诗人」）。
      personaType: personaCodeOf(p.type),
      skills: [], // 官方伙伴没有主人挑的本领
      whoLine: p.type || '',
      // ⚠️ 标签取 getCardData(...).ctx.tags —— 那是官方三只自己写好的一份（utils/official-pets.js CARDS）。
      //    我一开始写成 personas.tagsOf(...)：那个方法不存在，personas 在本文件也没 import，
      //    直接就是 ReferenceError 把整页打白。下面本来就要调一次 getCardData，用同一份数据最省也最稳。
      heroTags: (((getCardData(p.id) || {}).ctx || {}).tags || []).filter(Boolean).slice(0, 3),

    });
    // 官方伙伴的只读主页：布局+内容全部来自 utils/official-pets.js 的单一配置，
    //   再走与真实用户【同一个】解析器 → 卡片材质/圆角/光效两边永远一致。
    const card = getCardData(p.id);
    if (card) this._applyHomeBlocks(card.layout, card.ctx);
    this._setMomentTop();
    this._setTricks(/\.(webp|gif)(\?|#|$)/i.test(p.avatar || '')); // 官方宠物形象是会动素材 → 把戏加「会动」
    if (!this.data.isPreview) this._recordEncounter({ petId: p.id, name: p.name, persona: p.type, image: p.poster || '', official: true });
    this._saveInviterName(p.name);
    // 官方伙伴「动态」＝自带精选真实照片（getMoments，已在上面 setData 进 moments），不再拉后端 getPetPosts
    //   momentTop 由 _setMomentTop 从 moments 现算，点「全部 N 条」进 pet-daily 看同一份，不再有单独日常宫格。
    // 官方伙伴的关系必须来自账号级后端，不能把本地示例误当已关注 —— 但只取「关系」这一件事。
    api.getPublicPet(p.id).then((data) => this._mergeKnownSocial(data)).catch(() => {});
  },

  // 官方宠物专用的轻量合并：只并关注状态与计数，形象/场景/把戏一律留本地权威定义。
  //   为什么不走 applyPublicPet：后端种子没有 idleWebp/scene，整体覆盖会把会动待机图换成静态旧快照、
  //   把每只各自的场景冲成默认「家里」、把「会动」把戏撤掉 —— 用户会看到形象在打开后突然变一次。
  //   applyPublicPet 本体不能改：真实用户主页那边就是要以后端为准。
  _mergeKnownSocial(p) {
    p = p || {};
    const followState = this.formatFollowState({
      isFollowing: !!(p.relationship && p.relationship.isFollowing),
      canFollow: !!(p.relationship && p.relationship.canFollow),
      busy: false,
    });
    this.setData(Object.assign({
      stats: {
        collected: (p.stats && p.stats.collected) || 0,
        followers: (p.stats && p.stats.followers) || 0,
        following: (p.stats && p.stats.following) || 0,
      },
      followUi: !(p.socialSlim === true || (p.socialSlim !== false && require('../../utils/social-slim').slimOn())),
    }, followState));
  },

  // 被邀请落地时把邀请人的宠物名存本地（只在真拿到名字时写；供 gate 引导页做社交背书）
  _saveInviterName(name) {
    if (!this._invitedHere) return;
    name = (name || '').toString().trim();
    if (!name) return;
    try { wx.setStorageSync('mm_inviter_name', name); } catch (e) {}
  },

  // A-4 公开动态宫格：拉该宠物已过审的真实照片动态（后端已做展示 gate，只回可展示的）。
  //   开发/体验版：后端没有可展示动态时，按宠物名兜底一张示例真照(豆豆/cici)，让主人先看到效果；
  //   正式版(V_ALLOW_DEMO=false)：严格只显真实内容，为空就为空(不塞示例)。name 用于兜底匹配。
  //   ⚠️ 官方伙伴(skipDemo=true)不吃这份兜底：它们自带一套策划好的真实照片种子(official-pets.js MOMENTS)，
  //     被 PET_DEMO_POSTS 里同名的示例帖顶掉的话，咪咪的动态就会和布丁/奶糖对不上（三只必须同一套规则）。
  loadPetPosts(petId, name, skipDemo) {
    const fallback = (V_ALLOW_DEMO && !skipDemo) ? demoPetPosts(name) : [];
    this._setPosts(fallback); // 先立即显示兜底真照(不等网络/防云调用挂起时一直空)
    if (!petId) return;
    api.getPetPosts(petId).then((r) => {
      const items = (r && Array.isArray(r.items)) ? r.items : [];
      if (items.length) {
        this._setPosts(items); // 有真实已过审动态才覆盖示例(圆头像固定用卡通形象，不再取真照)
        // 主人预览：装修区若含 photo 块，等真实动态到手再补齐图（公开访客的 photo 图服务端已带，不受影响）
        if (this._homeLayout && this._homeLayout.some((b) => b && b.type === 'photo')) {
          this.setData({ homeBlocks: this._buildHomeBlocks(this._homeLayout, this._homeCtx) });
        }
      }
    }).catch(() => {}); // 失败保留兜底
  },
  // 统一设置动态：momentImages 提前切好最新一条的前 3 张图，喂「动态」卡片（朋友看到的完整卡片见 pet-blocks 同款样式）
  _setPosts(list) {
    const all = Array.isArray(list) ? list : [];
    const latest = all[0] || null;
    this.setData({ posts: all, momentImages: (latest && Array.isArray(latest.images)) ? latest.images.slice(0, 3) : [] });
    this._setMomentTop();
  },

  // 「动态」摘要条（主页只露最新一条）：真实用户读后端动态，官方伙伴读自带精选真实照片。
  //   ⚠️ 图都必须是【真实生活照】——卡通形象只许出现在顶部舞台（见 official-pets.js MOMENTS 铁律）。
  //   🔴 刻意【不】带品种：朋友正看着上面那只会动的橘猫，再写一遍「橘白短毛猫」是废话
  //   ⚠️ 年龄只能从后端 identity.line 里抠：public.js 的 buildIdentity 把「品种 · N 岁 · 性别」
  //      拼成一个串再下发，没有结构化的 age 字段。抠「N 岁」这一段是可靠的（格式固定），
  //      比在前端重算年龄安全——生日口径只有后端一份，别在这儿开第二份。
  //      后端哪天补了结构化 age，这里换成直接读即可。
  //   与主人自己的主页同一个格式（pet.wxml 身份行＝「3 岁 · 敏感小诗人 · 测一测 ›」），
  //   两页一套版式，才不会再出现「我看到的和朋友看到的不一样」。
  _whoLine(p) {
    const line = String((p && p.identity && p.identity.line) || '');
    const age = (line.match(/\d+\s*(?:岁|个月|周)/) || [''])[0]; // 09-18 起后台给「N 岁 / N 个月 / N 周」（lib/pet-age.js）
    const persona = String((p && p.type) || '').trim(); // 「INFP · 敏感小诗人」
    return [age, persona].filter(Boolean).join(' · ');
  },
  _setMomentTop() {
    const posts = this.data.posts || [];
    const moments = this.data.moments || [];
    if (posts.length) {
      const t = posts[0];
      this.setData(Object.assign({
        momentKind: 'post',
        momentTotal: posts.length,
        momentTop: { img: (t.images || [])[0] || '', text: t.title || t.text || '记了一条新的', time: t.timeText || '', aigc: !!t.aigc, likes: t.likes || 0, favs: t.favs || 0 },
      }, this._picsOf(posts.map((p, i) => ({ img: (p.images || [])[0] || '', i })), posts.length)));
    } else if (moments.length) {
      const t = moments[0];
      this.setData(Object.assign({
        momentKind: 'moment',
        momentTotal: moments.length,
        momentTop: { img: t.img || '', text: t.text || '', time: t.time || '', aigc: false, likes: t.likes || 0, favs: t.favs || 0 },
      }, this._picsOf(moments.map((m, i) => ({ img: m.img || '', i })), moments.length)));
    } else {
      this.setData({ momentKind: '', momentTotal: 0, momentTop: null, momentPics: [], picsMode: '' });
    }
  },
  //   排法跟着条数走，像相册一样自然长大 —— 主人一张照片都不用挑：
  //     0 张有图的 → picsMode='' → 整块不出现（不写「还没有动态」：那是替主人道歉，
  //                 还顺带告诉朋友"这人没在用"；朋友该看到的是一张短但完整的主页）
  //     1 张 → 'one'   独占一行的大图。就一条时用小缩略图既小气、也浪费了唯一一张真实照片
  //     2 张 → 'two'   等宽并排。刻意不做一大一小——那会让人以为左边更重要，其实只是发得早晚不同
  //     3 张以上 → 'three' 只露三张 + 右上「全部 N 条 ›」。主页是「认识 TA」，不是相册
  //   ⚠️ 只收有图的：纯文字动态进不了照片墙，但它仍然算在 momentTotal 里（「全部 N 条」要说真话）。
  //      一条图都没有、却有文字动态时，picsMode='' 让 WXML 退回原来那张文字摘要卡，不至于整块消失。
  //   ⚠️ 「全部 1 条 ›」不出现：点进去还是这一条，那个链接是骗人的。见 WXML 里 picsMode !== 'one'。
  _picsOf(list, total) {
    const pics = (list || []).filter((x) => x && x.img).slice(0, 3);
    const MODE = { 1: 'one', 2: 'two' };
    return { momentPics: pics, picsMode: pics.length ? (MODE[pics.length] || 'three') : '', momentTotal: total };
  },

  // 点「动态」摘要 / 点「全部 N 条」→ 一律进「TA 的日常」完整时间线（主页不再自带日常宫格，
  //   日常只在这条动态入口后面）。真实用户与官方伙伴同一个入口，pet-daily 按 petId 各取各的数据。
  onMomentTap() { this.onOpenAllPosts(); },
  onMomentAll() { this.onOpenAllPosts(); },

  // 点「动态」卡片 → 进朋友圈式详情(配文/评论)；兜底示例照(id 前缀 pd-)没有真实后端帖 → 退回看大图。
  onPreviewPost(e) {
    const i = e.currentTarget.dataset.i;
    const post = (this.data.posts || [])[i];
    if (post && post.images && post.images.length) {
      if (post.id && !/^pd-/.test(String(post.id))) {
        this._push('/pages/post/post?id=' + encodeURIComponent(post.id));
        return;
      }
      wx.previewImage({ current: post.images[0], urls: post.images });
      return;
    }
    // 官方伙伴那条分支（2026-08-08 补）：官方宠物的日常来自本地种子 moments，不是后端 posts，
    //   也没有帖子 id。照片墙对官方页照样渲染，点下去却在这儿 return＝静默无反应
    //   （这一页正是新用户第一次进来试玩看到的那张卡，点不动最伤）。没有帖详情就看大图。
    const ms = this.data.moments || [];
    const m = ms[i];
    if (!m || !m.img) return;
    wx.previewImage({ current: m.img, urls: ms.map((x) => x && x.img).filter(Boolean) });
  },
  // 「全部（N）」→ 完整时间线页(该宠物全部动态，只读；pet-daily 本就支持非 mine 的访客只读模式)
  onOpenAllPosts() {
    if (!SOCIAL_UI_ENABLED) return;
    const pet = this.data.pet || {};
    if (!this.data.petId) return;
    track('pet_daily_all_enter', { petId: this.data.petId, from: 'visitor' });
    this._push('/pages/pet-daily/pet-daily?petId=' + encodeURIComponent(this.data.petId) + '&name=' + encodeURIComponent(pet.name || ''));
  },

  // 拉公开主页：失败→显式错误态(M0 §1.5-8)，不静默 DEMO 冒充；带失败率埋点
  loadPublic() {
    const { petId, nfcToken, tagId } = this.data;
    this.setData({ loadError: false, loading: true });
    const p = petId ? api.getPublicPet(petId, tagId) : api.getPublicPetByNfc(nfcToken);
    p.then((data) => {
      // petId 必须带上：后端 echoFromEvent 靠它把这次浏览记成主人的「有人来看过主页」；不带就静默丢掉（T-ECHO）。
      track('visitor_load', { ok: true, via: petId ? 'petId' : 'nfc', petId: (data && data.id) || petId || '' });
      this.applyPublicPet(data);
    }).catch(() => {
      // §④ 扫码 scene 可能带的是短 token 而非 petId：按 petId 取不到时，回退按 nfcToken 再解析一次。
      const tok = nfcToken || petId;
      if (petId && tok) {
        api.getPublicPetByNfc(tok)
          .then((data) => { track('visitor_load', { ok: true, via: 'nfc_fallback', petId: (data && data.id) || '' }); this.applyPublicPet(data); })
          .catch(() => { track('visitor_load', { ok: false, via: 'petId', petId: petId || '' }); this.setData({ loadError: true, loading: false }); });
        return;
      }
      track('visitor_load', { ok: false, via: petId ? 'petId' : 'nfc', petId: petId || '' });
      this.setData({ loadError: true, loading: false });
    });
  },
  onRetryLoad() { this.loadPublic(); },

  // 家里人申请一起照顾（家人一起养 2d · 屏①）。只在扫身份牌进来(有 tagId)、没开走丢广播、
  //   且不是主人自己预览时才出现（入口可见性由 wxml 的 wx:if 管）。带着这块牌的 tagId 去申请页。
  onApplyFamily() {
    const tag = this.data.tagId || '';
    if (!tag || !FAMILY_UI_ENABLED) return;
    wx.navigateTo({ url: '/pages/family-join/family-join?tagId=' + encodeURIComponent(tag) });
  },

  // 🔴 红线：接受邀请不给邀请人任何生成次数/积分——只建立关系 + 埋点，回报仅「已加入」的社交反馈(见 pet.js toast)。
  _acceptInvite(inviterId) {
    inviterId = String(inviterId || '').trim();
    if (!inviterId) return;
    try { if (wx.getStorageSync('mm_invite_used') === inviterId) return; } catch (e) {}
    api.acceptInvite(inviterId)
      .then((r) => {
        try { wx.setStorageSync('mm_invite_used', inviterId); } catch (e) {}
        if (r && r.accepted) track('invite_accepted', { inviterId: inviterId });
        // 邀请关系已建(或此前就被邀请过) = 进圈凭据到手 → 顺手写本地圈内标记，点「关注 TA」/进社交不再撞门
        if (r && r.ok && (r.accepted || r.reason === 'already_invited')) circle.setCachedMember(true);
      })
      .catch(() => {}); // 未登录态/网络失败 → 静默，不影响正常看主页
  },

  formatFollowState(rel) {
    const relationship = Object.assign({ isFollowing: false, canFollow: false, busy: false }, rel || {});
    return {
      relationship,
      followLabel: relationship.busy ? '处理中…' : (relationship.isFollowing ? '已关注' : '关注 TA'),
      followIcon: relationship.isFollowing ? this.data.icon.heart : this.data.icon.paw,
    };
  },

  applyPublicPet(p) {
    p = p || {};
    // isMine 由后端 isOwner 判定（api/pet/public.js:234 `!!viewerId && pet.ownerId===viewerId`）——
    //   服务端真相，不是靠 URL 上的 ?from=preview 这种客户端能随便加的参数。这样「预览」和「朋友真扫码」
    //   走同一个函数、同一份数据，isMine 只由「打开的人到底是不是主人」决定，不会被参数糊弄。
    // fromName：犬舍署名，后端只给店名（api/pet/public.js）。只写店名、不加「合作 / 认证」这类背书词。
    this.setData({ loadError: false, loading: false, isMine: !!p.isOwner, fromName: String(p.fromName || '').trim().slice(0, 20), canModerate: !!p.canModerate, petHidden: !!p.hidden });
    if (p.id) { this.setData({ petId: p.id }); this.loadPetPosts(p.id, p.name); }
    const followState = this.formatFollowState({
      isFollowing: !!(p.relationship && p.relationship.isFollowing),
      canFollow: !!(p.relationship && p.relationship.canFollow),
      busy: false,
    });
    // 会动主页：主人做过会动版(公开接口带 idleWebp/idleGif) → 分享卡显示会动的 TA；否则静态。
    //   pickAnim 按平台选 webp/gif；加载失败由 onPetImgError 回退到静态 avatarFallback。
    const staticAv = p.avatar || '/assets/mimi-avatar.png';
    const anim = (p.idleWebp || p.idleGif) ? pickAnim(p.idleWebp || '', p.idleGif || '') : '';
    // 本领真动作（2026-09-29）：公开接口带 skillClips 的那几只，朋友点本领就播那一段。
    //   2026-10-19 起片子放在待机上面一层（_playClip），待机那层一直是这只自己的、不换地址，放完收起片子层就回到 TA。
    this._skillClips = (p.skillClips && typeof p.skillClips === 'object') ? p.skillClips : null;
    // 本领切片悄悄先下好（同 pages/pet _armClipPreload）：换 src 那一下不预热会空一帧，像在切视频。等 TA 自己的待机先出来再挂。
    if (this._skillClips) {
      const pre = Object.keys(this._skillClips).map((k) => pickAnim(this._skillClips[k].webp || '', this._skillClips[k].gif || '')).filter(Boolean);
      clearTimeout(this._preT);
      this._preT = setTimeout(() => this.setData({ clipPreload: pre }), 1500);
    }
    this._setTricks(!!anim); // 主人做过会动版 → 把戏最前面加「会动」
    this._saveInviterName(p.name);
    if (!this.data.isPreview && !p.isOwner && p.id) this._recordEncounter({
      petId: p.id, name: p.name, persona: p.persona ? [p.persona.type, p.persona.name].filter(Boolean).join(' · ') : p.type,
      image: p.avatar || '', official: !!p.official,
    });
    this.setData(Object.assign({
      pet: {
        name: p.name || '这位朋友',
        // §7.3：四字母 · 人格名（零 emoji 红线：不再拼 persona.emoji 表情）
        type: p.persona ? [p.persona.type, p.persona.name].filter(Boolean).join(' · ') : (p.type || ''),
        // 主人写的那句；别的型自带的那句（性格换过、没跟上）按现在这一型的显示，和主人主页同一个判据（2026-09-22）
        quote: freshQuote(personaCodeOf(p.type), p.quote),
        avatar: anim || staticAv,
        avatarFallback: staticAv,
        idle: anim,  // 有会动版：底层先摆它的第 0 帧（utils/pet-base.wxs 按流水线命名推出来），下好再淡入（2026-10-14）
        still: '',   // 公开接口不带 poster（后台方案见 DAILY_SPEED 第 7 节），由 pet-base.wxs 推
        // 主人在宠物房选的空间场景(scene key)→对应背景图；暂未设置则用默认场景
        bg: p.scene ? sceneBg(p.scene) : (p.bg || DEFAULT_BG),
        bgGrad: /^grad:/.test(p.scene ? sceneBg(p.scene) : (p.bg || DEFAULT_BG)), // 纯色渐变舞台→CSS 渐变
        bio: p.bio || '', // P0-4 灵魂小传（后端公开主页：bio 列部署后由 /api/pet/public 带）
      },
      stats: {
        collected: (p.stats && p.stats.collected) || 0,
        followers: (p.stats && p.stats.followers) || 0,
        following: (p.stats && p.stats.following) || 0,
      },
      // 社交减法开着：藏「已关注 / N 个朋友关注 TA」（同 _mergeKnownSocial；公开接口带 socialSlim，老后台不带就看本机记的）
      followUi: !(p.socialSlim === true || (p.socialSlim !== false && require('../../utils/social-slim').slimOn())),
      today: {
        // ⚠️ 不兜底（2026-08-08）：兜成「开朗」等于替一个从没选过心情的主人，向他朋友宣布 TA 今天开朗。
        //    没有就是没有，名字旁边那颗 chip 整个不出现。后端 api/pet/public.js 同日一并去掉兜底。
        moodWord: (p.today && p.today.moodWord) || '',
        mood: (p.today && p.today.mood) || '',
        note: (p.today && p.today.note) || '',
      },
      toonAvatar: p.avatar || '', // 圆头像=该宠物自己生成的卡通静态形象；没有就隐藏（绝不用 mimi 兜底）
      // 身份行「柯基 · 3 岁 · 男孩子」：line/solo 都由后端 buildIdentity 算好，前端不重算也不再拼第二遍。
      //   ⚠️ 这一步以前漏了：wxml 早就写好了渲染、后端也早就吐这个字段，但中间没人把它放进 data，
      //   老后端不返回时给空对象，wx:if 自然为假，不会渲染半行。
      identity: p.identity || { line: '', solo: false },
      personaType: personaCodeOf(p.type),
      // 「怎么跟 TA 相处」：关掉的行后台连字都没给（lib/pet-along.js publicAlong），这里只管摆
      alongMode: p.along ? 'friend' : '',
      alongRows: p.along ? { texts: p.along.rows || {}, hidden: p.along.hidden || [] } : null,
      skills: normalizeSkills(p.skills), // 老后端不带 skills → 空数组，整块不出
      whoLine: this._whoLine(p),
      // 只摆前 3 个：舞台是一屏读完「TA 是谁」，不是标签仓库。与主人主页 _identityStatus 同口径。
      //   2026-09-22：别的型自带的那组（性格换过、标签没跟上）按现在这一型显示，和主人主页同一个判据（personas.freshTags）
      heroTags: freshTags(personaCodeOf(p.type), (p.persona && p.persona.tags) || []).slice(0, 3),
      lost: (p.lost && p.lost.on) ? p.lost : null, // 主人开了走失模式，后端才带来联系方式（且未过期，见 lib/pet-contact.js）
      // 常态「找我的主人」：只有后端核过手里那块牌才会带这个字段。主人自己扫自己的牌不显示
      //   （对着自己的主页看到「捡到我了？」很奇怪，而且他要改号码有正经入口）。
      tagContact: (p.tagContact && !p.isOwner) ? p.tagContact : null,
      // 「已挂牌」：后端公开接口带 tagged（api/pet/public.js，跟下一批部署）；老后端不带 → 只有扫牌核过（tagContact）才知道。
      tagged: p.tagged === true || !!p.tagContact,
      ownerViewing: !!p.isOwner,
      // 🔴 2026-09-13 修：主人扫自己的牌，拨号卡对他藏起来了（上两行），但后端其实照样给了 tagContact
      //   ——门控 lib/pet-contact.js 不区分主人。原来兜底那句只按「主人在看」一个条件判，
      //   于是**留了号的主人扫自己的牌，看到的是「你还没留下联系方式」**：一句假话，
      //   偏偏落在绑完牌后人人都会做的第一个动作上（自己扫一下试试）。1.2.1 起在正式版上。
      //   现在把「后端有没有给」单独记下来，wxml 按它说两种都成立的话。
      ownerTagOn: !!(p.isOwner && p.tagContact),
      petLoaded: false, baseFail: false, // 换了一只：底层首帧重新先摆、会动图重新淡入（2026-10-14）
    }, (p.lost && p.lost.on) ? { bubble: LOST_BUBBLE }
      : (this.data.bubble === LOST_BUBBLE ? { bubble: '初次见面，可以摸摸我～' } : {}), followState)); // 重新加载时已经不走丢了 → 换回打招呼
    this._syncGreet(); // 右排换成本领了 → 开场那句跟着换（走丢中时它自己让路，见 _syncGreet 的 LOST_BUBBLE 守卫）
    this._armLoadedFallback(); // 会动图 bindload 不触发的机型：最晚也要盖上（2026-10-14）
    // 主人装修的主页块：公开接口的 homeBlocks 里 photo 已按「已过审公开动态」白名单解析出真实图；
    //   非 photo 块(宣言/性格/心情/标签)在此按公开字段实时拼(quote/persona/today/tags)，两端显示同一份摆法。
    this._applyHomeBlocks(p.homeBlocks || [], {
      declaration: p.quote || '',
      bio: p.bio || '', // 灵魂小传：公开接口本来就带（public.js:98），主人摆上主页朋友就看得到
      // ⚠️ signatureMove 公开接口至今不返回 → 这里只能是空串，所以它也**不在**可添加的块列表里
      //    （utils/pet-blocks.js ADDABLE 有说明）。等第二刀公开接口带上，这两处一起接。
      signatureMove: '',
      persona: { type: (p.persona && p.persona.type) || '', name: (p.persona && p.persona.name) || '' },
      // ⚠️ 同样不兜底（2026-08-08）：这个兜底正是 2026-07-29「修 bug1」那条注释里说的病根之一——
      //    utils/pet-blocks.js defaultLayout 用 contentTitle('mood') 判断「主人真选过心情才摆这块」，
      //    一旦这里兜成「开朗」，那个判断就恒为真，朋友便会读到一句主人从没说过的话。
      moodWord: (p.today && p.today.moodWord) || '',
      tags: (p.persona && p.persona.tags) || [],
    });
  },
  _recordEncounter(pet) { store.recordRecentEncounter(pet); },
  // 常态「找我的主人」：页面上只显示脱敏号，真号码从 data 里取（后端核过牌才会给）。
  //   🔴 别改成从 dataset 读真号：一旦真号码写进 WXML，它就会出现在页面结构里，
  //      而这张主页是能被转发/截图的 —— 脱敏就白做了。
  onTagCall() {
    const c = this.data.tagContact;
    const phone = c && c.phone;
    if (!phone) return;
    track('tag_contact_call', { petId: this.data.petId || '' });
    wx.makePhoneCall({ phoneNumber: String(phone), fail: () => {} });
  },
  // 路人自愿告诉主人「我在哪里看到 TA」：点了才调地图选点（wx.chooseLocation），不点不取位置；只取这一次。
  //   🔴 调地图之前要勾按钮上方那一行同意（2026-10-20 · 和收货地址同一个做法：这个位置存在境外（美国）、30 天后自动删）。
  //   勾着 → 这时候向服务端记一笔同意（文案和同意记录都在服务端 lib/consent.js），记上了才调地图。不勾就什么都不取。
  //   选好之后再确认一次（地点名念给路人听：「主人只会看到这个位置，看不到你是谁」），点「发送」才发。
  onTellWhere() {
    if (this._whereBusy) return;
    track('tag_where_open', { petId: this.data.petId || '' });
    if (!(this.data.whereAgree && this.data.whereAgree.checked)) {
      consentFlow.nudge(this, '先勾一下上面的同意', 'whereFlash', 'whereShake');
      return;
    }
    this._whereBusy = true;
    consentFlow.ensure(this, whereConsent(), 'whereAgree').then((ok) => {
      this._whereBusy = false;
      if (ok) this._pickWhere();
    }, () => { this._whereBusy = false; });
  },
  onWhereAgreeChange(e) { consentFlow.setChecked(this, 'whereAgree', ((e && e.detail && e.detail.value) || []).length > 0); },
  onWhereAgreeTap() { consentFlow.setChecked(this, 'whereAgree', !(this.data.whereAgree && this.data.whereAgree.checked)); },
  onWhereInfo() { consentFlow.viewKind(this, whereConsent(), 'whereAgree'); },
  _pickWhere() {
    wx.chooseLocation({
      success: (res) => {
        if (!res || !isFinite(Number(res.latitude)) || !isFinite(Number(res.longitude))) return;
        const place = res.name || res.address || '这个位置';
        wx.showModal({
          title: '发给 TA 的主人？',
          content: '「' + place + '」\n主人只会看到这个位置，看不到你是谁。',
          confirmText: '发送', cancelText: '再想想',
          success: (m) => { if (m && m.confirm) this._sendWhere(res); },
        });
      },
      fail: () => {}, // 路人没选 / 关掉了：什么都不发生
    });
  },
  async _sendWhere(res) {
    if (this._whereBusy) return;
    this._whereBusy = true;
    wx.showLoading({ title: '正在告诉主人…', mask: true });
    try {
      await api.sendSighting({
        petId: this.data.petId, tag: this.data.tagId || '', nfcToken: this.data.nfcToken || '',
        latitude: res.latitude, longitude: res.longitude, name: res.name || '', address: res.address || '',
      });
      wx.hideLoading();
      track('tag_where_sent', { petId: this.data.petId || '' });
      this.setData({ whereSent: true });
      wx.showToast({ title: '已告诉主人，谢谢你', icon: 'none' });
    } catch (e) {
      wx.hideLoading();
      // 后台说没有当前这一版的同意记录（记录没落地 / 说明刚更新）：重新核一遍——版本变了就取消勾、请路人再看一眼；
      //   没变就照勾着的记一笔，把这个位置接着发出去（不用再选一次；只重来一次）
      if (consentFlow.isRequired(e) && !res._consentRetried) {
        this._whereBusy = false;
        consentFlow.recheck(this, whereConsent(), 'whereAgree').then((ok) => { if (ok) this._sendWhere(Object.assign({}, res, { _consentRetried: true })); }, () => {});
        return;
      }
      const m = (e && e.message) || '';
      wx.showModal({ title: '这次没发出去', showCancel: false, confirmText: '知道了', content: /[一-龥]/.test(m) ? m : '稍等一下再试试～' });
    } finally {
      this._whereBusy = false;
    }
  },
  // 半屏的点击（逻辑在 utils/consent-flow.js，和收货地址共用；2026-10-20 晚起它只用来只读看《说明》，「知道了」就是关掉）
  onConsentAgree() { consentFlow.agree(this, whereConsent()); },
  onConsentDecline() { consentFlow.decline(this, whereConsent()); },
  onConsentLink() { wx.navigateTo({ url: '/pages/policy/policy' }); },
  // 帮我回家：拨打主人电话 / 复制主人微信（走失模式开启时才出现）
  onLostCall(e) {
    const phone = (e.currentTarget.dataset && e.currentTarget.dataset.phone) || '';
    if (phone) wx.makePhoneCall({ phoneNumber: String(phone), fail: () => {} });
  },
  onLostCopyWx(e) {
    const wxid = (e.currentTarget.dataset && e.currentTarget.dataset.wx) || '';
    if (wxid) wx.setClipboardData({ data: String(wxid), success: () => wx.showToast({ title: '微信号已复制', icon: 'none' }) });
  },
  // 封面上「TA 走丢了 · 看看怎么联系主人」→ 滚到白卡最上面那组「帮我回家」（2026-09-19 · USER-2）。
  //   用量出来的位置算 scroll-top，而不是 scroll-into-view：后者会把卡片顶到屏幕最上沿，
  //   正好钻进滑下来后浮出的奶白顶栏底下，「帮我回家」那一行被盖住。同值 setData 不会再滚，差 1 像素顶一下。
  onLostJump() {
    const q = wx.createSelectorQuery();
    q.select('#vHelp').boundingClientRect();
    q.select('.visitor-body').scrollOffset();
    q.exec((res) => {
      const r = res && res[0];
      const so = res && res[1];
      if (!r) return;
      const cur = (so && so.scrollTop != null) ? so.scrollTop : 0;
      let top = Math.max(0, Math.round(cur + r.top - this._navBarBottom() - 12));
      if (top === this.data.bodyTop) top += 1;
      this.setData({ bodyTop: top });
    });
  },

  fallbackDemo() {
    // 无任何参数 → 用官方咪咪做示例（会动透明形象 + 家里场景背景），不冒充任何人的真实宠物
    const mimi = getPetById('mimi');
    this.setData({
      loadError: false,
      loading: false,
      pet: { name: mimi.name, type: mimi.type, quote: mimi.quote, avatar: mimi.avatar, avatarFallback: mimi.avatarFallback, idle: mimi.avatar || '', still: mimi.mini || '', bg: mimi.bg, bgGrad: /^grad:/.test(mimi.bg || DEFAULT_BG), bio: mimi.bio || '' },
      petLoaded: false, baseFail: false,
      stats: { collected: 0, followers: 0, following: 0 },
      relationship: { isFollowing: false, canFollow: false, busy: false },
      today: { moodWord: '开朗', mood: '开心 · 正在小窝里放松', note: '今天想被摸摸，也想认识新朋友。' },
      moments: mimi.moments || [],
      toonAvatar: mimi.poster || '', // DEMO 也用咪咪的卡通静态头像
    });
    this._setTricks(/\.(webp|gif)(\?|#|$)/i.test(mimi.avatar || '')); // 咪咪是会动素材 → 把戏加「会动」
  },

  // 「TA 会的把戏」chips：只放真实解锁的。现在唯一解锁判据 = 有没有会动素材；没有则整块不渲染。
  _setTricks(hasAnim) {
    this.setData({ tricks: hasAnim ? [ALIVE_TRICK] : [] });
  },

  // ── 「记住 TA」下线后的一次性数据搬家：老 key 里的宠物并进「最近遇见」，再把 key 清掉 ──
  // 只搬不丢：用户当初"记住"过的那几只，正是「最近遇见」要替它记的东西。搬完 key 消失，后续加载直接空转。
  _migrateRemembered() {
    let list = null;
    try { list = wx.getStorageSync(LEGACY_REMEMBER_KEY); } catch (e) { return; }
    if (!Array.isArray(list)) return; // key 不存在(''), 无需搬家
    // 正序搬：旧列表是按"记住"先后 push 的(最早在前)，逐条 record 会依次插到最前 → 最后一只记住的排最上，语义对得上。
    list.forEach((p) => {
      if (p && p.petId) store.recordRecentEncounter({ petId: p.petId, name: p.name || '', persona: '', image: '', official: false });
    });
    try { wx.removeStorageSync(LEGACY_REMEMBER_KEY); } catch (e) {}
  },

  // 透明动画 WebP 加载失败(老版本不支持 / 网络)→ 回退云透明 GIF，绝不空白
  onPetImgError() {
    const pet = this.data.pet;
    if (pet && pet.avatarFallback && pet.avatar !== pet.avatarFallback) {
      this.setData({ 'pet.avatar': pet.avatarFallback });
    }
  },

  // 待机形象加载完 → 才隐藏预下载三段互动切片（命中缓存后点互动瞬间换图，不再空 1-2 秒）。
  //   ⚠️ 故意不在 onLoad 同帧就拉：那会和待机图抢带宽，反而让第一屏更慢。切片换图也会触发本回调，故只做一次。
  onPetImgLoad() {
    if (!this.data.petLoaded) { clearTimeout(this._loadedT); clearTimeout(this._loadedCap); this.setData({ petLoaded: true }); }
    if (this._clipsPreloaded) return;
    const c = this._clips;
    if (!c) return; // 只有官方咪咪有互动切片；其余宠物点互动不换图，无需预载
    const list = [c.feed, c.play, c.talk].filter(Boolean);
    if (!list.length) return;
    this._clipsPreloaded = true;
    this.setData({ clipPreload: list });
  },

  // 底层那张会动图首帧没加载出来（老宠物没存首帧）→ 退回静态形象，不空着
  // 只认当前在要的那张：空地址那一下不算（2026-10-19，同首页）
  onBaseErr(e) { const src = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.src) || ''; if (src && !this.data.baseFail) this.setData({ baseFail: true }); },
  // 兜底（同 pages/pet _armAnimReadyFallback）：部分 iPhone 上会动 webp 的 bindload 不触发 → 上层一直不盖上。
  //   2.5 秒还没好先问一下这张图下完没有（getImageInfo，下完才回），下完才切；最晚 12 秒照旧切。
  _armLoadedFallback() {
    clearTimeout(this._loadedT); clearTimeout(this._loadedCap);
    const src = this.data.pet && this.data.pet.idle;
    if (!src) return;
    const ready = () => {
      clearTimeout(this._loadedCap);
      if (!this.data.petLoaded && this.data.pet && this.data.pet.idle === src) this.setData({ petLoaded: true });
    };
    this._loadedT = setTimeout(() => {
      if (this.data.petLoaded) return;
      if (typeof wx.getImageInfo === 'function') wx.getImageInfo({ src, success: ready, fail() {} });
      else ready();
    }, 2500);
    this._loadedCap = setTimeout(ready, 12000);
  },

  // 互动（摸摸/打招呼/送小心心）：换气泡台词 + 宠物轻轻一弹 + 从身上升起一串小图标。纯前端动画，不依赖网络。
  onParticle(e) {
    const a = (e.currentTarget.dataset.a) || 'paw';
    const cfg = {
      paw: { bubble: '蹭蹭你~ 好舒服', icon: this.data.icon.paw },
      hi: { bubble: '嗨！很高兴认识你~', icon: this.data.icon.chat },
      heart: { bubble: '收到你的心心啦', icon: this.data.icon.heart },
    }[a] || { bubble: '摸摸我嘛~', icon: this.data.icon.paw };
    track('visitor_interact', { act: a, petId: this.data.petId });
    // 气泡换话 +（官方咪咪）切到对应动作切片。
    this.setData({ bubble: cfg.bubble, bubbleTick: this.data.bubbleTick ? 0 : 1 });
    // 官方咪咪有动作切片就播切片；其余宠物（＝几乎所有用户的宠物）退回 CSS 动作动画。
    //   在此之前这里只有切片一条路，没切片的宠物点了完全不动，只飘几个小图标
    if (!this._playActionClip(a)) this._playReactAnim(a);
    // 升起一串小图标（送心心多两颗）
    const n = a === 'heart' ? 6 : 5;
    this._pid = (this._pid || 0) + 1;
    const parts = [];
    for (let k = 0; k < n; k++) {
      parts.push({
        id: this._pid * 100 + k,
        icon: cfg.icon,
        left: 38 + Math.round(Math.random() * 24),    // 38%~62% 横向起点
        dx: Math.round((Math.random() - 0.5) * 84),     // -42~42px 漂移
        delay: k * 70,                                   // 错开冒出
        size: 22 + Math.round(Math.random() * 12),       // 22~34px
      });
    }
    this.setData({ particles: parts });
    clearTimeout(this._partT);
    this._partT = setTimeout(() => this.setData({ particles: [] }), 1300);
  },

  // 官方咪咪：点互动切到对应动作切片（摸摸=蹭 / 打招呼=歪头 / 送小心心=蹦），~3s 后无缝回待机。
  // 复用已部署切片、不新生成；非官方/无切片的宠物直接跳过（只保留气泡+一弹+小图标）。
  //   返回 true=真的切了切片；false=这只宠物没有切片（绝大多数用户宠物都是），由调用方退回 CSS 动作。
  _playActionClip(a) {
    const clips = this._clips;
    if (!clips || !this._idleClip) return false;
    const clip = { paw: clips.feed, hi: clips.talk, heart: clips.play }[a];
    if (!clip) return false;
    this._playClip(clip, 3000);
    return true;
  },

  // 没有动作切片的宠物（＝几乎所有用户自己的宠物）用 CSS 动作动画顶上，别让点了毫无反应。
  //   三个动作各有各的语言：摸摸＝左右蹭 / 打招呼＝点头 / 送心心＝垂直双跳，全部不含放大。
  //   先清空再下一帧挂 class：同一个动作连点两次时，不空一帧动画不会重播（换 class 才触发）。
  _playReactAnim(a) {
    clearTimeout(this._reactT);
    this.setData({ petReact: '' });
    wx.nextTick(() => {
      this.setData({ petReact: a });
      this._reactT = setTimeout(() => this.setData({ petReact: '' }), 800);
    });
  },

  // 点一颗本领（2026-09-18）：TA 蹦一下 + 头顶气泡说「我会握手哦」+ 冒几颗小星星——和摸摸 / 打招呼 / 送心心
  //   同一种回应，也和照护卡、主人主页同一个反应。本领就摆在舞台右排（替换那三颗），气泡一定看得见，不用再补提示。
  onSkillTap(e) {
    const i = Number(e.currentTarget.dataset.i) || 0;
    const sk = (this.data.skills || [])[i];
    if (!sk) return;
    lightTap();
    this.setData({ bubble: skillLine(sk.label), bubbleTick: this.data.bubbleTick ? 0 : 1 });
    // 有这一样的真动作切片（2026-09-29 · 目前只有 72 号）：换成那一段，不再叠「蹦一下」——
    //   切片本身就是反馈，再弹一下会有「在播一段视频」的割裂感（同 pages/pet _onSkillAct）。
    //   切片首尾帧就是待机那一帧，10 秒播满一个来回再切回去，接缝看不出来。
    const c = this._skillClips && this._skillClips[sk.label];
    const clip = c ? pickAnim(c.webp || '', c.gif || '') : '';
    if (clip) {
      this._playClip(clip, clipPlayer.clipMs(c));
    } else {
      this._playReactAnim('heart'); // 送心心那一套垂直双跳＝「蹦一下」
    }
    this._pid = (this._pid || 0) + 1;
    const parts = [];
    for (let k = 0; k < 4; k++) {
      parts.push({ id: this._pid * 100 + k, icon: this.data.icon.star, left: 38 + Math.round(Math.random() * 24), dx: Math.round((Math.random() - 0.5) * 84), delay: k * 70, size: 22 + Math.round(Math.random() * 12) });
    }
    this.setData({ particles: parts });
    clearTimeout(this._partT);
    this._partT = setTimeout(() => this.setData({ particles: [] }), 1300);
    track('visitor_interact', { act: 'skill', skill: sk.label, petId: this.data.petId, clip: clip ? 1 : 0 });
  },

  // ── 动作片那一层（2026-10-19，和首页 pages/pet _playClip 同一套，原因写在那里）──
  //   待机那层不换地址；片子挂在上面一层，加载好（bindload）才露出来、同时把待机藏住，从露出来那一刻起按这一段自己的长度计时，
  //   到点收起片子层。同一个网址第二次起换本机新文件（utils/clip-player.js）。等太久：3 秒问一下、12 秒还没好就不放了。
  _playClip(url, ms) {
    if (!url) return;
    const played = this._clipPlayed || (this._clipPlayed = {});
    let src = '';
    if (played[url]) src = clipPlayer.freshCopy(url); else clipPlayer.prefetch(url);
    played[url] = 1;
    this._clipUrl = url;
    this._clipMs = ms || clipPlayer.DEFAULT_MS;
    this._clipWant = src || url;
    clearTimeout(this._clipT); clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk); clearTimeout(this._clipFxT);
    this.setData({ clipSrc: '', clipOn: false, clipFx: true }, () => {
      if (this._clipWant !== (src || url)) return;
      this.setData({ clipSrc: this._clipWant });
      this._armClipWait(this._clipWant);
    });
  },
  _armClipWait(want) {
    this._clipLoadAsk = setTimeout(() => {
      if (this.data.clipOn || this.data.clipSrc !== want || typeof wx.getImageInfo !== 'function') return;
      wx.getImageInfo({ src: want, success: () => this._clipStarted(want), fail() {} });
    }, 3000);
    this._clipLoadCap = setTimeout(() => { if (!this.data.clipOn && this.data.clipSrc === want) this._endClip(); }, 12000);
  },
  onClipLoad() { this._clipStarted(this.data.clipSrc); },
  _clipStarted(src) {
    if (!src || src !== this.data.clipSrc || this.data.clipOn) return;
    clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk);
    this.setData({ clipOn: true });
    clearTimeout(this._clipT);
    this._clipT = setTimeout(() => this._endClip(), this._clipMs || clipPlayer.DEFAULT_MS);
  },
  onClipError() {
    const src = this.data.clipSrc;
    if (!src) return;
    if (clipPlayer.isLocal(src) && this._clipUrl) {
      clipPlayer.markBad();
      this._clipWant = this._clipUrl;
      clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk);
      this.setData({ clipSrc: this._clipUrl, clipOn: false });
      this._armClipWait(this._clipUrl);
      return;
    }
    this._endClip();
  },
  _endClip() {
    clearTimeout(this._clipT); clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk);
    this._clipWant = '';
    if (this.data.clipSrc || this.data.clipOn) this.setData({ clipSrc: '', clipOn: false });
    clearTimeout(this._clipFxT);
    this._clipFxT = setTimeout(() => { if (this.data.clipFx && !this.data.clipSrc) this.setData({ clipFx: false }); }, 200);
  },

  // 开场那句跟着右排换：有本领＝「看看我会什么」，没有＝「可以摸摸我」。朋友已经点过一颗（气泡换过话）就不动，不抢 TA 正在说的。
  _syncGreet() {
    const b = this.data.bubble;
    if (b !== GREET && b !== GREET_SKILLS) return;
    const want = (this.data.skills || []).length ? GREET_SKILLS : GREET;
    if (b !== want) this.setData({ bubble: want });
  },

  onUnload() { clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk); clearTimeout(this._clipFxT); clearTimeout(this._reactT); clearTimeout(this._partT); clearTimeout(this._clipT); clearTimeout(this._preT); clearTimeout(this._loadedT); clearTimeout(this._loadedCap); },
  // 原「TA 的日常」宫格点爱心 onLikeMoment 已随宫格撤除（2026-07-19）：点赞/收藏改在 pet-daily 时间线里做。

  //   藏起来＝别人打开这页跟不存在一样、广场和附近都不出现；主人自己照常看得到，什么都不删，随时能恢复。
  onModerateHide() {
    const petId = this.data.petId;
    if (!petId || !this.data.canModerate) return;
    const hide = !this.data.petHidden;
    wx.showModal({
      title: hide ? '下架这只？' : '恢复展示？',
      content: hide
        ? '下架以后，别人打开这张主页会找不到它，广场和附近也不再出现；主人自己照常看得到，什么都不删，随时能恢复。'
        : '恢复以后，别人又能打开这张主页了。',
      confirmText: hide ? '下架' : '恢复',
      success: (m) => {
        if (!m.confirm) return;
        api.request('/api/admin/pet-hide', { method: 'POST', data: { petId, hidden: hide, reason: 'visitor-page' } })
          .then((r) => {
            if (r && r.ok) { this.setData({ petHidden: !!r.hidden }); wx.showToast({ title: r.hidden ? '已下架' : '已恢复', icon: 'none' }); }
            else wx.showToast({ title: (r && r.error) || '没弄成，稍后再试', icon: 'none' });
          })
          .catch(() => wx.showToast({ title: '没弄成，稍后再试', icon: 'none' }));
      },
    });
  },

  clNoop() {},
  onCopyLookOpen() {
    const srcId = this.data.petId;
    if (!srcId || !this.data.canModerate) return;
    this.setData({ copyLook: { open: true, loading: true, pets: [], pickId: '', pickName: '', pickLook: '', name: '', busy: false } });
    api.request('/api/pets')
      .then((r) => {
        const pets = ((r && r.pets) || []).map((p) => ({ id: p.id, name: p.name || '我的宝贝', img: p.imageUrl || p.avatar || '', lookFrom: p.lookFrom || '' }));
        this.setData({ 'copyLook.pets': pets, 'copyLook.loading': false });
      })
      .catch(() => this.setData({ 'copyLook.loading': false }));
  },
  onCopyLookPick(e) {
    const d = e.currentTarget.dataset || {};
    this.setData({ 'copyLook.pickId': d.id || '', 'copyLook.pickName': d.name || '', 'copyLook.pickLook': d.look || '', 'copyLook.name': '' });
  },
  onCopyLookName(e) { this.setData({ 'copyLook.name': e.detail.value }); },
  onCopyLookConfirm() {
    const cl = this.data.copyLook || {};
    if (cl.busy) return;
    const name = String(cl.name || '').trim();
    if (!cl.pickId) { wx.showToast({ title: '先选一只你的宝贝', icon: 'none' }); return; }
    if (!name) { wx.showToast({ title: '给 TA 起个新名字', icon: 'none' }); return; }
    this.setData({ 'copyLook.busy': true });
    api.request('/api/admin/pet-copy-look', { method: 'POST', data: { op: 'copy', sourcePetId: this.data.petId, targetPetId: cl.pickId, name } })
      .then((r) => {
        this.setData({ 'copyLook.busy': false });
        if (r && r.ok) { this.setData({ 'copyLook.open': false }); wx.showToast({ title: '复制好了，去你的宝贝看看', icon: 'none', duration: 2200 }); }
        else wx.showToast({ title: (r && r.error) || '没弄成，稍后再试', icon: 'none' });
      })
      .catch((err) => {
        this.setData({ 'copyLook.busy': false });
        const data = (err && err.data) || {};
        const code = (err && err.code) || data.code;
        const msg = code === 'content_blocked'
          ? (data.failClosed ? '这会儿没法检查名字，稍后再试' : '这个名字没通过检查，换一个')
          : (data.error || '没弄成，稍后再试');
        wx.showToast({ title: msg, icon: 'none', duration: 2600 });
      });
  },
  onCopyLookUndo() {
    const cl = this.data.copyLook || {};
    if (cl.busy || !cl.pickId) return;
    wx.showModal({
      title: '撤销复制的形象？',
      content: '把这只还原成它复制之前的样子（封面、会动、名字）。',
      confirmText: '撤销还原',
      success: (m) => {
        if (!m.confirm) return;
        this.setData({ 'copyLook.busy': true });
        api.request('/api/admin/pet-copy-look', { method: 'POST', data: { op: 'undo', targetPetId: cl.pickId } })
          .then((r) => {
            this.setData({ 'copyLook.busy': false });
            if (r && r.ok) { this.setData({ 'copyLook.open': false }); wx.showToast({ title: '已还原', icon: 'none' }); }
            else wx.showToast({ title: (r && r.error) || '没弄成，稍后再试', icon: 'none' });
          })
          .catch((err) => { this.setData({ 'copyLook.busy': false }); wx.showToast({ title: ((err && err.data && err.data.error)) || '没弄成，稍后再试', icon: 'none' }); });
      },
    });
  },
  onCopyLookClose() { this.setData({ 'copyLook.open': false }); },

  onFollow() {
    if (!SOCIAL_UI_ENABLED) return;
    const id = this.data.petId;
    const rel = this.data.relationship || {};
    if (!id || !rel.canFollow) {
      // 埋一条：canFollow 到底多久为假一次。后端是 `!!viewerId && …`，而云托管网关会给每个打开小程序的人
      // 注入 openid、自动建号，所以陌生人这里应该几乎恒真——如果这条埋点有量，说明判断错了，回来重看。
      track('visitor_follow_blocked', { petId: id || '', reason: id ? 'cannot_follow' : 'no_pet_id' });
      wx.showToast({ title: '现在还不能关注 TA，晚点再来看看吧', icon: 'none' });
      return;
    }
    if (rel.busy) return;
    const next = !rel.isFollowing;
    this.setData(this.formatFollowState(Object.assign({}, rel, { busy: true })));
    api.followPet(id, next)
      .then((r) => {
        const stats = (r && r.stats) || {};
        const relationship = (r && r.relationship) || {};
        const followState = this.formatFollowState({
          isFollowing: !!relationship.isFollowing,
          canFollow: relationship.canFollow !== false,
          busy: false,
        });
        this.setData(Object.assign({
          stats: {
            collected: stats.collected != null ? stats.collected : this.data.stats.collected,
            followers: stats.followers != null ? stats.followers : this.data.stats.followers,
            following: stats.following != null ? stats.following : this.data.stats.following,
          },
        }, followState));
        lightTap();
        track('pet_follow', { petId: id, following: next, member: circle.cachedMember() ? 1 : 0 });
        // ⚠️ 关注成功的这句话不能对所有人都指向「我的宠物圈」：pages/social 有邀请制大门，
        //    还不是圈内人的朋友点进去会被直接弹回引导页——刚建立的那点关系当场断在这里。
        //    漏斗真正漏水的位置就是这一步（不是「关注按钮没出现」，按钮对陌生人一直是显示的）。
        //    圈内人照旧给去处；圈外人只确认关系已建立，不给一个会把他弹走的入口。
        wx.showToast({
          title: next
            // ⚠️ 圈外人这句不能承诺「有新动态你会先看到」：这个小程序没有 tabBar、没接订阅消息，
            //    圈外人点进 pages/social 还会被邀请制大门弹回——他下次打开就会发现这句是假的。
            //    对外文案铁律的判据是「陌生用户读到会觉得这产品可信」，一句兑现不了的承诺恰好相反。
            ? (circle.cachedMember() ? '已关注 TA，去好友里看看 TA 的动态' : '已关注 TA，也替 TA 记住你啦')
            : '已取消关注',
          icon: 'none',
        });
      })
      .catch(() => {
        this.setData(this.formatFollowState(Object.assign({}, rel, { busy: false })));
        wx.showToast({ title: '刚刚没成功，歇一下再试试～', icon: 'none' });
      });
  },


  // U-3 裂变回流：高意向新访客先落价值铺垫 home（看效果→自己也做一张），不直接进冷上传
  onCreate() {
    if (this.data.hasOwnPet) { wx.navigateTo({ url: '/pages/share/share' }); return; }
    // 2026-09-28：直接进建宠物，不再先绕回首页。首页那一屏的活是回答「这是什么」——
    //   可他正看着一张真的名片，这个问题已经答完了；多一跳就多流失一批人。
    //   navigateTo 而不是 reLaunch：建到一半想回来再看一眼朋友那只，左上角返回就回得来。
    // 记下「是看了谁的名片才来建的」：建完回到自己主页时，弹一次「回赠给朋友」（pages/pet showGiftBack）。
    //   只存宠物 id 和名字（名字只用来展示），24 小时内有效，用一次就删。
    const petId = this.data.petId || '';
    const name = String((this.data.pet && this.data.pet.name) || '').trim().slice(0, 12);
    if (petId) { try { wx.setStorageSync('mm_gift_back', { petId, name, ts: Date.now() }); } catch (e) {} }
    track('visitor_create_tap', { petId, ticket: this.data.ticket ? 1 : 0 });
    // 字写着「挂一块牌」就直接去说明页（首页 F ⑪）；回赠那条记录照样留着，挂了牌建完档照样弹「回赠给朋友」
    if (this.data.ticket) { wx.navigateTo({ url: require('../../utils/entry-gate').PAGE + '?from=visitor' }); return; }
    wx.navigateTo({
      url: '/pages/create/create',
      fail: () => wx.reLaunch({ url: '/pages/home/home?from=visitor' }), // 页面栈满了之类的兜底，至少还能到首页那条老路
    });
  },

// 分享标题带上宠物性格/今日心情，让接收方没点开就被具体内容勾住(提高打开率)。素材现成(pet.type/today.moodWord)。
  _shareTitle() {
    const name = this.data.pet.name || '这位朋友';
    // 🔴 走失开着时，标题换成求助（2026-09-02）：这只主页被转发得最凶的时刻恰恰是这一刻，
    //    而原标题「来看看 TA 的日常～」会让群里的人当成一张普通萌宠卡划过去。
    //    走失态本来就是主人选择的对外广播，标题跟着变才对得上里面的内容。
    if (this.data.lost) return '帮我找找 ' + name + '，TA 走丢了';
    const t = (this.data.pet.type || '').trim();
    if (t) return name + ' · ' + t + '，来看看 TA 的日常～';
    const mood = (this.data.today && this.data.today.moodWord || '').trim();
    if (mood) return name + '今天心情' + mood + '，来 宠小传 认识 TA～';
    return '认识一下 ' + name + '，来看看 TA 的日常～';
  },

  // 🔴 分享卡封面一律留空（2026-08-06 提审前体检，推翻本页旧策略）：toonAvatar/avatar 都是
  //   【无任何标识的 AI 裸图】（persistAndMatte 2026-07-06 起不烧角标），拿它们当封面 = AI 内容
  //   无标识外传，违反《AI 生成合成内容标识办法》。留空 → 微信截当前访客主页，页面上的
  //   「AI生成」紫标（visitor.wxml .v-ai-badge）随截图带出去。与 pet.js:394 / post.js:210 /
  //   candidate.js 对齐。旧注释担心的「截到弹窗」在本页不成立：分享按钮就在主页面上，
  //   点它时页面即主页本身。_pickShareImage 保留给官方伙伴分支用（官方形象按设计不带标）。
  _shareImage() {
    if (this.data.isOfficial) {
      const pet = this.data.pet || {};
      return this._pickShareImage([this.data.toonAvatar, pet.avatarFallback, pet.avatar]);
    }
    return '';
  },
  // 分享封面选图的统一规则（本页两张分享卡共用）：只认 https 静图，排除会动 webp/gif。
  //   ⚠️ 绝不能留空又不给 imageUrl——微信会截当前页 UI 当封面（可能截到弹窗/设置页，已实锤）。
  _pickShareImage(cands) {
    for (let i = 0; i < (cands || []).length; i++) {
      const u = cands[i] || '';
      if (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) return u;
    }
    return '';
  },

  // ── 回赠我的主页：把【我自己】那张主页一键发进会话（原来要先跳分享页 = 两跳漏斗，中间掉一半人） ──
  // 我的宠物 id：优先「在玩」的那只 → 本地缓存宠物 → 落过库的 mm_pet_id。'mine' 是占位不算真 id。
  _myPetId() {
    const clean = (v) => { const s = String(v || '').trim(); return (s && s !== 'mine') ? s : ''; };
    let id = '';
    try { id = clean(store.getActivePetId && store.getActivePetId()); } catch (e) {}
    if (!id) { const mp = (store.getMyPet && store.getMyPet()) || null; id = clean(mp && mp.id); }
    if (!id) { try { id = clean(wx.getStorageSync('mm_pet_id')); } catch (e) {} }
    return id;
  },
  _myPet() { try { return (store.getMyPet && store.getMyPet()) || {}; } catch (e) { return {}; } },
  // 分享卡带 &invite=<我的 userId>：朋友打开落地页即建立邀请关系（传播环和入圈环是同一根管子）。
  //   仅登录态已知 userId 才带，否则退化成普通分享。
  _inviteSuffix() {
    try { const uid = wx.getStorageSync('mm_user_id'); return uid ? ('&invite=' + encodeURIComponent(uid)) : ''; } catch (e) { return ''; }
  },
  // 回赠卡的分享封面 = 我自己宠物的静态形象（不是当前正在看的这只）。
  _giftShareImage() {
    // 同 _shareImage 的红线：mp.avatar/imageUrl/poster 是无标识 AI 裸图，回赠卡封面同样留空
    //   （截当前访客页，AI 紫标随截图带出）。
    return '';
  },
  // 回赠卡：path 指向【我自己】的主页 + gift=1 + 我的宠物名（横幅要显示发送方名字，靠 name 参数带，
  //   不建 gift 表、不写后端状态）。本地宠物还没落库拿不到真 id → 退化成「来做一张」邀请卡，绝不发无效深链。
  _giftShare() {
    const id = this._myPetId();
    const name = String(this._myPet().name || '').trim();
    const invite = this._inviteSuffix();
    const imageUrl = this._giftShareImage();
    track('gift_card_sent', { source: 'visitor', hasPetId: !!id });
    if (!id) {
      return {
        title: '我在 宠小传 给宝贝做了张专属主页，你也来做一张～',
        path: '/pages/home/home?from=share' + invite,
        imageUrl: imageUrl,
      };
    }
    return {
      title: name ? ('回赠你一张主页，认识一下我家' + name) : '回赠你一张主页，来认识我家宝贝',
      path: '/pages/visitor/visitor?petId=' + encodeURIComponent(id) + invite
        + '&gift=1&name=' + encodeURIComponent(name) + '&from=share',
      imageUrl: imageUrl,
    };
  },

  // 转发当前访客主页，path 带同一 petId（原 onShare 占位作废）。回报纯社交（红线）
  // 底栏「回赠我的主页」是 <button open-type="share" data-share="gift"> → 走 _giftShare 发我自己的主页。
  onShareAppMessage(res) {
    const t = (res && res.from === 'button' && res.target && res.target.dataset) || null;
    if (t && t.share === 'gift') return this._giftShare();
    const id = this.data.petId;
    track('share_to_chat', { source: 'visitor' });
    // 无真实 petId（无参回退 DEMO）→ 不伪装主页深链，转发邀请卡
    if (!id) {
      return { title: '在 宠小传 给宝贝做了张专属主页，你也来～', path: '/pages/home/home?from=share', imageUrl: '' };
    }
    return {
      title: this._shareTitle(),
      path: '/pages/visitor/visitor?petId=' + id + '&from=share',
      imageUrl: this._shareImage(), // 有 https 静态形象就当封面；没有留空走微信默认截图
    };
  },
  // 朋友圈（单页模式）：query 带同一 petId，朋友打开即看这张访客主页。回报纯社交（红线）
  onShareTimeline() {
    const id = this.data.petId;
    track('share_to_timeline', { source: 'visitor' });
    if (!id) {
      return { title: '在 宠小传 给宝贝做了张专属主页，你也来～', query: 'from=timeline', imageUrl: '' };
    }
    return {
      title: this._shareTitle(),
      query: 'petId=' + id + '&from=timeline',
      imageUrl: '',
    };
  },

  // 左上角 ‹（2026-09-19 · M-BACK / nav-6）：这页最常见的打开方式是聊天卡片 / 小程序码 / NFC，这时它在最底层、
  //   返回必然失败。原来一律送进宠物房——没宝贝的朋友先看到宠物房的加载遮罩，再被弹回首页、还弹一句
  //   「还没有主页」或「没能打开 TA 的主页」（他根本不知道 TA 是谁）。
  //   现在按 utils/home-nav.js 同一个判断：本机有宝贝 → 回自家宠物房；没有 → 首页的「刚认识的 TA，
  //   就是这样做出来的」那一版（带 from=visitor，首页不会自动跳）。
  onBack() {
    wx.navigateBack({
      delta: 1,
      fail: () => {
        if (require('../../utils/home-nav').hasLocalPetHint()) { wx.reLaunch({ url: '/pages/pet/pet' }); return; }
        wx.reLaunch({ url: '/pages/home/home?from=visitor' });
      },
    });
  },

  // 往里走一层（性格报告 / 动态详情 / 全部动态）（2026-09-19 · nav-12）：主页 ⇄ 动态来回点，页面栈叠到
  //   10 层后 navigateTo 会静默失败＝点了没反应、像卡死。栈满时换掉当前这一页，至少点得动。
  _push(url) { wx.navigateTo({ url, fail: () => wx.redirectTo({ url }) }); },

  // 顶栏什么时候浮出来（09-17）：名字那一行（连同最右边的「AI生成」）滑到顶栏底下之前就盖上，别让它先钻到胶囊底下。
  //   名字那一行的位置随下面几行字多少会变，所以第一次滑动时量一次（加载完才量得到）；没量到之前按封面高度估一个偏早的值。
  //   只在状态变了才 setData，滑动本身不触发渲染。
  onBodyScroll(e) {
    const y = (e && e.detail && e.detail.scrollTop) || 0;
    if (this._navAt == null && !this._navMeasuring && !this.data.loading) this._measureNav(y);
    const on = y > (this._navAt != null ? this._navAt : this._navGuess());
    if (on !== this.data.navSolid) this.setData({ navSolid: on });
  },
  _navBarBottom() { return this.data.safeTop + 44; },
  _navGuess() {
    let h = 667;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync(); if (i && i.windowHeight) h = i.windowHeight; } catch (err) {}
    const cover = Math.min(700, Math.max(460, h * 0.72)); // 与 .v-cover 的 72vh / 460 / 700 同步
    return cover - 200 - this._navBarBottom();
  },
  _measureNav(y) {
    this._navMeasuring = true;
    const q = wx.createSelectorQuery();
    q.select('.v-hero-namerow').boundingClientRect();
    q.select('.visitor-body').scrollOffset(); // 和位置同一刻量滑动距离，别拿回调之前的 y 去加
    q.exec((res) => {
      this._navMeasuring = false;
      const r = res && res[0];
      const s = res && res[1];
      if (!r || !r.height) return; // 还没渲染出名字那一行：下次滑动再量
      const top = r.top + ((s && s.scrollTop != null) ? s.scrollTop : y);
      this._navAt = Math.max(0, Math.round(top - this._navBarBottom() - 4));
    });
  },
});
