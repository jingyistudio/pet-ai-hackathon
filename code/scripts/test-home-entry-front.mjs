/**
 * 首页当所有人的入口 + 自动进主页那一下 —— 吃真文件的单测（vm 沙盒跑 miniprogram/pages/home/home.js）
 *
 * 跑法：node scripts/test-home-entry-front.mjs
 *
 *   （冷启动被 reLaunch 弹进宠物房、宠物房没有回首页的入口、底栏「首页」对有宠物的人也是去宠物房、
 *
 *   ① 有宝贝冷启动：先停在首页，文案是「{名字} 在等你」，2.4 秒后才自动进主页
 *   ③ 底栏「首页」/ 从宠物房过来（mm_from_pet_nav 8 秒内）→ 一开始就不排自动跳（防来回闪）
 *   ④ 带来路参数的（?from=share 等分享 / 扫码）→ 永远不跳，文案还是给"被分享来的人"看的那版
 *   ⑤ 没宝贝的人：文案、按钮照旧，也不会被自动带走
 *   ⑥ 到期那一行只说【几件】，不说是哪一件（首页会被转发，分享卡封面是当前屏幕截图）
 *   ⑦ 大按钮按有没有宝贝走不同的地方——字和去向用同一个条件（2026-09-19 USER-1）：
 *      只有【有宝贝 且 query 完全为空】才是「进X的主页」并进宠物房；带任何参数（from=share / back=nopet …）
 *      一律按没宝贝那一版：通用文案、去创建页，底部那条也对齐
 *   ⑨ 底栏房子（跑真的 components/tabbar/tabbar.js + utils/home-nav.js）：2026-09-19 改回 1.2.2 的规矩——
 *      有宝贝 → reLaunch 宠物房、不写标记；没宝贝 → navigateTo 首页、写下"我是特意来的"标记
 *   ⑩ 入场券（首页 F ⑩ · 2026-10-12）：开关开着、手里没牌（本机记过 mm_can_create_pet=0）→ 换成提到身份牌的字、
 *      顶上小胶囊「一块牌，一个家」、按钮去说明页；开关关着 / 没记过 / 一小时内扫到过空白牌 → 照旧的字、照旧去建档页
 *      （utils/entry-gate.js 跑真文件）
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

// 小程序的 CommonJS 文件用 vm 跑（根 package.json 是 ESM，require 拿不到导出——见 memory node-esm-cannot-require-mp-cjs）
function loadPage(rel, { storage = {}, requireMap = {} } = {}) {
  let cfg = null;
  const timers = [];
  const nav = { reLaunch: [], switchTab: [], navigateTo: [], toast: [] };
  const box = {
    module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise,
    encodeURIComponent, isNaN,
    Page: (c) => { cfg = c; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms, id: timers.length + 1 }); return timers.length; },
    clearTimeout: (id) => { const t = timers[id - 1]; if (t) t.cleared = true; },
    wx: {
      getStorageSync: (k) => (k in storage ? storage[k] : ''),
      setStorageSync: (k, v) => { storage[k] = v; },
      removeStorageSync: (k) => { delete storage[k]; },
      getWindowInfo: () => ({ statusBarHeight: 47, windowWidth: 390 }),
      getMenuButtonBoundingClientRect: () => ({ top: 51, height: 32, left: 278 }),
      showToast: (o) => nav.toast.push(o),
      showLoading: () => {}, hideLoading: () => {}, // 2026-10-14：冷启动没记号时点主按钮先等服务器回话
      reLaunch: (o) => nav.reLaunch.push(o.url),
      switchTab: (o) => nav.switchTab.push(o.url), // 10-19 起「我的」等是底栏标签页
      navigateTo: (o) => nav.navigateTo.push(o.url),
    },
  };
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    // 10-19 底栏标签：去「我的」等走 utils/tab-nav，没另给就给真的（同一个假 wx）
    if (!key && /utils\/tab-nav$/.test(p)) {
      const b2 = { module: { exports: {} }, wx: box.wx, Date, Object, String, getApp: () => ({ globalData: {} }), getCurrentPages: () => [], require: () => ({ setActivePetId() {} }) };
      b2.exports = b2.module.exports;
      vm.runInContext(readFileSync(MP + '/utils/tab-nav.js', 'utf8'), vm.createContext(b2), { filename: 'tab-nav.js' });
      return b2.module.exports;
    }
    if (!key) throw new Error('测试没给这个依赖：' + p);
    return requireMap[key];
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return { cfg, timers, nav, storage };
}

function makePage(cfg) {
  const page = Object.assign({}, cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data));
  page.setData = function (o) { Object.keys(o).forEach((k) => { this.data[k] = o[k]; }); };
  return page;
}

// 跑一次 onLoad，返回页面实例 + 沙盒里的 timers/nav
// utils/entry-gate.js 用真文件：跟页面共用同一份本机存储
function loadGate(storage) {
  const box = { module: { exports: {} }, Date, String, wx: { getStorageSync: (k) => (k in storage ? storage[k] : ''), setStorageSync: (k, v) => { storage[k] = v; } } };
  box.exports = box.module.exports;
  vm.runInContext(readFileSync(MP + '/utils/entry-gate.js', 'utf8'), vm.createContext(box), { filename: 'entry-gate.js' });
  return box.module.exports;
}

function open(query, { pet = null, hasPet = false, petId = '', fromNav = 0, due = 0, gate = null } = {}) {
  const storage = Object.assign({}, gate || {});
  if (hasPet) { storage.mm_pet_created = 1; storage.mm_pet_id = petId || 'p-1'; }
  if (fromNav) storage.mm_from_pet_nav = fromNav;
  const env = loadPage('/pages/home/home.js', {
    storage,
    requireMap: {
      'utils/config': { hasVideo: true },
      'utils/track': { track: () => {} },
      'utils/store': { getMyPet: () => pet },
      'utils/assistant-hook': { dueCount: () => due },
      'utils/entry-gate': loadGate(storage),
      // 排 bug 5-15（10-13）：落地页多了「你一起照顾的 TA」，跟家人界面总开关走；这份测试不管家人，关着＝不多发请求
      'utils/build-flags': { FAMILY_UI_ENABLED: false },
      'utils/single-page': { blockIfSinglePage: () => false, isSinglePage: () => false }, // 排 bug 2-11：朋友圈单页模式（这份测试不是那种场景）
      // 2026-10-14：冷启动、本机没记号时首页会问一次服务器（有宝贝就把按钮换成「进 X 的主页」）。这份测试里服务器一律说「一只都没有」
      'utils/api': { getMeCached: () => Promise.resolve({ pets: [] }) },
    },
  });
  const page = makePage(env.cfg);
  page.onLoad(query);
  return { page, ...env };
}
// 把还没被 clearTimeout 掉的某个延时直接执行（模拟"时间到了"）
function fire(timers, ms) {
  const t = timers.find((x) => x.ms === ms && !x.cleared && !x.done);
  if (!t) return false;
  t.done = true; t.fn();
  return true;
}

const MINE = { id: 'p-1', name: '图图', avatar: 'https://x/avatar.png' };

console.log('── ① 有宝贝冷启动 ──');
{
  const { page, timers, nav } = open({}, { pet: MINE, hasPet: true, due: 2 });
  check('onLoad 里一下都没跳（先让人看见首页）', nav.reLaunch.length === 0, nav.reLaunch.join(','));
  check('标题跟没宝贝的人一模一样（首页只有一版）', page.data.title === '给你家宝贝' && page.data.titleB === '做一张主页',
    page.data.title + '|' + page.data.titleB);
  check('大按钮是「进图图的主页」', page.data.ctaText === '进图图的主页', page.data.ctaText);
  check('次按钮也不换（统一）', page.data.tryDemoText === '先翻翻别人家那一张', page.data.tryDemoText);
  check('底部那条变成「再做一只」', page.data.footCreate === '再做一只', page.data.footCreate);
  check('首页不放个人头像（这一页要被转发出去）', page.data.petAvatar === undefined);
  check('那句提示明说了「点一下就留在这页」', /点一下就留在这页/.test(page.data.autoGoTip), page.data.autoGoTip);
  check('2.4 秒后才自动进主页', fire(timers, 2400) && nav.reLaunch[0] === '/pages/pet/pet', nav.reLaunch.join(','));
}

console.log('\n── ② 碰一下就停得住（她要发小程序卡片）──');
{
  const { page, timers, nav } = open({}, { pet: MINE, hasPet: true });
  page.onAnyTouch();
  check('提示当场消失', page.data.autoGoTip === '', page.data.autoGoTip);
  check('时间到了也不跳', !fire(timers, 2400) && nav.reLaunch.length === 0, nav.reLaunch.join(','));
  check('没有呼吸这个状态了', page.data.breathe === undefined);
  // 再补一刀：就算那个定时器没被 clear（并发/老机型），__stay 也拦得住
  const { page: p2, timers: t2, nav: n2 } = open({}, { pet: MINE, hasPet: true });
  const timer = t2.find((x) => x.ms === 2400);
  p2.__stay = true;
  timer.fn();
  check('双保险：__stay 为真时，定时器真的被触发也不跳', n2.reLaunch.length === 0, n2.reLaunch.join(','));
}

console.log('\n── ③ 特意来的不跳（防来回闪）──');
{
  const { timers, nav } = open({}, { pet: MINE, hasPet: true, fromNav: Date.now() });
  check('底栏「首页」刚过来 → 根本没排自动跳', !timers.some((x) => x.ms === 2400), timers.map((x) => x.ms).join(','));
  check('  也没跳', nav.reLaunch.length === 0);
  const old = open({}, { pet: MINE, hasPet: true, fromNav: Date.now() - 20000 });
  check('标记过期（20 秒前）→ 照常自动跳', old.timers.some((x) => x.ms === 2400));
}

console.log('\n── ④ 带来路参数的永远不跳 ──');
{
  // 🔴 back=offline 是最要命的那个：宠物房没连上把人送回首页，这时自动送回去就是死循环。
  for (const q of [{ from: 'share' }, { from: 'visitor' }, { from: 'quiz' }, { from: 'care' },
    { scene: '1007' }, { back: 'offline' }, { back: 'nopet' }]) {
    const { timers } = open(q, { pet: MINE, hasPet: true });
    check(`  ${JSON.stringify(q)} → 不排自动跳`, !timers.some((x) => x.ms === 2400));
  }
  const { page } = open({ from: 'share' }, { pet: MINE, hasPet: true });
  check('分享来的人看到的还是「朋友家的宝贝 / 就是这样做出来的」',
    page.data.title === '朋友家的宝贝' && page.data.titleB === '就是这样做出来的', page.data.title);
}

console.log('\n── ⑤ 没宝贝的人 ──');
{
  const { page, timers, nav } = open({}, {});
  check('文案照旧', page.data.title === '给你家宝贝' && page.data.titleB === '做一张主页', page.data.title);
  check('不排自动跳、也没跳', !timers.some((x) => x.ms === 2400) && nav.reLaunch.length === 0);
  check('底部那条还是「已有主页 · 去我的页面」', page.data.footCreate === '已有主页 · 去我的页面', page.data.footCreate);
  check('没有到期那一行', !page.data.dueN);
}

console.log('\n── ⑥ 到期只说几件 ──');
{
  const { page } = open({}, { pet: MINE, hasPet: true, due: 3 });
  check('首页不再算、也不显示到期件数（挪走了，首页保持统一）', page.data.dueN === undefined, String(page.data.dueN));
  const wxml = readFileSync(MP + '/pages/home/home.wxml', 'utf8');
  check('模板里没有到期那一行了', !wxml.includes('dueN') && !wxml.includes('copy-due')
    && !/dueName|dueTag|soonestDue/.test(wxml));
  const wxss = readFileSync(MP + '/pages/home/home.wxss', 'utf8');
  const homeJs = readFileSync(MP + '/pages/home/home.js', 'utf8');
  check('循环动效已彻底删干净（js / wxml / wxss 三处都不留）',
    !wxml.includes('breathe') && !wxss.includes('breathe') && !homeJs.includes('breathe'));
  check('入场只有一次上浮、不循环（没有 animation 循环声明）', /\.cta-generate\.is-rise \{ transform: translateY\(6px\); opacity: 0; \}/.test(wxss) && !/animation:\s*mm-cta/.test(wxss));
  check('按下去有实感（缩一点 + 影收紧）', /\.cta-generate:active \{[\s\S]*?scale\(\.975\)/.test(wxss));
  check('开了「减弱动态效果」就不动', /@media \(prefers-reduced-motion: reduce\)[\s\S]*?transition: none/.test(wxss));
  check('次按钮有描边、不再是白底无框', /\.cta-try-demo \{[\s\S]*?border: 1px solid rgba\(110,90,174/.test(wxss));
  const hook = readFileSync(MP + '/utils/assistant-hook.js', 'utf8');
  check('dueCount 真的只返回个数（函数体里没有 name/tag）',
    /function dueCount[\s\S]*?\n\}/.exec(hook)[0].indexOf('name') === -1);
}

console.log('\n── ⑦ 按钮去哪儿（字和去向必须对得上）──');
{
  const withPet = open({}, { pet: MINE, hasPet: true });
  withPet.page.onCreatePet();
  check('有宝贝、真·冷启动：大按钮「进图图的主页」→ 宠物房', withPet.page.data.ctaText === '进图图的主页'
    && withPet.nav.reLaunch.includes('/pages/pet/pet'), withPet.nav.reLaunch.join(','));
  withPet.page.onFootMain();
  check('有宝贝：底部「再做一只」→ 创建页', withPet.nav.navigateTo.includes('/pages/create/create'));
  withPet.page.onDueTap();
  check('到期那一行 → 健康页的「要按时做的」',
    withPet.nav.navigateTo.some((u) => u.startsWith('/pages/petdata/petdata?view=hdue')), withPet.nav.navigateTo.join(','));
  const noPet = open({}, {});
  noPet.page.onCreatePet();
  await new Promise((r) => setImmediate(r)); // 本机没记号：先等服务器回话（这份测试里它说一只都没有）
  check('没宝贝（服务器也说没有）：大按钮 → 创建页', noPet.nav.navigateTo.includes('/pages/create/create'));
  noPet.page.onFootMain();
  check('没宝贝：底部「已有主页 · 去我的页面」→ 宠物房', noPet.nav.reLaunch.includes('/pages/pet/pet'), noPet.nav.reLaunch.join(','));

  // 🔴 2026-09-19（USER-1 · nav-7）：原来换字看 hasPet && !from、点按钮只看 hasPet——
  //    有宝贝的人从朋友的卡片进来，按钮写「我也来做一张」，点下去却进了自家主页。
  const share = open({ from: 'share' }, { pet: MINE, hasPet: true });
  check('有宝贝 + from=share：按钮还是「我也来做一张」', share.page.data.ctaText === '我也来做一张', share.page.data.ctaText);
  share.page.onCreatePet();
  check('  点下去 → 创建页，不进自家主页', share.nav.navigateTo.includes('/pages/create/create') && share.nav.reLaunch.length === 0,
    share.nav.reLaunch.join(',') + '|' + share.nav.navigateTo.join(','));
  check('  底部那条是「已有主页 · 去我的页面」', share.page.data.footCreate === '已有主页 · 去我的页面', share.page.data.footCreate);
  share.page.onFootMain();
  check('  点底部那条 → 宠物房', share.nav.reLaunch.includes('/pages/pet/pet'), share.nav.reLaunch.join(','));

  for (const q of [{ from: 'visitor' }, { from: 'persona' }, { from: 'care' }, { from: 'timeline' }, { scene: '1007' }]) {
    const x = open(q, { pet: MINE, hasPet: true });
    x.page.onCreatePet();
    check(`  有宝贝 + ${JSON.stringify(q)}：按钮不写「进…的主页」、点了去创建页`,
      !/^进/.test(x.page.data.ctaText) && x.nav.navigateTo.includes('/pages/create/create') && x.nav.reLaunch.length === 0,
      x.page.data.ctaText + '|' + x.nav.reLaunch.join(','));
  }

  // 🔴 宝贝在服务器上已经没了、本机还留着旧编号：宠物房带 back=nopet 送回来。
  //    原来按钮写「进TA的主页」，点了又弹回来，原地打转。
  const nopet = open({ back: 'nopet' }, { hasPet: true, petId: 'p-gone' });
  check('back=nopet（本机残留旧编号）：按钮是通用的「做一张我家宝贝的 →」',
    nopet.page.data.ctaText === '做一张我家宝贝的 →', nopet.page.data.ctaText);
  nopet.page.onCreatePet();
  check('  点下去 → 创建页，不再弹回宠物房', nopet.nav.navigateTo.includes('/pages/create/create') && nopet.nav.reLaunch.length === 0,
    nopet.nav.reLaunch.join(','));
  check('  底部那条不写「再做一只」', nopet.page.data.footCreate === '已有主页 · 去我的页面', nopet.page.data.footCreate);
  check('  那句「还没有主页」照说', nopet.nav.toast.some((t) => /还没有主页/.test(t.title)));
  const offline = open({ back: 'offline' }, { pet: MINE, hasPet: true });
  offline.page.onCreatePet();
  check('back=offline：点大按钮也去创建页（不会刚被送回来又被送回去）',
    offline.nav.navigateTo.includes('/pages/create/create') && offline.nav.reLaunch.length === 0);
}

console.log('\n── ⑨ 底栏房子（跑真的 tabbar.js + home-nav.js）──');
{
  // 跑真文件：tabbar 的 require('../../utils/home-nav') 给它真的 home-nav（同一个假 wx），别的依赖给空壳。
  function tabbarWith(storage, active = 'shop') {
    const nav = { reLaunch: [], switchTab: [], navigateTo: [], navigateBack: 0 };
    const wx = {
      getStorageSync: (k) => (k in storage ? storage[k] : ''),
      setStorageSync: (k, v) => { storage[k] = v; },
      vibrateShort: () => {}, nextTick: (fn) => fn(),
      reLaunch: (o) => nav.reLaunch.push(o.url),
      switchTab: (o) => nav.switchTab.push(o.url), // 10-19 起首页是底栏标签页
      navigateTo: (o) => nav.navigateTo.push(o.url),
      navigateBack: (o) => { nav.navigateBack++; if (o && o.fail) o.fail({ errMsg: 'navigateBack:fail cannot navigate back at first page.' }); },
    };
    const run = (rel, extra, reqMap) => {
      const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, wx }, extra);
      box.exports = box.module.exports;
      box.require = (p) => {
        const key = Object.keys(reqMap).find((k) => p.endsWith(k));
        if (!key) throw new Error('测试没给这个依赖：' + p);
        return reqMap[key];
      };
      vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
      return box.module.exports;
    };
    // 10-19 底栏标签：tabbar / home-nav 去首页走 utils/tab-nav（switchTab），给真的
    const tabNav = run('/utils/tab-nav.js', { getApp: () => ({ globalData: {} }), getCurrentPages: () => [] }, { '/store': { setActivePetId() {} } });
    const homeNav = run('/utils/home-nav.js', {}, { '/tab-nav': tabNav });
    let cfg = null;
    run('/components/tabbar/tabbar.js', {
      Component: (c) => { cfg = c; }, setTimeout: () => 0, clearTimeout: () => {}, getApp: () => ({ globalData: {} }),
    }, { 'utils/api': {}, 'utils/build-flags': { SOCIAL_UI_ENABLED: false }, 'utils/home-nav': homeNav, 'utils/tab-nav': tabNav });
    const inst = Object.assign({ data: Object.assign({}, cfg.data, { active }), setData(o) { Object.assign(this.data, o); } }, cfg.methods);
    const tap = (tab) => inst.onTab({ currentTarget: { dataset: { tab } } });
    return { inst, nav, storage, tap, homeNav };
  }

  for (const [label, st] of [['mm_pet_created=1', { mm_pet_created: 1 }], ['只剩 mm_pet_id', { mm_pet_id: 'p-1' }]]) {
    const t = tabbarWith(Object.assign({}, st));
    t.tap('home');
    check(`有宝贝（${label}）从周边点房子 → switchTab 宠物房（10-19 起底栏是原生标签，不再整页重开）`, t.nav.switchTab.length === 1 && t.nav.switchTab[0] === '/pages/pet/pet' && t.nav.reLaunch.length === 0,
      t.nav.switchTab.join(','));
    check('  不走 navigateTo 首页、也不写「我是特意来的」标记', t.nav.navigateTo.length === 0 && !('mm_from_pet_nav' in t.storage),
      t.nav.navigateTo.join(','));
  }
  const none = tabbarWith({});
  none.tap('home');
  check('没宝贝点房子 → navigateTo 首页', none.nav.navigateTo[0] === '/pages/home/home' && none.nav.reLaunch.length === 0,
    none.nav.navigateTo.join(','));
  check('  并写下「我是特意来的」标记', typeof none.storage.mm_from_pet_nav === 'number' && Date.now() - none.storage.mm_from_pet_nav < 1000);
  const onPet = tabbarWith({ mm_pet_created: 1 }, 'home');
  onPet.tap('home');
  check('在宠物房（房子亮着）再点房子 → 不动', onPet.nav.reLaunch.length === 0 && onPet.nav.switchTab.length === 0 && onPet.nav.navigateTo.length === 0);
  const tabSrc = readFileSync(MP + '/components/tabbar/tabbar.js', 'utf8');
  check('tabbar 不再自己留一份 hasLocalPetHint（全站共用 utils/home-nav.js）',
    !/function hasLocalPetHint/.test(tabSrc) && /require\('\.\.\/\.\.\/utils\/home-nav'\)/.test(tabSrc));

  // home-nav 本身：‹ 在最底层时回自己家
  const a = tabbarWith({ mm_pet_created: 1 });
  a.homeNav.backOrHome();
  check('home-nav.backOrHome：有宝贝、返回失败 → 宠物房（switchTab）', a.nav.navigateBack === 1 && a.nav.switchTab[0] === '/pages/pet/pet', a.nav.switchTab.join(','));
  const b = tabbarWith({});
  b.homeNav.backOrHome();
  check('home-nav.backOrHome：没宝贝、返回失败 → 首页', b.nav.reLaunch[0] === '/pages/home/home', b.nav.reLaunch.join(','));
}

console.log('\n── ⑩ 入场券：字跟着开关走 ──');
{
  const on = open({}, { gate: { mm_can_create_pet: 0 } });
  check('开着、没牌、直接打开：「挂一块身份牌 / 给 TA 做一张主页」，副标不动',
    on.page.data.ticket === true && on.page.data.title === '挂一块身份牌' && on.page.data.titleB === '给 TA 做一张主页' && /疫苗、驱虫/.test(on.page.data.sub), JSON.stringify([on.page.data.title, on.page.data.titleB]));
  on.page.onCreatePet();
  await new Promise((r) => setImmediate(r)); // 冷启动本机没记号：先等服务器回话（2026-10-14）
  check('按钮「用身份牌建档 →」，点了去说明页', on.page.data.ctaText === '用身份牌建档 →' && on.nav.navigateTo[0] === '/pkg-shop/entry/entry?from=home', on.nav.navigateTo.join(','));
  const wxml = readFileSync(MP + '/pages/home/home.wxml', 'utf8');
  check('顶上小胶囊：开着写「一块牌，一个家」、关着照旧「30 秒创建」', /ticket \? '一块牌，一个家' : '30 秒创建'/.test(wxml));
  const fv = open({ from: 'visitor' }, { gate: { mm_can_create_pet: 0 } });
  const fs2 = open({ from: 'share' }, { gate: { mm_can_create_pet: 0 } });
  check('从朋友主页 / 分享来：副标换成「挂一块身份牌，你家宝贝也能有一张」、不写 30 秒',
    fv.page.data.sub === '挂一块身份牌，你家宝贝也能有一张' && fs2.page.data.sub === fv.page.data.sub && fs2.page.data.ctaText === '用身份牌建档 →', fs2.page.data.sub);
  const off = open({}, { gate: { mm_can_create_pet: 1 } });
  off.page.onCreatePet();
  await new Promise((r) => setImmediate(r)); // 冷启动本机没记号：先等服务器回话（2026-10-14）
  check('关着：照旧「给你家宝贝 / 做一张主页」、去建档页', off.page.data.ticket === false && off.page.data.title === '给你家宝贝' && off.page.data.ctaText === '做一张我家宝贝的 →' && off.nav.navigateTo[0] === '/pages/create/create', off.nav.navigateTo.join(','));
  const never = open({ from: 'share' }, {});
  check('从没拉过 /api/me（新人头一回）：照旧那套字（含「30 秒」那句）', never.page.data.ticket === false && /^30 秒/.test(never.page.data.sub));
  const held = open({}, { gate: { mm_can_create_pet: 0, mm_pending_tag: { tag: 'T1', at: Date.now() } } });
  held.page.onCreatePet();
  await new Promise((r) => setImmediate(r)); // 冷启动本机没记号：先等服务器回话（2026-10-14）
  check('手里有一小时内扫到的空白牌：能建 → 照旧的字、照旧去建档页', held.page.data.ticket === false && held.nav.navigateTo[0] === '/pages/create/create');
}

console.log('\n── ⑧ 分享卡那句（两份副本必须一致）──');
{
  const share = readFileSync(MP + '/utils/share.js', 'utf8');
  const inbox = readFileSync(MP + '/pages/inbox/inbox.js', 'utf8');
  const title = /const DEFAULT_TITLE = '([^']+)'/.exec(share)[1];
  check('默认分享卡＝「朋友家的宝贝，就是这样做出来的」（和首页 ?from=share 那版大标题同一句）',
    title === '朋友家的宝贝，就是这样做出来的', title);
  check('inbox 那两处副本也换了、没留旧句',
    inbox.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').includes(title)
    && !/title: '我家宝贝的主页，来认识一下/.test(inbox));
  check('禁用词没混进来', !/数字分身|数字孪生|数字生命|数字永生/.test(title));
}

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
