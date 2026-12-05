// utils/personas.js — 8 种宠物人格【全 App 唯一权威常量】+ 解析助手。
// 生成端(generating/candidate)、测试端(quiz)、展示端(pet/visitor/order/share/...) 共用同一份，
// 杜绝各页写死「ISFP · 阳光艺术家」占位（ISFP 根本不在这 8 种里）。详见 UI_DEAI_DESIGN §7.1。
//
// 每个 persona 形状：{ type, name, emoji, icon, tagline, tags[], quote, match }
//   type    = 四字母代号（仅这 8 个：ENFP/INFJ/ESTP/ISFJ/ENTP/INFP/ENFJ/ISTP）
//   emoji   = 只做数据字段留给后端契约（persona_emoji），【显示一律用 icon】（UI_ICON_PLAYBOOK 零 emoji 铁律）
//   icon    = 线性图标路径（人格→图标映射见 UI_ICON_PLAYBOOK）
//   match   = 最佳拍档（纯文字合拍度，文案里引用的人格名都来自本表内，不出现表外人格）

const PERSONAS = [
  { type: 'ENFP', name: '社交小太阳', emoji: '☀️', icon: '/assets/icons/sun.svg', tagline: '走到哪嗨到哪，全世界都是 TA 的朋友。', tags: ['超黏人', '自来熟', '精力无限'], quote: '我不是话多，我只是有很多爱想分给你。你忽略我 0.5 秒，我都记着呢。', match: 'INFJ 温柔守护者 · 高合拍' },
  { type: 'INFJ', name: '温柔守护者', emoji: '🌙', icon: '/assets/icons/moon.svg', tagline: '安静、敏感，只对你一个人交付全部温柔。', tags: ['高敏感', '忠诚', '慢热深情'], quote: '我不爱凑热闹，但你难过的时候，我永远是第一个靠过来的那个。', match: 'ENFP 社交小太阳 · 高合拍' },
  { type: 'ESTP', name: '拆家冒险家', emoji: '🔥', icon: '/assets/icons/flame.svg', tagline: '精力是核能级别的，家具都怕 TA。', tags: ['精力旺', '爱探索', '闲不住'], quote: '沙发是我的，鞋子是我的，这个家都是我的实验场。无聊？我的字典里没有。', match: 'ISFJ 暖心管家 · 很合拍' },
  { type: 'ISFJ', name: '暖心管家', emoji: '🧺', icon: '/assets/icons/basket.svg', tagline: '规律、乖巧，把「陪着你」当成毕生事业。', tags: ['超听话', '恋家', '安全感担当'], quote: '我记得你每天回家的时间，记得你的脚步声。规律让我安心，你让我幸福。', match: 'ESTP 拆家冒险家 · 很合拍' },
  { type: 'ENTP', name: '鬼点子大王', emoji: '💡', icon: '/assets/icons/bulb.svg', tagline: '聪明得有点过头，每天发明新花样整你。', tags: ['高智商', '爱捣蛋', '花样多'], quote: '门把手？我研究过了。零食罐？我也研究过了。你以为关得住我，天真。', match: 'INFP 敏感小诗人 · 很合拍' },
  { type: 'INFP', name: '敏感小诗人', emoji: '🌸', icon: '/assets/icons/flower.svg', tagline: '内心戏丰富，安静地爱着这个世界。', tags: ['玻璃心', '温柔', '爱发呆'], quote: '我会因为你一句重话失落一下午，也会因为你一个拥抱开心一整周。我的世界，你是主角。', match: 'ENFJ 团宠领袖 · 高合拍' },
  { type: 'ENFJ', name: '团宠领袖', emoji: '👑', icon: '/assets/icons/crown.svg', tagline: '又会撒娇又会照顾人，家里的气氛担当。', tags: ['高情商', '会读心', '万人迷'], quote: '我知道什么时候该闹、什么时候该乖。让你开心，是我与生俱来的天赋。', match: 'INFP 敏感小诗人 · 高合拍' },
  // ISTP 最佳拍档原写「ESFP 开心果」——ESFP 不在这 8 种里（表外人格），改为表内的 ENFP（高冷×自来熟的反差萌）。
  { type: 'ISTP', name: '高冷酷盖', emoji: '🧊', icon: '/assets/icons/snowflake.svg', tagline: '表面爱搭不理，其实偷偷观察你一整天。', tags: ['独立', '高冷', '口是心非'], quote: '我不需要时时刻刻黏着你……但你要是真出门了，我会假装不在意地守在门口。', match: 'ENFP 社交小太阳 · 很合拍' },
];

