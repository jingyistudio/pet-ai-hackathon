/**
 * 宠物主页（pages/pet/pet.js）2026-09-19 一串小 bug —— 吃真文件的单测（vm 沙盒跑小程序源码，不手抄逻辑）
 *
 * 跑法：node scripts/test-petroom-front.mjs
 *
 *   nav-8        唯一一只交接出去 / 别处删光后：本机那只清掉、回首页；没 id 的本地宠物不清；网络失败不清；
 *                交接回执「好」按交出去的那只擦本机痕迹（pkg-shop/transfer/transfer.js）
 *   nav-9        「第一次进主页」防丢牌卡：onLoad 不再记「来过了」，真宝贝第一次渲染才用掉
 *   petroom-6    「换回上一版」就是现在这张时不出现、不发请求；重画先记「待定」槽，服务器真换了才转正
 *   petroom-7    官方示例房 onShow 不参与切宠
 *   petroom-8    名字 / 心里话被内容检查拦下：不进待补推、提示换个说法、退回改之前的值；检测服务不通照旧补推；
 *                补推时要过检查的字段各发各的，被拦那句回服务器上的值
 *   petroom-10   点完「让 TA 动起来」马上切宠：回包不碰新那只的页面，只替原来那只记下任务号
 *   petroom-11   切过一次宝贝后补推的锁不会卡死
 *   petroom-12   装修面板「心里话」只认真写过的那句
 *   create-6     「先去看看」留下的建宠请求：补发（带真实物种）、查到同一张图就不重建、名字被拦用「我的宝贝」存住
 *   M-LOOK-VIDEO 换了样子：旧样子那单会动版作废、不存回；「用我自己的图」上传后再走一次换图接口清掉旧会动版
 *   M-SHARE      pet 页不给朋友圈、兜底卡不带 petId；老朋友圈卡落地换去朋友主页、不改打开人的当前宠物
 *   USER-2       走丢开着时「让朋友认识 TA」分享卡标题换成求助
 *   genv-resume  (2026-09-24) 本机那条「在飞任务」没了（闪退 / 清缓存 / 换手机），后台说这只正在做 →
 *                照样摆出「还在生成中」、藏掉按钮、接着盯；太久的不空盯；只有占位的过一会儿重读；
 *                正在生成时再点「让 TA 动起来」要说一句，不能按了没反应
 *                重敲期间再点要说一句、离开就不再重敲；等的时候切了宠不碰新那只；「学着呢」超过 30 分钟（或本机没记）摆「重新试一次」，
 *                点了再问后台一次（派出去就进「学着呢」、没派成就重新拉一遍首页）
 *   client_error (2026-09-24) 闪退留脚印：错误摘要里的查询串抹掉、封顶 300 字、上报这条路自己不许抛错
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
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
function deferred() { let resolve; let reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; }

// ── 假 wx：本地存储 + 记下所有跳页 / 提示 / 分享菜单调用 ─────────────────────────────
let STORE = {};
let LOG = {};
let SCENE = 1001;
let MODAL_CONFIRM = true;
function resetWx() { STORE = {}; LOG = { toast: [], nav: [], redirect: [], relaunch: [], showShare: [], hideShare: [] }; SCENE = 1001; MODAL_CONFIRM = true; }
resetWx();
const wx = {
  getStorageSync: (k) => (k in STORE ? STORE[k] : ''),
  setStorageSync: (k, v) => { STORE[k] = v; },
  removeStorageSync: (k) => { delete STORE[k]; },
  showToast: (o) => { LOG.toast.push(o.title); },
  showLoading: () => {}, hideLoading: () => {},
  showModal: (o) => { if (o.success) o.success({ confirm: MODAL_CONFIRM }); },
  navigateTo: (o) => { LOG.nav.push(o.url); },
  redirectTo: (o) => { LOG.redirect.push(o.url); },
  reLaunch: (o) => { LOG.relaunch.push(o.url); },
  navigateBack: (o) => { if (o && o.fail) o.fail(); },
  showShareMenu: (o) => { LOG.showShare.push(o.menus); },
  hideShareMenu: (o) => { LOG.hideShare.push(o.menus); },
  canIUse: () => true,
  getEnterOptionsSync: () => ({ scene: SCENE }),
  getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
  chooseMedia: (o) => o.success({ tempFiles: [{ tempFilePath: 'wxfile://tmp.png' }] }),
  getFileSystemManager: () => ({ readFile: (o) => o.success({ data: 'QUJD' }) }),
};

// 小程序的 CommonJS 文件用 vm 跑（根目录 package.json 是 ESM，直接 require 拿不到导出——见 memory node-esm-cannot-require-mp-cjs）。
//   依赖按路径结尾匹配；没列到的依赖直接报错，免得悄悄拿到空对象、测了个寂寞。
function loadCjs(rel, requireMap, extra = {}) {
  let cfg = null;
  const box = Object.assign({
    module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, RegExp, Error, isNaN,
    encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout,
    wx, getApp: () => ({ globalData: {} }), Page: (c) => { cfg = c; },
  }, extra);
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (!key) throw new Error('测试没给这个依赖：' + p + '（' + rel + '）');
    return requireMap[key];
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  // pages/pet/pet-page.js（10-19 拆出来的首页逻辑）不自己 Page()，导出的就是页面定义
  return { cfg: cfg || (box.module.exports && box.module.exports.onLoad ? box.module.exports : null), exports: box.module.exports };
}

// 真 store.js（本地存储那几把钥匙的读写就是这次要测的东西）
const store = loadCjs('/utils/store.js', { './request': { request: () => Promise.resolve({}) } }).exports;
const lostWin = loadCjs('/utils/lost-window.js', {}).exports;

// 接口桩：每个用例自己换
const api = {};
function resetApi() {
  Object.assign(api, {
    getMe: () => Promise.resolve({ userId: 'u1', pets: [] }),
    // 2026-10-14 页面加载提速：pet.js 改用 getMeCached / familyForPetCached——这里一律转给上面那两个（用例换 getMe 照样生效）
    getMeCached: (...a) => api.getMe(...a),
    familyForPetCached: (...a) => api.familyForPet(...a),
    updatePet: () => Promise.resolve({ pet: {} }),
    createPet: () => Promise.resolve({ pet: { id: 'pNew' } }),
    requestPetVideo: () => Promise.resolve({}),
    pollPetVideo: () => Promise.resolve({}),
    refundPetVideo: () => Promise.resolve({}),
    uploadPetAvatar: () => Promise.resolve({}),
    getPetImageHistory: () => Promise.resolve({ images: [] }),
    getMyPosts: () => Promise.resolve({ items: [] }),
    getPetPosts: () => Promise.resolve({ items: [] }),
    getPublicPet: () => Promise.resolve({}),
    // 家人一起养 2d（切宠半屏「一起照顾的」）+ 入场券批 E7 首页（打卡 / 日常流 / 本领）后 pet.js 新调的接口：
    //   这份测试不管它们，给个空回包让页面照常走完，免得 TypeError 被 catch 吞掉、测的不是真流程
    myCoRaisedPets: () => Promise.resolve([]),
    familyForPet: () => Promise.resolve({}),
    getCheckins: () => Promise.reject(new Error('n/a')),
    checkinOp: () => Promise.resolve({}),
    getPetLogs: () => Promise.resolve({ logs: [], hasMore: false }),
    setPostPinned: () => Promise.resolve({}),
    makeSkillClips: () => Promise.resolve({}),
    pollSkillTask: () => Promise.resolve({}),
  });
}
resetApi();
const noopMod = new Proxy({}, { get: () => () => undefined });
const petDeps = {
  '/utils/api': api,
  '/utils/tokens': { ASSET_BASE: '' },
  '/utils/track': { track: () => {} },
  '/utils/store': store,
  // freshTags / freshQuote（2026-09-22）：这里只管原样放行，判据本身在 test-persona-page-0922.mjs 用真文件核
  '/utils/personas': { resolvePersona: () => ({}), PERSONAS: [], freshTags: (_t, a) => (Array.isArray(a) ? a : []).filter(Boolean), freshQuote: (_t, s) => String(s || '').trim() },
  '/utils/haptics': { lightTap: () => {} },
  '/utils/assistant-hook': { buildHook: () => ({ bubble: '' }), markHookUsed: () => {} },
  '/utils/social-demo': { demoPetPosts: () => [] },
  '/utils/pet-blocks': { LINK_PLATFORMS: [], linkPreset: () => ({ label: '' }) },
  '/utils/bench-blocks': noopMod,
  '/utils/lost-window': lostWin,
  '/utils/pet-records': noopMod,
  '/utils/field-chips': noopMod,
  '/utils/subscribe': noopMod,
  '/utils/img-upload': { compressForUpload: () => Promise.resolve({}), MAX_B64: 1e9 },
  '/utils/img-check': noopMod,
  '/utils/moods': { MOOD_CHOICES: [] },
  '/utils/pet-skills': loadCjs('/utils/pet-skills.js', {}).exports,
  '/utils/petMedia': { pickAnim: (w, g) => w || g || '' },
  // 2026-10-19 动作片那一层（pages/pet _playClip）：用真文件（放法本身在 test-clip-play-1019）
  '/utils/clip-player': loadCjs('/utils/clip-player.js', {}).exports,
  // 2026-10-19 首页成了底栏标签页：onShow 亮「首页」+ 取意图、去商店 / 日常走 switchTab（细节在 test-tab-switch-1019），用真文件
  '/utils/tab-nav': loadCjs('/utils/tab-nav.js', {}).exports,
  '/utils/circle': { guardGate: () => {} },
  '/utils/build-flags': loadCjs('/utils/build-flags.js', {}).exports,
  '/utils/inbox-unread': { arm: () => {}, read: () => 0, write: () => {}, markSeen: () => {}, enabled: false },
  // 2026-10-12 首页 F3：头顶那句话（挑家里真事），用真文件
  '/utils/pet-bubble': loadCjs('/utils/pet-bubble.js', {}).exports,
  '/utils/checkin-view': loadCjs('/utils/checkin-view.js', {}).exports, // 打卡格怎么显示（G1 · 2026-10-12）
  // 2026-10-13 排 bug 5-5：家人版首页被转发时给不点名的兜底卡（pet.js 直接 require 了 share）
  '/utils/page-cache': { read: () => null, write: () => {}, drop: () => {}, fresh: () => false, changed: (pg, n) => n }, // 2026-10-14 家人版首页先摆上一次的：这份测试不管它
  '/utils/share': { defaultShareAppMessage: () => ({ title: '', path: '/pages/home/home?from=share' }), defaultShareTimeline: () => ({ title: '', query: 'from=timeline' }), isNoShare: () => false },
};
const petCfg = loadCjs('/pages/pet/pet-page.js', petDeps).cfg;
check('pet.js 载入、拿得到页面配置', !!petCfg && typeof petCfg.loadPet === 'function');

// 页面实例：data 深拷贝；setData 支持 'pet.xxx' 这种路径写法（真页面就是这么写的）
function makePage(cfg, stubs = {}) {
  const page = Object.assign({}, cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data));
  page.setData = function (o) {
    Object.keys(o).forEach((k) => {
      const parts = k.split('.');
      let t = this.data;
      for (let i = 0; i < parts.length - 1; i++) { if (!t[parts[i]] || typeof t[parts[i]] !== 'object') t[parts[i]] = {}; t = t[parts[i]]; }
      t[parts[parts.length - 1]] = o[k];
    });
  };
  page.calls = {};
  Object.keys(stubs).forEach((name) => {
    page[name] = function () { (page.calls[name] = page.calls[name] || []).push([].slice.call(arguments)); return stubs[name].apply(page, arguments); };
  });
  return page;
}
// 渲染那一大片（舞台、工作台、主页块…）跟这次的改动无关，统一换成空实现
const quietRender = {
  resolveDisplayPersona: () => ({ type: '', name: '', emoji: '', tagline: '', source: '' }),
  _identityStatus: () => ({}), _reminderSay: () => '', _initBlocks: () => {}, _rebuildBench: () => {}, _rebuildBlocks: () => {},
  loadDailyPosts: () => {}, _armIdle: () => {}, _petdataSub: () => '', _petdataDue: () => '', _hasLocalLogs: () => false,
  _armAnimReadyFallback: () => {}, _rememberMyBg: () => {}, _litCount: () => 0,
};

// ═══ nav-8 ═══════════════════════════════════════════════════════════════════
{
  resetWx(); resetApi();
  store.setMyPet({ id: 'p1', name: '汤圆', avatar: 'https://x/a.png' });
  store.setActivePetId('p1');
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [], pet: null });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick();
  check('nav-8 服务器说一只都没有、本机那只有 id：宠物缓存清掉', !store.getMyPet());
  check('nav-8 两个「已建宠」标记都擦掉', !STORE.mm_pet_id && !STORE.mm_pet_created);
  check('nav-8 当前在玩的是哪只也清掉', !store.getActivePetId());
  check('nav-8 送回首页（说「还没有主页」那一版）', LOG.relaunch.some((u) => u.indexOf('/pages/home/home?back=nopet') === 0), JSON.stringify(LOG.relaunch));
  check('nav-8 屏幕上不再挂着那只', page.data.pet === null);
}
{
  resetWx(); resetApi();
  store.setMyPet({ name: '没存上的', avatar: 'https://x/local.png' }); // 没 id：_rescueLocalPet 要补救的那种
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [] });
  let created = 0;
  api.createPet = () => { created++; return new Promise(() => {}); };
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick();
  check('nav-8 没 id 的本地宠物不清（交给补救）', !!store.getMyPet() && created === 1 && !LOG.relaunch.length);
}
{
  resetWx(); resetApi();
  store.setMyPet({ id: 'p1', name: '汤圆', avatar: 'https://x/a.png' });
  api.getMe = () => Promise.reject(new Error('net'));
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick();
  check('nav-8 网络失败（没问到）绝不清', !!store.getMyPet() && STORE.mm_pet_id === 'p1');
}
{
  // 复核补（2026-09-19）：本机缓存早就空了、只剩 mm_pet_id 标记 → 也擦掉（不然首页 / 底栏房子每次先进宠物房再被弹回）
  resetWx(); resetApi();
  STORE.mm_pet_id = 'p9'; STORE.mm_pet_created = 1;
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [], pet: null });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick();
  check('nav-8 只剩「落过库」标记：两个标记都擦掉、回首页', !STORE.mm_pet_id && !STORE.mm_pet_created && LOG.relaunch.some((u) => u.indexOf('/pages/home/home?back=nopet') === 0));
}
// 交接回执「好」
const transferApi = { getPetTransfers: () => Promise.resolve({}), getMe: () => Promise.resolve({}) };
let backed = 0;
const transferCfg = loadCjs('/pkg-shop/transfer/transfer.js', {
  '/utils/api': transferApi, '/utils/track': { track: () => {} }, '/utils/store': store,
  '/utils/home-nav': { backOrHome: () => { backed++; } },
}).cfg;
{
  resetWx();
  store.setMyPet({ id: 'p1', name: '汤圆', avatar: 'https://x/a.png' });
  store.setActivePetId('p1');
  const page = makePage(transferCfg);
  page.data.petId = 'p1';
  page._myPetIds = ['p1'];
  page.onReceiptDone();
  check('nav-8 交出去的是最后一只：本机缓存 / 当前宠物 / 两个标记全擦', !store.getMyPet() && !store.getActivePetId() && !STORE.mm_pet_id && !STORE.mm_pet_created);
  check('nav-8 回执之后照旧回「我的」', LOG.relaunch[0] === '/pages/profile/profile');
}
{
  resetWx();
  store.setMyPet({ id: 'p2', name: '另一只', avatar: 'https://x/b.png' });
  STORE.mm_pet_id = 'p1';
  store.setActivePetId('p2');
  const page = makePage(transferCfg);
  page.data.petId = 'p1';
  page._myPetIds = ['p1', 'p2'];
  page.onReceiptDone();
  check('nav-8 还剩别的：只擦交出去那只，「已建宠」标记留着', STORE.mm_pet_created === 1 && STORE.mm_pet_id !== 'p1' && store.getActivePetId() === 'p2' && store.getMyPet().id === 'p2');
}
{
  resetWx(); backed = 0;
  const page = makePage(transferCfg);
  page.onBack();
  check('M-BACK 交接页 ‹ 走统一的「回自己家」', backed === 1);
}

// ═══ nav-9 ═══════════════════════════════════════════════════════════════════
{
  resetWx(); resetApi();
  const page = makePage(petCfg, { loadPet: () => {} });
  page.onLoad({});
  check('nav-9 onLoad 不再记「来过了」', !STORE.mm_pet_visited && !page.data.showNfcAha);
  const p2 = makePage(petCfg, quietRender);
  p2.applyPet({ id: 'p1', name: '汤圆', avatar: 'https://x/a.png' }, false);
  check('nav-9 真宝贝第一次渲染：弹防丢牌卡并记下', p2.data.showNfcAha === true && STORE.mm_pet_visited === 1);
  const p3 = makePage(petCfg, quietRender);
  p3.applyPet({ id: 'p1', name: '汤圆', avatar: 'https://x/a.png' }, false);
  check('nav-9 第二次不再弹', !p3.data.showNfcAha);
  resetWx();
  const p4 = makePage(petCfg, quietRender);
  p4.applyPet(Object.assign({}, { id: 'mimi', name: '咪咪', avatar: '/assets/mimi-avatar.png' }), true);
  p4.applyPet({ name: '本地', avatar: 'https://x/l.png' }, false);
  check('nav-9 示例房、没 id 的本地宠物都不用掉这一次', !STORE.mm_pet_visited && !p4.data.showNfcAha);
}

// ═══ petroom-6 ═══════════════════════════════════════════════════════════════
{
  resetWx(); resetApi();
  let patched = 0;
  api.updatePet = () => { patched++; return Promise.resolve({}); };
  const page = makePage(petCfg);
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png?t=9' };
  STORE.mm_prev_avatar_p1 = 'https://x/a.png';
  page.onOpenLook();
  check('petroom-6 存着的上一版就是现在这张：不出现「换回上一版」，顺手删掉', page.data.prevAvatar === '' && !STORE.mm_prev_avatar_p1);
  STORE.mm_prev_avatar_p1 = 'https://x/old.png';
  page.onOpenLook();
  check('petroom-6 真有上一版：照常出现', page.data.prevAvatar === 'https://x/old.png');
  STORE.mm_prev_avatar_p1 = 'https://x/a.png';
  page.onLookRevert();
  await tick();
  check('petroom-6 换回上一版再兜一次：同一张不发请求、提示现在就是这一版', patched === 0 && LOG.toast.indexOf('现在就是这一版') >= 0 && !STORE.mm_prev_avatar_p1);
}
{
  resetWx();
  const page = makePage(petCfg);
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png' };
  page.onRegenAvatar();
  check('petroom-6 重画先记「待定」槽，不直接记「上一版」', STORE.mm_prev_avatar_pending_p1 === 'https://x/a.png' && !STORE.mm_prev_avatar_p1 && LOG.nav.length === 1);
  page._settleAvatarStash({ pets: [{ id: 'p1', imageUrl: 'https://x/a.png' }] });
  check('petroom-6 服务器上样子没变（中途退出 / 没存上）：待定丢掉、不出现上一版', !STORE.mm_prev_avatar_pending_p1 && !STORE.mm_prev_avatar_p1);
  STORE.mm_prev_avatar_pending_p1 = 'https://x/a.png';
  page._settleAvatarStash({ pets: [{ id: 'p1', imageUrl: 'https://x/new.png' }] });
  check('petroom-6 服务器上真换了：转正成「上一版」', STORE.mm_prev_avatar_p1 === 'https://x/a.png' && !STORE.mm_prev_avatar_pending_p1);
}

// ═══ petroom-7 ═══════════════════════════════════════════════════════════════
{
  resetWx();
  store.setActivePetId('p9');
  const stubs = Object.assign({}, quietRender, { loadPet: () => {}, _retryPendingSave: () => {}, _setGenVideoFeedback: () => {} });
  const demo = makePage(petCfg, stubs);
  demo.data.isDemo = true;
  demo.data.pet = { id: 'mimi', name: '咪咪' };
  demo.onShow();
  check('petroom-7 示例房 onShow 不切成自己的宝贝', !demo.calls.loadPet && demo.data.pet && demo.data.pet.id === 'mimi');
  const mine = makePage(petCfg, stubs);
  mine.data.pet = { id: 'p1' };
  mine.onShow();
  check('petroom-7 自己的宠物房照旧会跟着切宠', !!mine.calls.loadPet && mine.calls.loadPet[0][1] === 'p9' && mine._genEpoch === 1);
}

// ═══ petroom-8 ═══════════════════════════════════════════════════════════════
const blockedErr = (extra) => Object.assign(new Error('内容含违规信息，请修改后再试'), { status: 422, code: 'content_blocked', data: Object.assign({ code: 'content_blocked' }, extra || {}) });
{
  resetWx(); resetApi();
  api.updatePet = () => Promise.reject(blockedErr());
  const page = makePage(petCfg, quietRender);
  page.data.pet = { id: 'p1', name: '旧名', avatar: 'https://x/a.png' };
  store.setMyPet(Object.assign({}, page.data.pet));
  const ok = await page._persistPetFields({ name: '新名' });
  await tick();
  check('petroom-8 被拦：不算存好（「改好啦」不会弹）', ok === false);
  check('petroom-8 被拦：不进「稍后自动补上」', !page._pendingSave);
  check('petroom-8 被拦：提示换个说法（不再说网络）', LOG.toast.join('|') === '这句话里有不能用的词，换个说法吧', LOG.toast.join('|'));
  check('petroom-8 被拦：页面和本机缓存退回改之前的值', page.data.pet.name === '旧名' && store.getMyPet().name === '旧名');
}
{
  resetWx(); resetApi();
  api.updatePet = () => Promise.reject(blockedErr({ failClosed: true, reason: 'sec_error' }));
  const page = makePage(petCfg, quietRender);
  page.data.pet = { id: 'p1', name: '旧名' };
  const ok = await page._persistPetFields({ name: '新名' });
  check('petroom-8 检测服务不通（failClosed）：照旧攒着补推、说稍后补上', ok === false && page._pendingSave && page._pendingSave.fields.name === '新名' && /自动补上/.test(LOG.toast.join('|')));
}
{
  resetWx(); resetApi();
  const page = makePage(petCfg, quietRender);
  page.data.pet = { id: 'p1', name: '旧名' };
  const ok = await page._persistPetFields({ name: '新名' });
  check('petroom-8 服务器收下了：返回 true（这时才弹「改好啦」）', ok === true);
}
{
  resetWx(); resetApi();
  const sentBodies = [];
  api.updatePet = (id, body) => { sentBodies.push(Object.keys(body).join(',')); return body.bio ? Promise.reject(blockedErr()) : Promise.resolve({}); };
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [{ id: 'p1', name: '服务器名', bio: '服务器上的小传', imageUrl: 'https://x/a.png' }] });
  const page = makePage(petCfg, quietRender);
  page.data.pet = { id: 'p1', name: '新名', bio: '被拦的小传', mood: '开心' };
  page._pendingSave = { petId: 'p1', fields: { mood: '开心', name: '新名', bio: '被拦的小传' }, seq: { mood: 1, name: 1, bio: 1 } };
  page._retryPendingSave();
  await tick(10);
  check('petroom-8 补推：要过检查的字段各发各的', sentBodies.sort().join('|') === ['bio', 'mood', 'name'].sort().join('|'), sentBodies.join('|'));
  check('petroom-8 补推：被拦那句剔掉，别的照样存上，队列清空', !page._pendingSave);
  check('petroom-8 补推被拦：那句回服务器上的值', page.data.pet.bio === '服务器上的小传' && page.data.pet.name === '新名');
  check('petroom-8 补推的锁放开了', page._retrying === false);
}

// ═══ petroom-11 ══════════════════════════════════════════════════════════════
{
  resetWx(); resetApi();
  let sent = 0;
  api.updatePet = () => { sent++; return Promise.resolve({}); };
  const page = makePage(petCfg, quietRender);
  page._pendingSave = { petId: 'p1', fields: { mood: '开心' }, seq: { mood: 1 } };
  page.data.pet = { id: 'p2' };
  page._retryPendingSave();
  check('petroom-11 屏幕上是别的宝贝：不补推、也不上锁', sent === 0 && !page._retrying);
  page.data.pet = { id: 'p1' };
  page._retryPendingSave();
  await tick();
  check('petroom-11 切回来之后照常补推', sent === 1 && !page._pendingSave);
}

// ═══ petroom-10 ══════════════════════════════════════════════════════════════
async function genThenSwitch(reply, isReject) {
  resetWx(); resetApi();
  const d = deferred();
  api.requestPetVideo = () => d.p;
  const page = makePage(petCfg, { _pollVideo: () => {} });
  page._videoLimit = 3;
  // videoGenOpen：2026-10-04「会动按绑定身份牌解锁」起，没解锁的这一只点了只弹绑牌引导、根本不发请求（pet.js _genOpenFor）。
  //   这组测的是「已解锁的主人点完马上切宠」，所以 A 得是解锁了的（10-11 补；之前整组走不到 requestPetVideo、拒绝没人接直接崩）。
  page.data.pet = { id: 'pA', avatar: 'https://x/a.png', videoGenCount: 0, videoGenOpen: true };
  page.onGenVideo();
  // 马上切到 B（onPickPet 的收尾；loadPet 用桩，直接把 B 摆上）
  // （applyPet 换上 B 时会把「生成中」那几项复位，这里照做）
  page.loadPet = function (isDemo, id) { Object.assign(this.data, { pet: { id: id, avatar: 'https://x/b.png', videoGenCount: 0 }, genVideoing: false, genVideoTitle: '', genVideoHint: '', genVideoError: '' }); };
  page.onPickPet({ currentTarget: { dataset: { id: 'pB' } } });
  if (isReject) d.reject(new Error('net')); else d.resolve(reply);
  await tick();
  return page;
}
{
  const page = await genThenSwitch({ taskId: 't1', count: 1 });
  const job = STORE.mm_genv_task_pA || {};
  check('petroom-10 回包晚到：B 的已用次数不被改', page.data.pet.id === 'pB' && page.data.pet.videoGenCount === 0);
  check('petroom-10 回包晚到：替 A 记下任务号（切回 A 接着盯），并记着照哪张图做的', job.taskId === 't1' && job.src === 'https://x/a.png');
  check('petroom-10 回包晚到：不在 B 身上开始轮询', !page.calls._pollVideo);
}
{
  const page = await genThenSwitch({ status: 'warming', count: 0 });
  check('petroom-10 叫醒中晚到：B 的页面不挂「正在把 TA 叫醒」、不排重试', !page.data.genVideoing && !page._genWarmTimer && !page.data.genVideoTitle);
}
{
  const page = await genThenSwitch(null, true);
  check('petroom-10 请求失败晚到：B 的页面不冒 A 的报错卡', !page.data.genVideoError);
}

// ═══ petroom-12 ══════════════════════════════════════════════════════════════
{
  const page = makePage(petCfg, quietRender);
  page.data.pet = { id: 'p1', declaration: '', bio: '一段小传', tags: ['黏人', '慢热'] };
  check('petroom-12 没写过心里话：这一行是空（显示「写一句」）', page._decoState().decoDecl === '');
  page.data.pet.declaration = '  晒太阳是我今天的大事  ';
  check('petroom-12 写过：显示那一句', page._decoState().decoDecl === '晒太阳是我今天的大事');
  const wxml = readFileSync(MP + '/pages/pet/pet.wxml', 'utf8');
  const row = wxml.slice(wxml.indexOf('data-go="declaration"'), wxml.indexOf('data-go="bio"'));
  check('petroom-12 wxml 那一行用的是 decoDecl、不再用 introLine', /decoDecl/.test(row) && !/introLine/.test(row));
}

// ═══ create-6 ════════════════════════════════════════════════════════════════
{
  resetWx(); resetApi();
  store.setMyPet({ id: 'p1', name: '老大', avatar: 'https://x/a.png' });
  store.setActivePetId('p1');
  STORE.mm_pending_create = { name: '豆豆', imageUrl: 'https://x/b.png?t=3', species: 'dog', breed: '柯基', createNew: true };
  const bodies = [];
  api.createPet = (b) => { bodies.push(b); return Promise.resolve({ pet: { id: 'p2' } }); };
  api.getMe = () => Promise.resolve({ userId: 'u1', pet: { id: 'p1', name: '老大', imageUrl: 'https://x/a.png' }, pets: [{ id: 'p1', name: '老大', imageUrl: 'https://x/a.png' }] });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; }, onPickPet: () => {} }));
  page.loadPet(false);
  await tick(10);
  check('create-6 已有宝贝的人也补发（带真实物种、品种）', bodies.length === 1 && bodies[0].species === 'dog' && bodies[0].breed === '柯基' && bodies[0].createNew === true, JSON.stringify(bodies));
  check('create-6 存上了：删掉待补、当前宠物指到新那只', !STORE.mm_pending_create && store.getActivePetId() === 'p2' && STORE.mm_pet_id === 'p2');
  check('create-6 正看着老大 → 走切宠收尾切到新那只', !!page.calls.onPickPet && page.calls.onPickPet[0][0].currentTarget.dataset.id === 'p2');
}
{
  resetWx(); resetApi();
  STORE.mm_pending_create = { name: '豆豆', imageUrl: 'https://x/b.png', species: 'dog', createNew: true };
  let created = 0;
  api.createPet = () => { created++; return Promise.resolve({ pet: { id: 'dup' } }); };
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [{ id: 'p1', imageUrl: 'https://x/a.png' }, { id: 'p2', imageUrl: 'https://x/b.png?t=1' }] });
  let shown = '';
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; shown = p.id; } }));
  page.loadPet(false);
  await tick(10);
  check('create-6 服务器其实已经建好（同一张图）：不重建、删掉待补、这次打开就是 TA', created === 0 && !STORE.mm_pending_create && shown === 'p2');
}
{
  resetWx(); resetApi();
  store.setMyPet({ name: '豆豆', avatar: 'https://x/b.png' }); // 老候选页先写的那份残缺本地记录（没 id、没物种）
  STORE.mm_pending_create = { name: '豆豆', imageUrl: 'https://x/b.png', species: 'rabbit', createNew: true };
  const bodies = [];
  const d = deferred();
  api.createPet = (b) => { bodies.push(b); return d.p; };
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [] });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick();
  check('create-6 一只都没有的新用户：只按待补那份建一次（不再按本地残缺记录另建一只）', bodies.length === 1 && bodies[0].species === 'rabbit');
  check('create-6 补发在路上：不急着送回首页', !LOG.relaunch.length);
  d.reject(new Error('net'));
  await tick();
  check('create-6 这次又没连上：待补留着，下次再补', !!STORE.mm_pending_create);
}
{
  resetWx(); resetApi();
  store.setMyPet({ id: 'gone', name: '汤圆', avatar: 'https://x/a.png' }); // 交接出去的那只（nav-8）
  STORE.mm_pending_create = { name: '新来的', imageUrl: 'https://x/c.png', species: 'cat', createNew: true };
  api.createPet = () => new Promise(() => {});
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [] });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick();
  check('create-6 + nav-8：送走的那只照样擦掉，但先停在遮罩上等新那只', !store.getMyPet() && page.data.pet === null && page.data.bootTip === '正在把 TA 接回家…' && !LOG.relaunch.length);
}
{
  resetWx(); resetApi();
  STORE.mm_pending_create = { name: '敏感词', imageUrl: 'https://x/d.png', species: 'dog', createNew: true };
  const names = [];
  const pets = [{ id: 'p1', imageUrl: 'https://x/a.png' }];
  api.createPet = (b) => { names.push(b.name); if (names.length === 1) return Promise.reject(blockedErr()); pets.push({ id: 'p7', name: b.name, imageUrl: b.imageUrl }); return Promise.resolve({ pet: { id: 'p7' } }); };
  api.getMe = () => Promise.resolve({ userId: 'u1', pet: pets[0], pets: pets.slice() });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; }, onPickPet: () => {} }));
  page.loadPet(false);
  await tick(12);
  check('create-6 名字被拦：先用「我的宝贝」把 TA 存住（形象不丢）', names.join('|') === '敏感词|我的宝贝' && !STORE.mm_pending_create && store.getActivePetId() === 'p7', names.join('|'));
}
// ── 复核补（2026-09-19）：候选页真实写法 { payload, ts }（fix0919/L4 candidate.js _goWithoutSaving）+ 线上 v98 后台的回包形状
{
  // 「重新画一版」没保存上 → 补发。线上后台重画完回的是账号里【最早建的那只】（getPetByOwner），不是重画的那只。
  resetWx(); resetApi();
  store.setMyPet({ id: 'p2', name: '二宝', avatar: 'https://x/old2.png' });
  store.setActivePetId('p2');
  STORE.mm_genv_task_p2 = { taskId: 'oldLook', ts: Date.now(), src: 'https://x/old2.png' };
  STORE.mm_pending_create = { payload: { name: '二宝', imageUrl: 'https://x/new2.png', species: 'dog', persona: {}, id: 'p2' }, ts: Date.now() };
  const bodies = [];
  const pets = [{ id: 'p1', imageUrl: 'https://x/1.png' }, { id: 'p2', imageUrl: 'https://x/old2.png' }];
  api.createPet = (b) => { bodies.push(b); pets[1] = { id: 'p2', imageUrl: b.imageUrl }; return Promise.resolve({ pet: { id: 'p1' }, updated: true }); };
  api.getMe = () => Promise.resolve({ userId: 'u1', pet: pets[0], pets: pets.slice() });
  let shown = '';
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; shown = p.id; }, onPickPet: () => {} }));
  page.loadPet(false);
  await tick(12);
  check('create-6 候选页真实写法（包一层 payload）也认得出、只补一次、不带 createNew', bodies.length === 1 && bodies[0].id === 'p2' && !bodies[0].createNew && !('ts' in bodies[0]), JSON.stringify(bodies));
  check('create-6 重画补发：线上后台回第一只也不跳走，当前宠物还是重画的那只', store.getActivePetId() === 'p2' && STORE.mm_pet_id === 'p2' && shown === 'p2' && !page.calls.onPickPet, store.getActivePetId() + '/' + shown);
  check('create-6 重画补发成功：旧样子那单会动版不再接回来', !STORE.mm_genv_task_p2);
}
{
  // 换成「我的宝贝」也还是被拦（拦的是别的字）→ 删掉，别每次进宠物房都白发一次
  resetWx(); resetApi();
  STORE.mm_pending_create = { payload: { name: '敏感词', imageUrl: 'https://x/d.png', species: 'dog', breed: '拦的是这个', createNew: true }, ts: Date.now() };
  let sent = 0;
  api.createPet = () => { sent++; return Promise.reject(blockedErr()); };
  api.getMe = () => Promise.resolve({ userId: 'u1', pet: { id: 'p1', imageUrl: 'https://x/a.png' }, pets: [{ id: 'p1', imageUrl: 'https://x/a.png' }] });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick(12);
  check('create-6 改名后还被拦：删掉待补，不再无限重发', sent === 2 && !STORE.mm_pending_create, 'sent=' + sent);
}
{
  // 业务拒绝（到了只数上限，线上是 200 + error）：删掉待补，并如实说一句
  resetWx(); resetApi();
  STORE.mm_pending_create = { payload: { name: '十三', imageUrl: 'https://x/13.png', species: 'cat', createNew: true }, ts: Date.now() };
  api.createPet = () => Promise.resolve({ error: '最多养 12 只宠物哦', code: 'pet_limit' });
  api.getMe = () => Promise.resolve({ userId: 'u1', pet: { id: 'p1', imageUrl: 'https://x/a.png' }, pets: [{ id: 'p1', imageUrl: 'https://x/a.png' }] });
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; } }));
  page.loadPet(false);
  await tick(12);
  check('create-6 业务拒绝：删掉待补、把后台原话告诉主人', !STORE.mm_pending_create && LOG.toast.indexOf('最多养 12 只宠物哦') >= 0, LOG.toast.join('|'));
}

// ═══ M-LOOK-VIDEO ════════════════════════════════════════════════════════════
async function pollOnce(jobSrc, avatar) {
  resetWx(); resetApi();
  api.pollPetVideo = () => Promise.resolve({ status: 'succeeded', idleWebp: 'https://x/idle.webp', idleGif: 'https://x/idle.gif', idlePoster: 'https://x/p.png' });
  const page = makePage(petCfg, { _updatePet: () => Promise.resolve(true) });
  page._videoLimit = 3;
  page.data.pet = { id: 'p1', avatar: avatar, videoGenCount: 1 };
  STORE.mm_genv_task_p1 = { taskId: 't1', ts: Date.now(), src: jobSrc };
  page._pollVideo('t1', 0, 'p1');
  await tick();
  return page;
}
{
  const page = await pollOnce('https://x/old.png', 'https://x/new.png');
  check('M-LOOK-VIDEO 这单是照旧样子做的：不存回、清掉任务', !page.calls._updatePet && !STORE.mm_genv_task_p1 && !page.data.pet.idleWebp);
}
{
  const page = await pollOnce('https://x/same.png?t=1', 'https://x/same.png');
  check('M-LOOK-VIDEO 同一张图：照常存回', !!page.calls._updatePet && page.data.pet.idleWebp === 'https://x/idle.webp');
}
{
  const page = await pollOnce('https://x/genai/img/1-raw.png', 'https://x/genai/img/2-a.png');
  check('M-LOOK-VIDEO 白底图被后台补抠换了地址：不算换样子，照常存回', !!page.calls._updatePet);
}
{
  resetWx(); resetApi();
  const d = deferred();
  api.pollPetVideo = () => d.p;
  const page = makePage(petCfg, { _updatePet: () => Promise.resolve(true) });
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png' };
  page._pollVideo('t1', 0, 'p1');
  page._abandonGenVideo('p1'); // 这时换了样子
  d.resolve({ status: 'succeeded', idleWebp: 'https://x/idle.webp' });
  await tick();
  check('M-LOOK-VIDEO 作废前已经发出去的那次查询回来：不存回', !page.calls._updatePet);
}
{
  // 复核补（2026-09-19）：作废的是 A，屏幕上是 B —— 只删 A 的任务号，不掐断 B 正在做的那单
  resetWx(); resetApi();
  const page = makePage(petCfg, { _updatePet: () => Promise.resolve(true) });
  page.data.pet = { id: 'pB', avatar: 'https://x/b.png' };
  page._genEpoch = 5;
  STORE.mm_genv_task_pA = { taskId: 'a' };
  page._abandonGenVideo('pA');
  check('M-LOOK-VIDEO 作废别的宝贝那单：屏幕上这只的轮次不动、只删那一只的任务号', page._genEpoch === 5 && !STORE.mm_genv_task_pA);
}
{
  resetWx(); resetApi();
  const patched = [];
  api.uploadPetAvatar = () => Promise.resolve({ key: 'https://x/mine.png', url: 'https://x/mine.png' });
  api.updatePet = (id, b) => { patched.push(b); return Promise.resolve({}); };
  store.setMyPet({ id: 'p1', avatar: 'https://x/a.png', idleAnim: 'https://x/idle.webp', idleWebp: 'https://x/idle.webp' });
  STORE.mm_genv_task_p1 = { taskId: 'old', src: 'https://x/a.png' };
  const page = makePage(petCfg, { loadPet: () => {} });
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png', idleAnim: 'https://x/idle.webp', idleWebp: 'https://x/idle.webp' };
  page._pickOwnAvatar('p1');
  await tick(10);
  check('M-LOOK-VIDEO 用我自己的图：上传后再走一次换图接口（清掉旧会动版）', patched.length === 1 && patched[0].imageUrl === 'https://x/mine.png', JSON.stringify(patched));
  check('M-LOOK-VIDEO 用我自己的图：秒开缓存换成新样子、不带旧会动版', store.getMyPet().avatar === 'https://x/mine.png' && !store.getMyPet().idleAnim);
  check('M-LOOK-VIDEO 用我自己的图：旧样子那单会动版作废', !STORE.mm_genv_task_p1);
  check('petroom-6 用我自己的图：换上了才记「上一版」（选图前那张）', STORE.mm_prev_avatar_p1 === 'https://x/a.png');
  check('M-LOOK-VIDEO 用我自己的图：换好提示 + 重新加载', LOG.toast.indexOf('换好啦') >= 0 && !!page.calls.loadPet);
}
{
  resetWx(); resetApi();
  api.uploadPetAvatar = () => Promise.resolve({ key: 'https://x/mine.png' });
  api.updatePet = () => Promise.reject(new Error('net'));
  const page = makePage(petCfg, { loadPet: () => {} });
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png', idleAnim: 'https://x/idle.webp' };
  page._pickOwnAvatar('p1');
  await tick(10);
  check('M-LOOK-VIDEO 清会动版那一步没成：如实说会动的还是旧的', LOG.toast.indexOf('样子换好了，会动的还是旧的，稍后再换一次') >= 0, LOG.toast.join('|'));
}
{
  resetWx(); resetApi();
  api.uploadPetAvatar = () => Promise.resolve({ error: '图片没通过检查' });
  const page = makePage(petCfg, { loadPet: () => {} });
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png' };
  page._pickOwnAvatar('p1');
  await tick(10);
  check('petroom-6 用我自己的图没换成：不多出「上一版」', !STORE.mm_prev_avatar_p1);
}

// ═══ M-SHARE ═════════════════════════════════════════════════════════════════
{
  resetWx(); resetApi();
  const page = makePage(petCfg, { loadPet: () => {} });
  page.onLoad({});
  check('M-SHARE 胶囊只开「转发给朋友」', LOG.showShare.length === 1 && LOG.showShare[0].join(',') === 'shareAppMessage');
  check('M-SHARE 「分享到朋友圈」主动关掉', LOG.hideShare.some((m) => m.join(',') === 'shareTimeline'));
  page.data.pet = { id: 'p1', name: '汤圆' };
  const card = page.onShareTimeline();
  check('M-SHARE 兜底朋友圈卡不带任何宠物 id', card.query === 'from=timeline');
}
{
  resetWx(); resetApi();
  store.setActivePetId('mine1');
  const page = makePage(petCfg, { loadPet: () => {} });
  page.onLoad({ petId: 'theirs', from: 'timeline', invite: 'u9' });
  check('M-SHARE 老朋友圈卡：不改打开人的当前宠物', store.getActivePetId() === 'mine1');
  check('M-SHARE 老朋友圈卡：换去朋友主页看分享人那只（带邀请人）', LOG.redirect[0] === '/pages/visitor/visitor?petId=theirs&from=timeline&invite=u9' && !page.calls.loadPet, LOG.redirect.join('|'));
  resetWx(); SCENE = 1154;
  store.setActivePetId('mine1');
  const single = makePage(petCfg, { loadPet: () => {} });
  single.onLoad({ petId: 'theirs', from: 'timeline' });
  check('M-SHARE 朋友圈单页模式：不跳页，遮罩上说怎么看', !LOG.redirect.length && /前往小程序/.test(single.data.bootTip) && store.getActivePetId() === 'mine1');
}
{
  resetWx(); resetApi();
  store.setActivePetId('p2');
  api.getMe = () => Promise.resolve({ userId: 'u1', pets: [{ id: 'p1', imageUrl: 'https://x/1.png' }, { id: 'p2', imageUrl: 'https://x/2.png' }] });
  let shown = '';
  const page = makePage(petCfg, Object.assign({}, quietRender, { applyPet: function (p) { this.data.pet = p; shown = p.id; } }));
  page.onLoad({ petId: 'deleted' });
  await tick();
  check('M-SHARE 带着一只已经不在的 petId 进来：退回进页前自己选好的那只，不清成空', shown === 'p2' && store.getActivePetId() === 'p2', shown);
}

// ═══ USER-2 ══════════════════════════════════════════════════════════════════
{
  resetWx();
  const page = makePage(petCfg);
  page.data.pet = { id: 'p1', name: '汤圆' };
  page.data.lostOn = true;
  check('USER-2 走丢开着：分享卡标题是求助', page.onShareAppMessage().title === '帮我找找 汤圆，TA 走丢了');
  page.data.lostOn = false;
  check('USER-2 平时：照旧「认识一下」', page.onShareAppMessage().title === '认识一下 汤圆');
}

// ═══ 静态核对：wxml 绑的方法 JS 里都有 ═════════════════════════════════════════
{
  const wxml = readFileSync(MP + '/pages/pet/pet.wxml', 'utf8');
  const handlers = new Set();
  wxml.replace(/(?:bind|catch)(?::)?[a-z]+="([A-Za-z_$][\w$]*)"/g, (_, n) => { handlers.add(n); return _; });
  const missing = [...handlers].filter((n) => typeof petCfg[n] !== 'function');
  check('pet.wxml 绑的方法 pet.js 里都有', missing.length === 0, missing.join(','));
}

// ═══ genv-resume-0924（后台那份才是唯一权威）════════════════════════════════
// 后台：宠物身上真的带出了「现在正在做」这件事（吃真文件 lib/pets.js）
{
  const { rowToPet } = await import(new URL('../lib/pets.js', import.meta.url).href);
  const at = new Date('2026-09-24T03:00:00Z');
  const withJob = rowToPet({ id: 'p1', pending_video_job: 'job-123', pending_video_at: at });
  check('genv-resume 后台：派出去了 → 带任务号 + 什么时候开始的',
    withJob.pendingVideo && withJob.pendingVideo.job === 'job-123' && withJob.pendingVideo.at === at.getTime(),
    JSON.stringify(withJob.pendingVideo));
  const reserved = rowToPet({ id: 'p1', pending_video_job: '~r:abc', pending_video_at: at });
  check('genv-resume 后台：还只是占位 → 只说在做、不给任务号（那不是能查的单号）',
    reserved.pendingVideo && reserved.pendingVideo.job === '' && reserved.pendingVideo.at === at.getTime());
  check('genv-resume 后台：没在做 → 这一项就是空的', rowToPet({ id: 'p1' }).pendingVideo === null);
}
// 前端：本机没记录、后台说在做 → 摆出来 + 接着盯
{
  resetWx(); resetApi();
  const polled = [];
  api.pollPetVideo = (id) => { polled.push(id); return new Promise(() => {}); };   // 一直不回，停在「生成中」
  const page = makePage(petCfg, quietRender);
  const pet = { id: 'p1', name: '72号', avatar: 'https://x/a.png', videoGenCount: 1,
    pendingVideo: { job: 'job-9', at: Date.now() - 60 * 1000 } };
  page.data.pet = pet;
  page._resumeGenVideo(pet);
  await tick();
  check('genv-resume 闪退回来：照样摆出「还在生成中」', page.data.genVideoing === true);
  check('genv-resume 闪退回来：「让 TA 动起来」按钮不会又冒出来（防再点一次）', page.data.canGenVideo === false);
  check('genv-resume 闪退回来：接着盯的就是后台那一单', polled.length === 1 && polled[0] === 'job-9', JSON.stringify(polled));
  check('genv-resume 闪退回来：任务号记回本机（下次不用再问后台）',
    STORE['mm_genv_task_p1'] && STORE['mm_genv_task_p1'].taskId === 'job-9');
  check('genv-resume 闪退回来：等了多久按后台说的那个时刻算', page._genStartedAt === pet.pendingVideo.at);
}
// 太久的那单：不空盯
{
  resetWx(); resetApi();
  const polled = [];
  api.pollPetVideo = (id) => { polled.push(id); return new Promise(() => {}); };
  const page = makePage(petCfg, quietRender);
  const pet = { id: 'p1', avatar: 'https://x/a.png', pendingVideo: { job: 'job-old', at: Date.now() - 31 * 60 * 1000 } };
  page.data.pet = pet;
  page._resumeGenVideo(pet);
  await tick();
  check('genv-resume 半小时前那一单：不摆「生成中」、不空盯', page.data.genVideoing !== true && polled.length === 0);
}
// 只有占位（活还没派出去）：摆出来、不盯、过一会儿重读这只
{
  resetWx(); resetApi();
  const polled = [];
  api.pollPetVideo = (id) => { polled.push(id); return new Promise(() => {}); };
  // 这一条要看「约了多久之后再做什么」→ 另起一份 pet.js，把它手里的计时器换成能记下来的
  //   （vm 沙盒在载入那一刻就把 setTimeout 收进去了，之后换全局的换不到它）。
  const timers = [];
  const petCfgT = loadCjs('/pages/pet/pet-page.js', petDeps, {
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
  }).cfg;
  const page = makePage(petCfgT, Object.assign({}, quietRender, { loadPet: function () { this._reloaded = true; } }));
  const pet = { id: 'p1', avatar: 'https://x/a.png', pendingVideo: { job: '', at: Date.now() - 3 * 1000 } };
  page.data.pet = pet;
  page._resumeGenVideo(pet);
  await tick();
  check('genv-resume 占位态：照样告诉她在做', page.data.genVideoing === true);
  check('genv-resume 占位态：没有单号可盯，一次都不查', polled.length === 0);
  const re = timers.filter((t) => t.ms === 20000);
  check('genv-resume 占位态：约好 20 秒后重读这只', re.length === 1, JSON.stringify(timers.map((t) => t.ms)));
  re[0].fn();
  check('genv-resume 占位态：到点真去重读（重读前先放开「生成中」，不然会被自己挡住）',
    page._reloaded === true && page.data.genVideoing === false);
}
// 本机有记录时以本机那份为准（后台那份只是兜底）
{
  resetWx(); resetApi();
  const polled = [];
  api.pollPetVideo = (id) => { polled.push(id); return new Promise(() => {}); };
  STORE['mm_genv_task_p1'] = { taskId: 'local-1', ts: Date.now() - 30 * 1000, from: null, src: 'https://x/a.png' };
  const page = makePage(petCfg, quietRender);
  const pet = { id: 'p1', avatar: 'https://x/a.png', pendingVideo: { job: 'server-2', at: Date.now() - 30 * 1000 } };
  page.data.pet = pet;
  page._resumeGenVideo(pet);
  await tick();
  check('genv-resume 本机有记录：盯的还是本机那一单（它还带着「原版 vs 新版」的原版）',
    polled.length === 1 && polled[0] === 'local-1', JSON.stringify(polled));
}
// 正在生成时再点「让 TA 动起来」：要说一句，不能按了没反应
{
  resetWx(); resetApi();
  let asked = 0;
  api.requestPetVideo = () => { asked++; return new Promise(() => {}); };
  const page = makePage(petCfg, quietRender);
  page.data.pet = { id: 'p1', avatar: 'https://x/a.png', videoGenCount: 0 };
  page.data.genVideoing = true;
  page.onGenVideo();
  await tick();
  check('genv-resume 正在生成时再点：说一句「正在做」，不再发一次请求', asked === 0 && LOG.toast.some((t) => /正在做/.test(t)), JSON.stringify(LOG.toast));
}

{
  resetWx(); resetApi();
  const polled = [];
  api.pollPetVideo = (id) => { polled.push(id); return new Promise(() => {}); };
  const petRow = { id: 'p1', name: '72号', avatar: 'https://x/a.png', videoGenCount: 1, imageUrl: 'https://x/a.png' };
  store.setMyPet(petRow); store.setActivePetId('p1');
  STORE['mm_genv_task_p1'] = { taskId: 'job-live', ts: Date.now() - 40 * 1000, from: null, src: 'https://x/a.png' };
  api.getMe = () => Promise.resolve({ userId: 'u1', pet: petRow, pets: [petRow] });
  const page = makePage(petCfg, quietRender);   // 真 applyPet：先摆本机那份，再摆后台那份
  page.loadPet(false);
  await tick(12);
  check('genv-resume 回到这一页：「还在生成中」还在（她要的就是这条）', page.data.genVideoing === true);
  check('genv-resume 回到这一页：「让 TA 动起来」按钮仍然藏着，点不到', page.data.canGenVideo === false);
  check('genv-resume 回到这一页：接着盯的还是原来那一单', polled.length >= 1 && polled.every((t) => t === 'job-live'), JSON.stringify(polled));
}
// 「加工厂还在睡」那几十秒离开再回来：也要看得出在忙（这一段以前一点痕迹都没有）
{
  resetWx(); resetApi();
  let asked = 0;
  api.requestPetVideo = () => { asked++; return Promise.resolve({ status: 'warming', count: 0 }); };
  // videoGenOpen：已解锁的这一只才会真发请求（2026-10-04 起，见 petroom-10 那组同样的注释）
  const pet = { id: 'p1', name: '72号', avatar: 'https://x/a.png', videoGenCount: 0, videoGenOpen: true };
  const page = makePage(petCfg, quietRender);
  page.data.pet = pet;
  page.onGenVideo();
  await tick();
  check('genv-wake 后台说「还在叫醒」：屏幕上说正在把 TA 叫醒', /叫醒/.test(page.data.genVideoTitle || ''), page.data.genVideoTitle);
  check('genv-wake 后台说「还在叫醒」：本机记下这件事（这会儿还没有任务号）', !!STORE['mm_genv_wake_p1']);

  const page2 = makePage(petCfg, quietRender);
  page2.data.pet = pet;
  page2._resumeGenVideo(pet);
  await tick();
  check('genv-wake 回来：接着叫，屏幕上还是「正在把 TA 叫醒」', page2.data.genVideoing === true && /叫醒/.test(page2.data.genVideoTitle || ''), page2.data.genVideoTitle);
  check('genv-wake 回来：按钮藏着，她不会又点一次', page2.data.canGenVideo === false);
  check('genv-wake 回来：真的替她又敲了一次（叫醒不扣名额、不花钱）', asked === 2, String(asked));

  // 真拿到任务号了 → 「在叫醒」那一笔就该擦掉
  page2._saveGenTask('p1', 'job-1', 'https://x/a.png', null);
  check('genv-wake 拿到任务号：那一笔擦掉，不会再自己接着叫', !STORE['mm_genv_wake_p1']);
}
{
  resetWx(); resetApi();
  let asked = 0;
  api.requestPetVideo = () => { asked++; return Promise.resolve({ status: 'warming', count: 0 }); };
  STORE['mm_genv_wake_p1'] = { ts: Date.now() - 3 * 60 * 1000 };   // 三分钟前的
  const page = makePage(petCfg, quietRender);
  const pet = { id: 'p1', avatar: 'https://x/a.png', videoGenCount: 0 };
  page.data.pet = pet;
  page._resumeGenVideo(pet);
  await tick();
  check('genv-wake 隔太久（超过两分钟）：不自作主张接着敲，让她自己决定', asked === 0 && page.data.genVideoing !== true);
}
{
  resetWx(); resetApi();
  let asked = 0;
  api.requestPetVideo = () => { asked++; return Promise.resolve({ status: 'warming', count: 0 }); };
  STORE['mm_genv_wake_p1'] = { ts: Date.now() - 5 * 1000 };
  const page = makePage(petCfg, quietRender);
  const pet = { id: 'p1', avatar: 'https://x/a.png', videoGenCount: 1, idleAnim: 'https://x/idle.webp' };
  page.data.pet = pet;
  page._resumeGenVideo(pet);
  await tick();
  check('genv-wake 「重做一版」那条路：绝不背着她自己开一单（那要再花一次生成）', asked === 0);
}

// ═══ client_error-0924（闪退留脚印）══════════════════════════════════════════
{
  const sent = [];
  const appDeps = {
    '/utils/share': { installGlobalShare: () => {} },
    '/utils/capsule': { installGlobalCapsule: () => {} },
    '/utils/track': { track: (e, p) => sent.push({ e, p }) },
    '/utils/config': { CLOUD_ENV: 'env-test' },
    '/utils/request': { request: () => Promise.resolve({}) },
    '/utils/home-nav': { goMyHome: () => {} },
    '/utils/store': store,
    '/utils/beta': noopMod,
    '/utils/circle': { guardGate: () => {} },
  };
  let appCfg = null;
  const box = {
    module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, RegExp, Error, isNaN,
    encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout,
    wx: Object.assign({}, wx, { cloud: { init: () => {} }, getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }) }),
    getApp: () => ({ globalData: {} }), Page: () => {}, App: (c) => { appCfg = c; },
  };
  box.exports = box.module.exports;
  box.require = (p2) => {
    const key = Object.keys(appDeps).find((k) => p2.endsWith(k));
    if (!key) throw new Error('测试没给这个依赖：' + p2 + '（app.js）');
    return appDeps[key];
  };
  vm.runInContext(readFileSync(MP + '/app.js', 'utf8'), vm.createContext(box), { filename: 'app.js' });
  check('client_error app.js 载入、接上了「出错就记一笔」', !!appCfg && typeof appCfg.onError === 'function' && typeof appCfg.onUnhandledRejection === 'function');
  const app = Object.assign({}, appCfg);
  app.onError('TypeError: x at /pages/pet/pet.js?token=SECRET&tag=MM-9 line 3');
  const one = sent[0] || {};
  check('client_error 记的事件名就是白名单里那个', one.e === 'client_error');
  check('client_error 地址后面的查询串抹掉了（里面可能有交接 token、牌号）',
    one.p && one.p.msg.indexOf('SECRET') < 0 && one.p.msg.indexOf('?…') > 0, JSON.stringify(one.p));
  app.onUnhandledRejection({ reason: new Error('这条是没接住的 Promise') });
  check('client_error 没接住的 Promise 也记一笔，分得清是哪一种',
    sent.length === 2 && sent[1].p.kind === 'reject' && /没接住的 Promise/.test(sent[1].p.msg));
  app.onError({ stack: 'x'.repeat(900) });
  check('client_error 再长也只记 300 字', sent[2] && sent[2].p.msg.length === 300, sent[2] && String(sent[2].p.msg.length));
  appDeps['/utils/track'] = { track: () => { throw new Error('上报自己坏了'); } };
  let threw = false;
  try { app.onError('再来一次'); } catch (e) { threw = true; }
  check('client_error 上报这条路自己坏了也不许再掀翻小程序', threw === false);
}

// ═══ skill-stuck（2026-10-18）═════════════════════════════════════════════
//   图图 / 722 卡「学着呢」一天多：有单在飞时「做成动作」被藏起来、想点都没有按钮；点了也只弹「过十几秒再点一次」让人手点。
{
  const timers = []; let tid = 0;
  const fakeSet = (fn, ms) => { timers.push({ id: ++tid, fn, ms, on: true }); return tid; };
  const fakeClear = (id) => { const t = timers.find((x) => x.id === id); if (t) t.on = false; };
  const fire = async () => { const due = timers.filter((t) => t.on); due.forEach((t) => { t.on = false; t.fn(); }); await tick(); };
  const pending = () => timers.filter((t) => t.on);
  const cfgT = loadCjs('/pages/pet/pet-page.js', petDeps, { setTimeout: fakeSet, clearTimeout: fakeClear }).cfg;
  const PET = () => ({ id: 'p1', name: '图图', species: 'dog', skills: ['握手', '击掌'], skillGen: { animatable: ['握手', '击掌', '转圈', '趴下'], left: 3, pending: false, learning: [], task: '' } });
  const mk = (extra = {}) => {
    const entered = [];
    const pg = makePage(cfgT, Object.assign({}, quietRender, {
      _enterLearning: function () { entered.push(1); }, _pollSkill: () => {}, _applySavedSkills: () => {}, loadPet: function () {},
    }, extra));
    pg.data.pet = PET();
    pg.data.skillMakeOpts = [{ label: '握手', on: true }, { label: '击掌', on: true }];
    pg.data.bubbleTick = 0;
    pg.entered = entered;
    return pg;
  };
  const seq = (list) => { let i = 0; const calls = []; const fn = (petId, skills) => { calls.push({ petId, skills }); const r = list[Math.min(i, list.length - 1)]; i += 1; return Promise.resolve(r); }; fn.calls = calls; return fn; };

  // F1 warming 两次、第三次派出去
  resetWx(); resetApi(); timers.length = 0;
  api.makeSkillClips = seq([{ status: 'warming' }, { status: 'warming' }, { taskId: 'skill:s1', skills: ['握手', '击掌'], left: 1 }]);
  api.updatePet = () => Promise.resolve({});
  let pg = mk();
  pg.onSkillMakeStart(); await tick();
  check('skill-stuck F1 第一次回 warming：不弹「过十几秒再点」，自己 15 秒后再敲', api.makeSkillClips.calls.length === 1 && pending().length === 1 && pending()[0].ms === 15000 && !LOG.toast.length, JSON.stringify(LOG.toast));
  check('skill-stuck F1 半屏收起、头顶说「在准备」、还不算「学着呢」', pg.data.showSkillMake === false && /准备/.test(pg.data.bubble) && pg.entered.length === 0 && pg._skillMaking === true);
  await fire();
  check('skill-stuck F1 第 15 秒敲第二次，又 warming → 再排一次', api.makeSkillClips.calls.length === 2 && pending().length === 1);
  await fire();
  check('skill-stuck F1 第三次派出去了：进「学着呢」、本机记下单号、_skillMaking 放开、期间没弹任何错', api.makeSkillClips.calls.length === 3 && pg.entered.length === 1 && pg._skillMaking === false
    && STORE.mm_skill_task_p1 && STORE.mm_skill_task_p1.taskId === 'skill:s1' && !LOG.toast.some((t) => /没睡醒|没开始/.test(t)), JSON.stringify(LOG.toast));
  check('skill-stuck F1 三次敲的都是同一只、同一批本领', api.makeSkillClips.calls.every((c) => c.petId === 'p1' && c.skills.join() === '握手,击掌'));

  // F1b 冷启动约 75 秒：前面连着五次 warming，第六次（共第 6 次请求）才醒——自己敲到底，主人一次都不用再点
  resetWx(); resetApi(); timers.length = 0;
  api.makeSkillClips = seq([{ status: 'warming' }, { status: 'warming' }, { status: 'warming' }, { status: 'warming' }, { status: 'warming' }, { taskId: 'skill:s1b', skills: ['握手', '击掌'], left: 1 }]);
  pg = mk();
  pg.onSkillMakeStart(); await tick();
  for (let i = 0; i < 5; i += 1) await fire();
  check('skill-stuck F1b 睡了很久：连着 5 次 warming 之后第 6 次醒了 → 派出去、进「学着呢」，期间没弹任何错', api.makeSkillClips.calls.length === 6 && pg.entered.length === 1 && pg._skillMaking === false
    && STORE.mm_skill_task_p1 && STORE.mm_skill_task_p1.taskId === 'skill:s1b' && !LOG.toast.length, JSON.stringify(LOG.toast));

  // F2 一直 warming：只重敲六次，然后说人话
  resetWx(); resetApi(); timers.length = 0;
  api.makeSkillClips = seq([{ status: 'warming' }]);
  pg = mk();
  pg.onSkillMakeStart(); await tick();
  for (let i = 0; i < 6; i += 1) await fire();
  check('skill-stuck F2 一直 warming：最多重敲 6 次（共 7 次请求，约 90 秒），之后不再排', api.makeSkillClips.calls.length === 7 && pending().length === 0);
  check('skill-stuck F2 最后说一句人话：没睡醒、次数没扣、过一分钟再点；_skillMaking 放开', LOG.toast.length === 1 && /没睡醒/.test(LOG.toast[0]) && /次数没有扣/.test(LOG.toast[0]) && pg._skillMaking === false, JSON.stringify(LOG.toast));

  // F3 重敲期间再点：要说一句，不能按了没反应；不会多发一单
  resetWx(); resetApi(); timers.length = 0;
  api.makeSkillClips = seq([{ status: 'warming' }, { taskId: 'skill:s3', skills: ['握手'] }]);
  pg = mk();
  pg.onSkillMakeStart(); await tick();
  pg.onSkillMakeStart(); await tick();
  check('skill-stuck F3 重敲期间再点：说一句「在准备」，不多发请求', LOG.toast.length === 1 && /准备/.test(LOG.toast[0]) && api.makeSkillClips.calls.length === 1, JSON.stringify(LOG.toast));

  resetWx(); resetApi(); timers.length = 0;
  api.makeSkillClips = seq([{ status: 'warming' }]);
  pg = mk();
  pg.onSkillMakeStart(); await tick();
  pg.onHide();
  await fire();
  check('skill-stuck F4 离开页面：重敲的计时器撤了、不再发请求', api.makeSkillClips.calls.length === 1 && pending().length === 0);
  check('skill-stuck F4 离开页面：_skillMaking 放开（回来能再点）', pg._skillMaking === false);

  // F5 等的时候切了宠：回包不碰新那只，但那一只的单号照样记下
  resetWx(); resetApi(); timers.length = 0;
  const d5 = deferred();
  api.makeSkillClips = () => d5.p;
  pg = mk();
  pg.onSkillMakeStart(); await tick();
  pg.data.pet = Object.assign(PET(), { id: 'p2', name: '别的宠' });
  d5.resolve({ taskId: 'skill:s5', skills: ['握手'] }); await tick();
  check('skill-stuck F5 切了宠：新那只不进「学着呢」、也没有半截提示', pg.entered.length === 0 && pg._skillMaking === false && !LOG.toast.length);
  check('skill-stuck F5 但原来那只已经派出去的单号照样记下（按宠物记）', STORE.mm_skill_task_p1 && STORE.mm_skill_task_p1.taskId === 'skill:s5' && !STORE.mm_skill_task_p2);

  // F6 「学着呢」挂太久的判断
  resetWx(); resetApi();
  pg = mk();
  const learningPet = () => Object.assign(PET(), { skillGen: { animatable: ['握手', '击掌', '转圈', '趴下'], left: 0, pending: true, learning: ['握手', '击掌'], task: 'skill:x' } });
  check('skill-stuck F6 本机没记开始时间（换过手机 / 清过缓存）→ 算卡住', pg._skillStuckFor(learningPet()) === true);
  STORE.mm_skill_task_p1 = { taskId: 'skill:x', skills: ['握手', '击掌'], at: Date.now() - 5 * 60 * 1000 };
  check('skill-stuck F6 才 5 分钟 → 不算', pg._skillStuckFor(learningPet()) === false);
  STORE.mm_skill_task_p1 = { taskId: 'skill:x', skills: ['握手', '击掌'], at: Date.now() - 40 * 60 * 1000 };
  check('skill-stuck F6 40 分钟 → 算卡住', pg._skillStuckFor(learningPet()) === true);
  const rail = pg._skillRailState(learningPet(), false);
  check('skill-stuck F6 右排状态：在学 + 卡住 → skillLearning 与 skillStuck 都是 true', rail.skillLearning === true && rail.skillStuck === true, JSON.stringify({ l: rail.skillLearning, s: rail.skillStuck }));
  STORE.mm_skill_task_p1 = { taskId: 'skill:x', skills: ['握手'], at: Date.now() - 2 * 60 * 1000 };
  check('skill-stuck F6 刚开始做的不摆「重新试一次」', pg._skillRailState(learningPet(), false).skillStuck === false);
  check('skill-stuck F6 没在学的从来不摆', pg._skillRailState(PET(), false).skillStuck === false);

  // F7 「重新试一次」
  resetWx(); resetApi(); timers.length = 0;
  STORE.mm_skill_task_p1 = { taskId: 'skill:old', skills: ['握手', '击掌'], at: Date.now() - 24 * 3600 * 1000 };
  api.makeSkillClips = seq([{ taskId: 'skill:new', skills: ['握手', '击掌'], left: 0 }]);
  api.updatePet = () => Promise.resolve({});
  pg = mk();
  pg.data.pet = learningPet();
  pg.onSkillRetry(); await tick();
  check('skill-stuck F7 点「重新试一次」：照本机记着的那批本领再问后台一次', api.makeSkillClips.calls.length === 1 && api.makeSkillClips.calls[0].petId === 'p1' && api.makeSkillClips.calls[0].skills.join() === '握手,击掌');
  check('skill-stuck F7 派出新单：进「学着呢」、开始时间刷新（不再显示卡住）', pg.entered.length === 1 && STORE.mm_skill_task_p1.taskId === 'skill:new' && Date.now() - STORE.mm_skill_task_p1.at < 5000);

  resetWx(); resetApi(); timers.length = 0;
  STORE.mm_skill_task_p1 = { taskId: 'skill:old', skills: ['握手'], at: Date.now() - 24 * 3600 * 1000 };
  api.makeSkillClips = seq([{ status: 'limit', left: 0 }]);
  let reloaded = [];
  pg = mk({ loadPet: function () { reloaded.push([].slice.call(arguments)); } });
  pg.data.pet = learningPet();
  pg.onSkillRetry(); await tick();
  check('skill-stuck F7 没能派出新单（次数用完）：说人话 + 重新拉一遍首页（后台已清掉陈旧的，本机别还摆着「学着呢」）',
    /* 10-19 起送 2 段（之前领的 3 段），这句不再写几段 */ /送的动作都做完了/.test(LOG.toast[0] || '') && reloaded.length === 1 && reloaded[0][0] === false && reloaded[0][1] === 'p1', JSON.stringify({ t: LOG.toast, r: reloaded }));

  resetWx(); resetApi(); timers.length = 0;
  api.makeSkillClips = seq([{ taskId: 'skill:n', skills: ['握手'] }]);
  pg = mk(); pg.data.pet = learningPet();
  pg._skillMaking = true;
  pg.onSkillRetry(); await tick();
  check('skill-stuck F7 正在派的时候再点「重新试一次」：不重复发', api.makeSkillClips.calls.length === 0);

  // F8 接线（静态）
  const wxml = readFileSync(MP + '/pages/pet/pet.wxml', 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  check('skill-stuck F8 wxml：「重新试一次」只在「学着呢」且卡住时摆、点了走 onSkillRetry', /<view wx:if="\{\{skillLearning && skillStuck\}\}" class="hc-make" catchtap="onSkillRetry"><text>重新试一次<\/text><\/view>/.test(wxml));
  const pjs = readFileSync(MP + '/pages/pet/pet-page.js', 'utf8');
  check('skill-stuck F8 data 默认 skillStuck=false；onUnload 撤重敲计时器', /\n    skillStuck: false,/.test(pjs) && /clearTimeout\(this\._skillPollT\); clearTimeout\(this\._saidT\); clearTimeout\(this\._skillWarmT\);/.test(pjs));
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
