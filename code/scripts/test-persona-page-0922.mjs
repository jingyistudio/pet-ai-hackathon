/**
 *
 * 跑法：node scripts/test-persona-page-0922.mjs
 *
 *   「"测一测"的功能怎么不见了？……还是要放在原来的位置。点开里面我想要的界面，是图 2 这种我们优化过的 UI 界面，
 *     不是原来这种条状的。」「平时在家还是这些文字内容，是不是用户可以自己去编辑和定义？不然的话，
 *     是不是每个人的主页展示的内容都是一样的？……太过于官方，不是很个性化了。」
 *   ① 主页名字下面「· 测一测 ›」：测过、在出图那页点过「像」也一直在（以前只给还没测过的）
 *   ③ 「怎么跟 TA 相处」：主人在照护卡里点过的「小习惯 / 怕什么 / 怎么安抚」顶在前面，小作文只补空位，最多 4 条
 *      🔒 只主人自己的性格页有；朋友看别人家那只，本机草稿一个字都不读
 *   ④ 性格换过以后：别的型自带的小标签 / 那句话，按现在这一型显示（主人自己挑的、写的一个字不动）；重测时也跟着换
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
const read = (rel) => readFileSync(MP + rel, 'utf8');
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 跑一个小程序 CJS 文件（根 package.json 是 ESM，直接 require 拿不到导出，见 PROJECT_STATUS「Node 当 ESM 读不到小程序 CJS」）
function run(rel, { globals = {}, requireMap = {} } = {}) {
  const box = Object.assign({ module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, RegExp,
    encodeURIComponent, decodeURIComponent, isNaN, setTimeout: () => 0, clearTimeout: () => {} }, globals);
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (key) return requireMap[key];
    throw new Error('测试没给这个依赖：' + p + '（' + rel + '）');
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return box.module.exports;
}
const personas = run('/utils/personas.js');
const fieldChips = run('/utils/field-chips.js', { requireMap: { 'breed-list.js': run('/utils/breed-list.js') } });
const along = run('/utils/persona-along.js', { requireMap: { '/personas': personas, '/field-chips': fieldChips } });
const P = (t) => personas.getPersona(t);

console.log('── ④ 别的型自带的小标签 / 那句话，按现在这一型显示 ──');
{
  const { freshTags, freshQuote, personaOfTags } = personas;
  check('72号那种：ENFP 底下挂着 ISTP 的「独立 高冷 口是心非」→ 换成 ENFP 的', same(freshTags('ENFP', ['独立', '高冷', '口是心非']), P('ENFP').tags));
  check('  顺序打乱也认得出是 ISTP 那组', same(freshTags('ENFP', ['口是心非', '独立', '高冷']), P('ENFP').tags));
  check('  带代号的串「ENFP · 社交小太阳」不认（只吃代号），原样', same(freshTags('ENFP · 社交小太阳', ['独立', '高冷', '口是心非']), ['独立', '高冷', '口是心非']));
  check('本来就是这一型的那组 → 原样', same(freshTags('ENFP', P('ENFP').tags), P('ENFP').tags));
  check('主人自己挑过（少一个 / 多一个 / 自己写的）→ 一个字不动',
    same(freshTags('ENFP', ['独立', '高冷']), ['独立', '高冷']) && same(freshTags('ENFP', ['独立', '高冷', '口是心非', '爱吃']), ['独立', '高冷', '口是心非', '爱吃'])
    && same(freshTags('ENFP', ['爱晒太阳']), ['爱晒太阳']));
  check('空的 → 还是空的（没标签的主页不凭空多出一排）', same(freshTags('ENFP', []), []) && same(freshTags('ENFP', null), []));
  check('不在 8 型里的性格 → 原样', same(freshTags('XXXX', ['独立', '高冷', '口是心非']), ['独立', '高冷', '口是心非']));
  check('personaOfTags 认得出是哪一型', (personaOfTags(['独立', '高冷', '口是心非']) || {}).type === 'ISTP' && personaOfTags(['独立']) === null);

  const istp = P('ISTP').quote;
  check('那句话是 ISTP 自带的 → 换成 ENFP 自带的那句', freshQuote('ENFP', istp) === P('ENFP').quote);
  check('  存的时候被截短了（按开头认）→ 也换', freshQuote('ENFP', istp.slice(0, 20)) === P('ENFP').quote);
  check('  主人自己写的 → 一个字不动', freshQuote('ENFP', '晒太阳，是我今天的大事') === '晒太阳，是我今天的大事');
  check('  就是这一型自带的 → 原样', freshQuote('ENFP', P('ENFP').quote) === P('ENFP').quote);
  check('  太短（不到 8 个字）不认，怕误伤主人写的短句', freshQuote('ENFP', istp.slice(0, 5)) === istp.slice(0, 5));
  check('  空的 → 空的', freshQuote('ENFP', '') === '' && freshQuote('ENFP', null) === '');

  const pJs = read('/pages/pet/pet-page.js');
  const vJs = read('/pages/visitor/visitor.js');
  check('主页三处（小标签 / 那句话 / 拼出来的一句）都过 fresh*',
    /out\.stageTags = personas\.freshTags\(persona && persona\.type, pet\.tags\)/.test(pJs)
    && /const decl = personas\.freshQuote\(persona && persona\.type, p\.declaration\);/.test(pJs)
    && /let tags = personas\.freshTags\(persona && persona\.type, p\.tags\);/.test(pJs));
  check('朋友主页（主人预览 / 公开接口两条路）的小标签和那句话也过同一个判据',
    /freshTags\(persona\.type, mp\.tags\)/.test(vJs) && /heroTags: freshTags\(personaCodeOf\(p\.type\)/.test(vJs) && /quote: freshQuote\(personaCodeOf\(p\.type\), p\.quote\)/.test(vJs));

  // 重测：现在的标签是【任何一型】自带的那组 → 当「系统填的」传给后端，测完就换
  let cfg = null;
  const store = { getMyPet: () => ({ id: 'p-9', tags: ['独立', '高冷', '口是心非'], persona: { type: 'ENFP' } }) };
  run('/pages/quiz/quiz.js', { globals: { Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), wx: {} },
    requireMap: { 'utils/personas': personas, 'utils/store': store, 'utils/track': { track() {} }, 'utils/request': { request: () => Promise.resolve({}) }, 'utils/single-page': { blockIfSinglePage: () => false } } });
  const prev = cfg._prevDefaultTags.call(cfg);
  check('重测：本机是 ENFP、标签却是 ISTP 那组 → prevDefaultTags 传 ISTP 那组（后端据此当「没动过」→ 换成新的）', same(prev, P('ISTP').tags), JSON.stringify(prev));
  const store2 = { getMyPet: () => ({ id: 'p-9', tags: ['爱晒太阳', '独立'], persona: { type: 'ENFP' } }) };
  run('/pages/quiz/quiz.js', { globals: { Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), wx: {} },
    requireMap: { 'utils/personas': personas, 'utils/store': store2, 'utils/track': { track() {} }, 'utils/request': { request: () => Promise.resolve({}) }, 'utils/single-page': { blockIfSinglePage: () => false } } });
  check('  主人自己挑的 → 还是传上一型的（后端比对不上＝他挑的＝不动，老规矩不变）', same(cfg._prevDefaultTags.call(cfg), P('ENFP').tags));
}

console.log('\n── ① 主页「测一测」回原位 ──');
{
  const px = noComments(read('/pages/pet/pet.wxml'));
  check('「· 测一测 ›」测过也在：条件只看有性格、不是官方试玩房', /<text wx:if="\{\{personaType && !isDemo\}\}" class="hc-quiz" catchtap="onOpenPersona">· 测一测 ›<\/text>/.test(px));
  check('  不再只给「还没测过」的（personaIsGuess 不再挡这一颗）', !/personaIsGuess && personaType/.test(px));
  check('  位置没挪：还在性格名后面、同一行', /hc-sub-per" catchtap="onOpenPersona">\{\{personaName\}\}<\/text>\s*<text wx:if="\{\{personaType && !isDemo\}\}" class="hc-quiz"/.test(px));
}

console.log('\n── ③ 性格卡「怎么跟 TA 相处」：照护卡还是三段小作文（2026-09-23 起主人性格页 / 朋友那边是五行，测在 test-persona-along-0923）──');
{
  let def = null;
  run('/components/persona-card/persona-card.js', { globals: { Component: (d) => { def = d; } }, requireMap: { 'utils/personas': personas, 'utils/persona-along': { buildRows: () => [{ key: 'x' }] } } });
  const obs = def.observers['type, tags, along, mode, rows'];
  const rowsOf = (mode) => { const box = { setData(o) { Object.assign(this, o); } }; obs.call(box, 'ENFP', [], true, mode, null); return box.alongRows || []; };
  check('不给 mode（照护卡）→ 还是三段小作文（初次见面 / 在家 / 情绪），和以前一样', same(rowsOf('').map((r) => r.label), ['初次见面', '在家', '情绪']));
  check('给 mode（主人 / 朋友）→ 交给 utils/persona-along 摆五行', same(rowsOf('owner'), [{ key: 'x' }]) && same(rowsOf('friend'), [{ key: 'x' }]));
  const cx = noComments(read('/pages/care/care.wxml'));
  check('照护卡不传 mode / rows（照顾那栏已有主人点的三组，这里不重复）', !/mode=|rows=/.test((cx.match(/<persona-card[^>]*>/) || [''])[0]));
}

console.log('\n── ② 性格页＝朋友主页那张性格卡 ──');
{
  const wxml = noComments(read('/pages/persona/persona.wxml'));
  const json = JSON.parse(read('/pages/persona/persona.json'));
  check('用的是 persona-card 组件（和朋友主页同一个）；主人态可改、访客态只看', /<persona-card wx:if="\{\{personaCode\}\}" type="\{\{personaCode\}\}" tags="\{\{tags\}\}" along="\{\{alongReady\}\}" mode="\{\{isViewer \? 'friend' : 'owner'\}\}" rows="\{\{rows\}\}" bind:edit="onEditRow" \/>/.test(wxml)
    && json.usingComponents['persona-card'] === '/components/persona-card/persona-card');
  check('四条长条、四段小作文拿掉了', !/pr-axis|axes|essays|pr-essay/.test(wxml));
  check('「看看朋友看到的样子」只给主人', /<view wx:if="\{\{!isViewer && personaCode && alongReady\}\}" class="pr-own" bindtap="onPreviewFriend">/.test(wxml));
  check('wxml 绑的方法 js 里都有', (() => {
    const js = read('/pages/persona/persona.js');
    const names = [...wxml.matchAll(/bind(?:tap)="(\w+)"/g)].map((m) => m[1]);
    return names.length > 0 && names.every((n) => new RegExp('\\n  ' + n + '\\(').test(js));
  })());

  const makeWx = () => {
    const log = { navigateTo: [] };
    return { log, wx: { getStorageSync: () => '', getStorageInfoSync: () => ({ keys: [] }), getWindowInfo: () => ({ statusBarHeight: 47 }),
      showShareMenu() {}, showToast() {}, navigateTo: (o) => log.navigateTo.push(o.url) } };
  };
  const loadPage = (store, api, wx, extra = {}) => {
    let cfg = null;
    run('/pages/persona/persona.js', { globals: Object.assign({ Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), wx }, extra),
      requireMap: { 'utils/store': store, 'utils/api': api, 'utils/personas': personas, 'utils/persona-along': along, 'utils/track': { track() {} }, 'utils/home-nav': { backOrHome() {} }, 'utils/tab-nav': { goTab() {} } } }); // 10-20 去商店走 tab-nav
    const page = Object.assign({}, cfg);
    page.data = JSON.parse(JSON.stringify(cfg.data));
    page.setData = function (o) { Object.assign(this.data, o); };
    return page;
  };
  const MINE = { id: 'p-9', name: '72号', avatar: 'https://cdn.example.com/a.png', tags: ['独立', '高冷', '口是心非'] };
  const SEL = { habit: ['进出门别让 TA 冲出去', '认人慢热'], fears: ['吹风机', '剪指甲'], comfort: ['抱抱', '陪玩具'] };
  const store = { getMyPet: () => MINE, getActivePetId: () => 'p-9', getBoarding: (id) => (id === 'p-9' ? { sel: SEL } : {}) };
  const noMe = { getMe: () => Promise.resolve(null) };

  const a = makeWx();
  const owner = loadPage(store, noMe, a.wx);
  owner.onLoad({ pt: 'ENFP', guess: '0' });
  check('主人态：顶栏是自己这只的名字和头像', owner.data.petName === '72号' && owner.data.petAvatar === MINE.avatar);
  check('  性格代号给组件（ENFP）', owner.data.personaCode === 'ENFP');
  check('  小标签和主页那排一字不差（ISTP 那组按 ENFP 显示）', same(owner.data.tags, P('ENFP').tags), JSON.stringify(owner.data.tags));
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  check('  照护卡草稿里点过的小习惯 / 怕什么摆出来（服务端拿不到也用草稿兜底）', owner.data.alongReady && owner.data.rows.texts.fears === '吹风机、剪指甲' && owner.data.rows.texts.habit === '进出门别让 TA 冲出去、认人慢热');
  owner.onPreviewFriend();
  check('  点「看看朋友看到的样子」→ 朋友扫码打开的那一页（带着是哪只）', a.log.navigateTo[0] === '/pages/visitor/visitor?petId=p-9&from=preview', a.log.navigateTo[0]);

  const b = makeWx();
  const friend = loadPage(Object.assign({}, store, { getMyPet: () => ({ id: 'f-1', name: '豆豆', tags: [] }), getActivePetId: () => 'f-1', getBoarding: () => ({ sel: SEL }) }), noMe, b.wx);
  friend.onLoad({ pt: 'ENFP', viewer: '1', name: '72号', pid: 'p-9' });
  check('🔒 朋友看别人家那只：本机草稿一个字都不读（rows 只从公开接口来）', friend.data.isViewer && (friend.data.rows === null || !friend.data.rows.texts.fears));
  check('  顶栏是卡上那只的名字（不是他自己的豆豆）', friend.data.petName === '72号');

  // 换了手机、本机没草稿：服务端那张照护卡读回来
  const c = makeWx();
  const me = { getMe: () => Promise.resolve({ pets: [{ id: 'p-9', profile: { boarding: { cautions: '怕：打雷、鞭炮；安抚：轻声说话', habit: '固定睡某处' } } }] }) };
  const fresh = loadPage(Object.assign({}, store, { getBoarding: () => ({}) }), me, c.wx);
  fresh.onLoad({ pt: 'ENFP' });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  check('本机没草稿 → 服务端照护卡拆回小习惯 / 怕什么（「安抚」那段不上这一页）',
    fresh.data.alongReady && fresh.data.rows.texts.fears === '打雷、鞭炮' && fresh.data.rows.texts.habit === '固定睡某处', JSON.stringify(fresh.data.rows));

  // 从主页点进来、本机没草稿：主页手里那份服务端资料（_serverProfile）当场就用——不先摆默认句再跳
  const e = makeWx();
  const home = { route: 'pages/pet/pet', data: { pet: { id: 'p-9' } }, _serverProfile: { boarding: { cautions: '怕：打雷；安抚：抱抱', habit: '认人慢热' } } };
  const fromHome = loadPage(Object.assign({}, store, { getBoarding: () => ({}) }), { getMe: () => new Promise(() => {}) }, e.wx, { getCurrentPages: () => [home, {}] });
  fromHome.onLoad({ pt: 'ENFP' });
  check('从主页进来、本机没草稿：不等服务端，当场用主页那份',
    fromHome.data.alongReady && fromHome.data.rows.texts.fears === '打雷' && fromHome.data.rows.texts.habit === '认人慢热', JSON.stringify(fromHome.data.rows));
  const f = makeWx();
  const other = loadPage(Object.assign({}, store, { getBoarding: () => ({}) }), { getMe: () => new Promise(() => {}) }, f.wx,
    { getCurrentPages: () => [{ route: 'pages/pet/pet', data: { pet: { id: 'p-OTHER' } }, _serverProfile: home._serverProfile }, {}] });
  other.onLoad({ pt: 'ENFP' });
  check('  主页那一页是另一只宝贝 → 不拿（绝不张冠李戴），也先不摆（等服务端，防闪）', other.data.rows === null && other.data.alongReady === false);

  const d = makeWx();
  const plain = loadPage(store, noMe, d.wx);
  plain.onLoad({ pt: 'ABCD' });
  check('不在 8 型里的性格：组件不出（personaCode 空），也不摆「看看朋友看到的样子」', plain.data.personaCode === '');
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
