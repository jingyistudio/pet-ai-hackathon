/**
 * utils/capsule.js · 全局「微信胶囊避让」（根治：页面顶栏右侧的按钮/文字被右上角 ··· ⊙ 压住）
 *
 * 背景：自定义导航栏（navigationStyle: custom）的页面，右上角那块永远是微信自己的胶囊按钮的地盘。
 *   页面顶栏若把内容排到最右（刷新 ↻ / 更多 ⋯ / 分享 / 「候选」这类角标 / moodmold 品牌字…），
 *   就会被胶囊盖住 —— 看不见，多数情况下也点不到。2026-08-10 候选页「候选」被压住即此根因，
 *   全站体检又扫出十几处同样写法。
 *
 * 做法（两层，缺一不可）：
 *   ① 本模块算出「要给胶囊让出的右侧宽度」= 屏宽 − 胶囊左沿 + 8（8 = 视觉呼吸位）；
 *   ② app.js 启动时 installGlobalCapsule() 劫持全局 Page()，把它注入【每一页】的 data.capsuleReserve。
 *      页面只需在顶栏那一行写 style="padding-right:{{capsuleReserve}}px;"，零 JS 改动；
 *      新页面天生就有这个值，不会再漏。
 *
 * ⚠️ 关键坑：
 *   - wx.getMenuButtonBoundingClientRect() 在启动过早 / 低版本基础库上可能返回全 0，
 *     那种值当真会把顶栏推没。所以只认 left > 0 的结果，拿不到就退回静态兜底 96（覆盖绝大多数机型），
 *     并且【不缓存】，下次再问一次。
 *   - 绝对定位的元素（如候选页的 .form-step）不吃父级 padding，要自己写 right:{{capsuleReserve}}px。
 *
 * 历史：home / shop / pet / card-edit / post-text / post-new 六页在本模块之前已各自手写过同一段计算，
 *   数值口径略有出入（+4 / +8、下限 56 / 84）。它们照常工作，onLoad 里各自的 setData 会覆盖本模块注入的值；
 *   以后新写的页面一律直接用 {{capsuleReserve}}，别再复制那段计算。
 */

// 静态兜底：iOS 胶囊宽 87 + 右边距 7 ≈ 94，Android 略宽；96 是取不到真实坐标时的安全值。
const FALLBACK_RESERVE = 96;

let _cache = null;

/**
 * 胶囊的真实位置（结果缓存，一次启动只量一次）。
 * @returns {{safeTop:number, top:number, height:number, bottom:number, reserve:number}}
 *   safeTop=状态栏高度；top/height/bottom=胶囊纵向位置；reserve=右侧要让出的宽度。
 */
function getCapsule() {
  if (_cache) return _cache;

  let safeTop = 20, winW = 375;
  try {
    const info = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
    if (info.statusBarHeight) safeTop = info.statusBarHeight;
    if (info.windowWidth) winW = info.windowWidth;
  } catch (e) {}

  let top = safeTop + 4, height = 32, reserve = FALLBACK_RESERVE, measured = false;
  try {
    const cap = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
    // left > 0 才是真坐标：启动过早会返回一堆 0，照单全收会把顶栏整条推没。
    if (cap && cap.width > 0 && cap.left > 0) {
      top = cap.top;
      height = cap.height;
      reserve = Math.max(84, winW - cap.left + 8);
      measured = true;
    }
  } catch (e) {}

  const m = { safeTop: safeTop, top: top, height: height, bottom: top + height, reserve: reserve };
  if (measured) _cache = m;   // 没量到就不缓存，下次再问
  return m;
}

let _installed = false;
/**
 * 劫持全局 Page()：给每个页面注入 data.capsuleReserve（顶栏右侧给胶囊让出的宽度）。
 * 必须在任何页面注册【之前】调用 —— app.js 模块加载时（App() 之前）调用即可。
 */
function installGlobalCapsule() {
  if (_installed) return;                    // 防重复劫持（多次 require 安全）
  if (typeof Page !== 'function') return;    // 非小程序环境(单测 / node --check)安全跳过
  const _Page = Page;
  const wrapped = function (options) {
    options = options || {};
    // 首帧就要有值，否则顶栏会先挤在胶囊底下闪一下再跳开。
    const data = options.data || (options.data = {});
    if (data.capsuleReserve === undefined) data.capsuleReserve = FALLBACK_RESERVE;
    // onLoad 时按真实胶囊坐标校正（此时基础库一定已经能量到）。
    const _onLoad = options.onLoad;
    options.onLoad = function () {
      try {
        const r = getCapsule().reserve;
        if (this.data && this.data.capsuleReserve !== r) this.setData({ capsuleReserve: r });
      } catch (e) {}
      if (typeof _onLoad === 'function') return _onLoad.apply(this, arguments);
    };
    return _Page(options);
  };
  try {
    Page = wrapped;
  } catch (e) {
    console.error('[MM-FE][capsule] 全局胶囊避让没装上：Page 赋值被拒绝（严格模式/只读属性）。'
      + '后果=各页顶栏退回静态兜底 96px，绝大多数机型仍正常，个别机型右上角控件可能被胶囊压住。', e);
    return;
  }
  if (Page !== wrapped) {
    console.error('[MM-FE][capsule] 全局胶囊避让没装上：Page 赋值被运行时静默忽略（同上，退回 96px 兜底）。');
    return;
  }
  _installed = true;
}

module.exports = {
  getCapsule,
  installGlobalCapsule,
  FALLBACK_RESERVE,
};
