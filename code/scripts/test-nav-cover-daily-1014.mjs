/**
 *
 * 跑法：node scripts/test-nav-cover-daily-1014.mjs
 *   A 日常「写一条」：宠物名单没回来不带去建档；回来了自动接着走；只有服务器说一只都没有才去建档
 *   B 日常快一点：先出本机缓存（按账号认）、onShow 不再每次重拉、补页 2 轮、骨架占位、「我」用刚拉过的那份
 *   C 同类「数据没回来就乱跳」：底栏聊天 / 问候页 / 名片夹先问服务器；写一条页、AI 小助手、照顾 TA 页没连上不当成没有宝贝
 *   D 首页冷启动本机没记号：先问服务器，有宝贝换成「进 X 的主页」；没回话前点了等它
 *   E 封面让开按钮：按钮那一摞的顶量出来，名牌 / 脚摆到它上面，宠物按抬高的量缩
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const section = (t) => console.log('\n── ' + t);
const read = (rel) => readFileSync(MP + rel, 'utf8');
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function loadCjs(rel, requireMap = {}, globals = {}) {
  let cfg = null;
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, isNaN, isFinite, Promise, setTimeout, clearTimeout, RegExp, Error, parseInt, parseFloat, encodeURIComponent, decodeURIComponent },
    { Page: (c) => { cfg = c; }, Component: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }) }, globals);
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (key) return requireMap[key];
    return new Proxy({}, { get: () => () => undefined });
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return { exports: box.module.exports, cfg };
}
function page(cfg, extra) {
  return Object.assign({}, cfg, { data: JSON.parse(JSON.stringify(cfg.data || {})), setData(p, cb) { Object.keys(p).forEach((k) => { this.data[k] = p[k]; }); if (cb) cb(); } }, extra || {});
}
function fakeWx(extra = {}) {
  const mem = {};
  const calls = { nav: [], relaunch: [], toast: [], loading: 0 };
  const wx = Object.assign({
    getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(mem, k) ? JSON.parse(JSON.stringify(mem[k])) : ''),
    setStorageSync: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: (k) => { delete mem[k]; },
    navigateTo: (o) => calls.nav.push(o.url),
    redirectTo: (o) => calls.nav.push('redirect:' + o.url),
    reLaunch: (o) => calls.relaunch.push(o.url),
    showToast: (o) => calls.toast.push(o.title),
    showLoading: () => { calls.loading++; }, hideLoading: () => {},
    vibrateShort: () => {},
    getWindowInfo: () => ({ statusBarHeight: 20, windowHeight: 667 }),
  }, extra);
  return { wx, calls, mem };
}
function deferred() { let res; const p = new Promise((r) => { res = r; }); return { p, res }; }

// ═══════ A 日常「写一条」 ═══════
section('A 日常「写一条」：宠物名单没回来不带去建档');
function dailyPage(api, wxExtra) {
  const fw = fakeWx(wxExtra);
  const { cfg } = loadCjs('/pages/daily/daily.js', { '/api': api, '/track': { track: () => {} } }, { wx: fw.wx });
  return Object.assign({ pg: page(cfg) }, fw);
}
{
  const me = deferred();
  const api = { getMeCached: () => me.p, myCoRaisedPets: () => Promise.resolve([]), getPetPosts: () => Promise.resolve({ items: [], nextBefore: null }), getPetLogs: () => Promise.resolve({ logs: [], hasMore: false }) };
  const { pg, calls } = dailyPage(api);
  pg.onLoad({});
  pg.onShow();
  pg.onWrite();
  check('A 名单没回来点「写一条」：不跳建档，说一句稍等', calls.nav.length === 0 && /稍等/.test(calls.toast[0] || ''), JSON.stringify(calls));
  me.res({ pets: [{ id: 'p1', name: '甲甲' }] });
  await wait(50);
  check('A 名单回来了：自动接着进写一条页（这只）', calls.nav.length === 1 && /post-new\?petId=p1/.test(calls.nav[0]), calls.nav[0]);

  const { pg: pg2, calls: c2 } = dailyPage({ getMeCached: () => Promise.resolve({ pets: [] }), myCoRaisedPets: () => Promise.resolve([]) });
  pg2.onLoad({});
  await wait(50);
  pg2.onWrite();
  check('A 服务器明确说一只都没有（noPet）：才去建档', pg2.data.noPet === true && c2.nav[0] === '/pages/create/create', JSON.stringify(c2.nav));

  const { pg: pg3, calls: c3 } = dailyPage({ getMeCached: () => Promise.reject(new Error('x')), myCoRaisedPets: () => Promise.resolve([]) });
  pg3.onLoad({});
  pg3.onWrite();
  await wait(50);
  check('A 没连上：不去建档，说没连上（等着的那下也清掉）', c3.nav.length === 0 && pg3.data.netErr === true && c3.toast.some((t) => /没连上/.test(t)), JSON.stringify(c3));
  const dw = read('/pages/daily/daily.wxml');
  check('A 按钮名单没回来时浅一点（is-wait），还能点', /class="dl-write \{\{petsReady \? '' : 'is-wait'\}\}" catchtap="onWrite"/.test(dw));
}

// ═══════ B 日常快一点 ═══════
section('B 日常：先出本机缓存、不重复拉、补页 2 轮、骨架占位');
{
  const src = read('/pages/daily/daily.js');
  check('B 自动补页 2 轮', /const AUTO_FILL_ROUNDS = 2;/.test(src));
  let meCalls = 0;
  const api = { getMeCached: () => { meCalls++; return deferred().p; }, getMe: () => { throw new Error('不该调不带缓存的 getMe'); }, myCoRaisedPets: () => Promise.resolve([]) };
  const { pg, mem, wx } = dailyPage(api);
  mem.mm_user_id = 'u1';
  mem.mm_daily_cache_v1 = { uid: 'u1', at: 1, pets: [{ id: 'p1', name: '甲甲', role: 'owner' }], rows: [{ kind: 'day', key: 'd:今天', label: '今天' }, { kind: 'post', key: 'p:1', text: '假数据' }] };
  pg.onLoad({});
  check('B 有本机缓存：一进来先摆上一次那屏、名单就算回来了（写一条直接能走）', pg.data.rows.length === 2 && pg.data.petsReady === true && pg._pets.length === 1);
  check('B 「我」用 getMeCached（首页刚拉过就不再拉）', meCalls === 1);
  const { pg: pgX, mem: memX } = dailyPage(api);
  memX.mm_user_id = 'u2';
  memX.mm_daily_cache_v1 = mem.mm_daily_cache_v1;
  pgX.onLoad({});
  check('B 换了账号：不认上一个账号的缓存', pgX.data.rows.length === 0 && pgX.data.petsReady === false);
  // _render 存缓存（只存「全部」那一屏）
  const { pg: pg2, mem: m2 } = dailyPage({ getMeCached: () => Promise.resolve({ pets: [{ id: 'p1', name: '甲甲' }] }), myCoRaisedPets: () => Promise.resolve([]),
    getPetPosts: () => Promise.resolve({ items: [{ id: 'a', petId: 'p1', createdAt: new Date().toISOString(), text: '假的一条' }], nextBefore: null }), getPetLogs: () => Promise.resolve({ logs: [], hasMore: false }) });
  m2.mm_user_id = 'u9';
  pg2.onLoad({});
  await wait(60);
  const c = m2.mm_daily_cache_v1;
  check('B 拉回来以后存进本机（按账号、带宠物名单）', !!c && c.uid === 'u9' && c.pets.length === 1 && c.rows.some((r) => r.key === 'p:a'));
  // onShow：刚拉过、没写没点 → 不重拉
  let loads = 0;
  pg2.load = () => { loads++; return Promise.resolve(); };
  pg2.onShow(); pg2.onShow();
  check('B 刚拉过、没写没点：回到这一页不重拉', loads === 0);
  pg2._dirty = true; pg2.onShow();
  check('B 写过一条 / 点进过一条（_dirty）：回来刷新一次', loads === 1 && pg2._dirty === false);
  pg2._loadedAt = Date.now() - 4 * 60 * 1000; pg2.onShow();
  check('B 离上次超过 3 分钟：回来刷新', loads === 2);
  const { pg: pg0, mem: m0 } = dailyPage({ getMeCached: () => Promise.resolve({ pets: [] }), myCoRaisedPets: () => Promise.resolve([]) });
  m0.mm_user_id = 'u9'; m0.mm_daily_cache_v1 = c;
  pg0.onLoad({});
  await wait(50);
  check('B 一只都没有：缓存清掉（下次不先摆「有宝贝」那屏）', !m0.mm_daily_cache_v1);
  // 「TA 回的一句」：后台不带名字 → 用这条那只的名字；拿不到就不写「：」
  const { pg: pr } = dailyPage({ getMeCached: () => Promise.resolve({ pets: [{ id: 'p1', name: '甲甲' }] }), myCoRaisedPets: () => Promise.resolve([]),
    getPetPosts: () => Promise.resolve({ items: [{ id: 'r1', petId: 'p1', createdAt: new Date().toISOString(), text: '假的', petReply: '假的回话' }], nextBefore: null }), getPetLogs: () => Promise.resolve({ logs: [], hasMore: false }) });
  pr.onLoad({});
  await wait(60);
  const rr = pr.data.rows.find((r) => r.key === 'p:r1');
  check('B 「TA 回的一句」后台不带名字：用这条那只的名字（不再「：」前面空着）', !!rr && rr.replyBy === '甲甲', JSON.stringify(rr && rr.replyBy));
  const dw = read('/pages/daily/daily.wxml');
  check('B 名字拿不到就连「：」一起不写', /<text wx:if="\{\{item\.replyBy\}\}" class="dl-reply-n">/.test(dw));
  check('B 骨架：第一次进来还没有任何一条时摆两张灰卡', /wx:if="\{\{loading && !rows\.length && !netErr\}\}"/.test(dw) && /class="dl-card dl-skel"/.test(dw));
  // api.getMeCached 真文件
  let req = 0;
  const realApi = loadCjs('/utils/api.js', { './request': { request: () => { req++; return Promise.resolve({ pets: [] }); }, lastWriteAt: () => 0 } }, { wx: fakeWx().wx }).exports;
  await realApi.getMe(); await realApi.getMeCached(); await realApi.getMeCached(60000);
  check('B api.getMeCached：60 秒内拉过就不再拉（真文件）', req === 1);
  await realApi.getMeCached(0);
  check('B api.getMeCached(0)：要最新的照旧拉', req === 2);
}

// ═══════ C 同类：先问服务器 / 没连上不当成没有 ═══════
section('C 同类「数据没回来就乱跳」');
function petCheck(meResult) {
  const fw = fakeWx();
  const api = { getMeCached: () => (meResult instanceof Error ? Promise.reject(meResult) : Promise.resolve(meResult)) };
  const mod = loadCjs('/utils/pet-check.js', { './api': api }, { wx: fw.wx }).exports;
  return Object.assign({ mod }, fw);
}
{
  const a = petCheck({ pets: [{ id: 'p1' }] }); const b = petCheck({ pets: [] }); const c = petCheck(new Error('x'));
  check('C pet-check：有宝贝 / 一只都没有 / 没连上 分得清', (await a.mod.check()) === 'has' && (await b.mod.check()) === 'none' && (await c.mod.check()) === 'offline');
  let hasCb = 0;
  await a.mod.goCreateIfNone('/pages/create/create?from=x', () => { hasCb++; });
  await b.mod.goCreateIfNone('/pages/create/create?from=x');
  await c.mod.goCreateIfNone('/pages/create/create?from=x');
  check('C 只有服务器说一只都没有才去建档；有就交回去；没连上说一句', a.calls.nav.length === 0 && hasCb === 1 && b.calls.nav[0] === '/pages/create/create?from=x' && c.calls.nav.length === 0 && /没连上/.test(c.calls.toast[0] || ''));

  // 底栏聊天（真组件文件）
  const tab = (r) => {
    const fw = fakeWx();
    const { cfg } = loadCjs('/components/tabbar/tabbar.js', { '/home-nav': { hasLocalPetHint: () => false, goMyHome: () => {} }, '/pet-check': { check: () => Promise.resolve(r) } }, { wx: fw.wx });
    const comp = Object.assign({ data: { talkUrl: '' }, triggerEvent: () => {} }, cfg.methods || {});
    return { comp, calls: fw.calls };
  };
  const t1 = tab('has'); t1.comp.onTalk(); await wait();
  const t2 = tab('none'); t2.comp.onTalk(); await wait();
  const t3 = tab('offline'); t3.comp.onTalk(); await wait();
  check('C 底栏「聊天」本机没记号：服务器有宝贝→聊天页，没有→建档，没连上→说一句', t1.calls.nav[0] === '/pkg-social/assistant/assistant' && t2.calls.nav[0] === '/pages/create/create' && t3.calls.nav.length === 0 && /没连上/.test(t3.calls.toast[0] || ''), JSON.stringify([t1.calls.nav, t2.calls.nav, t3.calls.toast]));

  // 问候页 / 名片夹：先问服务器
  const ib = read('/pages/inbox/inbox.js'); const so = read('/pkg-social/social/social.js');
  check('C 问候页「做一张主页」、名片夹「做一张主页」：先问服务器（有宝贝就换成送出我的主页）', /onCreatePet\(\) \{[\s\S]{0,120}pet-check'\)\.goCreateIfNone\('\/pages\/create\/create\?from=inbox'/.test(ib) && /onCreatePet\(\) \{[\s\S]{0,120}pet-check'\)\.goCreateIfNone\('\/pages\/create\/create\?from=social'/.test(so) && !/wx\.navigateTo\(\{ url: '\/pages\/create\/create\?from=(inbox|social)' \}\)/.test(ib + so));

  // 写一条页的宠物切换：没连上不判无宠（真组件文件）
  const fw = fakeWx();
  const { cfg: sw } = loadCjs('/components/pet-switcher/pet-switcher.js', { '/request': { request: () => Promise.reject(new Error('net')) }, '/store': { getActivePetId: () => '', getMyPet: () => null } }, { wx: fw.wx });
  const comp = Object.assign({ data: Object.assign({}, (sw.data || {})), setData(p) { Object.assign(this.data, p); }, triggerEvent: () => {} }, sw.methods || {});
  comp._load();
  await wait();
  check('C 写一条页：没连上、本机也没记号 → 不换成「去创建我的宝贝」，说没连上', comp.data.noPet === false && fw.calls.toast.some((t) => /没连上/.test(t)), JSON.stringify(comp.data));

  const as = read('/pkg-social/assistant/assistant.js'); const aw = read('/pkg-social/assistant/assistant.wxml');
  check('C AI 小助手：没连上、本机也没宠物 → 「刚才没连上 · 再试一次」（不是「你还没有自己的宝贝」）',
    /if \(this\.data\.petId\) \{ this\._openLocal\(\); this\.start\(\); \} else this\.setData\(\{ netErr: true \}\);/.test(as) && /wx:if="\{\{netErr && !noPet && !petId\}\}"[^>]*bindtap="onRetryMe"/.test(aw));
  const pd = read('/pages/petdata/petdata.js'); const pw = read('/pages/petdata/petdata.wxml');
  check('C 照顾 TA：服务器回话之前不先摆「去创建」，没连上摆「再试一次」',
    /<block wx:if="\{\{!petId && !meReady\}\}">[\s\S]{0,160}wx:if="\{\{meErr\}\}"[^>]*bindtap="onRetryMe"/.test(pw) && /<block wx:elif="\{\{!petId\}\}">\s*<view class="pd-card no-pet">/.test(pw)
    && /this\.setData\(\{ meReady: true, meErr: false, pdWait: false \}\);\s*\}\)\.catch\(\(\) => \{ this\.setData\(\{ meErr: true, pdWait: false \}\); \}\)/.test(pd)); // pdWait：10-14 骨架
}

{
  const pj = read('/pages/pet/pet-page.js');
  const fam = (pj.match(/loadFamilyPet\(petId, fromJoin\) \{[\s\S]*?\n  \},\n/) || [''])[0];
  check('C 家人版首页：只有后台明确说不是家人 / 没这只（403 / 404 / 410）才回首页；没连上留在遮罩上「点一下再试」',
    /if \(st === 403 \|\| st === 404 \|\| st === 410\) \{ (pageCache\.drop\(snapKey\); )?this\._familyGone\(\); return; \}/.test(fam) && /this\._loadFailed = true;\s*this\.setData\(\{ bootTip: '刚才没连上，点一下再试' \}\);/.test(fam)
    && /if \(this\._familyRetryId\) \{ const id = this\._familyRetryId; this\._familyRetryId = ''; this\.loadFamilyPet\(id\); return; \}/.test(pj));
}

// ═══════ D 首页冷启动：先问服务器 ═══════
section('D 首页冷启动、本机没记号：先问服务器');
function homePage(meP) {
  const fw = fakeWx();
  // 10-19：封面页 _askServerPet 改走 setMyPetLite（真文件里它也是整理一下再调 setMyPet），假 store 跟着补上
  const store = { setMyPet: (p) => { fw.mem.mm_pet_id = p.id; }, setMyPetLite: (p) => store.setMyPet({ id: p.id, name: p.name }) };
  const { cfg } = loadCjs('/pages/home/home.js', { '/utils/api': { getMeCached: () => meP }, '/store': store, '/single-page': { blockIfSinglePage: () => false }, '/entry-gate': { blocked: () => false, PAGE: '/pkg-shop/entry/entry' } }, { wx: fw.wx });
  const pg = page(cfg);
  pg._fitStage = () => {};
  return Object.assign({ pg }, fw);
}
{
  const d1 = deferred();
  const h = homePage(d1.p);
  h.pg._serverPet = h.pg._askServerPet();
  h.pg.onCreatePet();
  check('D 服务器还没回话就点主按钮：先等，不去建档', h.calls.nav.length === 0 && h.calls.relaunch.length === 0 && h.calls.loading === 1);
  d1.res({ pets: [{ id: 'p1', name: '甲甲' }] });
  await wait(30);
  check('D 回话说有宝贝：进宠物房；按钮换成「进 甲甲 的主页」、本机记号补上', h.calls.relaunch[0] === '/pages/pet/pet' && h.pg.data.ctaText === '进甲甲的主页' && h.pg._ctaGoPet === true && h.mem.mm_pet_id === 'p1');
  const h2 = homePage(Promise.resolve({ pets: [] }));
  h2.pg._serverPet = h2.pg._askServerPet(); await wait();
  h2.pg.onCreatePet();
  check('D 服务器说一只都没有：照旧去建档', h2.calls.nav[0] === '/pages/create/create');
  let n = 0;
  const h3 = homePage(null);
  h3.pg._askServerPet = function () { n++; return Promise.resolve('offline').then((r) => { this._serverPetDone = true; this._serverPetResult = r; return r; }); };
  h3.pg._serverPet = h3.pg._askServerPet(); await wait();
  h3.pg.onCreatePet(); await wait();
  check('D 没连上：点的时候再问一次，还是没连上就说一句，不去建档', n === 2 && h3.calls.nav.length === 0 && h3.calls.toast.some((t) => /没连上/.test(t)));
  const hs = read('/pages/home/home.js');
  check('D 只在冷启动（不带参数）、本机没记号时问——朋友卡片 / 扫码进来的照旧', /if \(!hasPet && coldStart\) this\._serverPet = this\._askServerPet\(\);/.test(hs));
}

// ═══════ E 封面让开按钮 ═══════
section('E 封面：名牌和宠物脚摆到按钮上面');
{
  const hs = read('/pages/home/home.js');
  const m = hs.match(/const HEAD = [^\n]*\nfunction fitStageStyle\(H, ctaFromBottom, nameH, subBottom\) \{[\s\S]*?\n\}\n/);
  const box = { out: null, Math };
  vm.runInNewContext(m[0] + '\nout = fitStageStyle;', box);
  const fit = box.out;
  const parse = (s) => Object.fromEntries(s.split(';').filter(Boolean).map((kv) => { const [k, v] = kv.split(':'); return [k, parseFloat(v)]; }));
  const s667 = parse(fit(667, 171, 32));
  check('E 375×667（按钮顶离底 171）：名牌在按钮上面 6px、脚在名牌上面、宠物缩一点', s667['--name-bottom'] === 177 && s667['--pet-foot'] >= 177 + 32 && s667['--hero-h'] < 364 && s667['--hero-h'] >= 364 * 0.82, JSON.stringify(s667));
  check('E 390×844、按钮那一摞是平常高度：名牌 21vh 本来就在按钮上面 6px，不改', fit(844, 171, 32) === '');
  const s844 = parse(fit(844, 205, 32)); // 「马上带你进 X 的主页」那句出来，那一摞高了 34
  check('E 390×844、那一摞变高（自动进主页那句出来）：名牌跟着抬到按钮上面 6px，脚在名牌上面', s844['--name-bottom'] === 211 && s844['--pet-foot'] >= 211 + 32, JSON.stringify(s844));
  check('E 430×932：按钮本来就碰不到，什么都不改', fit(932, 171, 32) === '');
  check('E 宠物最多缩到 78%（再小就看不清了）', parse(fit(500, 171, 32))['--hero-h'] === Math.round(364 * 0.78) && parse(fit(500, 171, 32, 189))['--hero-h'] === Math.round(364 * 0.78));
  // 🔁 10-14 第二版：1.3.6 截图 375×667 宠物耳朵尖压着副标第二行（副标底边离屏顶 189，实测）
  const head = (H, st, subBottom) => H - st['--pet-foot'] - (364 - 24 - 364 * 0.05) * (st['--hero-h'] / 364);
  const e667 = parse(fit(667, 171, 32, 189));
  check('E 🔁 375×667 量了副标：头顶在副标底边下面 ≥3px（以前只看按钮，头顶在 169，压着 168–189 那行）', head(667, e667, 189) >= 189 + 3 && e667['--pet-foot'] === s667['--pet-foot'] && e667['--hero-h'] < s667['--hero-h'], JSON.stringify(e667) + ' 头顶 ' + head(667, e667, 189).toFixed(1));
  check('E 🔁 375×667：只再缩一点点（≥ 80%），脚还踩在原来的位置', e667['--hero-h'] >= 364 * 0.8);
  check('E 🔁 390×844 副标在 215：头顶本来就碰不到，照旧不改', fit(844, 171, 32, 215) === '');
  check('E 🔁 量不到副标（传 0）：照只看按钮那套算', fit(667, 171, 32, 0) === fit(667, 171, 32));
  check('E 🔁 _fitStage 量了副标（.landing-sub）传进去', /\.select\('\.landing-sub'\)\.boundingClientRect\(\)/.test(hs) && /fitStageStyle\(H, H - cta\.top, \(nm && nm\.height\) \|\| 32, \(sub && sub\.height && sub\.bottom\) \|\| 0\)/.test(hs));
  const hw = read('/pages/home/home.wxml');
  check('E 量出来的写在 .landing 上（CSS 变量往下传给舞台）；按钮那一摞变高时再量', /<view class="landing" style="padding-top:\{\{navTop\}\}px;\{\{stageFit\}\}">/.test(hw) && /onReady\(\) \{ this\._fitStage\(\); \}/.test(hs) && (hs.match(/\(\) => this\._fitStage\(\)\)/g) || []).length >= 3);
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
