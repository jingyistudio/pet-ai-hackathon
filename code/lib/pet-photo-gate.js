//
// 为什么要有：小程序创建页的识别开关（miniprogram/utils/config.js ENABLE_PET_VALIDATE）06-24 为自测省钱关掉后
//   一直没改回，三个月里任何照片都会被画成宠物——广场上出现了一只长着人脸的「宠物」ohn。
//   前端开关随下一版打开，但旧版本小程序、绕过前端的请求照样能直接调出图接口，所以出图接口自己也要判一次。
//
// 只拦两种（decidePetPhoto）：画面里根本没有动物 / 画面主体是人。
//   不拿 valid=false 当拦的理由：模糊、角度不对、3D 渲染图、手绘都会是 false，
//   「重新画一版」拿旧形象当参考时也会 false——那些交给前端「继续用 / 换一张」温和处理。
// 识别服务出错 / 没配 → 放行（fail-open）并计数：这道闸拦的是「人脸」这种少数情况，
//   不能因为识别服务抖一下就让所有人都画不了。计数挂在 /healthz 的 petCheck，看 failOpen 涨没涨。
//   （同一个道理：没计数的兜底等于没有，见 PROJECT_STATUS「临时关掉的校验开关」那条。）
//
// 🔴 超时不再直接放行（2026-09-19 · contract-3）：09-19 线上 /healthz petCheck = 5 次里 3 次「识别超时」放行，
//   这道闸大半次数没生效——而正式版 1.2.2 手机上那道识别是关着的，后台这道是唯一一道。
//   出图 POST 受微信 callContainer 15 秒上限所限，只能同步等 SYNC_WAIT_MS；等不到的，
//   调用方传 defer:true 时改成「接着在后台判」：同一个识别请求不丢、不重发，最多等到 LATE_CAP_MS，
//   和出图并行（出图本身 25–90 秒），出图写完成之前先看它——不像宠物就判这次失败、退回次数（api/genai/image.js）。
//   后台也判不出来（再超时 / 报错）才放行，单独记 failOpenAsync，绝不悄悄放。
//   计数口径：checked = passed + blockedNoAnimal + blockedHuman + failOpen + failOpenAsync + 还在后台判的；
//   deferred = 其中转去后台判的次数（它最后落进 passed / blocked* / failOpenAsync 之一）；
//   blockedLate = 后台判出来拦下的（已同时计入 blocked*）。ms = 最近 50 次识别真实耗时的 p50 / p90 / max，
//   用来判断 SYNC_WAIT_MS / LATE_CAP_MS 设多少合适（包括超过上限后才回来的那几次）。
import crypto from 'node:crypto';
import { validatePhoto, canValidatePhotos } from './genai/index.js';

const stats = {
  checked: 0, passed: 0, blockedNoAnimal: 0, blockedHuman: 0,
  failOpen: 0, skipped: 0, cacheHit: 0, lastBlockAt: null, lastError: '',
  deferred: 0, failOpenAsync: 0, blockedLate: 0,
};

// 最近 LAT_MAX 次识别的真实耗时（毫秒，只记拿到结果的；超过等待上限后才回来的也记，正好看出上限够不够）。
const LAT = [];
const LAT_MAX = 50;
function noteLatency(ms) { LAT.push(ms); if (LAT.length > LAT_MAX) LAT.shift(); }
function latencySummary() {
  if (!LAT.length) return { n: 0, p50: null, p90: null, max: null };
  const a = LAT.slice().sort((x, y) => x - y);
  const at = (q) => a[Math.min(a.length - 1, Math.floor(q * a.length))];
  return { n: a.length, p50: at(0.5), p90: at(0.9), max: a[a.length - 1] };
}
export function petCheckStats() { return { ...stats, ms: latencySummary() }; }

// 最近的识别结果：上传时 /api/genai/validate 已经判过的同一张图，出图时直接用，不再花一次钱。
//   多实例时命中不了就是多判一次（不到一分钱），不影响对错。只存判定字段，不存照片本身。
const CACHE = new Map();
const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 300;
function keyOf(photo) { return crypto.createHash('sha1').update(String(photo || '')).digest('hex'); }
export function rememberValidation(photo, r) {
  if (!photo || !r) return;
  const k = keyOf(photo);
  CACHE.delete(k);
  CACHE.set(k, { at: Date.now(), r: { valid: r.valid, hasAnimal: r.hasAnimal, humanMain: r.humanMain } });
  while (CACHE.size > MAX_ENTRIES) CACHE.delete(CACHE.keys().next().value);
}
function recall(photo) {
  const k = keyOf(photo);
  const hit = CACHE.get(k);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) { CACHE.delete(k); return null; }
  return hit.r;
}

