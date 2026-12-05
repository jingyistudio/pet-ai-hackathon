/**
 *
 * 跑法：node scripts/test-pet-photo-gate.mjs
 * 不出网：识别函数是注入的假函数；最后那条真识别函数走 GENERATION_MOCK 分支，也不出网。
 *
 *   ① 判法：只拦「没有动物」「主体是人且不像宠物照」；人抱宠物、3D 形象 / 手绘、模型没答 → 都放
 *   ② 走一遍：人像照不画、猫照照画；识别报错 / 卡住 → 放行（fail-open），不能因为识别抖一下让所有人画不了
 *   ③ 缓存：上传时判过的同一张图，出图时直接用，不再调一次识别（不再花一次钱）
 *   ④ 计数：拦下 / 放行 / 报错放行 / 缓存命中分开数（/healthz 的 petCheck 就是这份）
 *   ⑤ 真识别函数的结果里带着 hasAnimal / humanMain 两个字段
 *   ⑥ defer（2026-09-19 · contract-3）：8 秒没判完不放行，转后台接着判同一个请求；后台也判不出才放行并单独计数
 */
import { pathToFileURL } from 'node:url';

process.env.GENERATION_MOCK = '1';
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const imp = (p) => import(pathToFileURL(ROOT + p).href);
const { decidePetPhoto, checkPhotoBeforeGen, rememberValidation, petCheckStats, _resetForTest } = await imp('/lib/pet-photo-gate.js');
const { validatePetPhoto } = await imp('/lib/validate-photo.js');

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

// ① 判法
check('没有动物 → 拦', decidePetPhoto({ valid: false, hasAnimal: false, humanMain: true }).reason === 'no_animal');
check('主体是人、也不像宠物照 → 拦', decidePetPhoto({ valid: false, hasAnimal: true, humanMain: true }).reason === 'human_main');
check('人抱着宠物（valid=true）→ 放', decidePetPhoto({ valid: true, hasAnimal: true, humanMain: true }).ok);
check('3D 形象 / 手绘（valid=false 但有动物、主体不是人）→ 放，「重新画一版」拿旧形象当参考不能被拦', decidePetPhoto({ valid: false, hasAnimal: true, humanMain: false }).ok);
check('模型没答两个字段 → 放（不确定就别误拦）', decidePetPhoto({ valid: false, hasAnimal: null, humanMain: null }).ok);
check('没有识别结果 → 放', decidePetPhoto(null).ok);

// ② 走一遍（注入假识别）
_resetForTest();
const fake = (r) => async () => r;
let d = await checkPhotoBeforeGen('data:image/jpeg;base64,AAA', { validate: fake({ valid: false, hasAnimal: false, humanMain: true }) });
check('人像照 → 不画', !d.ok && d.reason === 'no_animal');
d = await checkPhotoBeforeGen('data:image/jpeg;base64,BBB', { validate: fake({ valid: true, hasAnimal: true, humanMain: false }) });
check('猫照 → 照画', d.ok);
d = await checkPhotoBeforeGen('data:image/jpeg;base64,CCC', { validate: async () => { throw new Error('照片识别 HTTP 502'); } });
check('识别服务报错 → 放行', d.ok && d.failOpen);
d = await checkPhotoBeforeGen('data:image/jpeg;base64,DDD', { validate: () => new Promise(() => {}), timeoutMs: 50 });
check('识别卡住 → 超时放行（出图 POST 要秒回）', d.ok && d.failOpen);

// ③ 缓存
rememberValidation('data:image/jpeg;base64,EEE', { valid: false, hasAnimal: false, humanMain: true });
let called = 0;
d = await checkPhotoBeforeGen('data:image/jpeg;base64,EEE', { validate: async () => { called++; return { valid: true, hasAnimal: true, humanMain: false }; } });
check('上传时判过的同一张图 → 直接用，不再调识别', called === 0 && !d.ok);

// ④ 计数
const s = petCheckStats();
check('计数：拦 2 / 放 1 / 报错放行 2 / 缓存命中 1', s.blockedNoAnimal === 2 && s.passed === 1 && s.failOpen === 2 && s.cacheHit === 1 && !!s.lastBlockAt, JSON.stringify(s));

