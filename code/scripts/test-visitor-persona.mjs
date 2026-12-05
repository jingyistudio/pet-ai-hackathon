/**
 *
 * 跑法：node scripts/test-visitor-persona.mjs
 *
 *   「有必要占这么大的面积吗？是不是还是按照之前主页的形式，在图图的名字下面写，旁边是他的 MBTI 和性格特点？」
 *   「感觉朋友打开这个主页通常不会再点击这个，如果不点击的话对方就不知道这个性格特点了……
 *     这个朋友看到的页面的这个地方感觉还是想要保持宠物主页一样的一个内容。」
 *   ① 名字下面：性格那行 + 主人写的那句 + 小标签，不用点就看得到（不再因为有性格卡就藏起来）
 *   ② 整张性格卡不在白卡最上面，在最后：排在「找我的主人 / 帮我回家」后面（扫牌捡到 TA 的人要先看到联系方式）
 *   ④ 主人主页「朋友看到的样子」和朋友那边一致：那行同一个拼法（年龄 · 性格串）；那句话和小标签照样摆
 *      后台 lib/pet-age.js 一份推法（8 个例子）；主人「朋友看到的样子」那行的年龄只认公开接口真给出来的（后台部署前不提前显示）
 *   ⑤ 两页 wxml 里绑的方法 js 里都有
 */
import { readFileSync } from 'node:fs';
import { publicAgeText } from '../lib/pet-age.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const read = (rel) => readFileSync(MP + rel, 'utf8');
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const vx = noComments(read('/pages/visitor/visitor.wxml'));
const vJs = read('/pages/visitor/visitor.js');
const vWxss = read('/pages/visitor/visitor.wxss');
const px = noComments(read('/pages/pet/pet.wxml'));
const pJs = read('/pages/pet/pet-page.js');

// ① 名字下面
check('性格那行不用点就显示（没有点击、没有「›」）', /<view wx:if="\{\{whoLine\}\}" class="v-hero-identity">\{\{whoLine\}\}<\/view>/.test(vx) && !/onOpenPersona|v-hero-more/.test(vx + vJs));
check('小标签不再因为有性格卡就藏起来', /<view wx:if="\{\{heroTags\.length\}\}" class="v-tags">/.test(vx) && !/heroTags\.length && !personaType/.test(vx));
check('主人写的那句照常显示', /<text wx:if="\{\{pet\.quote\}\}" class="v-hero-source">\{\{pet\.quote\}\}<\/text>/.test(vx));
check('三条路（主人预览 / 官方伙伴 / 公开接口）都把性格放回那一行', !/whoLine: personaCodeOf/.test(vJs) && /whoLine: \[persona\.type, persona\.name\]/.test(vJs) && /whoLine: p\.type \|\| ''/.test(vJs) && /const persona = String\(\(p && p\.type\) \|\| ''\)\.trim\(\)/.test(vJs));

// ② 整张卡在白卡最后
const cards = [...vx.matchAll(/<persona-card\b[^>]*>/g)];
const at = (re) => { const m = vx.match(re); return m ? m.index : -1; };
const iCard = at(/<persona-card\b/);
const iPics = at(/class="v-pics-wrap"/);
const iTag = at(/class="tag-call"/);
const iLost = at(/class="lost-home"/);
const iFoot = at(/class="visitor-foot"/);
const iBrand = at(/class="v-foot-brand"/);
check('朋友主页只有一处性格卡', cards.length === 1, String(cards.length));
check('性格卡在「日常」之后（白卡第一眼留给日常）', iCard > iPics && iPics > 0);
check('性格卡在「找我的主人 / 帮我回家」之后（扫牌的人先看到联系方式）', iCard > iTag && iCard > iLost && iCard > iFoot && iTag > 0 && iLost > 0);
check('性格卡在页脚 moodmold 之前', iCard < iBrand && iBrand > 0);
check('外层留白：和上一段隔开 48', /\.v-persona \{ display: block; margin-top: 48px; \}/.test(vWxss));

// ③ 没有半屏
check('没有「点开才看」的半屏', !/v-pmask|v-psheet|showPersona|onClosePersona/.test(vx + vJs + vWxss));