// 纯函数：一次识别结果 → 放不放行（单测直接测它）。
//   hasAnimal / humanMain 是 null（模型没答）时按「不确定」放行。
export function decidePetPhoto(r) {
  if (!r) return { ok: true, reason: '' };
  if (r.hasAnimal === false) return { ok: false, reason: 'no_animal' };
  if (r.humanMain === true && r.valid === false) return { ok: false, reason: 'human_main' };
  return { ok: true, reason: '' };
}

// 出图 POST 里同步等多久：POST 要秒回 taskId（微信 callContainer 上限 15 秒，长请求还会 -606001），
//   前后还有登录、额度两次查库，留给识别的就这么多。08-12 实测这个模型单判 2.8–3.8 秒，
//   但那时没带后来追加的人格 + 主体两段指令，09-19 线上 5 次里 3 次超过它——所以超时的交给后台接着判（defer）。
const TIMEOUT_MS = 8000;
// 转去后台判时，从发出识别算起最多等多久（2026-09-19 · contract-3）。出图本身要 25–90 秒，
//   30 秒以内判完的，基本不会让出图多等一秒；判得比这还慢的放行并计 failOpenAsync。
//   调这个数先看 /healthz petCheck.ms 的 p90 / max，别拍脑袋。
const LATE_CAP_MS = 30000;

// 等 p 最多 ms 毫秒；到点回 { timeout: true }。p 本身只会 resolve（见下面 call 的写法），不会 reject。
function within(p, ms) {
  let timer;
  const t = new Promise((resolve) => { timer = setTimeout(() => resolve({ timeout: true }), Math.max(0, ms)); });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

function countDecision(r) {
  const d = decidePetPhoto(r);
  if (d.ok) stats.passed++;
  else {
    if (d.reason === 'no_animal') stats.blockedNoAnimal++; else stats.blockedHuman++;
    stats.lastBlockAt = new Date().toISOString();
  }
  return d;
}

/**
 * @param {string} photo  data:URL 或 http(s) URL（出图接口收到的那张参考图）
 * @param {{ species?: string, validate?: Function, timeoutMs?: number, defer?: boolean, lateCapMs?: number }} [opts]
 *   validate 只给单测注入。defer=true：同步等不到时不放行，改回 { ok:true, deferred:true, later }——
 *   later 是一个【只会 resolve】的 Promise，最多 lateCapMs（从发出识别算起）给出最终的 { ok, reason?, failOpen?, late:true }。
 * @returns {Promise<{ ok: boolean, reason?: string, skipped?: boolean, failOpen?: boolean, deferred?: boolean, later?: Promise }>}
 */
export async function checkPhotoBeforeGen(photo, opts = {}) {
  const validate = opts.validate || validatePhoto;
  if (!opts.validate && !canValidatePhotos()) { stats.skipped++; return { ok: true, skipped: true }; }
  stats.checked++;
  const hit = recall(photo);
  if (hit) { stats.cacheHit++; return countDecision(hit); }

  // 只发一次识别：同步等和后台接着等用的是同一个请求（不重发、不多花钱）。
  //   不管最后谁在等它，拿到结果都记进缓存——同一张照片「再画一版」时直接用，不再判一次。
  const t0 = Date.now();
  const call = Promise.resolve()
    .then(() => validate({ photo, species: opts.species, slot: 'front' }))
    .then((res) => { noteLatency(Date.now() - t0); rememberValidation(photo, res); return { done: true, res }; },
      (err) => ({ err }));
  const first = await within(call, opts.timeoutMs || TIMEOUT_MS);
  if (first.done) return countDecision(first.res); // done：模型回了话（哪怕没答全，decidePetPhoto 按「不确定」放行，同改之前）
  if (first.err || !opts.defer) {
    // 识别服务报错（很快就回来了，再等也没用）/ 调用方不肯等（没传 defer）→ 照老规矩放行并计数。
    stats.failOpen++;
    stats.lastError = first.err ? String((first.err && first.err.message) || first.err).slice(0, 120) : '识别超时';
    console.warn('[pet-photo-gate] 识别失败，放行：', stats.lastError);
    return { ok: true, failOpen: true };
  }
  stats.deferred++;
  const later = within(call, (opts.lateCapMs || LATE_CAP_MS) - (Date.now() - t0)).then((x) => {
    if (x.done) {
      const d = countDecision(x.res);
      if (!d.ok) stats.blockedLate++;
      return { ...d, late: true };
    }
    stats.failOpenAsync++;
    stats.lastError = x.err ? String((x.err && x.err.message) || x.err).slice(0, 120) : '识别超时（后台也没等到）';
    console.warn('[pet-photo-gate] 后台识别也没结果，放行：', stats.lastError);
    return { ok: true, failOpen: true, late: true };
  });
  return { ok: true, deferred: true, later };
}

// 单测用：清空缓存和计数
export function _resetForTest() {
  CACHE.clear();
  LAT.length = 0;
  for (const k of Object.keys(stats)) stats[k] = (k === 'lastBlockAt') ? null : (k === 'lastError' ? '' : 0);
}
