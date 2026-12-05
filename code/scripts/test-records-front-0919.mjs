/**
 * 资料页到期项 /「最新那条」口径 / 年龄 / 主人信息 / 深链落点 —— 前端一批修复（2026-09-19 · L12）的单测
 *   吃真文件：vm 沙盒跑小程序源码（根 package.json 是 ESM，直接 require 拿不到 CJS 导出），不手抄逻辑。
 *
 * 跑法：node scripts/test-records-front-0919.mjs
 *
 *   ① petdata-4：档案页「已经做了」带上原来那条的周期和物种（和首页那颗按钮算出同一个日子）
 *   ② M-DUE-LATEST：同名只认最新那条——首页「接下来」、到期几件、「我的」页红点、档案页口径一致
 *   ③ M-AGE：区间当不知道、「半岁」认得出、年龄跟着长大；成长里程碑在新后台记下 ageAsOf 前不长大；
 *      「半岁」「10 岁以上」存成读得出来的值
 *   ④ petdata-11：退出登录清掉「主人信息没同步上去」的标记；本地全空时不拿空的去盖云端
 *   ⑤ M-DEEPLINK：通知带的 petId 生效（确认是自己的才切）、老参数 tab / open 兼容、换形象不落 candidate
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
const tick = () => new Promise((r) => setTimeout(r, 0));

function loadCjs(rel, requireMap = {}, globals = {}) {
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, isNaN, isFinite, Promise, setTimeout, clearTimeout }, globals);
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (key) return requireMap[key];
    return {};
  };
  const ctx = vm.createContext(box);
  vm.runInContext(readFileSync(MP + rel, 'utf8'), ctx, { filename: rel });
  return ctx;
}

// ── 日期小工具（本地时区，和小程序里 daysUntil 同一个口径）──
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const ymd = (off) => { const d = new Date(); d.setDate(d.getDate() + (off || 0)); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
const isoDaysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

// ── 假 wx + 假 store（store 只做本测要用到的几样；getPetData 归一成页面期待的形状）──
const STORE = {};
const calls = { reLaunch: [], switchTab: [], navigateTo: [], redirectTo: [], toast: [], removed: [] };
const wx = {
  getStorageSync: (k) => STORE[k],
  setStorageSync: (k, v) => { STORE[k] = v; },
  removeStorageSync: (k) => { calls.removed.push(k); delete STORE[k]; },
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  showToast: (o) => calls.toast.push(o && o.title),
  navigateTo: (o) => calls.navigateTo.push(o.url),
  reLaunch: (o) => calls.reLaunch.push(o.url),
  switchTab: (o) => calls.switchTab.push(o.url), // 10-19 起首页 / 日常 / 商店 / 我的是底栏标签页
  redirectTo: (o) => calls.redirectTo.push(o.url),
  showModal: () => {},
  vibrateShort: () => {},
};
let PETDATA = {};
let ACTIVE = '';
const norm = (d) => {
  const x = d || {};
  return { health: x.health || {}, basic: x.basic || {}, expenses: x.expenses || [], walks: x.walks || [], daily: x.daily || {}, lost: x.lost || {}, dirty: !!x.dirty };
};
const fakeStore = {
  getPetData: (id) => norm(id ? PETDATA[id] : null),
  setPetData: (id, d) => { if (id) PETDATA[id] = d; return norm(d); },
  mergeServerHealth: (a, b) => Object.assign({}, a || {}, b || {}),
  getMyPet: () => null,
  getActivePetId: () => ACTIVE,
  setActivePetId: (id) => { ACTIVE = id || ''; return ACTIVE; },
  getOwner: () => ({ phone: '', wechat: '', backup: '', emergencyVet: '', canTreat: false }),
  setOwner: (o) => o,
  getLogs: () => [],
  getBenchLayout: () => ['due'],
};

const breedList = loadCjs('/utils/breed-list.js').module.exports;
const fc = loadCjs('/utils/field-chips.js', { './breed-list.js': breedList }).module.exports;
const hook = loadCjs('/utils/assistant-hook.js', { './store': fakeStore, './field-chips': fc }, { wx }).module.exports;

// ════════ ① petdata-4：nextForDone（共用函数）════════
const custom = fc.nextForDone('care', '给龟洗壳', { cycleDays: 7 }, 'turtle', null, ymd(0));
check('① 自己写的护理 + 每周：下次＝7 天后，周期跟着带下去', custom.next === ymd(7) && custom.cycleDays === 7, JSON.stringify(custom));
check('① 自己写的护理、原来那条没周期：不瞎编日子', fc.nextForDone('care', '给龟洗壳', null, 'turtle', null, ymd(0)).next === '');
check('① 同名按物种：养鱼的「换水」＝7 天、龟＝3 天', fc.nextForDone('care', '换水', null, 'fish', null, ymd(0)).next === ymd(7)
  && fc.nextForDone('care', '换水', null, 'turtle', null, ymd(0)).next === ymd(3));
check('① 「洗澡」改成每两周的，不会被改回每月', fc.nextForDone('care', '洗澡', { cycleDays: 14 }, 'dog', null, ymd(0)).next === ymd(14));
check('① 护理没存周期、名字在词表里：「多久一次」给词表那个数（表单不再亮着「不重复」）', fc.nextForDone('care', '换水', {}, 'fish', null, ymd(0)).cycleDays === 7);
const pup = fc.nextForDone('vaccine', '猫三联', {}, 'cat', 2, ymd(0));
check('① 疫苗不写死周期（留给幼宠 3 周一针那条按月龄的规则）', pup.cycleDays === 0 && pup.next === ymd(21), JSON.stringify(pup));

// ════════ ② M-DUE-LATEST：latestByName / currentDueRecords ════════
const rabies = [
  { id: 'v1', name: '狂犬疫苗', date: ymd(-385), next: ymd(-20) },
  { id: 'v2', name: '狂犬疫苗 ', date: ymd(0), next: ymd(365) },
];
check('② 同名（去掉首尾空格）只认日期最新那条', JSON.stringify(Object.keys(fc.latestByName(rabies))) === '["v2"]');
const bath = [
  { id: 'c1', name: '洗澡', date: ymd(-35), next: ymd(-5) },
  { id: 'c2', name: '洗澡', date: ymd(0), next: '' },
];
check('② 补记一条「不重复」的：旧那条的过期 next 不再算', fc.currentDueRecords(bath).length === 0);
check('② 没有 id 的老记录当有效（宁可多提醒一次）', fc.currentDueRecords([{ name: 'x', date: ymd(-3), next: ymd(2) }, { id: 'n', name: 'x', date: ymd(0), next: '' }]).length === 1);
check('② 日期相同取列表靠前那条', JSON.stringify(Object.keys(fc.latestByName([{ id: 'a', name: 'k', date: ymd(0) }, { id: 'b', name: 'k', date: ymd(0) }]))) === '["a"]');

PETDATA = { p1: { health: { vaccines: rabies, cares: bath } } };
check('② 首页「接下来」（soonestDue）：补记了新的一针，不再说「狂犬已过期」', hook.soonestDue('p1', null) === null);
check('② 到期几件（dueCount）同一个口径', hook.dueCount('p1', null) === 0);
PETDATA = { p1: { health: { cares: [bath[0]] } } };
const sd = hook.soonestDue('p1', null);
check('② 只有旧那条时照常提醒（过期 5 天）', sd && sd.id === 'c1' && sd.days === -5, JSON.stringify(sd));

// bench「接下来」那一格：14 天外那支也按同一口径（petdata-10）
const bench = loadCjs('/utils/bench-blocks.js', { './store': fakeStore, './assistant-hook': hook, './field-chips': fc }, { wx }).module.exports;
PETDATA = { p1: { health: { cares: [{ id: 'c1', name: '洗澡', date: ymd(-10), next: ymd(20) }, { id: 'c2', name: '洗澡', date: ymd(0), next: '' }] } } };
let due = bench.resolveBench('p1', null, 'dog').find((b) => b.type === 'due');
check('② 首页格子：最新那条选了「不重复」→ 不再报「洗澡 还有 20 天」', due && due.title === '最近不用操心', JSON.stringify(due));
PETDATA = { p1: { health: { cares: [{ id: 'c1', name: '洗澡', date: ymd(-10), next: ymd(20) }] } } };
due = bench.resolveBench('p1', null, 'dog').find((b) => b.type === 'due');
check('② 首页格子：只有一条时照常报「还有 20 天」', due && due.title === '洗澡' && due.hint === '还有 20 天', JSON.stringify(due));

// 「我的」页红点
let profileCfg = null;
loadCjs('/pages/profile/profile.js', {
  '/utils/api': {}, '/utils/store': fakeStore, '/utils/track': { track: () => {} },
  '/utils/tokens': { ASSET_BASE: '' }, '/utils/official-pets': { personaLine: () => '' }, '/utils/field-chips': fc,
}, { wx, Page: (c) => { profileCfg = c; }, getApp: () => ({ globalData: {} }) });
const redDot = (health) => { PETDATA = { p1: { health } }; return profileCfg.computePetDataDue([{ id: 'p1' }], []); };
check('② 红点：几百天前的老记录不再常亮（60 天下限）', redDot({ vaccines: [{ id: 'v', name: '狂犬疫苗', date: ymd(-800), next: ymd(-400) }] }) === false);
check('② 红点：补记了新的一针，旧那条不再算', redDot({ vaccines: rabies }) === false);
check('② 红点：护理也算（洗澡过期 5 天）', redDot({ cares: [bath[0]] }) === true);
check('② 红点：14 天内到期照常亮', redDot({ deworming: [{ id: 'd', name: '体内驱虫', date: ymd(-80), next: ymd(10) }] }) === true);

// ════════ ③ M-AGE ════════
PETDATA = {};
const at = (pet, sp) => hook.ageText('px', pet, sp || {});
check('③ 「1 岁以内」不再显示成「1 岁」', at({ age: '1 岁以内' }) === '', at({ age: '1 岁以内' }));
check('③ 「3-7 岁」「7 岁以上」当不知道', at({ age: '3-7 岁' }) === '' && at({ age: '7 岁以上' }) === '');
check('③ 区间不知道时仍可退到建档时点的年龄段', at({ age: '1-3 岁' }, { ageStage: '成年' }) === '成年');
check('③ 「半岁」认得出（6 个月）', at({ age: '半岁' }) === '6 个月', at({ age: '半岁' }));
check('③ 具体值照旧：「10 岁」「2 个月」', at({ age: '10 岁' }) === '10 岁' && at({ age: '2 个月' }) === '2 个月');
check('③ 跟着长大：建档时「2 个月」、过了 150 天 → 7 个月', at({ age: '2 个月', createdAt: isoDaysAgo(150) }) === '7 个月', at({ age: '2 个月', createdAt: isoDaysAgo(150) }));
check('③ 起点先认 profile.ageAsOf（改过年龄那天），再认建档那天', at({ age: '2 个月', createdAt: isoDaysAgo(400) }, { ageAsOf: ymd(-30) }) === '3 个月');
check('③ 生日优先，年龄文字不参与', at({ age: '5 岁', createdAt: isoDaysAgo(400) }, { birthday: ymd(-100) }) === '3 个月');
check('③ petdata 用的纯函数：区间 null、半岁 180、带起点会长', hook.ageDaysFromText('1 岁以内', '') === null && hook.ageDaysFromText('半岁', '') === 180 && hook.ageDaysFromText('2 个月', ymd(-10)) === 70);
const ms = (pet, sp) => { const m = hook.growthMilestone('px', pet, sp || {}); return m ? m.key : ''; };
check('③ 成长里程碑：新后台记 ageAsOf 之前不长大（和线上老后台一致，不冒没下文的气泡）', ms({ species: 'cat', age: '2 个月', createdAt: isoDaysAgo(150) }) === 'cat-2m');
check('③ 成长里程碑：有 ageAsOf 就跟着长大', ms({ species: 'cat', age: '2 个月' }, { ageAsOf: ymd(-150) }) === 'cat-6m');
check('③ 成长里程碑：老数据「半岁」在新后台前不算（老后台也不认）', ms({ species: 'cat', age: '半岁' }) === '');
check('③ 成长里程碑：区间一律不算', ms({ species: 'cat', age: '1 岁以内' }) === '');
check('③ 存值映射：「半岁」→「6 个月」、「10 岁以上」→「10 岁」、其余原样', breedList.ageValueOf('半岁') === '6 个月' && breedList.ageValueOf('10 岁以上') === '10 岁' && breedList.ageValueOf('2 岁') === '2 岁');
check('③ 回显反查：「6 个月」→「半岁」、「10 岁」→「10 岁以上」、老数据「半岁」原样', breedList.ageChipOf('6 个月') === '半岁' && breedList.ageChipOf('10 岁') === '10 岁以上' && breedList.ageChipOf('半岁') === '半岁');
check('③ 存下去的值后台读得出（和后台同一条区间规则）', hook.ageDaysFromText(breedList.ageValueOf('10 岁以上'), '') === 3650 && hook.ageDaysFromText(breedList.ageValueOf('半岁'), '') === 180);

// ════════ ④ petdata-11 ════════
const storeReal = loadCjs('/utils/store.js', { './request': { request: () => Promise.resolve({}) } }, { wx, getApp: () => ({ globalData: {} }) }).module.exports;
calls.removed = [];
storeReal.logout();
check('④ 退出登录一起清掉「主人信息没同步上去」的标记', calls.removed.indexOf('mm_owner_dirty') >= 0 && calls.removed.indexOf('mm_owner') >= 0);

let ownerCfg = null;
const ownerApi = { pushed: [], asked: 0, fail: false };
const ownerStore = Object.assign({}, fakeStore, { _o: {}, getOwner() { return Object.assign({ phone: '', wechat: '', backup: '', emergencyVet: '', canTreat: false }, this._o); } });
loadCjs('/pages/owner-info/owner-info.js', {
  '/utils/store': ownerStore,
  '/utils/api': {
    saveOwnerContact: (o) => { ownerApi.pushed.push(JSON.stringify(o)); return ownerApi.fail ? Promise.reject(new Error('x')) : Promise.resolve({}); },
    getOwnerContact: () => { ownerApi.asked++; return Promise.resolve({ contact: { phone: '13800000000' } }); },
  },
}, { wx, Page: (c) => { ownerCfg = c; } });
const mkPage = (cfg) => {
  const inst = Object.assign({}, cfg);
  inst.data = JSON.parse(JSON.stringify(cfg.data));
  inst.setData = function (patch, cb) {
    Object.keys(patch).forEach((path) => {
      const ks = path.split('.'); let o = inst.data;
      for (let i = 0; i < ks.length - 1; i++) { if (o[ks[i]] == null || typeof o[ks[i]] !== 'object') o[ks[i]] = {}; o = o[ks[i]]; }
      o[ks[ks.length - 1]] = patch[path];
    });
    if (cb) cb();
  };
  return inst;
};
const runOwner = async (dirty, local) => {
  ownerApi.pushed = []; ownerApi.asked = 0; ownerStore._o = local || {};
  if (dirty) STORE.mm_owner_dirty = dirty; else delete STORE.mm_owner_dirty;
  const p = mkPage(ownerCfg); p.onLoad(); await tick(); await tick();
  return p;
};
let op = await runOwner(1, {});
check('④ 标记还在、本地全空：不推空的，改从云端回填', ownerApi.pushed.length === 0 && ownerApi.asked === 1 && !STORE.mm_owner_dirty && op.data.owner.phone === '13800000000', JSON.stringify(ownerApi));
op = await runOwner(1, { phone: '13900000000' });
check('④ 标记还在、本地有号码：照旧补推本地这份', ownerApi.pushed.length === 1 && ownerApi.asked === 0 && ownerApi.pushed[0].indexOf('13900000000') >= 0);
op = await runOwner('cleared', {});
check('④ 她在这页亲手清空过（标记写明了）：照样补推空的', ownerApi.pushed.length === 1 && ownerApi.asked === 0);
ownerApi.fail = true; ownerApi.pushed = [];
const op2 = mkPage(ownerCfg); op2._push({ phone: '', wechat: '', backup: '', emergencyVet: '', canTreat: true }); await tick(); await tick();
check('④ 推一份全空的失败 → 标记写成「亲手清空」', STORE.mm_owner_dirty === 'cleared', String(STORE.mm_owner_dirty));
op2._push({ phone: '1', wechat: '', backup: '', emergencyVet: '' }); await tick(); await tick();
check('④ 推有内容的失败 → 标记照旧是 1', STORE.mm_owner_dirty === 1);
ownerApi.fail = false; delete STORE.mm_owner_dirty;

// ════════ ⑤ petdata 页：onDueDone（petdata-4）+ onLoad 深链（M-DEEPLINK）════════
let getMeResult = null;
const pdApi = { getMe: () => Promise.resolve(getMeResult), getMeCached: () => Promise.resolve(getMeResult), getPetTransfers: () => Promise.resolve({ available: false }), updatePet: () => Promise.resolve({}) }; // getMeCached：10-14 资料页改用它
let petdataCfg = null;
loadCjs('/pages/petdata/petdata.js', {
  '/utils/api': pdApi, '/utils/store': fakeStore, '/utils/assistant-hook': hook, '/utils/track': { track: () => {} },
  // seedFromServer：09-19 L1 把「服务器那份灌进本机」收进 pet-records（资料页 applyServerPet 调它）；本测只关心落点，照最简单的灌法。
  '/utils/pet-records': { currentSeq: () => 0, mutate: (id, fn) => { const d = fakeStore.getPetData(id); fn(d); PETDATA[id] = d; return d; }, pushToServer: () => {},
    seedFromServer: (id, pet) => { const d = fakeStore.getPetData(id); PETDATA[id] = Object.assign({}, d, { health: (pet.profile && pet.profile.health) || d.health || {} }); return PETDATA[id]; } },
  // 用真的 lost-window（09-19 L1 加了 recentlyExpired / whenText / expiredLine / failText，手写的假件会缺）。
  '/utils/lost-window': loadCjs('/utils/lost-window.js').module.exports,
  // 首页 F2（10-12）：资料页「要按时做的」列表用真的 upcomingDue / dateText（跟首页「接下来」同一口径），只把写首页摆法的两个换成假的
  '/utils/bench-blocks': Object.assign({}, bench, { maybeAutoAdd: () => false, addOwnCare: () => false }),
  '/utils/subscribe': { maybeAskReminderSub: () => {} },
  '/utils/field-chips': fc,
}, { wx, Page: (c) => { petdataCfg = c; } });
check('⑤ petdata.js 载入', !!petdataCfg && typeof petdataCfg.onDueDone === 'function');

const mkPd = () => { const p = mkPage(petdataCfg); p.loadTransferAvailability = () => {}; return p; };
const dueTap = (kind, name, id) => ({ currentTarget: { dataset: { kind, name, id } } });

// onDueDone：自己写的护理带周期
PETDATA = { B: { health: { cares: [{ id: 'c9', name: '给龟洗壳', date: ymd(-7), cycleDays: 7, next: ymd(0) }] }, basic: { species: 'turtle' } } };
let pg = mkPd(); pg.setData({ petId: 'B' }); pg._data = fakeStore.getPetData('B'); pg._petMeta = { species: 'turtle', age: '' };
pg.onDueDone(dueTap('care', '给龟洗壳', 'c9'));
check('⑤ 档案页「已经做了」：「多久一次」预填成原来的每周、下次＝7 天后', pg.data.editor.open && pg.data.editor.form.cycleDays === 7 && pg.data.editor.form.next === ymd(7), JSON.stringify(pg.data.editor.form));
// 物种从本地档案取（服务器那份还没回来）
PETDATA = { B: { health: { cares: [{ id: 'w1', name: '换水', date: ymd(-7), next: ymd(0) }] }, basic: { species: 'fish' } } };
pg = mkPd(); pg.setData({ petId: 'B' }); pg._data = fakeStore.getPetData('B');
pg.onDueDone(dueTap('care', '换水', 'w1'));
check('⑤ 养鱼点「换水」拿鱼的 7 天（不是龟的 3 天），物种先认本地档案', pg.data.editor.form.next === ymd(7), pg.data.editor.form.next);
pg.onEditorSave();
const saved = (PETDATA.B.health.cares || []);
check('⑤ 存下去的新记录带着周期、旧那条的 next 清掉', saved[0] && saved[0].name === '换水' && saved[0].next === ymd(7) && saved[0].cycleDays === 7 && saved.find((r) => r.id === 'w1').next === '', JSON.stringify(saved));

// 首页 F2（10-12）：「加个提醒 → 上次是哪天：不记得了」存的是只有下次日期的一条
{
  const plan = { id: 'q1', name: '体检', date: '', next: ymd(20), cycleDays: 365 };
  const old = { id: 'q0', name: '体检', date: ymd(-400), next: '' };
  const live = fc.latestByName ? fc.latestByName([old, plan]) : null;
  check('F2 同名比新旧：只有下次日期的那条（今天才排的）算最新，不被去年那条盖掉', !!live && live.q1 === true && !live.q0, JSON.stringify(live));
  PETDATA = { B: { health: { cares: [old, plan] }, basic: { species: 'dog' } } };
  pg = mkPd(); pg.setData({ petId: 'B' }); pg._data = fakeStore.getPetData('B'); pg._petMeta = { species: 'dog', age: '3 岁' };
  pg.render();
  check('F2 资料页「接下来」里有这条、「做过的」里没有它', pg.data.dueLaterList.some((x) => x.id === 'q1') && pg.data.doneRecent.every((x) => x.id !== 'q1'), JSON.stringify(pg.data.dueLaterList));
  pg.onDueDone(dueTap('care', '体检', 'q1'));
  pg.onEditorSave();
  const cs = PETDATA.B.health.cares || [];
  check('F2 办完以后那条空壳整条拿掉（不留没日期的空行）、新记的接上', !cs.some((r) => r.id === 'q1') && cs[0] && cs[0].name === '体检' && cs[0].date === ymd(0) && cs.some((r) => r.id === 'q0'), JSON.stringify(cs));
}

// onLoad：通知里那只是自己的 → 切过去
const pets = [{ id: 'A', name: '豆豆', profile: {} }, { id: 'B', name: '团子', profile: {}, createdAt: isoDaysAgo(30) }];
getMeResult = { pet: pets[0], pets };
PETDATA = {}; ACTIVE = 'A';
pg = mkPd(); const loaded = []; const origLoad = pg.loadPet; pg.loadPet = function (id) { loaded.push(id); return origLoad.call(this, id); };
pg.onLoad({ view: 'hdue', petId: 'B' }); await tick(); await tick(); await tick();
check('⑤ 到期通知带 petId：一进来就按那只摆（不先闪另一只）', loaded[0] === 'B', JSON.stringify(loaded));
check('⑤ 确认是自己的 → 「当前在看的」切到那只、页面显示那只', ACTIVE === 'B' && pg.data.petId === 'B' && pg.data.petName === '团子' && pg.data.view === 'hdue');
check('⑤ 建档日子记下了（年龄从那天往后长）', pg._createdAtOf && pg._createdAtOf.B === pets[1].createdAt);

// 伪造 / 别人的 petId → 不切
ACTIVE = 'A'; pg = mkPd();
pg.onLoad({ view: 'hdue', petId: 'someone-else' }); await tick(); await tick(); await tick();
check('⑤ 不是自己的宝贝：不改「当前在看的」，退回当前那只', ACTIVE === 'A' && pg.data.petId === 'A', pg.data.petId);

// 伪造 / 别人的 petId、自己一只都没有 → 回到空态（data.petId 清空，不挂着别人那只的 id、不开表单）
{
  const saved = getMeResult; getMeResult = { pet: null, pets: [] };
  ACTIVE = ''; pg = mkPd(); const opened0 = []; pg.openEditor = (k) => { opened0.push(k); };
  pg.onLoad({ petId: 'someone-else', add: 'care' }); await tick(); await tick(); await tick();
  check('⑤ 不是自己的、自己又没宠物：回到「先给 TA 做张主页」的空态', pg.data.petId === '' && ACTIVE === '', JSON.stringify({ petId: pg.data.petId, ACTIVE }));
  getMeResult = saved;
}

// 老推送没带 petId：照旧
ACTIVE = 'A'; pg = mkPd();
pg.onLoad({ view: 'hdue' }); await tick(); await tick(); await tick();
check('⑤ 老推送没带 petId：照旧看当前那只', ACTIVE === 'A' && pg.data.petId === 'A');

// 老参数兼容
ACTIVE = 'A'; pg = mkPd(); let lostOpened = 0; pg.onOpenLost = () => { lostOpened++; };
pg.onLoad({ petId: 'A', tab: 'lost' }); await tick(); await tick(); await tick();
check('⑤ AI「打开走失模式」老链接 tab=lost → 弹走失半屏', lostOpened === 1);
ACTIVE = 'A'; pg = mkPd();
pg.onLoad({ petId: 'A', tab: 'health' }); await tick(); await tick(); await tick();
check('⑤ 「去记身体记录」老链接 tab=health → 落在「要按时做的」', pg.data.view === 'hdue');
ACTIVE = 'A'; pg = mkPd(); const opened = []; pg.openEditor = (k) => { opened.push(k); };
pg.onLoad({ petId: 'A', open: 'profile' }); await tick(); await tick(); await tick();
check('⑤ 品种手册「去补上品种」open=profile → 直接开「关于 TA」表单', opened[0] === 'basic', JSON.stringify(opened));

// onBreed：名字带过去、不做 URL 编码（品种页不解码）
calls.navigateTo = [];
pg = mkPd(); pg.setData({ petId: 'B', petName: '团子&1' }); pg.onBreed();
check('⑤ 品种手册标题用真名字（去掉会弄断链接的符号）', calls.navigateTo[0] === '/pages/breed/breed?petId=B&name=团子1', calls.navigateTo[0]);

// ════════ ⑤b assistant 页：onLoad 读 petId、年龄存值、带路按钮 ════════
const asApi = { updates: [], getMe: () => Promise.resolve(getMeResult), updatePet: (id, p) => { asApi.updates.push(p); return Promise.resolve({}); } };
let asCfg = null;
// 10-19 带路去底栏标签页走 utils/tab-nav（switchTab + 意图）：给真的，意图放在 AS_APP.globalData 里好检查
const AS_APP = { globalData: {} };
const asTabNav = loadCjs('/utils/tab-nav.js', { './store': fakeStore }, { wx, getApp: () => AS_APP, getCurrentPages: () => [] }).module.exports;
const asCtx = loadCjs('/pkg-social/assistant/assistant.js', {
  '/utils/tab-nav': asTabNav,
  '/utils/api': asApi, '/utils/store': fakeStore, '/utils/assistant-hook': hook, '/utils/subscribe': {},
  '/utils/request': { request: () => Promise.resolve({}) }, '/utils/track': { track: () => {} }, '/utils/breed-list.js': breedList,
}, { wx, Page: (c) => { asCfg = c; } });
check('⑤b assistant.js 载入', !!asCfg && typeof asCfg.onGoto === 'function');
const mkAs = () => { const p = mkPage(asCfg); p.start = () => {}; p._seedFromServer = () => {}; p._loadVoiceAvailability = () => {}; return p; };
ACTIVE = 'A'; let ap = mkAs();
ap.onLoad({ petId: 'B', reminder: '1' }); await tick(); await tick();
check('⑤b 成长提醒带 petId：确认是自己的 → 聊的就是那只', ACTIVE === 'B' && ap.data.petId === 'B' && ap.data.petName === '团子');
ACTIVE = 'A'; ap = mkAs();
ap.onLoad({ petId: 'someone-else' }); await tick(); await tick();
check('⑤b 不是自己的：不切', ACTIVE === 'A' && ap.data.petId === 'A');
ap.saveFillValue('age', '半岁'); ap.saveFillValue('age', '10 岁以上'); ap.saveFillValue('age', '3 岁');
check('⑤b 年龄按钮存成读得出来的值', JSON.stringify(asApi.updates.map((u) => u.age)) === JSON.stringify(['6 个月', '10 岁', '3 岁']), JSON.stringify(asApi.updates));
calls.reLaunch = []; calls.switchTab = []; calls.navigateTo = [];
ap.onGoto({ currentTarget: { dataset: { url: '/pages/candidate/candidate?petId=A', gid: 'changeLook' } } });
check('⑤b 「换 TA 的样子」不再落出图确认页，改去宠物房展开换形象（10-19 起 switchTab + 意图 look，落在正在聊的这只）', calls.switchTab[0] === '/pages/pet/pet' && AS_APP.globalData.tabIntent && AS_APP.globalData.tabIntent.look === 1 && ACTIVE === 'A' && calls.navigateTo.length === 0 && calls.reLaunch.length === 0, JSON.stringify({ s: calls.switchTab, it: AS_APP.globalData.tabIntent }));
ap.onGoto({ currentTarget: { dataset: { url: '/pages/pet/pet?petId=A&look=1', gid: 'changeLook' } } });
check('⑤b 目的地是宠物房（新后台）→ switchTab + 意图 look，不在栈里再压一份', calls.switchTab[1] === '/pages/pet/pet' && AS_APP.globalData.tabIntent && AS_APP.globalData.tabIntent.look === 1 && calls.reLaunch.length === 0);
ap.onGoto({ currentTarget: { dataset: { url: '/pages/petdata/petdata?petId=A&tab=lost', gid: 'lost' } } });
check('⑤b 其余照旧 navigateTo', calls.navigateTo[0] === '/pages/petdata/petdata?petId=A&tab=lost');
// navigateTo 失败：只有页面栈满了才用 redirectTo 换掉对话页，别的原因照旧提示打不开（复核补）
{
  const navOk = wx.navigateTo;
  wx.navigateTo = (o) => { calls.navigateTo.push(o.url); if (o.fail) o.fail({ errMsg: 'navigateTo:fail' }); };
  calls.redirectTo = []; calls.toast = [];
  asCtx.getCurrentPages = () => new Array(10).fill({});
  ap.onGoto({ currentTarget: { dataset: { url: '/pages/quiz/quiz?petId=A', gid: 'quiz' } } });
  check('⑤b 页面栈满 10 层：退一步 redirectTo 换掉这一页', calls.redirectTo[0] === '/pages/quiz/quiz?petId=A' && calls.toast.length === 0, JSON.stringify(calls.redirectTo));
  calls.redirectTo = []; calls.toast = [];
  asCtx.getCurrentPages = () => new Array(3).fill({});
  ap.onGoto({ currentTarget: { dataset: { url: '/pages/quiz/quiz?petId=A', gid: 'quiz' } } });
  check('⑤b 栈没满却失败：不拿掉对话页，照旧提示打不开', calls.redirectTo.length === 0 && calls.toast[0] === '这一页暂时打不开', JSON.stringify(calls.toast));
  wx.navigateTo = navOk; delete asCtx.getCurrentPages;
}

// 静态核对：WXML 里绑的方法在 JS 里都有（本批没改 WXML，防有人顺手删了方法）
for (const [rel, cfg] of [['/pages/petdata/petdata', petdataCfg], ['/pages/owner-info/owner-info', ownerCfg], ['/pkg-social/assistant/assistant', asCfg], ['/pages/profile/profile', profileCfg]]) {
  const wxml = readFileSync(MP + rel + '.wxml', 'utf8');
  const names = [...wxml.matchAll(/\b(?:bind|catch)(?::)?[a-z]+="([A-Za-z_]\w*)"/g)].map((m) => m[1]);
  const missing = [...new Set(names)].filter((n) => typeof cfg[n] !== 'function');
  check(`⑥ ${rel}.wxml 绑的方法 JS 里都有`, missing.length === 0, missing.join(','));
}

{
  const st = {
    getPetData: () => norm({ health: { deworming: [{ id: 'd1', name: '体内外同驱', date: ymd(-10), next: ymd(20) }] }, expenses: [{ id: 'e1', amount: 10 }] }),
    getBenchLayout: () => ['due', 'weight'], getBenchRemoved: () => ({}), getBenchSuggState: () => ({ intro: {}, seen: {} }),
  };
  const b2 = loadCjs('/utils/bench-blocks.js', { './store': st, './assistant-hook': hook, './field-chips': fc }, { wx }).module.exports;
  const sug = b2.suggestionFor('X', {}, 2);
  check('F 记过驱虫、首页只摆着默认两格：不再建议「＋ 记一次驱虫」', sug !== 'deworming' && !!sug, String(sug));
  check('F 编辑「＋ 加个常用的」里照样有驱虫', b2.availableToAdd('X').some((x) => x.type === 'deworming'));
  const st2 = Object.assign({}, st, { getBenchSuggState: () => ({ intro: {}, seen: { medication: 3, vet: 3, expense: 3, allergy: 3 } }) });
  const b3 = loadCjs('/utils/bench-blocks.js', { './store': st2, './assistant-hook': hook, './field-chips': fc }, { wx }).module.exports;
  const sug3 = b3.suggestionFor('X', {}, 2);
  check('F 洗澡 · 护理也不再主动建议（别的都推满了也不轮到它）', sug3 !== 'care' && sug3 !== 'deworming', String(sug3));
  check('F 编辑「＋ 加个常用的」里照样有洗澡 · 护理', b3.availableToAdd('X').some((x) => x.type === 'care'));
}

console.log(fails ? `\n${fails} 条没过` : '\n全部通过');
process.exit(fails ? 1 : 0);
