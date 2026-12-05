//
//   为什么是「代码里的常量」而不是数据库（2026-07-29 定，与计划文档 §2 的初稿不同，理由如下）：
//     · 首批 200 条量级，全部装进内存也就一百多 KB，检索是毫秒级 —— 上数据库纯属自找麻烦。
//     · 词条进 git = 能 review、能 diff、能回滚、所有窗口和陈瑶都读得到；进数据库会变成没人管的一堆字。
//     · 零迁移、零导入步骤、零部署顺序问题（不用担心"先建表还是先发代码"）。
//     · 已有 lib/breed-care.js 就是这个先例。
//   什么时候才需要上数据库/向量库：词条 >500 条，或用户问法散到关键词命中不了（见计划 §2 的 L2）。
//
//   🔒 词条只是【给模型的参考事实】，不是直接甩给用户的文案 —— 模型仍用宠物第一人称改写，
//      产品的声音不能被知识库压掉。三色灯(level)与红线仍由 api/pet/assistant.js 的 system prompt 兜底。

import { sourceLine } from './sources.js';
import ROOKIE from './entries/rookie.js';
import FEEDING from './entries/feeding.js';
import ROUTINE from './entries/routine.js';
import BEHAVIOR from './entries/behavior.js';
import EMERGENCY from './entries/emergency.js';
import SPECIES from './entries/species.js';
import BREED from './entries/breed.js';

const ALL = [].concat(ROOKIE, FEEDING, ROUTINE, BEHAVIOR, EMERGENCY, SPECIES, BREED);

// ── 物种归一：档案里 species 可能是 '猫'/'cat'/'布偶猫'…，统一成 'cat'|'dog'|'' ────
// 🔴 2026-08-21 修（刀 2 · 安全事故级）：原来只认猫狗，兔/鸟/爬宠/鱼一律归成 ''，
//   而下面的过滤写的是 `ctx.species && es !== ctx.species` —— **ctx.species 是空字符串时
//   整句不成立，物种过滤根本没生效**，33 条猫专属 + 27 条狗专属词条照样被命中并喂给模型。
//   后果不是"答得不好"，是可能死宠物：伊维菌素杀龟、口服阿莫西林杀兔、
//   兔 12 小时不吃是急诊而守宫两个月不吃是正常。
//   判定顺序同 create.js detectSpecies：先认最具体的（「龙猫」含"猫"字但不是猫、
//   「孔雀鱼」含"雀"字不是鸟），宽泛的放最后。
function normSpecies(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return '';
  if (/chinchilla|龙猫/.test(s)) return 'chinchilla';
  if (/guinea|豚鼠|荷兰猪/.test(s)) return 'guineapig';
  if (/hamster|仓鼠|金丝熊/.test(s)) return 'hamster';
  if (/turtle|tortoise|龟/.test(s)) return 'turtle';
  if (/reptile|snake|python|lizard|gecko|蛇|蟒|蚺|蜥蜴|守宫|壁虎|变色龙|鬃狮|石龙子/.test(s)) return 'reptile';
  if (/fish|shrimp|鱼|虾/.test(s)) return 'fish';
  if (/bird|parrot|鹦鹉|鸟|文鸟|金丝雀/.test(s)) return 'bird';
  if (/rabbit|兔/.test(s)) return 'rabbit';
  //   ⚠️ 品种词必须认（normSpecies 的入参是 `pet.species || pet.breed`）：
  //      「柯基」不含"狗/犬"三个字。以前归一不出来无所谓——空值等于不过滤（就是那个洞）；
  //      现在空值等于**一条专属词条都不给**，认不出品种就会让养柯基的人丢掉全部狗知识。
  //      词表与 miniprogram/pages/create/create.js detectSpecies 保持一致。
  if (/猫|cat|布偶|英短|美短|暹罗|狸花|加菲|折耳|缅因|橘/.test(s)) return 'cat';
  if (/狗|犬|dog|柯基|泰迪|金毛|博美|哈士奇|萨摩耶|柴|拉布拉多|贵宾|边牧|比熊|阿拉斯加|德牧|斗牛|雪纳瑞|约克夏|可卡|马尔济斯|蝴蝶犬|腊肠|喜乐蒂|古牧/.test(s)) return 'dog';
  return '';
}
// 知识库现在只有猫狗内容（§六 刻意不做：不建异宠知识库——监管在收紧、专业兽医都稀缺，
//   我们凭空给爬宠出喂食量建议等于背责任）。所以：**不是猫狗，就一条物种专属词条都不给。**
const KB_HAS_CONTENT_FOR = ['cat', 'dog'];
function kbCoversSpecies(sp) { return KB_HAS_CONTENT_FOR.indexOf(sp) >= 0; }

