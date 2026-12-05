// 全局分享兜底：劫持 Page() 让每页都能「转发好友 / 分享朋友圈」(根除分享菜单变灰)。
// 必须在任何页面注册之前装好 → 放 App() 之前。详见 utils/share.js。
// ⚠️ 必须 try/catch：这是 App() 之前【唯一】在顶层执行的语句，而 utils/share.js 只被本行引用。
//    一旦它没进包或加载抛错（开发者工具「忽略未使用文件」漏打包新增模块，2026-07-14 `5e60ad7`
//    已踩过一次），异常会直接掀翻启动 → 模拟器只报一个没有源码行的 [object Object]，极难排查。
//    降级后果可接受：各页自定义的分享照常，仅失去「没写分享的页面」的兜底，不拖垮整个启动。
try {
  require('./utils/share').installGlobalShare();
} catch (e) {
  console.error('[MM-FE] 全局分享兜底装载失败，已降级为各页自带分享', e);
}

// 全局胶囊避让：给每页注入 data.capsuleReserve（顶栏右侧要给微信胶囊 ··· ⊙ 让出的宽度），
// 页面顶栏写 padding-right:{{capsuleReserve}}px 即可，右上角控件不会再被胶囊压住。详见 utils/capsule.js。
// ⚠️ 同上必须 try/catch 且必须在任何页面注册之前；装不上只是退回静态兜底 96px，绝不能掀翻启动。
try {
  require('./utils/capsule').installGlobalCapsule();
} catch (e) {
  console.error('[MM-FE] 全局胶囊避让装载失败，已降级为各页静态兜底', e);
}

