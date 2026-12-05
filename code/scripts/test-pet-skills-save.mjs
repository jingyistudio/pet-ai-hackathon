/**
 *
 * 跑法：node scripts/test-pet-skills-save.mjs
 * 吃真的 pages/pet/pet.js（vm 沙盒 + 替身 api / store / track），不手抄逻辑。
 *   ① 一按就关半屏、右排当场换；「挂好了」和本地缓存都等后台回话才改；埋点带上挑了哪几样
 *   ② 后台没存上 → 右排退回后台认的那几颗、说「没挂上」，再打开刚挑的还选着（只带一次）
 *   ③ 连存两次、前一次存上后一次失败 → 退回前一次那份
 *   ④ 没改过点「知道了」只关不存
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('fs'); const vm = require('vm');
const MP = new URL('../miniprogram', import.meta.url).pathname;
const src = fs.readFileSync(MP + '/pages/pet/pet-page.js', 'utf8').replace(/\nmodule\.exports = PET_PAGE;\s*$/, '\nPage(PET_PAGE);\n') /* 10-19 首页逻辑拆进 pet-page.js：末尾导出换回 Page(…)，等于拆之前的 pet.js */;
let cfg = null; const toasts = []; const tracks = []; const STORE = {};
const pending = []; // 每次 updatePet 的回话由测试决定（res / rej）
const api = { updatePet: (id, body) => new Promise((res, rej) => pending.push({ body, res, rej })) };
const realSkills = (() => { const m = { exports: {} }; vm.runInNewContext(fs.readFileSync(MP + '/utils/pet-skills.js', 'utf8'), { module: m, exports: m.exports }); return m.exports; })();
let myPet = null;
const store = { getMyPet: () => myPet, setMyPet: (p) => { myPet = p; } };
const anyProxy = new Proxy(function () {}, { get: (t, k) => (k === '__esModule' ? false : anyProxy), apply: () => anyProxy });
function req(p) {
  if (/pet-skills/.test(p)) return realSkills;
  if (/utils\/api/.test(p)) return api;
  if (/utils\/store/.test(p)) return store;
  if (/utils\/track/.test(p)) return { track: (n, d) => tracks.push([n, d]) };
  return anyProxy;
}
const ctx = { require: req, module: { exports: {} }, exports: {}, console, setTimeout, clearTimeout, Promise,
  Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), Component: () => {}, Behavior: () => ({}),
  wx: new Proxy({}, { get: (t, k) => {
    if (k === 'showToast') return (o) => toasts.push(o.title);
    // 本机存储用真的一份 map：⑤「闪退没丢」那几条全靠它
    if (k === 'setStorageSync') return (a, b) => { STORE[a] = b; };
    if (k === 'getStorageSync') return (a) => (a in STORE ? STORE[a] : '');
    if (k === 'removeStorageSync') return (a) => { delete STORE[a]; };
    return () => anyProxy;
  } }) };
