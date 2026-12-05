// lib/breed-care.js — 主动养护提醒的「知识库」：品种成长里程碑 + 季节/天气敏感养护。
//   给 lib/reminders.js 的触发引擎当数据源；纯常量 + 查表，零依赖、可 node 直测。
//   定位＝把「这个品种、这个年纪、这种天气该注意什么」结构化，交给引擎判断触发、交给 LLM 用宠物口吻讲出来。
//
//   🔒 内容边界（与 pet/assistant 同一套红线）：
//     · 只放【公开养护常识】——保暖/补水/换毛/疫苗窗口期这类，不做诊断、不写药名剂量。
//     · 所有条目最终都由 LLM 附上「涉及病情请咨询兽医」的免责（在 reminders 的 prompt 里统一加），
//       知识库本身只给「该留意什么」，不给「一定是什么病」。
//     · 里程碑年龄是【常见区间】，个体差异大——文案措辞要留余地（"大多""通常"），不把区间说成铁律。

// ── 成长里程碑：按物种给「到了这个月龄/岁数，该留意什么」。key＝去重锚点（每只每档只推一次）。────
//   ageDays＝触发下限（宠物年龄≥此值且该档没推过就触发）；window＝触发窗口（超过太久就不补推，避免老宠物注册当天被历史里程碑淹没）。
//   tips＝给 LLM 的要点（3-5 条），LLM 用宠物性格口吻改写，不照抄。
// tips＝给「都告诉我」的完整要点 + 喂给问答模型的上下文；topics＝引导按钮({chip 按钮字, q 点了发给问答的问题})。
//   chip 短(≤6字)、q 是主人口吻的一句问题(宠物/月龄靠问答上下文补，不写死名字)。
const CAT_MILESTONES = [
  { key: 'cat-2m', label: '2 月龄', ageDays: 60, window: 45,
    tips: ['准备第一针疫苗（猫三联），打完才好带出门', '断奶转幼猫粮，少量多餐一天 4 顿左右', '固定猫砂盆位置帮 TA 养成如厕习惯', '这阶段最好社会化：多温柔抚摸、让 TA 适应指甲剪和梳子'],
    topics: [{ chip: '疫苗怎么打', q: '你现在该打哪些疫苗？打之前要注意什么？' }, { chip: '能出门吗', q: '疫苗还没打全，现在能带你出门吗？' }, { chip: '怎么喂', q: '你这个月龄该吃什么、一天喂几顿？' }] },
  { key: 'cat-4m', label: '4 月龄', ageDays: 120, window: 45,
    tips: ['疫苗该打加强针了，同时可以做第一次体内外驱虫', '进入换牙期，会爱咬东西，备点磨牙玩具护住电线家具', '开始留意体重曲线，别一次喂太多养成小胖猫', '认生高峰期，陌生人来访给 TA 留个能躲的安全角落'],
    topics: [{ chip: '疫苗和驱虫', q: '现在疫苗加强和第一次驱虫该怎么安排？' }, { chip: '换牙乱咬', q: '你最近老爱咬东西，是换牙吗？要注意什么？' }, { chip: '别养太胖', q: '这个阶段怎么喂才不会养太胖？' }] },
  { key: 'cat-6m', label: '6 月龄', ageDays: 180, window: 60,
    tips: ['多数猫这时性成熟，可以和兽医聊绝育时间了（母猫会叫春、公猫可能乱标记）', '换成幼猫后期或全期猫粮，一天 2-3 顿', '乳牙基本换完，检查有没有留滞的乳牙', '精力最旺，每天固定陪玩消耗体力，减少半夜跑酷'],
    topics: [{ chip: '绝育的事', q: '你到 6 个月了，绝育大概什么时候做比较好？' }, { chip: '该换什么粮', q: '6 个月了该换什么猫粮、一天喂几顿？' }, { chip: '换牙要注意啥', q: '你的乳牙换完了吗？要注意什么？' }] },
  { key: 'cat-1y', label: '1 岁', ageDays: 365, window: 60,
    tips: ['正式成年啦，转成成猫粮', '安排每年一次的疫苗加强和基础体检', '固定饮水量、留意泌尿健康（公猫尤其要多喝水）', '建立每年体检的习惯，成年期的小变化早发现'],
    topics: [{ chip: '转成猫粮', q: '你满一岁了，怎么从幼猫粮换成成猫粮？' }, { chip: '年度体检', q: '成年后每年体检和疫苗要注意什么？' }, { chip: '怎么多喝水', q: '怎么让你多喝水一点？' }] },
  { key: 'cat-7y', label: '7 岁', ageDays: 2555, window: 120,
    tips: ['步入老年前期，建议体检加上肾功能和血压检查', '关注饮水和排尿变化，猫的肾脏是重点', '适当换成老年猫粮，控制体重减轻关节负担', '把食盆水盆猫砂盆放低一点，方便老年 TA 使用'],
    topics: [{ chip: '老年体检', q: '你步入老年了，体检该加查什么项目？' }, { chip: '换老年粮', q: '该给你换老年猫粮吗？怎么控制体重？' }, { chip: '日常留意啥', q: '老年阶段日常要特别留意你哪些变化？' }] },
];

