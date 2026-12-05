// utils/official-pets.js — 官方 3 只示例宠物的【全 App 唯一权威定义】。
// 统一命名/物种/性格，修掉此前各页(home/social/profile/visitor)的错乱：
//   布丁此前一会儿博美一会儿约克夏、奶糖/奶盖混用、性格各页不一致。
// 以首页 home 的定义为准：咪咪(橘白短毛猫)/布丁(博美)/奶糖(约克夏)。
const MEDIA = 'https://your-service.example.com/media';
const V = '?v=14'; // 必须与 pet.js 的 CV 一致！否则社交/访客页拉旧缓存的旧形象(此前停 v4→显示旧黑边/大摸摸版)
//   （2026-10-11 起首页 home.js 用的是另一套 pet-X-hd.webp，它的 V 自己管，不用再跟这里对齐）
const { pickAnim } = require('./petMedia');

// 官方咪咪「会动主页」整套云端透明切片：idle 待机 + 三段互动(摸摸蹭 / 送心心蹦 / 打招呼歪头)。
//   CAT_CV 必须与 pet.js 的 CV 同步(同一批云端文件、靠 ?v 强制刷新缓存)。社交列表头像/访客主页用 idle；
const CAT_CV = '?v=14';
const _catClip = (n) => pickAnim(MEDIA + '/' + n + '.webp' + CAT_CV, MEDIA + '/' + n + '.gif' + CAT_CV);
const CAT_CLIPS = {
  idle: _catClip('pet-cat'), idleGif: MEDIA + '/pet-cat.gif' + CAT_CV,
  feed: _catClip('pet-cat-nuzzle'), // 摸摸 = 蹭
  play: _catClip('pet-cat-bounce'), // 送小心心 = 开心蹦
  talk: _catClip('pet-cat-tilt'),   // 打招呼 = 歪头
};
// 仅咪咪有专属互动切片(博美/约克夏暂只有待机 gif)。返回 null = 该宠物只有待机、点互动不切片。
const ACTION_CLIPS = { 'off-mimi': CAT_CLIPS };
function getActionClips(id) { return ACTION_CLIPS[id] || null; }

const LEGACY_ID_MAP = { mimi: 'off-mimi', puding: 'off-buding', naitang: 'off-naitang' };
function canonicalId(id) { return LEGACY_ID_MAP[id] || id; }

const OFFICIAL_PETS = [
  // quote=访客主页舞台上那句自我介绍（名字/性格下面第三行）
  // scene=该宠物的默认舞台。官方三只统一 'grad:dawn' = 软光舞台（2026-07-19 定：默认不再用森林/卧室实景，
  //   实景只在用户主动换场景时出现；真实用户自己选过的场景不受影响）。
  // mini=从云透明动画抠出的 3D【全身】静帧（列表头像用，和点开主页的 3D 形象一致，不再用写实照/只露头）
  // 性格已对齐到 8 型测试人格（utils/personas.js）：咪咪=INFP 敏感小诗人、布丁=ENFJ 团宠领袖、奶糖=ENTP 鬼点子大王。
  // emoji 与 personas.js 对应人格一致；bespoke quote（每只专属台词）保留，不用通用人格 quote。
  { id: 'off-mimi', name: '咪咪', species: 'cat', breed: '橘白短毛猫', mbti: 'INFP', personaName: '敏感小诗人', tag: '橘白短毛猫 · 敏感小诗人', gif: MEDIA + '/pet-cat.gif' + V, avatar: '/assets/mimi-avatar.png', mini: '/assets/pet-cat-mini.png', quote: '晒太阳和被摸摸，是我的两大事业', bio: '怕吸尘器，却敢和窗外的月亮对视一整晚；满肚子心事，都藏进了打盹的小呼噜里。', scene: 'grad:dawn' },
  { id: 'off-buding', name: '布丁', species: 'dog', breed: '博美', mbti: 'ENFJ', personaName: '团宠领袖', tag: '博美 · 团宠领袖', gif: MEDIA + '/pet-pom.gif' + V, avatar: '/assets/avatar-pomeranian.png', mini: '/assets/pet-pom-mini.png', quote: '今天也想认识新朋友', bio: '走到哪儿都是团宠，谁不开心了都要凑过去贴一贴；嘴上说不累，尾巴早摇成了小风扇。', scene: 'grad:dawn' },
  { id: 'off-naitang', name: '奶糖', species: 'dog', breed: '约克夏', mbti: 'ENTP', personaName: '鬼点子大王', tag: '约克夏 · 鬼点子大王', gif: MEDIA + '/pet-yorkie.gif' + V, avatar: '/assets/avatar-yorkie.png', mini: '/assets/pet-yorkie-mini.png', quote: '别看我小，鬼点子可不少', bio: '个子最小、鬼点子最多，研究过家里每一道柜门；唯独你回家那一刻，乖得像没干过坏事。', scene: 'grad:dawn' },
];

// 便捷：拼「INFP · 敏感小诗人」式的性格串（不含 emoji；含 emoji 的串见 getPetById 的 type）
function personaLine(p) { return [p.mbti, p.personaName].filter(Boolean).join(' · '); }