// ④ 主人预览
const sub = (pJs.match(/_stageSubLine\(age, persona\) \{[\s\S]*?\n  \},/) || [''])[0];
check('预览那行＝[年龄, 性格串].join(\' · \')，和朋友主页 _whoLine 同一个拼法', sub.length > 0 && /return \[String\(age \|\| ''\)\.trim\(\), personaTx\]\.filter\(Boolean\)\.join\(' · '\);/.test(sub) && /return \[age, persona\]\.filter\(Boolean\)\.join\(' · '\);/.test(vJs));
check('预览那行的年龄只认公开接口给的（_loadPublicAge 问 getPublicPet；还没问到＝不显示）', /const friendAge = \(this\._publicAgeFor === pet\.id && this\._publicAge\) \|\| '';/.test(pJs) && /this\._stageSubLine\(friendAge, persona\)/.test(pJs) && /_loadPublicAge\(\) \{[\s\S]*?api\.getPublicPet\(pet\.id\)[\s\S]*?r\.identity\.line[\s\S]*?\/\\d\+\\s\*\(\?:岁\|个月\|周\)\//.test(pJs));
check('进朋友视角（card / cardPreview）就去问年龄', /if \(zone === 'card' \|\| zone === 'cardPreview'\) this\._loadPublicAge\(\);/.test(pJs));
check('小程序里不再有第二份年龄推法（后台 lib/pet-age.js 是唯一一份）', !/publicAgeText/.test(read('/utils/assistant-hook.js') + pJs));
// 2026-09-22：预览那行改读 stageQuote＝同一个字段 declaration 过一遍 personas.freshQuote（别的型自带的那句按现在这一型显示），
//   朋友那边 quote 也过同一个函数——两边还是同一个字段、同一个判据。
check('预览态摆主人写的那句（和朋友那边 quote 同一个字段 declaration、同一个 freshQuote）',
  /<view wx:if="\{\{friendView && stageQuote\}\}" class="hc-intro">\{\{stageQuote\}\}<\/view>/.test(px)
  && /const decl = personas\.freshQuote\(persona && persona\.type, p\.declaration\);/.test(pJs)
  && /quote: freshQuote\(personaCodeOf\(p\.type\), p\.quote\)/.test(vJs)
  && /quote: pet\.declaration \|\| ''/.test(readFileSync(ROOT + '/api/pet/public.js', 'utf8')));
check('预览态摆小标签（不接点击）', /<view wx:if="\{\{friendView && stageTags\.length\}\}" class="hc-tags">/.test(px));

// ⑥ 年龄
const pubSrc = readFileSync(ROOT + '/api/pet/public.js', 'utf8');
// 2026-10-13 排 bug 3-1：藏起来的宠物只回联系那块，那一份的 identity 是空的（identity: { line: '' }），不算「别的内容」
check('公开接口带年龄：identity.line = publicAgeText(pet)，没有别的 identity 内容', /identity: \{ line: publicAgeText\(pet\) \}/.test(pubSrc) && (pubSrc.match(/identity:/g) || []).length === (pubSrc.match(/identity: \{ line: '' \}/g) || []).length + 1);
check('公开接口不带生日', !/birthday/.test(pubSrc));
check('朋友主页认「N 岁 / N 个月 / N 周」', /line\.match\(\/\\d\+\\s\*\(\?:岁\|个月\|周\)\/\)/.test(vJs));
const pad = (n) => (n < 10 ? '0' + n : '' + n);
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const ago = (days) => ymd(new Date(Date.now() - days * 86400000));
const cases = [
  [{ profile: { birthday: ago(3 * 365 + 20) } }, '3 岁'],
  [{ profile: { birthday: ago(150) } }, '5 个月'],
  [{ profile: { birthday: ago(21) } }, '3 周'],
  [{ profile: { birthday: ago(0) } }, '1 周'],
  [{ profile: { birthday: '2099-01-01' }, age: '2岁' }, '2 岁'],
  [{ age: '5 个月' }, '5 个月'],
  [{ profile: { ageStage: '成年' } }, ''],
  [{}, ''],
];
cases.forEach(([pet, want], i) => {
  const back = publicAgeText(pet);
  check(`年龄例子 ${i + 1}：后台「${back}」/ 应为「${want || '空'}」`, back === want);
});

// ⑤ 绑定
[['visitor', read('/pages/visitor/visitor.wxml'), vJs], ['pet', read('/pages/pet/pet.wxml'), pJs]].forEach(([page, wxml, js]) => {
  const bound = [...new Set([...noComments(wxml).matchAll(/(?:bind|catch)[a-z]+="([A-Za-z_]+)"/g)].map((m) => m[1]))];
  const missing = bound.filter((h) => !new RegExp(`^\\s{2}${h}\\s*\\(`, 'm').test(js));
  check(`${page}：wxml 绑的 ${bound.length} 个方法 js 里都有`, missing.length === 0, missing.join(' / '));
});

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
