/**
 * 照护卡「按宝贝分开」+「AI 近况带不带」+「问问 TA 不再多记一次打开」—— 小程序这一侧（2026-09-19 · L6-care）
 *
 * 跑法：node scripts/test-care-mix-0919.mjs
 *
 * 吃真文件（vm 沙盒跑小程序源码，不手抄逻辑）：pkg-shop/boarding/boarding.js + utils/store.js + utils/field-chips.js ·
 *   pages/care-ask/care-ask.js · pages/care/care.js。只有网络（api / request）和 wx 是假的。
 *
 *   ① M-CARE-MIX：养两只，A 的草稿绝不出现在 B 的页上，也绝不被写进 B 的照护卡（含 onShow 那个 700ms 定时器）
 *   ② M-CARE-MIX：本机缓存的那只（A）被删了、getMe 回来是 B → 整份换成 B 的，写的也只是 B 的
 *   ③ 老版本那份不分宝贝的草稿：只有 1 只 → 给它；多只 → 只给服务端那张一模一样的那只；都对不上 → 丢掉
 *   ④ AI 近况回来晚了、已经换成另一只 → 上一只的近况不落到这一只；这只没近况就清空
 *   ⑤ care-4：服务端记着「不带」→ 开关关着、写卡时也不带；老后端存不下 → 按「卡在、近况空、这只有近况」推断成不带；
 *      服务端卡上有近况 → 照旧带；这次亲手拨过 → 不被服务端盖回去；按宝贝分开（A 关了 B 不跟着关）
 *   ⑥ M-DEEPLINK：带 ?petId= 进来——是自己的宝贝就切过去；不是自己的（伪造 / 别人转发）就不理
 *   ⑦ care-5：从照护卡页点「问问」进小助手 → 不再拉整张卡；直接扫码 / 链接进来 → 照旧拉；交的那份没到 → 等一下自己拉
 *   ⑧ 静态：care / care-ask 左上角 ‹ 走 utils/home-nav 的 backOrHome；care.wxml「身体」那格 health 空时退回旧快照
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
const flush = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 8; i++) await flush(); };

// —— 假 wx：本地存储 + 页面栈 + 界面调用（只记下来）——
function makeWx() {
  const S = {};
  const calls = { navigateTo: [], redirectTo: [], reLaunch: [], navigateBack: 0, toast: [] };
  const wx = {
    _S: S, _calls: calls,
    getStorageSync: (k) => (k in S ? JSON.parse(JSON.stringify(S[k])) : ''),
    setStorageSync: (k, v) => { S[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: (k) => { delete S[k]; },
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    showShareMenu: () => {}, hideShareMenu: () => {},
    showToast: (o) => calls.toast.push(o && o.title),
    showModal: () => {},
    login: () => {},
    navigateTo: (o) => { calls.navigateTo.push(o); },
    redirectTo: (o) => { calls.redirectTo.push(o); },
    reLaunch: (o) => { calls.reLaunch.push(o); },
    navigateBack: (o) => { calls.navigateBack++; if (o && o.fail) o.fail({}); },
  };
  return wx;
}

// —— 假计时器：只在 runTimers() 时触发，才能断言「700ms 那一下」到底写没写 ——
function makeTimers() {
  let seq = 0; const q = new Map();
  return {
    setTimeout: (fn, ms) => { const id = ++seq; q.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { q.delete(id); },
    run() { const all = Array.from(q.entries()); q.clear(); all.forEach(([, t]) => t.fn()); },
    size: () => q.size,
  };
}

// 按相对路径把真文件一并载进来（同 test-care-front 的 loadReal）；stubs 按结尾匹配换成假的
function loadReal(abs, stubs, globals, seen = {}) {
  if (seen[abs]) return seen[abs].module.exports;
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, isNaN, Promise }, globals);
  box.exports = box.module.exports;
  seen[abs] = box;
  box.require = (p) => {
    const hit = Object.keys(stubs).find((k) => p.endsWith(k));
    if (hit) return stubs[hit];
    const target = new URL(p.endsWith('.js') ? p : p + '.js', 'file://' + abs).pathname;
    return loadReal(target, stubs, globals, seen);
  };
  vm.runInContext(readFileSync(abs, 'utf8'), vm.createContext(box), { filename: abs });
  return box.module.exports;
}

// 迷你页面实例：data 深拷贝、setData 支持 'a.b' 路径（够这几页用）
function instantiate(cfg) {
  const page = Object.create(cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data || {}));
  page.setData = function (patch) {
    Object.keys(patch).forEach((k) => {
      const path = k.split('.');
      let o = this.data;
      for (let i = 0; i < path.length - 1; i++) { o[path[i]] = o[path[i]] || {}; o = o[path[i]]; }
      o[path[path.length - 1]] = patch[k];
    });
  };
  return page;
}

// —— 做卡页：一次场景一套全新的 wx / store / 计时器 / 假网络 ——
//   env = { storage, me, recap: {petId: text}, recapDelay: {petId: Promise} }
function boardingScene(env) {
  const wx = makeWx();
  Object.assign(wx._S, JSON.parse(JSON.stringify(env.storage || {})));
  const timers = makeTimers();
  const globals = { wx, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, getApp: () => ({ globalData: {} }) };
  const writes = [];
  const api = {
    getMe: () => Promise.resolve(env.me),
    getOwnerContact: () => Promise.resolve({ contact: null }),
    getOwnerCareNotes: () => Promise.resolve({ ok: true, items: [] }),
    updatePet: (pid, body) => { writes.push({ pid, boarding: body && body.profile && body.profile.boarding }); return Promise.resolve({ ok: true }); },
  };
  const request = (url) => {
    const pid = decodeURIComponent(String(url).split('petId=')[1] || '');
    if (env.recapGate && env.recapGate[pid]) return env.recapGate[pid].then(() => ({ recap: (env.recap || {})[pid] || '', at: '2026-09-18' }));
    return Promise.resolve({ recap: (env.recap || {})[pid] || '', at: '2026-09-18' });
  };
  const store = loadReal(MP + '/utils/store.js', { './request': { request } }, globals);
  let cfg = null;
  loadReal(MP + '/pkg-shop/boarding/boarding.js', {
    '/utils/api': api, '/utils/store': store, '/utils/request': { request }, '/utils/track': { track: () => {} },
    '/utils/circle': { guardGate: () => {} }, '/utils/care-note': { noteView: (x) => x },
  }, Object.assign({}, globals, { Page: (c) => { cfg = c; } }));
  const page = instantiate(cfg);
  return { wx, store, timers, writes, page };
}
const allLabels = (page) => page.data.groups.map((g) => g.chips.filter((c) => c.on).map((c) => c.label).join('、')).join('|');
const petRow = (id, name, species, boarding) => ({ id, name, species: species || 'cat', avatar: 'https://x/' + id + '.png', profile: boarding ? { boarding } : {} });

// ───────── ① A 的草稿绝不出现在 B 的页上 / 绝不写进 B 的卡 ─────────
{
  const A = petRow('pA', '团子', 'cat'); const B = petRow('pB', '豆豆', 'dog');
  const draftA = { sel: { feeding: ['早晚各一顿'], forbidden: ['巧克力'], toilet: ['用猫砂盆'] }, custom: {}, feedWhat: '猫粮', returnDate: '', note: '', recapOff: false };
  const s = boardingScene({
    storage: { mm_boarding: { v: 2, byPet: { pA: draftA } }, mm_active_pet_id: 'pB', mm_mypet: A },
    me: { pet: A, pets: [A, B] }, recap: { pA: 'A 最近很乖' },
  });
  s.page.onLoad({});
  s.page.onShow();
  check('① 进页就是 B 的（空）草稿，A 的一个选项都不在', allLabels(s.page).replace(/\|/g, '') === '' && s.page.data.card.feeding === '' && s.page.data.card.forbidden === '', allLabels(s.page));
  check('① 本机缓存的是 A、当前是 B：不先把 A 的头像名字摆出来', s.page.data.pet.id === '', JSON.stringify(s.page.data.pet));
  await settle();
  check('① getMe 回来：页面是 B', s.page.data.pet.id === 'pB' && s.page.data.pet.name === '豆豆');
  s.timers.run(); await settle(); // onShow 那个 700ms 定时器
  check('① 700ms 那一下：没把 A 的内容写进 B（B 没内容就不写）', s.writes.length === 0, JSON.stringify(s.writes));
  s.page.onToggleChip({ currentTarget: { dataset: { g: 'feeding', label: '自由采食' } } });
  s.timers.run(); await settle();
  const w = s.writes[s.writes.length - 1] || {};
  check('① B 自己点了一下 → 写的是 B、只有 B 点的那一样', w.pid === 'pB' && w.boarding && w.boarding.feeding === '自由采食' && w.boarding.forbidden === '' && w.boarding.toilet === '', JSON.stringify(w));
  check('① B 那一下没带上 A 的 AI 近况', w.boarding && w.boarding.recap === '', JSON.stringify(w.boarding && w.boarding.recap));
  const saved = s.wx._S.mm_boarding;
  check('① 本机草稿按宝贝分开：A 的原样还在、B 的只有 B 的', saved && saved.v === 2 && saved.byPet.pA.sel.forbidden[0] === '巧克力' && saved.byPet.pB.sel.feeding.join() === '自由采食' && !(saved.byPet.pB.sel.forbidden || []).length, JSON.stringify(saved));
}

// ───────── ② 本机缓存的 A 已经不在了，getMe 回来是 B ─────────
{
  const B = petRow('pB', '豆豆', 'dog');
  const A = petRow('pA', '团子', 'cat');
  const draftA = { sel: { forbidden: ['巧克力'] }, custom: {}, feedWhat: '', returnDate: '', note: '', recapOff: false };
  const s = boardingScene({ storage: { mm_boarding: { v: 2, byPet: { pA: draftA } }, mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: B, pets: [B] } });
  s.page.onLoad({});
  s.page.onShow();
  check('② 进页先摆 A（本机以为还是 A）', s.page.data.pet.id === 'pA' && s.page.data.card.forbidden === '巧克力');
  await settle();
  check('② getMe 说是 B：A 的草稿整份换掉', s.page.data.pet.id === 'pB' && s.page.data.card.forbidden === '' && allLabels(s.page).indexOf('巧克力') < 0, allLabels(s.page));
  s.timers.run(); await settle();
  check('② 700ms 那一下没把 A 的写进 B', !s.writes.some((x) => x.boarding && x.boarding.forbidden), JSON.stringify(s.writes));
  s.page.onGenHandoff && (await s.page._snapshotNow());
  check('② 生成交接码前那次快照也不会带 A 的', !s.writes.some((x) => x.boarding && x.boarding.forbidden), JSON.stringify(s.writes));
}

// ───────── ③ 老版本那份不分宝贝的草稿 ─────────
const legacy = { sel: { feeding: ['早晚各一顿'], forbidden: ['巧克力'] }, custom: {}, feedWhat: '', returnDate: '', note: '', recapOff: true };
{
  const A = petRow('pA', '团子');
  const s = boardingScene({ storage: { mm_boarding: legacy, mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] } });
  s.page.onLoad({});
  check('③ 只有 1 只：getMe 之前先不摆（还不知道是谁的）', s.page.data.card.forbidden === '');
  await settle();
  check('③ 只有 1 只：认领给它、摆出来', s.page.data.card.forbidden === '巧克力' && s.page.data.recapOn === false, JSON.stringify(s.page.data.card));
  const saved = s.wx._S.mm_boarding;
  check('③ 老的那份丢掉，换成按宝贝存', saved.v === 2 && !saved.legacy && saved.byPet.pA.sel.forbidden[0] === '巧克力', JSON.stringify(saved));
}
{
  // 养两只：A 服务端那张和老草稿一模一样 → 给 A；当前在看 B → B 的页上什么都没有
  const cardA = { feeding: '早晚各一顿', forbidden: '巧克力', toilet: '', cautions: '', habit: '', feedWhat: '', returnDate: '', note: '' };
  const A = petRow('pA', '团子', 'cat', cardA); const B = petRow('pB', '豆豆', 'dog');
  const s = boardingScene({ storage: { mm_boarding: legacy, mm_active_pet_id: 'pB', mm_mypet: B }, me: { pet: A, pets: [A, B] } });
  s.page.onLoad({}); s.page.onShow(); await settle(); s.timers.run(); await settle();
  const saved = s.wx._S.mm_boarding;
  check('③ 养多只：给服务端那张一模一样的 A', saved.v === 2 && saved.byPet.pA && saved.byPet.pA.sel.forbidden[0] === '巧克力', JSON.stringify(saved));
  check('③ 养多只：B 的页上没有它、也没写进 B', s.page.data.pet.id === 'pB' && s.page.data.card.forbidden === '' && !s.writes.length, JSON.stringify(s.writes));
}
{
  const A = petRow('pA', '团子', 'cat', { feeding: '自由采食' }); const B = petRow('pB', '豆豆', 'dog');
  const s = boardingScene({ storage: { mm_boarding: legacy, mm_active_pet_id: 'pB', mm_mypet: B }, me: { pet: A, pets: [A, B] } });
  s.page.onLoad({}); s.page.onShow(); await settle(); s.timers.run(); await settle();
  const saved = s.wx._S.mm_boarding;
  check('③ 养多只、谁都对不上：丢掉，谁也不给', saved.v === 2 && !saved.legacy && !Object.keys(saved.byPet).some((k) => ((saved.byPet[k].sel || {}).forbidden || []).length), JSON.stringify(saved));
  check('③ 页面上也没有', s.page.data.card.forbidden === '' && !s.writes.length);
}
{
  // 老草稿还没认领时人就先点了一下：老的不被冲掉（捎着），等 getMe 回来再判
  const s = boardingScene({ storage: { mm_boarding: legacy } });
  s.store.setBoarding('pZ', { sel: { feeding: ['自由采食'] } });
  check('③ 先存别的宝贝的草稿，老的那份照样捎着', !!s.store.legacyBoarding() && s.store.legacyBoarding().sel.forbidden[0] === '巧克力');
  check('③ 不传 petId 一律给空的', JSON.stringify(s.store.getBoarding()) === '{}' && JSON.stringify(s.store.getBoarding('')) === '{}');
  s.store.logout();
  check('③ 退出登录照样清得掉（键名没变）', !('mm_boarding' in s.wx._S));
}

// ───────── ④ AI 近况回来晚了 ─────────
{
  const A = petRow('pA', '团子'); const B = petRow('pB', '豆豆', 'dog');
  let releaseA; const gateA = new Promise((r) => { releaseA = r; });
  const s = boardingScene({
    storage: { mm_boarding: { v: 2, byPet: {} }, mm_active_pet_id: 'pA', mm_mypet: A },
    me: { pet: B, pets: [B] }, recap: { pA: 'A 的近况', pB: '' }, recapGate: { pA: gateA },
  });
  s.page.onLoad({}); await settle();
  releaseA(); await settle();
  check('④ 已经换成 B：A 的近况晚到也不落到 B', s.page.data.pet.id === 'pB' && s.page.data.aiRecap === '', JSON.stringify(s.page.data.aiRecap));
}

// ───────── ⑤ care-4：「AI 近况带不带」 ─────────
{
  // 新手机 + 新后端：服务端记着「不带」
  const card = { feeding: '自由采食', recap: '', recapOff: true };
  const A = petRow('pA', '团子', 'cat', card);
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] }, recap: { pA: '最近很乖' } });
  s.page.onLoad({}); s.page.onShow(); await settle();
  check('⑤ 新手机：服务端记着「不带」→ 开关关着', s.page.data.recapOn === false);
  s.timers.run(); await settle();
  const w = s.writes[s.writes.length - 1] || {};
  check('⑤ 读回来之后那次写卡：不带近况、并记上 recapOff', w.boarding && w.boarding.recap === '' && w.boarding.recapOff === true, JSON.stringify(w.boarding || null));
}
{
  // 老后端（没有 recapOff 这个键）：卡在、近况空、这只有近况 → 推断成不带
  const A = petRow('pA', '团子', 'cat', { feeding: '自由采食', recap: '' });
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] }, recap: { pA: '最近很乖' } });
  s.page.onLoad({}); s.page.onShow(); await settle(); s.timers.run(); await settle();
  check('⑤ 老后端：卡在、近况空、这只有近况 → 当作选了「不带」', s.page.data.recapOn === false);
  check('⑤ 老后端：之后写卡也不把近况带回去', !s.writes.some((x) => x.boarding && x.boarding.recap), JSON.stringify(s.writes));
}
{
  const A = petRow('pA', '团子', 'cat', { feeding: '自由采食', recap: '上回的近况' });
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] }, recap: { pA: '最近很乖' } });
  s.page.onLoad({}); await settle();
  check('⑤ 服务端卡上有近况（主人没关过）→ 照旧带', s.page.data.recapOn === true);
}
{
  const A = petRow('pA', '团子', 'cat', { feeding: '自由采食', recap: '', recapOff: true });
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] }, recap: { pA: '最近很乖' } });
  s.page.onLoad({});
  s.page.onToggleRecap({ detail: { value: true } }); // getMe 回来之前就亲手打开了
  await settle();
  check('⑤ 这次亲手拨过 → 不被服务端的旧选择盖回去', s.page.data.recapOn === true);
}
{
  // 近况还没拉回来就写卡：沿用服务端卡上现有的那段，不拿空串冲掉（冲掉了老后端下次会误判成「不带」）
  const A = petRow('pA', '团子', 'cat', { feeding: '自由采食', recap: '上回的近况' });
  const never = new Promise(() => {});
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] }, recap: { pA: '最近很乖' }, recapGate: { pA: never } });
  s.page.onLoad({}); s.page.onShow(); await settle(); s.timers.run(); await settle();
  const w = s.writes[s.writes.length - 1] || {};
  check('⑤ 近况还没回来时写卡：沿用服务端那段，不冲成空', w.boarding && w.boarding.recap === '上回的近况' && w.boarding.recapOff === false, JSON.stringify(w.boarding || null));
}
{
  // 复核补（2026-09-19）：服务端没记「带不带」、卡上近况是空的、这只的近况还没回来——这时说不准主人选的是哪个。
  //   以前这次写卡会带上 recapOff:false，新后端就把「不知道」存成了「明确要带」：
  //   下次进来服务端说「带」，开关被翻回去，下一次写卡就把拿私密日记写的近况送回朋友手里的卡。
  let release; const gate = new Promise((r) => { release = r; });
  const A = petRow('pA', '团子', 'cat', { feeding: '自由采食', recap: '' });
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] }, recap: { pA: '最近很乖' }, recapGate: { pA: gate } });
  s.page.onLoad({}); s.page.onShow(); await settle(); s.timers.run(); await settle();
  const w1 = s.writes[s.writes.length - 1] || {};
  check('⑤ 说不准带不带时写卡：不把「不知道」写成「带」（不带 recapOff:false）、近况也不补', !!w1.boarding && w1.boarding.recapOff !== false && w1.boarding.recap === '', JSON.stringify(w1.boarding || null));
  release(); await settle();
  check('⑤ 近况回来后照旧推断成「不带」', s.page.data.recapOn === false);
  // 下一次进来（同一台手机、新后端）：服务端那张就是上面写进去的（新后端收布尔值原样存）
  const A2 = petRow('pA', '团子', 'cat', w1.boarding);
  const s2 = boardingScene({ storage: s.wx._S, me: { pet: A2, pets: [A2] }, recap: { pA: '最近很乖' } });
  s2.page.onLoad({}); s2.page.onShow(); await settle(); s2.timers.run(); await settle();
  check('⑤ 下一次进来：开关仍是「不带」、写卡也不把近况送回去', s2.page.data.recapOn === false && !s2.writes.some((x) => x.boarding && x.boarding.recap), JSON.stringify(s2.writes));
}
{
  const s = boardingScene({ storage: {} });
  s.store.setBoarding('pA', { sel: {}, recapOff: true });
  check('⑤ 按宝贝分开：A 关了，B 不跟着关', s.store.getBoarding('pA').recapOff === true && !s.store.getBoarding('pB').recapOff);
}

// ───────── ⑥ M-DEEPLINK：?petId= ─────────
{
  const A = petRow('pA', '团子'); const B = petRow('pB', '豆豆', 'dog');
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A, B] } });
  s.page.onLoad({ petId: 'pB' }); await settle();
  check('⑥ 带自己宝贝的 petId：切到那只、当前宝贝也跟着换', s.page.data.pet.id === 'pB' && s.wx._S.mm_active_pet_id === 'pB');
}
{
  const A = petRow('pA', '团子');
  const s = boardingScene({ storage: { mm_active_pet_id: 'pA', mm_mypet: A }, me: { pet: A, pets: [A] } });
  s.page.onLoad({ petId: 'someone-else' }); await settle();
  check('⑥ 不是自己的 petId：不理，照旧是当前那只', s.page.data.pet.id === 'pA' && s.wx._S.mm_active_pet_id === 'pA');
}

// ───────── ⑦ care-5：问问 TA 不再多拉一次整张卡 ─────────
function askScene() {
  const wx = makeWx();
  const timers = makeTimers();
  let cardCalls = 0;
  const api = { getBoardingCard: () => { cardCalls++; return Promise.resolve({ ready: true, name: '豆豆', avatar: 'https://x/a.png', boarding: { owner: { phone: '13800000000', emergencyVet: '' } } }); } };
  let cfg = null;
  loadReal(MP + '/pages/care-ask/care-ask.js', { '/utils/api': api, '/utils/home-nav': { backOrHome: () => wx._calls.reLaunch.push({ url: 'home-nav' }) } },
    { wx, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, Page: (c) => { cfg = c; } });
  const page = instantiate(cfg);
  const listeners = {};
  page.getOpenerEventChannel = () => ({ on: (k, fn) => { listeners[k] = fn; } });
  return { page, timers, listeners, count: () => cardCalls, wx };
}
{
  const a = askScene();
  a.page.onLoad({ token: 'Tok123', from: 'card' });
  a.listeners.card({ token: 'Tok123', name: '豆豆', avatar: 'https://x/a.png', phone: '13800000000', emergencyVet: '宠医院 0571-1234567' });
  await settle();
  check('⑦ 从照护卡点进来：不再拉整张卡（后台不多记一次打开）', a.count() === 0 && a.page.data.ready === true && a.page.data.petName === '豆豆');
  check('⑦ 急诊电话照样从交过来的那份里抠出来', a.page._urgentPhone === '05711234567' && a.page._urgentLabel === '24h 急诊', a.page._urgentPhone);
  a.timers.run(); await settle();
  check('⑦ 等待计时器已撤，不会再补拉一次', a.count() === 0);
}
{
  const a = askScene();
  a.page.onLoad({ token: 'Tok123', from: 'card' });
  a.listeners.card({ token: 'Other', name: '别的卡' });
  a.timers.run(); await settle();
  check('⑦ 交过来的不是这张卡 → 不认，等一下自己拉', a.count() === 1 && a.page.data.petName === '豆豆');
}
{
  const a = askScene();
  a.page.onLoad({ token: 'Tok123' }); await settle();
  check('⑦ 扫码 / 链接直接进来：照旧拉一次', a.count() === 1 && a.page.data.ready === true && a.page._urgentPhone === '13800000000');
  a.page.onBack();
  check('⑦ 左上角 ‹ 走 backOrHome', a.wx._calls.reLaunch.some((x) => x.url === 'home-nav'));
}
{
  // care.js 那边：点「问问」时把名字 / 头像 / 电话交过去
  const wx = makeWx();
  let cfg = null;
  loadReal(MP + '/pages/care/care.js', {
    '/utils/api': {}, '/utils/field-chips': { careLabelFor: () => '' }, '/utils/petMedia': { pickAnim: () => '' },
    '/utils/personas': { getPersona: () => null }, '/utils/haptics': { lightTap: () => {} }, '/utils/care-note': {},
    '/utils/home-nav': { backOrHome: () => wx._calls.reLaunch.push({ url: 'home-nav' }) },
  }, { wx, setTimeout: () => 0, clearTimeout: () => {}, Page: (c) => { cfg = c; } });
  const page = instantiate(cfg);
  page.setData({ token: 'Tok123', name: '豆豆', avatar: 'https://x/a.png', b: { owner: { phone: '138', emergencyVet: '宠医院 0571' } } });
  page.onAskAI();
  const nav = wx._calls.navigateTo[0] || {};
  let emitted = null;
  nav.success && nav.success({ eventChannel: { emit: (k, v) => { emitted = { k, v }; } } });
  check('⑦ 照护卡页：带 from=card 进小助手，并把卡上那几样交过去', /care-ask\?token=Tok123&from=card$/.test(nav.url || '') && emitted && emitted.k === 'card' && emitted.v.phone === '138' && emitted.v.emergencyVet === '宠医院 0571' && emitted.v.token === 'Tok123', JSON.stringify({ url: nav.url, emitted }));
  nav.fail && nav.fail({});
  check('⑦ 页面叠满打不开 → 原地换成小助手页（它自己拉卡）', (wx._calls.redirectTo[0] || {}).url === '/pages/care-ask/care-ask?token=Tok123');
  page.onBack();
  check('⑧ 照护卡左上角 ‹ 走 backOrHome', wx._calls.reLaunch.some((x) => x.url === 'home-nav'));
}

// ───────── ⑧ 静态：care.wxml「身体」那格 ─────────
{
  const wxml = readFileSync(MP + '/pages/care/care.wxml', 'utf8');
  check('⑧ care.wxml：health 一行都没有时退回旧快照（careLine）', wxml.indexOf('wx:if="{{hasHealth && (healthRows.length || vetName || vetPhone)}}"') >= 0 && /<block wx:if="\{\{hasHealth && \(healthRows\.length \|\| vetName \|\| vetPhone\)\}\}">[\s\S]*?<\/block>\s*<view wx:elif="\{\{b\.careLine\}\}"/.test(wxml));
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
