// utils/haptics.js · 关键时刻轻震动（小程序比网页强的「手感」）。
//   只在少数关键点轻震：摸摸宠物 / 碰一下换主页成功 / 会动主页生成完成。别滥用。
//   失败静默：iOS 需用户在系统设置里开启「振动」（不可控）；部分机型/模拟器不支持。
//   绝不报错、绝不阻塞主链路（生成/分享/收藏是核心信号链）。
function lightTap() {
  try {
    if (wx && wx.vibrateShort) wx.vibrateShort({ type: 'light', fail: () => {} });
  } catch (e) {}
}

module.exports = { lightTap };
