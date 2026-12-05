/**
 * utils/share.js · 全局分享兜底（根除「分享菜单变灰」· 分享率＝传播命脉）
 *
 * 背景：微信小程序里，页面【没有】定义 onShareAppMessage 时，右上角「···」的「转发给朋友」会变灰、
 *   点不动；没有 onShareTimeline 则「分享到朋友圈」不可用。本项目原先只有少数几页定义过，导致启动首页
 *   home 及 shop / social / profile / create / generating / log 等【全部变灰】，分享传不出去。
 *
 * 做法：app.js 启动时调用 installGlobalShare()，劫持全局 Page() 构造器，给每个页面统一注入：
 *   ① onShow 里自动 wx.showShareMenu(开启「转发好友」，朋友圈只对 timelineAllowed 的页开)，并保留页面原有 onShow；
 *   ② 页面【没自定义】onShareAppMessage → 注入默认「邀请来玩」卡；
 *   ③ 页面【没自定义】onShareTimeline → 注入默认朋友圈卡（但只有 TIMELINE_DEFAULT_OK 的页才把朋友圈菜单打开）。
 *   页面若有专属分享内容（persona / visitor / quiz / post 等），自己定义即可，全局不覆盖。
 *
 * 🔴 朋友圈菜单不是每页都开（2026-09-19 · M-SHARE，见下面 NO_TIMELINE_ROUTES 那段）。
 *
 * 默认卡：title 吸引人、path 带深链回首页（看效果→自己也做一张，与 visitor 回流同一落点）、
 *   imageUrl 留空 → 微信自动用当前页截图。
 *   ⚠️ 本地 /assets 路径做分享封面在真机会失效，勿用；要换品牌/AI 海报，请把【公网 https 图片 URL】填到 SHARE_POSTER。
 *
 * 🔴 私密页不给分享（NO_SHARE_ROUTES，2026-08-07 补）：兜底是「给每一页都装上分享」，但填手机号、
 *   收货地址、订单详情、管理后台这些页【不能】被转发出去 —— 而且 imageUrl 为空时微信是拿【当前屏幕
 *   截图】当封面的，等于把手机号、地址直接印在分享卡上发出去。这些页统一走「隐藏分享菜单」。
 */

// 默认分享文案 / 深链（各页未自定义时兜底）
// 🔴 这是全站【曝光量最大】的一句对外文案：本文件劫持 Page() 给每个没自定义分享的页兜底，
//    很多人接触 Moodmold 的第一句话就是它。原文写的是「…做个会动的数字分身～」——
//    "数字分身"正是宠物悼念/数字永生赛道的标准词，直接把人送进"给去世宠物做 AI 陪伴"的误读。
//    ⚠️ pages/inbox/inbox.js 有同一句的副本（无宠物分支），改一处必须改另一处。
//    ⏪ 2026-09-16 换掉了「我家宝贝的主页，来认识一下 TA～」：那句是写给主人转发【自己那只】用的，
//       可这张卡落的是 DEFAULT_PATH＝首页——收到的人点开，看到的不是谁家宝贝，是一张落地页，
//       等于开口就失信。现在这句和首页 ?from=share 那一版的大标题是同一句话，点开前后对得上。
//       （2026-09-16 起老用户也停得住首页了，这张卡会被发得更多，见 pages/home/home.js 抬头。）
const DEFAULT_TITLE = '朋友家的宝贝，就是这样做出来的';
const DEFAULT_PATH = '/pages/home/home?from=share';   // 转发好友：深链回首页(价值铺垫→自己也做一张)
const DEFAULT_TIMELINE_QUERY = 'from=timeline';        // 朋友圈：单页模式只能带 query
// 分享封面图：留空 → 微信用当前页截图。要换品牌/AI 海报，填【公网 https 图片 URL】。
//   ⚠️ 只能填 https 静图(jpg/png)：本地 /assets 路径真机失效，webp/gif 微信不认（会退回截图，等于没填）。
//   ⚠️ 别凭印象编一个 URL —— 填错等于「所有没自定义分享的页封面全空」，比留空更糟。
const SHARE_POSTER = '';