// 空间场景 key → 背景图（与 pet 房 SCENES 一致）。主人选的 scene 存的是 key，访客主页按此映射出背景图。
//   这里跟着只留 plain；老数据里还留着 home/park/street/playground 的宠物，走下面 sceneBg() 的兜底
//   自动落回简约，不会报错也不会显示空白。
const SCENE_BG = {
  plain: 'grad:dawn', // 纯色渐变舞台：非图片，'grad:' 约定 → 页面渲染 CSS 渐变视图(visitor 已支持)
};
// key 可能是：预设场景 key(目前只有 plain) / 纯色渐变('grad:') / 主人自定义上传背景(公网 http url)。
//   后两者原样返回（渐变由页面渲成 CSS，url 渲成 <image>）；其余（含已撤下的旧 key）一律回退「简约」。
function sceneBg(key) {
  if (key && (/^https?:\/\//i.test(key) || /^grad:/.test(key))) return key;
  return SCENE_BG[key] || SCENE_BG.plain;
}

// 官方宠物「TA 的日常」种子动态（SOCIAL_FEED_PLAN 的 C 层：第一方内容、无 UGC 审核）。
// 🔴 铁律（2026-07-19 官方主页改版）：这里只能放【真实生活照片】，不许放卡通/3D 形象图。
//    卡通形象只出现在顶部互动舞台（avatar/poster/mini），两边分工不能混——混了朋友一眼就觉得假。
//    原始 PNG（每张 2MB 左右）已转成 640 宽 JPEG 进包，原图留档在
// likes=点爱心数、favs=被收藏数（都随动态一起展示，让朋友一眼看出这条有多受欢迎）。
const MOMENTS = {
  // 布丁=博美：真实博美生活照（旧的 buding-daily-*.jpg 是 AI 场景图，已换掉）
  'off-buding': [
    { id: 'pud1', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-sofa-v1.jpg', text: '窗边的阳光刚刚好，晒得我都要化啦',   time: '今天 15:20', likes: 28, favs: 6 },
    { id: 'pud2', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-park-v1.jpg', text: '公园里又交到三个新朋友，先贴贴',       time: '昨天',      likes: 16, favs: 3 },
    { id: 'pud3', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-cafe-v1.jpg', text: '在咖啡馆当了一下午团宠，谁来都先撒娇', time: '前天',      likes: 9,  favs: 2 },
  ],
  // 奶糖=约克夏：真实约克夏生活照（旧的 naitang-daily-*-yorkie-v1.jpg 偏卡通，全站已换掉，含 social-demo）
  'off-naitang': [
    { id: 'nai1', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-home-ball-v2.jpg',   text: '把纸团研究了半天，发现新玩法', time: '今天 18:40', likes: 21, favs: 5 },
    { id: 'nai2', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-park-clover-v2.jpg', text: '研究了一下午这片草地的秘密',   time: '昨天',      likes: 13, favs: 3 },
    { id: 'nai3', img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-street-route-v2.jpg', text: '在街角发现一条新路线，已记下', time: '前天',      likes: 7,  favs: 1 },
  ],
  'off-mimi': [
    { id: 'mim1', img: '/assets/mimi-real-sun.jpg',  text: '找到一整块阳光，摊平了晒个够',   time: '今天 10:20', likes: 34, favs: 8 },
    { id: 'mim2', img: '/assets/mimi-real-face.jpg', text: '听见你回来的动静，眼睛一下就亮了', time: '昨天',      likes: 26, favs: 6 },
    { id: 'mim3', img: '/assets/mimi-real-cozy.jpg', text: '窝进软软的被子，把小心事都藏好',   time: '前天',      likes: 18, favs: 4 },
  ],
};
// 官方伙伴「动态」的唯一数据源＝上面这份精选真实照片（不再走后端 getPetPosts，避免和主页展示两套内容）。
//   返回克隆（liked/faved:false，调用方本地点赞收藏不污染常量）。主页只在「动态」摘要里露最新一条，
//   点「全部 N 条」进 pet-daily 时间线看全部——两处同一份数据，不再有单独的「TA 的日常」宫格。
function getMoments(id) {
  return (MOMENTS[canonicalId(id)] || []).map((m) => Object.assign({ favs: 0 }, m, { liked: false, faved: false }));
}
// 把「动态」映射成 pet-daily 时间线要的帖子形状（images 数组 + timeText + likes/favs）。id 前缀非 pd-，
//   但官方动态没有后端详情页 → pet-daily 点开走「看大图」兜底（见其 onTapPost 对 pd-/无真实帖的判断）。
function momentsAsPosts(id) {
  return getMoments(id).map((m) => ({
    id: 'pd-off-' + m.id, images: [m.img], title: m.text, text: m.text,
    timeText: m.time, likes: m.likes || 0, favs: m.favs || 0, aigc: false, official: true,
  }));
}

// 官方宠物的【只读主页】内容 —— 全 App 唯一出处。
//   为什么集中在这儿：朋友主页(visitor)不许按 petId 散落判断（改一句文案要翻三个文件＝迟早不一致）。
//   真实用户的主页仍走主人自己装修的 homeBlocks，与这里互不影响。
const CARDS = {
  'off-buding': {
    photo: { img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-sofa-v1.jpg', caption: '窗边的晒太阳时光' },
    mood: '阳光小队长',
    whisper: '遇见新朋友，是今天的大事',
    tags: ['社交小能手', '依赖主人', '晒太阳冠军'],
  },
  'off-naitang': {
    photo: { img: 'cloud://prod-example.7072-prod-example-0000000000/mp-assets/daily-home-ball-v2.jpg', caption: '纸团大作战' },
    mood: '正在憋新主意',
    whisper: '别看我小，鬼点子可不少',
    tags: ['研究员', '小小冒险家', '回家就装乖'],
  },
  'off-mimi': {
    photo: { img: '/assets/mimi-real-face.jpg', caption: '柜子上的秘密基地' },
    mood: '正在晒太阳',
    whisper: '窗外的月亮，好像在和我说话',
    tags: ['窗边观察员', '午后打盹', '慢熟小朋友'],
  },
};

// 官方主页的摆法：与视觉稿一致且三只完全一致——照片故事 / 性格（上排两高块）、心情 / 悄悄话（中排两小块）、标签（整行）。
//   ⚠️ 只描述「怎么摆」，内容由下面的 ctx 现算 —— 和真实用户主页走的是同一个解析器(utils/pet-blocks.resolveBlocks)，
//      所以官方卡和用户卡的材质、圆角、光效永远一模一样，改一处两边同时变。
const CARD_LAYOUT = [
  { id: 'ob-photo', type: 'photo', size: 's12' },
  { id: 'ob-persona', type: 'persona', size: 's12' },
  { id: 'ob-mood', type: 'mood', size: 's11' },
  { id: 'ob-say', type: 'declaration', size: 's11' },
  { id: 'ob-tags', type: 'tags', size: 's21' },
];

// 给 visitor 页用：官方宠物的主页「布局 + 实时字段」，直接喂 petBlocks.resolveBlocks。
//   返回 null = 不是官方宠物（照旧走后端 homeBlocks）。
function getCardData(id) {
  const key = canonicalId(id);
  const p = OFFICIAL_PETS.find((x) => x.id === key);
  const c = CARDS[key];
  if (!p || !c) return null;
  return {
    layout: CARD_LAYOUT.map((b) => (b.type === 'photo'
      ? Object.assign({}, b, { img: c.photo.img, title: c.photo.caption })
      : Object.assign({}, b))),
    ctx: {
      persona: { type: p.mbti, name: p.personaName },
      moodWord: c.mood,
      declaration: c.whisper,
      tags: c.tags,
    },
  };
}

// 同一只宠物的透明动画形象：iOS/工具→webp(软边)、安卓→gif。由云 gif 地址推出同名 webp。
function petAnim(p) { return pickAnim(p.gif.replace('.gif', '.webp'), p.gif); }

// 按 id 解析官方示例宠物 → 访客主页可直接消费的形状（本地直出，不依赖后端是否种过这几只）。
// 返回 null 表示不是官方示例（交给后端公开接口当真实用户主页处理）。
function getPetById(id) {
  const p = OFFICIAL_PETS.find((x) => x.id === canonicalId(id));
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    persona: { type: p.mbti, name: p.personaName, emoji: p.emoji || '' },
    type: personaLine(p), // 「INFP · 敏感小诗人」访客主页直接显示(零 emoji 红线,不带表情)
    quote: p.quote || '',
    bio: p.bio || '', // P0-4 灵魂小传（官方 3 只固定写好；访客主页展示）
    avatar: (getActionClips(p.id) || {}).idle || petAnim(p),       // 会动透明待机形象（咪咪用 v9 整套切片同款待机）
    avatarFallback: (getActionClips(p.id) || {}).idleGif || p.gif, // webp 加载失败回退云 gif（也透明）
    poster: p.avatar,         // 静态兜底头像
    mini: p.mini || '',       // 和待机会动图同构图的全身首帧（包内）：朋友主页底层先摆它，会动图下好淡入，不跳（2026-10-14）
    bg: p.scene,              // 该宠物的场景背景（每只不同）
    clips: getActionClips(p.id), // {idle,feed,play,talk} 或 null：访客页点互动切到对应动作切片（仅咪咪有）
    // 「TA 的日常」种子动态（克隆并加 liked:false，调用方可本地点爱心而不污染常量）
    moments: (MOMENTS[p.id] || []).map((m) => Object.assign({}, m, { liked: false })),
    official: true, // 朋友主页据此显示「官方伙伴」标、并隐去 AI 角标/编辑控件
  };
}

module.exports = {
  OFFICIAL_PETS, personaLine, getPetById, canonicalId, petAnim, sceneBg, SCENE_BG,
  getActionClips, CAT_CLIPS, getCardData, getMoments, momentsAsPosts,
};
