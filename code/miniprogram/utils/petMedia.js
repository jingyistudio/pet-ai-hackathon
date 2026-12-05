// 跨端透明动画选格式。
// ⚠️ 微信里【动画 WebP 只在 iOS 真机透明可动】；安卓只显第一帧；新版【开发者工具渲染 webp 透明会出白底】。
//    故只有 iOS 真机用 WebP（8位软 alpha 最柔）；其余（安卓 / 开发者工具 / 未知）一律 GIF（透明在各端都稳）。
function platform() {
  try {
    const i = (wx.getDeviceInfo && wx.getDeviceInfo()) ||
      (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
    return String(i.platform || 'ios').toLowerCase();
  } catch (e) { return 'ios'; }
}
const isAndroid = () => platform() === 'android';
const isIOS = () => platform() === 'ios';

// 给定同一只宠物的 webp 与 gif 地址，返回当前平台应显示的透明动画 URL（缺一个就用另一个兜底）。
// 只有 iOS 真机吃 webp；开发者工具/安卓走 gif，避免开发者工具把透明 webp 渲染成"白方块"。
function pickAnim(webpUrl, gifUrl) {
  return isIOS() ? (webpUrl || gifUrl) : (gifUrl || webpUrl);
}

module.exports = { isAndroid, isIOS, pickAnim, platform };