// 🔴 不给转发的页（route，不带前导斜杠）。判据只有一条：这一屏上有【别人不该看到的东西】——
//   本人手机号 / 收货地址 / 订单金额 / 后台数据 / 带凭据的中转页。
//   ⚠️ 名单里的页不是「分享出去内容不好看」，是「转出去会漏隐私」，加进来之前先想清楚，别当成排版清单用。
//   新页面更推荐的写法：在自己的 Page({}) 里写一行 `__noShare: true`（见下面 isNoShare），
//   那条路是注册期就生效的「彻底不注入」，比这份名单更干净；名单只是给不便逐页改的老页面兜底。
const NO_SHARE_ROUTES = {
  'pages/owner-info/owner-info': 1,   // 主人信息：真实姓名 + 手机号
  'pages/address/address': 1,         // 收货地址：姓名 + 手机 + 详细住址
  'pkg-shop/order-detail/order-detail': 1, // 订单详情：收货信息 + 金额
  'pages/my-orders/my-orders': 1,     // 我的订单：同上，只是成列
  'pages/account/account': 1,         // 账号与隐私（注销 / 删除数据）
  'pages/settings/settings': 1,       // 设置
  'pages/petdata/petdata': 1,         // 养宠数据：体重 / 健康档案 / 账本
  'pages/voice-profile/voice-profile': 1, // 口吻设置
  'pages/post-text/post-text': 1,     // 写字页：还没发布的草稿
  'pkg-admin/moderation/moderation': 1,   // ↓ 管理后台（连点头像 5 下才解锁的隐藏入口）
  'pkg-shop/order-admin/order-admin': 1,
  'pkg-admin/admin-stats/admin-stats': 1,
  'pkg-admin/tag-admin/tag-admin': 1,
  'pkg-admin/provision/provision': 1,
  // 2026-09-19（nav-10）补：这两页没写自己的分享卡，走兜底卡时 imageUrl 为空＝微信截当前屏当封面。
  'pkg-admin/feedback-inbox/feedback-inbox': 1, // 反馈收件箱（管理后台）：列表上是用户留的手机号 / 微信号
  'pages/pay-result/pay-result': 1,         // 付款结果：订单号 + 实付金额
  //   ⚠️ pages/pet-daily 别整页加进来：mine=1（自己的日常，含私密记录）才该藏，朋友看的访客态要能转发——
  //      那一页自己在 onShow 里按 mine 藏（同 care.js 的做法）。
};

// 🔴 朋友圈只开给「朋友点开真能看到卡上那样东西」的页（2026-09-19 · M-SHARE / nav-1 / nav-2 / petroom-4）。
//   朋友圈卡只能带 query，落点永远是【被分享的这一页本身】，单页模式里也跳不走。于是：
//   ① NO_TIMELINE_ROUTES 这几页是「主人自己看的页」——拿到别人的 petId 也只会显示打开者自己的宠物、
//      把他当前选好的宠物换掉、弹回首页，或一直停在「正在推开小屋的门…」：
//      宠物房、生成结果页、分享页、问候页、社交页。朋友圈一律收掉；
//      要发朋友圈就去「朋友看到的样子」（visitor）那页发，那页按 petId 渲染，朋友看到的就是卡上那只。
//   ② 没自己写 onShareTimeline 的页，兜底卡 query 只有 from=timeline，页面自己的参数（id / petId）全丢——
//      动态详情加载失败、商品页永远是防丢牌、日常时间线是空的。所以默认也收掉；
//      只有 TIMELINE_DEFAULT_OK 里「不带参数也看得对」的页用兜底卡（首页：卡上不点名任何宠物，落点就是首页本身，
//      带着 from=timeline 也不会被自动带进打开者自己的宠物房）。
//   ③ 自己写了 onShareTimeline 的页（visitor / quiz / persona / post …）照常开——要开朋友圈，就给那页写一个
//      按参数能复原内容的 onShareTimeline，不用来改这里。
//   🚫 别想着「把 this.options 原样拼回 query」来修②：照护卡 / 交接卡 / 交宠 / 领取页的参数里带着
//      限时 token 和牌号，拼回去就是把钥匙发到朋友圈（care.js / boarding.js 靠「不写 onShareTimeline」防的就是这个）。
const NO_TIMELINE_ROUTES = {
  'pages/pet/pet': 1,
  'pages/candidate/candidate': 1,
  'pages/share/share': 1,
  'pages/inbox/inbox': 1,
  'pkg-social/social/social': 1,
};
const TIMELINE_DEFAULT_OK = {
  'pages/home/home': 1,
};