vm.runInNewContext(src, ctx, { filename: 'pet.js' });
if (!cfg) throw new Error('no Page');
function mkPage(pet) {
  const pg = Object.create(cfg); pg.data = JSON.parse(JSON.stringify(cfg.data || {}));
  pg.data.pet = pet; pg.data.isDemo = false;
  pg.setData = function (o) { for (const k of Object.keys(o)) { if (k.includes('.')) { const [a, b] = k.split('.'); this.data[a] = Object.assign({}, this.data[a], { [b]: o[k] }); } else this.data[k] = o[k]; } };
  return pg;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const ok = (labels) => ({ pet: { profile: { skills: labels } } });
let fails = 0; const check = (name, cond, extra) => { console.log((cond ? '✅ ' : '❌ ') + name + (cond ? '' : ' ' + JSON.stringify(extra || ''))); if (!cond) fails++; };
const railNames = (pg) => (pg.data.tricks || []).map((t) => t.name).join('|');
(async () => {
  // ① 存成功：点下去当场关、右排当场换；toast 等回话
  myPet = { id: 'p1', skills: [] };
  let pg = mkPage({ id: 'p1', species: 'dog', skills: [] });
  pg.onTeachTrick = cfg.onTeachTrick; Object.assign(pg.data, pg._skillSheetState());
  pg.data.showTeach = true;
  ['坐下', '握手', '击掌'].forEach((l) => pg.onSkillChip({ currentTarget: { dataset: { label: l } } }));
  check('挑了 3 样 → 主按钮变「挂上去」', pg.data.teachSkillsDirty === true);
  pg.onSaveSkills();
  check('① 一按就关半屏', pg.data.showTeach === false);
  check('① 一按右排就换成三样本领', railNames(pg) === '坐下|握手|击掌', railNames(pg));
  check('① 回话前不说「挂好了」', toasts.length === 0, toasts);
  check('① 回话前本地缓存还没改', (myPet.skills || []).length === 0, myPet);
  pending.shift().res(ok(['坐下', '握手', '击掌'])); await tick();
  check('① 回话后说「挂好了」', /挂好了/.test(toasts[0] || ''), toasts);
  check('① 回话后本地缓存改好', (myPet.skills || []).join('|') === '坐下|握手|击掌', myPet);
  check('① 埋点带上挑了哪几样', tracks.some(([n, d]) => n === 'pet_skills_save' && Array.isArray(d.skills) && d.skills.length === 3), tracks);

  // ② 存失败：右排退回、说没挂上、再打开还选着
  toasts.length = 0;
  pg.data.showTeach = true; Object.assign(pg.data, pg._skillSheetState());
  pg.onSkillChip({ currentTarget: { dataset: { label: '击掌' } } });
  pg.onSkillChip({ currentTarget: { dataset: { label: '捡球' } } });
  pg.onSaveSkills();
  check('② 一按右排就换', railNames(pg) === '坐下|握手|捡球', railNames(pg));
  pending.shift().rej(new Error('net')); await tick();
  check('② 失败后右排退回后台认的', railNames(pg) === '坐下|握手|击掌', railNames(pg));
  check('② 失败说「没挂上」', /没挂上/.test(toasts[0] || ''), toasts);
  check('② 本地缓存没被失败那次改掉', myPet.skills.join('|') === '坐下|握手|击掌', myPet);
  Object.assign(pg.data, pg._skillSheetState());
  const on = pg.data.teachSkills.filter((c) => c.on).map((c) => c.label).join('|');
  check('② 再打开：刚挑的还选着，主按钮是「挂上去」', on === '坐下|握手|捡球' && pg.data.teachSkillsDirty === true, { on, d: pg.data.teachSkillsDirty });
  Object.assign(pg.data, pg._skillSheetState());
  check('② 关掉再开：不再带上次没挂上的', pg.data.teachSkillsDirty === false);

  // ③ 连存两次：后一次失败 → 退回前一次（前一次已存上）
  toasts.length = 0;
  Object.assign(pg.data, pg._skillSheetState());
  pg.onSkillChip({ currentTarget: { dataset: { label: '击掌' } } }); pg.onSkillChip({ currentTarget: { dataset: { label: '转圈' } } });
  pg.onSaveSkills(); // A: 坐下|握手|转圈
  Object.assign(pg.data, pg._skillSheetState());
  pg.onSkillChip({ currentTarget: { dataset: { label: '转圈' } } }); pg.onSkillChip({ currentTarget: { dataset: { label: '趴下' } } });
  pg.onSaveSkills(); // B: 坐下|握手|趴下
  check('③ 右排是最后一次挑的', railNames(pg) === '坐下|握手|趴下', railNames(pg));
  const A = pending.shift(), B = pending.shift();
  A.res(ok(['坐下', '握手', '转圈'])); await tick();
  check('③ 前一次回话不把右排翻回去、也不说话', railNames(pg) === '坐下|握手|趴下' && toasts.length === 0, { r: railNames(pg), toasts });
  B.rej(new Error('net')); await tick();
  check('③ 后一次失败 → 退回前一次存上的那份', railNames(pg) === '坐下|握手|转圈', railNames(pg));

  // ④ 没改过 → 「知道了」直接关，不发请求（先开一次把③留下的「没挂上」用掉）
  pg._skillSheetState(); Object.assign(pg.data, pg._skillSheetState()); pg.data.showTeach = true; const n0 = pending.length;
  pg.onSaveSkills();
  check('④ 没改过点「知道了」只关不存', pg.data.showTeach === false && pending.length === n0);

  toasts.length = 0; myPet = { id: 'p2', skills: ['坐下'] };
  pg = mkPage({ id: 'p2', species: 'dog', skills: ['坐下'] });
  pg.data.showTeach = true; Object.assign(pg.data, pg._skillSheetState());
  ['握手', '击掌'].forEach((l) => pg.onSkillChip({ currentTarget: { dataset: { label: l } } }));
  pg.onSaveSkills();
  check('⑤ 点下去那一刻就把她挑的记进本机（后台还没答话）',
    STORE['mm_skills_wip_p2'] && STORE['mm_skills_wip_p2'].labels.join('|') === '坐下|握手|击掌', STORE['mm_skills_wip_p2']);
  pending.shift().res(ok(['坐下', '握手', '击掌'])); await tick();
  check('⑤ 后台收下了 → 那条记录擦掉，不会再推一次', !STORE['mm_skills_wip_p2']);

  pg.data.showTeach = true; Object.assign(pg.data, pg._skillSheetState());
  pg.onSkillChip({ currentTarget: { dataset: { label: '击掌' } } });   // 先取消一样，不然挑满 3 样点不上
  pg.onSkillChip({ currentTarget: { dataset: { label: '捡球' } } });
  pg.onSaveSkills();
  check('⑤ 这一次也先记进本机', !!STORE['mm_skills_wip_p2']);
  pending.shift().rej(new Error('net')); await tick();
  check('⑤ 后台当面说了「没挂上」→ 那条也擦掉，不背着她偷偷补推', !STORE['mm_skills_wip_p2']);

  toasts.length = 0; myPet = { id: 'p3', skills: ['坐下'] };
  STORE['mm_skills_wip_p3'] = { labels: ['坐下', '握手', '击掌'], ts: Date.now() - 60 * 1000 };
  pg = mkPage({ id: 'p3', species: 'dog', skills: ['坐下'] });
  pg._retrySkills(pg.data.pet);
  check('⑤ 闪退回来：右排先按她挑的摆上，不先摆旧的', railNames(pg) === '坐下|握手|击掌', railNames(pg));
  check('⑤ 闪退回来：真的替她再推一次', pending.length === 1, pending.length);
  pending.shift().res(ok(['坐下', '握手', '击掌'])); await tick();
  check('⑤ 补推成功：记录擦掉、本地缓存也跟上', !STORE['mm_skills_wip_p3'] && myPet.skills.join('|') === '坐下|握手|击掌', myPet);

  STORE['mm_skills_wip_p3'] = { labels: ['坐下', '转圈'], ts: Date.now() - 60 * 1000 };
  pg = mkPage({ id: 'p3', species: 'dog', skills: ['坐下'] });
  pg._retrySkills(pg.data.pet);
  pending.shift().rej(new Error('net')); await tick();
  check('⑤ 补推又没成：记录留着下次再试', !!STORE['mm_skills_wip_p3']);
  pg.data.showTeach = true; Object.assign(pg.data, pg._skillSheetState());
  const on5 = pg.data.teachSkills.filter((c) => c.on).map((c) => c.label).join('|');
  check('⑤ 补推又没成：半屏打开时她挑的那几样还选着', on5 === '坐下|转圈', on5);

  STORE['mm_skills_wip_p3'] = { labels: ['坐下', '趴下'], ts: Date.now() - 25 * 60 * 60 * 1000 };
  pg = mkPage({ id: 'p3', species: 'dog', skills: ['坐下'] });
  let n5 = pending.length; pg._retrySkills(pg.data.pet);
  check('⑤ 隔了一天多：不再替她推（她多半已经在别处改过），记录清掉',
    pending.length === n5 && !STORE['mm_skills_wip_p3']);

  STORE['mm_skills_wip_p3'] = { labels: ['坐下'], ts: Date.now() - 60 * 1000 };
  pg = mkPage({ id: 'p3', species: 'dog', skills: ['坐下'] });
  n5 = pending.length; pg._retrySkills(pg.data.pet);
  check('⑤ 其实早就存上了：不白推一次', pending.length === n5 && !STORE['mm_skills_wip_p3']);

  console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