// ⑤ 真识别函数（mock 模式）
const mock = await validatePetPhoto({ photo: 'data:image/jpeg;base64,AAA', species: 'cat', slot: 'front' });
check('识别结果带 hasAnimal / humanMain', mock.hasAnimal === true && mock.humanMain === false);

// ⑥ 等不到就转后台接着判（2026-09-19 · contract-3：线上 5 次里 3 次「识别超时」直接放行）
_resetForTest();
const slow = (ms, r) => () => new Promise((res) => setTimeout(() => res(r), ms));
let calls = 0;
const counted = (fn) => (...a) => { calls++; return fn(...a); };
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S1', { validate: counted(slow(120, { valid: false, hasAnimal: true, humanMain: true })), timeoutMs: 30, defer: true, lateCapMs: 2000 });
check('defer：同步没等到 → 先不放也不拦，交一个「后台结果」出去', d.ok && d.deferred && typeof (d.later && d.later.then) === 'function', JSON.stringify(d));
let late = await d.later;
check('defer：后台判出是人像 → 拦（late）', !late.ok && late.reason === 'human_main' && late.late === true, JSON.stringify(late));
check('defer：同一个识别请求，没有重发', calls === 1, `calls=${calls}`);
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S1', { validate: counted(async () => ({ valid: true, hasAnimal: true, humanMain: false })), defer: true });
check('defer：后台判出来的结果进了缓存，同一张照片再来直接拦（不再花钱）', !d.ok && d.reason === 'human_main' && calls === 1, JSON.stringify(d));
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S2', { validate: slow(80, { valid: true, hasAnimal: true, humanMain: false }), timeoutMs: 20, defer: true, lateCapMs: 2000 });
late = await d.later;
check('defer：后台判出是宠物 → 放', d.deferred && late.ok && !late.failOpen, JSON.stringify(late));
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S3', { validate: () => new Promise(() => {}), timeoutMs: 20, defer: true, lateCapMs: 120 });
late = await d.later;
check('defer：后台也等不到（过了上限）→ 放行，但单独记 failOpenAsync', late.ok && late.failOpen && late.late, JSON.stringify(late));
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S4', { validate: () => new Promise((_, rej) => setTimeout(() => rej(new Error('照片识别 HTTP 502')), 60)), timeoutMs: 20, defer: true, lateCapMs: 2000 });
late = await d.later;
check('defer：后台识别报错 → 放行，记 failOpenAsync', late.ok && late.failOpen, JSON.stringify(late));
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S5', { validate: async () => { throw new Error('照片识别 HTTP 502'); }, timeoutMs: 200, defer: true });
check('defer：识别当场就报错（再等也没用）→ 照老规矩立刻放行，不转后台', d.ok && d.failOpen && !d.deferred, JSON.stringify(d));
const s6 = petCheckStats();
check('计数：转后台 4 / 后台拦 1 / 后台放 1 / 后台放行兜底 2 / 当场报错 1 / 缓存 1',
  s6.deferred === 4 && s6.blockedLate === 1 && s6.blockedHuman === 2 && s6.passed === 1 && s6.failOpenAsync === 2 && s6.failOpen === 1 && s6.cacheHit === 1,
  JSON.stringify(s6));
check('计数：带识别耗时分布（p50 / p90 / max），只数拿到结果的', s6.ms && s6.ms.n === 2 && s6.ms.max >= s6.ms.p50 && s6.ms.p50 >= 60, JSON.stringify(s6.ms));
// 复核补（2026-09-19）：模型回了话但是空的 → 和改之前一样按「不确定」放行、记 passed，别算成「超时放行」
_resetForTest();
d = await checkPhotoBeforeGen('data:image/jpeg;base64,S6', { validate: async () => null, timeoutMs: 200, defer: true });
const s7 = petCheckStats();
check('空结果 → 放行记 passed（不是 failOpen / 不转后台）', d.ok && !d.failOpen && !d.deferred && s7.passed === 1 && s7.failOpen === 0 && s7.deferred === 0, JSON.stringify(s7));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n全过');
process.exit(fails ? 1 : 0);
