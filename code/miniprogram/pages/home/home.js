// 首页 sc-home · 还原 moodmold.html 落地页：H5 背景大图 + 圆环里 3 只透明宠物轮播。
// ✅ 透明动画 = 【动画 WebP】(8位软透明边，毛发边柔和)。真机实测可用：<image webp="{{true}}"> +
//    HTTPS 网络地址，iOS14+ 原生支持动画 webp。(旧注释说"iOS不支持webp"是误判——其实是当年少了 webp 属性。)
//    取代了脆弱的 xr-frame WebGL 方案。素材放云托管 /media/ 按 https 加载(脱离小程序 2MB 包限)。
//    成品由素材管线从透明源(idle.mov)生成：ffmpeg libwebp_anim(详见 server 媒体 + tools/pet-video-pipeline)。
const { hasVideo } = require('../../utils/config');
const { track } = require('../../utils/track');
const store = require('../../utils/store');
const hookUtil = require('../../utils/assistant-hook');
const entryGate = require('../../utils/entry-gate');
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags');
const singlePage = require('../../utils/single-page');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）

// P2-10 首页官方宠物可「逗」：点一下撒爱心星星 + 宠物脉冲一下 + 弹句台词，第一屏就「活的、可互动」，勾人去创建。
// 舞台让开按钮（_fitStage 用）：H＝屏高，ctaFromBottom＝按钮那一摞的顶离屏底多高，nameH＝名牌高，
//   subBottom＝副标题底边离屏顶多高（量不到传 0＝不管头顶）。
//   默认数字和 home.wxss 一样：名牌 21vh、脚 26vh、宠物框 240×364、往下压 -24。返回写在 .landing 上的 CSS 变量（''＝不用改）。
//   头顶（10-14 第二版 · 1.3.6 截图里 375×667 耳朵尖压着副标第二行）：宠物框顶离屏顶 = H − 脚高 − (364 − 24)×s，
//   框里头顶上面还有一圈透明边，三只封面里最少的是 5.1%（博美；猫 8.1%、约克夏 5.3%）→ 按 5% 算，
//   头顶离屏顶 = H − 脚高 − HEAD×s。要比副标底边低 4px，不够就再缩一点；最多缩到 78%。脚的位置不变（还踩在底座上）。
const HEAD = 364 - 24 - 364 * 0.05;
function fitStageStyle(H, ctaFromBottom, nameH, subBottom) {
  const vh = H / 100;
  const nameBottom = Math.max(21 * vh, ctaFromBottom + 6);
  const petFoot = Math.max(26 * vh, nameBottom + Math.max(nameH + 2, 5 * vh));
  const lift = petFoot - 26 * vh;
  const sLift = lift > 0.5 ? (364 - lift) / 364 : 1;
  const sHead = subBottom > 0 ? (H - petFoot - subBottom - 4) / HEAD : 1;
  const s = Math.max(0.78, Math.min(1, sLift, sHead));
  if (nameBottom <= 21 * vh + 0.5 && lift <= 0.5 && s >= 1) return '';
  const r = (x) => Math.round(x);
  return '--name-bottom:' + r(nameBottom) + 'px;--pet-foot:' + r(petFoot) + 'px;--hero-w:' + r(240 * s) + 'px;--hero-h:' + r(364 * s) + 'px;--hero-drop:' + r(-24 * s) + 'px;';
}
const POKE_LINES = ['嘿嘿，被你发现啦～','摸摸我嘛～', '喜欢我的话，也给自家宝贝做一张呀～', '我是官方小可爱！'];
const POKE_ICONS = ['/assets/mm-p5-mood-heart-v5.png', '/assets/social-ill-heart.png', '/assets/mm-p5-energy-star-v5.png']; // 撒爱心星星：彩色插画 PNG（去 emoji，改用图片粒子）