const DOG_MILESTONES = [
  { key: 'dog-2m', label: '2 月龄', ageDays: 60, window: 45,
    tips: ['准备第一针疫苗，疫苗没打全前别去草地、别接触陌生狗', '断奶转幼犬粮，泡软少量多餐', '黄金社会化期开始：温柔带 TA 见世面、听各种声音，减少长大后胆小怕人', '开始最基础的定点排便引导'],
    topics: [{ chip: '疫苗怎么打', q: '你现在该打哪些疫苗？打之前要注意什么？' }, { chip: '能出门吗', q: '疫苗还没打全，现在能带你出门吗？' }, { chip: '怎么喂', q: '你这个月龄该吃什么、一天喂几顿？' }] },
  { key: 'dog-4m', label: '4 月龄', ageDays: 120, window: 45,
    tips: ['疫苗加强 + 第一次体内外驱虫，之后就能安心遛弯了', '换牙期爱乱咬，备磨牙棒、收好鞋子电线', '可以开始最简单的坐、握手训练，用零食正向鼓励', '别过量运动，幼犬关节还没长好，散步为主'],
    topics: [{ chip: '疫苗和驱虫', q: '现在疫苗加强和第一次驱虫该怎么安排？' }, { chip: '换牙乱咬', q: '你最近老爱乱咬东西，是换牙吗？要注意什么？' }, { chip: '能运动吗', q: '这个阶段能带你做什么运动？' }] },
  { key: 'dog-6m', label: '6 月龄', ageDays: 180, window: 60,
    tips: ['可以和兽医聊绝育时间了', '换成幼犬后期粮，一天 2-3 顿', '进入青春期可能有点叛逆，训练要更有耐心别打骂', '增加规律运动和互动，消耗旺盛精力'],
    topics: [{ chip: '绝育的事', q: '你到 6 个月了，绝育大概什么时候做比较好？' }, { chip: '该换什么粮', q: '6 个月了该换什么狗粮、一天喂几顿？' }, { chip: '训练和叛逆', q: '你最近有点叛逆，这个阶段训练要注意什么？' }] },
  { key: 'dog-1y', label: '1 岁', ageDays: 365, window: 60,
    tips: ['多数中小型犬这时接近成年，转成犬粮', '安排每年疫苗加强和基础体检', '固定运动量、留意体重，别养成小胖狗', '建立每年体检习惯'],
    topics: [{ chip: '转成犬粮', q: '你满一岁了，怎么从幼犬粮换成成犬粮？' }, { chip: '年度体检', q: '成年后每年体检和疫苗要注意什么？' }, { chip: '控制体重', q: '怎么帮你保持体重、安排运动？' }] },
  { key: 'dog-7y', label: '7 岁', ageDays: 2555, window: 120,
    tips: ['大中型犬步入老年，体检建议加关节和心脏检查', '换老年犬粮、控制体重，减轻关节负担', '运动改成低冲击的散步、游泳，别再剧烈奔跑跳跃', '留意牙结石和口腔，老年期口腔问题高发'],
    topics: [{ chip: '老年体检', q: '你步入老年了，体检该加查什么项目？' }, { chip: '换老年粮', q: '该给你换老年犬粮吗？怎么控制体重？' }, { chip: '运动收着点', q: '老年阶段运动要注意什么？' }] },
];

