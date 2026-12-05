/**
 * 底部「日常」页（pages/daily）—— 吃真文件的单测
 *
 * 跑法：node scripts/test-daily-front.mjs
 *
 *   那一排 display:flex + overflow:hidden、头像都是 flex:none——宠物一多整排超出屏幕，最右边的「写一条」被裁掉，
 *   等于没有发日常的入口。截图只有两只，所以没露出来。现在守住：
 *   ① 「＋ 写一条」不管几只都在标题行（只要有宠物）；头像那一排里没有它
 *   ② 头像那一排是能横着滑的 scroll-view，不是 overflow:hidden 硬裁
 *   ③ 5 只宠物时：multi=true、noPet=false（标题行那颗按钮会出现）、5 只都在头像排里
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

const wxml = readFileSync(MP + '/pages/daily/daily.wxml', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const wxss = readFileSync(MP + '/pages/daily/daily.wxss', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// ① 标题行里有「写一条」，条件只看有没有宠物
const top = (wxml.match(/<view class="dl-top"[\s\S]*?<\/view>\s*<\/view>/) || [''])[0];
// 2026-10-14：那颗多了一个 is-wait（宠物名单还没回来先浅一点），class 按「dl-write 开头」认
check('① 标题行里有「＋ 写一条」，只要有宠物就出现（不再看几只）', /wx:if="\{\{!noPet\}\}" class="dl-write[ "][^>]*catchtap="onWrite"/.test(top), top.replace(/\s+/g, ' ').slice(0, 160));
const chipsBlock = (wxml.match(/<scroll-view[^>]*class="dl-chips-sv"[\s\S]*?<\/scroll-view>/) || [''])[0];
check('① 头像那一排里没有「写一条」', chipsBlock && !/onWrite|dl-write/.test(chipsBlock));
check('① 整页只有一颗「写一条」按钮（标题行那颗；空态那行字另算）', (wxml.match(/class="dl-write[ "]/g) || []).length === 1);

// ② 头像排能横着滑、不硬裁
check('② 头像那一排是 scroll-view scroll-x', /<scroll-view wx:if="\{\{multi\}\}" scroll-x class="dl-chips-sv"/.test(wxml));
const chipsCss = (wxss.match(/\.dl-chips\s*\{[^}]*\}/) || [''])[0];
check('② .dl-chips 不再 overflow:hidden，是 inline-flex（宽度跟内容走）', !/overflow\s*:\s*hidden/.test(chipsCss) && /inline-flex/.test(chipsCss), chipsCss);
check('② scroll-view 里 white-space: nowrap', /\.dl-chips-sv\s*\{[^}]*white-space:\s*nowrap/.test(wxss));

// ③ 真跑 daily.js：5 只宠物
let cfg = null;
const pets = ['豆豆', '豆丁丁', '咪咪', '布丁', '奶糖'].map((n, i) => ({ id: 'p' + i, name: n, imageUrl: 'https://x/' + i + '.png' }));
const api = {
  getMe: () => Promise.resolve({ pets }),
  myCoRaisedPets: () => Promise.resolve([]),
  familyForPet: () => Promise.resolve(null),
  getPetPosts: () => Promise.resolve({ items: [], pinned: [], nextBefore: null }),
  getPetLogs: () => Promise.resolve({ logs: [], hasMore: false }),
  likePost: () => Promise.resolve({}),
};
const box = {
  module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, Set, Map, encodeURIComponent, setTimeout, clearTimeout,
  Page: (c) => { cfg = c; },
  getApp: () => ({ globalData: {} }),
  wx: { getWindowInfo: () => ({ statusBarHeight: 47, windowWidth: 375 }), navigateTo: () => {}, showToast: () => {}, stopPullDownRefresh: () => {}, vibrateShort: () => {}, getStorageSync: () => '', setStorageSync: () => {} },
};
box.exports = box.module.exports;
box.require = (p) => {
  if (/utils\/api$/.test(p)) return api;
  if (/utils\/track$/.test(p)) return { track: () => {} };
  // 10-19 日常成了底栏标签页：onShow 亮自己那一格 + 取意图（tab-nav 的细节在 test-tab-switch-1019 F），这里给空壳
  if (/utils\/tab-nav$/.test(p)) return { syncTabBar: () => {}, takeIntent: () => null, goTab: () => {} };
  throw new Error('测试没给这个依赖：' + p);
};
vm.runInContext(readFileSync(MP + '/pages/daily/daily.js', 'utf8'), vm.createContext(box), { filename: 'daily.js' });
const page = Object.assign({}, cfg);
page.data = JSON.parse(JSON.stringify(cfg.data));
page.setData = function (o) { Object.keys(o).forEach((k) => { this.data[k] = o[k]; }); };
page.onLoad({});
await new Promise((r) => setTimeout(r, 50));
check('③ 5 只宠物：multi=true、noPet=false（标题行那颗「写一条」会出现）', page.data.multi === true && page.data.noPet === false);
check('③ 5 只都在头像那一排里（能滑到）', Array.isArray(page.data.pets) && page.data.pets.length === 5, String(page.data.pets && page.data.pets.length));

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