App({
  // 微信官方「确认收货组件」(wx.openBusinessView weappOrderConfirm) 办完回到小程序时，结果在 referrerInfo 里
  //   （status: success / fail / cancel；官方文档把参数写在 referrerInfo 下，不同基础库有的放在 referrerInfo.extraData 里，两处都认）。
  //   这里只记下来；订单详情页 onShow 读到后，让后台再向微信核一遍才改订单状态（官方要求：success 不能只信前端）。
  onShow(options) {
    try {
      const ri = options && options.referrerInfo;
      if (ri && ri.appId === 'wx_PLACEHOLDER_APPID') {
        const ex = (ri.extraData && typeof ri.extraData === 'object') ? ri.extraData : ri;
        this.globalData.orderConfirmResult = { status: String(ex.status || ''), errormsg: String(ex.errormsg || '') };
      }
    } catch (e) { /* 读不到就当没有，订单详情页会自己再核 */ }
  },

  globalData: {
    token: '',
    userId: '',
    openid: '',
    betaOk: false, // 内测码闸门：beta.pass() 置位，create.onGenerate 校验（无码不烧 AI）
    genInput: null,
  },
  onLaunch() {
    // 前端版本标记：开发者工具 Console 看到这行，即可确认手机/工具跑的是最新前端（排查"代码到底上没上手机"）。
    console.log('%c[MM-FE] 前端版本 fe-12-h5align', 'color:#9B86D9;font-weight:bold;font-size:14px');
    // 冷启动 §B 看板「次日/7日留存」埋点：每次冷启动记一次 app_open（按 anonymousId 算，未登录也能归因，不采集个人信息）。
    try { require('./utils/track').track('app_open'); } catch (e) {}
    //   （入场券要牌、社交减法），开关一开那几样会一直失败、还说不清为什么。冷启动时微信自己会去查新版本，
    //   下好了这里弹一句；只给一个按钮（强制更新）。没有新版本 / 下载失败都不打扰。
    try {
      if (wx.getUpdateManager) {
        const um = wx.getUpdateManager();
        um.onUpdateReady(() => {
          wx.showModal({
            title: '有新版本啦', content: '重启一下，就能用上新的功能和修复。', showCancel: false, confirmText: '重启',
            success: () => { try { um.applyUpdate(); } catch (e2) {} },
          });
        });
        um.onUpdateFailed(() => {});
      }
    } catch (e) {}
    // 启用云能力（callContainer 必需）。带上云托管环境 ID（每次 callContainer 也按 config 再传）。
    if (wx.cloud && typeof wx.cloud.init === 'function') {
      try {
        const { CLOUD_ENV } = require('./utils/config');
        wx.cloud.init({ env: CLOUD_ENV, traceUser: true });
      } catch (e) { wx.cloud.init({ traceUser: true }); }
    }
    // 恢复内测码通过标记（跨页/重启保持）
    try { if (wx.getStorageSync('mm_beta_ok')) this.globalData.betaOk = true; } catch (e) {}
    this.syncBetaCode(); // 老用户自动补记内测码档位（免去手动重输；详见方法注释）
    // 全封闭邀请制大门(EXEC_BRIEF_INVITE_ONLY_GATE)：启动只【预热】开关+成员判定写缓存，绝不在这拦截——
    //   深链落 visitor(白名单)不能被启动兜底弹走；真正拦截在 home/pet onShow、product 等深链页 onLoad 的 guardGate。
    try { require('./utils/circle').prefetchGate(); } catch (e) {}
  },

  // 老用户自动补记内测码档位：把之前在 beta 页输过、存在本地的码(mm_beta_code)静默重报一次给后端，
  //   让它记到用户账号上(users.beta_code)——「按内测码分级重新生成次数」需要后端有这个码；本功能上线前
  //   兑换过的老用户后端并没有记。已通过的用户正常进不到 beta 页，靠这段在启动时自动补，无需手动重输。
  //   安全：后端 redeem 会重新校验该码、只认白名单，跟用户自己在 beta 页输一遍等价，不新增攻击面。
  //   每个码只补一次(mm_beta_synced 标记)；失败静默、下次启动再试。
  syncBetaCode() {
    try {
      const code = (wx.getStorageSync('mm_beta_code') || '').toString().trim();
      if (!code) return; // 没存过码(没通过内测) → 不处理
      if (wx.getStorageSync('mm_beta_synced') === code) return; // 这个码已补记过
      require('./utils/request').request('/api/beta/redeem', { method: 'POST', data: { code } })
        .then((r) => { if (r && r.valid === true) { try { wx.setStorageSync('mm_beta_synced', code); } catch (e) {} } })
        .catch(() => {}); // 网络/后端异常 → 静默，下次冷启动再试
    } catch (e) {}
  },

  //   （utils/track.js），所以即使这一刻整个小程序被杀掉，下次打开也会把这条补传上来。
  // 🔒 只记错误摘要（前 300 字）和当时在哪一页：地址里的查询串一律抹掉（可能带交接 token、牌号、
  //    私密图签名），绝不记用户填的内容、手机号。
  onError(err) { this._noteCrash('error', err); },
  onUnhandledRejection(res) { this._noteCrash('reject', res && res.reason); },
  _noteCrash(kind, err) {
    try {
      let msg = '';
      if (typeof err === 'string') msg = err;
      else if (err && (err.stack || err.message)) msg = String(err.stack || err.message);
      else msg = JSON.stringify(err || '');
      msg = String(msg).replace(/\?[^\s'\")]*/g, '?…').slice(0, 300);
      require('./utils/track').track('client_error', { kind: kind, msg: msg });
    } catch (e) {}   // 报错这条路自己绝不能再抛错
  },

  // 旧地址兜底（2026-09-19 · M-OLDPATH）：08-18 主包瘦身把 8 个页面挪进了分包（5c441c5 → pkg-shop、367d66b → pkg-social），
  //   之前发出去的聊天卡片（寄养卡、交宠邀请、朋友圈名片夹…）和微信「我 → 订单」「查看详情」里记的还是旧地址，
  //   点开是微信的「页面不存在」。这里把旧地址原样转到新地址（参数一个不动），认不出的送回自己家。
  // ⚠️ 必须同步处理（微信规定回调里异步跳转无效）；参数里可能有交接 token、牌号——只转发，不打日志、不埋点。
  // ⚠️ 表里只写页面名、不写完整旧地址：scripts/test-page-paths.mjs 会拦所有指向不存在页面的地址字面量。
  onPageNotFound(res) {
    const MOVED = {
      boarding: 'pkg-shop/boarding/boarding',
      product: 'pkg-shop/product/product',
      transfer: 'pkg-shop/transfer/transfer',
      'order-detail': 'pkg-shop/order-detail/order-detail',
      assistant: 'pkg-social/assistant/assistant',
      nearby: 'pkg-social/nearby/nearby',
      'post-new': 'pkg-social/post-new/post-new',
      social: 'pkg-social/social/social',
    };
    let to = '';
    let qs = '';
    try {
      const m = /^pages\/([\w-]+)\/([\w-]+)$/.exec(String((res && res.path) || '').replace(/^\//, ''));
      to = (m && m[1] === m[2] && MOVED[m[1]]) || '';
      const q = (res && res.query) || {};
      // 原样拼回（微信给的 query 值没解码，再编一次会把 token 里的 %xx 变成 %25xx）
      qs = Object.keys(q).map((k) => k + '=' + q[k]).join('&');
    } catch (e) { to = ''; }
    const home = () => { try { require('./utils/home-nav').goMyHome(); } catch (e) { wx.reLaunch({ url: '/pages/home/home' }); } };
    if (!to) { home(); return; }
    wx.redirectTo({ url: '/' + to + (qs ? '?' + qs : ''), fail: home });
  },

  // 【已删除 routeBoot·2026-07-19】曾号称「首屏单点路由」，实为双重死代码，从上线起没路由过任何人：
  //   ① 早退条件写了 `opt.scene`——启动场景值恒为真值(普通打开=1001)，任何冷启动第一行就 return；
  //   ② 它只在启动落点是 pages/pet/pet 时才干预，而 app.json 的入口页早就改成了 pages/home/home。
  // 现在的落点分流：冷启动落 home，有宝贝的人 2.4 秒后自动进宠物房（碰一下屏幕就留下，pages/home/home.js）；
  //   底栏「首页」按本地宠物标记走 home/pet（2026-09-19 USER-1 改回 1.2.2 的规矩——09-16 曾让所有人都去 home，
  //   各页 ‹ 在最底层时的兜底走 utils/home-nav.js 同一个判断；pet 页判定期有加载遮罩。不需要启动兜底路由。
  // 别再加回来：在 onLaunch 里按本地缓存判"有没有宠物"会让换新设备的有宠用户被弹去 home。
});
