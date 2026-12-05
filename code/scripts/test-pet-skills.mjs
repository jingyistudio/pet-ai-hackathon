/**
 * 宠物「会的本领」—— 吃真文件的单测（后台 lib/pet-skills.js + lib/pet-profile.js，小程序 utils/pet-skills.js 用 vm 跑）
 *
 * 跑法：node scripts/test-pet-skills.mjs
 *
 *   清单在两边各有一份（后台只收清单里的词），最怕的是两边对不上——小程序能点的词后台不收＝「点了存不上」。
 *
 *   ① 小程序和后台两份清单逐字一致；每个词 ≤ 4 个字（圆钮下面放得下）；每个词都有图标、图标文件真在
 *   ② 后台 cleanSkills：不是数组＝空；清单外的词丢掉；去空白、去重；最多 3 样；保持先后
 *   ③ cleanProfile：带 skills 才出 skills；传空数组＝清空；乱给的类型不报错
 *   ④ 小程序 normalizeSkills / skillLine：和后台同一个口径，给圆钮 {label, icon}
 *   ⑤ 两个对外接口都经 cleanSkills 带出 skills（照护卡 api/pet/boarding.js、公开主页 api/pet/public.js，读源码核）
 *   ⑥ 四个页面 wxml 里绑的本领相关方法，js 里都有（主人主页 / 朋友主页 / 照护卡 / 做照护卡那页）
 *      主人主页「朋友看到的样子」预览态右排跟着同一个规矩；做照护卡那页是挑本领的第二个入口（存同一份、以后台回包为准）
 */
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { SKILLS_BY_SPECIES, MAX_SKILLS, cleanSkills } from '../lib/pet-skills.js';
import { cleanProfile } from '../lib/pet-profile.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 小程序的 CommonJS 文件用 vm 跑（根 package.json 是 ESM，require 拿不到导出——见 memory node-esm-cannot-require-mp-cjs）
function loadCjs(rel) {
  const box = { module: { exports: {} }, console, Object, Array, String, Number, JSON };
  box.exports = box.module.exports;
  vm.runInNewContext(readFileSync(MP + rel, 'utf8'), box, { filename: rel });
  return box.module.exports;
}
const front = loadCjs('/utils/pet-skills.js');

// ① 两份清单
check('小程序和后台的物种一致', eq(Object.keys(front.SKILLS_BY_SPECIES).sort(), Object.keys(SKILLS_BY_SPECIES).sort()));
Object.keys(SKILLS_BY_SPECIES).forEach((sp) => {
  check(`「${sp}」的清单逐字一致（顺序也一样）`, eq(front.SKILLS_BY_SPECIES[sp], SKILLS_BY_SPECIES[sp]),
    JSON.stringify(front.SKILLS_BY_SPECIES[sp]) + ' vs ' + JSON.stringify(SKILLS_BY_SPECIES[sp]));
});
check('最多几样两边一致（3）', front.MAX_SKILLS === MAX_SKILLS && MAX_SKILLS === 3);
const allLabels = [...new Set(Object.values(SKILLS_BY_SPECIES).flat())];
const tooLong = allLabels.filter((l) => [...l].length > 4);
check('每个词 ≤ 4 个字（圆钮下面放得下）', tooLong.length === 0, tooLong.join(' / '));
const noIcon = allLabels.filter((l) => !/\/assets\/icons\/[a-z0-9-]+\.svg$/.test(front.iconOf(l)) || front.iconOf(l).endsWith('/paw.svg') && l !== '握手');
check('每个词都配了自己的图标（没掉到兜底爪印）', noIcon.length === 0, noIcon.join(' / '));
const missingFile = allLabels.map((l) => front.iconOf(l)).filter((p) => !existsSync(MP + p));
check('图标文件都真在 assets/icons 里', missingFile.length === 0, missingFile.join(' / '));