// ── 年龄归一：把「2 岁」「8 个月」「3月龄」这类说法折成 puppy/adult/senior ────
//   只用于给词条加分，判不出来就返回 ''（不加分也不排除，宁可少判别判错）。
function normAgeStage(age) {
  const s = String(age || '');
  const y = /(\d+(?:\.\d+)?)\s*(?:岁|years?|y)/i.exec(s);
  const m = /(\d+(?:\.\d+)?)\s*(?:个月|月龄|months?|m)\b/i.exec(s);
  let years = null;
  if (y) years = parseFloat(y[1]);
  else if (m) years = parseFloat(m[1]) / 12;
  if (years == null) {
    if (/幼(?:犬|猫|宠)|奶(?:猫|狗)|puppy|kitten/i.test(s)) return 'young';
    if (/老年|高龄|senior/i.test(s)) return 'senior';
    return '';
  }
  if (years < 1) return 'young';
  if (years >= 7) return 'senior';
  return 'adult';
}

// ── 打分 ────────────────────────────────────────────────────────────────
//   中文没有空格，不需要也不该做分词——直接用「关键词是不是出现在问题里」判定，
//   长关键词权重更高（「自制猫饭」比「猫」有信息量得多）。
const MIN_KEYWORD_LEN = 2;   // 单字关键词不参与（「猫」「吃」这种命中等于没命中）
// 「关键词本身」必须先够分，物种/年龄/品种加分【不参与】过这道门槛。
//   实测教训：主人随口说「我们去散步好不好」，只因为撞上「散步」(4 分) 再加物种吻合 (+4) 就翻过了门槛，
//   于是一句撒娇的邀约被塞进一篇遛狗知识。加分只该用来在【已经相关】的词条之间排序，不该把不相关的抬进来。
//   门槛设在 4（＝一个双字关键词）而不是更高：实测把门槛提到 8 会误伤「疫苗」「中暑」「绝育」这种
//   又短又高信号的词，问「幼猫疫苗怎么安排」直接查不到东西。所以门槛保持低，
//   「散步」这类问题靠【把笼统的关键词从词条里删掉】解决——关键词的标准是
//   「它出现了，就基本能断定主人在问这件事」；「散步」不满足，「疫苗」满足。
const MIN_KEYWORD_SCORE = 4;
const MIN_SCORE = 4;         // 低于这个分不算命中，宁可不给参考资料也别给错的

// 权重用【关键词长度的平方】而不是长度本身：
//   实测教训——线性权重下「牛奶」只值 2 分，够不到门槛，问「能喝牛奶吗」直接查不到东西；
//   而把门槛降到 2 又会让一堆两字泛词乱命中。平方能同时解决：双字词值 4（刚好过线），
//   「尿不出」值 9、「自己给我做猫饭」值 49，长而具体的词自然碾压短而笼统的词。
function kwWeight(kw) { return kw.length * kw.length; }

const LEVEL_RANK = { red: 2, amber: 1, green: 0 };

function scoreEntry(entry, q, ctx) {
  let score = 0;
  let hit = 0;
  const kws = entry.keywords || [];
  for (const kw of kws) {
    if (!kw || kw.length < MIN_KEYWORD_LEN) continue;
    if (q.includes(kw)) { score += kwWeight(kw); hit += 1; }
  }
  // 标准问法整句命中 = 强信号
  if (entry.q && q.includes(entry.q)) score += kwWeight(entry.q);
  // 先过「关键词本身够不够相关」这道门槛，再谈加分（见 MIN_KEYWORD_SCORE 的注释）
  if (score < MIN_KEYWORD_SCORE) return 0;

  // 物种不符直接淘汰（给猫主人塞遛狗的知识比不给还糟）
  const es = entry.species || 'both';
  //   🔴 归一后不是猫狗（含认不出的空值）→ 排除所有物种专属词条，只留 both。
  //      别写回 `ctx.species && ...`：那正是 2026-08-21 修掉的洞，空字符串会让整句失效。
  if (es !== 'both' && !kbCoversSpecies(ctx.species)) return 0;
  if (es !== 'both' && es !== ctx.species) return 0;
  if (es !== 'both') score += 4;

  // 年龄段 / 品种对上了加分（同样问「怎么喂」，幼宠和老年宠该给的资料不一样）
  if (entry.age && ctx.ageStage && entry.age.includes(ctx.ageStage)) score += 6;
  if (entry.breeds && ctx.breed) {
    for (const b of entry.breeds) { if (ctx.breed.includes(b)) { score += 9; break; } }
  }
  return score;
}

