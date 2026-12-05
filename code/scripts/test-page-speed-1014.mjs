/**
 *
 * 跑法：node scripts/test-page-speed-1014.mjs
 *   R 请求层：写（POST / PUT / DELETE）记时间；埋点、问候「看过了」水位不算
 *   M api 内存：getMeCached 等同一个在路上的、写过就重拉；getCached 合并 / 过期 / 写过重拉 / 失败不留
 *   P page-cache：按账号存取、fresh 认「写过」、changed 只交变了的
 *   A 「我的」：没快照摆骨架（不摆本机那只「没挂牌」的）、有快照先摆；第一屏几块一次摆好；不急的晚一步；回来不乱拉
 *   T 身份牌页：电话不拖住整页、没问到那行空着；先摆上一次的；回来不乱拉
 *   I 问候页：先摆上一次的（「新」去掉）；没有新的不推水位
 *   D 照顾 TA：本机一条都没有又没对过 → 骨架，不先摆「还没记过」；交接只问一次
 *   C 衣服「我想要」：三页一分钟内只问一次；点了「我想要」（写）再问；没问到不留
 *   H 首页 / 家人版首页：同一只第二遍不重发；/api/me 用刚拉过的；会动图下完才撤底图；家人版先摆上一次的、打卡一起发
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
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');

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
function page(cfg, log) {
  return Object.assign({}, cfg, { data: JSON.parse(JSON.stringify(cfg.data || {})), setData(p, cb) { if (log) log.push(Object.keys(p)); Object.keys(p).forEach((k) => { this.data[k] = p[k]; }); if (cb) cb(); } });
}
function fakeWx(extra = {}, mem = {}) {
  const calls = { nav: [], toast: [] };
  const wx = Object.assign({
    getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(mem, k) ? JSON.parse(JSON.stringify(mem[k])) : ''),
    setStorageSync: (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: (k) => { delete mem[k]; },
    navigateTo: (o) => calls.nav.push(o.url), reLaunch: (o) => calls.nav.push('relaunch:' + o.url), redirectTo: (o) => calls.nav.push('redirect:' + o.url),
    showToast: (o) => calls.toast.push(o.title),
    getWindowInfo: () => ({ statusBarHeight: 20, windowHeight: 667 }),
  }, extra);
  return { wx, calls, mem };
}
function deferred() { let res; let rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; }
// 可控的「最后一次写」：测 api / page-cache / clothing 时代替 request.js
const W = { at: 0 };
const lastWriteAt = () => W.at;

// ═══════ R 请求层 ═══════
section('R 请求层：写记时间，埋点 / 问候水位不算');
{
  const sent = [];
  const wx = { getStorageSync: () => '', cloud: { callContainer: (o) => { sent.push(o.path); return Promise.resolve({ statusCode: 200, data: {} }); } } };
  const rq = loadCjs('/utils/request.js', { './config': { USE_CLOUD: true, CLOUD_ENV: 'e', CLOUD_SERVICE: 's', API_BASE: '' } }, { wx }).exports;
  check('R 一开始没写过', rq.lastWriteAt() === 0);
  await rq.request('/api/me');
  check('R GET 不算写', rq.lastWriteAt() === 0);
  await rq.request('/api/events', { method: 'POST', data: {} });
  await rq.request('/api/social/inbox', { method: 'POST', data: { action: 'read' } });
  check('R 埋点、问候「看过了」不算写', rq.lastWriteAt() === 0);
  const t0 = Date.now();
  await rq.request('/api/pet/checkin', { method: 'POST', data: {} });
  check('R 打卡（POST）算写，记下时间', rq.lastWriteAt() >= t0);
}

// ═══════ M api 内存 ═══════
section('M api：/api/me 和几样只读的 60 秒内存');
function realApi() {
  const reqs = [];
  const gates = {};
  const request = (path) => { reqs.push(path); const g = gates[path]; return (g && g.length) ? g.shift().p : Promise.resolve({ path, pets: [] }); };
  const api = loadCjs('/utils/api.js', { './request': { request, lastWriteAt } }, { wx: fakeWx().wx }).exports;
  return { api, reqs, gates };
}
{
  W.at = 0;
  const { api, reqs, gates } = realApi();
  const d = deferred(); gates['/api/me'] = [d];
  const a = api.getMe(); const b = api.getMeCached();
  check('M 首页刚发的 /api/me 还在路上：别页 getMeCached 等同一个，不发第二个', reqs.filter((x) => x === '/api/me').length === 1);
  d.res({ pets: [{ id: 'p1' }] }); await a; await b;
  await api.getMeCached();
  check('M 回来之后 60 秒内再要：直接用', reqs.filter((x) => x === '/api/me').length === 1);
  W.at = Date.now() + 1;
  await api.getMeCached();
  check('M 之后发过写（记了一笔 / 建了宠物）：重拉', reqs.filter((x) => x === '/api/me').length === 2);
  W.at = 0;
}
{
  const { api, reqs, gates } = realApi();
  await api.getInviteInfoCached(); await api.getInviteInfoCached();
  check('M getCached：同一个地址 60 秒内只发一次', reqs.filter((x) => x === '/api/invite').length === 1);
  W.at = Date.now() + 1;
  await api.getInviteInfoCached();
  check('M getCached：写过就重拉', reqs.filter((x) => x === '/api/invite').length === 2);
  W.at = 0;
  const bad = deferred(); gates['/api/owner'] = [bad];
  const p1 = api.getOwnerContactCached(); bad.rej(new Error('net'));
  await p1.catch(() => {}); await wait(5);
  await api.getOwnerContactCached();
  check('M getCached：失败的不留着，下一次照常发', reqs.filter((x) => x === '/api/owner').length === 2);
  await api.getCheckins('p1'); await api.getCheckinsCached('p1');
  check('M 首页拉的打卡（getCheckins）照顾 TA 直接用（getCheckinsCached 不再发）', reqs.filter((x) => x.indexOf('/api/pet/checkin') === 0).length === 1);
  await api.getCheckins('p1');
  check('M 首页自己要打卡：照旧现拉（不吃缓存）', reqs.filter((x) => x.indexOf('/api/pet/checkin') === 0).length === 2);
  await api.myCoRaisedPets(); await api.myCoRaisedPets();
  check('M 家人名单（myCoRaisedPets）几页共用一次', reqs.filter((x) => x === '/api/pet/family?mine=1').length === 1);
  await api.familyForPet('X'); await api.familyForPet('X');
  check('M 🔴 进家人版首页用的 familyForPet 照旧每次现拉（被移出要马上知道）', reqs.filter((x) => x === '/api/pet/family?petId=X').length === 2);
}

// ═══════ P page-cache ═══════
section('P page-cache：按账号存取');
function realPC(mem) {
  const fw = fakeWx({}, mem);
  return loadCjs('/utils/page-cache.js', { './request': { lastWriteAt } }, { wx: fw.wx }).exports;
}
{
  const mem = { mm_user_id: 'u1' };
  const pc = realPC(mem);
  pc.write('k', { a: 1 });
  check('P 同一个账号存了读得回', pc.read('k') && pc.read('k').v.a === 1);
  mem.mm_user_id = 'u2';
  check('P 换了账号不认', pc.read('k') === null);
  delete mem.mm_user_id;
  pc.write('k2', { a: 1 });
  check('P 没有账号号就不存', !mem.mm_pc_k2);
  W.at = 0;
  check('P fresh：刚拉过、没写过 → 不用重拉', pc.fresh(Date.now() - 1000, 60000) === true);
  check('P fresh：超时了 → 要拉', pc.fresh(Date.now() - 70000, 60000) === false);
  W.at = Date.now() + 5;
  check('P fresh：之后写过 → 要拉', pc.fresh(Date.now(), 60000) === false);
  W.at = 0;
  const d = pc.changed({ data: { a: [1], b: 'x' } }, { a: [1], b: 'y', c: 1 });
  check('P changed：只交变了的几块', JSON.stringify(Object.keys(d)) === JSON.stringify(['b', 'c']));
}

// ═══════ A 「我的」 ═══════
section('A 「我的」：先摆上一次的 / 骨架；第一屏一次摆好；不急的晚一步');
const PETS = [
  { id: 'pA', name: '甲甲', avatar: 'a', animUnlocked: true },
  { id: 'pB', name: '乙乙', avatar: 'b' }, { id: 'pC', name: '丙丙', avatar: 'c' }, { id: 'pD', name: '丁丁', avatar: 'd' },
];
function profilePage(opts) {
  const o = opts || {};
  const mem = Object.assign({ mm_user_id: 'u1' }, o.mem || {});
  const fw = fakeWx({}, mem);
  const order = [];
  const me = o.me || deferred();
  const api = {
    getMeCached: () => { order.push('me'); return me.p; },
    getInviteInfoCached: () => { order.push('invite'); return Promise.resolve({ quotaLeft: 3, invitedCount: 1 }); },
    getPetTransfersCached: () => { order.push('transfer'); return Promise.resolve({ available: true }); },
    myCoRaisedPets: () => { order.push('family'); return Promise.resolve([{ petId: 'X9' }]); },
    familyForPetCached: (id) => { order.push('family:' + id); return Promise.resolve({ role: 'member', pet: { id, name: '豆丁', imageUrl: 'i' } }); },
  };
  const store = { getActivePetId: () => o.active || 'pA', getMyPet: () => ({ id: 'pA', name: '甲甲', avatar: 'a' }), getPetData: () => ({}) };
  const pc = realPC(mem);
  const { cfg } = loadCjs('/pages/profile/profile.js', { '/api': api, '/store': store, '/page-cache': pc, '/build-flags': { FAMILY_UI_ENABLED: true }, '/field-chips': { currentDueRecords: () => [] }, '/track': { track: () => {} } }, { wx: fw.wx });
  const log = [];
  const pg = page(cfg, log);
  return { pg, me, order, mem, log, calls: fw.calls };
}
{
  const t = profilePage();
  t.pg.onLoad();
  check('A 本机没有上一次的：先摆骨架（ready=false），不摆本机那一只（它不带「已挂牌」）', t.pg.data.ready === false && t.pg.data.ccList.length === 0 && t.pg.data.tagSum.show === false);
  t.pg.onShow();
  check('A 不急的三样还没发（等第一屏）', JSON.stringify(t.order) === '["me"]', JSON.stringify(t.order));
  t.log.length = 0;
  t.me.res({ pets: PETS, displayName: '' });
  await wait(20);
  const first = t.log[0] || [];
  check('A /api/me 回来：头部 + 我的宝贝 + 身份牌总览一次摆好（同一次 setData）', first.indexOf('ccList') >= 0 && first.indexOf('tagSum') >= 0 && first.indexOf('ready') >= 0, JSON.stringify(first));
  check('A 第一屏：4 只、「1 只挂上了」、甲甲带「已挂牌」', t.pg.data.ccList.length === 4 && t.pg.data.tagSum.title === '1 只挂上了' && t.pg.data.ccList[0].tagged === true);
  check('A 不急的三样（邀请名额 / 交接 / 一起照顾的）在第一屏之后一起发', t.order.indexOf('invite') > 0 && t.order.indexOf('transfer') > 0 && t.order.indexOf('family') > 0, JSON.stringify(t.order));
  check('A 晚一步的也回来了：「一起照顾的」、邀请名额', t.pg.data.coRaised.length === 1 && /3 个名额/.test(t.pg.data.invite.sub) && t.pg.data.transferAvailable === true);
  const snap = t.mem.mm_pc_profile;
  check('A 摆好的几块存成本机快照（按账号）；不存 openid', !!snap && snap.uid === 'u1' && snap.v.ccList.length === 4 && snap.v.coRaised.length === 1 && !/openid/i.test(JSON.stringify(snap)));
  // 回来：没写过、没超过 3 分钟 → 不拉
  t.order.length = 0;
  t.pg.onShow();
  check('A 从别的页回来：别处没写过、没超过 3 分钟 → 不重拉', t.order.length === 0);
  W.at = Date.now() + 1;
  t.pg.onShow();
  check('A 别处写过（绑了牌 / 建了宠物…）→ 回来重拉', t.order[0] === 'me');
  W.at = 0;

  // 第二次打开：先摆上一次的
  const t2 = profilePage({ mem: { mm_pc_profile: snap }, active: 'pC' });
  t2.pg.onLoad();
  check('A 第二次打开：一进来就是上一次的 4 只 + 总览卡 + 一起照顾的（不等网络）', t2.pg.data.ready === true && t2.pg.data.ccList.length === 4 && t2.pg.data.tagSum.show && t2.pg.data.coRaised.length === 1);
  check('A 「使用中」那只按本机记号重算（在首页切成了丙丙）', t2.pg.data.ccList.find((x) => x.active).id === 'pC');
  t2.pg.onShow();
  t2.log.length = 0;
  t2.me.res({ pets: PETS, displayName: '' });
  await wait(20);
  const changedKeys = [].concat(...t2.log);
  check('A 后台刷新回来、什么都没变：不再 set 那几块（不闪）', changedKeys.indexOf('ccList') < 0 && changedKeys.indexOf('tagSum') < 0, JSON.stringify(t2.log));

  // 离线
  const t3 = profilePage({ me: (() => { const d = deferred(); d.rej(new Error('net')); return d; })() });
  t3.pg.onLoad(); t3.pg.onShow(); await wait(20);
  check('A 没连上、本机没有上一次的：退回本机那一只（照旧）', t3.pg.data.ready === true && t3.pg.data.ccList.length === 1);
  const t4 = profilePage({ mem: { mm_pc_profile: snap }, me: (() => { const d = deferred(); d.rej(new Error('net')); return d; })() });
  t4.pg.onLoad(); t4.pg.onShow(); await wait(20);
  check('A 没连上、有上一次的：留着上一次的 4 只，不退成一只', t4.pg.data.ccList.length === 4);
  // /api/me 带着 sharedPets（v86 起的后台都有）：「一起照顾的」直接摆，不再另发家人名单 / 名字两轮
  const t5 = profilePage();
  t5.pg.onLoad(); t5.pg.onShow();
  t5.me.res({ pets: PETS, sharedPets: [{ id: 'S1', name: '小橘', imageUrl: 'si' }] });
  await wait(20);
  check('A /api/me 带着 sharedPets：「一起照顾的」直接用，不再问家人名单', t5.pg.data.coRaised.length === 1 && t5.pg.data.coRaised[0].name === '小橘' && t5.order.indexOf('family') < 0, JSON.stringify(t5.order));
  const w = noComments(read('/pages/profile/profile.wxml'));
  check('A 骨架：「我的宝贝」两行灰的 +「身份牌」一张灰卡，名字也先不摆', /wx:if="\{\{!ready\}\}" class="prof-group pf-skel"/.test(w) && /wx:if="\{\{!ready\}\}" class="prof-sec pf-skel"/.test(w) && /wx:if="\{\{ready\}\}" class="prof-name"/.test(w));
  check('A 「还没有你的宝贝」只在有数之后才可能出现（在 wx:else 那组里）', /<view wx:else class="prof-group">[\s\S]*还没有你的宝贝/.test(w));
}

// ═══════ T 身份牌页 ═══════
section('T 身份牌页：电话不拖住整页；先摆上一次的');
function tagsPage(mem, owner) {
  const fw = fakeWx({}, Object.assign({ mm_user_id: 'u1' }, mem || {}));
  const reqs = [];
  const request = (url) => { reqs.push(url); if (url === '/api/tag?mine=1') return Promise.resolve({ tags: [{ tag_id: 'T1', status: 'bound', pet_id: 'pA', bound_at: '2026-10-01T00:00:00Z' }] }); return Promise.resolve({}); };
  const api = { getMeCached: () => { reqs.push('me'); return Promise.resolve({ pets: PETS }); }, getOwnerContactCached: () => owner.p };
  const pc = realPC(fw.mem);
  const { cfg } = loadCjs('/pages/tags/tags.js', { '/request': { request }, '/api': api, '/store': {}, '/subscribe': { scanEverAccepted: () => false }, '/track': { track: () => {} }, '/page-cache': pc }, { wx: fw.wx });
  return { pg: page(cfg), reqs, mem: fw.mem };
}
{
  const owner = deferred();
  const t = tagsPage({}, owner);
  t.pg.onLoad(); t.pg.onShow();
  check('T 第一次进来：骨架（loading）', t.pg.data.loading === true);
  await wait(20);
  const row = () => ((t.pg.data.bound[0] || {}).rows || []).find((r) => r.k === 'call') || {};
  check('T 主人电话还没回来：整页已经摆出来了（不再三个全回来才摆）', t.pg.data.loading === false && t.pg.data.bound.length === 1);
  check('T 电话那行没问到之前空着（不先说「开着」再变「先留个电话」）', row().v === '', JSON.stringify(row()));
  owner.res({ contact: { phone: '' } });
  await wait(20);
  check('T 电话回来：那一行补上「先留个电话 ›」', row().v === '先留个电话 ›');
  check('T 「我」用的是 getMeCached（首页 / 「我的」刚拉过就直接用）', t.reqs.indexOf('me') >= 0);
  const n0 = t.reqs.length;
  t.pg.onShow();
  check('T 回来：没写过、没超过 3 分钟 → 不重拉', t.reqs.length === n0);
  const t2 = tagsPage({ mm_pc_tags: t.mem.mm_pc_tags }, deferred());
  t2.pg.onLoad();
  check('T 第二次打开：一进来就是上一次的卡（不是骨架）', t2.pg.data.loading === false && t2.pg.data.bound.length === 1);
  const tw = noComments(read('/pages/tags/tags.wxml'));
  check('T 骨架代替了「正在找你的身份牌…」', /wx:if="\{\{loading\}\}" class="tg-skel"/.test(tw) && !/正在找你的身份牌/.test(tw));
}

// ═══════ I 问候页 ═══════
section('I 问候页：先摆上一次的；没有新的不推水位');
{
  const mem = { mm_user_id: 'u1', mm_pc_inbox: { uid: 'u1', at: Date.now() - 999999, v: { items: [{ id: 'a', type: 'like', text: '旧的', isNew: true, avatars: [] }] } } };
  const fw = fakeWx({}, mem);
  const posts = [];
  const inbox = deferred();
  const api = { getInbox: () => inbox.p, readInbox: (k) => { posts.push(k); return Promise.resolve({}); } };
  const { cfg } = loadCjs('/pages/inbox/inbox.js', { '/api': api, '/page-cache': realPC(mem), '/build-flags': { SOCIAL_UI_ENABLED: true }, '/store': { getMyPet: () => null }, '/track': { track: () => {} } }, { wx: fw.wx, getApp: () => ({ globalData: {} }) });
  const pg = page(cfg);
  pg.onLoad();
  check('I 一进来就是上一次那几条（「新」那道标去掉，上次已经看过）', pg.data.items.length === 1 && pg.data.items[0].isNew === false);
  inbox.res({ items: [{ id: 'a', type: 'like', text: '旧的', isNew: false }] });
  await wait(20);
  check('I 一条新的都没有：不推「看过了」水位', posts.length === 0);
}

// ═══════ D 照顾 TA ═══════
section('D 照顾 TA：本机一条都没有又没对过 → 骨架');
{
  const pw = noComments(read('/pages/petdata/petdata.wxml'));
  const pd = read('/pages/petdata/petdata.js');
  check('D 骨架：服务器没回话、还不知道是哪只（以前一片空白）', /<block wx:if="\{\{!petId && !meReady\}\}">[\s\S]*?<view wx:else class="pd-skel">/.test(pw));
  check('D 骨架：本机这只一条都没有、也没对过（以前先摆「还没记过」再整页变）', /<block wx:elif="\{\{pdWait\}\}">\s*<view class="pd-skel">/.test(pw) && /if \(!this\.data\.meReady && !this\.data\.meErr && this\.data\.isAllEmpty && !this\._data\.hydratedAt\) this\.setData\(\{ pdWait: true \}\);/.test(pd));
  check('D 服务器那份回来 / 没连上：骨架收起', /if \(this\.data\.pdWait\) this\.setData\(\{ pdWait: false \}\);/.test(pd) && /meErr: true, pdWait: false/.test(pd));
  check('D /api/me 用刚拉过的（getMeCached）', /api\.getMeCached\(60000\)\.then\(\(me\) => \{/.test(pd));
  check('D 交接开没开：走 60 秒内存（以前一进来、服务器回来各问一次）', /api\.getPetTransfersCached/.test(pd));
  check('D 换手机时「每天的（打卡）」那行补一次（以前一直不出来）', /if \(this\._dailyLineFor !== petId\) this\._loadDailyLine\(petId\);/.test(pd));
}

// ═══════ C 衣服「我想要」 ═══════
section('C 衣服「我想要」：三页一分钟内只问一次');
{
  W.at = 0;
  const reqs = [];
  let fail = false;
  const request = (url, o) => { reqs.push([url, (o && o.method) || 'GET']); if (fail && !(o && o.method)) return Promise.reject(new Error('net')); return Promise.resolve({ items: [] }); };
  const fw = fakeWx();
  const c = loadCjs('/utils/clothing.js', { './request': { request, lastWriteAt }, './track': { track: () => {} } }, { wx: fw.wx }).exports;
  await c.syncWanted(); await c.syncWanted(); await c.syncWanted();
  const gets = () => reqs.filter((r) => r[1] === 'GET').length;
  check('C 商店 → 4 件 → 一件：只问一次', gets() === 1);
  W.at = Date.now() + 1;
  await c.syncWanted();
  check('C 点过「我想要」（写）之后再进：重问', gets() === 2);
  W.at = Date.now() + 2;
  fail = true;
  await c.syncWanted();
  fail = false;
  await c.syncWanted();
  check('C 没问到的不留着：下一页照常再问', gets() === 4);
  W.at = 0;
}

// ═══════ H 首页 / 家人版首页（真文件里的写法）═══════
section('H 首页 / 家人版首页');
{
  const pj = read('/pages/pet/pet-page.js');
  check('H /api/me 用首页 / 别页刚拉过的（getMeCached）', /api\.getMeCached\(60000\)\s*\.then\(\(me\) => \{\s*\/\/ 会动版上限/.test(pj));
  check('H 同一次加载里同一只第二遍（本机先摆 → 服务器回来）：打卡、动态、铃铛不重发', /const again = !isDemo && !!\(pet && pet\.id\) && this\._homeAppliedFor === pet\.id;/.test(pj)
    && /if \(!again\) this\.loadDailyPosts\(pet\.id, pet\.name\);/.test(pj) && /if \(!again\) this\._loadCheckins\(pet\.id\);/.test(pj) && /if \(!again\) this\._armBell\(\);/.test(pj));
  check('H 头顶那句第二遍不换（以前一进来换三四回）', /bubble: \(again && this\.data\.bubble\) \|\|/.test(pj));
  check('H 每次加载开头清掉「摆过哪只」', /this\._homeAppliedFor = ''; \/\/ 这一次加载里摆过哪只/.test(pj));
  check('H 回来时打卡格：写过或隔了 1 分钟以上才拉', /if \(!pageCache\.fresh\(this\._ckAt, 60000\)\) this\._loadCheckins\(shownPet\.id\);/.test(pj));
  check('H 会动图：2.5 秒还没好先问图下完没有（getImageInfo），下完才撤底图；最晚 12 秒', /wx\.getImageInfo\(\{ src, success: ready, fail\(\) \{\} \}\)/.test(pj) && /this\._animReadyCap = setTimeout\(ready, 12000\);/.test(pj));
  check('H 家人版：今天的打卡和家人信息一起发（不再串着等）', /const ckP = api\.getCheckins\(petId\);[\s\S]{0,200}this\._famCkEarly = \{ petId, p: ckP \};[\s\S]{0,400}api\.familyForPet\(petId\)\.then/.test(pj));
  check('H 🔁 家人版：一起发出去的那一个只用一次（以前第二遍摆又拿空的去现发，第二次打开打卡请求两次）', /if \(early && early\.petId === pet\.id && !early\.used\) \{/.test(pj));
  const dj = read('/pages/daily/daily.js');
  check('H 日常：一起养的那几只先用 /api/me 带的 sharedPets（不再另发家人名单 / 名字两轮）', /if \(Array\.isArray\(me\.sharedPets\)\) \{/.test(dj));
  check('H 家人版：先摆上一次的（快照），只摆、不灌进本机记录机', /this\.applyFamilyPet\(snap\.v\.pet, snap\.v\.me \|\| null, true\);/.test(pj) && /if \(!fromSnap\) \{ try \{ if \(pet && pet\.id\) petRecords\.seedFromServer/.test(pj));
  check('H 家人版：后台说不是家人 → 快照删掉再回首页；没连上、已经摆着上一次的 → 留着', /if \(st === 403 \|\| st === 404 \|\| st === 410\) \{ pageCache\.drop\(snapKey\); this\._familyGone\(\); return; \}/.test(pj)
    && /if \(this\.data\.familyView && this\.data\.pet && this\.data\.pet\.id === petId\) return;/.test(pj));
  check('H 一起照顾的那几只名字头像走 60 秒内存（「我的」刚问过就不再问）', /api\.familyForPetCached\(pid\)/.test(pj));
  check('H 一起照顾的：先用 /api/me 带的 sharedPets（等 loadPet 那一个），老后台没有才另问', /api\.getMeCached\(60000\)\.then\(\(me\) => \(\(me && Array\.isArray\(me\.sharedPets\)\) \? me\.sharedPets : null\)\)/.test(pj));
  check('H 今天的打卡：先摆今天上一次拉到的那一排（昨天的不认），回来再换', /if \(c && c\.v && c\.v\.on === benchUtil\.todayStr\(\) && c\.v\.r\) \{ this\._ckFor = petId; this\._applyBoard\(c\.v\.r\); \}/.test(pj) && /pageCache\.write\(ckKey, \{ on: benchUtil\.todayStr\(\), r \}\);/.test(pj));
  check('H 打卡没连上、已经摆着今天上一次的：留着（404 才收起）；换一只重新摆', /if \(\(e && e\.status === 404\) \|\| this\._ckFor !== petId\) this\.setData\(\{ checkins: \[\], checkinSettings: null \}\);/.test(pj) && /this\._ckFor = ''; \/\/ 换了一只/.test(pj));
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
