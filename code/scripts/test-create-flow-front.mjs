/**
 * 建档 → 出图 → 候选 → 补资料 → 内测码 这一路的前端（2026-09-19 · L4 修复线）—— 吃真文件的单测
 *   （vm 沙盒跑小程序源码，不手抄逻辑；只有 wx / getApp / 网络是假的）
 *
 * 跑法：node scripts/test-create-flow-front.mjs
 *
 *   ① 生成页：失败说真话（网络 / 画失败 / 模型内容审核 / 没认出小动物 / 次数用完各说各的）；
 *      「换一张照片」回原来那页建档页并清掉那张；「先回去看看」就是回上一页（M-CREATE-RETRY / create-10 / contract-3）
 *   ② 建档页：识别结果过期作废（create-13）；后台一定会拦的照片前端就拦（create-7）；「开始」防连点、跳页失败有兜底（create-14）；
 *      回来清照片（M-CREATE-RETRY）；新的一次建卡清掉上一只的表态和版本条（create-11）
 *   ③ 候选页：重画存完落回那一只、不进补资料页、清掉旧的会动版任务（create-1 / M-LOOK-VIDEO）；
 *      没保存上时另记完整请求、不覆盖本地那只、不清草稿（create-6）；朋友圈不发 / 没真形象不建宠物（M-SHARE）
 *   ④ 补资料页：没亲手改物种就不写物种；半岁 / 10 岁以上存成算得出的值（create-1 / M-AGE）
 *   ⑤ 内测码页：不再弹「不用体验码」（create-4）；后台说码没变高就不跳回生成页（create-12）
 *   ⑥ 静态：这几页 WXML 里绑的方法 JS 里都有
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
const tick = (n = 6) => new Promise(async (r) => { for (let i = 0; i < n; i++) await new Promise((x) => setTimeout(x, 2)); r(); });

// —— 假环境 ——————————————————————————————————————————————————————————
function makeEnv() {
  const env = {
    STORE: {},
    calls: { navigateTo: [], redirectTo: [], navigateBack: [], reLaunch: [], switchTab: [], modal: [], toast: [], hideShare: [] },
    modalReply: [],           // 依次回给 showModal 的结果（{confirm, content}）；空了就不回
    navFail: {},              // { navigateTo: true } → 该跳转走 fail
    pages: [],                // getCurrentPages() 返回
    app: { globalData: {} },
  };
  const S = env.STORE;
  env.wx = {
    getStorageSync: (k) => (k in S ? JSON.parse(JSON.stringify(S[k])) : ''),
    setStorageSync: (k, v) => { S[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync: (k) => { delete S[k]; },
    showModal: (o) => { env.calls.modal.push(o); const r = env.modalReply.shift(); if (r && o.success) o.success(r); },
    showToast: (o) => env.calls.toast.push(o),
    showLoading: () => {}, hideLoading: () => {},
    hideShareMenu: (o) => env.calls.hideShare.push(o), showShareMenu: () => {},
    getWindowInfo: () => ({ statusBarHeight: 20 }),
  };
  ['navigateTo', 'redirectTo', 'navigateBack', 'reLaunch', 'switchTab'].forEach((k) => { // switchTab：10-20 起回首页（底栏标签页）
    env.wx[k] = (o) => { env.calls[k].push(o); if (env.navFail[k]) { if (o.fail) o.fail({ errMsg: k + ':fail' }); } else if (o.success) o.success(); };
  });
  return env;
}

function loadCjs(env, rel, requireMap = {}, extraGlobals = {}) {
  let pageCfg = null;
  const box = Object.assign({
    module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, isNaN, parseInt,
    encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout,
    wx: env.wx, getApp: () => env.app, getCurrentPages: () => env.pages,
    Page: (cfg) => { pageCfg = cfg; },
  }, extraGlobals);
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).sort((a, b) => b.length - a.length).find((k) => p.endsWith(k));
    if (!key && /utils\/tab-nav$/.test(p)) return loadCjs(env, '/utils/tab-nav.js', {}).exports; // 10-20 回首页走 tab-nav：给真的、同一个假 wx
    return key ? requireMap[key] : {};
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return { cfg: pageCfg, exports: box.module.exports };
}

// 页面实例：data 深拷贝 + setData 支持 'a.b' 路径
function instance(cfg, route) {
  const inst = Object.assign({}, cfg);
  inst.route = route;
  inst.data = JSON.parse(JSON.stringify(cfg.data || {}));
  inst.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => {
      const parts = k.split('.');
      let o = this.data;
      for (let i = 0; i < parts.length - 1; i++) { o[parts[i]] = o[parts[i]] || {}; o = o[parts[i]]; }
      o[parts[parts.length - 1]] = patch[k];
    });
    if (typeof cb === 'function') cb.call(this);
  };
  return inst;
}

const noop = () => {};
const trackMod = { track: noop };
const realStore = (env) => loadCjs(env, '/utils/store.js', { './request': { request: () => Promise.reject(new Error('x')) } }).exports;
const personas = (env) => loadCjs(env, '/utils/personas.js').exports;
const breedList = (env) => loadCjs(env, '/utils/breed-list.js').exports;

// ═══ ① 生成页 ═══════════════════════════════════════════════════════════
// 计时器缩 1000 倍：轮询 1.5s → 1.5ms，整体上限 160s → 160ms（真实页面逻辑不变）
const fastTimeout = (fn, ms) => setTimeout(fn, Math.max(0, (ms || 0) / 1000));

function loadGen(env, reqImpl) {
  return loadCjs(env, '/pages/generating/generating.js', {
    '/utils/api': { request: reqImpl },
    '/utils/track': trackMod,
    '/utils/haptics': { lightTap: noop },
    '/utils/personas': personas(env),
  }, { setTimeout: fastTimeout }).cfg;
}
async function runGen(reqImpl, opts = {}) {
  const env = makeEnv();
  const photo = 'data:image/jpeg;base64,AAAA';
  env.app.globalData.genInput = Object.assign({ photo, name: '团子', species: 'dog', mode: 'create', createNew: true }, opts.gen || {});
  if (opts.draft !== false) env.STORE.mm_create_draft = { photoData: { front: opts.draftPhoto || photo }, name: '团子', species: 'dog', frontSubject: '柯基', frontPersona: 'ENFP', speciesAuto: true, ts: Date.now() };
  env.pages = opts.pages || [{ route: 'pages/pet/pet' }, { route: 'pages/create/create' }, { route: 'pages/generating/generating' }];
  const cfg = loadGen(env, reqImpl);
  const g = instance(cfg, 'pages/generating/generating');
  g.onLoad({ name: encodeURIComponent('团子') });
  await new Promise((r) => setTimeout(r, 120));
  return { env, g };
}
const pollReq = (pollBody) => (path, o) => {
  if (o && o.method === 'POST') return Promise.resolve({ taskId: 't1' });
  return Promise.resolve(pollBody);
};

{
  const { env, g } = await runGen(pollReq({ status: 'error', code: 'content_blocked', error: 'InputImageSensitiveContentDetected' }));
  check('① 模型内容审核拦下 → 「这张照片没能画出来」、主按钮换照片、第二颗不显示', g.data.failKind === 'blocked' && g.data.failTitle === '这张照片没能画出来' && g.data.failPrimaryText === '换一张照片' && g.data.failSecondaryText === '', JSON.stringify([g.data.failKind, g.data.failTitle]));
  check('① 原始报错不给用户看', g.data.failSub.indexOf('Input') < 0 && g.data.failSub.indexOf('网络') < 0);
  check('① 画不了的那张：草稿里删掉照片，名字留着', env.STORE.mm_create_draft && env.STORE.mm_create_draft.photoData.front === '' && env.STORE.mm_create_draft.name === '团子' && !env.STORE.mm_create_draft.frontSubject);
  check('① 留下「回建档页清照片」标记', env.app.globalData.createDropPhoto === true);
  g.onRetry();
  check('① 这时点主按钮＝回上一页建档页（不新开）', env.calls.navigateBack.length === 1 && env.calls.redirectTo.length === 0);
}
{
  const { g } = await runGen(pollReq({ status: 'error', code: 'not_pet', error: 'x' }));
  check('① 出图时并行识别判「没有小动物」（轮询带 code=not_pet）→ 换一张 TA 的照片吧', g.data.failKind === 'not_pet' && g.data.failSecondaryText === '');
}
{
  const { g } = await runGen((p, o) => (o && o.method === 'POST') ? Promise.resolve({ status: 'not_pet', error: '这张照片里好像没有小动物，换一张 TA 的照片试试～' }) : Promise.resolve(null));
  check('① 出图前的闸直接拦下（POST 回 not_pet）→ 同一个失败态，第二颗按钮不显示', g.data.failKind === 'not_pet' && g.data.failSecondaryText === '');
}
{
  const { env, g } = await runGen(pollReq({ status: 'error', error: 'provider 500' }));
  check('① 后台说画失败了（没带 code）→ 「这次没画出来」，不说网络', g.data.failKind === 'error' && g.data.failSub.indexOf('网络') < 0, g.data.failSub);
  check('① 普通失败不动草稿、不留清照片标记', env.STORE.mm_create_draft.photoData.front !== '' && !env.app.globalData.createDropPhoto);
  g.onSecondary();
  check('① 「换一张照片」→ 回原来那页建档页 + 清照片标记 + 草稿里删掉这张', env.calls.navigateBack.length === 1 && env.calls.redirectTo.length === 0 && env.app.globalData.createDropPhoto === true && env.STORE.mm_create_draft.photoData.front === '');
}
{
  const { g } = await runGen((p, o) => Promise.reject(Object.assign(new Error('request:fail timeout'), {})));
  check('① 请求没到后台（没有状态码）→ 这才说网络', g.data.failKind === 'network' && g.data.failTitle === '这次没连上' && g.data.failSub.indexOf('网络') >= 0, g.data.failTitle);
}
{
  const { g } = await runGen((p, o) => Promise.reject(Object.assign(new Error('HTTP 500'), { status: 500 })));
  check('① 后台回了 500（有状态码）→ 不说网络', g.data.failKind === 'error');
}
{
  const { env, g } = await runGen((p, o) => (o && o.method === 'POST') ? Promise.resolve({ status: 'limit', limitTier: 'free', limitTitle: '想再做一张？', error: 'e' }) : Promise.resolve(null));
  check('① 次数用完：第二颗是「先回去看看」', g.data.failKind === 'limit' && g.data.failSecondaryText === '先回去看看');
  g.onSecondary();
  check('① 「先回去看看」＝回上一页，不新开建档页、不清照片', env.calls.navigateBack.length === 1 && env.calls.redirectTo.length === 0 && !env.app.globalData.createDropPhoto);
}
{
  // 上一页不是建档页（建档页那次是栈满 redirectTo 过来的）→ 新开一页，意图保住
  const { env, g } = await runGen(pollReq({ status: 'error' }), { pages: [{ route: 'pages/pet/pet' }, { route: 'pages/generating/generating' }], gen: { isReroll: true } });
  g.onChangePhoto();
  const u = (env.calls.redirectTo[0] || {}).url || '';
  check('① 上一页不是建档页 → redirectTo 新开，带上「新建一只」和 reroll', env.calls.navigateBack.length === 0 && u.indexOf('/pages/create/create?') === 0 && u.indexOf('createNew=1') > 0 && u.indexOf('reroll=1') > 0, u);
}
{
  const { env } = await runGen(pollReq({ status: 'error', code: 'content_blocked' }), { draftPhoto: 'data:image/jpeg;base64,OTHER' });
  check('① 草稿里是另一张照片（另一次没做完的）→ 不去碰它', env.STORE.mm_create_draft.photoData.front === 'data:image/jpeg;base64,OTHER');
}
{
  const { env } = await runGen(pollReq({ status: 'error', code: 'content_blocked' }), { gen: { regenPetId: 'B', createNew: false, mode: 'regen' } });
  check('① 重画一版那条线不动新建草稿', env.STORE.mm_create_draft.photoData.front !== '');
}

// ═══ ② 建档页 ═══════════════════════════════════════════════════════════
function loadCreate(env, reqImpl, cfgOver = {}) {
  const store = realStore(env);
  const cfg = loadCjs(env, '/pages/create/create.js', {
    '/utils/request': { request: reqImpl },
    '/utils/track': trackMod,
    '/utils/config': Object.assign({ ENABLE_PET_VALIDATE: true }, cfgOver),
    '/utils/store': store,
    '/utils/img-check': { precheck: () => Promise.resolve(''), waitCheck: () => Promise.resolve('pass'), isBlocked: () => false, showViolation: noop },
    '/utils/img-upload': { compressForUpload: () => Promise.resolve({ dataUrl: 'data:image/jpeg;base64,ZZ', path: '/tmp/z' }) },
  }).cfg;
  const c = instance(cfg, 'pages/create/create');
  return c;
}
function deferredReq() {
  const q = [];
  const fn = () => new Promise((resolve, reject) => q.push({ resolve, reject }));
  fn.q = q;
  return fn;
}
const setPhoto = (c, key, dataUrl, path) => { c._photoData = c._photoData || {}; c._photoData[key] = dataUrl; c.setData({ ['photos.' + key]: path }); };

{
  const env = makeEnv();
  const req = deferredReq();
  const c = loadCreate(env, req);
  c.onLoad({});
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c.validatePhoto('front', 'data:A');
  setPhoto(c, 'front', 'data:B', '/tmp/b');
  c.validatePhoto('front', 'data:B');
  req.q[0].resolve({ valid: false, confidence: 'high', hasAnimal: false, subject: 'unknown' });
  await tick();
  check('② create-13：上一张的「不是宠物」回来晚了 → 新选的这张不被清掉、也不弹窗', c.data.photos.front === '/tmp/b' && env.calls.modal.length === 0);
  check('② create-13：过期结果不收「正在认识 TA…」（留给最新那次）', c.data.recognizing === true);
  req.q[1].resolve({ valid: true, confidence: 'high', subject: '柯基', hasAnimal: true, humanMain: false });
  await tick();
  check('② create-13：最新那次回来 → 按这张认物种、收起识别中', c.data.species === 'dog' && c.data.recognizing === false);
}
{
  const env = makeEnv();
  const req = deferredReq();
  const c = loadCreate(env, req);
  c.onLoad({});
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c.validatePhoto('front', 'data:A');
  c.onClear({ currentTarget: { dataset: { key: 'front' } } });
  check('② create-13：照片清掉 → 识别中立刻收起', c.data.recognizing === false);
  req.q[0].resolve({ valid: true, subject: '橘猫' });
  await tick();
  check('② create-13：清掉之后才回来的结果不改物种、不写品种', c.data.species === 'cat' && !c.data.speciesAuto && c._frontSubject === '');
}
for (const [label, r, hard] of [
  ['没有动物、只是「中等把握」→ 硬拦', { valid: false, confidence: 'medium', hasAnimal: false, humanMain: false }, true],
  ['主体是人、「低把握」→ 硬拦', { valid: false, confidence: 'low', hasAnimal: true, humanMain: true }, true],
  ['拿不准、但看得到动物 → 还能「继续用这张」', { valid: false, confidence: 'medium', hasAnimal: true, humanMain: false }, false],
  ['模型没答 hasAnimal、中等把握 → 还能「继续用这张」', { valid: false, confidence: 'medium', hasAnimal: null, humanMain: null }, false],
]) {
  const env = makeEnv();
  const req = deferredReq();
  const c = loadCreate(env, req);
  c.onLoad({});
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c.validatePhoto('front', 'data:A');
  req.q[0].resolve(r);
  await tick();
  const m = env.calls.modal[0] || {};
  const ok = hard ? (m.title === '换张照片试试' && c.data.photos.front === '') : (m.title === '这张能用吗？' && c.data.photos.front === '/tmp/a');
  check('② create-7：' + label, ok, JSON.stringify([m.title, c.data.photos.front]));
}
{
  const env = makeEnv();
  const c = loadCreate(env, deferredReq());
  c.onLoad({});
  c.onShow();
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c.setData({ agreePrivacy: true });
  c.onGenerate(); c.onGenerate();
  await tick();
  check('② create-14：连点两下只开一个生成页', env.calls.navigateTo.length === 1, String(env.calls.navigateTo.length));
  c.onShow(); // 从生成页回来
  c.onGenerate();
  await tick();
  check('② create-14：回到本页后能再点', env.calls.navigateTo.length === 2);
}
{
  // 复核补（2026-09-19）：生成页「换一张照片」改成 navigateBack 回这一页后，「这只已经看过候选图」的标记不能丢——
  //   丢了下一次「开始」又算「新宠物第一次」，绕一圈失败页就把免费那张刷回来。
  const env = makeEnv();
  const c = loadCreate(env, deferredReq());
  c.onLoad({ createNew: '1' });
  c.onShow();
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c.setData({ agreePrivacy: true });
  c.onGenerate();
  await tick();
  check('② 第一次开始 → 不算重做', env.app.globalData.genInput && env.app.globalData.genInput.isReroll === false);
  c.onShow(); // 第一次就失败，回来换照片（没看过候选图）
  setPhoto(c, 'front', 'data:B', '/tmp/b');
  c.onGenerate();
  await tick();
  check('② 没看过候选图就回来 → 照旧算第一次', env.app.globalData.genInput.isReroll === false);
  env.app.globalData.genInput.isReroll = true; // 候选页「再试一次」在同一份 genInput 上标的
  c.onShow(); // 那次重做又失败，生成页 navigateBack 回这一页
  setPhoto(c, 'front', 'data:C', '/tmp/c');
  c.onGenerate();
  await tick();
  check('② 看过候选图后绕失败页回来 → 仍算重做（不把免费那张刷回来）', env.app.globalData.genInput.isReroll === true);
}
{
  const env = makeEnv();
  env.navFail.navigateTo = true;
  const c = loadCreate(env, deferredReq());
  c.onLoad({});
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c.setData({ agreePrivacy: true });
  c.onGenerate();
  await tick();
  check('② 页面栈满 navigateTo 失败 → redirectTo 生成页（不再点了没反应）', env.calls.redirectTo.length === 1 && /generating/.test(env.calls.redirectTo[0].url));
}
{
  const env = makeEnv();
  const c = loadCreate(env, deferredReq());
  c.onLoad({});
  c.onShow();
  setPhoto(c, 'front', 'data:A', '/tmp/a');
  c._frontSubject = '柯基';
  c.setData({ name: '团子', species: 'dog', speciesAuto: true, detectedLabel: '狗', resumed: true, resumedText: '上次的照片还在，直接开始就行' });
  env.app.globalData.createDropPhoto = true;
  c.onShow();
  check('② 从生成页「换一张照片」回来 → 照片格清空、提示条收起、名字物种留着', c.data.photos.front === '' && !c.data.resumed && c.data.name === '团子' && c.data.species === 'dog' && !c.data.speciesAuto);
  check('② 标记用过即清、识别结果一起清', env.app.globalData.createDropPhoto === false && c._frontSubject === '' && !(c._photoData && c._photoData.front));
  check('② 草稿里只剩名字', env.STORE.mm_create_draft && env.STORE.mm_create_draft.photoData.front === '' && env.STORE.mm_create_draft.name === '团子');
}
{
  const env = makeEnv();
  env.STORE.mm_create_draft = { photoData: { front: 'data:image/jpeg;base64,AA' }, name: '团子', species: 'dog', ts: Date.now() };
  env.app.globalData.createDropPhoto = true;
  const c = loadCreate(env, deferredReq());
  c.onLoad({});
  c.onShow();
  check('② 新开的建档页（redirectTo 过来）带着标记 → 只带回名字，不带那张照片', c.data.photos.front === '' && c.data.name === '团子' && /名字还在/.test(c.data.resumedText), c.data.resumedText);
}
{
  const env = makeEnv();
  env.STORE.mm_create_draft = { photoData: { front: 'data:image/jpeg;base64,AA' }, name: '', species: 'cat', ts: Date.now() };
  const c = loadCreate(env, deferredReq());
  c.onLoad({});
  check('② 没有标记时草稿照旧带回照片（原行为不变）', c.data.photos.front === 'data:image/jpeg;base64,AA' && c.data.resumed === true);
}
{
  const env = makeEnv();
  env.app.globalData.personaVote = { key: 'n:', type: 'ISTP' };
  env.app.globalData.candVersions = { key: 'n:', list: ['https://x/1.png', 'https://x/2.png'] };
  loadCreate(env, deferredReq()).onLoad({ createNew: '1' });
  check('② create-11：新的一次建卡 → 清掉上一只的性格表态和版本条', env.app.globalData.personaVote === null && env.app.globalData.candVersions === null);
  env.app.globalData.personaVote = { key: 'n:', type: 'ISTP' };
  loadCreate(env, deferredReq()).onLoad({ createNew: '1', reroll: '1' });
  check('② create-11：候选页「换照片」带 reroll=1 回来 → 留着', env.app.globalData.personaVote && env.app.globalData.personaVote.type === 'ISTP');
}

// ═══ ③ 候选页 ═══════════════════════════════════════════════════════════
function loadCand(env, createPet) {
  const store = realStore(env);
  const cfg = loadCjs(env, '/pages/candidate/candidate.js', {
    '/utils/track': trackMod,
    '/utils/store': store,
    '/utils/api': { createPet },
    '/utils/personas': personas(env),
    '/utils/subscribe': { maybeAskReminderSub: () => Promise.resolve(false) },
  }).cfg;
  return { cfg, store };
}
const IMG = 'https://cdn.example/pet-new.png';
async function accept(env, createPet, query) {
  const { cfg, store } = loadCand(env, createPet);
  const k = instance(cfg, 'pages/candidate/candidate');
  k.onLoad(query || { img: encodeURIComponent(IMG), pt: 'ENFP' });
  k.onAccept();
  await tick(10);
  return { k, cfg, store };
}

{
  const { cfg } = loadCand(makeEnv(), () => Promise.resolve({}));
  check('③ M-SHARE：候选页不再自带朋友圈卡', typeof cfg.onShareTimeline !== 'function');
  const env = makeEnv();
  const { cfg: cfg2 } = loadCand(env, () => Promise.resolve({}));
  instance(cfg2, 'pages/candidate/candidate').onShow();
  check('③ M-SHARE：进页就把朋友圈菜单关掉', env.calls.hideShare.length === 1 && JSON.stringify(env.calls.hideShare[0].menus) === '["shareTimeline"]');
}
{
  const env = makeEnv();
  let called = 0;
  env.app.globalData.genInput = {};
  const { k } = await accept(env, () => { called++; return Promise.resolve({ pet: { id: 'x' } }); }, { from: 'timeline' });
  check('③ M-SHARE：没真画出来的形象（朋友圈打开，屏幕上是官方咪咪）→ 不建宠物、请他先传照片', called === 0 && (env.calls.modal[0] || {}).title === '先传一张 TA 的照片', JSON.stringify(k.data.candImg));
}
{
  // create-1：重画第二只 B，线上后台回的是第一只 A
  const env = makeEnv();
  env.STORE.mm_pet_id = 'A';
  env.STORE.mm_active_pet_id = 'B';
  env.STORE.mm_mypet = { id: 'B', name: '豆豆', avatar: 'https://old/b.png', idleAnim: 'https://old/b.webp', poster: 'https://old/p.png', persona: { type: 'ISFP' } };
  env.STORE.mm_genv_task_B = { taskId: 'v-old', ts: Date.now() };
  env.app.globalData.genInput = { regenPetId: 'B', name: '豆豆', species: 'dog', mode: 'regen' };
  let sent = null;
  await accept(env, (p) => { sent = p; return Promise.resolve({ pet: { id: 'A', name: '咪咪' }, updated: true }); });
  check('③ create-1：重画带的是 B 的 id', sent && sent.id === 'B' && !sent.createNew);
  check('③ create-1：存完「当前在玩的」是 B，不是后台回的 A', env.STORE.mm_active_pet_id === 'B' && env.STORE.mm_pet_id === 'B', JSON.stringify([env.STORE.mm_active_pet_id, env.STORE.mm_pet_id]));
  const go = (env.calls.switchTab[0] || {}).url || '';
  check('③ create-1：重画完直接回宠物房（switchTab + 重新加载），不进「再认识 TA 一下」', go === '/pages/pet/pet' && env.calls.reLaunch.length === 0 && env.app.globalData.tabIntent && env.app.globalData.tabIntent.reload === 1, go);
  check('③ create-1：本地记录还是 B（名字不变），换上新形象、旧会动版清掉', env.STORE.mm_mypet.id === 'B' && env.STORE.mm_mypet.name === '豆豆' && env.STORE.mm_mypet.avatar === IMG && !env.STORE.mm_mypet.idleAnim && !env.STORE.mm_mypet.poster);
  check('③ M-LOOK-VIDEO：B 之前在做的会动版任务记录删掉（不再接回旧样子）', !('mm_genv_task_B' in env.STORE));
}
{
  // create-6：已经养过一只 A，再养一只狗，网络断了，点「先去看看」
  const env = makeEnv();
  env.STORE.mm_pet_id = 'A';
  env.STORE.mm_mypet = { id: 'A', name: '咪咪', avatar: 'https://old/a.png' };
  env.STORE.mm_create_draft = { photoData: { front: 'data:x' }, name: '豆豆', ts: Date.now() };
  env.app.globalData.genInput = { createNew: true, name: '豆豆', species: 'dog', breed: '柯基', mode: 'create_new' };
  env.modalReply.push({ confirm: false }); // 「没保存上」→ 先去看看
  await accept(env, () => Promise.reject(new Error('request:fail')));
  const pend = env.STORE.mm_pending_create;
  check('③ create-6：完整请求另存一份（名字 / 形象 / 物种 / 品种 / 新建）', pend && pend.payload && pend.payload.name === '豆豆' && pend.payload.imageUrl === IMG && pend.payload.species === 'dog' && pend.payload.breed === '柯基' && pend.payload.createNew === true, JSON.stringify(pend));
  check('③ create-6：本地那只 A 没被覆盖', env.STORE.mm_mypet.id === 'A' && env.STORE.mm_mypet.name === '咪咪');
  check('③ create-6：「先去看看」不清建档草稿', !!env.STORE.mm_create_draft);
  check('③ create-6：进宠物房（10-20 起 switchTab + 重新加载，不整页重开）', ((env.calls.switchTab[0] || {}).url || '') === '/pages/pet/pet' && env.calls.reLaunch.length === 0);
}
{
  // create-6：第一只（本机没存过 id），没保存上 → 本地留一份没 id 的，带真实物种
  const env = makeEnv();
  env.app.globalData.genInput = { name: '豆豆', species: 'dog', breed: '柯基', mode: 'create' };
  env.modalReply.push({ confirm: false });
  await accept(env, () => Promise.reject(new Error('request:fail')));
  check('③ create-6：第一只没存上 → 本地留一份，物种是狗不是猫', env.STORE.mm_mypet && !env.STORE.mm_mypet.id && env.STORE.mm_mypet.species === 'dog' && env.STORE.mm_mypet.breed === '柯基' && env.STORE.mm_mypet.avatar === IMG);
}
{
  // 新建成功 → 本地记录带 id 和物种，去补资料页；之前记下的同一张的补存请求删掉
  const env = makeEnv();
  env.STORE.mm_pending_create = { payload: { imageUrl: IMG, name: '豆豆' }, ts: 1 };
  env.app.globalData.genInput = { createNew: true, name: '豆豆', species: 'dog', mode: 'create_new' };
  await accept(env, () => Promise.resolve({ pet: { id: 'N' }, created: true }));
  check('③ 新建成功：本地记录是这一只（带 id、物种）', env.STORE.mm_mypet.id === 'N' && env.STORE.mm_mypet.species === 'dog' && env.STORE.mm_mypet.avatar === IMG);
  check('③ 新建成功：去「再认识 TA 一下」并带上物种', ((env.calls.reLaunch[0] || {}).url || '') === '/pages/petinfo/petinfo?petId=N&species=dog');
  check('③ 新建成功：同一张的补存请求删掉（不会再补出一只一样的）', !('mm_pending_create' in env.STORE));
}
{
  // 名字被拦 → 改名后又没存上 → 先去看看：本地 A 的名字不能被改掉
  const env = makeEnv();
  env.STORE.mm_pet_id = 'A';
  env.STORE.mm_mypet = { id: 'A', name: '咪咪', avatar: 'https://old/a.png' };
  env.app.globalData.genInput = { createNew: true, name: '坏名字', species: 'cat', mode: 'create_new' };
  env.modalReply.push({ confirm: true, content: '团子' });  // 换个名字
  env.modalReply.push({ confirm: false });                  // 没保存上 → 先去看看
  let n = 0;
  await accept(env, () => (++n === 1)
    ? Promise.reject(Object.assign(new Error('blocked'), { status: 422, code: 'content_blocked', data: { code: 'content_blocked' } }))
    : Promise.reject(new Error('request:fail')));
  check('③ 改名那一下不会改到账号里原来那只的本地记录', env.STORE.mm_mypet.id === 'A' && env.STORE.mm_mypet.name === '咪咪' && env.STORE.mm_pending_create.payload.name === '团子');
}

// ═══ ④ 补资料页 ═════════════════════════════════════════════════════════
function loadInfo(env, updatePet) {
  const store = realStore(env);
  const cfg = loadCjs(env, '/pages/petinfo/petinfo.js', {
    '/utils/api.js': { updatePet, getMe: () => Promise.resolve({ pets: [] }) },
    '/utils/store.js': store,
    '/utils/breed-list.js': breedList(env),
    '/utils/subscribe': { maybeAskReminderSub: () => Promise.resolve(false) },
  }).cfg;
  return instance(cfg, 'pages/petinfo/petinfo');
}
{
  const env = makeEnv();
  env.STORE.mm_mypet = { id: 'A', name: '咪咪' };
  const sent = [];
  const p = loadInfo(env, (id, body) => { sent.push([id, body]); return Promise.resolve({}); });
  p.onLoad({ petId: 'B', species: 'dog' });
  check('④ 本机记录是另一只 → 标题不顶着它的名字', p.data.petName === 'TA');
  p.onSave();
  await tick();
  check('④ create-1：什么都没点直接「好了」→ 不发请求（物种不写回去）', sent.length === 0 && ((env.calls.switchTab[0] || {}).url === '/pages/pet/pet') && env.calls.reLaunch.length === 0); // 10-20 起 switchTab
}
{
  const env = makeEnv();
  const sent = [];
  const p = loadInfo(env, (id, body) => { sent.push([id, body]); return Promise.resolve({}); });
  p.onLoad({ petId: 'N', species: 'dog' });
  p.onAge({ currentTarget: { dataset: { v: '半岁' } } });
  p.onSave();
  await tick();
  check('④ M-AGE：点「半岁」存「6 个月」，没改物种就不写物种', sent.length === 1 && sent[0][1].age === '6 个月' && !('species' in sent[0][1]), JSON.stringify(sent[0]));
}
{
  const env = makeEnv();
  const sent = [];
  const p = loadInfo(env, (id, body) => { sent.push([id, body]); return Promise.resolve({}); });
  p.onLoad({ petId: 'N', species: 'dog' });
  p.onSpecies({ currentTarget: { dataset: { k: 'cat' } } });
  p.onAge({ currentTarget: { dataset: { v: '10 岁以上' } } });
  p.onSave();
  await tick();
  check('④ 亲手改了物种照旧存；「10 岁以上」存「10 岁」', sent.length === 1 && sent[0][1].species === 'cat' && sent[0][1].age === '10 岁', JSON.stringify(sent[0]));
}
{
  const env = makeEnv();
  const sent = [];
  const p = loadInfo(env, (id, body) => { sent.push([id, body]); return Promise.resolve({}); });
  p.onLoad({ petId: 'N', species: 'dog' });
  p.onAge({ currentTarget: { dataset: { v: '2 岁' } } });
  p.onSave();
  await tick();
  check('④ 其它年龄原样存', sent[0][1].age === '2 岁');
}

// ═══ ⑤ 内测码页 ═════════════════════════════════════════════════════════
function loadBeta(env, reqImpl) {
  const cfg = loadCjs(env, '/pages/beta/beta.js', {
    '/utils/circle': { guardGate: noop, cachedMember: () => true, setCachedMember: noop },
    '/utils/request': { request: reqImpl },
    '/utils/api': { createLead: () => Promise.resolve({}), getCircleStatus: () => Promise.resolve({ member: true, via: 'invite' }) },
    '/utils/track': trackMod,
  }).cfg;
  return instance(cfg, 'pages/beta/beta');
}
{
  const env = makeEnv();
  const b = loadBeta(env, () => Promise.resolve({ valid: true }));
  b.onLoad({ returnTo: 'generating' });
  await tick();
  check('⑤ create-4：被朋友邀请来的人次数用完来输码 → 不再弹「不用体验码」', env.calls.modal.length === 0);
}
{
  const env = makeEnv();
  env.app.globalData.genInput = { photo: 'data:x', name: '团子' };
  const b = loadBeta(env, () => Promise.resolve({ valid: true, kept: true, message: '你现在的码额度更高，已经帮你留着啦' }));
  b.onLoad({ returnTo: 'generating' });
  b.setData({ code: 'DEMO2026' });
  b.onActivate();
  await tick();
  check('⑤ create-12：码没比现在的高 → 说清楚、不跳回生成页、不记到本机', (env.calls.modal[0] || {}).content === '你现在的码额度更高，已经帮你留着啦' && env.calls.redirectTo.length === 0 && !('mm_beta_code' in env.STORE));
}
{
  const env = makeEnv();
  env.app.globalData.genInput = { photo: 'data:x', name: '团子' };
  const b = loadBeta(env, () => Promise.resolve({ valid: true }));
  b.onLoad({ returnTo: 'generating' });
  b.setData({ code: 'DEMOREVIEW' });
  b.onActivate();
  await tick();
  check('⑤ 老后台（不回 kept）照旧放行回生成页', env.calls.redirectTo.length === 1 && /generating/.test(env.calls.redirectTo[0].url) && env.STORE.mm_beta_code === 'DEMOREVIEW');
}

// ═══ ⑥ 静态：WXML 绑的方法 JS 里都有 ═════════════════════════════════════
for (const pg of ['create/create', 'generating/generating', 'candidate/candidate', 'petinfo/petinfo', 'beta/beta']) {
  const env = makeEnv();
  const { cfg } = loadCjs(env, '/pages/' + pg + '.js', {
    '/utils/personas': personas(env), '/utils/breed-list.js': breedList(env), '/utils/store': realStore(env), '/utils/store.js': realStore(env),
  });
  const wxml = readFileSync(MP + '/pages/' + pg + '.wxml', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const names = [...wxml.matchAll(/(?:bind|catch)[a-z]+="([A-Za-z_]\w*)"/g)].map((m) => m[1]);
  const missing = names.filter((n) => typeof cfg[n] !== 'function');
  check('⑥ ' + pg + '.wxml 绑的方法都在（' + names.length + ' 个）', missing.length === 0, missing.join(','));
}

{
  const wxml = readFileSync(MP + '/pages/create/create.wxml', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const m = wxml.match(/<text class="c-consent-text">([^<]*)<\/text>/);
  const txt = m ? m[1] : '';
  check('⑦ 勾的文字：原句还在（照片传火山引擎）', /我同意把这张照片传给第三方火山引擎，用来画出 TA 的 AI 形象/.test(txt), txt);
  check('⑦ 勾的文字：接了「存在美国的服务器上」', /TA 的资料和我写的内容会存在我们位于美国的服务器上/.test(txt), txt);
  check('⑦ 还是同一个勾、同一个样式（没加粗、没另起一行）', (wxml.match(/class="c-consent-text"/g) || []).length === 1 && !/<text[^>]*class="c-consent-text"[^>]*style=/.test(wxml));
  const js = readFileSync(MP + '/pages/create/create.js', 'utf8');
  check('⑦ 默认不勾', /agreePrivacy:\s*false/.test(js));
  check('⑦ 建档页没另加弹窗（没引同意半屏）', !/consent-sheet/.test(readFileSync(MP + '/pages/create/create.json', 'utf8')) && !/consent-sheet/.test(wxml));
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n全部通过');
process.exit(fails ? 1 : 0);
