/**
 * 跑法：node scripts/test-flicker-entry-1019.mjs
 *
 * 根因：「我的」页 / 身份牌页 / 封面页跳首页之前，往秒开缓存里只存了 id、名字、大图；首页拿它秒开 → 舞台先摆一层构图不同的形象大图
 *   （豆豆在大图里顶满 99.7%），/api/me 回来才换成会动版（84%）。外加 pet-base.wxs 首帧失败时退回形象大图、切宠物沿用上一只 animReady。
 *
 *   E1 pet-base.wxs：有会动图时，任何情况下都不返回形象大图（给 poster / 推得出 / 推不出 / 失败 / 没形象图）
 *   E2 store.setMyPetLite：知道有没有会动版（带 idleWebp/idleGif 键）→ 存成完整的（带 idleAnim / poster）；不知道 → 不带 idleAnim 键
 *   E3 三个入口都改用 setMyPetLite，「我的」列表行带上会动版三样；首页秒开只认完整缓存
 *   E4 切宠物：animReady / baseFail 清掉；底层报错只认当前在要的那张（空地址不算）——首页 / 照护卡 / 朋友主页
 *   E5 「做成动作」多久：弹层底下那句和「学着呢」toast 用同一个数（SKILL_MAKE_MINUTES），本机记了开始时间就说学了几分钟
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
const read = (rel) => readFileSync(MP + rel, 'utf8');
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);

section('E1 底层：有会动图就绝不退回形象大图');
const wxsBox = { module: { exports: {} }, getRegExp: (p, f) => new RegExp(p, f) };
const wxsText = read('/utils/pet-base.wxs');
// WXS 里不放 emoji 这类 4 字节字符——只是稳妥起见。10-19 一度怀疑它让模拟器起不来，已排除：
check('E1 wxs 里没有 emoji 这类 4 字节字符（稳妥起见）', ![...wxsText].some((ch) => ch.codePointAt(0) > 0xFFFF));
vm.runInContext(wxsText, vm.createContext(wxsBox));
const pb = wxsBox.module.exports;
const COS = 'https://7072-prod-x.cos.ap-shanghai.myqcloud.com/pets/idle/mszjynqn-2-1787111666461';
const AV = 'https://x.com/genai/img/1786678133157-lpyp1k-a.png';
const anims = [COS + '.webp', COS + '-hq.gif', '/media/pet-cat.webp', 'https://x.com/pets/ddd/ddd-idle.webp'];
let never = true;
for (const a of anims) for (const poster of ['', 'P.png']) for (const failed of [false, true]) for (const avatar of [AV, '']) {
  if (pb.base({ idleAnim: a, poster, avatar }, failed) === AV) never = false;
}
check('E1 4 种会动图 × 有没有首帧 × 失败没失败 × 有没有大图：一次都不返回形象大图', never);
check('E1 豆豆那份（后台给了首帧）→ 首帧', pb.base({ idleAnim: COS + '.webp', poster: COS + '-poster.png', avatar: AV }, false) === COS + '-poster.png');
check('E1 只有大图、不知道有会动版（瘦缓存那种）→ 大图（单层，不会再换）', pb.base({ avatar: AV }, false) === AV);

section('E2 写秒开缓存：知道的带全，不知道的不冒充完整');
const STORE = {};
const wx = { getStorageSync: (k) => STORE[k], setStorageSync: (k, v) => { STORE[k] = v; }, removeStorageSync: (k) => { delete STORE[k]; }, getSystemInfoSync: () => ({ platform: 'ios' }), getDeviceInfo: () => ({ platform: 'ios' }) };
const mods = {};
function load(rel) {
  if (mods[rel]) return mods[rel].exports;
  const m = { exports: {} }; mods[rel] = m;
  const box = { module: m, exports: m.exports, wx, console, Date, JSON, Object, Array, String, Number, Math, Promise, RegExp, Error, require: (p) => {
    const name = p.replace(/^\.\//, '/utils/').replace(/\.js$/, '') + '.js';
    if (/request/.test(p)) return { request: () => Promise.resolve({}) };
    return load(name);
  } };
  vm.runInContext(read(rel), vm.createContext(box), { filename: rel });
  return m.exports;
}
const store = load('/utils/store.js');
const RAW = { id: 'pet_WiSMfham0X', name: '豆豆', imageUrl: AV, idleWebp: COS + '.webp', idleGif: COS + '-hq.gif', poster: COS + '-poster.png' };
store.setMyPetLite(RAW);
let c = STORE.mm_mypet;
check('E2 /api/me 那只（带会动版）→ 存成完整的：大图 + idleAnim + 首帧', c && c.id === RAW.id && c.avatar === AV && c.idleAnim === COS + '.webp' && c.poster === COS + '-poster.png' && Object.prototype.hasOwnProperty.call(c, 'idleAnim'));
store.setMyPetLite({ id: 'pet_yGq4WZzs0e', name: '毛肚', imageUrl: AV, idleWebp: null, idleGif: null, poster: null });
c = STORE.mm_mypet;
check('E2 知道没有会动版（键在、值空）→ 也是完整的（idleAnim 空串）', c.idleAnim === '' && Object.prototype.hasOwnProperty.call(c, 'idleAnim'));
store.setMyPetLite({ id: 'x', name: '不知道', img: AV });
c = STORE.mm_mypet;
check('E2 不知道有没有会动版 → 不带 idleAnim 键（首页认得出是不完整的）', c.avatar === AV && !Object.prototype.hasOwnProperty.call(c, 'idleAnim'));

section('E3 三个入口 + 首页秒开');
const profile = read('/pages/profile/profile.js'), tags = read('/pages/tags/tags.js'), home = read('/pages/home/home.js'), petJs = read('/pages/pet/pet-page.js');
check('E3 「我的」页点一只：用 setMyPetLite，列表行带上 idleWebp / idleGif / poster', /store\.setMyPetLite\(Object\.assign\(\{ id: id \}, m \|\| \{\}\)\)/.test(profile) && /idleWebp: pet\.idleWebp \|\| '', idleGif: pet\.idleGif \|\| '', poster: pet\.poster \|\| ''/.test(profile));
check('E3 身份牌页「做成动作」/ 封面页：用 setMyPetLite', /store\.setMyPetLite\(/.test(tags) && /store\.setMyPetLite\(p\)/.test(home));
const slimLeft = [['profile', profile], ['tags', tags], ['home', home]].filter(([, s]) => /store\.setMyPet\(\{ id/.test(s)).map(([n]) => n);
check('E3 这三页不再写「只有 id 名字大图」的瘦缓存', slimLeft.length === 0, slimLeft.join(','));
check('E3 首页秒开只认完整缓存（带 idleAnim 键）', /const fullCache = !!cached && Object\.prototype\.hasOwnProperty\.call\(cached, 'idleAnim'\);/.test(petJs) && /const hadCache = !!\(cached && cached\.avatar\) && fullCache && /.test(petJs));

section('E4 切宠物 / 底层报错');
check('E4 首页切宠物：animReady / baseFail 一起清掉', /pet: null, genVideoing: false, compare: null, animReady: false, baseFail: false \}\);\n    this\.loadPet\(false, id\);/.test(petJs));
for (const [name, js, wxml] of [['首页', petJs, read('/pages/pet/pet.wxml')], ['照护卡', read('/pages/care/care.js'), read('/pages/care/care.wxml')], ['朋友主页', read('/pages/visitor/visitor.js'), read('/pages/visitor/visitor.wxml')]]) {
  check(`E4 ${name}：底层带 data-src，报错时空地址不算失败`, /data-src="\{\{pb\.base\(/.test(wxml) && /dataset\.src\) \|\| ''/.test(js) && /onBaseErr\(e\)/.test(js));
}
// 真把首页的 onBaseErr 跑一下
const m1 = petJs.match(/  onBaseErr\(e\) \{[\s\S]*?\n  \},/);
const fn = vm.runInContext('(' + m1[0].trim().replace(/^onBaseErr/, 'function') .replace(/,$/, '') + ')', vm.createContext({}));
const page = { data: { baseFail: false }, setData(o) { Object.assign(this.data, o); } };
fn.call(page, { currentTarget: { dataset: { src: '' } } });
check('E4 首页：空地址报错 → 不记失败', page.data.baseFail === false);
fn.call(page, { currentTarget: { dataset: { src: COS + '-poster.png' } } });
check('E4 首页：真在要的首帧报错 → 记失败（底层先空着，不退大图）', page.data.baseFail === true);

section('E5 「做成动作」要多久');
const minM = petJs.match(/const SKILL_MAKE_MINUTES = '([^']+)';/);
const MIN = minM && minM[1];
const petWxml = read('/pages/pet/pet.wxml').replace(/<!--[\s\S]*?-->/g, '');
check('E5 有一个数 SKILL_MAKE_MINUTES', !!MIN, MIN);
check('E5 弹层底下：「大约 N 分钟。可以先去做别的，学会了在问候里叫你。」', petWxml.includes('<text class="mk-foot">大约 ' + MIN + ' 分钟。可以先去做别的，学会了在问候里叫你。</text>'));
check('E5 「学着呢」toast：没记开始时间 →「还在学呢，一般 N 分钟左右，学会了叫你」；记了 →「已经学了 X 分钟，一般 N 分钟左右」', /'还在学呢，一般 ' \+ SKILL_MAKE_MINUTES \+ ' 分钟左右，学会了叫你'/.test(petJs) && /'已经学了 ' \+ mins \+ ' 分钟，一般 ' \+ SKILL_MAKE_MINUTES \+ ' 分钟左右'/.test(petJs));
check('E5 分钟数按真跑（10-19 一单约 20 分钟）', MIN === '20');
check('E5 1.4.0 不说「微信会通知你」（那是 1.4.1 的事）', !/微信.{0,6}通知你|服务通知/.test(petWxml));
check('E5 头顶那句「我在学…学会了叫你～」没改', /'我在学' \+ learning\.join\('、'\) \+ '，学会了叫你～'/.test(petJs));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
