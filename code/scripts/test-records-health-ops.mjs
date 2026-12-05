/**
 * 健康记录按条推 —— 前端验收（2026-09-30 · 家人一起养第二期 2a）
 * 跑法：node scripts/test-records-health-ops.mjs（吃真的 utils/store.js + utils/pet-records.js，假服务器按后端同一个规矩）
 *   ① 记一笔只推这一条 ② 🔴 两台手机先后记两条都在 ③ 改 / 删 / 文字格 ④ 老后台退回整份写
 *   ⑤ 有没编号的老记录先整份写一次 ⑥ 按条推失败留着下次推，开销照走整份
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

// 假服务器（按 v109 起的口径）：PATCH 整份 profile 第一层整块替换；/api/pet/health 按条改（和 lib/pet-health-ops.js 同一个规矩）
function setup(serverProfile, localPetData, opts = {}) {
  const S = {};
  const wx = {
    getStorageSync: (k) => (k in S ? clone(S[k]) : ''),
    setStorageSync: (k, v) => { S[k] = clone(v); },
    removeStorageSync: (k) => { delete S[k]; },
    showToast: () => {}, showLoading: () => {}, hideLoading: () => {}, showModal: () => {}, vibrateShort: () => {},
  };
  const srv = { profile: clone(serverProfile || {}), patches: [], ops: [], opsFail: null, noHealthApi: !!opts.oldBackend };
  const applyOps = (ops) => {
    const h = srv.profile.health = Object.assign({}, srv.profile.health || {});
    ops.forEach((o) => {
      if (o.op === 'upsert') {
        const arr = (h[o.kind] || []).slice();
        const i = arr.findIndex((r) => r && r.id === o.entry.id);
        if (i >= 0) arr[i] = Object.assign({}, o.entry, arr[i].by ? { by: arr[i].by } : {}); else arr.unshift(Object.assign({}, o.entry, { by: { uid: 'u1' } }));
        h[o.kind] = arr;
      } else if (o.op === 'remove') {
        Object.keys(h).forEach((k) => { if (Array.isArray(h[k])) h[k] = h[k].filter((r) => !(r && r.id === o.id)); });
      } else if (o.op === 'set') h[o.field] = o.value;
    });
  };
  const api = {
    getMe: () => Promise.resolve({ pets: [{ id: PID, name: '图图', species: 'dog', profile: clone(srv.profile) }] }),
    updatePet: (id, payload) => {
      srv.patches.push(clone(payload));
      const cleaned = cleanProfile(payload.profile);
      if (cleaned) srv.profile = Object.assign({}, srv.profile, cleaned);
      return Promise.resolve({ pet: { id, profile: clone(srv.profile) } });
    },
    healthOps: (id, ops) => {
      if (srv.noHealthApi) { const e = new Error('HTTP 404'); e.status = 404; return Promise.reject(e); }
      srv.ops.push(clone(ops));
      if (srv.opsFail) return Promise.reject(srv.opsFail);
      applyOps(ops);
      return Promise.resolve({ ok: true, health: clone(srv.profile.health) });
    },
  };
  const request = { request: () => Promise.resolve({}) };
  const store = loadCjs('/utils/store.js', { '/request': request }, { wx }).module.exports;
  if (localPetData) S.mm_petdata = { [PID]: clone(localPetData) };
  const pr = loadCjs('/utils/pet-records.js', { '/store': store, '/api': api }, { wx }).module.exports;
  return { S, srv, api, store, pr };
}
const pet0 = (srv) => ({ id: PID, name: '图图', species: 'dog', profile: clone(srv.profile) });
const BASE = { health: { vaccines: [{ id: 'v1', name: '狂犬', date: '2026-03-01' }], weights: [{ id: 'w0', value: 4, date: '2026-09-01' }], allergies: '鸡肉' },
  expenses: [{ id: 'e1', amountFen: 1200, category: 'food', date: '2026-09-02' }] };

// ① 记一笔体重：按条推，不整份发 health
{
  const t = setup(BASE, null);
  t.pr.seedFromServer(PID, pet0(t.srv), t.pr.currentSeq(PID));
  await flush();
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w1', value: 4.2, date: '2026-09-30' }); });
  await flush();
  check('① 走了按条写：只推刚记的这一条', t.srv.ops.length === 1 && t.srv.ops[0].length === 1 && t.srv.ops[0][0].op === 'upsert' && t.srv.ops[0][0].entry.id === 'w1', JSON.stringify(t.srv.ops));
  check('① 没有再整份发 health', !t.srv.patches.some((p) => p.profile && p.profile.health), JSON.stringify(t.srv.patches));
  check('① 服务器上两条体重都在、疫苗和账本没动', t.srv.profile.health.weights.length === 2 && t.srv.profile.health.vaccines.length === 1 && t.srv.profile.expenses.length === 1);
  const d = t.store.getPetData(PID);
  check('① 推完记号清掉（touched / upIds）', !d.dirty && !Object.keys(d.touched).length && !Object.keys(d.upIds).length, JSON.stringify({ t: d.touched, u: d.upIds }));
}

// ② 🔴 两台手机先后记：A 记了 wA，B（手上没有 wA）记 wB → 两条都在
{
  const A = setup(BASE, null);
  A.pr.seedFromServer(PID, pet0(A.srv), A.pr.currentSeq(PID)); await flush();
  const B = setup(BASE, null);
  B.srv = A.srv; B.api.getMe = A.api.getMe; // 同一个服务器
  B.api.healthOps = A.api.healthOps; B.api.updatePet = A.api.updatePet;
  B.pr.seedFromServer(PID, pet0(A.srv), B.pr.currentSeq(PID)); await flush();
  A.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'wA', value: 4.1, date: '2026-09-30' }); }); await flush();
  B.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'wB', value: 4.3, date: '2026-09-30' }); }); await flush();
  const ids = A.srv.profile.health.weights.map((w) => w.id);
  check('② 🔴 两台手机各记的都在（以前 B 整份推上来会把 A 那条吞掉）', ['wA', 'wB', 'w0'].every((x) => ids.includes(x)), JSON.stringify(ids));
}

// ③ 改一条 / 删一条 / 改文字格
{
  const t = setup(BASE, null);
  t.pr.seedFromServer(PID, pet0(t.srv), t.pr.currentSeq(PID)); await flush();
  t.pr.mutate(PID, (d) => { d.health.vaccines[0] = Object.assign({}, d.health.vaccines[0], { next: '2027-03-01' }); }); await flush();
  check('③ 改疫苗：只推这一条', t.srv.ops.length === 1 && t.srv.ops[0].length === 1 && t.srv.ops[0][0].entry.id === 'v1' && t.srv.ops[0][0].entry.next === '2027-03-01');
  t.pr.mutate(PID, (d) => { d.health.weights = d.health.weights.filter((w) => w.id !== 'w0'); }); await flush();
  check('③ 删体重：推的是「删 w0」', JSON.stringify(t.srv.ops[1]) === JSON.stringify([{ op: 'remove', id: 'w0' }]), JSON.stringify(t.srv.ops[1]));
  check('③ 服务器上删掉了', !t.srv.profile.health.weights.length);
  t.pr.seedFromServer(PID, pet0(t.srv)); await flush();
  check('③ 再拉一次也不复活', !t.store.getPetData(PID).health.weights.some((w) => w.id === 'w0'));
  t.pr.mutate(PID, (d) => { d.health.allergies = '鸡肉、牛肉'; }); await flush();
  check('③ 改过敏：推的是「改这一格」', JSON.stringify(t.srv.ops[2]) === JSON.stringify([{ op: 'set', field: 'allergies', value: '鸡肉、牛肉' }]), JSON.stringify(t.srv.ops[2]));
}

// ④ 老后台（没有按条写的口子）：退回整份写，数据照样上去
{
  const t = setup(BASE, null, { oldBackend: true });
  t.pr.seedFromServer(PID, pet0(t.srv), t.pr.currentSeq(PID)); await flush();
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w1', value: 4.2, date: '2026-09-30' }); }); await flush(10);
  check('④ 老后台：退回整份写，这一条上去了', t.srv.patches.some((p) => p.profile && p.profile.health) && t.srv.profile.health.weights.some((w) => w.id === 'w1'), JSON.stringify(t.srv.patches));
  check('④ 推完记号清掉', !t.store.getPetData(PID).dirty);
}

// ⑤ 服务器上有没编号的老记录：这一类先整份写一次，之后改按条写
{
  const OLD = clone(BASE); OLD.health.vaccines = [{ name: '老疫苗', date: '2025-01-01' }];
  const t = setup(OLD, null);
  t.pr.seedFromServer(PID, pet0(t.srv), t.pr.currentSeq(PID)); await flush();
  check('⑤ 认出疫苗这一类有没编号的老记录', t.store.getPetData(PID).noIdKinds.includes('vaccines'));
  t.pr.mutate(PID, (d) => { d.health.vaccines.forEach((v) => { if (!v.id) v.id = 'vx'; }); d.health.vaccines.unshift({ id: 'v2', name: '犬四联', date: '2026-09-30' }); }); await flush(10);
  check('⑤ 这一类先整份写（不按条，免得后台多出一条重复的）', !t.srv.ops.length && t.srv.patches.some((p) => p.profile && p.profile.health), JSON.stringify({ ops: t.srv.ops, n: t.srv.patches.length }));
  check('⑤ 写完记号清掉', !t.store.getPetData(PID).noIdKinds.length);
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w5', value: 5, date: '2026-10-01' }); }); await flush();
  check('⑤ 之后改回按条写', t.srv.ops.length === 1);
}

// ⑥ 按条推失败：留着下次再推；开销照旧走整份（不带 health）
{
  const t = setup(BASE, null);
  t.pr.seedFromServer(PID, pet0(t.srv), t.pr.currentSeq(PID)); await flush();
  t.srv.opsFail = Object.assign(new Error('HTTP 500'), { status: 500 });
  t.pr.mutate(PID, (d) => { d.health.weights.unshift({ id: 'w7', value: 4.4, date: '2026-09-30' }); d.expenses.unshift({ id: 'e2', amountFen: 500, category: 'toy', date: '2026-09-30' }); }); await flush();
  const d1 = t.store.getPetData(PID);
  check('⑥ 失败：这一条还标着没推上去', d1.dirty && d1.touched['health.weights'] && d1.upIds.weights.includes('w7'), JSON.stringify({ t: d1.touched, u: d1.upIds }));
  check('⑥ 开销照样推上去了、而且没带 health（不拿整份去冲）', t.srv.profile.expenses.some((e) => e.id === 'e2') && !t.srv.patches.some((p) => p.profile && p.profile.health));
  t.srv.opsFail = null;
  t.pr.pushToServer(PID); await flush();
  check('⑥ 下一次推：补上了、记号清掉', t.srv.profile.health.weights.some((w) => w.id === 'w7') && !t.store.getPetData(PID).dirty);
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
