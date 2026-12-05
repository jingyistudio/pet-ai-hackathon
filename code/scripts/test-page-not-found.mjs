/**
 * 旧地址兜底（miniprogram/app.js 的 onPageNotFound · 2026-09-19 · M-OLDPATH）
 *
 * 跑法：node scripts/test-page-not-found.mjs     零依赖、不连库。
 *
 * 吃真文件：用 vm 沙盒跑小程序那份 app.js 和 utils/home-nav.js（根 package.json 是 ESM，直接 require 拿到的是空对象——
 *   见 PROJECT_STATUS「Node 当 ESM 读不到小程序 CJS 导出」），只把启动时装的分享 / 胶囊两个全局钩子换成空的。
 * 验：08-18 挪进分包的 8 个旧页 → 原样转到新地址、参数一个不动（token 里的 %xx 不被编两次）；
 *     认不出的 → 回自己家（有宝贝回宠物房，没有去首页）；转发失败也回自己家；参数（可能是交接 token）不进日志。
 */
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

function boot({ storage = {}, redirectFails = false } = {}) {
  const calls = [];
  const logs = [];
  const wx = {
    redirectTo(o) { calls.push(['redirectTo', o.url]); if (redirectFails && o.fail) o.fail({ errMsg: 'redirectTo:fail' }); },
    reLaunch(o) { calls.push(['reLaunch', o.url]); },
    switchTab(o) { calls.push(['switchTab', o.url]); }, // 10-19 起首页是底栏标签页：回自己家＝switchTab
    navigateBack(o) { calls.push(['navigateBack']); if (o && o.fail) o.fail({}); },
    getStorageSync(k) { return storage[k]; },
  };
  const spy = (...a) => logs.push(a.map(String).join(' '));
  const quietConsole = { log: spy, warn: spy, error: spy, info: spy };
  const loadCjs = (file) => {
    const mod = { exports: {} };
    // home-nav 回自己家走 utils/tab-nav（10-19）：给真的、同一个假 wx
    vm.runInNewContext(readFileSync(file, 'utf8'), { module: mod, exports: mod.exports, wx, console: quietConsole, getApp: () => ({ globalData: {} }), getCurrentPages: () => [],
      require: (p) => (/tab-nav$/.test(p) ? loadCjs(MP + '/utils/tab-nav.js') : {}) });
    return mod.exports;
  };
  const homeNav = loadCjs(MP + '/utils/home-nav.js');
  let app = null;
  const stubs = {
    './utils/share': { installGlobalShare() {} },
    './utils/capsule': { installGlobalCapsule() {} },
    './utils/home-nav': homeNav,
  };
  vm.runInNewContext(readFileSync(MP + '/app.js', 'utf8'), {
    App: (o) => { app = o; }, wx, console: quietConsole,
    require: (p) => { if (stubs[p]) return stubs[p]; throw new Error('app.js 在这条路上多 require 了 ' + p); },
  });
  return { app, calls, logs };
}

let t = boot();
check('app.js 注册了 onPageNotFound', !!t.app && typeof t.app.onPageNotFound === 'function');

const MOVED = {
  boarding: '/pkg-shop/boarding/boarding',
  product: '/pkg-shop/product/product',
  transfer: '/pkg-shop/transfer/transfer',
  'order-detail': '/pkg-shop/order-detail/order-detail',
  assistant: '/pkg-social/assistant/assistant',
  nearby: '/pkg-social/nearby/nearby',
  'post-new': '/pkg-social/post-new/post-new',
  social: '/pkg-social/social/social',
};
const app = JSON.parse(readFileSync(MP + '/app.json', 'utf8'));
const real = new Set();
for (const s of app.subPackages || []) for (const p of s.pages || []) real.add('/' + s.root + '/' + p);
for (const [name, to] of Object.entries(MOVED)) {
  t = boot();
  t.app.onPageNotFound({ path: `pages/${name}/${name}`, query: {}, isEntryPage: true });
  check(`旧 pages/${name} → ${to}`, t.calls.length === 1 && t.calls[0][0] === 'redirectTo' && t.calls[0][1] === to && real.has(to), JSON.stringify(t.calls));
}

t = boot();
t.app.onPageNotFound({ path: 'pages/transfer/transfer', query: { token: 'ab%2Bc%3D', from: 'share' } });
check('参数原样带上（token 里的 %xx 不被编两次）', t.calls[0] && t.calls[0][1] === '/pkg-shop/transfer/transfer?token=ab%2Bc%3D&from=share', JSON.stringify(t.calls));
check('  …token 不进日志', !t.logs.some((l) => /ab%2Bc|token/.test(l)), JSON.stringify(t.logs));

t = boot();
t.app.onPageNotFound({ path: '/pages/order-detail/order-detail', query: { no: 'MM20260914ABCDEF-B' } });
check('带开头斜杠的旧订单详情地址也认得（微信「查看详情」）', t.calls[0] && t.calls[0][1] === '/pkg-shop/order-detail/order-detail?no=MM20260914ABCDEF-B');

t = boot();
t.app.onPageNotFound({ path: 'pages/nope/nope', query: { a: '1' } });
check('认不出的页、本机没宝贝：回首页', t.calls.length === 1 && t.calls[0][0] === 'reLaunch' && t.calls[0][1] === '/pages/home/home', JSON.stringify(t.calls));
t = boot({ storage: { mm_pet_created: 1 } });
t.app.onPageNotFound({ path: 'pages/nope/nope', query: {} });
check('  …本机有宝贝：回宠物房（10-19 起首页是底栏标签页：switchTab）', t.calls[0] && t.calls[0][0] === 'switchTab' && t.calls[0][1] === '/pages/pet/pet', JSON.stringify(t.calls));
t = boot();
t.app.onPageNotFound({ path: 'pages/social/other', query: {} });
check('  …名字对不上（pages/social/other）不乱转', t.calls[0] && t.calls[0][0] === 'reLaunch');
t = boot();
t.app.onPageNotFound({});
check('  …什么都没给：不崩、回自己家', t.calls[0] && t.calls[0][0] === 'reLaunch');
t = boot({ redirectFails: true, storage: { mm_pet_id: 'p1' } });
t.app.onPageNotFound({ path: 'pages/boarding/boarding', query: { from: 'share' } });
check('转发失败（比如页面栈满）：回自己家兜底（switchTab 到首页）', t.calls.length === 2 && t.calls[1][0] === 'switchTab' && t.calls[1][1] === '/pages/pet/pet', JSON.stringify(t.calls));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
