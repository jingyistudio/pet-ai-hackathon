// utils/home-nav.js —— 「回自己家」只有这一个判断（2026-09-19）。
//
//   回到用户的初始界面，体验上很奇怪」）。房子图标是在宠物主页上亮着的＝用户心里它就是「我家宝贝的主页」。
//   各页左上角 ‹ 在最底层（从聊天卡片 / 扫码直接打开）时的兜底，也各写各的、落点不一。
//
// 规则：有宝贝的人回宠物房；没有的人去首页（官方介绍页）。
//   官方介绍页仍然能到：冷启动那 2.4 秒碰一下屏幕就留下（pages/home/home.js 的三条护栏不动）。
//
// 🚫 hasLocalPetHint 只是【路由的起手方向】，不是「有没有宠物」的判定：本地没证据 ≠ 这个账号没宠物
//   （换了新手机的有宠用户本地本来就是空的）。真正的判定永远在宠物房里以 /api/me 为准，
//   宠物房找不到宝贝会带 back= 把人送回首页，带参数的首页不会自动跳——所以这里不会来回闪。

function hasLocalPetHint() {
  try { return wx.getStorageSync('mm_pet_created') === 1 || !!wx.getStorageSync('mm_pet_id'); } catch (e) { return false; }
}

// 直接回自己家。2026-10-19 起首页是底栏标签页：有宝贝的 switchTab（不再整页重开），没有的照旧去封面。
function goMyHome() {
  if (hasLocalPetHint()) { require('./tab-nav').goTab('home'); return; }
  wx.reLaunch({ url: '/pages/home/home' });
}

// 左上角 ‹ 的统一写法：能返回就返回；这一页在最底层（从聊天卡片、扫码直接打开）时回自己家。
function backOrHome() {
  wx.navigateBack({ delta: 1, fail: () => goMyHome() });
}

module.exports = { hasLocalPetHint, goMyHome, backOrHome };
