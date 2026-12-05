/**
 *
 * 跑法：node scripts/test-persona-along-0923.mjs
 *
 *          「老内容也直接公开」「后期用户想要关闭一些可以显示的内容的话在哪里设置？整套机制需要完整闭环，不能有些环节体验上有漏洞」
 *   ① 五行：初次见面 / 小习惯 / 怕什么 / 最爱 / 招牌动作；每一型每一行都有默认说法（新用户一个字不写也是完整一段）
 *   ② 主人写过的深色、没写过的浅色 +「改成 TA 自己的」、关掉的有小锁；朋友那边只摆没关的
 *   ③ 默认都给朋友看（老内容也一样）；关掉的行后台连字都不出（不靠前端藏）；照护卡的电话 / 千万别喂一个字都不出（安抚 09-29 起公开）
 *   ④ 存：先现拿服务端那份再只改这一行；照护卡那两行改的是照护卡同一份（安抚那段不丢）；老后台存不住要说实话
 *   ⑤ 闭环：性格页每行 + 照护卡那两组同一个开关；「看看朋友看到的样子」；分享出去的性格页也按开关
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { cleanAlong, fearsOf, publicAlong, ALONG_KEYS } from '../lib/pet-along.js';
import { cleanProfile } from '../lib/pet-profile.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const read = (rel) => readFileSync(MP + rel, 'utf8');
const readRoot = (rel) => readFileSync(ROOT + rel, 'utf8');
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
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
const TYPES = personas.PERSONAS.map((p) => p.type);
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

console.log('── ③ 后台：朋友能拿到什么 ──');
{
  check('cleanAlong 只收两段字 + 五个布尔开关，别的键丢掉',
    same(cleanAlong({ meet: ' 先闻闻手 ', love: '追球', hack: 'x', share: { fears: false, meet: 'no', evil: false, love: true } }),
      { meet: '先闻闻手', love: '追球', share: { fears: false, love: true } }));
  check('  字最长 60', cleanAlong({ meet: 'a'.repeat(99) }).meet.length === 60);
  check('  不是对象 → null（cleanProfile 就不写这个键）', cleanAlong(null) === null && cleanAlong([1]) === null && cleanAlong('x') === null);
  check('cleanProfile 认 along（进白名单了，不然会被静默丢掉）', same(cleanProfile({ along: { meet: 'x' } }).along, { meet: 'x', love: '', share: {} }));

  check('fearsOf：「怕：A、B；安抚：C」→ A、B', fearsOf('怕：打雷、鞭炮；安抚：抱抱') === '打雷、鞭炮');
  check('  只有安抚 → 「怕什么」是空（安抚 2026-09-29 起单独一行 comfort，见 test-along-comfort-toilet）', fearsOf('安抚：抱抱') === '');
  check('  老卡整段没前缀 → 整段当怕什么', fearsOf('怕吹风机') === '怕吹风机' && fearsOf('') === '');

  const pet = {
    signatureMove: '歪头杀',
    profile: {
      along: { meet: '先闻闻你的手', love: '追球、鸡肉干' },
      boarding: { habit: '认人慢热', cautions: '怕：吹风机；安抚：轻声说话', feeding: '早晚各一顿', forbidden: '巧克力', note: '钥匙在门垫下',
        owner: { phone: '13800000000', wechat: 'wx_abc' }, recap: '最近胃口不太好' },
      health: { allergies: '牛肉' }, lost: { phone: '13900000000' },
    },
  };
  const all = publicAlong(pet);
  check('默认都给看：填过的都在（老内容也一样，项目负责人 定）；没填的厕所遛弯不出', same(Object.keys(all.rows), ALONG_KEYS.filter((k) => k !== 'toilet')) && same(all.hidden, []));
  check('  安抚那段 2026-09-29 起公开（她：「帮忙照看的人真正需要的就是这两条」）', all.rows.comfort === '轻声说话');
  check('  字就是主人的：怕什么只有「吹风机」、招牌动作＝主页那一格', all.rows.fears === '吹风机' && all.rows.signature === '歪头杀' && all.rows.habit === '认人慢热');
  const blob = JSON.stringify(all);
  check('🔒 照护卡别的格一个字都不出（电话 / 微信 / 千万别喂 / 叮嘱 / 近况 / 过敏 / 怎么喂）',
    !/13800000000|13900000000|wx_abc|巧克力|钥匙|胃口|牛肉|早晚/.test(blob), blob);
  const off = publicAlong({ ...pet, profile: { ...pet.profile, along: { ...pet.profile.along, share: { fears: false, meet: false } } } });
  check('关掉「怕什么」「初次见面」→ 这两行连字都不出后台，hidden 里写着', !off.rows.fears && !off.rows.meet && same(off.hidden, ['meet', 'fears']) && !/吹风机|闻闻/.test(JSON.stringify(off)));
  check('  开关存 true 和不存一样（都给看）', !!publicAlong({ ...pet, profile: { ...pet.profile, along: { share: { habit: true } } } }).rows.habit);
  check('什么都没写 → rows 空、hidden 空（朋友那边全用性格默认句）', same(publicAlong({ profile: {} }), { rows: {}, hidden: [] }) && same(publicAlong(null), { rows: {}, hidden: [] }));

  const pub = readRoot('/api/pet/public.js');
  check('公开接口只经 publicAlong 给这一块', /along: publicAlong\(pet\),/.test(pub) && !/profile\.along/.test(pub.replace(/\/\/.*$/gm, '')));
  const patch = readRoot('/api/pets/[petId].js');
  const create = readRoot('/api/pets/index.js');
  check('主人写的两段字存之前过内容检查（PATCH / 建宠都检）',
    /\.\.\.\(profile && profile\.along \? \[profile\.along\.meet, profile\.along\.love\] : \[\]\)/.test(patch)
    && /\.\.\.\(profile\.along \? \[profile\.along\.meet, profile\.along\.love\] : \[\]\)/.test(create));
}

console.log('\n── ① 五行 + 默认说法 ──');
{
  check('七行、顺序对', same(along.ROWS.map((r) => r.label), ['初次见面', '小习惯', '厕所 / 遛弯', '怕什么', '怎么安抚', '最爱', '招牌动作']));
  const missing = [];
  TYPES.forEach((t) => along.ROWS.filter((r) => !r.noDefault).forEach((r) => { if (!along.defaultText(t, r.key)) missing.push(t + '.' + r.key); }));
  check('8 型 × 原来那 5 行都有默认说法（一个字不写也是完整一段）', !missing.length, missing.join(','));
  check('  新加的两行没有默认说法（她：「没填就不显示」）', along.ROWS.filter((r) => r.noDefault).map((r) => r.key).join() === 'toilet,comfort');
  check('初次见面 / 小习惯沿用性格报告那两段小作文', along.defaultText('ENFP', 'meet') === personas.getEssays('ENFP').find((e) => e.key === 'meet').text
    && along.defaultText('ENFP', 'habit') === personas.getEssays('ENFP').find((e) => e.key === 'home').text);
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const src = read('/utils/persona-along.js').replace(/\/\/.*$/gm, '') + noComments(read('/pages/persona/persona.wxml')) + noComments(read('/components/persona-card/persona-card.wxml'));
  check('0 emoji', !emoji.test(src));
  check('禁用词一个都没有', !/数字分身|数字孪生|数字生命|数字永生|AI 猜|仅供参考/.test(src));
}

console.log('\n── ② 怎么摆 ──');
{
  const src = { texts: { meet: '先闻闻你的手', fears: '陌生人、吹风机' }, hidden: ['fears'] };
  const own = along.buildRows('ENFP', src, 'owner');
  const byKey = (k) => own.find((r) => r.key === k);
  check('主人态：七行都摆（没填的两行写着「还没填」）', own.length === 7);
  check('  写过的 own=true，没写过的用性格默认句 own=false', byKey('meet').own && byKey('meet').text === '先闻闻你的手' && !byKey('love').own && byKey('love').text === along.defaultText('ENFP', 'love'));
  check('  关掉的那行还摆着、带 off（小锁）', byKey('fears').off === true && byKey('fears').text === '陌生人、吹风机');
  const fr = along.buildRows('ENFP', { texts: { meet: '先闻闻你的手' }, hidden: ['fears'] }, 'friend');
  check('朋友那边：关掉的那行整行不摆（连默认句都不出）', fr.length === 4 && !fr.some((r) => r.key === 'fears'));
  check('  没 rows（老后台 / 拿不到）→ 五行全是默认句', along.buildRows('ENFP', null, 'friend').length === 5);

  let def = null;
  run('/components/persona-card/persona-card.js', { globals: { Component: (d) => { def = d; } }, requireMap: { 'utils/personas': personas, 'utils/persona-along': along } });
  const box = { data: {}, setData(o) { Object.assign(this.data, o); }, triggerEvent(n, d) { this.ev = [n, d]; } };
  def.observers['type, tags, along, mode, rows'].call(box, 'ENFP', [], true, 'owner', src);
  box.data.owner && def.methods.onRowTap.call(box, { currentTarget: { dataset: { key: 'love' } } });
  check('组件主人态：点一行发 edit（带是哪一行）', same(box.ev, ['edit', { key: 'love' }]));
  const box2 = { data: {}, setData(o) { Object.assign(this.data, o); }, triggerEvent(n, d) { this.ev = [n, d]; } };
  def.observers['type, tags, along, mode, rows'].call(box2, 'ENFP', [], true, 'friend', src);
  def.methods.onRowTap.call(box2, { currentTarget: { dataset: { key: 'love' } } });
  check('  朋友那边点了没反应', !box2.ev && box2.data.owner === false);
  const cw = noComments(read('/components/persona-card/persona-card.wxml'));
  check('  「改成 TA 自己的 / 填一下」「小锁」「›」只在主人态出', /wx:if="\{\{owner && !item\.own\}\}" class="pca-go">\{\{item\.cta \|\| '改成 TA 自己的 ›'\}\}/.test(cw)
    && /wx:if="\{\{owner && item\.off\}\}" class="pca-lock"/.test(cw) && /wx:if="\{\{owner && item\.own\}\}" class="pca-ch"/.test(cw));
}

console.log('\n── 点选项 ──');
{
  const cat = along.chipsFor('meet', 'ENFP', 'cat');
  const dog = along.chipsFor('meet', 'ENFP', 'dog');
  const rab = along.chipsFor('love', 'INFJ', 'rabbit');
  check('猫不出狗的（摇尾巴），狗不出猫的（竖着尾巴）', cat.indexOf('摇着尾巴扑过来') < 0 && dog.indexOf('竖着尾巴过来蹭你') < 0);
  check('  兔子不出猫狗的（追球 / 逗猫棒），有自己那几个', rab.indexOf('追球') < 0 && rab.indexOf('逗猫棒') < 0 && rab.indexOf('安静的小窝') >= 0);
  check('  这一型最像的排前面（ENFP 狗：绕着你转圈 / 摇尾巴在最前）', dog.slice(0, 3).indexOf('绕着你转圈') >= 0 && dog.slice(0, 3).indexOf('摇着尾巴扑过来') >= 0);
  check('  小习惯 / 怕什么＝照护卡同一张词表（按物种）', same(along.chipsFor('fears', 'ENFP', 'dog'), fieldChips.careGroupsFor('dog').find((g) => g.key === 'fears').presets));
  check('  招牌动作的点选项都不超过 20 个字（它也是主页「教把戏」那颗 chip 的名字）', along.chipsFor('signature', 'ENFP', 'dog').every((t) => t.length <= 20));
}

console.log('\n── ④ 存 ──');
{
  const mkApi = (pet, reply) => {
    const log = [];
    return { log, api: {
      getMe: () => Promise.resolve({ pets: [pet] }),
      updatePet: (id, payload) => { log.push([id, JSON.parse(JSON.stringify(payload))]); return reply ? reply(payload) : Promise.resolve({ pet: { ...pet, profile: { ...pet.profile, ...payload.profile } } }); },
    } };
  };
  const PET = { id: 'p-9', signatureMove: '歪头杀', profile: {
    along: { meet: '先闻闻手', love: '', share: { habit: false } },
    boarding: { habit: '认人慢热', cautions: '怕：吹风机；安抚：轻声说话', owner: { phone: '138' }, recap: '近况', recapOff: false } } };

  let a = mkApi(PET);
  const saved = await along.saveRow(a.api, 'p-9', { key: 'love', text: '追球、鸡肉干' });
  const pl = a.log[0][1];
  check('改「最爱」：送完整的 along（两段字 + 原来的开关不丢）', same(pl.profile.along, { meet: '先闻闻手', love: '追球、鸡肉干', share: { habit: false } }));
  check('  照护卡、招牌动作一个都不碰', !pl.profile.boarding && pl.signatureMove === undefined && !!saved.profile.along);

  a = mkApi(PET);
  await along.saveRow(a.api, 'p-9', { key: 'fears', text: '陌生人、吹风机' });
  const b = a.log[0][1].profile.boarding;
  check('改「怕什么」：改的是照护卡那一份，「安抚」那段原样留着', b.cautions === '怕：陌生人、吹风机；安抚：轻声说话');
  check('  照护卡别的格（电话 / 近况 / 带不带近况 / 小习惯）原样带回去，不被冲掉', b.owner.phone === '138' && b.recap === '近况' && b.recapOff === false && b.habit === '认人慢热');

  a = mkApi(PET);
  await along.saveRow(a.api, 'p-9', { key: 'fears', text: '' });
  check('  「用回性格里的说法」＝清空怕什么，安抚还在', a.log[0][1].profile.boarding.cautions === '安抚：轻声说话');

  a = mkApi(PET);
  await along.saveRow(a.api, 'p-9', { key: 'habit', share: true });
  check('只拨开关：只送 along，照护卡不送（字没变不白写一次）', a.log[0][1].profile.along.share.habit === true && !a.log[0][1].profile.boarding);

  a = mkApi(PET);
  await along.saveRow(a.api, 'p-9', { key: 'signature', text: '原地转圈圈' });
  check('改「招牌动作」：写的是主页那一格（signatureMove）', a.log[0][1].signatureMove === '原地转圈圈');
  a = mkApi(PET);
  await along.saveRow(a.api, 'p-9', { key: 'signature', text: '歪头杀', share: false });
  check('  字没变就不送 signatureMove（只改开关）', a.log[0][1].signatureMove === undefined && a.log[0][1].profile.along.share.signature === false);

  const kindOf = async (reply) => { try { await along.saveRow(mkApi(PET, reply).api, 'p-9', { key: 'meet', text: 'x' }); return 'ok'; } catch (e) { return e.kind; } };
  check('老后台（回来的 profile 里没有 along＝没存上）→ 不许说改好了', await kindOf(() => Promise.resolve({ pet: { ...PET, profile: { boarding: {} } } })) === 'old');
  check('这句话过不了内容检查 → blocked（请换个说法）', await kindOf(() => Promise.reject({ status: 422, data: { code: 'content_blocked' } })) === 'blocked');
  check('  检测服务自己不通（failClosed）不算 blocked', await kindOf(() => Promise.reject({ status: 422, data: { code: 'content_blocked', failClosed: true } })) === 'net');
  check('  网络错 → net', await kindOf(() => Promise.reject({ errMsg: 'timeout' })) === 'net');
  check('三种失败都有一句人话', ['blocked', 'old', 'net'].every((k) => along.failText({ kind: k }).length > 4));
}

console.log('\n── ⑤ 页面：性格页半屏 / 访客 / 照护卡开关 / 朋友主页 ──');
{
  const makeWx = () => {
    const log = { navigateTo: [], toast: [], storage: {} };
    return { log, wx: { getStorageSync: (k) => log.storage[k] || '', setStorageSync: (k, v) => { log.storage[k] = v; }, getStorageInfoSync: () => ({ keys: [] }),
      getWindowInfo: () => ({ statusBarHeight: 47 }), showShareMenu() {}, showToast: (o) => log.toast.push(o.title), navigateTo: (o) => log.navigateTo.push(o) } };
  };
  const loadPage = (store, api, wx) => {
    let cfg = null;
    run('/pages/persona/persona.js', { globals: { Page: (c) => { cfg = c; }, getApp: () => ({ globalData: {} }), wx, getCurrentPages: () => [{}] },
      requireMap: { 'utils/store': store, 'utils/api': api, 'utils/personas': personas, 'utils/persona-along': along, 'utils/track': { track() {} }, 'utils/home-nav': { backOrHome() {} }, 'utils/tab-nav': { goTab() {} } } }); // 10-20 去商店走 tab-nav
    const page = Object.assign({}, cfg);
    page.data = JSON.parse(JSON.stringify(cfg.data));
    page.setData = function (o) {
      Object.keys(o).forEach((k) => {
        if (k.indexOf('.') < 0) { this.data[k] = o[k]; return; }
        const [a, b] = k.split('.'); this.data[a] = Object.assign({}, this.data[a], { [b]: o[k] });
      });
    };
    return page;
  };
  const SERVER = { id: 'p-9', species: 'dog', signatureMove: '', profile: { along: { meet: '先闻闻你的手', share: { fears: false } }, boarding: { cautions: '怕：陌生人' } } };
  const store = { getMyPet: () => ({ id: 'p-9', name: '图图', species: 'dog' }), getActivePetId: () => 'p-9', getBoarding: () => ({}), setBoarding() {}, setMyPet() {} };
  let sent = null;
  const api = { getMe: () => Promise.resolve({ pets: [SERVER] }),
    updatePet: (id, payload) => { sent = payload; return Promise.resolve({ pet: { ...SERVER, profile: { ...SERVER.profile, ...payload.profile } } }); } };
  const w = makeWx();
  const pg = loadPage(store, api, w.wx);
  pg.onLoad({ pt: 'ENFP' });
  check('只有照护卡草稿也没有、缓存也没有 → 先不摆（等服务端，防闪）', pg.data.alongReady === false);
  await tick();
  check('服务端回来 → 摆出来，关掉的行记在 hidden', pg.data.alongReady && pg.data.rows.texts.meet === '先闻闻你的手' && same(pg.data.rows.hidden, ['fears']));
  check('  存一份缓存，下次进来先摆它', !!w.log.storage['mm_along_p-9']);

  pg.onEditRow({ detail: { key: 'love' } });
  const sh = pg.data.sheet;
  check('点「最爱」→ 半屏：狗 + ENFP 的点选项、开关默认开、没写过就没有「用回性格里的说法」',
    pg.data.sheetShow && sh.title === 'TA 最爱什么' && sh.chips[0].t === '和人待在一起' && sh.share === true && sh.hasOwn === false && !sh.chips.some((c) => c.t === '逗猫棒'));
  check('  没选的时候预览＝性格默认那句', sh.preview === along.defaultText('ENFP', 'love'));
  const iBall = sh.chips.findIndex((c) => c.t === '追球');
  pg.onSheetChip({ currentTarget: { dataset: { i: iBall } } });
  pg.onSheetChip({ currentTarget: { dataset: { i: sh.chips.findIndex((c) => c.t === '鸡肉干') } } });
  check('  点两个 → 预览变成主人选的', pg.data.sheet.preview === '追球、鸡肉干');
  pg.onSheetShare();
  check('  拨掉开关 → 「朋友看不到这一行」', pg.data.sheet.share === false);
  pg.onSheetShare();
  pg.onSheetSave();
  await tick();
  check('就是这样 → 存上 along.love，开关没动就不写 share.love', sent && sent.profile.along.love === '追球、鸡肉干' && sent.profile.along.share.love === undefined && same(sent.profile.along.share, { fears: false }));
  check('  存上了才关半屏、说「改好啦」，行里立刻是新的', !pg.data.sheetShow && w.log.toast.indexOf('改好啦') >= 0 && pg.data.rows.texts.love === '追球、鸡肉干');

  pg.onEditRow({ detail: { key: 'signature' } });
  const s2 = pg.data.sheet;
  pg.onSheetChip({ currentTarget: { dataset: { i: 0 } } });
  pg.onSheetChip({ currentTarget: { dataset: { i: 1 } } });
  check('招牌动作只能挑一个', pg.data.sheet.chips.filter((c) => c.on).length === 1 && s2.multi === false);
  pg.onSheetWrite();
  const nav = w.log.navigateTo[w.log.navigateTo.length - 1];
  check('「自己写一个」→ 写字页（本页零输入框）', nav.url === '/pages/post-text/post-text');
  nav.events.done({ text: '听到开罐头就跳起来' });
  check('  写回来当成一颗选上的 chip（单选时别的取消）', pg.data.sheet.chips.filter((c) => c.on).map((c) => c.t).join() === '听到开罐头就跳起来');
  pg.onSheetClose();

  const pw = noComments(read('/pages/persona/persona.wxml'));
  check('性格页一个原生输入框都没有（iOS 18.4+ 整页点不动那个坑）', !/<input|<textarea/.test(pw));
  check('半屏：一个主按钮 + 开关 + 「照护卡上会跟着一起变」只在照护卡那两行出',
    (pw.match(/class="as-save/g) || []).length === 1 && /bindtap="onSheetShare"/.test(pw) && /wx:if="\{\{sheet\.care\}\}" class="as-note">照护卡上会跟着一起变/.test(pw));

  // 访客（朋友从分享卡片点进性格页）：只用公开接口那份
  const vw = makeWx();
  let asked = '';
  const vpg = loadPage({ getMyPet: () => ({ id: 'f-1' }), getActivePetId: () => 'f-1', getBoarding: () => ({ sel: { fears: ['打雷'] } }) },
    { getPublicPet: (pid) => { asked = pid; return Promise.resolve({ along: { rows: { love: '追球' }, hidden: ['fears'] } }); }, getMe: () => Promise.reject(new Error('不该问')) }, vw.wx);
  vpg.onLoad({ pt: 'ENFP', viewer: '1', pid: 'p-9', name: '图图' });
  await tick();
  check('分享出去的性格页：问的是卡上那只的公开资料，按主人的开关摆', asked === 'p-9' && vpg.data.rows.texts.love === '追球' && same(vpg.data.rows.hidden, ['fears']) && !vpg.data.rows.texts.fears);
  vpg.onEditRow({ detail: { key: 'love' } });
  check('  朋友点不开半屏', !vpg.data.sheetShow);

  // 朋友主页
  const vj = read('/pages/visitor/visitor.js');
  const vx = noComments(read('/pages/visitor/visitor.wxml'));
  check('朋友主页：公开接口给了 along 才用五行（老后台照旧三段小作文）',
    /alongMode: p\.along \? 'friend' : ''/.test(vj) && /mode="\{\{alongMode\}\}" rows="\{\{alongRows\}\}"/.test(vx));

  // 照护卡编辑页的开关
  const bj = read('/pkg-shop/boarding/boarding.js');
  const bx = noComments(read('/pkg-shop/boarding/boarding.wxml'));
  check('照护卡编辑页：怕什么 / 作息 · 习惯旁边写明「朋友来 TA 的主页也能看到」+ 同一个开关',
    /item\.key === 'fears' \|\| item\.key === 'habit'/.test(bx) && /朋友来 TA 的主页也能看到/.test(bx) && /bindchange="onToggleAlongShare"/.test(bx)
    && /alongUtil\.saveRow\(api, pid, \{ key: key, share: on \}\)/.test(bj));
  check('  开关只认 getMe 回来的那只（本地缓存的 pet 可能旧）', /this\._considerRemoteCard\(pet\);[^\n]*\n\s*this\._applyAlongShare\(pet\);/.test(bj));
}

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
