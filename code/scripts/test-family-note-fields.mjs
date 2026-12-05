/**
 *
 * 跑法：node scripts/test-family-note-fields.mjs
 * 吃真文件 lib/reminder-push.js；fetch 换成假的，只收发出去的那份，不出网。
 *
 *   作者 name1 / 作品名 name2：name 类比 thing 严——纯汉字 ≤10、纯字母 ≤20、混着按汉字算；emoji / 怪符号微信会退（47003）
 *   更新时间 date3：带年份（「2026年10月13日 18:05」）
 *   更新内容 thing12：≤20 字
 */
const sent = [];
globalThis.fetch = async (url, opts) => {
  if (!String(url).startsWith('http://api.weixin.qq.com/cgi-bin/message/subscribe/send')) throw new Error('测试里不许出网：' + url);
  sent.push(JSON.parse(opts.body));
  return { json: async () => ({ errcode: 0 }) };
};
delete process.env.FAMILY_NOTE_TMPL;

const { pushFamilyNote, wxName, FAMILY_NOTE_TMPL } = await import('../lib/reminder-push.js');

let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails++; };
const section = (t) => console.log('\n── ' + t);
const isCjk = (s) => /[㐀-䶿一-鿿]/.test(s);
// 微信 name 类的规矩（照官方说明写成一个判断）：只许汉字 / 字母 / 数字；有汉字 ≤10，纯字母数字 ≤20
const nameOk = (s) => !!s && /^[㐀-䶿一-鿿A-Za-z0-9]+$/.test(s) && Array.from(s).length <= (isCjk(s) ? 10 : 20);

section('name 类清洗（wxName）');
check('普通称呼原样', wxName('妈妈', '家里人') === '妈妈');
check('长名字：纯汉字截到 10 个', wxName('我们家最最最可爱的小豆丁丁丁', 'TA') === '我们家最最最可爱的小' && nameOk(wxName('我们家最最最可爱的小豆丁丁丁', 'TA')));
check('emoji 去掉', wxName('豆丁🐶', 'TA') === '豆丁');
check('只有 emoji：洗空了用兜底', wxName('🐶🐱', 'TA') === 'TA' && wxName('💕', '家里人') === '家里人');
check('纯字母：≤20 原样', wxName('Mochi', 'TA') === 'Mochi');
check('纯字母超长：截到 20', wxName('SuperLongEnglishPetNameHere', 'TA') === 'SuperLongEnglishPetN' && nameOk(wxName('SuperLongEnglishPetNameHere', 'TA')));
check('汉字字母混着：按汉字算 ≤10', Array.from(wxName('Coco豆丁Mochi宝贝儿', 'TA')).length <= 10 && nameOk(wxName('Coco豆丁Mochi宝贝儿', 'TA')), wxName('Coco豆丁Mochi宝贝儿', 'TA'));
check('空值 / null / 空格：兜底', wxName('', '家里人') === '家里人' && wxName(null, 'TA') === 'TA' && wxName('   ', 'TA') === 'TA');
check('标点、空格、括号去掉', wxName('小 豆(丁)·二号！', 'TA') === '小豆丁二号');
check('数字留着', wxName('豆丁2号', 'TA') === '豆丁2号');

section('发出去的那一份');
await pushFamilyNote('o-test', { who: '妈妈', petName: '豆丁🐶', what: '喂了饭', at: '2026-10-13T10:05:00Z' }, 'pages/inbox/inbox');
const a = sent[0] || { data: {} };
check('模板＝「内容更新消息通知」（代码默认，不靠环境变量）', a.template_id === 'G91tMUZO5m_D9x_nJoQUPrhefU-YME9sCOxEeSTTuN0' && FAMILY_NOTE_TMPL === a.template_id);
check('四个关键词正好是 name1 / name2 / date3 / thing12', Object.keys(a.data).sort().join(',') === 'date3,name1,name2,thing12', Object.keys(a.data).join(','));
check('作者＝妈妈、作品名＝豆丁（emoji 去掉）、更新内容＝喂了饭', a.data.name1.value === '妈妈' && a.data.name2.value === '豆丁' && a.data.thing12.value === '喂了饭');
check('更新时间带年份、东八区：2026年10月13日 18:05', a.data.date3.value === '2026年10月13日 18:05', a.data.date3.value);

await pushFamilyNote('o-test', { who: '', petName: '🐱', what: '' }, '');
const b = sent[1] || { data: {} };
check('谁 / 名字 / 做了什么都空：用兜底（家里人 / TA / 一句通用的）', b.data.name1.value === '家里人' && b.data.name2.value === 'TA' && b.data.thing12.value === '家里有养护的事更新了');
check('没给时间：用现在（也带年份）', /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/.test(b.data.date3.value));
check('没给落地页：去问候页', b.page === 'pages/inbox/inbox');

await pushFamilyNote('o-test', { who: 'GrandmaWithAVeryLongEnglishName', petName: 'Coco豆丁Mochi宝贝儿', what: '记了一笔：体内外同驱，还顺手洗了澡剪了指甲' }, '');
const c = sent[2] || { data: {} };
check('长的都截短：两个名字合规、更新内容 ≤20 字', nameOk(c.data.name1.value) && nameOk(c.data.name2.value) && Array.from(c.data.thing12.value).length <= 20, JSON.stringify(c.data));

const before = sent.length;
const r = await pushFamilyNote('', { who: '妈妈', petName: '豆丁', what: '喂了饭' });
check('没有收件人：不发', r.ok === false && sent.length === before);

console.log(`\n${fails ? '❌ 有 ' + fails + ' 项没过' : '✅ 全部通过'}`);
process.exit(fails ? 1 : 0);