// 宠物大图走云托管 /media（HD，不占小程序包）。域名=云托管服务公网域名(配 config.CLOUD_SERVICE 对应服务)。
const MEDIA = 'https://your-service.example.com/media';
// ?v= 是「缓存版本号」：/media 带 ?v 的回 30 天强缓存，换了同名文件必须改号，客户端才会重新拉。
const V = '?v=15';
//   ① 动画＝/media/pet-X-hd.webp，【只给首页用的新文件】。旧的 pet-X.webp 一个字节都别动：
//      试玩房的待机 + 三段互动、社交页、附近都按它对齐，换掉就接不上（utils/official-pets.js 那套 V 也还是 14）。
//      新文件只留宠物周围一圈：240×364 CSS 像素的窗口、每 CSS 像素 3 个图像像素（旧的约 1.4 个）；
//      宠物在屏幕上的大小、脚的位置和旧的一模一样（摆位规则见 home.wxss .pet-card-img）。
//   ② 封面＝/assets/pet-X-hd-cover.png，就是动画的第一帧（300×455：每 CSS 像素 1.25 个、256 色带抖动，约 45KB 一张）。
//      ⚠️ 只能是 PNG：包里的本地 webp 在 iOS 上不显示（2026-07-02 真机踩过）。
//      ⚠️ 主包快满了（1.2.9 主包 1.85MB / 上限 2MB；三张封面 +133KB；旧的 pet-X-mini.png 社交/附近/试玩房还在用，删不掉），
//         封面别再往大了做（1.5 倍要 +178KB）；要更清楚先腾地方。
//   ③ 失败兜底：webp 出错就一直留着封面（它本身就是高清首帧）。旧 GIF 是 440 方框的版式，套不进新窗口，不再回退。
function officialPet(name, tag, base) {
  // src 先空着＝还没轮到下载（wxml 里不渲染那张会动的图）；轮到了才填 hd，见 _armPet。
  return { name, tag, hd: MEDIA + '/' + base + '-hd.webp' + V, src: '', poster: '/assets/' + base + '-hd-cover.png', ready: false, failed: false };
}
// 性格已对齐 8 型测试人格（utils/personas.js / official-pets.js）：咪咪 INFP / 布丁 ENFJ / 奶糖 ENTP。
const OFFICIAL_PETS = [
  officialPet('咪咪', '橘白短毛猫 · 敏感小诗人', 'pet-cat'),
  officialPet('布丁', '博美 · 团宠领袖', 'pet-pom'),
  officialPet('奶糖', '约克夏 · 鬼点子大王', 'pet-yorkie'),
];
// 只先下当前这只：前一只加载好（或这么久还没回音）就放下一只开始下；一次只下一只，三只不再抢网速。
const ARM_NEXT_MS = 3000;
// 封面最多留多久：部分 iPhone 的动画 webp 不报 bindload（不报就永远撤不掉封面、一直是静止的），到点强制撤。
//   比旧的 2.5 秒放宽：现在一次只下一只，弱网下 2.5 秒常常还没下完，撤早了反而露出空窝。
const POSTER_MAX_MS = 6000;

