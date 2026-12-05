//   主人首页走失条下面那一行 / 「在哪里看到 TA」列表页 / 问候页那条，三处说法和打开地图的方式一致。

// 「刚刚 / 12 分钟前 / 3 小时前 / 昨天 / 10月18日」
function agoText(iso) {
  const t = Date.parse(iso || '');
  if (!isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 2 * 86400) return '昨天';
  const d = new Date(t);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

// 一条位置叫什么：地图上的地点名，没有就用地址
function placeOf(item) {
  return (item && (item.name || item.address)) || '地图上的一个位置';
}

// 在微信地图里打开这条位置（wx.openLocation 只是给主人看地图，不取任何人的位置）
function openOnMap(item) {
  if (!item || !isFinite(Number(item.latitude)) || !isFinite(Number(item.longitude))) return;
  wx.openLocation({
    latitude: Number(item.latitude), longitude: Number(item.longitude), scale: 16,
    name: item.name || '有人在这里看到了 TA', address: item.address || '', fail: () => {},
  });
}

module.exports = { agoText, placeOf, openOnMap };