/**
 * 检索：一句提问 + 这只宠物的情况 → 最相关的几条词条。
 * @param {string} question 主人这一轮问的话
 * @param {object} pet      { species, breed, age }（都可以缺）
 * @param {number} limit    最多返回几条（默认 3）
 * @returns {Array} 命中的词条（带 _score），按相关度降序；没命中返回 []
 */
// 主人说「你这个品种要注意什么」时，问句里根本没有「柯基」两个字——
//   而品种词条的关键词全是品种名，于是一条都命中不了（实测踩到）。
//   这里只在出现【明确的自指品种说法】时，把档案里的品种名补进检索词；
//   不能无条件补——那会让这只柯基问什么都命中柯基词条。
const SELF_BREED_HINT = /这个品种|这种品种|我这种|我们这种|我这个品种|我们这个品种|同品种|我的品种/;
function expandQuery(q, breed) {
  if (!breed) return q;
  return SELF_BREED_HINT.test(q) ? q + breed.toLowerCase() : q;
}

function retrieve(question, pet, limit) {
  let q = String(question || '').toLowerCase().replace(/\s+/g, '');
  if (!q) return [];
  const ctx = {
    species: normSpecies(pet && (pet.species || pet.breed)),
    breed: String((pet && pet.breed) || ''),
    ageStage: normAgeStage(pet && pet.age),
  };
  q = expandQuery(q, ctx.breed);
  const scored = [];
  for (const e of ALL) {
    const s = scoreEntry(e, q, ctx);
    if (s >= MIN_SCORE) scored.push({ entry: e, score: s });
  }
  // 同分时让更严重的那条排前面（红 > 黄 > 绿）。
  //   理由：实测「尿不出来一直蹲着」曾与「猫躲起来不出来」同分，而后者排在前面——
  //   同样的分数下，把急症资料给主人的代价远小于把日常资料给主人。
  scored.sort((a, b) => (b.score - a.score)
    || ((LEVEL_RANK[b.entry.level] || 0) - (LEVEL_RANK[a.entry.level] || 0)));
  return scored.slice(0, limit || 3).map((x) => Object.assign({ _score: x.score }, x.entry));
}

/**
 * 命中的词条 → 塞进 system prompt 的「参考资料」块。
 * 只给事实要点和出处，【不给成品文案】——让模型自己用宠物的口吻改写。
 */
function buildKbBlock(entries) {
  if (!entries || !entries.length) return '';
  const parts = ['【可以参考的养护资料】（这些是可靠来源整理的事实，请用你自己的口吻讲给主人听，别照抄）'];
  entries.forEach((e, i) => {
    parts.push(`${i + 1}. 关于「${e.q}」：`);
    (e.facts || []).forEach((f) => parts.push(`   · ${f}`));
    if (e.caution) parts.push(`   ⚠️ ${e.caution}`);
    const src = sourceLine(e.source);
    if (src) parts.push(`   （出处：${src}）`);
  });
  parts.push('用到上面资料时，在回答里自然地带一句出处（像"这是全球兽医协会指南里的说法"这样顺口提一句就行），别列参考文献格式。');
  return parts.join('\n');
}

// 命中词条里最严格的那盏灯（red > amber > green）——用来决定这一轮要不要额外收紧。
function strictestLevel(entries) {
  let lv = 'green';
  for (const e of entries || []) {
    if (e.level === 'red') return 'red';
    if (e.level === 'amber') lv = 'amber';
  }
  return lv;
}

function stats() {
  const byTopic = {};
  for (const e of ALL) byTopic[e.topic] = (byTopic[e.topic] || 0) + 1;
  return { total: ALL.length, byTopic };
}

export { ALL, retrieve, buildKbBlock, strictestLevel, normSpecies, normAgeStage, kbCoversSpecies, stats };
export default { ALL, retrieve, buildKbBlock, strictestLevel, stats };
