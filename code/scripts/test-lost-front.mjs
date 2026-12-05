/**
 * 记录同步不再盖掉服务器 + 走丢求助存上才说存上（2026-09-19 · M-DATA-OVERWRITE / M-LOST-SYNC / USER-2 / petdata-12 / visitor-5）
 *   —— 吃真文件的单测（vm 沙盒跑小程序源码；服务器那一侧用真的 lib/pet-profile.js cleanProfile，按线上 v98 的
 *      「profile 第一层整块替换、没有 mergeLostForPatch」来模拟——前端要在老后端上照样安全）
 *
 * 跑法：node scripts/test-lost-front.mjs
 *
 *   ① 新手机（本机空）在首页记一笔体重：不先推空底子；拉到服务器那份合并后再推；只推 health；疫苗 / 用药 / 账本 / 医院 / 走丢电话 / 扫牌拨号全在
 *   ② 拉不到服务器：一个字都不往外推，手机上留着，提示「刚才没连上…」；连上后自动补上
 *   ③ 本机是旧的（老版本 dirty）：按条目合并，别的手机新记的留着
 *   ④ 没对过时删一条：合并时不复活；日常记录永远不带 lost（谁在 mutate 里改 lost 都不算数）
 *   ⑤ 「TA 回来了」之后再记一笔：走丢不会被推回开着；本机那份跟着关
 *   ⑥ saveLost：底子用服务器最新那份（扫牌拨号不被翻回开）；四种失败分得清；超时后不再信缓存
 *   ⑦ 慢回来的旧快照不顶掉刚推上去的；退出登录删了本机那份 → 自动变回「没对过」
 *   ⑧ lost-window：到点后 7 天内才问「TA 回来了吗」、失败文案不给假保证
 *   ⑨ 资料页：半屏预设开 + 什么都没改关掉不追问；从没开到开要确认；存上才关半屏；扫牌拨号开关；到点自动关的显示；主人信息从服务器补
 *   ⑩ 宠物房：到点自动关的红条 +「回来了」；从资料页回来红条立刻对上
 *   ⑪ AI 助手：灌数据 / 写档案都走 pet-records
 *   ⑫ 静态：朋友页「帮我回家」整组在照片墙之前、if/elif 链拆开、封面小条；三页 WXML 绑的方法都在；标签配平
 *   ⑭ 2026-10-20（1.4.2 A）走丢开着却没留电话：首页 / 照顾 TA 页红条下面一行「填个电话，捡到的人能直接打给你 ›」，点了打开走丢半屏停在电话那一格；只留微信时红条说「微信正在对外公开」
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { cleanProfile } from '../lib/pet-profile.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const clone = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

// 小程序的 CommonJS 文件用 vm 跑（根目录 package.json 是 ESM，直接 require 拿不到导出——见 memory node-esm-cannot-require-mp-cjs）。
function loadCjs(rel, requireMap = {}, globals = {}) {
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, isNaN, Promise, setTimeout, clearTimeout, parseInt, parseFloat, RegExp, Error }, globals);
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

const PID = 'pet-1';
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

// 一套全新的：假 wx（本地存储会序列化，跟真机一样）+ 真 store + 假服务器（v98 口径）+ 真 pet-records
function setup(serverProfile, localPetData, opts = {}) {
  const S = {};
  const toasts = [];
  const modals = [];
  const wx = {
    getStorageSync: (k) => (k in S ? clone(S[k]) : ''),
    setStorageSync: (k, v) => { S[k] = clone(v); },
    removeStorageSync: (k) => { delete S[k]; },
    showToast: (o) => toasts.push(o.title),
    showLoading: () => {}, hideLoading: () => {},
    showModal: (o) => { modals.push(o); if (o.success) o.success({ confirm: !!wx._confirm }); },
    vibrateShort: () => {},
    _confirm: true,
  };
  const srv = { profile: clone(serverProfile || {}), patches: [], getMeFail: false, patchFail: null, owner: null, getMeCalls: 0 };
  const api = {
    getMe: () => {
      srv.getMeCalls++;
      if (srv.getMeFail) return Promise.reject(new Error('request:fail'));
      return Promise.resolve({ pets: [{ id: PID, name: '图图', species: 'dog', breed: '柯基', profile: clone(srv.profile) }] });
    },
    updatePet: (id, payload) => {
      srv.patches.push(clone(payload));
      if (srv.patchFail) return Promise.reject(srv.patchFail);
      const cleaned = cleanProfile(payload.profile);
      if (cleaned) srv.profile = Object.assign({}, srv.profile, cleaned); // v98：profile 第一层整块替换
      return Promise.resolve({ pet: { id, profile: clone(srv.profile) } });
    },
    getOwnerContact: () => Promise.resolve({ contact: srv.owner }),
  };
  const request = { request: () => Promise.resolve({}) };
  const store = loadCjs('/utils/store.js', { '/request': request }, { wx }).module.exports;
  if (localPetData) S.mm_petdata = { [PID]: clone(localPetData) };
  const pr = loadCjs('/utils/pet-records.js', { '/store': store, '/api': api }, { wx }).module.exports;
  const lostWin = loadCjs('/utils/lost-window.js').module.exports;
  return { wx, S, toasts, modals, srv, api, store, pr, lostWin };
}
const pet0 = (srv) => ({ id: PID, name: '图图', species: 'dog', breed: '柯基', profile: clone(srv.profile) });

// 服务器上一只「资料很全」的宠物：疫苗 / 用药 / 医院 / 账本 / 走丢电话，扫牌拨号主人关掉了
const FULL = {
  health: {
    vaccines: [{ id: 'v1', name: '狂犬', date: '2026-03-01', next: '2027-03-01' }],
    medications: [{ id: 'm1', name: '心丝虫药', dosage: '1 粒' }],
    weights: [{ id: 'w0', value: 4, date: '2026-09-01' }],
    vetName: '安安宠物医院', vetPhone: '0571-8888', allergies: '鸡肉',
  },
  expenses: [{ id: 'e1', amountFen: 12800, category: 'food', date: '2026-09-02' }],
  lost: { on: false, phone: '13800000000', wechat: 'mm_owner', note: '', until: '', tagCall: false },
};

// ── ① 新手机在首页记一笔体重 ──────────────────────────────────────
{
  const t = setup(FULL, null);
  const fresh = t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w9', value: 4.2, date: '2026-09-19' }); });
  check('① 本机先存上（首页马上能看到刚记的）', fresh && fresh.health.weights.length === 1 && fresh.dirty === true);
  check('① 还没和服务器对过：一个请求都不往外推', t.srv.patches.length === 0);
  await flush();
  const p = t.srv.patches[0] || {};
  check('① 拉到服务器那份后推了一次', t.srv.patches.length === 1, String(t.srv.patches.length));
  check('① 推出去的只有 health（不带 expenses / walks / daily / lost）', JSON.stringify(Object.keys(p.profile || {})) === '["health"]', JSON.stringify(Object.keys(p.profile || {})));
  const h = t.srv.profile.health;
  check('① 服务器上疫苗 / 用药 / 医院 / 过敏都还在', h.vaccines.length === 1 && h.medications.length === 1 && h.vetPhone === '0571-8888' && h.allergies === '鸡肉');
  check('① 体重：旧的那条 + 刚记的这条', h.weights.length === 2 && h.weights.some((w) => w.value === 4.2), JSON.stringify(h.weights));
  check('① 账本没被清空', t.srv.profile.expenses.length === 1);
  check('① 走丢电话还在、扫牌拨号仍是关着（没被翻回开）', t.srv.profile.lost.phone === '13800000000' && t.srv.profile.lost.tagCall === false);
  const local = t.store.getPetData(PID);
  check('① 本机灌上了服务器那份、同步记号清掉', local.hydratedAt > 0 && local.dirty === false && local.health.vaccines.length === 1 && Object.keys(local.touched).length === 0);
  check('① 本机的 lost 跟服务器一致', local.lost.tagCall === false && local.lost.phone === '13800000000');
  // 对过之后再记一笔：直接推，不再拉
  const calls = t.srv.getMeCalls;
  t.pr.mutate(PID, (d) => { d.expenses.unshift({ id: 'e2', amountFen: 500, category: 'other', date: '2026-09-19' }); });
  await flush();
  check('① 对过之后再记：不再拉 /api/me，只推 expenses', t.srv.getMeCalls === calls && JSON.stringify(Object.keys(t.srv.patches[1].profile)) === '["expenses"]');
  check('① 账本两条、健康没被这次碰到', t.srv.profile.expenses.length === 2 && t.srv.profile.health.weights.length === 2);
}

// ── ② 拉不到服务器 ────────────────────────────────────────────────
{
  const t = setup(FULL, null);
  t.srv.getMeFail = true;
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w9', value: 4.2, date: '2026-09-19' }); });
  await flush();
  check('② 拉不到：一个请求都没往外推（服务器那份原样）', t.srv.patches.length === 0 && t.srv.profile.health.vaccines.length === 1);
  check('② 提示「刚才没连上，记在手机上了，连上后会自动补上」', t.toasts.indexOf('刚才没连上，记在手机上了，连上后会自动补上') >= 0, JSON.stringify(t.toasts));
  const local = t.store.getPetData(PID);
  check('② 手机上留着这一笔、标着没推上去', local.health.weights.length === 1 && local.dirty && local.touched['health.weights'] === 1);
  t.srv.getMeFail = false;
  const ok = await t.pr.ensureFresh(PID);
  await flush();
  check('② 连上后：合并着补推，服务器疫苗还在、多了这笔体重', ok && t.srv.profile.health.vaccines.length === 1 && t.srv.profile.health.weights.length === 2);
}

// ── ③ 本机是旧的（老版本留下的 dirty、不知道改了哪块）───────────────────
{
  const server = clone(FULL);
  server.health.vaccines.push({ id: 'v2', name: '六联', date: '2026-09-10', next: '2027-09-10' }); // 别的手机新记的
  const t = setup(server, { health: { vaccines: [clone(FULL.health.vaccines[0])], allergies: '' }, dirty: true });
  const merged = t.pr.seedFromServer(PID, pet0(t.srv), 0);
  await flush();
  check('③ 老 dirty：别的手机新记的那针留着', merged.health.vaccines.length === 2 && t.srv.profile.health.vaccines.length === 2);
  check('③ 本机空着的过敏不去盖服务器的', t.srv.profile.health.allergies === '鸡肉');
  check('③ 账本本机没有 → 不推、服务器那份留着', t.srv.profile.expenses.length === 1 && t.srv.patches.every((p) => !('expenses' in p.profile)));
}

// ── ④ 没对过时删一条 / lost 不跟日常记录走 ───────────────────────────
{
  const server = clone(FULL);
  server.health.vaccines = [{ id: 'v0', name: 'A', date: '2026-01-01' }, { id: 'v1', name: 'B', date: '2026-02-01' }, { id: 'v3', name: 'C', date: '2026-03-01' }];
  const t = setup(server, { health: { vaccines: [{ id: 'v0', name: 'A', date: '2026-01-01' }, { id: 'v1', name: 'B', date: '2026-02-01' }] } });
  t.pr.mutate(PID, (d) => { d.health.vaccines = d.health.vaccines.filter((r) => r.id !== 'v1'); });
  check('④ 删的那条记进 delIds', t.store.getPetData(PID).delIds.indexOf('v1') >= 0);
  await flush();
  const ids = t.srv.profile.health.vaccines.map((r) => r.id).sort().join(',');
  check('④ 合并后：删掉的没复活、别处记的 C 还在', ids === 'v0,v3', ids);
  check('④ 推完 delIds 清空', t.store.getPetData(PID).delIds.length === 0);
  t.pr.mutate(PID, (d) => { d.lost = { on: true, phone: '1', wechat: '', note: '', until: '', tagCall: true }; d.health.allergies = '牛奶'; });
  await flush();
  const last = t.srv.patches[t.srv.patches.length - 1];
  check('④ 在 mutate 里改 lost 不算数：推出去不带 lost、本机 lost 没变', !('lost' in last.profile) && t.store.getPetData(PID).lost.on === false && t.srv.profile.lost.on === false);
}

// ── ⑤ 「TA 回来了」之后再在首页记一笔 ─────────────────────────────────
{
  const server = clone(FULL);
  server.lost = { on: true, phone: '13800000000', wechat: '', note: '在小区走丢', until: '', tagCall: true };
  const t = setup(server, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  check('⑤ 灌完：本机知道走丢开着', t.store.getPetData(PID).lost.on === true && t.pr.serverLost(PID).on === true);
  const r = await t.pr.saveLost(PID, { on: false, until: '' });
  check('⑤ TA 回来了：存上了、只推 lost', r.ok && JSON.stringify(Object.keys(t.srv.patches[0].profile)) === '["lost"]');
  check('⑤ 服务器关上了、电话留言原样留着（下次走丢还用得上）', t.srv.profile.lost.on === false && t.srv.profile.lost.phone === '13800000000' && t.srv.profile.lost.note === '在小区走丢');
  const loc = t.store.getPetData(PID);
  check('⑤ 本机那份也跟着关、没标「没推上去」', loc.lost.on === false && loc.dirty === false);
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w5', value: 5, date: '2026-09-19' }); });
  await flush();
  check('⑤ 再记一笔体重：走丢没被推回开着', t.srv.profile.lost.on === false && !('lost' in t.srv.patches[t.srv.patches.length - 1].profile));
}

// ── ⑥ saveLost ─────────────────────────────────────────────────────
{
  // 本机是空的（扫牌拨号默认开），服务器上主人关掉了：开走丢时不许把它翻回开
  const t = setup(FULL, null);
  const r = await t.pr.saveLost(PID, { on: true, phone: '13900000000', wechat: '', note: '', until: iso(Date.now() + 72 * 3600000) });
  const sent = (t.srv.patches[0] || {}).profile || {};
  check('⑥ 底子用服务器那份：扫牌拨号仍是关', r.ok && sent.lost && sent.lost.tagCall === false, JSON.stringify(sent.lost));
  check('⑥ 只推 lost 这一块', JSON.stringify(Object.keys(sent)) === '["lost"]');
  check('⑥ 存上后本机和缓存都是新的', t.store.getPetData(PID).lost.phone === '13900000000' && t.pr.serverLost(PID).on === true);
  const kinds = [];
  for (const [err, want] of [
    [Object.assign(new Error('x'), { status: 422, data: { code: 'content_blocked', failClosed: true } }), 'secfail'],
    [Object.assign(new Error('x'), { status: 422, data: { code: 'content_blocked', failClosed: false } }), 'blocked'],
    [Object.assign(new Error('x'), { status: 400, data: {} }), 'rejected'],
    [Object.assign(new Error('x'), { status: 503, data: {} }), 'unsure'],
    [new Error('request:fail timeout'), 'unsure'],
  ]) {
    t.srv.patchFail = err;
    const before = JSON.stringify(t.store.getPetData(PID).lost);
    const rr = await t.pr.saveLost(PID, { on: false, until: '' });
    kinds.push(rr.kind);
    check(`⑥ 失败（${want}）：本机 lost 不动`, !rr.ok && rr.kind === want && JSON.stringify(t.store.getPetData(PID).lost) === before, rr.kind);
    if (want === 'unsure') check('⑥ 不确定存没存上：不再信缓存（下次先问服务器）', t.pr.serverLost(PID) === null);
    t.srv.patchFail = null;
    await t.pr.refreshLost(PID);
  }
  // 拿不到底子：请求根本不发，照实说「没存上」
  const t2 = setup(FULL, null);
  t2.srv.getMeFail = true;
  const r2 = await t2.pr.saveLost(PID, { on: false, until: '' });
  check('⑥ 拿不到服务器那份：一个请求都不发、说「没连上、没存上」（不说电话公没公开）', !r2.ok && r2.kind === 'offline' && t2.srv.patches.length === 0
    && t2.lostWin.failText('offline', 'close', '再点一次') === '刚才没连上，这次没存上，再点一次');
}

// ── ⑦ 慢回来的旧快照 / 退出登录 ─────────────────────────────────────
{
  const t = setup(FULL, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  const oldSnap = pet0(t.srv);
  const reqSeq = t.pr.currentSeq(PID);
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w7', value: 4.5, date: '2026-09-19' }); });
  await flush();
  const res = t.pr.seedFromServer(PID, oldSnap, reqSeq);
  check('⑦ 请求期间记过、又推上去了：旧快照整份丢掉', res === null && t.store.getPetData(PID).health.weights.some((w) => w.id === 'w7'));
  check('⑦ 没带 reqSeq 又已经对过（AI 助手那次）：不拿它盖本机', t.pr.seedFromServer(PID, oldSnap).health.weights.some((w) => w.id === 'w7'));
  // 退出登录：本机那份被删 → 自动变回没对过
  t.wx.removeStorageSync('mm_petdata');
  check('⑦ 退出登录删了本机那份 → 变回「没对过」', t.pr.isFresh(PID) === false);
  const n = t.srv.patches.length;
  t.pr.mutate(PID, (d) => { d.health.allergies = '牛奶'; });
  check('⑦ 这时记一笔：不立刻推空底子', t.srv.patches.length === n);
  await flush();
  check('⑦ 先拉再合并：疫苗 / 体重还在、过敏改成牛奶', t.srv.profile.health.vaccines.length === 1 && t.srv.profile.health.weights.length === 2 && t.srv.profile.health.allergies === '牛奶');
}

// ── ⑦b 体重单位：后端目前不留 unit，同一条本机记得就补回去（仓鼠 45 克别被读成 45 公斤）──
{
  const t = setup({ health: { weights: [{ id: 'g1', value: 45, date: '2026-09-10' }] } }, { health: { weights: [{ id: 'g1', value: 45, unit: 'g', date: '2026-09-10' }] } });
  const m = t.pr.seedFromServer(PID, pet0(t.srv), 0);
  check('⑦b 服务器那条没带单位：按 id 补回本机记得的「克」', m.health.weights[0].unit === 'g', JSON.stringify(m.health.weights));
}

// ── ⑧ lost-window ───────────────────────────────────────────────────
{
  const lw = loadCjs('/utils/lost-window.js').module.exports;
  const now = Date.now();
  check('⑧ 开着、2 天前到点：该问「回来了吗」', lw.recentlyExpired({ on: true, until: iso(now - 2 * DAY) }) === true);
  check('⑧ 8 天前到点：不再问', lw.recentlyExpired({ on: true, until: iso(now - 8 * DAY) }) === false);
  check('⑧ 已经关了 / 一直开着 / 还没到点：都不问', !lw.recentlyExpired({ on: false, until: iso(now - DAY) }) && !lw.recentlyExpired({ on: true, until: '' }) && !lw.recentlyExpired({ on: true, until: iso(now + DAY) }));
  const y = new Date(now - DAY); y.setHours(14, 5, 0, 0);
  check('⑧ 「走丢求助 昨天 14:05 已经自动关了」', lw.expiredLine(y.toISOString()) === '走丢求助 昨天 14:05 已经自动关了', lw.expiredLine(y.toISOString()));
  check('⑧ 超时断网：只说不确定，不说「没公开」', lw.failText('unsure', 'open', '再点一次保存') === '网络不稳，不确定存上没有，稍后回来看一眼');
  check('⑧ 服务器明确没收：开的时候说电话还没公开', lw.failText('rejected', 'open', '再点一次保存') === '这次没开成，电话还没公开出去，再点一次保存');
  check('⑧ 关的时候说还没关上', lw.failText('rejected', 'close', '再点一次') === '这次还没关上，电话还公开着，再点一次');
  check('⑧ 检查服务出错：不冤枉她「内容违规」', lw.failText('secfail', 'close', '再点一次保存') === '检查服务刚才没连上，再点一次保存');
  check('⑧ 内容没通过：请她换个写法', /换个写法/.test(lw.failText('blocked', 'open')));
}

// ── ⑨ 资料页（走丢半屏 / 牌子面板）──────────────────────────────────
function makePage(cfg, over) {
  const inst = Object.create(cfg);
  inst.data = clone(cfg.data);
  inst.setData = (patch, cb) => {
    Object.keys(patch).forEach((k) => {
      const path = k.split('.');
      let o = inst.data;
      for (let i = 0; i < path.length - 1; i++) { if (!o[path[i]] || typeof o[path[i]] !== 'object') o[path[i]] = {}; o = o[path[i]]; }
      o[path[path.length - 1]] = clone(patch[k]);
    });
    if (cb) cb();
  };
  return Object.assign(inst, over || {});
}
function loadPetdata(t) {
  let cfg = null;
  const fc = loadCjs('/utils/field-chips.js', { '/breed-list.js': loadCjs('/utils/breed-list.js').module.exports }).module.exports;
  loadCjs('/pages/petdata/petdata.js', {
    '/utils/api': t.api, '/utils/store': t.store, '/utils/pet-records': t.pr, '/utils/lost-window': t.lostWin,
    '/utils/track': { track: () => {} }, '/utils/field-chips': fc, '/utils/assistant-hook': {}, '/utils/bench-blocks': {}, '/utils/subscribe': {},
  }, { Page: (c) => { cfg = c; }, wx: t.wx });
  return cfg;
}
{
  const server = clone(FULL);
  server.lost = { on: false, phone: '', wechat: '', note: '', until: '', tagCall: false };
  const t = setup(server, null);
  t.srv.owner = { phone: '13700000000', wechat: 'owner_wx', backup: '', emergencyVet: '' };
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  const cfg = loadPetdata(t);
  check('⑨ petdata.js 载入', !!cfg && typeof cfg.onOpenLost === 'function');
  const pg = makePage(cfg, { render() { this._renders = (this._renders || 0) + 1; } });
  pg.data.petId = PID;
  pg._data = t.store.getPetData(PID);
  pg.onOpenLost();
  check('⑨ 从「走丢了」进来、现在没开：开关预设开、72 小时', pg.data.lostSheet.open && pg.data.lostSheet.on === true && pg.data.lostSheet.dur === '72h');
  await flush();
  check('⑨ 本机主人信息是空的 → 从服务器补上电话微信', pg.data.lostSheet.phone === '13700000000' && pg.data.lostSheet.wechat === 'owner_wx');
  check('⑨ 顺手补进本机「主人信息」', t.store.getOwner().phone === '13700000000');
  pg.onCloseLostSheet();
  check('⑨ 什么都没改就关：不追问、半屏关掉、什么都没存', t.modals.length === 0 && pg.data.lostSheet.open === false && t.srv.patches.length === 0);
  // 从没开 → 开：先确认；「再想想」什么都不发
  pg.onOpenLost(); await flush();
  t.wx._confirm = false;
  pg.onSaveLost();
  check('⑨ 从没开到开：先弹「开启走丢求助？」', t.modals.length === 1 && t.modals[0].title === '开启走丢求助？' && /电话和微信/.test(t.modals[0].content));
  check('⑨ 点「再想想」：一个请求都不发', t.srv.patches.length === 0 && pg.data.lostSheet.open === true);
  // 服务器明确拒绝：半屏留着、照实说
  t.wx._confirm = true;
  t.srv.patchFail = Object.assign(new Error('x'), { status: 400, data: {} });
  pg.onSaveLost(); await flush();
  check('⑨ 服务器没收：半屏不关、说「这次没开成，电话还没公开出去」', pg.data.lostSheet.open === true && t.toasts[t.toasts.length - 1] === '这次没开成，电话还没公开出去，再点一次保存', t.toasts[t.toasts.length - 1]);
  check('⑨ 没存上：本机不显示成开着', t.store.getPetData(PID).lost.on === false);
  t.srv.patchFail = null;
  pg.onSaveLost(); await flush();
  check('⑨ 存上了：半屏关、说「已开启」、服务器开着、扫牌拨号仍是关', pg.data.lostSheet.open === false && t.toasts[t.toasts.length - 1] === '已开启，先别急，我们一起找' && t.srv.profile.lost.on === true && t.srv.profile.lost.tagCall === false);
  // 扫牌拨号开关：只改 tagCall，电话不动
  pg._data = t.store.getPetData(PID);
  pg.onToggleTagCall({ detail: { value: true } }); await flush();
  check('⑨ 扫牌拨号开关：只改这一项、电话留着', t.srv.profile.lost.tagCall === true && t.srv.profile.lost.phone === '13700000000' && t.srv.profile.lost.on === true);
  t.srv.patchFail = Object.assign(new Error('x'), { status: 400, data: {} });
  pg.data.tagCallOn = true;
  pg.onToggleTagCall({ detail: { value: false } }); await flush();
  check('⑨ 开关没存上：拨回原位、说还没关上', pg.data.tagCallOn === true && /还没关上/.test(t.toasts[t.toasts.length - 1]));
  t.srv.patchFail = null;
  // 到点自动关了（库里 on 还是 true）
  t.srv.profile.lost = { on: true, phone: '13700000000', wechat: '', note: '', until: iso(Date.now() - 2 * DAY), tagCall: true };
  await t.pr.refreshLost(PID);
  pg._data = t.store.getPetData(PID);
  pg.onOpenLost({ intent: false });
  check('⑨ 到点自动关的：半屏不显示成开着、写明已自动关', pg.data.lostSheet.on === false && /已经自动关了/.test(pg.data.lostSheet.expiredText));
  pg.onOpenLost();
  check('⑨ 带着「要开」的来意进来：预设开，保存时按「从没开到开」再确认', pg.data.lostSheet.on === true);
  pg.setData({ 'lostSheet.open': false });
  const nPatch = t.srv.patches.length;
  pg.onLostBack(); await flush();
  check('⑨ 「回来了」：库里那个「开」清掉', t.srv.profile.lost.on === false && t.srv.patches.length === nPatch + 1 && t.toasts[t.toasts.length - 1] === '好的，欢迎 TA 回家');

  // ⑨b 排 bug 3-3（2026-10-13 · 线上 1.2.9 也有）：开着的走丢求助只改留言，到期时间不能被换成「从现在起 72 小时」
  const until10h = iso(Date.now() + 10 * 3600000); // 当初选的 24 小时、已经过去 14 小时
  t.srv.profile.lost = { on: true, phone: '13700000000', wechat: '', note: '', until: until10h, tagCall: true };
  await t.pr.refreshLost(PID);
  pg._data = t.store.getPetData(PID);
  pg.onOpenLost();
  check('⑨b 开着的再打开：默认选「照旧 · 还剩 10 小时」', pg.data.lostSheet.dur === 'keep' && pg.data.lostDurs[0].key === 'keep' && pg.data.lostDurs[0].on && /还剩 10 小时/.test(pg.data.lostDurs[0].label), JSON.stringify(pg.data.lostDurs[0]));
  pg.onLostInput({ currentTarget: { dataset: { k: 'note' } }, detail: { value: '戴着蓝色项圈' } });
  pg.onSaveLost(); await flush();
  check('⑨b 只改留言就保存：到期时间原样留着（不被换成 72 小时）', t.srv.profile.lost.until === until10h && t.srv.profile.lost.note === '戴着蓝色项圈', t.srv.profile.lost.until);
  pg._data = t.store.getPetData(PID);
  pg.onOpenLost();
  pg.onLostDur({ currentTarget: { dataset: { k: '72h' } } });
  pg.onSaveLost(); await flush();
  const left = (Date.parse(t.srv.profile.lost.until) - Date.now()) / 3600000;
  check('⑨b 主人自己点了 72 小时：才从现在起重算', left > 71 && left <= 72, left.toFixed(2));
  pg.onLostBack(); await flush();
  pg._data = t.store.getPetData(PID);
  pg.onOpenLost();
  check('⑨b 没开着时打开：没有「照旧」那颗（照常 24 / 72 / 一直开着）', pg.data.lostDurs.every((x) => x.key !== 'keep'));
  pg.setData({ 'lostSheet.open': false });
}

// ── ⑩ 宠物房（红条 / 到点问一句）──────────────────────────────────────
function loadPetPage(t) {
  let cfg = null;
  const ctx = loadCjs('/pages/pet/pet-page.js', {
    '/utils/api': t.api, '/utils/store': t.store, '/utils/pet-records': t.pr, '/utils/lost-window': t.lostWin,
    '/utils/track': { track: () => {} }, '/utils/tokens': { ASSET_BASE: '' }, '/utils/petMedia': { pickAnim: () => '' },
  }, { Page: (c) => { cfg = c; }, wx: t.wx, getApp: () => ({ globalData: {} }) });
  return cfg || ctx.module.exports; // pet-page.js 导出的就是页面定义（10-19 拆出来，不自己 Page()）
}
{
  const server = clone(FULL);
  server.lost = { on: true, phone: '13800000000', wechat: '', note: '', until: iso(Date.now() - 3 * DAY), tagCall: true };
  const t = setup(server, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  const cfg = loadPetPage(t);
  check('⑩ pet.js 载入', !!cfg && typeof cfg._applyLostStrip === 'function');
  const pg = makePage(cfg);
  pg.data.pet = { id: PID };
  pg._serverProfile = clone(t.srv.profile);
  pg._lostStripReady = true;
  pg._applyLostStrip(PID);
  check('⑩ 到点自动关、不到 7 天：不挂「电话公开中」，问「TA 回来了吗」', pg.data.lostOn === false && pg.data.lostExpired === true && /已经自动关了/.test(pg.data.lostExpiredLine));
  pg.onLostReopen(); await flush();
  check('⑩ 「还没，再开 72 小时」：服务器重新开、有新的时限、电话沿用', t.srv.profile.lost.on === true && Date.parse(t.srv.profile.lost.until) > Date.now() + 71 * 3600000 && t.srv.profile.lost.phone === '13800000000');
  check('⑩ 红条换成「电话正在对外公开」', pg.data.lostOn === true && pg.data.lostExpired === false);
  // 资料页那边关掉了（共用 pet-records 那份）→ 回到宠物房 onShow 立刻对上
  await t.pr.saveLost(PID, { on: false, until: '' });
  pg._refreshLostStrip();
  check('⑩ 从资料页关掉回来：红条立刻撤掉', pg.data.lostOn === false && pg.data.lostExpired === false);
  // 宠物房「TA 回来了」失败：红条留着、照实说
  await t.pr.saveLost(PID, { on: true, until: '' });
  pg._applyLostStrip(PID);
  t.srv.patchFail = new Error('request:fail timeout');
  pg.onLostBack(); await flush();
  check('⑩ 「TA 回来了」断网：红条留着、只说不确定', pg.data.lostOn === true && t.toasts[t.toasts.length - 1] === '网络不稳，不确定存上没有，稍后回来看一眼');
  t.srv.patchFail = null;
  pg.onLostBack(); await flush();
  check('⑩ 再点一次存上了：红条撤掉、本机也关', pg.data.lostOn === false && t.store.getPetData(PID).lost.on === false && t.srv.profile.lost.on === false);
  // 新手机上首页记一笔体重（真的 onBenchToolPick → 真的 bench-blocks / field-chips）
  const t2 = setup(FULL, null);
  const fc = loadCjs('/utils/field-chips.js', { '/breed-list.js': loadCjs('/utils/breed-list.js').module.exports }).module.exports;
  const hook = loadCjs('/utils/assistant-hook.js', { '/store': t2.store }, { wx: t2.wx }).module.exports;
  const bench = loadCjs('/utils/bench-blocks.js', { '/store': t2.store, '/assistant-hook': hook, '/field-chips': fc }, { wx: t2.wx }).module.exports;
  let cfg2 = null;
  const ctx2 = loadCjs('/pages/pet/pet-page.js', {
    '/utils/api': t2.api, '/utils/store': t2.store, '/utils/pet-records': t2.pr, '/utils/lost-window': t2.lostWin,
    '/utils/track': { track: () => {} }, '/utils/tokens': { ASSET_BASE: '' }, '/utils/petMedia': { pickAnim: () => '' }, '/utils/field-chips': fc, '/utils/bench-blocks': bench, '/utils/assistant-hook': hook,
  }, { Page: (c) => { cfg2 = c; }, wx: t2.wx, getApp: () => ({ globalData: {} }) });
  const pg2 = makePage(cfg2 || ctx2.module.exports, { _rebuildBench() {} });
  pg2.data.pet = { id: PID, species: 'dog' };
  pg2.onBenchToolPick({ detail: { type: 'weight', value: [4, 2] } }); // 滚轮给的是两列下标：4 公斤 + 0.2
  await flush();
  check('⑩ 新手机首页记体重（真 onBenchToolPick）：疫苗 / 账本 / 走丢电话都在、扫牌拨号没被翻开',
    t2.srv.profile.health.vaccines.length === 1 && t2.srv.profile.expenses.length === 1 && t2.srv.profile.lost.phone === '13800000000' && t2.srv.profile.lost.tagCall === false
    && t2.srv.profile.health.weights.length === 2 && t2.srv.profile.health.weights.some((w) => w.value === 4.2), JSON.stringify(t2.srv.profile.health.weights) + ' ' + JSON.stringify(t2.toasts));
}

// ── ⑪ AI 助手 ───────────────────────────────────────────────────────
{
  const t = setup(FULL, null);
  let cfg = null;
  loadCjs('/pkg-social/assistant/assistant.js', {
    '/utils/api': t.api, '/utils/store': t.store, '/utils/pet-records': t.pr, '/utils/track': { track: () => {} },
    '/utils/request': { request: () => Promise.resolve({}) }, '/utils/breed-list.js': loadCjs('/utils/breed-list.js').module.exports,
  }, { Page: (c) => { cfg = c; }, wx: t.wx, getApp: () => ({ globalData: {} }) });
  check('⑪ assistant.js 载入', !!cfg && typeof cfg.mutatePetData === 'function');
  const pg = makePage(cfg);
  pg.data.petId = PID;
  const saved = await pg.mutatePetData((d) => { d.health.allergies = '海鲜过敏'; });
  await flush();
  check('⑪ 没灌过就写：本机存上、先拉再合并推，疫苗还在', saved === true && t.srv.profile.health.vaccines.length === 1 && t.srv.profile.health.allergies === '海鲜过敏');
  check('⑪ 推出去不带 lost', t.srv.patches.every((p) => !('lost' in p.profile)));
  pg.mutatePetData((d) => { d.basic.sterilized = '已绝育'; });
  await flush();
  const lp = t.srv.patches[t.srv.patches.length - 1].profile;
  check('⑪ 绝育：只带这一个平铺字段', JSON.stringify(Object.keys(lp)) === '["sterilized"]' && lp.sterilized === '已绝育', JSON.stringify(lp));
  const src = readFileSync(MP + '/pkg-social/assistant/assistant.js', 'utf8');
  check('⑪ 助手里不再自己拼整份 profile 推', !/profile:\s*prof\b/.test(src) && !/lost:\s*d\.lost/.test(src));
}

// ── ⑬ 复核补（2026-09-19）──────────────────────────────────────────
{
  // 老版本（1.2.2）：档案编辑器存过没推上去（basicDirty）、又离线记了一针疫苗——升级后第一次合并不能把这针丢了
  const t = setup(FULL, { health: { vaccines: [{ id: 'v9', name: '六联', date: '2026-09-18', next: '' }] }, basic: { breed: '柯基', color: '黄白' }, dirty: true, basicDirty: true });
  const m = t.pr.seedFromServer(PID, pet0(t.srv), 0);
  await flush();
  const ids = (m.health.vaccines || []).map((r) => r.id).sort().join(',');
  check('⑬ 老版本 dirty + basicDirty：离线记的那针留着、服务器那针也在', ids === 'v1,v9', ids);
  check('⑬ 合并后推上去了，服务器两针都在', t.srv.profile.health.vaccines.length === 2 && t.srv.profile.health.medications.length === 1);
}
{
  // 新版本对过服务器之后只改了整组档案：不能被当成「老数据」把整份健康记录又推一遍
  const t = setup(FULL, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  t.srv.patchFail = Object.assign(new Error('x'), { status: 503, data: {} });
  t.pr.mutate(PID, (d) => { d.basic.color = '黑白'; d.basicDirty = true; });
  await flush();
  t.srv.patchFail = null;
  t.pr.seedFromServer(PID, pet0(t.srv), t.pr.currentSeq(PID));
  await flush();
  const lp = t.srv.patches[t.srv.patches.length - 1];
  check('⑬ 新版本只改了档案：补推只带档案，不带 health', lp && !('health' in lp.profile) && lp.color === '黑白', JSON.stringify(lp));
}
{
  // 推送途中发出去的 /api/me，服务器先读后写：回来的快照不带刚记的这笔，推完以后不能拿它顶掉本机
  const t = setup(FULL, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  const staleSnap = pet0(t.srv); // 服务器读的是写之前那一刻
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w8', value: 4.4, date: '2026-09-19' }); });
  const reqSeq = t.pr.currentSeq(PID); // 这次 /api/me 是记完之后才发的
  await flush(); // 推送成功、touched 清掉
  const res = t.pr.seedFromServer(PID, staleSnap, reqSeq);
  check('⑬ 推完才回来的旧快照：整份丢掉，本机刚记的还在', res === null && t.store.getPetData(PID).health.weights.some((w) => w.id === 'w8'));
  t.pr.mutate(PID, (d) => { d.expenses.unshift({ id: 'e8', amountFen: 100, category: 'other', date: '2026-09-19' }); });
  t.pr.mutate(PID, (d) => { d.health.allergies = '无'; });
  await flush();
  check('⑬ 之后再记一笔：服务器上那笔体重没被顶掉', t.srv.profile.health.weights.some((w) => w.id === 'w8'));
  // 和后台兜底（L8 profile-guard）的约定：带着真删掉的记录时才说「这份是对过服务器的」，平时不带
  check('⑬ 平时记一笔：不带 profileSync（后台兜底还能替别的手机补回记录）', t.srv.patches.every((p) => !('profileSync' in p)));
  t.pr.mutate(PID, (d) => { d.health.vaccines = []; });
  await flush();
  const dp = t.srv.patches[t.srv.patches.length - 1];
  check('⑬ 删了记录：带 profileSync=authoritative（删的就是要删的）', dp.profileSync === 'authoritative' && dp.profile.health.vaccines.length === 0);
  t.pr.mutate(PID, (d) => { d.health.allergies = '鸡肉'; });
  await flush();
  check('⑬ 删的推上去以后再记：又不带了', !('profileSync' in t.srv.patches[t.srv.patches.length - 1]));
}
{
  // 走丢的底子：缓存超过两分钟就先重新问一次（同一个号另一台手机刚关了扫牌拨号，这边开走丢不能把它翻回开）
  const server = clone(FULL);
  server.lost = { on: false, phone: '13800000000', wechat: '', note: '', until: '', tagCall: true };
  const t = setup(server, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  t.srv.profile.lost = Object.assign({}, t.srv.profile.lost, { tagCall: false }); // 另一台手机关掉了
  const calls0 = t.srv.getMeCalls;
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60000;
  let r;
  try { r = await t.pr.saveLost(PID, { on: true, until: '' }); } finally { Date.now = realNow; }
  check('⑬ 缓存旧了：先问一次服务器再存', t.srv.getMeCalls === calls0 + 1);
  check('⑬ 底子是服务器最新那份：扫牌拨号仍是关', r.ok && t.srv.profile.lost.tagCall === false && t.srv.profile.lost.on === true, JSON.stringify(t.srv.profile.lost));
  const calls1 = t.srv.getMeCalls;
  await t.pr.saveLost(PID, { on: false, until: '' });
  check('⑬ 刚存过（缓存是新的）：不多问', t.srv.getMeCalls === calls1 && t.srv.profile.lost.on === false);
  // 重新问的这一会儿里记了一笔日常（计数变了）：这次问不算白问
  t.srv.profile.lost = Object.assign({}, t.srv.profile.lost, { phone: '13911112222' });
  const p = t.pr.refreshLost(PID);
  t.pr.mutate(PID, (d) => { d.health.allergies = '牛奶'; });
  const got = await p;
  check('⑬ 问的时候记了一笔日常：照样拿到服务器上最新的走丢设置', got && got.phone === '13911112222' && t.pr.serverLost(PID).phone === '13911112222');
  const lw = t.lostWin;
  check('⑬ 关的时候内容没过检测：不说「再点一次」，告诉她去哪改', /还没关上/.test(lw.failText('blocked', 'close', '再点一次')) && !/再点一次/.test(lw.failText('blocked', 'close', '再点一次')) && lw.failText('blocked', 'close').length <= 28);
  check('⑬ 扫牌拨号开关内容没过检测：同样告诉她去哪改', /「TA 走丢了」/.test(lw.failText('blocked', 'tagOff', '再拨一次开关')));
}

// ── ⑭ 走丢开着却没留电话（2026-10-20 · 1.4.2 A）──────────────────────
//   只留了微信 → 首页红条 / 照顾 TA 页状态条下面轻轻一行「填个电话，捡到的人能直接打给你 ›」，
//   点了打开走丢半屏、停在电话那一格（不是去「主人信息」：走丢期间对外广播的电话只认走丢半屏那一格，见下面最后一条）。
{
  const server = clone(FULL);
  server.lost = { on: true, phone: '', wechat: 'owner_wx', note: '', until: '', tagCall: true };
  const t = setup(server, null);
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  const navs = [];
  t.wx.navigateTo = (o) => navs.push(o.url);
  const cfg = loadPetPage(t);
  const pg = makePage(cfg);
  pg.data.pet = { id: PID };
  pg._serverProfile = clone(t.srv.profile);
  pg._applyLostStrip(PID);
  check('⑭ 首页：走丢开着、只留了微信 → 红条下面那一行该出现（lostNoPhone）', pg.data.lostOn === true && pg.data.lostNoPhone === true);
  pg.onLostAddPhone();
  check('⑭ 点那一行：打开走丢半屏、停在电话那一格', navs[navs.length - 1] === '/pages/petdata/petdata?lost=1&focus=phone', navs.join(' | '));
  await t.pr.saveLost(PID, { on: true, phone: '13800000000', wechat: 'owner_wx', until: '' });
  pg._applyLostStrip(PID);
  check('⑭ 填了电话：那一行收起', pg.data.lostOn === true && pg.data.lostNoPhone === false);
  await t.pr.saveLost(PID, { on: false, phone: '', until: '' });
  pg._applyLostStrip(PID);
  check('⑭ 走丢关着：不提示（哪怕没电话）', pg.data.lostOn === false && pg.data.lostNoPhone === false);
}
{
  const server = clone(FULL);
  server.lost = { on: true, phone: '', wechat: 'owner_wx', note: '', until: '', tagCall: true };
  const t = setup(server, null);
  t.srv.owner = { phone: '', wechat: '', backup: '', emergencyVet: '' };
  t.pr.seedFromServer(PID, pet0(t.srv), 0);
  const cfg = loadPetdata(t);
  const pg = makePage(cfg, { render() {} });
  pg.data.petId = PID;
  pg._data = t.store.getPetData(PID);
  pg.onLostAddPhone(); await flush();
  check('⑭ 照顾 TA 页那一行：打开走丢半屏、电话那一格自动获得焦点', pg.data.lostSheet.open === true && pg.data.lostSheet.focusPhone === true && pg.data.lostSheet.on === true);
  pg.onCloseLostSheet();
  check('⑭ 什么都没填就关：不追问「要保存吗」（焦点只是停在哪，不算改过）', t.modals.length === 0 && pg.data.lostSheet.open === false);
  pg.onOpenLost(); await flush();
  check('⑭ 平常从「走丢了」进来：不抢焦点', pg.data.lostSheet.focusPhone === false);
  pg.setData({ 'lostSheet.open': false });
  pg.onOpenLost({ type: 'tap', currentTarget: { dataset: {} } }); await flush();
  check('⑭ 点按钮进来（参数是点击事件）：也不抢焦点', pg.data.lostSheet.focusPhone === false);
  pg.setData({ 'lostSheet.open': false });
}
{
  const petWxml = readFileSync(MP + '/pages/pet/pet.wxml', 'utf8');
  const pdWxml = readFileSync(MP + '/pages/petdata/petdata.wxml', 'utf8');
  const pdJs = readFileSync(MP + '/pages/petdata/petdata.js', 'utf8');
  check('⑭ 首页那一行：只在走丢开着 + 没电话时出现、家人看不到、字是「填个电话，捡到的人能直接打给你 ›」',
    /wx:if="\{\{editingZone !== 'bench' && lostOn && lostNoPhone && !familyView\}\}" class="home-lost-tip" catchtap="onLostAddPhone">填个电话，捡到的人能直接打给你 ›</.test(petWxml));
  check('⑭ 只留了微信时红条如实说「微信正在对外公开」（首页 + 照顾 TA 页）',
    /\{\{lostNoPhone \? '微信正在对外公开' : '电话正在对外公开'\}\}/.test(petWxml) && /\{\{lostNoPhone \? '微信正在对外公开' : '电话正在对外公开'\}\}/.test(pdWxml));
  check('⑭ 照顾 TA 页：同一行 + 电话输入框接上焦点；从首页带 focus=phone 进来会停在电话那一格',
    /wx:if="\{\{lostOn && lostNoPhone\}\}" class="tm-live-tip" bindtap="onLostAddPhone">填个电话，捡到的人能直接打给你 ›</.test(pdWxml)
    && /data-k="phone" value="\{\{lostSheet\.phone\}\}" focus="\{\{lostSheet\.focusPhone\}\}"/.test(pdWxml)
    && /this\.onOpenLost\(\{ focusPhone: options\.focus === 'phone' \}\)/.test(pdJs));
  const PC = await import(new URL('../lib/pet-contact.js', import.meta.url).href);
  const ex = PC.resolveContactExposure({ lost: { on: true, phone: '', wechat: 'owner_wx', until: '' }, viaTag: false, ownerPhone: '13800000000' });
  check('⑭ 为什么去走丢半屏不去「主人信息」：走丢时只留了微信，转发链接看到的人拿不到电话（主人信息里的号只给手里拿牌扫码的人）',
    ex.lost && ex.lost.phone === '' && ex.tagContact === null);
}

// ── ⑫ 静态核对 ──────────────────────────────────────────────────────
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const vx = noComments(readFileSync(MP + '/pages/visitor/visitor.wxml', 'utf8'));
const at = (re) => { const m = vx.match(re); return m ? m.index : -1; };
check('⑫ 朋友页：「帮我回家」那组在照片墙之前', at(/class="v-help"/) > 0 && at(/class="v-help"/) < at(/class="v-pics-wrap"/) && at(/class="lost-home"/) < at(/class="v-pics-wrap"/) && at(/class="tag-call"/) < at(/class="v-pics-wrap"/));
check('⑫ 朋友页：if/elif 链拆成独立 wx:if（走丢只留微信时拨号卡也能在）', !/wx:elif="\{\{tagContact\}\}"/.test(vx) && !/wx:elif="\{\{fromTag\}\}"/.test(vx) && /wx:if="\{\{tagContact && !\(lost && lost\.phone\)\}\}" class="tag-call"/.test(vx) && /wx:if="\{\{fromTag && !lost && !tagContact\}\}" class="visitor-foot"/.test(vx));
check('⑫ 朋友页：封面名字上面的「TA 走丢了」小条，点了滚过去', /class="v-lost-strip" catchtap="onLostJump"/.test(vx) && at(/class="v-lost-strip"/) < at(/class="v-hero-namerow"/));
const vJs = readFileSync(MP + '/pages/visitor/visitor.js', 'utf8');
check('⑫ 朋友页：走丢时 TA 头顶那句换成求助（宠物自己说）', /LOST_BUBBLE = '我走丢了，帮我找找主人好吗'/.test(vJs));
const handlers = (wxml) => [...new Set([...noComments(wxml).matchAll(/(?:bind|catch)[a-z]+="([A-Za-z_]+)"/g)].map((m) => m[1]))];
{
  const t = setup({}, null);
  const pd = loadPetdata(t);
  const miss = handlers(readFileSync(MP + '/pages/petdata/petdata.wxml', 'utf8')).filter((h) => typeof pd[h] !== 'function');
  check('⑫ petdata.wxml 绑的方法 petdata.js 都有', !miss.length, miss.join(','));
  const pp = loadPetPage(t);
  const miss2 = handlers(readFileSync(MP + '/pages/pet/pet.wxml', 'utf8')).filter((h) => typeof pp[h] !== 'function');
  check('⑫ pet.wxml 绑的方法 pet.js 都有', !miss2.length, miss2.join(','));
}
function balanced(src) {
  const s = src.replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    const [, close, tag, , self] = m;
    if (self) continue;
    if (!close) { stack.push(tag); continue; }
    const top = stack.pop();
    if (top !== tag) return `期望 </${top}>，遇到 </${tag}>`;
  }
  return stack.length ? `没关上：${stack.join(',')}` : '';
}
for (const f of ['/pages/visitor/visitor.wxml', '/pages/petdata/petdata.wxml', '/pages/pet/pet.wxml']) {
  const err = balanced(readFileSync(MP + f, 'utf8'));
  check(`⑫ ${f} 标签配平`, !err, err);
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
