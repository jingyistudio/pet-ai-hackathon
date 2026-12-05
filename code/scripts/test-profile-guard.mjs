// scripts/test-profile-guard.mjs —— 「手机上空的 / 旧的资料别整份盖掉服务器」兜底的用例（2026-09-19 · v99）。
//   吃真文件：lib/pet-profile.js 的 cleanProfile（请求先洗一遍，和 api/pets/[petId].js 同一顺序）+ lib/profile-guard.js。
//   跑法：node scripts/test-profile-guard.mjs
import assert from 'node:assert/strict';
import { cleanProfile } from '../lib/pet-profile.js';
import { guardProfileOverwrite, profileGuardStats } from '../lib/profile-guard.js';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass += 1; console.log('  ok  ' + name); } catch (e) { fail += 1; console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}
// 和 miniprogram/utils/store.js _normPetData 本机没有这只时给的一样
const EMPTY_HEALTH = { vaccines: [], deworming: [], cares: [], symptoms: [], poops: [], medications: [], weights: [], allergies: '', history: '', vetName: '', vetPhone: '', sterilized: '' };
const DEFAULT_LOST = { on: false, phone: '', wechat: '', note: '', until: '', tagCall: true };
const v = (id, date, name = '狂犬') => ({ id, name, date, next: '', note: '' });
const w = (id, date, kg) => ({ id, date, value: kg });
const STORED = cleanProfile({
  health: {
    ...EMPTY_HEALTH,
    vaccines: [v('v1', '2026-01-01'), v('v2', '2026-03-01', '猫三联'), v('v3', '2026-05-01')],
    deworming: [v('d1', '2026-06-01', '体内'), v('d2', '2026-07-01', '体外')],
    weights: [w('w1', '2026-08-01', 4.2), w('w2', '2026-08-15', 4.3)],
    allergies: '鸡肉', vetName: '瑞派',
  },
  expenses: [{ id: 'e1', amountFen: 1000, category: 'food', date: '2026-08-01' }, { id: 'e2', amountFen: 2000, category: 'toy', date: '2026-08-02' }],
  walks: [],
  daily: { food: { '2026-08-01': 2, '2026-08-02': 3 }, water: {} },
  lost: { on: false, phone: '13800001111', wechat: 'mm', note: '', until: '', tagCall: false },
});
const run = (incoming, stored = STORED, opts) => guardProfileOverwrite(cleanProfile(incoming), stored, opts);

