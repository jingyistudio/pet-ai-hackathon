// utils/single-page.js —— 朋友圈「单页模式」（场景 1154）（排 bug 2-11 · 2026-10-13）
//
// 从朋友圈直接点开的小程序只有这一页：跳不了页、也认不出人，按钮点了什么都不发生——
//   用户以为坏了。微信在页面底部给了一条「前往小程序」，点了才是完整的小程序。
// 各页的主按钮先问这里：是单页模式就说一句怎么办，别让人干点。
//   pages/pet 老朋友圈卡那条（_openTimelineCard）早就这么判，这里收成一个口子给别的页用。
const TIP = '点下面「前往小程序」，就能用了';

function isSinglePage() {
  try {
    const o = (wx.getEnterOptionsSync && wx.getEnterOptionsSync()) || (wx.getLaunchOptionsSync && wx.getLaunchOptionsSync()) || {};
    return Number(o.scene) === 1154;
  } catch (e) { return false; }
}

// 是单页模式就提示一句、返回 true（调用方直接 return）；不是就返回 false、什么都不做。
function blockIfSinglePage(tip) {
  if (!isSinglePage()) return false;
  try { wx.showToast({ title: tip || TIP, icon: 'none', duration: 2600 }); } catch (e) {}
  return true;
}

module.exports = { isSinglePage, blockIfSinglePage, TIP };
