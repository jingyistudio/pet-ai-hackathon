/**
 * 衣服试穿「演示版」（pkg-closet · 2026-10-12）—— 吃真文件的单测
 *
 * 跑法：node scripts/test-clothing-demo.mjs
 *
 *   D1 写死的开关 CLOTHING_DEMO_ENABLED 在 build-flags 里；商店那块只在它为 true 时出现；开关关着时分包四页直接回商店
 *   D2 分包 pkg-closet 注册了四页、文件齐；demo.js 引用的 24 张图都在分包里；主包 assets 里没有这些图
 *   D3 🔴 小程序里没有任何地方引用 clothing-test-1011（网上品牌商品照那批）
 *   D4 页面标「演示」、按钮写「穿上同款（演示）」；4 个演示码和桌面二维码同一套文字
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

function loadClothing() {
  const box = { module: { exports: {} }, console, Date, JSON, Object, Array, String, Number, Promise,
    wx: { getStorageSync: () => ({}), setStorageSync: () => {} } };
  box.exports = box.module.exports;
  box.require = (p) => {
    if (/request$/.test(p)) return { request: () => Promise.resolve({}) };
    if (/track$/.test(p)) return { track: () => {} };
    throw new Error('测试没给这个依赖：' + p);
  };
  vm.runInContext(readFileSync(MP + '/utils/clothing.js', 'utf8'), vm.createContext(box), { filename: 'clothing.js' });
  return box.module.exports;
}

function loadDemo(flag) {
  const nav = { reLaunch: [] };
  const box = {
    module: { exports: {} }, console, Date, JSON, Object, Array, String, Number, setTimeout,
    wx: { reLaunch: (o) => nav.reLaunch.push(o.url), getStorageSync: () => [], setStorageSync: () => {}, getWindowInfo: () => ({ statusBarHeight: 47 }) },
  };
  box.exports = box.module.exports;
  box.require = (p) => {
    if (/build-flags$/.test(p)) return { CLOTHING_DEMO_ENABLED: flag };
    if (/utils\/clothing$/.test(p)) return loadClothing(); // 2026-10-14：4 件衣服的名字 / 主色挪到主包 utils/clothing.js（吃真文件）
    throw new Error('测试没给这个依赖：' + p);
  };
  vm.runInContext(readFileSync(MP + '/pkg-closet/demo.js', 'utf8'), vm.createContext(box), { filename: 'demo.js' });
  return { demo: box.module.exports, nav };
}

// D1
const flags = readFileSync(MP + '/utils/build-flags.js', 'utf8');
check('D1 build-flags 里有写死的 CLOTHING_DEMO_ENABLED（true / false 常量）', /^exports\.CLOTHING_DEMO_ENABLED = (true|false);$/m.test(flags));
const shopWxml = readFileSync(MP + '/pages/shop/shop.wxml', 'utf8');
const shopJs = readFileSync(MP + '/pages/shop/shop.js', 'utf8');
// 2026-10-14：那块正式版也有了（「上线中 · 我想要」，见 test-profile-clothing-1014.mjs）；跟开关走的是「演示」标和扫吊牌那颗
check('D1 商店那一行：「演示」标和扫吊牌只在开关开着时出现', /wx:if="\{\{clothDemo\}\}" class="sh-clr-demo">演示/.test(shopWxml) && /wx:if="\{\{clothDemo\}\}" class="sh-clr-btn" catchtap="onClothScan"/.test(shopWxml) && /clothDemo: CLOTHING_DEMO_ENABLED/.test(shopJs));
const off = loadDemo(false);
check('D1 开关关着：分包页 guard() 回商店', off.demo.guard() === false && off.nav.reLaunch[0] === '/pages/shop/shop');
const on = loadDemo(true);
check('D1 开关开着：guard() 放行、不跳', on.demo.guard() === true && on.nav.reLaunch.length === 0);

// D2
const app = JSON.parse(readFileSync(MP + '/app.json', 'utf8'));
const sp = (app.subpackages || app.subPackages || []).find((x) => x.root === 'pkg-closet');
check('D2 分包 pkg-closet 注册了四页', sp && JSON.stringify(sp.pages) === JSON.stringify(['list/list', 'item/item', 'wear/wear', 'closet/closet']));
const missingPage = (sp ? sp.pages : []).flatMap((pg) => ['js', 'json', 'wxml', 'wxss'].map((ext) => `${MP}/pkg-closet/${pg}.${ext}`)).filter((f) => !existsSync(f));
check('D2 四页 js / json / wxml / wxss 都在', missingPage.length === 0, missingPage.join(','));
const d = on.demo;
const imgs = [...d.GARMENTS.map((g) => g.img), ...d.SAMPLES.map((s) => s.img), d.petImg('ddd')];
for (const key of ['ddd', 'mimi', 'buding', 'naitang']) for (const g of d.GARMENTS) imgs.push(d.wornImg(key, g.id));
const missImg = imgs.filter((p) => !p.startsWith('/pkg-closet/img/') || !existsSync(MP + p));
check('D2 demo.js 引用的 24 张图都在分包 img/ 里', imgs.length === 24 && missImg.length === 0, missImg.join(','));
const imgBytes = readdirSync(MP + '/pkg-closet/img').reduce((a, f) => a + statSync(MP + '/pkg-closet/img/' + f).size, 0);
check('D2 分包图片总共不到 1MB（分包上限 2MB）', imgBytes < 1024 * 1024, Math.round(imgBytes / 1024) + 'KB');

// D3
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = dir + '/' + f;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|wxml|wxss|json)$/.test(f)) out.push(p);
  }
  return out;
}
const refs = walk(MP).filter((f) => /clothing-test-1011|garment-[A-C]-/.test(readFileSync(f, 'utf8')) && !/pkg-closet\/demo\.js$/.test(f));
check('D3 小程序里没有任何文件引用 clothing-test-1011 那批图', refs.length === 0, refs.join(','));

// D4
const wearWxml = readFileSync(MP + '/pkg-closet/wear/wear.wxml', 'utf8');
const itemWxml = readFileSync(MP + '/pkg-closet/item/item.wxml', 'utf8');
const pagesDemo = ['list', 'item', 'wear', 'closet'].every((pg) => /class="cd-demo">演示</.test(readFileSync(`${MP}/pkg-closet/${pg}/${pg}.wxml`, 'utf8')));
check('D4 四页顶栏都标「演示」', pagesDemo);
check('D4 按钮写「穿上同款（演示）」（详情页 + 选宠物页）', /穿上同款（演示）/.test(itemWxml) && /穿上同款（演示）/.test(wearWxml));
check('D4 4 个演示码是 MOODMOLD-DEMO-TAG-G1..G4（和桌面二维码同一套）', JSON.stringify(Object.keys(d.CODES)) === JSON.stringify(['G1', 'G2', 'G3', 'G4'].map((x) => 'MOODMOLD-DEMO-TAG-' + x)));
check('D4 商店那一行也标「演示」', /sh-clr-demo">演示</.test(shopWxml));

// D5
check('D5 豆丁丁（按 id）认得出', d.keyForPet({ id: 'pet_DEMO_ddd', name: 'x', species: 'dog' }) === 'ddd');
// 排 bug 6-11（10-13）：不再按名字认——同一账号里有豆丁丁、形象图是同一张才认（复制形象就是同一张底图）
{
  const mine = [{ id: 'pet_DEMO_ddd', name: '豆丁丁', imageUrl: 'https://cos/ddd.png?sign=1' }, { id: 'pet_copy', name: '豆豆', species: 'dog', imageUrl: 'https://cos/ddd.png?sign=2' }];
  check('D5 豆豆（复制来的）：同一账号有豆丁丁、同一张图 → 认得出', d.keyForPet(mine[1], mine) === 'ddd');
  check('D5 🔁 6-11 别人家也叫豆豆的狗：认不出（以前按名字会被当成她家那只）', d.keyForPet({ id: 'pet_x', name: '豆豆', species: 'dog', imageUrl: 'https://cos/other.png' }, [{ id: 'pet_x', name: '豆豆', imageUrl: 'https://cos/other.png' }]) === '' && d.keyForPet({ id: 'pet_y', name: '豆丁丁', species: 'dog' }) === '');
}
check('D5 别的宠物不认（演示版只给这几只做好了）', d.keyForPet({ id: 'p9', name: '团子', species: 'cat' }) === '' && d.keyForPet({ id: 'p8', name: '豆豆', species: 'cat' }) === '');

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