// ② cleanSkills
check('不是数组 → 空', eq(cleanSkills('握手'), []) && eq(cleanSkills(null), []) && eq(cleanSkills({ 0: '握手' }), []));
check('清单外的词丢掉（含自己乱写的）', eq(cleanSkills(['握手', '后空翻', '<script>', 3, null]), ['握手']));
check('去空白、去重', eq(cleanSkills([' 坐下 ', '坐下', '转圈']), ['坐下', '转圈']));
check('最多 3 样、保持先后', eq(cleanSkills(['转圈', '握手', '坐下', '击掌']), ['转圈', '握手', '坐下']));
check('空数组 → 空数组（清空）', eq(cleanSkills([]), []));

// ③ cleanProfile
check('不带 skills 就不出 skills（不会把已存的冲掉）', !('skills' in cleanProfile({ food: '一天两顿' })));
check('带 skills 就清洗后留下', eq(cleanProfile({ skills: ['握手', '后空翻'] }).skills, ['握手']));
check('传空数组＝清空', eq(cleanProfile({ skills: [] }).skills, []));
check('乱给类型不报错、当作没挑', eq(cleanProfile({ skills: '握手' }).skills, []));

// ④ 小程序这边同一个口径
check('normalizeSkills 给圆钮 {label, icon}，清单外的丢掉', eq(front.normalizeSkills(['握手', '后空翻', '坐下']), [
  { label: '握手', icon: '/assets/icons/paw.svg' }, { label: '坐下', icon: '/assets/icons/armchair.svg' }]));
check('normalizeSkills 最多 3 样', front.normalizeSkills(['握手', '坐下', '转圈', '击掌']).length === 3);
check('老后端不带 skills（undefined）→ 空数组', eq(front.normalizeSkills(undefined), []));
check('skillLine：「我会握手哦」', front.skillLine('握手') === '我会握手哦');
check('狗 / 猫开，其他物种不开', front.supportsSkills('dog') && front.supportsSkills('cat') && !front.supportsSkills('rabbit') && !front.supportsSkills(''));

// ⑤ 两个对外接口都经 cleanSkills 带出（读源码：handler 要连库，这里只核那一行在不在）
const boardingSrc = readFileSync(ROOT + '/api/pet/boarding.js', 'utf8');
const publicSrc = readFileSync(ROOT + '/api/pet/public.js', 'utf8');
check('照护卡接口带 skills: cleanSkills(profile.skills)', /skills:\s*cleanSkills\(profile\.skills\)/.test(boardingSrc) && /from '\.\.\/\.\.\/lib\/pet-skills\.js'/.test(boardingSrc));
check('公开主页接口带 skills: cleanSkills(pet.profile…)', /skills:\s*cleanSkills\(pet\.profile && pet\.profile\.skills\)/.test(publicSrc) && /from '\.\.\/\.\.\/lib\/pet-skills\.js'/.test(publicSrc));
check('公开主页照旧不整份给 profile', !/[^.]\bprofile:\s*pet\.profile\b/.test(publicSrc));

// ⑥ wxml 里绑的方法 js 里都有（四页）
[['pages/pet/pet', ['onSkillChip', 'onSaveSkills', 'onTeachTrick', 'onAct', 'onPeekSkill']], ['pages/visitor/visitor', ['onSkillTap']],
  ['pages/care/care', ['onSkillTap']], ['pkg-shop/boarding/boarding', ['onSkillChip']]].forEach(([page, must]) => {
  const wxml = readFileSync(`${MP}/${page}.wxml`, 'utf8');
  const js = readFileSync(`${MP}/${page.replace(/^pages\/pet\/pet$/, 'pages/pet/pet-page')}.js`, 'utf8'); // 首页逻辑 10-19 起在 pet-page.js（pet.js 只剩一行注册）
  const bound = [...new Set([...wxml.matchAll(/(?:bind|catch)[a-z]+="([A-Za-z_]+)"/g)].map((m) => m[1]))];
  const missing = bound.filter((h) => !new RegExp(`^\\s{2}${h}\\s*\\(`, 'm').test(js));
  check(`${page}：wxml 绑的 ${bound.length} 个方法 js 里都有`, missing.length === 0, missing.join(' / '));
  const notBound = must.filter((h) => bound.indexOf(h) < 0);
  check(`${page}：本领相关的入口都绑上了（${must.join(' / ')}）`, notBound.length === 0, notBound.join(' / '));
});