const BY_TYPE = {};
PERSONAS.forEach((p) => { BY_TYPE[p.type] = p; });

// 按四字母代号取完整人格；不在 8 种内返回 null。
function getPersona(type) {
  return BY_TYPE[String(type || '').trim().toUpperCase()] || null;
}

// 稳定 hash 兜底：同一只宠物（同 petId / 同名）永远落到同一个人格，绝不随机漂（§7.2）。
function hashPersona(seed) {
  const s = String(seed || '') || 'mimi';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PERSONAS[h % PERSONAS.length];
}

// 解析成「可直接展示 / 落库」的完整 persona：{type,name,emoji,icon,tagline,tags,quote,match,source}。
//   ① type 在 8 种内 → 补全全套文案（魔法感来源）；
//   ② type 不在但给了 name（如官方定制宠物）→ 原样保留、缺字段留空（优雅降级，不硬塞错 emoji）；
//   ③ 啥都没有 → 按 seed 稳定 hash 落到 8 种之一。
// 绝不返回写死 ISFP 占位。source 缺省 'ai_guess'（quiz 端显式传 'quiz' 以覆盖）。
function resolvePersona(input) {
  if (typeof input === 'string') input = { type: input };
  input = input || {};
  const source = input.source || 'ai_guess';
  const known = getPersona(input.type);
  if (known) return Object.assign({}, known, { source });
  if (input.type || input.name) {
    return {
      type: input.type || '',
      name: input.name || '',
      emoji: input.emoji || '',
      icon: input.icon || '',
      tagline: input.tagline || '',
      tags: input.tags || [],
      quote: input.quote || input.manifesto || '',
      match: input.match || '',
      source,
    };
  }
  return Object.assign({}, hashPersona(input.seed || input.id || input.name), { source });
}

// ════════ P0-3「人格身份证」三大模块数据（UI_DEAI_DESIGN §7 / chengyao 性格报告）════════
// 全部按 8 种人格【固定写好】，纯本地、零后端、零 AI 依赖 → 任何时候都能完整展示。
//   ⚠️ 红线：四条轴是【人格倾向】（固定、可重测、不随时间涨）≠ 养成数值；不打卡/不连续天数/不积分。

// ① 四条性格倾向轴：每个 type 存「偏向左侧标签的百分比」[外向, 直觉, 情感, 感知]。
//   <50 即偏右侧（内向/实感/理性/判断）。数值固定（同一人格永远同一条），重测换人格才会变。
const AXIS_META = [
  { left: '外向', right: '内向' },
  { left: '直觉', right: '实感' },
  { left: '情感', right: '理性' },
  { left: '感知', right: '判断' },
];
const AXIS_PCT = {
  ENFP: [80, 72, 78, 75], INFJ: [25, 80, 82, 30], ESTP: [85, 22, 35, 88], ISFJ: [30, 25, 72, 18],
  ENTP: [72, 82, 30, 85], INFP: [20, 70, 85, 68], ENFJ: [78, 68, 80, 25], ISTP: [18, 30, 20, 72],
};