// 这一页要不要禁分享。page = 页面实例（this）；导出的两个默认卡被单独调用时 this 可能是 undefined，必须容错。
function isNoShare(page) {
  if (!page) return false;
  if (page.__noShare === true) return true;             // 页面自己声明（注册期就生效，见 installGlobalShare）
  return !!NO_SHARE_ROUTES[routeOf(page)];
}

function routeOf(page) { return String((page && page.route) || '').replace(/^\//, ''); }

// 这一页开不开朋友圈（规则见 NO_TIMELINE_ROUTES 那段）。own = 页面自己写了 onShareTimeline。
function timelineAllowed(page, own) {
  const r = routeOf(page);
  if (NO_TIMELINE_ROUTES[r]) return false;
  return own ? true : !!TIMELINE_DEFAULT_OK[r];
}

// 埋点延迟取（避免任何潜在的模块加载顺序问题；track 失败绝不影响分享主链路）
function _track(event, source) {
  try { require('./track').track(event, { source: source }); } catch (e) {}
}

// 私密页真被触发到分享时的兜底卡：path 一律指回首页，绝不把私密页的路径（可能带 token/单号）发出去。
//   正常情况下走不到这里 —— 菜单已经在 onShow 里隐掉了；这是第二道保险。
function _safeCard() {
  return { title: DEFAULT_TITLE, path: DEFAULT_PATH };
}

function defaultShareAppMessage() {
  if (isNoShare(this)) return _safeCard();
  _track('share_to_chat', 'default');
  return { title: DEFAULT_TITLE, path: DEFAULT_PATH, imageUrl: SHARE_POSTER };
}
function defaultShareTimeline() {
  // 不该开朋友圈的页万一被触发（老基础库藏不住菜单）：给不点名任何宠物的通用卡，不记分享数。
  if (isNoShare(this) || !timelineAllowed(this, false)) return { title: DEFAULT_TITLE, query: DEFAULT_TIMELINE_QUERY };
  _track('share_to_timeline', 'default');
  return { title: DEFAULT_TITLE, query: DEFAULT_TIMELINE_QUERY, imageUrl: SHARE_POSTER };
}

let _installed = false;
/**
 * 劫持全局 Page()：给每个页面统一开启分享菜单 + 注入默认分享卡（页面自定义的不覆盖）。
 * 必须在任何页面注册【之前】调用 —— app.js 模块加载时（App() 之前）调用即可。
 */
function installGlobalShare() {
  if (_installed) return;                    // 防重复劫持（多次 require 安全）
  if (typeof Page !== 'function') return;    // 非小程序环境(如单测/node --check 运行时)安全跳过
  const _Page = Page;
  const wrapped = function (options) {
    options = options || {};
    // 页面自己声明 __noShare:true → 注册期就【完全不注入】分享，菜单天然是灰的（最干净的一条路）。
    const declaredNoShare = options.__noShare === true;
    // 页面自己写没写朋友圈卡，要在下面注入兜底卡【之前】记下来（注入之后就分不清了）。
    const ownTimeline = typeof options.onShareTimeline === 'function';
    // ① 每次显示都开启分享菜单(转发；朋友圈只对 timelineAllowed 的页开)，并保留页面原有 onShow；
    //    私密页反过来：主动隐藏两个分享菜单（route 只有到了运行时才拿得到，所以判定放在这儿）。
    //    页面自己的 onShow 在这之后才跑，它要再藏什么（比如 pet-daily 的 mine=1）照样藏得住。
    const _onShow = options.onShow;
    options.onShow = function () {
      try {
        if (declaredNoShare || isNoShare(this)) {
          // menus 参数要基础库 2.11.3+；老版本忽略它、默认两个菜单一起隐，结果一样安全。
          if (wx && wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'], fail() {} });
        } else if (wx && wx.showShareMenu) {
          if (timelineAllowed(this, ownTimeline)) {
            wx.showShareMenu({ withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] });
          } else {
            // 只留「转发给朋友」。页面 onLoad 里可能已经把朋友圈打开过（宠物房），所以要主动藏一次。
            //   顺序不能换：老基础库（<2.11.3）不认 menus，会把转发也一起藏掉，藏完再单独把转发开回来（同 care.js）。
            if (wx.hideShareMenu) wx.hideShareMenu({ menus: ['shareTimeline'], fail() {} });
            wx.showShareMenu({ withShareTicket: true, menus: ['shareAppMessage'] });
          }
        }
      } catch (e) {}
      if (typeof _onShow === 'function') return _onShow.apply(this, arguments);
    };
    // ②③ 页面没自定义就注入默认卡(有专属内容的页保留自己的，全局不覆盖)
    if (!declaredNoShare) {
      if (typeof options.onShareAppMessage !== 'function') options.onShareAppMessage = defaultShareAppMessage;
      if (typeof options.onShareTimeline !== 'function') {
        options.onShareTimeline = defaultShareTimeline;
      } else {
        // 第二道保险（2026-09-19 复核补 · M-SHARE）：收掉朋友圈的页里有两页自己写着点名宠物的朋友圈卡
        //   （宠物房 / 生成结果，query 带 petId）。菜单万一没藏住（客户端不认 hideShareMenu 的 menus），
        //   这张卡发出去，朋友点开当前宠物会被换掉——所以在这里统一换成不点名任何宠物的通用卡，
        //   不指望各页自己记得删；这几页自己的朋友圈卡以后删不删都安全。
        const _ownTimeline = options.onShareTimeline;
        options.onShareTimeline = function () {
          if (NO_TIMELINE_ROUTES[routeOf(this)]) return { title: DEFAULT_TITLE, query: DEFAULT_TIMELINE_QUERY };
          return _ownTimeline.apply(this, arguments);
        };
      }
    }
    return _Page(options);
  };
  // ⚠️ 这里是给全局变量 Page 裸赋值。严格模式 / Page 被定义成只读属性时会直接抛错，而调用方
  //    app.js 只会打一行没有上下文的日志 —— 表现是「全站分享突然全变灰」却查不到任何线索。
  //    所以失败要留一条能一眼看懂的日志，并且【只有真的装上了】才置 _installed。
  try {
    Page = wrapped;
  } catch (e) {
    console.error('[MM-FE][share] 全局分享兜底没装上：Page 赋值被拒绝（严格模式/只读属性）。'
      + '后果=只有自带 onShareAppMessage 的页还能转发，其余页分享菜单是灰的。', e);
    return;
  }
  if (Page !== wrapped) {
    console.error('[MM-FE][share] 全局分享兜底没装上：Page 赋值被运行时静默忽略。'
      + '后果=只有自带 onShareAppMessage 的页还能转发，其余页分享菜单是灰的。');
    return;
  }
  _installed = true;
}

module.exports = {
  installGlobalShare,
  defaultShareAppMessage,
  defaultShareTimeline,
  isNoShare,
  timelineAllowed,
  NO_SHARE_ROUTES,
  NO_TIMELINE_ROUTES,
  TIMELINE_DEFAULT_OK,
  DEFAULT_TITLE,
  DEFAULT_PATH,
  SHARE_POSTER,
};
