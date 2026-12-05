//
//   · 正式版（CLOTHING_DEMO_ENABLED=false，能提审）：只有列表页 + 详情页，按钮是「我想要」，写「内测中」；
//   · 体验版（true）：下面这套演示——扫吊牌、穿上同款（演示）、衣橱。wear / closet 两页照旧 guard()。
// 🔴 演示这一套：
//   · 只在体验版里出现（utils/build-flags CLOTHING_DEMO_ENABLED，提审包必须是 false，提审手册检查表有一行）。
//   · 4 件衣服是 AI 画的样衣（不带任何牌子），不在售；16 张「穿上」的图是提前用定稿方法做好的（tools/clothing-headlock），
//     放在这个分包的 img/ 里，点「穿上同款（演示）」直接拿来给人看——不调后台、不出图、不花钱。
//   · 🔴 drafts/clothing-test-1011 那批（网上品牌商品照 + 用它们做的穿衣图）一张都不许进来。

const IMG = '/pkg-closet/img/';
// 〔2026-10-14〕4 件衣服的名字 / 主色挪到主包 utils/clothing.js（商店那块也要用，主包不能 require 分包）；这里只补分包里的图
const clothing = require('../utils/clothing');

const GARMENTS = clothing.GARMENTS.map((g) => Object.assign({}, g, { img: IMG + g.id + '.jpg' }));
// 正式版（CLOTHING_DEMO_ENABLED=false）也能进的页：衣服列表、衣服详情（只有「我想要」）；扫吊牌 / 穿上 / 衣橱只在演示版
function demoOn() {
  try { return !!require('../utils/build-flags').CLOTHING_DEMO_ENABLED; } catch (e) { return false; }
}

// 示例宠物（官方伙伴）：谁都能用它们看看效果
const SAMPLES = [
  { key: 'mimi', name: '咪咪' },
  { key: 'buding', name: '布丁' },
  { key: 'naitang', name: '奶糖' },
].map((p) => Object.assign(p, { img: IMG + p.key + '.jpg' }));

//   豆豆的 id 文档里没记、复制关系（provision.lookFrom）前端拿不到，所以这样认：同一个账号里有豆丁丁（按 id），
//   而且这一只的形象图和豆丁丁是同一张（复制形象就是同一张底图）→ 也是 'ddd'。别人账号里没有豆丁丁，永远认不上。
const OWN_KEYS = { pet_DEMO_ddd: 'ddd' };
function imgBase(u) { const s = String(u == null ? '' : u).trim(); const cut = s.search(/[?#]/); return cut < 0 ? s : s.slice(0, cut); }
// list＝这个人自己的全部宠物（wear 页从 /api/me 拿的那份）；不给就只按 id 认。
function keyForPet(p, list) {
  if (!p) return '';
  if (OWN_KEYS[p.id]) return OWN_KEYS[p.id];
  const img = imgBase(p.imageUrl || p.avatar);
  if (!img) return '';
  const src = (list || []).find((x) => x && OWN_KEYS[x.id] && imgBase(x.imageUrl || x.avatar) === img);
  return src ? OWN_KEYS[src.id] : '';
}

const CODES = {
  'MOODMOLD-DEMO-TAG-G1': 'g1',
  'MOODMOLD-DEMO-TAG-G2': 'g2',
  'MOODMOLD-DEMO-TAG-G3': 'g3',
  'MOODMOLD-DEMO-TAG-G4': 'g4',
};

function garment(id) { return GARMENTS.find((g) => g.id === id) || null; }
function wornImg(key, gid) { return IMG + key + '-' + gid + '.jpg'; }
function petImg(key) { return IMG + key + '.jpg'; }

// 扫吊牌：认出演示码就进那件；认不出说一句实话
function scanTag() {
  wx.scanCode({
    onlyFromCamera: false,
    scanType: ['qrCode'],
    success: (r) => {
      const code = String((r && r.result) || '').trim().toUpperCase();
      const gid = CODES[code];
      if (!gid) { wx.showToast({ title: '这不是演示吊牌上的码', icon: 'none' }); return; }
      wx.navigateTo({ url: '/pkg-closet/item/item?g=' + gid + '&from=scan' });
    },
  });
}

// 衣橱（演示版只存在这台手机里）：[{ id, key, name, g, at }]，同一只同一件只留一条
const CLOSET = 'mm_closet_demo';
function closetList() {
  try { const v = wx.getStorageSync(CLOSET); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
function closetPut(item) {
  const list = closetList().filter((x) => !(x.key === item.key && x.name === item.name && x.g === item.g));
  list.unshift(Object.assign({ at: Date.now() }, item));
  try { wx.setStorageSync(CLOSET, list.slice(0, 60)); } catch (e) {}
  return list;
}
function closetRemove(id) {
  const list = closetList().filter((x) => x.id !== id);
  try { wx.setStorageSync(CLOSET, list); } catch (e) {}
  return list;
}

// 没打开演示版（提审包）：演示才有的页（穿上 / 衣橱）从链接直接点进来也回商店。列表页、详情页不用它（正式版也能看）
function guard() {
  const on = demoOn();
  if (!on) wx.reLaunch({ url: '/pages/shop/shop' });
  return on;
}

function safeTop() {
  try {
    const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
    return i.statusBarHeight || 20;
  } catch (e) { return 20; }
}

function back() {
  wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/shop/shop' }) });
}

// 「穿在 TA 们身上」那 4 只（详情页用）：名字从 utils/clothing.js，图是分包里提前做好的那 16 张
function wearersFor(gid) { return clothing.WEARERS.map((w) => ({ key: w.key, name: w.name, img: wornImg(w.key, gid) })); }

module.exports = { GARMENTS, SAMPLES, CODES, garment, wornImg, petImg, keyForPet, scanTag, closetList, closetPut, closetRemove, guard, demoOn, wearersFor, safeTop, back };