// ② 四段拟人小作文（初次见面 / 居家 / 玩耍 / 情绪表达）：每型固定写好、温柔口语、去 AI 味。
const ESSAYS = {
  ENFP: {
    meet: '第一次见你，TA 大概已经凑到你脚边转圈了——「你好你好，我们现在是朋友了对吧？」',
    home: '在家也闲不住，跟前跟后当你的小尾巴，你去哪 TA 去哪，连上个厕所都要守在门口。',
    play: '玩起来电量永远满格，球扔出去十次能给你叼回十一次，多的那次是隔壁的。',
    emotion: '开心全写在脸上和尾巴上，难过也藏不住——TA 的情绪，你一眼就读懂。',
  },
  INFJ: {
    meet: '初见时 TA 会先在远处安静观察你，等确认你是「自己人」，才慢慢靠过来，把信任一点点交给你。',
    home: '家里 TA 最爱待在能看见你的角落，不吵不闹，却时时刻刻知道你在哪。',
    play: '玩耍偏文静，比起疯跑，TA 更想和你窝在一起，安安静静地待着也很满足。',
    emotion: '你难过的时候不用说话，TA 会第一个靠过来——TA 总能先一步读懂你的情绪。',
  },
  ESTP: {
    meet: '第一次见面，TA 已经在研究怎么从你这儿薅到好处了，胆大、自来熟，半点不认生。',
    home: '家是 TA 的大型实验场，沙发、鞋子、纸箱，没有 TA 不想拆开看看的东西。',
    play: '玩耍是 TA 的主场，越刺激越来劲，你以为 TA 累了？TA 只是在攒下一波的劲儿。',
    emotion: '情绪来得快去得也快，前一秒还在闹，下一秒就忘了，是个没什么心眼的开心宝宝。',
  },
  ISFJ: {
    meet: '初见时 TA 有点害羞，但只要你温柔一点，TA 很快就把你列进「要好好守护的人」名单。',
    home: '家是 TA 的全世界，规律的作息让 TA 安心，你每天回家的时间 TA 都默默记着。',
    play: '玩耍乖巧不闹腾，TA 更在意你有没有在看着 TA，被你陪着就是最好的游戏。',
    emotion: '不太会用力表达，但 TA 的爱，藏在每一个守在你身边的细节里。',
  },
  ENTP: {
    meet: '第一次见面 TA 就开始打量你和你的口袋了——这人好不好骗？零食藏哪了？TA 心里有数。',
    home: '在家 TA 是个停不下来的发明家，门把手、抽屉、零食罐，没有 TA 破解不了的机关。',
    play: '玩耍最忌重复，同一个游戏玩两次 TA 就嫌无聊，你得不停想新花样才追得上 TA 的脑子。',
    emotion: '高兴了变着法逗你笑，不爽了也会用「小聪明」抗议，情绪从不无聊。',
  },
  INFP: {
    meet: '初见时 TA 安静又有点小心翼翼，在心里悄悄给你打分，确认你是温柔的人，才肯放下防备。',
    home: '在家 TA 常对着窗外发呆，内心戏丰富得像在写诗，偶尔回神蹭蹭你，确认你还在。',
    play: '玩耍不爱激烈的，软软的玩具、安静的陪伴，更合 TA 这颗细腻的心。',
    emotion: 'TA 会因为你一句重话失落一下午，也会因为你一个拥抱开心一整周——你的喜怒，是 TA 的晴雨。',
  },
  ENFJ: {
    meet: '第一次见面 TA 就懂得怎么讨人喜欢，撒娇、卖萌、恰到好处地黏人，谁见了都说乖。',
    home: '在家 TA 是气氛担当，知道什么时候该闹、什么时候该乖，把这个家照顾得明明白白。',
    play: '玩耍时 TA 最会带节奏，照顾你的情绪也照顾自己的快乐，玩得尽兴又不失分寸。',
    emotion: 'TA 总能先读懂你的心情，再用刚刚好的方式让你开心——让你舒服，是 TA 的天赋。',
  },
  ISTP: {
    meet: '初见时 TA 一副爱搭不理的样子，其实在用余光观察你一整天，只是不肯先低头。',
    home: '在家 TA 喜欢有自己的小天地，不用时刻黏着，但你一出门，TA 会假装不在意地守在门口。',
    play: '玩耍走「酷」路线，看似无所谓，真玩起来手脚利落得很，只是不会主动求你陪。',
    emotion: '嘴上口是心非，行动却很诚实——TA 的在乎，藏在那些「假装不经意」的小动作里。',
  },
};

// ③ 相性搭配：最佳拍档（合拍）+ 也聊得来（互补）+ 一句点评。引用的人格名都在 8 型表内。
const COMPAT = {
  ENFP: { best: 'INFJ 温柔守护者', stars: 5, note: '一个热烈一个温柔，你追我陪，绝配。', alsoGreat: ['ISFJ 暖心管家', 'ENFJ 团宠领袖'] },
  INFJ: { best: 'ENFP 社交小太阳', stars: 5, note: 'TA 把你从壳里拉出来，你给 TA 安稳的港湾。', alsoGreat: ['INFP 敏感小诗人', 'ENFJ 团宠领袖'] },
  ESTP: { best: 'ISFJ 暖心管家', stars: 4, note: '一个闯一个守，刚好接得住 TA 的折腾。', alsoGreat: ['ENTP 鬼点子大王', 'ENFP 社交小太阳'] },
  ISFJ: { best: 'ESTP 拆家冒险家', stars: 4, note: 'TA 负责精彩，你负责把日子过暖。', alsoGreat: ['ENFJ 团宠领袖', 'INFP 敏感小诗人'] },
  ENTP: { best: 'INFP 敏感小诗人', stars: 4, note: '鬼马遇上柔软，吵不起来还总被逗笑。', alsoGreat: ['ESTP 拆家冒险家', 'ENFJ 团宠领袖'] },
  INFP: { best: 'ENFJ 团宠领袖', stars: 5, note: 'TA 把你的小情绪都接住，宠成被偏爱的那个。', alsoGreat: ['INFJ 温柔守护者', 'ENTP 鬼点子大王'] },
  ENFJ: { best: 'INFP 敏感小诗人', stars: 5, note: '你最会疼人，TA 最值得被疼。', alsoGreat: ['INFJ 温柔守护者', 'ISFJ 暖心管家'] },
  ISTP: { best: 'ENFP 社交小太阳', stars: 4, note: '高冷遇上自来熟，反差萌拉满。', alsoGreat: ['ISFJ 暖心管家', 'ESTP 拆家冒险家'] },
};