const MILESTONES_BY_SPECIES = { cat: CAT_MILESTONES, dog: DOG_MILESTONES };

// ── 品种要点：数据已迁到 lib/breed-care/{dogs,cats}.js（36 个品种 × 四个生命阶段 + 出处）。────
//   2026-08-12：原来这里是一张手写的一行流表（20 个品种、无出处、无阶段）。现在改成从
//   知识库派生，旧的 BREED_TRAITS 形状（{hot,cold,note}）原样保留，reminders 那边一行都不用改。
//   ⚠️ 匹配规则同时升级为【最长键优先】——旧写法按 Object.keys 顺序返回第一个命中的，
//      靠人工把 '可卡布' 排在 '可卡' 前面才不出错；键一多就必然踩。现在按长度降序找，
//      结构上不可能选错（'博德牧羊犬' 永远赢过 '德牧'）。
import { DOGS } from './breed-care/dogs.js';
import { CATS } from './breed-care/cats.js';
import { sourcesOf } from './breed-care/sources.js';

// 派生出旧形状的表，保持对外兼容（键含别名，值只取 hot/cold/note 三项）。
function _flatten(map) {
  const out = {};
  for (const [key, v] of Object.entries(map)) {
    const slim = { note: v.note };
    if (v.hot) slim.hot = v.hot;
    if (v.cold) slim.cold = v.cold;
    if (v.rainy) slim.rainy = v.rainy;
    for (const k of [key, ...(v.aka || [])]) out[k] = slim;
  }
  return out;
}
const TRAITS_BY_SPECIES = { dog: _flatten(DOGS), cat: _flatten(CATS) };
// 长键在前——匹配时第一个命中的就是最长的那个。
const _ORDER = {
  dog: Object.keys(TRAITS_BY_SPECIES.dog).sort((a, b) => b.length - a.length),
  cat: Object.keys(TRAITS_BY_SPECIES.cat).sort((a, b) => b.length - a.length),
};
const BREED_TRAITS = { ...TRAITS_BY_SPECIES.cat, ...TRAITS_BY_SPECIES.dog };

// ── 季节/天气敏感养护：按「天气事件」给通用要点，品种要点叠加。────
//   触发靠 reminders 引擎读天气（降温/升温/持续高温/持续阴雨）；这里只提供文案要点。
const WEATHER_CARE = {
  cold_snap: {   // 明显降温
    label: '降温',
    generic_cat: ['把窝挪到暖和避风处、加个毯子或暖垫', '天冷猫爱窝着少喝水，留意饮水、防泌尿问题', '开暖气注意室内别太干，可留一碗水加湿', '幼猫和老年猫最怕冷，重点照顾'],
    generic_dog: ['出门可以穿件衣服，回家擦干净爪子和肚子', '缩短户外时间、避开清晨深夜最冷的时候', '睡觉的地方垫厚一点、别对着风口', '幼犬和老年犬更怕冷，注意保暖'],
  },
  heat_wave: {   // 持续高温
    label: '高温',
    generic_cat: ['保证随时有干净凉水，多放几个水碗', '通风阴凉处给 TA 留个凉快窝', '别把猫单独关在闷热无风的房间或车里', '留意有没有张嘴喘气——猫喘气多是中暑前兆，要警惕'],
    generic_dog: ['遛弯改到清晨或傍晚，避开正午晒烫的地面烫脚', '随身带水，别让 TA 长时间暴晒', '车内哪怕开窗也绝不能把狗单独留下', '扁脸犬和厚毛犬最易中暑，格外当心'],
  },
  rainy: {       // 持续阴雨/潮湿
    label: '连续阴雨',
    generic_cat: ['潮湿天猫爱躲着，注意窝干爽、防真菌皮肤病', '梳毛时留意有没有掉毛发红的小块', '室内除湿，猫砂勤换保持干燥'],
    generic_dog: ['遛完回来一定把爪子和肚子擦干，防湿疹和真菌', '别让 TA 长时间待在潮湿地面', '注意耳道清洁，垂耳犬潮湿天更易发耳道炎'],
  },
};

