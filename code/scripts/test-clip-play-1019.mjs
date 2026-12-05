/**
 *
 * 跑法：node scripts/test-clip-play-1019.mjs   （吃真的 pages/pet/pet.js、pages/visitor/visitor.js、utils/clip-player.js：
 *        vm 沙盒 + 假的 wx（下载 / 本机文件 / getImageInfo）+ 假时钟，不手抄逻辑）
 *
 * 根因（执行板 10-19「动作片闪跳根因」+ 无头 WebKit 实测）：① 从点下去就数 10 秒，片子还没下完就在数；
 *   ② iPhone 同一个网址的动图共用播放进度，同一个动作第二次点起点没法预测。
 *
 *   H1 点一下：片子挂在上面一层（clipSrc），呼吸那层地址不变；没加载好之前不露、不计时
 *   H2 加载好（bindload）才露出来，从那一刻按这一段自己的长度计时（后台记了 ms 就用；老片 10 秒；不像话的值不信）
 *   H3 到点收起片子层，呼吸那层从头到尾没换过地址
 *   H4 同一个动作第二次点：本机新文件（新名字＝从第 0 帧放）；拷下一份之前删掉上一份；还没下好就照常用网址
 *   H5 本机那份显示失败 → 当场改用网址再放、这台手机以后不再用本机文件
 *   H6 等太久：3 秒问一下（getImageInfo 下好就露）；12 秒还没好就不放了，不露、呼吸一直在
 *   H7 连点：放着的时候再点，先拿掉再挂（同一个地址不拿掉不会再 bindload）
 *   H8 换了一只：上一只正在放的片子收起来
 *   H9 官方咪咪那几段（试玩房）也走片子层，呼吸那层不换
 *   V1–V3 朋友主页同一套（本领片按它自己的长度；官方咪咪 3 秒）
 *   W  界面接线：两个页面都有片子层、bindload / binderror 绑的方法都在、露着时下面两层藏住、切换那一下不淡入
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('fs'); const vm = require('vm');
const MP = new URL('../miniprogram', import.meta.url).pathname;

let fails = 0;
const check = (name, cond, extra) => { console.log((cond ? '✅ ' : '❌ ') + name + (cond ? '' : '  ' + JSON.stringify(extra === undefined ? '' : extra))); if (!cond) fails++; };

// ── 假时钟：setTimeout 只登记，advance(ms) 才跑到点的 ──
function mkClock() {
  let now = 0; let id = 0; const q = new Map();
  return {
    setTimeout: (f, ms) => { id += 1; q.set(id, { at: now + (Number(ms) || 0), f }); return id; },
    clearTimeout: (t) => { q.delete(t); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [k, v] of q) if (v.at <= end && (!next || v.at < next[1].at)) next = [k, v];
        if (!next) break;
        q.delete(next[0]); now = next[1].at; next[1].f();
      }
      now = end;
    },
    pending: () => [...q.values()].map((v) => v.at - now).sort((a, b) => a - b),
  };
}

// ── 假的 wx：下载记一笔、本机文件真记在一个 Map 里 ──
function mkWx(clock, opts = {}) {
  const files = new Map(); const log = { downloads: [], copies: [], unlinks: [], imageInfo: [] };
  const USR = opts.userPath || 'wxfile://usr'; // 手机上是 wxfile://usr；开发者工具里是 http://usr
  const fsm = {
    copyFileSync: (a, b) => { if (opts.copyFails) throw new Error('copy fail'); if (!files.has(a)) throw new Error('no src ' + a); files.set(b, files.get(a)); log.copies.push([a, b]); },
    unlinkSync: (p) => { files.delete(p); log.unlinks.push(p); },
    readdirSync: () => [...files.keys()].filter((p) => p.startsWith(USR + '/')).map((p) => p.slice(USR.length + 1)),
  };
  const wx = {
    env: { USER_DATA_PATH: USR },
    getFileSystemManager: () => fsm,
    downloadFile: ({ url, success, complete }) => {
      log.downloads.push(url);
      const done = () => { const p = 'wxfile://tmp/' + log.downloads.length + '-' + url.split('/').pop(); files.set(p, url); success && success({ statusCode: 200, tempFilePath: p }); complete && complete(); };
      if (opts.downloadLater) log.pendingDl = done; else done();
    },
    getImageInfo: ({ src, success, fail }) => { log.imageInfo.push(src); if (opts.imageInfoOk) success({ path: src }); else fail && fail({}); },
    getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {},
  };
  return { wx, files, log };
}

const anyProxy = new Proxy(function () {}, { get: (t, k) => (k === '__esModule' ? false : (k === Symbol.toPrimitive ? () => '' : anyProxy)), apply: () => anyProxy });

// 真的 clip-player，跑在和页面同一个沙盒里（同一个假 wx）
function loadPage(file, opts = {}) {
  const clock = mkClock(); const W = mkWx(clock, opts);
  let cfg = null;
  const ctx = vm.createContext({ console, Promise, Date, JSON, Object, Array, String, Number, Math, RegExp, Error, Map, Set,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, wx: W.wx,
    Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), Component: () => {}, Behavior: () => ({}) });
  const cp = { exports: {} };
  vm.runInContext('(function(module, exports){' + fs.readFileSync(MP + '/utils/clip-player.js', 'utf8') + '\n})', ctx)(cp, cp.exports);
  const req = (p) => {
    if (/clip-player/.test(p)) return cp.exports;
    if (/petMedia/.test(p)) return { pickAnim: (w, g) => w || g || '', resolveStoredMediaUrl: (x) => x };
    if (/utils\/track/.test(p)) return { track: () => {} };
    if (/haptics/.test(p)) return { lightTap: () => {} };
    if (/pet-skills/.test(p)) return { skillLine: (l) => '我会' + l + '哦', cleanLabels: (x) => x || [], skillOptions: () => [], iconOf: () => '' };
    return anyProxy;
  };
  ctx.require = req; ctx.module = { exports: {} }; ctx.exports = ctx.module.exports;
  vm.runInContext(fs.readFileSync(MP + file, 'utf8'), ctx, { filename: file });
  if (!cfg && ctx.module.exports && ctx.module.exports.onLoad) cfg = ctx.module.exports; // pet-page.js 不自己 Page()，导出的就是页面定义
  if (!cfg) throw new Error('no Page in ' + file);
  const pg = Object.create(cfg);
  pg.data = JSON.parse(JSON.stringify(cfg.data || {}));
  pg.setLog = [];
  pg.setData = function (o, cb) {
    pg.setLog.push(Object.assign({}, o));
    for (const k of Object.keys(o)) {
      if (k.includes('.')) { const [a, b] = k.split('.'); this.data[a] = Object.assign({}, this.data[a], { [b]: o[k] }); } else this.data[k] = o[k];
    }
    if (cb) cb();
  };
  // 页面里零散会调到的东西：一律当没事
  for (const k of ['_emitParticles', '_resetIdle', '_clearNewSkill', '_playReactAnim', '_saveInviterName', '_recordEncounter']) if (typeof pg[k] === 'function') pg[k] = () => {};
  return { pg, clock, W, cp: cp.exports };
}

const IDLE = 'https://cos.example/pets/idle/tutu-idle.webp';
const DOWN = 'https://cos.example/pets/skill/tutu-down.webp';
const PAW = 'https://cos.example/pets/skill/tutu-paw.webp';
const homePet = (clips) => ({ id: 'pet_tutu', name: '图图', species: 'dog', idleAnim: IDLE, idleWebp: IDLE, skillClips: clips });

console.log('── H1–H3 首页：点一下 → 加载好才露 → 按这一段的长度 → 收起');
{
  const { pg, clock } = loadPage('/pages/pet/pet-page.js');
  pg.data.pet = homePet({ 趴下: { webp: DOWN, ms: 7400 }, 握手: { webp: PAW } });
  pg._onSkillAct('趴下');
  check('H1 片子挂在上面一层：clipSrc＝趴下的网址', pg.data.clipSrc === DOWN, pg.data.clipSrc);
  check('H1 呼吸那层地址没换', pg.data.pet.idleAnim === IDLE, pg.data.pet.idleAnim);
  check('H1 没加载好之前不露（clipOn=false）', pg.data.clipOn === false);
  check('H1 先拿掉再挂（第一笔 setData 把 clipSrc 清空）', pg.setLog.some((o) => o.clipSrc === '') && pg.setLog.findIndex((o) => o.clipSrc === '') < pg.setLog.findIndex((o) => o.clipSrc === DOWN));
  clock.advance(9000);
  check('H2 🔴 片子还没加载好，过了 9 秒也不会被切走（以前从点下去就数）', pg.data.clipSrc === DOWN, pg.data.clipSrc);
  pg.onClipLoad();
  check('H2 加载好才露出来', pg.data.clipOn === true);
  check('H2 计时＝这一段自己的长度 7400ms（从露出来那一刻起）', clock.pending().includes(7400), clock.pending());
  clock.advance(7399);
  check('H2 差 1ms 还在放', pg.data.clipOn === true && pg.data.clipSrc === DOWN);
  clock.advance(1);
  check('H3 放满 7.4 秒收起片子层', pg.data.clipSrc === '' && pg.data.clipOn === false, { s: pg.data.clipSrc, on: pg.data.clipOn });
  check('H3 呼吸那层从头到尾没换过地址', !pg.setLog.some((o) => 'pet.idleAnim' in o), pg.setLog.filter((o) => 'pet.idleAnim' in o));
  clock.advance(300);
  check('H3 收起之后把淡入淡出还给呼吸那层（clipFx=false）', pg.data.clipFx === false);
  // 老片子没记长度 → 10 秒
  pg._onSkillAct('握手'); pg.onClipLoad();
  clock.advance(9999);
  check('H2 老片子没记 ms：按 10 秒（9.999 秒时还在放）', pg.data.clipSrc === PAW && pg.data.clipOn === true);
  clock.advance(1);
  check('H2 老片子 10 秒到点收起', pg.data.clipSrc === '');
}
{
  const { cp } = loadPage('/pages/pet/pet-page.js');
  check('H2 不像话的长度不信：0.5 秒 / 40 秒 / 乱写 → 10 秒；12 秒照用', cp.clipMs({ ms: 500 }) === 10000 && cp.clipMs({ ms: 40000 }) === 10000 && cp.clipMs({ ms: 'x' }) === 10000 && cp.clipMs(null) === 10000 && cp.clipMs({ ms: 12000 }) === 12000);
}

console.log('── H4 / H5 同一个动作第二次点：本机新文件；显示失败退回网址');
{
  const { pg, clock, W } = loadPage('/pages/pet/pet-page.js');
  pg.data.pet = homePet({ 趴下: { webp: DOWN, ms: 7400 } });
  pg._onSkillAct('趴下');
  check('H4 第一次点照常用网址（透明预加载不走进度，从头放）', pg.data.clipSrc === DOWN);
  check('H4 第一次点顺手把这一段下到本机', W.log.downloads.length === 1 && W.log.downloads[0] === DOWN, W.log.downloads);
  pg.onClipLoad(); clock.advance(8000);
  pg._onSkillAct('趴下');
  const first = pg.data.clipSrc;
  check('H4 🔴 第二次点：用本机新文件（不是网址）', first && !/^https?:/.test(first) && /^wxfile:\/\/usr\/mm-clip-.+\.webp$/.test(first), first);
  pg.onClipLoad(); clock.advance(8000);
  pg._onSkillAct('趴下');
  const second = pg.data.clipSrc;
  check('H4 第三次点又是一个新名字', second && second !== first && /^wxfile:\/\/usr\/mm-clip-/.test(second), { first, second });
  check('H4 拷下一份之前删掉上一份（本机只留一份）', W.log.unlinks.includes(first) && !W.files.has(first) && W.files.has(second), W.log.unlinks);
  check('H4 下载只下了一次', W.log.downloads.length === 1, W.log.downloads);
  // H5 本机那份显示失败
  pg.onClipError();
  check('H5 本机那份显示失败 → 当场改用网址再放', pg.data.clipSrc === DOWN && pg.data.clipOn === false, pg.data.clipSrc);
  pg.onClipLoad(); clock.advance(8000);
  pg._onSkillAct('趴下');
  check('H5 这台手机以后不再用本机文件（直接网址）', pg.data.clipSrc === DOWN, pg.data.clipSrc);
}
{
  const { pg, clock, W } = loadPage('/pages/pet/pet-page.js', { downloadLater: true });
  pg.data.pet = homePet({ 趴下: { webp: DOWN } });
  pg._onSkillAct('趴下'); pg.onClipLoad(); clock.advance(10000);
  pg._onSkillAct('趴下');
  check('H4 还没下好就照常用网址（不等、不空）', pg.data.clipSrc === DOWN, pg.data.clipSrc);
  W.log.pendingDl();
  pg.onClipLoad(); clock.advance(10000);
  pg._onSkillAct('趴下');
  check('H4 下好了之后再点就换本机新文件', /^wxfile:\/\/usr\/mm-clip-/.test(pg.data.clipSrc), pg.data.clipSrc);
}
{
  const { pg, clock } = loadPage('/pages/pet/pet-page.js', { copyFails: true });
  pg.data.pet = homePet({ 趴下: { webp: DOWN } });
  pg._onSkillAct('趴下'); pg.onClipLoad(); clock.advance(10000);
  pg._onSkillAct('趴下');
  check('H4 拷不了（本机满了 / 没权限）→ 照常用网址', pg.data.clipSrc === DOWN, pg.data.clipSrc);
}

{
  // 开发者工具里本机目录是 http://usr（10-19 模拟器实测）：本机那份显示失败也要认得出是本机文件、退回网址
  const { pg, clock } = loadPage('/pages/pet/pet-page.js', { userPath: 'http://usr' });
  pg.data.pet = homePet({ 趴下: { webp: DOWN } });
  pg._onSkillAct('趴下'); pg.onClipLoad(); clock.advance(10000);
  pg._onSkillAct('趴下');
  check('H5 本机目录是 http://usr 时照样拷本机新文件', /^http:\/\/usr\/mm-clip-/.test(pg.data.clipSrc), pg.data.clipSrc);
  pg.onClipError();
  check('H5 🔴 本机目录是 http://usr：显示失败也认得出是本机那份 → 退回网址（不是直接不放）', pg.data.clipSrc === DOWN, pg.data.clipSrc);
}

console.log('── H6 等太久');
{
  const { pg, clock, W } = loadPage('/pages/pet/pet-page.js', { imageInfoOk: true });
  pg.data.pet = homePet({ 趴下: { webp: DOWN, ms: 7400 } });
  pg._onSkillAct('趴下');
  clock.advance(2999);
  check('H6 3 秒内不问', W.log.imageInfo.length === 0 && pg.data.clipOn === false);
  clock.advance(1);
  check('H6 3 秒 bindload 还没来：问一下这张图，下好了就露（个别 iPhone 动图 bindload 不触发）', W.log.imageInfo[0] === DOWN && pg.data.clipOn === true, W.log.imageInfo);
  clock.advance(7400);
  check('H6 露出来以后照样按这一段的长度收起', pg.data.clipSrc === '');
}
{
  const { pg, clock } = loadPage('/pages/pet/pet-page.js', { imageInfoOk: false });
  pg.data.pet = homePet({ 趴下: { webp: DOWN } });
  pg._onSkillAct('趴下');
  clock.advance(11999);
  check('H6 问不到：一直不露，呼吸一直在（不会空）', pg.data.clipOn === false && pg.data.clipSrc === DOWN);
  clock.advance(1);
  check('H6 12 秒还没好就不放了（片子层拿掉）', pg.data.clipSrc === '' && pg.data.clipOn === false);
}

console.log('── H7 / H8 / H9');
{
  const { pg, clock } = loadPage('/pages/pet/pet-page.js');
  pg.data.pet = homePet({ 趴下: { webp: DOWN, ms: 7400 }, 握手: { webp: PAW, ms: 6000 } });
  pg._onSkillAct('趴下'); pg.onClipLoad(); clock.advance(3000);
  pg.setLog.length = 0;
  pg._onSkillAct('握手');
  const clipSets = pg.setLog.filter((o) => 'clipSrc' in o);
  check('H7 放着的时候点另一个：先拿掉再挂新的，没露之前不计时', clipSets[0].clipSrc === '' && clipSets[1].clipSrc === PAW && pg.data.clipOn === false && !clock.pending().includes(6000), { clipSets, p: clock.pending() });
  clock.advance(5000);
  check('H7 上一段的计时作废了（4.4 秒后没被切走）', pg.data.clipSrc === PAW);
  pg.onClipLoad(); clock.advance(6000);
  check('H7 新的这段按它自己的 6 秒收起', pg.data.clipSrc === '');
  pg._onSkillAct('趴下'); pg.onClipLoad();
  pg._resetPerPet();
  check('H8 换了一只：上一只正在放的片子收起来', pg.data.clipSrc === '' && pg.data.clipOn === false);
}
{
  const { pg, clock } = loadPage('/pages/pet/pet-page.js');
  pg.data.isDemo = true;
  pg.data.pet = { id: '', idleAnim: 'https://x/media/mimi-idle.webp' };
  pg.onAct({ currentTarget: { dataset: { act: 'play' } } });
  check('H9 官方咪咪「玩耍」也挂在片子层，呼吸那层不换', !!pg.data.clipSrc && pg.data.pet.idleAnim === 'https://x/media/mimi-idle.webp', { c: pg.data.clipSrc, i: pg.data.pet.idleAnim });
  pg.onClipLoad(); clock.advance(10000);
  check('H9 放满 10 秒收起', pg.data.clipSrc === '');
}

console.log('── V 朋友主页');
{
  const { pg, clock, W } = loadPage('/pages/visitor/visitor.js');
  pg.data.skills = [{ label: '趴下' }];
  pg.data.pet = { avatar: IDLE, idle: IDLE };
  pg._skillClips = { 趴下: { webp: DOWN, ms: 7400 } };
  pg.onSkillTap({ currentTarget: { dataset: { i: 0 } } });
  check('V1 朋友点本领：片子挂在上面一层，待机那层（pet.avatar）不换', pg.data.clipSrc === DOWN && pg.data.pet.avatar === IDLE && pg.data.clipOn === false);
  clock.advance(9000);
  check('V1 没加载好不计时', pg.data.clipSrc === DOWN);
  pg.onClipLoad(); clock.advance(7400);
  check('V1 加载好以后按这一段的 7.4 秒收起', pg.data.clipSrc === '' && pg.data.pet.avatar === IDLE);
  pg.onSkillTap({ currentTarget: { dataset: { i: 0 } } });
  check('V2 第二次点：本机新文件', /^wxfile:\/\/usr\/mm-clip-/.test(pg.data.clipSrc) && W.log.downloads.length === 1, pg.data.clipSrc);
  pg.onClipError();
  check('V2 本机那份显示失败 → 改用网址', pg.data.clipSrc === DOWN);
}
{
  const { pg, clock } = loadPage('/pages/visitor/visitor.js');
  pg._clips = { feed: 'https://x/media/mimi-feed.webp', talk: 'https://x/media/mimi-talk.webp', play: 'https://x/media/mimi-play.webp' };
  pg._idleClip = 'https://x/media/mimi-idle.webp';
  pg.data.pet = { avatar: pg._idleClip };
  const ok = pg._playActionClip('paw');
  check('V3 官方咪咪：照旧返回 true、挂在片子层、待机不换', ok === true && pg.data.clipSrc === pg._clips.feed && pg.data.pet.avatar === pg._idleClip);
  pg.onClipLoad(); clock.advance(2999);
  check('V3 官方咪咪那段 3 秒（差 1ms 还在）', pg.data.clipSrc === pg._clips.feed);
  clock.advance(1);
  check('V3 3 秒收起', pg.data.clipSrc === '');
}

console.log('── W 界面接线');
for (const [page, js, wxml, wxss, layer, under] of [
  ['首页', '/pages/pet/pet-page.js', '/pages/pet/pet.wxml', '/pages/pet/pet.wxss', 'hc-pet-clip', 'hc-pet'],
  ['朋友主页', '/pages/visitor/visitor.js', '/pages/visitor/visitor.wxml', '/pages/visitor/visitor.wxss', 'v-pet-clip', 'v-pet'],
]) {
  const J = fs.readFileSync(MP + js, 'utf8'); const X = fs.readFileSync(MP + wxml, 'utf8'); const S = fs.readFileSync(MP + wxss, 'utf8');
  const tag = (X.match(new RegExp('<image[^>]*' + layer + '[^>]*/>')) || [''])[0];
  check(`W ${page}：有片子层，wx:if 跟 clipSrc、露不露跟 clipOn`, /wx:if="\{\{clipSrc\}\}"/.test(tag) && /clipOn \? 'is-on'/.test(tag) && /src="\{\{clipSrc\}\}"/.test(tag), tag);
  check(`W ${page}：bindload / binderror 绑的方法 js 里都有`, /bindload="onClipLoad"/.test(tag) && /binderror="onClipError"/.test(tag) && /\n  onClipLoad\(/.test(J) && /\n  onClipError\(/.test(J));
  const underN = (X.match(/clipOn \? 'is-under' : ''/g) || []).length;
  check(`W ${page}：下面两层露着片子时都藏住（is-under ×2）、切换那一下不淡入（no-fade ×2）`, underN === 2 && (X.match(/clipFx \? 'no-fade' : ''/g) || []).length === 2, underN);
  check(`W ${page}：样式在（片子层在最上、不淡入；is-under / no-fade）`, new RegExp('\\.' + layer + ' \\{ z-index: 4; opacity: 0; transition: none; \\}').test(S) && new RegExp('\\.' + under + '\\.is-under \\{ opacity: 0 !important; \\}').test(S) && new RegExp('\\.' + under + '\\.no-fade \\{ transition: none !important; \\}').test(S));
}
{
  const J = fs.readFileSync(MP + '/pages/pet/pet-page.js', 'utf8');
  check('W 首页不再把呼吸那张图换成动作片（没有 setData pet.idleAnim 成 clip / CAT_ANIM）', !/'pet\.idleAnim': (clip|CAT_ANIM\[a\]|CAT_ANIM\.talk)/.test(J) && !/SKILL_CLIP_MS/.test(J));
  const V = fs.readFileSync(MP + '/pages/visitor/visitor.js', 'utf8');
  check('W 朋友主页不再把待机那张图换成动作片', !/'pet\.avatar': clip/.test(V));
}

console.log(fails ? `\n❌ 有 ${fails} 项没过` : '\n✅ 全过');
process.exit(fails ? 1 : 0);
