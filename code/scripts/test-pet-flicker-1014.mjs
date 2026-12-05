/**
 *
 * 跑法：node scripts/test-pet-flicker-1014.mjs
 *   W utils/pet-base.wxs（真文件，node 里给 getRegExp 垫一个 RegExp）：底层挑哪张——有会动图用它的第 0 帧，
 *     没给就按出片命名推（…/pets/idle/<任务>-<时间>[-hq].webp|gif → -poster.png），推不出 / 加载失败 / 没会动图才用形象图
 *   P 三页（首页·家人版首页 / 朋友主页 / 照护卡）底层都走 pb.base，都接了 onBaseErr
 *   V 朋友主页：双层（底层首帧 + 会动图淡入）；会动图下完才撤底层；部分 iPhone 不回 bindload 的兜底；首帧失败退形象图
 *   S 社区页「官方伙伴」主推卡：同一套双层（以前会动图下完之前是空的）+ 兜底计时
 *   O 官方宠物带包内首帧 mini（和待机会动图同构图）
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const section = (t) => console.log('\n── ' + t);
const read = (rel) => readFileSync(MP + rel, 'utf8');
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');

// ── W：真的 pet-base.wxs ──────────────────────────────────────────
section('W 底层挑哪张（utils/pet-base.wxs 真文件）');
const wxsSrc = read('/utils/pet-base.wxs');
check('wxs 里没用 WXS 不支持的写法（箭头函数 / let / const / 模板串 / new RegExp）', !/=>|\blet\b|\bconst\b|`|new RegExp/.test(wxsSrc));
const wxsBox = { module: { exports: {} }, getRegExp: (p, f) => new RegExp(p, f) };
vm.runInContext(wxsSrc, vm.createContext(wxsBox), { filename: 'pet-base.wxs' });
const pb = wxsBox.module.exports;
const COS = 'https://7072-prod-x.cos.ap-shanghai.myqcloud.com/pets/idle/muf0drce-2-1790222908878';
check('webp → 同名 -poster.png', pb.derived(COS + '.webp') === COS + '-poster.png');
check('安卓 gif → 同名 -poster.png', pb.derived(COS + '.gif') === COS + '-poster.png');
check('安卓高清 -hq.gif → 去掉 -hq 再接 -poster.png', pb.derived(COS + '-hq.gif') === COS + '-poster.png');
check('带 ?v= 缓存号也认（首帧不带它）', pb.derived(COS + '.webp?v=3') === COS + '-poster.png');
check('不是出片目录（包内 / 官方 media）→ 推不出', pb.derived('/media/pet-cat.webp') === '' && pb.derived('https://x.com/pets/mimi/idle.webp') === '');
check('空 → 空', pb.derived('') === '' && pb.derived(undefined) === '');

const AV = 'https://x.com/genai/img/1-a.png';
check('有会动图 + 给了 poster → 用 poster', pb.base({ idleAnim: COS + '.webp', poster: 'P.png', avatar: AV }, false) === 'P.png');
check('有会动图、没给 poster → 按命名推', pb.base({ idleAnim: COS + '.webp', poster: '', avatar: AV }, false) === COS + '-poster.png');
//   形象图构图和会动图对不上，退回它就是那一下「先大后小」。推不出 / 首帧没加载出来 → 先空着，等会动图淡入。见 test-flicker-entry-1019。
check('有会动图、推不出 → 先空着（不退形象大图）', pb.base({ idleAnim: '/media/pet-cat.webp', poster: '', avatar: AV }, false) === '');
check('首帧加载失败 → 先空着（不退形象大图）', pb.base({ idleAnim: COS + '.webp', poster: 'P.png', avatar: AV }, true) === '');
check('首帧失败又没有形象图 → 也是空着', pb.base({ idleAnim: COS + '.webp', poster: 'P.png', avatar: '' }, true) === '');
check('没会动图 → 形象图（不换就不会跳）', pb.base({ idleAnim: '', poster: 'P.png', avatar: AV }, false) === AV);
check('没宠物 → 空', pb.base(null, false) === '');

// ── P：三页底层都走 pb.base ──────────────────────────────────────
section('P 三页底层都用它');
const PAGES = [
  ['首页 / 家人版首页', '/pages/pet/pet', /class="hc-pet hc-pet-base[^"]*"[^>]*src="\{\{pb\.base\(pet, baseFail\)\}\}"[^>]*binderror="onBaseErr"/],
  ['朋友主页', '/pages/visitor/visitor', /class="v-pet v-pet-base[^"]*"[^>]*src="\{\{pb\.base\(\{ idleAnim: pet\.idle, poster: pet\.still, avatar: pet\.avatarFallback \}, baseFail\)\}\}"[^>]*binderror="onBaseErr"/],
  ['照护卡', '/pages/care/care', /class="cv-pet cv-pet-base[^"]*"[^>]*src="\{\{pb\.base\(\{ idleAnim: anim, poster: '', avatar: avatar \}, baseFail\)\}\}"[^>]*binderror="onBaseErr"/],
];
for (const [name, base, re] of PAGES) {
  const wxml = noComments(read(base + '.wxml'));
  const js = read(base.replace(/\/pages\/pet\/pet$/, '/pages/pet/pet-page') + '.js'); // 首页逻辑 10-19 起在 pet-page.js（pet.js 只剩一行注册）
  check(`${name}：引了 pet-base.wxs`, wxml.includes('<wxs src="../../utils/pet-base.wxs" module="pb" />'));
  check(`${name}：底层走 pb.base + 失败回调`, re.test(wxml));
  // 2026-10-19：onBaseErr 改成只认当前在要的那张（空地址不算），细节见 test-flicker-entry-1019 E4
  check(`${name}：页面里有 onBaseErr、data 里有 baseFail`, /\n  onBaseErr\(e\) \{/.test(js) && /dataset\.src\) \|\| ''/.test(js) && /\bbaseFail: false\b/.test(js));
}
const petJs = read('/pages/pet/pet-page.js');
check('首页：换了一只才清 baseFail（同一只第二遍不重试那张失败的）', /baseFail: again \? this\.data\.baseFail : false/.test(petJs));
check('家人版：换了一只才清 baseFail', /baseFail: \(this\.data\.pet && this\.data\.pet\.id === pet\.id\) \? this\.data\.baseFail : false/.test(petJs));
check('首页：新做好 / 换回的会动图 → 底层首帧也换（清 baseFail）', (petJs.match(/animReady: false, baseFail: false/g) || []).length >= 2);

// ── V：朋友主页双层 ──────────────────────────────────────────────
section('V 朋友主页双层');
const vWxml = noComments(read('/pages/visitor/visitor.wxml'));
check('上层只有「有会动版」时才先藏着（静态宠物照常显示）', vWxml.includes("class=\"v-pet {{pet.idle ? 'v-pet-top' : ''}} {{pet.idle && petLoaded ? 'is-ready' : ''}}"));
check('底层只在有会动版时才摆', /<image wx:if="\{\{pet\.idle\}\}" class="v-pet v-pet-base/.test(vWxml));
check('底层在上层前面（先画底层，上层盖上去）', vWxml.indexOf('v-pet-base') < vWxml.indexOf("'v-pet-top'"));
const vWxss = read('/pages/visitor/visitor.wxss');
check('样式：上层先透明、好了淡入；底层好了淡出', /\.v-pet-top \{[^}]*opacity: 0[^}]*\}/.test(vWxss) && /\.v-pet-top\.is-ready \{ opacity: 1; \}/.test(vWxss) && /\.v-pet-base\.is-hidden \{ opacity: 0; \}/.test(vWxss));
check('样式：两条里没覆写定位（会丢 translateX）', !/\.v-pet-(base|top)[^{]*\{[^}]*(left|bottom|transform)\s*:/.test(vWxss));

// 跑真的 visitor.js 方法（假计时器 + 假 wx.getImageInfo）
const timers = [];
const fakeSet = (fn, ms) => { timers.push({ fn, ms, on: true }); return timers.length; };
const fakeClear = (id) => { if (id && timers[id - 1]) timers[id - 1].on = false; };
const runTimers = (upTo) => { timers.filter((t) => t.on && t.ms <= upTo).forEach((t) => { t.on = false; t.fn(); }); };
let imgInfoSrc = null, imgInfoOk = null;
let cfg = null;
const box = {
  module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, RegExp, Error, isNaN, parseInt, encodeURIComponent, decodeURIComponent,
  setTimeout: fakeSet, clearTimeout: fakeClear,
  Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }),
  wx: new Proxy({ getImageInfo: (o) => { imgInfoSrc = o.src; imgInfoOk = o.success; } }, { get: (t, k) => (k in t ? t[k] : () => undefined) }),
  require: () => new Proxy({}, { get: () => () => undefined }),
};
box.exports = box.module.exports;
vm.runInContext(read('/pages/visitor/visitor.js'), vm.createContext(box), { filename: 'visitor.js' });
const mk = (data) => {
  const pg = Object.create(cfg);
  pg.data = JSON.parse(JSON.stringify(cfg.data));
  Object.assign(pg.data, data);
  pg.setData = (patch) => { for (const k of Object.keys(patch)) pg.data[k] = patch[k]; };
  pg._clipsPreloaded = true;
  return pg;
};
check('visitor.js 起始：petLoaded / baseFail 都是 false', cfg.data.petLoaded === false && cfg.data.baseFail === false);
{
  const pg = mk({ pet: { idle: COS + '.webp' } });
  pg._armLoadedFallback();
  runTimers(2499);
  check('2.5 秒内不切（等 bindload）', pg.data.petLoaded === false);
  runTimers(2500);
  check('2.5 秒还没 bindload → 先问图下完没有，不直接切', imgInfoSrc === COS + '.webp' && pg.data.petLoaded === false);
  imgInfoOk();
  check('图下完了才切', pg.data.petLoaded === true);
}
{
  timers.length = 0;
  const pg = mk({ pet: { idle: COS + '.webp' } });
  pg._armLoadedFallback();
  pg.onPetImgLoad();
  check('bindload 到了 → 立刻切、两只计时器都撤掉', pg.data.petLoaded === true && timers.every((t) => !t.on));
}
{
  timers.length = 0;
  const pg = mk({ pet: { idle: COS + '.webp' } });
  pg._armLoadedFallback();
  runTimers(2500);
  runTimers(12000);
  check('图一直没回 → 12 秒硬切（不会永远停在静态）', pg.data.petLoaded === true);
}
{
  timers.length = 0;
  const pg = mk({ pet: { idle: '' } });
  pg._armLoadedFallback();
  check('没会动版 → 不挂计时器', timers.length === 0);
}
{
  timers.length = 0;
  const pg = mk({ pet: { idle: COS + '.webp' } });
  pg._armLoadedFallback();
  pg.setData({ pet: { idle: 'https://x.com/pets/idle/other-1.webp' } });
  runTimers(12000);
  check('等的时候换了一只 → 旧计时器不把新的那只误切', pg.data.petLoaded === false);
}
{
  const pg = mk({});
  const errE = { currentTarget: { dataset: { src: 'https://x.com/pets/idle/a-poster.png' } } }; // 真在要的那张报错（空地址不算，见 E4）
  pg.onBaseErr(errE); pg.onBaseErr(errE);
  check('底层首帧加载失败 → baseFail', pg.data.baseFail === true);
}
const vJs = read('/pages/visitor/visitor.js');
check('离开页面撤掉两只计时器', /onUnload\(\) \{[^}]*clearTimeout\(this\._loadedT\); clearTimeout\(this\._loadedCap\);/.test(vJs));
check('三条进页路径（官方 / 真宠物 / 示例咪咪）都带 idle 并重置两个开关', (vJs.match(/petLoaded: false, baseFail: false/g) || []).length >= 3 && (vJs.match(/\bidle: /g) || []).length >= 3);

// ── S：社区页「官方伙伴」主推卡 ──────────────────────────────────────
section('S 社区页主推卡双层');
const sWxml = noComments(read('/pkg-social/social/social.wxml'));
check('底层首帧在上层前面、只在有首帧时摆', /<image wx:if="\{\{cardFeature\.stageStill\}\}" class="circle-stage-pet circle-stage-pet-base/.test(sWxml) && sWxml.indexOf('circle-stage-pet-base') < sWxml.indexOf("'circle-stage-pet-top'"));
check('上层只有「有底层首帧」时才先藏着', sWxml.includes("class=\"circle-stage-pet {{cardFeature.stageStill ? 'circle-stage-pet-top' : ''}} {{cardFeature.stageStill && stageIdleReady ? 'is-ready' : ''}}\""));
const sWxss = read('/pkg-social/social/social.wxss');
check('样式：上层先透明、好了淡入；底层好了淡出；没覆写定位', /\.circle-stage-pet-top \{[^}]*opacity: 0[^}]*\}/.test(sWxss) && /\.circle-stage-pet-top\.is-ready \{ opacity: 1; \}/.test(sWxss) && /\.circle-stage-pet-base\.is-hidden \{ opacity: 0; \}/.test(sWxss) && !/\.circle-stage-pet-(base|top)[^{]*\{[^}]*(left|bottom|transform)\s*:/.test(sWxss));
const sJs = read('/pkg-social/social/social.js');
check('官方伙伴带 stageStill（mini，且本来就是静态图时不带）', sJs.includes("stageStill: (official && official.mini && stageIdle !== official.mini) ? official.mini : '',"));
let sCfg = null;
timers.length = 0;
const sBox = Object.assign({}, box, { Page: (c) => { sCfg = c; } });
sBox.module = { exports: {} }; sBox.exports = sBox.module.exports;
vm.runInContext(read('/pkg-social/social/social.js'), vm.createContext(sBox), { filename: 'social.js' });
const mkS = (data) => { const pg = Object.create(sCfg); pg.data = JSON.parse(JSON.stringify(sCfg.data)); Object.assign(pg.data, data); pg.setData = (patch) => { for (const k of Object.keys(patch)) pg.data[k] = patch[k]; }; pg._preloaded = true; return pg; };
check('起始 stageIdleReady = false', sCfg.data.stageIdleReady === false);
{
  timers.length = 0; imgInfoSrc = null;
  const pg = mkS({ cardFeature: { id: 'off-mimi', stageStill: '/assets/pet-cat-mini.png', stageImg: 'https://x/media/pet-cat.webp' }, stageIdleReady: true });
  pg._armStageIdle();
  check('换一只 / 舞台重建 → 先藏上层（底层首帧顶上）', pg.data.stageIdleReady === false);
  runTimers(2500);
  check('2.5 秒没 bindload → 先问图下完没有', imgInfoSrc === 'https://x/media/pet-cat.webp' && pg.data.stageIdleReady === false);
  imgInfoOk();
  check('下完才淡入', pg.data.stageIdleReady === true);
}
{
  timers.length = 0;
  const pg = mkS({ cardFeature: { id: 'off-mimi', stageStill: '/assets/pet-cat-mini.png', stageImg: 'https://x/media/pet-cat.webp' } });
  pg._armStageIdle(); pg.onStageIdleLoad();
  check('bindload 到了 → 立刻淡入、计时器撤掉', pg.data.stageIdleReady === true && timers.every((t) => !t.on));
}
{
  timers.length = 0;
  const pg = mkS({ cardFeature: { id: 'u1', stageStill: '', stageImg: 'https://x/a.png' } });
  pg._armStageIdle();
  check('没有底层首帧（真人宠物 / 本来就是静态）→ 直接显示、不挂计时器', pg.data.stageIdleReady === true && timers.length === 0);
}
{
  timers.length = 0;
  const pg = mkS({ cardFeature: { id: 'off-mimi', stageStill: '/assets/pet-cat-mini.png', stageImg: 'https://x/media/pet-cat.webp' } });
  pg._armStageIdle();
  pg.setData({ cardFeature: { id: 'off-buding', stageStill: '/assets/pet-pom-mini.png', stageImg: 'https://x/media/pet-pom.webp' } });
  runTimers(12000);
  check('等的时候换了一只 → 旧计时器不误切', pg.data.stageIdleReady === false);
}
check('离开页面撤掉计时器', /clearTimeout\(this\._stageIdleT\);\s*clearTimeout\(this\._stageIdleCap\);\s*\},/.test(sJs));

// ── O：官方宠物 ────────────────────────────────────────────────
section('O 官方宠物带包内首帧');
const offBox = { module: { exports: {} }, console, Object, Array, String, JSON, Math, require: () => ({ pickAnim: (webp, gif) => webp || gif }) };
offBox.exports = offBox.module.exports;
let offOk = true;
try { vm.runInContext(read('/utils/official-pets.js'), vm.createContext(offBox), { filename: 'official-pets.js' }); } catch (e) { offOk = false; console.log('  （official-pets.js 加载失败：' + e.message + '）'); }
const getPetById = offOk && offBox.module.exports.getPetById;
if (typeof getPetById === 'function') {
  const m = getPetById('off-mimi');
  check('咪咪带 mini（/assets/pet-cat-mini.png）', !!m && m.mini === '/assets/pet-cat-mini.png');
} else {
  check('official-pets.getPetById 返回里带 mini', /mini: p\.mini \|\| ''/.test(read('/utils/official-pets.js')));
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