console.log('profile-guard');
t('空的本机记一笔体重：疫苗 / 驱虫 / 旧体重 / 过敏 / 医院 / 账本 / 走丢设置全保住，新体重也进去', () => {
  const r = run({ health: { ...EMPTY_HEALTH, weights: [w('w9', '2026-09-19', 4.5)] }, expenses: [], walks: [], daily: { food: {}, water: {} }, lost: DEFAULT_LOST });
  const h = r.profile.health;
  assert.equal(h.vaccines.length, 3);
  assert.equal(h.deworming.length, 2);
  assert.deepEqual(h.weights.map((x) => x.id).sort(), ['w1', 'w2', 'w9']);
  assert.equal(h.allergies, '鸡肉');
  assert.equal(h.vetName, '瑞派');
  assert.equal(r.profile.expenses.length, 2);
  assert.equal(Object.keys(r.profile.daily.food).length, 2);
  assert.equal(r.profile.lost, undefined, '走丢那段不写＝库里保留（扫牌拨号仍是关）');
});
t('正常删一条疫苗：照请求删', () => {
  const s = STORED.health;
  const r = run({ health: { ...s, vaccines: s.vaccines.filter((x) => x.id !== 'v2') }, expenses: STORED.expenses });
  assert.deepEqual(r.profile.health.vaccines.map((x) => x.id), ['v1', 'v3']);
  assert.deepEqual(r.guarded, []);
});
t('编辑一条：用请求里的新值，不重复', () => {
  const s = STORED.health;
  const r = run({ health: { ...s, vaccines: s.vaccines.map((x) => (x.id === 'v1' ? { ...x, date: '2026-01-09' } : x)) } });
  assert.equal(r.profile.health.vaccines.length, 3);
  assert.equal(r.profile.health.vaccines.find((x) => x.id === 'v1').date, '2026-01-09');
});
t('旧的本机（别的手机上多记了两条）：那两条补回来', () => {
  const s = STORED.health;
  const r = run({ health: { ...s, vaccines: [s.vaccines[0]] } });
  assert.equal(r.profile.health.vaccines.length, 3);
});
t('平时清空过敏那一栏：照请求清空', () => {
  const r = run({ health: { ...STORED.health, allergies: '' } });
  assert.equal(r.profile.health.allergies, '');
});
t('主人真去关走丢（老版本会带着原来的电话）：照请求关', () => {
  const stored = { ...STORED, lost: { on: true, phone: '13800001111', wechat: 'mm', note: '', until: '', tagCall: true } };
  const r = run({ lost: { on: false, phone: '13800001111', wechat: 'mm', note: '', until: '', tagCall: true } }, stored);
  assert.equal(r.profile.lost.on, false);
});
t('老版本主动开走丢：照请求开', () => {
  const r = run({ lost: { on: true, phone: '13800001111', wechat: '', note: '橘猫', until: '2026-09-22T00:00:00.000Z', tagCall: false } });
  assert.equal(r.profile.lost.on, true);
});
t('老版本关掉扫牌拨号（非默认值）：照请求', () => {
  const stored = { ...STORED, lost: { on: false, phone: '13800001111', wechat: '', note: '', until: '', tagCall: true } };
  const r = run({ lost: { on: false, phone: '13800001111', wechat: '', note: '', until: '', tagCall: false } }, stored);
  assert.equal(r.profile.lost.tagCall, false);
});
t('主人在用的手机上自己清空电话微信、关走丢（请求＝默认值，health 和库里一致）：照请求，号码删得掉', () => {
  const stored = { ...STORED, lost: { on: false, phone: '13800001111', wechat: 'mm', note: '', until: '', tagCall: true } };
  const r = run({ health: STORED.health, expenses: STORED.expenses, walks: [], daily: STORED.daily, lost: DEFAULT_LOST }, stored);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
  assert.deepEqual(r.guarded, []);
});
t('只推走丢一段、值是默认（没有空本机的证据）：照请求', () => {
  const r = run({ lost: DEFAULT_LOST });
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
});
t('空本机但库里只有 1 条记录：health 全空就是证据，走丢设置保住（那 1 条按「删一条」照请求）', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, vaccines: [v('v1', '2026-01-01')] }, lost: { on: true, phone: '13800001111', wechat: '', note: '', until: '', tagCall: false } });
  const r = run({ health: EMPTY_HEALTH, lost: DEFAULT_LOST }, stored);
  assert.equal(r.profile.lost, undefined);
});
t('库里本来就是默认走丢设置：照请求', () => {
  const stored = { ...STORED, lost: DEFAULT_LOST };
  const r = run({ lost: DEFAULT_LOST }, stored);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
});
t('新版前端带 profileSync=authoritative：整份照请求', () => {
  const r = run({ health: EMPTY_HEALTH, lost: DEFAULT_LOST }, STORED, { authoritative: true });
  assert.equal(r.profile.health.vaccines.length, 0);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
});
t('老数据没 id：按整条内容认，不重复', () => {
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, vaccines: [{ name: 'a', date: '2026-01-01' }, { name: 'b', date: '2026-02-01' }, { name: 'c', date: '2026-03-01' }] } });
  const r = run({ health: { ...EMPTY_HEALTH, vaccines: [{ name: 'a', date: '2026-01-01' }] } }, stored);
  assert.equal(r.profile.health.vaccines.length, 3);
});
t('补回去之后不超过 120 条上限', () => {
  const many = Array.from({ length: 120 }, (_, i) => w('s' + i, '2026-01-01', 1));
  const stored = cleanProfile({ health: { ...EMPTY_HEALTH, weights: many } });
  const r = run({ health: { ...EMPTY_HEALTH, weights: [w('n1', '2026-09-19', 2), w('n2', '2026-09-19', 2)] } }, stored);
  assert.equal(r.profile.health.weights.length, 120);
});
t('库里没有 profile（新宠物）：照请求', () => {
  const r = run({ health: { ...EMPTY_HEALTH, weights: [w('w1', '2026-09-19', 3)] }, lost: DEFAULT_LOST }, {});
  assert.equal(r.profile.health.weights.length, 1);
  assert.deepEqual(r.profile.lost, DEFAULT_LOST);
});
t('只改名字这类不带 profile 的请求：不进兜底', () => {
  const before = profileGuardStats().checked;
  assert.equal(cleanProfile(undefined), null);
  assert.equal(profileGuardStats().checked, before);
});
t('计数：动过手的次数和补回条数在 /healthz 可见', () => {
  const s = profileGuardStats();
  assert.ok(s.guarded >= 3);
  assert.ok(s.restoredItems >= 5);
  assert.ok(s.sections.health >= 1 && s.sections.lost >= 1);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
