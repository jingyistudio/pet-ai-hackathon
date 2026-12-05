/**
 * 「交给新主人」买家打开邀请那一屏 —— 吃真文件的单测（vm 沙盒跑 miniprogram/pkg-shop/transfer/transfer.js，不手抄逻辑）
 *
 * 跑法：node scripts/test-transfer-invite-front.mjs
 *
 * 为什么有这份（2026-09-15）：1.2.2 里 loadInvite 用了没定义的 `r.merchantSale`（这一段的变量叫 out），
 *   同一行的 rwaitText 还读的是 setData 之前的旧 this.data.merchantSale，卖宠交接会多出一句「还要等……」。
 *
 *   ① 卖宠交接：不进错误页、没有等待那一步、不说「还要等」
 *   ② 主人之间送养：不进错误页、也没有等待那一步（2026-09-23 起两种场景统一取消冷静期）
 *   ③ 后端没给 merchantSale：按送养算
 *   ④ 原来就该进空态的几种（入口没开 / 邀请不能用 / 没带 token）照旧
 *   ⑤ 2026-09-28「我长按发出、对方长按接下就完成」：新主人长按接下＝直接弹「到你这里了」；
 *      原主人长按发出带 instant；原主人开着页面等时，对方一接下就原地弹「到新家了」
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

// 小程序的 CommonJS 文件用 vm 跑（根目录 package.json 是 ESM，直接 require 拿不到导出——见 memory node-esm-cannot-require-mp-cjs）。
//   依赖按路径结尾匹配；测试没给的依赖直接报错，免得悄悄拿到一个空对象、测了个寂寞。
function loadPage(rel, requireMap) {
  let cfg = null;
  const box = {
    module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, encodeURIComponent,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Page: (c) => { cfg = c; },
    wx: { getStorageSync: () => undefined, setStorageSync: () => {}, showToast: (o) => { (globalThis.__toasts = globalThis.__toasts || []).push(o && o.title); } },
  };
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (!key) throw new Error('测试没给这个依赖：' + p);
    return requireMap[key];
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return cfg;
}

// 页面实例：data 深拷贝一份，setData 只做浅合并（loadInvite 只写顶层键）；showEmpty 记下来——出现＝进了空态 / 错误页。
function makePage(cfg) {
  const page = Object.assign({}, cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data));
  page.setData = function (o) { Object.keys(o).forEach((k) => { this.data[k] = o[k]; }); };
  page.shown = null;
  page.showEmpty = function (x) { this.shown = x; };
  return page;
}

let reply = null;
const tracked = [];
const apiStub = { getPetTransferInvite: () => Promise.resolve(reply) };
const cfg = loadPage('/pkg-shop/transfer/transfer.js', {
  '/utils/api': apiStub,
  '/utils/track': { track: (ev) => { tracked.push(ev); } },
});
check('transfer.js 载入、拿得到 loadInvite', !!cfg && typeof cfg.loadInvite === 'function');

// 2026-09-23 起 acceptTransfer 对所有场景都把 cooling_until 直接设成 now()，前端 mock 跟着改真实。
const now = new Date().toISOString();
const invite = () => ({ id: 't1', status: 'cooling_off', coolingUntil: now, scope: { health: true } });
const pet = { id: 'p1', name: '豆丁丁' };
const settle = () => new Promise((r) => setTimeout(r, 0));
async function open(r, token = 'tok') {
  reply = r;
  const page = makePage(cfg);
  page.loadInvite(token);
  await settle();
  return page;
}
const why = (page) => (page.shown ? JSON.stringify(page.shown.title) : '');

// ① 卖宠交接（犬舍把卖出去的狗交给买家）
let page = await open({ available: true, ready: true, merchantSale: true, transfer: invite(), pet });
check('① 卖宠交接：打开邀请不进错误页', page.shown === null, why(page));
check('① 认出是卖宠交接', page.data.merchantSale === true);
check('① 没有「两边都想一想」那一步', Array.isArray(page.data.rsteps) && page.data.rsteps.length > 0 && !page.data.rsteps.some((s) => s.t === '两边都想一想'));
check('① 不说「还要等……」（卖宠交接没有等待期）', page.data.rwaitText === '', JSON.stringify(page.data.rwaitText));
check('① 邀请和宠物都放上去了、不再转圈', !!page.data.invite && page.data.invite.id === 't1' && !!page.data.invitePet && page.data.invitePet.name === '豆丁丁' && page.data.loading === false);
check('① 记了一次打开', tracked.indexOf('pet_transfer_invite_view') >= 0);

// ② 主人之间送养（2026-09-23 起也没有等待期了）
page = await open({ available: true, ready: true, merchantSale: false, transfer: invite(), pet });
check('② 送养：打开邀请不进错误页', page.shown === null, why(page));
check('② 不是卖宠交接', page.data.merchantSale === false);
check('② 也没有「两边都想一想」那一步', Array.isArray(page.data.rsteps) && page.data.rsteps.length > 0 && !page.data.rsteps.some((s) => s.t === '两边都想一想'));
check('② 不说「还要等 N 小时」，只说等原来的家人最后确认', !/还要等 \d+ 小时/.test(page.data.rwaitText) && page.data.rwaitText.indexOf('最后一次确认') >= 0, JSON.stringify(page.data.rwaitText));

// ③ 后端没给 merchantSale → 按送养算
page = await open({ available: true, ready: true, transfer: invite(), pet });
check('③ 后端没给 merchantSale：按送养算、不进错误页', page.shown === null && page.data.merchantSale === false, why(page));

// ④ 原来就该进空态的几种，照旧
page = await open({ available: false });
check('④ 入口没开 →「这个入口还没为你打开」', !!page.shown && page.shown.title === '这个入口还没为你打开', why(page));
page = await open({ available: true, ready: false });
check('④ 过期 / 被收回 / 已被接走 →「这张邀请不能用了」', !!page.shown && page.shown.title === '这张邀请不能用了', why(page));
page = await open(null, '');
check('④ 没带 token →「这张邀请不能用了」', !!page.shown && page.shown.title === '这张邀请不能用了', why(page));

// ⑤ 新流程
const instantInvite = () => ({ id: 't2', status: 'invited', scope: { instant: true, health: true } });
page = await open({ available: true, ready: true, merchantSale: true, transfer: instantInvite(), pet });
page.data.shareToken = 'tok';   // 真页面在 onLoad 里放进去
check('⑤ 新邀请：打开不进错误页、认得出是一下就交完的', page.shown === null && page.data.invite.scope.instant === true, why(page));
apiStub.acceptPetTransfer = () => Promise.resolve({ ok: true, completed: true, transfer: { id: 't2', status: 'completed', scope: { instant: true, health: true, voiceProfile: true } } });
page.doAccept();
await settle();
check('⑤ 新主人长按接下：直接弹「到你这里了」', page.data.rreceipt && page.data.rreceipt.show === true && page.data.rreceipt.name === '豆丁丁', JSON.stringify(page.data.rreceipt));
check('⑤ 回执上说清一起过来的东西、提醒再开启说话', /健康资料/.test(page.data.rreceipt.scopeText) && page.data.rreceipt.voice === true, JSON.stringify(page.data.rreceipt));

let created = null;
apiStub.createPetTransfer = (id, scope) => { created = scope; return Promise.resolve({ ok: true, transfer: { id: 't3', status: 'invited', scope: { instant: true }, invitationToken: 'tk' } }); };
const owner = makePage(cfg);
owner.data.mode = 'owner'; owner.data.petId = 'p1'; owner.data.pet = { id: 'p1', name: '豆丁丁', avatar: '' };
try { owner.doCreate(); } catch (e) { check('⑤ 原主人长按发出不抛错', false, String(e)); }
await settle();
check('⑤ 原主人长按发出：带 instant:true', created && created.instant === true, JSON.stringify(created));
check('⑤ 发出成功不误报「没能发出」', !(globalThis.__toasts || []).some((t) => /没能发出/.test(t)), JSON.stringify(globalThis.__toasts || []));
check('⑤ 发出后停在「还差一步：发给对方」那一档', owner.data.stage === 'invited', owner.data.stage);
owner._unwatch();
apiStub.getPetTransfers = () => Promise.reject(new Error('TA 已经交到新家人手里了，当前主人已经不是你'));
owner._peek();
await settle();
check('⑤ 对方一接下：原主人这一页原地弹「到新家了」', owner.data.receipt && owner.data.receipt.show === true && owner.data.receipt.name === '豆丁丁', JSON.stringify(owner.data.receipt));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全过');
process.exit(fails ? 1 : 0);
