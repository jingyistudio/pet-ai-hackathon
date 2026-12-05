//
// 两种样子，跟 utils/build-flags CLOTHING_DEMO_ENABLED 走：
//   · 正式版（false，能提审）：商店一行「给 TA 穿上同款 · 内测中」+ 衣服详情页，只有「我想要」——
//     不出现扫吊牌、「穿上同款（演示）」、衣橱（那几样现在顾客手里没有带码的衣服，摆出来就是假装能用）。
//   · 体验版（true，给商家演示）：外观一样，按钮照旧是扫吊牌 /「穿上同款（演示）」，能真穿（pkg-closet 那套）。
// 🔴 图只用我们自己 AI 画的 4 件和 16 张穿上图（tools/clothing-headlock，clothing-demo-1012 那批），网上品牌图一张都不许进。
//    商店那块在主包：图走后台 /media/closet/（网络加载，不占主包）；分包页面用分包里自带的那份。
// 🔴 不写「合作品牌」：还没签品牌，写了就是虚的。
//
// 「我想要」：同一人同一件只记一次。
//   · 后台记一笔：走现成的意向登记 POST /api/merch/interest（productId＝cloth_g1…cloth_g4；商店那块没挑哪件＝cloth_all）——
//     和身份牌「想要一块」同一张表，注销账号时一起删（api/account）；GET 能查回自己点过哪几件 → 以后台为准。
//   · 埋点 clothing_want { g, from }（后台白名单要登记，跟下一次后台一起上）。
//   · 本机记一份 mm_cloth_want：后台没回来之前先按本机显示「已想要」。

const { request, lastWriteAt } = require('./request');
const { track } = require('./track');

// 4 件衣服（名字、主色和 pkg-closet/demo.js 同一份——demo.js 从这里拿）
const GARMENTS = [
  { id: 'g1', name: '燕麦麻花毛衣', swatch: '#EDE4D3', note: '粗棒针麻花 · 圆领短袖' },
  { id: 'g2', name: '雾蓝抓绒马甲', swatch: '#7E9CBF', note: '摇粒绒 · 两颗白纽扣' },
  { id: 'g3', name: '明黄雨衣背心', swatch: '#F2C230', note: '亮面防水 · 白色反光条' },
  { id: 'g4', name: '酒红格纹卫衣', swatch: '#8C2A3A', note: '酒红深绿格纹 · 罗纹领口' },
];
const WEARERS = [
  { key: 'ddd', name: '豆丁丁' },
  { key: 'mimi', name: '咪咪' },
  { key: 'buding', name: '布丁' },
  { key: 'naitang', name: '奶糖' },
];
// 商店那块（主包）用的网络图：后台 /media/closet/（跟后台一起部署；?v= 换图时加一）
const MEDIA = 'https://your-service.example.com/media/closet/';
const MEDIA_V = '?v=1';
function mediaImg(name) { return MEDIA + name + '.jpg' + MEDIA_V; }
// 商店那块的大图：豆丁丁穿燕麦麻花毛衣
const SHOP_HERO = 'ddd-g1';

function garment(id) { return GARMENTS.find((g) => g.id === id) || null; }

// ── 我想要 ─────────────────────────────────────────────
const WANT_KEY = 'mm_cloth_want'; // { g1: 时间戳, all: 时间戳 }
const PRODUCT_PREFIX = 'cloth_';
const FRESH_MS = 10 * 60 * 1000; // 刚点的、后台还没查到的，先信本机 10 分钟（请求还在路上）

function _read() {
  try { const v = wx.getStorageSync(WANT_KEY); return (v && typeof v === 'object') ? v : {}; } catch (e) { return {}; }
}
function _write(m) { try { wx.setStorageSync(WANT_KEY, m); } catch (e) {} }
function wantedMap() { return _read(); }
function isWanted(g) { return !!_read()[g]; }

// 点「我想要」：已经点过就什么都不做（返回 false）；第一次点：本机记上 + 后台记一笔 + 埋点
function want(g, from) {
  const id = String(g || '');
  if (!id || isWanted(id)) return false;
  const m = _read(); m[id] = Date.now(); _write(m);
  track('clothing_want', { g: id, from: from || '' });
  request('/api/merch/interest', { method: 'POST', data: { productId: PRODUCT_PREFIX + id, sku: from || '' } }).catch(() => {});
  return true;
}

// 后台查得到就以后台为准：后台点过的都算；本机有、后台没有的，只留刚点的（10 分钟内），别的抹掉（多半是当时没记上，让人能再点一次）
// 🔁 2026-10-14 页面加载提速：商店 → 4 件 → 一件，三页各问一次、返回再问——同一次 60 秒内、之后没写过（点「我想要」是写）
//   就用上一次问到的（正在路上就等同一个），不再发。
let _syncAt = 0;
let _syncP = null;
function syncWanted() {
  if (_syncP && Date.now() - _syncAt < 60000 && _syncAt >= lastWriteAt()) return _syncP;
  _syncAt = Date.now();
  _syncP = _syncOnce();
  return _syncP;
}
function _syncOnce() {
  return request('/api/merch/interest').then((r) => {
    const items = (r && Array.isArray(r.items)) ? r.items : [];
    const local = _read();
    const next = {};
    items.forEach((it) => {
      const pid = String((it && it.product_id) || '');
      if (pid.indexOf(PRODUCT_PREFIX) === 0) {
        const t = new Date(it.created_at || 0).getTime();
        next[pid.slice(PRODUCT_PREFIX.length)] = t || Date.now();
      }
    });
    const now = Date.now();
    Object.keys(local).forEach((k) => { if (!next[k] && now - Number(local[k] || 0) < FRESH_MS) next[k] = local[k]; });
    _write(next);
    return next;
  }).catch(() => { _syncAt = 0; return _read(); }); // 没问到不留着：下一页照常再问
}

module.exports = { GARMENTS, WEARERS, SHOP_HERO, garment, mediaImg, wantedMap, isWanted, want, syncWanted, WANT_KEY, PRODUCT_PREFIX };