const vWxml = readFileSync(MP + '/pages/visitor/visitor.wxml', 'utf8');
const vWxss = readFileSync(MP + '/pages/visitor/visitor.wxss', 'utf8');
const vJs = readFileSync(MP + '/pages/visitor/visitor.js', 'utf8');
const vRail = (vWxml.match(/<view wx:if="\{\{!loading\}\}" class="v-rail">[\s\S]*?\n        <\/view>/) || [''])[0];
check('朋友主页：白卡上不再有「TA 会的本领」那一排（wxml / wxss 都清掉）', !/v-skills?\b/.test(vWxml) && !/\.v-skills?\b/.test(vWxss));
check('朋友主页：右排挑了本领＝换成本领（点了 onSkillTap）', /<block wx:if="\{\{skills\.length\}\}">\s*<view wx:for="\{\{skills\}\}"[^>]*bindtap="onSkillTap"/.test(vRail));
check('朋友主页：没挑＝照旧摸摸 / 打招呼 / 送心心', /<block wx:else>/.test(vRail) && (vRail.match(/bindtap="onParticle"/g) || []).length === 3 && /摸摸[\s\S]*打招呼[\s\S]*送心心/.test(vRail));
check('朋友主页：开场那句跟着右排换（摸摸那颗不在时不说「可以摸摸我」）', /GREET_SKILLS/.test(vJs) && /_syncGreet\(\)/.test(vJs));
const pWxml = readFileSync(MP + '/pages/pet/pet.wxml', 'utf8');
const pJs = readFileSync(MP + '/pages/pet/pet-page.js', 'utf8');
// 2026-10-04：家人一起养 2d 让家人视图（familyView）也用这一排（条件变成 `editingZone === 'cardPreview' || familyView`），
//   原来正则写死了旧条件、一直匹配不到＝这条从那时起就红着（不是行为坏了）。放宽成「以 cardPreview 开头」即可。
// 2026-10-12 首页 F①：右排改成从上往下排、带 style="top:…"（跟着顶栏高度），正则再放宽成 class 后面可以跟别的属性。
const peekRail = (pWxml.match(/<view wx:if="\{\{editingZone === 'cardPreview'[^"]*\}\}" class="hc-rail"[^>]*>[\s\S]*?\n        <\/view>/) || [''])[0];
check('主人主页预览态右排：挑了＝本领（onPeekSkill），没挑＝照旧三颗', /wx:for="\{\{peekSkills\}\}"[^>]*catchtap="onPeekSkill"/.test(peekRail) && (peekRail.match(/catchtap="onPeekAct"/g) || []).length === 3);
check('主人主页预览态点本领不记互动数', /_onSkillAct\(e\.currentTarget\.dataset\.name, true\)/.test(pJs) && /if \(!peek\) track\('pet_interact'/.test(pJs));
check('主人主页回到前台会接上别的页改过的本领', /_pickUpSkills\(pet\)/.test(pJs));
const bWxml = readFileSync(MP + '/pkg-shop/boarding/boarding.wxml', 'utf8');
const bJs = readFileSync(MP + '/pkg-shop/boarding/boarding.js', 'utf8');
const bGrp = (bWxml.match(/<view wx:if="\{\{skillOn\}\}" class="grp">[\s\S]*?\n    <\/view>/) || [''])[0];
check('做照护卡那页：有「TA 会的本领」一组，只有清单里的词、没有「＋ 自定义」', /TA 会的本领/.test(bGrp) && /bindtap="onSkillChip"/.test(bGrp) && !/onAddCustom|自定义/.test(bGrp));
check('做照护卡那页：存进同一份 profile.skills，并以后台回包为准', /api\.updatePet\(pid, \{ profile: \{ skills: labels \} \}\)/.test(bJs) && /r\.pet\.profile\.skills/.test(bJs) && /没挂上，等一会儿再试/.test(bJs));
check('做照护卡那页：用同一张清单（utils/pet-skills）、最多 3 样', /require\('\.\.\/\.\.\/utils\/pet-skills'\)/.test(bJs) && /petSkills\.MAX_SKILLS/.test(bJs));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
