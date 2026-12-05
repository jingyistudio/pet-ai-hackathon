//
// 去掉的两格各有去处：「社交 / 问候」→ 首页左上角铃铛（未读那套缓存挪到 utils/inbox-unread.js）；
//   中间「＋发动态」→ 首页日常「写一条」、聊天里的顺手记。
// 右边紫钮「和 TA 说」＝现在的聊天页。宿主页可以传 talk-url 换落点（家人视角进家人版「问问 TA」、示例房进咪咪的演示对话）。

// 本地「这台手机上有没有见过宠物」的乐观判据（零网络、点一下就要给结果，等不了 /api/me）。
//   🚫 它只是【路由的起手方向】，不是「有没有宠物」的判定：真正的判定永远在宠物房里以 /api/me 为准。
const { hasLocalPetHint } = require('../../utils/home-nav');
const tabNav = require('../../utils/tab-nav'); // 2026-10-19 起底栏是微信原生标签：去四个标签页一律 switchTab（见该文件）

Component({
  properties: {
    active: { type: String, value: 'home' },
    // 紫钮落点（不传＝主人自己的聊天页）。家人视角：/pages/family-ask/family-ask?petId=…；示例房：…assistant?demo=1
    talkUrl: { type: String, value: '' },
  },
  data: {
    entered: false, // 落到新页面时让整条轻轻浮上来一次
  },
  lifetimes: {
    attached() {
      // 「整条轻轻浮上来」只在这次打开小程序的第一次（2026-10-19）：以前每点一格都整页重开、重新挂一次，所以每切一次都浮一次——
      let g = null;
      try { const a = getApp(); g = a && (a.globalData = a.globalData || {}); } catch (err) {}
      if (g && g.__tabbarIn) { this.setData({ entered: true }); return; } // 同一帧带上 is-in＝不播动画、直接在位
      // 挂上就带 is-in 的话动画会被判成「初始状态」不播；空一帧再打开才跑得起来
      this._t = setTimeout(() => { this.setData({ entered: true }); if (g) g.__tabbarIn = true; }, 30);
    },
    detached() { clearTimeout(this._t); },
  },
  methods: {
    // 好友页（pkg-social/social）拿到问候条的数后会调这个；铃铛已经挪到首页，这里留个空壳免得那边报错。
    syncUnread() {},

    onTalk() {
      try { wx.vibrateShort({ type: 'light', fail() {} }); } catch (err) {}
      // 还没有宝贝的人：聊天页没有对象可聊，先去做第一只（和以前「＋」的规矩一样）。
      // 🔁 2026-10-14：本机没记号（换了新手机 / 清过缓存）≠ 没有宝贝——以前直接带去建档；现在先问服务器，
      //   服务器说一只都没有才去建档，没连上就说没连上（utils/pet-check.js）。
      const go = (url) => { this.triggerEvent('talk', { url }); wx.navigateTo({ url, fail: () => wx.redirectTo({ url, fail() {} }) }); };
      if (this.data.talkUrl || hasLocalPetHint()) { go(this.data.talkUrl || '/pkg-social/assistant/assistant'); return; }
      require('../../utils/pet-check').check().then((r) => {
        if (r === 'has') go('/pkg-social/assistant/assistant');
        else if (r === 'none') go('/pages/create/create');
        else wx.showToast({ title: '刚才没连上，再点一次试试', icon: 'none' });
      });
    },

    onTab(e) {
      const t = e.currentTarget.dataset.tab;
      if (t === this.data.active) return;
      // 底栏不显示文字标签，点中了靠这一下轻震动给确认感（老基础库不支持 type 就静默跳过）
      try { wx.vibrateShort({ type: 'light', fail() {} }); } catch (err) {}
      // 「首页」= 宠物房，但没宠物的人不能直接扔进去：那会先渲染出一间空房，再等 /api/me 回包才判定无宠、
      if (t === 'home') {
        if (hasLocalPetHint()) { tabNav.goTab('home'); return; }
        // 没宝贝的人：写「我是特意来的」标记（首页读到就不排自动跳，见 home.js 第 ② 条护栏）。
        try { wx.setStorageSync('mm_from_pet_nav', Date.now()); } catch (err) {}
        // 🔴 首页(pages/home)没有底栏——navigateTo 让底下那一页留在栈里，返回一下就回得来（2026-08-07 死胡同）。
        //    栈满 10 层时 navigateTo 会失败 → 退回 reLaunch，至少不会点了没反应。
        wx.navigateTo({ url: '/pages/home/home', fail: () => wx.reLaunch({ url: '/pages/home/home' }) });
        return;
      }
      // 日常 / 商店 / 我的：switchTab（去过的页一直活着，切回去是瞬间的；以前 reLaunch 整个小程序关掉重开，每次白 1–1.6 秒）
      if (t === 'daily' || t === 'shop' || t === 'me') tabNav.goTab(t);
    },
  },
});