// breed 关键词模糊匹配 → 该品种的特性表（找不到返回 {}）。
//   species 可选：给了就先在该物种里找（'田园犬'/'田园' 这种跨物种撞名靠它分开），没给就狗猫都找。
//   ⚠️ 顺序是【最长键优先】，不是 Object.keys 的插入顺序——见文件上方注释。
// 归一化：主人可能写 'Cockapoo'/'cockapoo'/'可卡布 犬'/'可卡布·犬'。
//   不归一的话大小写和分隔符都会让匹配整条失效（英文别名尤其明显）。
function _norm(s) {
  return String(s || '').toLowerCase().replace(/[\s·・\-_/]+/g, '');
}
function _matchKey(map, order, b) {
  for (const key of order) if (b.includes(_norm(key))) return map[key];
  return null;
}
function breedTraits(breed, species) {
  const b = _norm(breed);
  if (!b) return {};
  const first = species === undefined ? null : (isCat(species) ? 'cat' : 'dog');
  const tries = first ? [first, first === 'cat' ? 'dog' : 'cat'] : ['dog', 'cat'];
  for (const sp of tries) {
    const hit = _matchKey(TRAITS_BY_SPECIES[sp], _ORDER[sp], b);
    if (hit) return hit;
  }
  return {};
}

// ── 新增（2026-08-12）：拿这个品种的【完整】知识库条目（风险 / 四阶段 / 卡片 / 出处）。────
//   breedTraits 返回的是给提醒引擎用的瘦身版；要显示给主人看的那一套走这里。
const _ALIAS_ORDER = {};
function _aliasOrder(sp) {
  if (_ALIAS_ORDER[sp]) return _ALIAS_ORDER[sp];
  const map = sp === 'cat' ? CATS : DOGS;
  _ALIAS_ORDER[sp] = Object.keys(map)
    .flatMap((k) => [k, ...((map[k].aka) || [])].map((alias) => [_norm(alias), k]))
    .sort((x, y) => y[0].length - x[0].length);   // 最长命中优先
  return _ALIAS_ORDER[sp];
}
function breedCare(species, breed) {
  const b = _norm(breed);
  if (!b) return null;
  const first = isCat(species) ? 'cat' : 'dog';
  for (const sp of [first, first === 'cat' ? 'dog' : 'cat']) {
    for (const [alias, key] of _aliasOrder(sp)) {
      if (b.includes(alias)) {
        const map = sp === 'cat' ? CATS : DOGS;
        return { key, species: sp, ...map[key] };
      }
    }
  }
  return null;
}