Page({
  data: {
    safeTop: 20,
    coPet: null, // 我是家人的那只 {id,name,more}（排 bug 5-15）
    navTop: 24, navH: 32, capsuleGap: 96,
    officialPets: OFFICIAL_PETS,
    swiperIdx: 0,
    title: '', titleB: '', sub: '', ctaText: '',
    cardWord: '会动的主页',
    tryDemoText: '先翻翻别人家那一张', // §3-52 与 beta 页试玩入口统一文案+落点(pet?demo=1)
    // P2-10 逗官方宠物：pokeIdx=正在脉冲的那只；hearts=升起的爱心星星；pokeBubble=台词（弹入）
    pokeIdx: -1,
    hearts: [],
    pokeBubble: '',
    pokeBubbleTick: 0,
    // 2026-09-16：首页只有一版，hasPet / petName 只用来换主按钮那一句；
    //   autoGoTip＝自动进主页那一下的提示（碰一下取消后清空）；rise＝入场上浮一次。
    hasPet: false, petName: '',
    footCreate: '', autoGoTip: '', rise: true,
    stageFit: '', // 舞台让开按钮：写在 .landing 上的 CSS 变量（_fitStage 量出来的；''＝照 home.wxss 原来的 vh）
  },

  onLoad(query) {
    //   就被 reLaunch 弹进宠物房，宠物房没有回首页的入口，底栏「首页」对有宠物的人也是去宠物房
    //   （components/tabbar/tabbar.js），扫普通小程序码同样没用（码不带参数＝query 为空）。
    //   ① 首页现在是所有人都进得来的页：冷启动那 2.4 秒碰一下屏幕就留下（见下面那段自动跳）。
    //      ⏪ 2026-09-19（USER-1）：09-16 同时把底栏「首页」改成对所有人都来这里，结果有宝贝的人
    //      初始界面，体验上很奇怪）。底栏已改回 1.2.2 的规矩：有宝贝＝回宠物房，没宝贝才来这里
    //      （并带着 mm_from_pet_nav 这个"我是特意来的"标记，见 components/tabbar/tabbar.js）。
    //      条件比原来严得多：只在真·冷启动排、特意来的不排、碰一下屏幕就取消。
    //   🔴 改这一段之前先想清楚循环：首页和宠物房互相弹过，出现过冷启动来回闪。
    //      **mm_from_pet_nav 那个 8 秒标记就是防它的，别在这里提前清掉**（清了下面就永远读不到）。
    // 从宠物房被送回来时说一句人话（pet.goHome 带 back=）。此前这一跳一回是完全静默的，
    //   ⚠️ offline 那句绝不能说成「你还没有主页」——那是我们没问到，不是他没有；
    //   换新手机、弱网、接口不通的有宠用户都会走到这里，说错话等于告诉他「你的宠物没了」。
    try {
      const back = query && query.back;
      if (back === 'nopet') {
        wx.showToast({ title: '还没有主页，先给 TA 做一张吧', icon: 'none', duration: 2600 });
      } else if (back === 'offline') {
        wx.showToast({ title: '没能连上，先没打开 TA 的主页，等会儿再试试', icon: 'none', duration: 2600 });
      }
    } catch (e) {}
    let top = 20, winW = 375;
    try {
      const info = (wx.getWindowInfo && wx.getWindowInfo()) ||
        (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (info.statusBarHeight) top = info.statusBarHeight;
      if (info.windowWidth) winW = info.windowWidth;
    } catch (e) {}
    // 顶行对齐微信「胶囊按钮」(右上角 ··· ⊙)：与胶囊等高、垂直居中，并在右侧留出胶囊避让宽度，
    // 否则顶部右侧内容会被胶囊压住/裁切(顶部按钮显示不全的根因)。
    let navTop = top + 4, navH = 32, capsuleGap = 96;
    try {
      const cap = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (cap && cap.height) {
        navTop = cap.top;
        navH = cap.height;
        capsuleGap = winW - cap.left + 8;
      }
    } catch (e) {}
    const cardWord = hasVideo ? '会动的主页' : '主页';
    const from = query && query.from;
    // 入场券开着、手里又没牌（utils/entry-gate blocked()＝/api/me 说过「不能不带牌新建」）→ 换成提到身份牌的那套字，
    //   开关关着 / 还没拉过 /api/me（新人头一回打开）→ 照旧那套字、照旧去建档页，建档页自己再问一次（pages/create）。
    //   不写「30 秒」这类承诺：要先有牌，就快不到 30 秒。
    let ticket = false;
    try { ticket = entryGate.blocked(); } catch (e) {}
    let patch = { safeTop: top, navTop: navTop, navH: navH, capsuleGap: capsuleGap, cardWord, ticket };
    if (from === 'visitor') {
      patch.title = '刚认识的 TA'; patch.titleB = '就是这样做出来的';
      patch.sub = ticket ? '挂一块身份牌，你家宝贝也能有一张' : ('你也来给自家宝贝做一张' + cardWord);
      patch.ctaText = ticket ? '用身份牌建档 →' : '我也来做一张';
    } else if (from === 'share' || from === 'quiz') {
      patch.title = '朋友家的宝贝'; patch.titleB = '就是这样做出来的';
      patch.sub = ticket ? '挂一块身份牌，你家宝贝也能有一张' : ('30 秒，给自家宝贝也做一张' + cardWord);
      patch.ctaText = ticket ? '用身份牌建档 →' : '我也来做一张';
    } else {
      //   ⚠️ 副标刻意不复述"会动"（大标题已经带了），改说养宠这一层——用户看不懂本产品是干嘛的（08-06 那条 P0），
      //   缺的正是"这东西往后有什么用"。这一句是全站唯一在回答它的地方，别改回纯动作描述。
      patch.title = ticket ? '挂一块身份牌' : '给你家宝贝'; patch.titleB = ticket ? '给 TA 做一张主页' : '做一张主页';
      //    配合 .landing-sub 的 white-space: pre-line 才生效；别删 \n，也别把 pre-line 去掉。
      patch.sub = '疫苗、驱虫、体重、走丢联系，\n往后都记在这一张上。';
      patch.ctaText = ticket ? '用身份牌建档 →' : '做一张我家宝贝的 →';
    }
    //      还是大家统一吧，就底部的按钮文字换一下」。**首页只有一版**，所有人看到的是同一张官方落地页；
    //      唯一随人变的是主按钮那句（有宝贝＝进 TA 的主页，没有＝做一张）。
    //      别再往这一页加个人化的东西——这一页是要被转发出去的，个人化＝把自家信息发给陌生人。
    let hasPet = false, mine = null;
    try { hasPet = wx.getStorageSync('mm_pet_created') === 1 || !!wx.getStorageSync('mm_pet_id'); } catch (e) {}
    try { mine = store.getMyPet(); } catch (e) {}
    const petName = String((mine && mine.name) || '').trim().slice(0, 8);
    let petId = '';
    try { petId = wx.getStorageSync('mm_pet_id') || (mine && mine.id) || ''; } catch (e) { petId = (mine && mine.id) || ''; }
    // 🔴 2026-09-19（USER-1 · nav-7）：按钮上写的字和点下去去哪，必须用【同一个条件】。
    //   原来换字看 hasPet && !from，点按钮却只看 hasPet——于是有宝贝的人从朋友发来的卡片进来
    //   （?from=share），按钮写「我也来做一张」，点下去却进了自家宝贝的主页；
    //   宝贝在服务器上已经没了、本机还留着旧编号的人被宠物房送回来（?back=nopet），
    //   按钮写「进TA的主页」，点了又弹回来，原地打转（1.2.2 里这颗按钮永远去创建页）。
    //   现在：只有【有宝贝 且 query 完全为空】才算「进主页」这一版；带任何参数（from=… / back=… / scene…）
    //   一律按没宝贝的那一版走——通用文案、去创建页；底部那条也跟着对齐。
    //   back=nopet 时本机残留的 mm_pet_id 就这样自然不算数了（它带着参数）。
    const ctaGoPet = hasPet && (!query || !Object.keys(query).length);
    this._ctaGoPet = ctaGoPet;
    patch.hasPet = hasPet;
    patch.petName = petName;
    patch.footCreate = ctaGoPet ? '再做一只' : '已有主页 · 去我的页面';
    // 只换这一句。from=share/visitor/quiz 是被别人分享来的人看的，那套说辞照旧不动。
    if (ctaGoPet) patch.ctaText = '进' + (petName || 'TA') + '的主页';
    this.setData(patch);

    //   🔴 三条护栏缺一不可，少一条就是首页和宠物房来回闪的那个循环（原来那段分流的注释里记着）：
    //   ① 只在【真·冷启动】排：**query 里有任何一个参数都不跳**，不只是 from——
    //      🔴 `back=offline` 就是活例子：宠物房没连上、把人送回首页，这时候再自动送回去就是死循环；
    //      带 scene 的扫码（扫某只宠物的牌）、care / persona 深链同理，人家是奔着别的来的。
    //      页面上那行小字把这件事明说了（「点一下就留在这页」），不做暗规则。
    const coldStart = !query || !Object.keys(query).length;
    if (hasPet && coldStart) {
      let fromPet = false;
      try {
        const t = wx.getStorageSync('mm_from_pet_nav');
        if (t) { wx.removeStorageSync('mm_from_pet_nav'); fromPet = Date.now() - t < 8000; }
      } catch (e) {}
      if (!fromPet) {
        this.setData({ autoGoTip: '马上带你进' + (petName || 'TA') + '的主页 · 点一下就留在这页' }, () => this._fitStage());
        this.__goTimer = setTimeout(() => {
          this.__goTimer = null;
          if (this.__stay) return;
          track('home_auto_to_pet', {});
          wx.reLaunch({ url: '/pages/pet/pet' });
        }, 2400);
      }
    }
    //   以前一律按「没宝贝」：按钮「做一张我家宝贝的」点下去就去建档——有宝贝的人会再建出一只。
    //   现在后台悄悄问一次服务器（首页 / 别的页 60 秒内拉过就不再拉）：真有宝贝 → 按钮换成「进 X 的主页」、本机记号补上；
    //   带参数进来的（朋友卡片 / 扫码 / back=）照旧不问：那几条路本来就按「没宝贝那一版」走（2026-09-19 USER-1）。
    if (!hasPet && coldStart) this._serverPet = this._askServerPet();
    // 入场：主按钮从下方浮起到位，一次，播完就结束。
    //      一直动的东西会被大脑当成背景噪音过滤掉，反而更不像能点；真正让按钮「看起来能按」的是
    //      静态的实体感（实填充 + 向下的影）和按下去那一下的反馈，不是循环动画。别再加回来。
    this.__riseTimer = setTimeout(() => { this.setData({ rise: false }); }, 40);
    // 先下第一只（当前显示的那只）；其余的按顺序跟上，见 _armPet。
    this._armPet(0);
  },

  // ── 只先下当前这只（2026-10-11）────────────────────────────────────────────
  //   轮到某只 = ① 打开页面时第 0 只 ② 前一只加载好 / 出错 / ARM_NEXT_MS 还没回音 ③ 用户滑到了它。
  //   以前三只一打开就一起下（加起来 5MB+），第一只要和另两只抢网速，封面停留得更久。
  _armPet(i) {
    const pets = this.data.officialPets || [];
    if (!pets[i] || pets[i].src) return;
    this.setData({ ['officialPets[' + i + '].src']: pets[i].hd });
    const t = (this.__petTimers = this.__petTimers || {});
    t['next' + i] = setTimeout(() => this._armNext(), ARM_NEXT_MS);
    t['poster' + i] = setTimeout(() => {
      const p = (this.data.officialPets || [])[i];
      if (p && !p.ready && !p.failed) this.setData({ ['officialPets[' + i + '].ready']: true });
    }, POSTER_MAX_MS);
  },
  _armNext() {
    const n = (this.data.officialPets || []).findIndex((p) => !p.src);
    if (n >= 0) this._armPet(n);
  },
  _clearPetTimers(i) {
    const t = this.__petTimers || {};
    clearTimeout(t['next' + i]); clearTimeout(t['poster' + i]);
  },

  // 全封闭邀请制大门(EXEC_BRIEF_INVITE_ONLY_GATE)：home 是冷启动落点之一，非 member(且门开着)→ gate 引导页。
  //   缓存过 member 的老用户秒放行；INVITE_ONLY 关(默认)时这行零动作。
  onShow() {
    try { require('../../utils/circle').guardGate('home'); } catch (e) {}
    this._loadCoPet();
  },
  onReady() { this._fitStage(); },

  //   名牌「官方示例 · …」和宠物脚底原来按屏高摆（名牌 21vh、脚 26vh），按钮那一摞（主按钮 + 第二颗 + 底下一行字）是固定高度、贴底排。
  //   实测 375×667：按钮顶在离底 171，名牌 140–172 整块压在按钮底下、爪子贴着按钮；390×844 名牌离按钮只剩 6px，主按钮影子一压就挨上。
  //   改成量一次按钮那一摞的顶在哪：名牌摆到它上面 6px，脚再摆到名牌上面；脚被抬高了，就把宠物按抬高的量缩一点，
  //   再量副标题底边，头顶（耳朵尖）要在它下面 4px，不够再缩（最多缩到 78%，见 fitStageStyle）。屏够高（都碰不到）就什么都不改，照原来的 vh。
  //   按钮那一摞会变高的时候（自动进主页那句出来 / 收起、家人入口出来）再量一次。
  _fitStage() {
    clearTimeout(this.__fitTimer);
    this.__fitTimer = setTimeout(() => {
      let H = 0;
      try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync(); H = i.windowHeight || 0; } catch (e) {}
      if (!H || !wx.createSelectorQuery) return;
      wx.createSelectorQuery().in(this)
        .select('.landing-cta-wrap').boundingClientRect()
        .select('.pet-name').boundingClientRect()
        .select('.landing-sub').boundingClientRect()
        .exec((res) => {
          const cta = res && res[0];
          const nm = res && res[1];
          const sub = res && res[2];
          if (!cta || !cta.height) return;
          const style = fitStageStyle(H, H - cta.top, (nm && nm.height) || 32, (sub && sub.height && sub.bottom) || 0);
          if (style !== this.data.stageFit) this.setData({ stageFit: style });
        });
    }, 60);
  },
  // 「你一起照顾的 TA」（排 bug 5-15 · 2026-10-13）：自己一只没养、但是别人家宝贝家人的人，打开小程序落在这一页，
  //   以前这页没有任何路回 TA 的家人版首页（没有底栏、「我的」也去不了）。是家人就把第二颗按钮换成「去看看你一起照顾的 TA」（不另起一行：小屏会盖住爪子）。
  _loadCoPet() {
    if (!FAMILY_UI_ENABLED) return;
    let api = null;
    try { api = require('../../utils/api'); } catch (e) { return; }
    if (!api || typeof api.myCoRaisedPets !== 'function') return;
    api.myCoRaisedPets().then((mems) => {
      const ids = (mems || []).map((m) => m && m.petId).filter(Boolean);
      if (!ids.length) { if (this.data.coPet) this.setData({ coPet: null }); return; }
      return api.familyForPet(ids[0]).then((r) => {
        const name = (r && r.role === 'member' && r.pet && r.pet.name) || '';
        const nm = name || 'TA';
        // short：按钮不换行，名字太长就收成前 6 个字（小屏一行放得下）
        this.setData({ coPet: { id: ids[0], name: nm, short: nm.length > 6 ? nm.slice(0, 6) + '…' : nm, more: ids.length > 1 } }, () => this._fitStage());
      });
    }).catch(() => {});
  },
  onCoPet() {
    if (singlePage.blockIfSinglePage()) return; // 朋友圈单页模式：跳不了页，说一句怎么办（排 bug 2-11）
    const c = this.data.coPet;
    if (!c) return;
    track('home_co_pet_tap', { petId: c.id, more: c.more ? 1 : 0 });
    // 不止一只：去「我的」那组「一起照顾的」挑；就一只：直接进 TA 的家人版首页
    if (c.more) { tabNav.goTab('me'); return; } // 「我的」是底栏标签页（2026-10-19）
    wx.navigateTo({ url: '/pkg-social/pet-view/pet-view?role=family&petId=' + encodeURIComponent(c.id) }); // 家人版首页走非标签页（2026-10-19 首页成了底栏标签页）
  },

  onUnload() {
    Object.values(this.__petTimers || {}).forEach((t) => clearTimeout(t));
    clearTimeout(this.__pokeTimer); clearTimeout(this.__pokeBubbleTimer); clearTimeout(this.__heartTimer);
    clearTimeout(this.__goTimer); clearTimeout(this.__riseTimer); clearTimeout(this.__fitTimer);
  },

  // 用户碰了屏幕任何地方：① 取消「自动进主页」并且本次不再排 ② 停掉主按钮的呼吸（他已经看见了）。
  //   绑在最外层 view 的 touchstart 上：子元素用的是 catchtap，只拦 tap 不拦 touchstart，所以拦得住全部。
  onAnyTouch() {
    if (this.__goTimer) { clearTimeout(this.__goTimer); this.__goTimer = null; }
    this.__stay = true;
    if (this.data.autoGoTip) this.setData({ autoGoTip: '' }, () => this._fitStage());
  },

  onSwiper(e) {
    this.setData({ swiperIdx: e.detail.current });
    this._armPet(e.detail.current); // 滑到还没轮到的那只 → 马上下它
  },

  // P2-10 点官方宠物「逗」一下：脉冲 + 撒爱心星星 + 弹台词。纯前端氛围、无数值（红线）。
  onPokePet(e) {
    const idx = +e.currentTarget.dataset.idx;
    if (isNaN(idx)) return;
    // ① 宠物脉冲一下
    this.setData({ pokeIdx: idx });
    clearTimeout(this.__pokeTimer);
    this.__pokeTimer = setTimeout(() => this.setData({ pokeIdx: -1 }), 600);
    // ② 台词弹入（pa/pb 交替重放动画）
    const line = POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)];
    this.setData({ pokeBubble: line, pokeBubbleTick: this.data.pokeBubbleTick ? 0 : 1 });
    clearTimeout(this.__pokeBubbleTimer);
    this.__pokeBubbleTimer = setTimeout(() => this.setData({ pokeBubble: '' }), 2200);
    // ③ 撒一串爱心星星
    this.__hid = (this.__hid || 0) + 1;
    const hearts = [];
    for (let k = 0; k < 6; k++) {
      hearts.push({
        id: this.__hid * 100 + k,
        icon: POKE_ICONS[Math.floor(Math.random() * POKE_ICONS.length)],
        left: 34 + Math.round(Math.random() * 32),    // 34%~66% 横向起点
        dx: Math.round((Math.random() - 0.5) * 90),     // 漂移
        delay: k * 60,                                   // 错开冒出
        size: 18 + Math.round(Math.random() * 12),       // 18~30px
      });
    }
    this.setData({ hearts });
    clearTimeout(this.__heartTimer);
    this.__heartTimer = setTimeout(() => this.setData({ hearts: [] }), 1300);
    track('home_poke_pet', { idx: idx, name: (this.data.officialPets[idx] || {}).name || '' });
  },

  // 会动大图加载完成 → 封面淡出（wxss .pet-poster.is-off），露出会动的；再放下一只开始下。
  //   封面＝动画第一帧，换过去看不出接缝。加载完成前一直显示封面，绝不空窝。
  onPetLoaded(e) {
    const idx = +e.currentTarget.dataset.idx;
    const pets = this.data.officialPets;
    this._clearPetTimers(idx);
    if (pets[idx] && !pets[idx].ready) this.setData({ ['officialPets[' + idx + '].ready']: true });
    this._armNext();
  },

  // 视频加载失败(未部署 /media/pet-*.mp4、低版本、网络)→ 该宠物自动退回透明 GIF,绝不空白
  onPetVideoError(e) {
    const idx = e.currentTarget.dataset.idx;
    const pets = this.data.officialPets.slice();
    if (pets[idx] && pets[idx].video) {
      pets[idx] = Object.assign({}, pets[idx], { video: '' });
      this.setData({ officialPets: pets });
    }
  },

  // 动画 WebP 加载失败(老版本微信不支持 webp / 网络)→ 一直留着封面（高清首帧，绝不空白），接着下一只。
  onPetImgError(e) {
    const idx = +e.currentTarget.dataset.idx;
    this._clearPetTimers(idx);
    if (this.data.officialPets[idx]) this.setData({ ['officialPets[' + idx + '].failed']: true });
    this._armNext();
  },

  //   成本护栏整体挪到后端 lib/quota.js：没兑过码 = free 档 1 张，用完在 generating 页温柔引导去输码。
  //   顺带去掉了原先「受邀免码」那段网络往返——现在人人都能直接进，不必先问服务端是不是被邀请的。
  onCreatePet() {
    if (singlePage.blockIfSinglePage()) return; // 朋友圈单页模式：跳不了页，说一句怎么办（排 bug 2-11）
    // 只有按钮上写着「进X的主页」时才进主页（和 onLoad 换字是同一个条件 _ctaGoPet，2026-09-19 USER-1）；
    //   其余一律去创建页，和 1.2.2 一样。
    if (this._ctaGoPet) { wx.reLaunch({ url: '/pages/pet/pet' }); return; }
    // 冷启动、本机没记号、服务器还没回话：等它回话（真有宝贝就进主页；没连上就说一句，不先带去建档 · 2026-10-14）
    // 上次问是没连上：这一下再问一次（不当成没有宝贝）
    if (this._serverPet && this._serverPetDone && this._serverPetResult === 'offline') { this._serverPetDone = false; this._serverPet = this._askServerPet(); }
    if (this._serverPet && !this._serverPetDone) {
      wx.showLoading({ title: '稍等', mask: true });
      this._serverPet.then((r) => {
        wx.hideLoading();
        if (r === 'has') { wx.reLaunch({ url: '/pages/pet/pet' }); return; }
        if (r === 'offline') { wx.showToast({ title: '刚才没连上，再点一次试试', icon: 'none' }); return; }
        this._goCreate();
      });
      return;
    }
    this._goCreate();
  },
  _goCreate() {
    // 字写着「用身份牌建档」就直接去说明页（建档页一进来也会转过去，这里少绕一跳）
    if (this.data.ticket) { wx.navigateTo({ url: entryGate.PAGE + '?from=home' }); return; }
    wx.navigateTo({ url: '/pages/create/create' });
  },

  // 冷启动、本机没记号：问一次服务器。'has' → 按钮换成「进 X 的主页」+ 补上本机记号；返回 'has' | 'none' | 'offline'
  _askServerPet() {
    let api = null;
    try { api = require('../../utils/api'); } catch (e) { return Promise.resolve('offline'); } // 和 _loadCoPet 一样用到才取
    const get = typeof api.getMeCached === 'function' ? api.getMeCached : api.getMe;
    return get().then((me) => {
      if (!me) return 'offline';
      const pets = (Array.isArray(me.pets) ? me.pets : (me.pet ? [me.pet] : [])).filter((p) => p && p.id);
      if (!pets.length) return 'none';
      const p = pets[0];
      try { store.setMyPetLite(p); } catch (e) {} // /api/me 那只：会动版一起带上，首页第一屏就摆对（2026-10-19 · 豆豆闪跳）
      this._ctaGoPet = true;
      this.setData({ hasPet: true, petName: p.name || '', ctaText: '进' + (p.name || 'TA') + '的主页', footCreate: '再做一只' }, () => this._fitStage());
      return 'has';
    }).catch(() => 'offline').then((r) => { this._serverPetDone = true; this._serverPetResult = r; return r; });
  },

  onTryDemo() {
    if (singlePage.blockIfSinglePage()) return; // 朋友圈单页模式：跳不了页，说一句怎么办（排 bug 2-11）
    wx.reLaunch({ url: '/pkg-social/pet-view/pet-view?demo=1' }); // 示例房走非标签页（2026-10-19）
  },
  // 到期那一行 → 健康页的「要按时做的」（和提醒推送点进去是同一页、同一个 view）
  onDueTap() {
    if (singlePage.blockIfSinglePage()) return; // 朋友圈单页模式：跳不了页，说一句怎么办（排 bug 2-11）
    let petId = '';
    try { petId = wx.getStorageSync('mm_pet_id') || ''; } catch (e) {}
    wx.navigateTo({ url: '/pages/petdata/petdata?view=hdue' + (petId ? '&petId=' + petId : '') });
  },
  // 底部那条链接：主按钮是「进X的主页」时＝再做一只；其余＝「已有主页 · 去我的页面」（同 _ctaGoPet，2026-09-19）
  onFootMain() {
    if (singlePage.blockIfSinglePage()) return; // 朋友圈单页模式：跳不了页，说一句怎么办（排 bug 2-11）
    if (this._ctaGoPet) { wx.navigateTo({ url: '/pages/create/create' }); return; }
    wx.reLaunch({ url: '/pages/pet/pet' });
  },
  onLogin() { wx.showModal({ title: '登录', content: '用微信身份自动登录，宝贝和订单都自动同步，不用记账号密码～', showCancel: false, confirmText: '知道了' }); },
  onMyPet() { wx.reLaunch({ url: '/pages/pet/pet' }); },
});
