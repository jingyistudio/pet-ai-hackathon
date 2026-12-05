/**
 *
 * 跑法：node scripts/test-skill-stuck-cache-1019.mjs   （吃真的 pages/pet/pet.js：vm 沙盒 + 替身 api / store / track，不手抄逻辑）
 *
 * 根因：首页 loadPet 先拿本机缓存那份宠物摆一遍，缓存里的 skillGen 还是点「开始」之前的 pending=false
 *   → _learningFor 把本机「开始时间」记录（mm_skill_task_<id>）删了 → 服务器那份回来说在学，记录却没了 → _skillStuckFor 判卡住。
 *
 *   C1 🔴 原样复现那条路：开始成功 → 首页重新载（reLaunch）先摆【旧】缓存（pending=false）→ 再摆服务器那份（在学）→ 不出「重新试一次」、记录还在
 *   C2 开始成功 → 本机缓存那份 skillGen 也改成在学（pending / learning / task）；下次先摆缓存就直接「学着呢」、不卡
 *   C3 服务器说没在学了（做完 / 退了）→ 照旧删本机记录、右排回本领（别一直「学着呢」）
 *   C4 学完 → 本机缓存改回没在学
 *   C5 真卡住的照旧能摆出「重新试一次」：开始超过 30 分钟；本机没有记录（换手机 / 清缓存）而服务器说在学
 *   S  loadPet 缓存那一遍带 _fromCache；服务器那一遍不带
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('fs'); const vm = require('vm');
const MP = new URL('../miniprogram', import.meta.url).pathname;
const src = fs.readFileSync(MP + '/pages/pet/pet-page.js', 'utf8').replace(/\nmodule\.exports = PET_PAGE;\s*$/, '\nPage(PET_PAGE);\n') /* 10-19 首页逻辑拆进 pet-page.js：末尾导出换回 Page(…)，等于拆之前的 pet.js */;
let cfg = null; const STORE = {};
const api = {
  makeSkillClips: (petId, skills) => Promise.resolve({ taskId: 'skill:skill-test-1', skills, left: 3 }),
  updatePet: () => Promise.resolve({ ok: true }),
  pollSkillTask: () => Promise.resolve({ status: 'running' }),
};
const realSkills = (() => { const m = { exports: {} }; vm.runInNewContext(fs.readFileSync(MP + '/utils/pet-skills.js', 'utf8'), { module: m, exports: m.exports }); return m.exports; })();
let myPet = null;
const store = { getMyPet: () => myPet, setMyPet: (p) => { myPet = p; } };
const anyProxy = new Proxy(function () {}, { get: (t, k) => (k === '__esModule' ? false : anyProxy), apply: () => anyProxy });
function req(p) {
  if (/pet-skills/.test(p)) return realSkills;
  if (/utils\/api/.test(p)) return api;
  if (/utils\/store/.test(p)) return store;
  if (/utils\/track/.test(p)) return { track: () => {} };
  // 10-19 动作片预加载按「这只 + 这几段的地址」认（_armClipPreload 要把地址拼起来），替身得给真字符串
  if (/petMedia/.test(p)) return { pickAnim: (w, g) => w || g || '' };
  return anyProxy;
}
const timers = [];
const ctx = { require: req, module: { exports: {} }, exports: {}, console, Promise, Date, JSON, Object, Array, String, Number, Math,
  setTimeout: (f, ms) => { const t = setTimeout(f, ms); timers.push(t); return t; }, clearTimeout,
  Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), Component: () => {}, Behavior: () => ({}),
  wx: new Proxy({}, { get: (t, k) => {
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
let fails = 0; const check = (name, cond, extra) => { console.log((cond ? '✅ ' : '❌ ') + name + (cond ? '' : '  ' + JSON.stringify(extra || ''))); if (!cond) fails++; };

const ID = 'pet__r9o1tdxRm';
const KEY = 'mm_skill_task_' + ID;
const SG0 = { animatable: ['握手', '击掌', '转圈', '趴下'], left: 3, pending: false, needIdle: false, learning: [], task: '' };
const basePet = () => ({ id: ID, name: '图图', species: 'dog', animUnlocked: true, idleAnim: 'https://x/pets/idle/a.webp', skills: ['握手', '击掌'], skillClips: { 握手: {}, 击掌: {} }, skillGen: Object.assign({}, SG0) });
const serverLearning = () => Object.assign(basePet(), { skillGen: Object.assign({}, SG0, { pending: true, learning: ['转圈', '趴下'], task: 'skill:skill-test-1' }) });
// 首页重新载一遍：先摆缓存那份（loadPet 打 _fromCache 记号），再摆服务器那份——只看右排（applyPet 里就是拿 _skillRailState 摆的）
const paint = (pg, pet) => { pg.setData(Object.assign({ pet }, pg._skillRailState(pet, false))); };

(async () => {
  console.log('── C1 原样复现：开始 → 首页重新载先摆【旧】缓存 → 再摆服务器那份');
  {
    for (const k of Object.keys(STORE)) delete STORE[k];
    const OLD_CACHE = basePet(); // 点「开始」之前存下的那份：skillGen.pending=false
    myPet = JSON.parse(JSON.stringify(OLD_CACHE));
    const pg = mkPage(basePet());
    pg._skillStart(ID, ['转圈', '趴下'], false);
    await tick(); await tick();
    check('C1 开始成功：本机记下开始时间、右排「学着呢」、不卡', !!STORE[KEY] && STORE[KEY].at > 0 && pg.data.skillLearning === true && pg.data.skillStuck === false, { rec: STORE[KEY], l: pg.data.skillLearning, s: pg.data.skillStuck });
    paint(pg, Object.assign(JSON.parse(JSON.stringify(OLD_CACHE)), { _fromCache: true }));
    check('C1 🔴 先摆旧缓存（pending=false）：本机开始时间记录【没被删】', !!STORE[KEY], STORE);
    check('C1 旧缓存那一遍就照本机记录摆「学着呢」、不卡', pg.data.skillLearning === true && pg.data.skillStuck === false, { l: pg.data.skillLearning, s: pg.data.skillStuck });
    paint(pg, serverLearning());
    check('C1 🔴 服务器那份回来（在学）：不出「重新试一次」', pg.data.skillLearning === true && pg.data.skillStuck === false, { l: pg.data.skillLearning, s: pg.data.skillStuck });
  }

  console.log('\n── C2 开始成功 → 本机缓存也改成在学');
  {
    for (const k of Object.keys(STORE)) delete STORE[k];
    myPet = basePet();
    const pg = mkPage(basePet());
    pg._skillStart(ID, ['转圈', '趴下'], false);
    await tick(); await tick();
    const sg = myPet && myPet.skillGen;
    check('C2 缓存 skillGen：pending=true、learning=转圈/趴下、task=单号，别的字段（animatable / left）不丢', sg && sg.pending === true && sg.learning.join() === '转圈,趴下' && sg.task === 'skill:skill-test-1' && sg.animatable.length === 4 && sg.left === 3, sg);
    paint(pg, Object.assign(JSON.parse(JSON.stringify(myPet)), { _fromCache: true }));
    check('C2 下次先摆缓存：直接「学着呢」、不卡、记录还在', pg.data.skillLearning === true && pg.data.skillStuck === false && !!STORE[KEY]);
    myPet = { id: 'other', name: '别的', skillGen: Object.assign({}, SG0) };
    pg._cacheSkillGen(ID, { pending: true });
    check('C2 缓存里是别的宠物 → 不动它', myPet.id === 'other' && myPet.skillGen.pending === false);
    myPet = { id: ID, name: '图图' };
    pg._cacheSkillGen(ID, { pending: true });
    check('C2 缓存里没有 skillGen → 不凭空造', !('skillGen' in myPet));
  }

  console.log('\n── C3 服务器说没在学了 → 照旧删本机记录');
  {
    STORE[KEY] = { taskId: 'skill:skill-test-1', skills: ['转圈', '趴下'], at: Date.now() };
    const pg = mkPage(basePet());
    paint(pg, basePet()); // 服务器那份（不带 _fromCache）：pending=false
    check('C3 记录删了、右排回本领（不再「学着呢」）', !STORE[KEY] && pg.data.skillLearning === false, { rec: STORE[KEY], l: pg.data.skillLearning });
  }

  console.log('\n── C4 学完 → 本机缓存改回没在学');
  {
    myPet = serverLearning();
    STORE[KEY] = { taskId: 'skill:skill-test-1', skills: ['转圈', '趴下'], at: Date.now() };
    const pg = mkPage(serverLearning());
    pg._skillLearned({ 趴下: { webp: 'w', gif: 'g' } }, ['转圈']);
    check('C4 缓存 skillGen.pending=false / learning=[] / task=""，本机记录删了', myPet.skillGen.pending === false && myPet.skillGen.learning.length === 0 && myPet.skillGen.task === '' && !STORE[KEY], myPet.skillGen);
  }

  console.log('\n── C5 真卡住的照旧摆「重新试一次」');
  {
    STORE[KEY] = { taskId: 'skill:skill-old-1', skills: ['转圈'], at: Date.now() - 31 * 60 * 1000 };
    let pg = mkPage(serverLearning());
    paint(pg, serverLearning());
    check('C5 开始超过 30 分钟 → 卡住', pg.data.skillLearning === true && pg.data.skillStuck === true);
    delete STORE[KEY];
    pg = mkPage(serverLearning());
    paint(pg, serverLearning());
    check('C5 本机没有记录（换手机 / 清缓存）、服务器说在学 → 卡住（照旧给出口）', pg.data.skillLearning === true && pg.data.skillStuck === true);
  }

  console.log('\n── S 源码');
  check('S loadPet 缓存那一遍带 _fromCache', /if \(hadCache\) this\.applyPet\(Object\.assign\(\{\}, cached, \{ _fromCache: true \}\), false\);/.test(src));
  check('S _learningFor 只在不是缓存那一遍时删记录', /if \(sg && !sg\.pending && !pet\._fromCache\) \{ try \{ wx\.removeStorageSync\('mm_skill_task_' \+ pet\.id\); \} catch \(e\) \{\} return \[\]; \}/.test(src));
  check('S 服务器那份落缓存（store.setMyPet(pet)）不带 _fromCache（只在摆缓存时临时加）', !/store\.setMyPet\([^)]*_fromCache/.test(src));

  for (const t of timers) clearTimeout(t);
  console.log(fails ? `\n❌ 有 ${fails} 条没过` : '\n✅ 全部通过');
  process.exit(fails ? 1 : 0);
})();