// 按年龄（天）落到四个阶段之一。小型犬/猫老得晚、大型犬老得早——门槛按体型给。
//   size 从 breedCare 里取；取不到就按中型走（最不容易错得离谱）。
const _SENIOR_DAYS = { toy: 8 * 365, small: 8 * 365, medium: 7 * 365, large: 6 * 365, giant: 5 * 365 };
// 🔴 2026-08-13：猫不能套犬类那条「体型越大老得越早」。
//   本表给猫标的 size 是体型（布偶/缅因/挪威森林都是 large），照犬类门槛算，
//   这三种猫 6 岁就被判成老年——而它们恰恰是长寿猫种，判错了 AI 会按老年口径答话。
//   猫一律走固定门槛，与 CAT_MILESTONES 的 cat-7y 对齐。
const _CAT_SENIOR_DAYS = 7 * 365;
//   🔴 年龄不明必须返回 null，不能当成 0 天。`Number(null)` 和 `Number('')` 都等于 0，
//      照着算就会把「生日没填」的宠物一律判成幼年，然后给主人推幼犬要点——
//      这批犬舍的狗里就有好几只生日待确认，正好会踩。所以先挡掉 null/''/undefined。
function stageOf(ageDays, size, species) {
  if (ageDays === null || ageDays === undefined || ageDays === '') return null;
  const d = Number(ageDays);
  if (!Number.isFinite(d) || d < 0) return null;
  if (d < 180) return 'puppy';       // 幼年：0-6 月
  if (d < 540) return 'young';       // 青年：6-18 月
  const senior = isCat(species) ? _CAT_SENIOR_DAYS : (_SENIOR_DAYS[size] || _SENIOR_DAYS.medium);
  return d < senior ? 'adult' : 'senior';
}

// 「这只、这个年纪」该留意什么：品种阶段要点（拿不到品种或年龄就返回空数组，不瞎给）。
function breedStageTips(species, breed, ageDays) {
  const care = breedCare(species, breed);
  if (!care) return [];
  const stage = stageOf(ageDays, care.size, care.species);
  if (!stage) return [];
  return (care.stages && care.stages[stage]) || [];
}

// 给主人翻的养护卡片 + 出处（界面直接用）。
function breedCards(species, breed) {
  const care = breedCare(species, breed);
  if (!care) return { cards: [], risks: [], myths: [], sources: [] };
  return {
    key: care.key,
    en: care.en,
    cards: care.cards || [],
    risks: care.risks || [],
    myths: care.myths || [],
    sources: sourcesOf(care.sources || []),
  };
}

// 取某物种的里程碑列表（未知物种当狗处理，覆盖最广）。
function milestonesFor(species) {
  const s = String(species || '').toLowerCase();
  if (s.includes('cat') || s.includes('猫')) return CAT_MILESTONES;
  return DOG_MILESTONES;
}

function isCat(species) {
  const s = String(species || '').toLowerCase();
  return s.includes('cat') || s.includes('猫');
}

// 组「某天气事件 + 该宠物」的养护要点：通用（按猫/狗）+ 品种叠加。
function weatherTips(species, breed, event) {
  const care = WEATHER_CARE[event];
  if (!care) return [];
  const generic = isCat(species) ? care.generic_cat : care.generic_dog;
  const traits = breedTraits(breed, species);
  // 2026-08-12：补上 rainy —— 知识库里有潮湿天要点，旧版只叠加了冷/热两档。
  const extra = event === 'cold_snap' ? traits.cold
    : event === 'heat_wave' ? traits.hot
      : event === 'rainy' ? traits.rainy : null;
  return [...generic, ...(Array.isArray(extra) ? extra : [])];
}

export {
  MILESTONES_BY_SPECIES,
  WEATHER_CARE,
  BREED_TRAITS,
  DOGS,
  CATS,
  milestonesFor,
  breedTraits,
  weatherTips,
  isCat,
  breedCare,
  stageOf,
  breedStageTips,
  breedCards,
};
export default {
  MILESTONES_BY_SPECIES, WEATHER_CARE, BREED_TRAITS, DOGS, CATS,
  milestonesFor, breedTraits, weatherTips, isCat,
  breedCare, stageOf, breedStageTips, breedCards,
};
