// 今日心情 · 唯一事实来源（2026-08-08 从 pages/pet/pet.js 抽出）
//
// 为什么抽出来：新的「改资料」页(pages/card-edit)也要摆同一排心情，而这份表原本写死在
//   pet.js 里。这个项目已经吃过「同一份数据抄了 4 份」的亏（举报理由后端 1 份前端 3 份，
//   直接导致举报入口静默失效整整一个版本）。心情表有四列且彼此耦合(mood 落库 / word 显示 /
//   bubble 配套台词)，抄第二份迟早会漂——所以第二个使用方出现的这一刻就收口。
//
// 去数值化红线：心情只是「今天 TA 是什么心情」一个词，换一下主页气泡和氛围。
//   不存历史、不算连续天数、不打卡、不画曲线、不积分。
//
// 字段：
//   mood   落库值（后端 pets.mood；历史值有中文也有英文如 'sleepy'，不要"顺手统一"——线上有存量）
//   word   界面显示词（朋友主页上那颗「今天 · 慵懒」用的就是它）
//   emoji  只写进 pets.moodEmoji 走后端契约，【绝不渲染到任何界面】（全 App 零 emoji 铁律）
//   bubble 选完这个心情后，宠物头顶气泡换成的那句话
const MOOD_CHOICES = [
  { mood: '开心', word: '开朗', emoji: '😊', bubble: '今天心情超好呀～' },
  { mood: '想你', word: '黏人', emoji: '🥰', bubble: '别走嘛，再多陪陪我～' },
  { mood: '平静', word: '安静', emoji: '😌', bubble: '就这样静静待着，挺好' },
  { mood: 'sleepy', word: '慵懒', emoji: '😴', bubble: '困困的，想找地方躺平' },
  { mood: '好奇', word: '好奇', emoji: '👀', bubble: '那是什么呀？想看看！' },
  { mood: '元气', word: '元气', emoji: '⚡', bubble: '电量满格，今天冲呀～' },
];

// 按落库值找回那一项（拿显示词/气泡用）。找不到返回 null，调用方自己决定怎么兜。
function moodBy(mood) {
  const m = String(mood || '');
  if (!m) return null;
  return MOOD_CHOICES.find((c) => c.mood === m) || null;
}

module.exports = { MOOD_CHOICES, moodBy };