// 取四条倾向轴（已算好展示用字段）；type 不在 8 型内返回 []（优雅降级，只显示身份证主卡）。
function getAxes(type) {
  const arr = AXIS_PCT[String(type || '').trim().toUpperCase()];
  if (!arr) return [];
  return AXIS_META.map((m, i) => {
    const pctLeft = arr[i];                 // 偏左侧标签的百分比
    const fillLeft = pctLeft >= 50;
    return {
      left: m.left, right: m.right,
      pctLeft,                              // 进度条从左填充的百分比
      strongLabel: fillLeft ? m.left : m.right,
      strongPct: fillLeft ? pctLeft : (100 - pctLeft),
      fillLeft,
    };
  });
}
// 取四段小作文（带中文小标题，便于直接渲染）；缺失返回 []。
const ESSAY_TITLES = { meet: '初次见面', home: '居家时光', play: '玩耍时刻', emotion: '情绪表达' };
function getEssays(type) {
  const e = ESSAYS[String(type || '').trim().toUpperCase()];
  if (!e) return [];
  return ['meet', 'home', 'play', 'emotion'].map((k) => ({ key: k, title: ESSAY_TITLES[k], text: e[k] }));
}
// 取相性搭配（含 starArr 供 wxml 循环渲染 star-fill 线性图标，不用 ⭐ emoji）；缺失返回 null。
function getCompat(type) {
  const c = COMPAT[String(type || '').trim().toUpperCase()];
  if (!c) return null;
  const starArr = [];
  for (let i = 0; i < (c.stars || 0); i++) starArr.push(i);
  return Object.assign({}, c, { starArr });
}

// ════════ 性格换过以后，系统替 TA 填的小标签 / 那句话要跟着换 ════════
//   「我不需要时时刻刻黏着你……」——两样都是 ISTP 高冷酷盖自带的。建宠时按当时那一型填进去，后来性格换成
//   ENFP，这两样没跟着换（重测只认「上一型」的默认标签，性格从别的路改过一次，「上一型」就已经不是填标签的那一型）。
// 判据只认「逐字等于某一型自带的那一份」——那是系统替 TA 填的，不是主人挑的。
//   主人自己挑过、删过、加过、写过一个字的，一律原样，绝不替他改。
// 只管显示：主页、朋友主页、性格页三处都走这里，三处一字不差（数据真正改掉要等主人下次测 / 改，见 quiz.js）。
function sameSet(a, b) {
  const x = (Array.isArray(a) ? a : []).map((s) => String(s || '').trim()).filter(Boolean);
  const y = (Array.isArray(b) ? b : []).map((s) => String(s || '').trim()).filter(Boolean);
  return x.length > 0 && x.length === y.length && x.slice().sort().join('|') === y.slice().sort().join('|');
}
// 这组标签是不是某一型自带的那组（顺序不论）；是 → 返回那一型，不是 → null
function personaOfTags(tags) {
  return PERSONAS.find((p) => sameSet(p.tags, tags)) || null;
}
// 显示用的小标签：是别的型自带的那组 → 换成现在这一型的；主人自己的 / 空的 → 原样
function freshTags(type, tags) {
  const own = (Array.isArray(tags) ? tags : []).map((s) => String(s || '').trim()).filter(Boolean);
  const cur = getPersona(type);
  if (!own.length || !cur) return own;
  const from = personaOfTags(own);
  return (from && from.type !== cur.type) ? cur.tags.slice() : own;
}
// 显示用的那句话：是别的型自带的那句（存的时候可能被截短，按开头认）→ 换成现在这一型的；主人自己写的 → 原样
function freshQuote(type, text) {
  const d = String(text || '').trim();
  const cur = getPersona(type);
  if (d.length < 8 || !cur) return d;
  const from = PERSONAS.find((p) => p.quote && p.quote.indexOf(d) === 0);
  return (from && from.type !== cur.type) ? cur.quote : d;
}

module.exports = { PERSONAS, getPersona, hashPersona, resolvePersona, getAxes, getEssays, getCompat, personaOfTags, freshTags, freshQuote };
