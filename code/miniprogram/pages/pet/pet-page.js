// 首页（宠物房）的页面逻辑 —— 2026-10-19 起从 pet.js 原样挪出来当共用模块（1.4.1 底栏改成微信原生标签）。
//   注册它的有两个路由：pages/pet/pet（底部「首页」标签页）和 pkg-social/pet-view/pet-view（家人视角 / 官方示例房，非标签页——
//   标签页不能 navigateTo，也不该被「看别人家那只」顶掉主人自己那只）。两边 Page() 的是同一份定义，这里不自己注册。
//   app.json 开着 lazyCodeLoading：首页代码不一定先加载过，所以不能靠「借首页已经注册好的那份」，只能拆出来各自 require。
// 宠物房 sc-pet · 数据驱动还原
// 先接 /api/me 拿真实宠物（咪咪）数据，再按 DESIGN_TOKENS 渲染。
// 无宠物时回退内置 DEMO（仅为可视化），数据绑定路径一致。
const api = require('../../utils/api');
const { ASSET_BASE } = require('../../utils/tokens');
const { track } = require('../../utils/track');
const { FAMILY_UI_ENABLED } = require('../../utils/build-flags'); // 家人一起养界面总开关（2026-10-07 提审闸）
const store = require('../../utils/store');
const tabNav = require('../../utils/tab-nav'); // 底部四个标签怎么去（2026-10-19 · switchTab + 意图），见该文件
const personas = require('../../utils/personas');
const { resolvePersona } = personas;
const { lightTap } = require('../../utils/haptics');
const hookUtil = require('../../utils/assistant-hook'); // AI 助手入口活台词(SPEC §6 次入口·轻气泡)
const { demoPetPosts } = require('../../utils/social-demo'); // 日常照九宫格兜底真照(仅开发/体验版预览)
const petBlocks = require('../../utils/pet-blocks'); // 主页装修积木块解析（布局+实时字段→展示块，owner/visitor 共用）
// 命名成 benchUtil 而不是 benchBlocks：data.benchBlocks 是页面状态字段，两者同名会互相遮蔽，看着像 bug。
const benchUtil = require('../../utils/bench-blocks');
// 走丢求助的「还开着吗 / 什么时候自动关」——与资料页共用一份，别在这儿另算（见该文件抬头）。
const lostWin = require('../../utils/lost-window'); // 工作台工具块解析（T-HOME 刀1，只读默认三块，见该文件抬头注释）
const petRecords = require('../../utils/pet-records'); // 首页写记录复用档案页同一套写入保护，见该文件抬头注释
const pageCache = require('../../utils/page-cache'); // 家人版首页「先摆上一次的」+ 回来时打卡格要不要重拉（2026-10-14 页面加载提速）
const fieldChips = require('../../utils/field-chips'); // 周期/下次到期日的唯一算法出处（幼宠联苗 21 天那条特例活在里面）
const petSkills = require('../../utils/pet-skills'); // 会的本领：清单 / 图标 / 最多 3 样 / 「我会X哦」（主人主页、照护卡、朋友主页三处共用）
const subscribeUtil = require('../../utils/subscribe'); // 微信一次性订阅：在用户手势里顺手攒推送额度
// 上传前压图【全 App 唯一入口】：必须压到云调用扛得住的 base64 大小，否则 -606001 传不上去（见该文件抬头血泪坑）
const { compressForUpload } = require('../../utils/img-upload');
const imgUpload = require('../../utils/img-upload'); // MAX_B64：判断「够小就原样发」保住透明通道
const imgCheck = require('../../utils/img-check'); // 图片内容安全闸：违规当场提示用户、不让发出去（微信审核 3.2）
const inboxUnread = require('../../utils/inbox-unread'); // 左上铃铛的淡紫小点（问候未读，60 秒缓存全 App 共用）
const petBubble = require('../../utils/pet-bubble'); // 头顶那句话：挑家里真发生的事（首页 F3）
// 挂上身份牌送的动作能做哪几样（和后台 lib/pet-unlock.js ANIM_SKILLS_BY_SPECIES 同一张表；只有猫狗）。
//   这张买牌半屏只是「送你什么」的预览，不摆转圈（后台对普通用户也不给，lib/skill-gate.js skillSpinOpenFor）。
const TAG_GIFT_SKILLS = { dog: ['握手', '击掌', '趴下'], cat: ['握手', '击掌'] };
const A = ASSET_BASE;

// ── E7 首页（2026-10-11）用到的几样小东西 ──
// 打卡格的图标 / 句子 / 卡片和明细怎么显示：G1（2026-10-12）起挪进 utils/checkin-view.js（首页、明细、最近 7 天页共用）。
const ckView = require('../../utils/checkin-view');
const shareUtil = require('../../utils/share'); // 家人版首页给不点名的兜底卡（排 bug 5-5）
const CHECKIN_UI = ckView.UI;
// 日常流的时间 / 谁能看那几样小工具随日常挪去了 pages/daily（10-12 先在 pkg-social，10-19 底栏改造挪进主包）（首页 F，2026-10-12）。

// 版本判定：仅开发/体验版给「日常照九宫格」兜底示例真照；正式版严格只显真实已发布内容。
let _petEnv = 'release';
try { const _pa = wx.getAccountInfoSync && wx.getAccountInfoSync(); _petEnv = (_pa && _pa.miniProgram && _pa.miniProgram.envVersion) || 'release'; } catch (e) {}
const P_ALLOW_DEMO = _petEnv !== 'release';

// 去数值化（CLAUDE.md v2 红线）：心情用情绪词，不用分数；不展示亲密度/连续天数/奖励。
const MOOD_WORD = { happy: '开朗', 开心: '开朗', calm: '安静', 平静: '安静', miss: '黏人', 想你: '黏人', sleepy: '慵懒' };
// 宠物对主人说的话。铁律：**只准说 TA 自己和你**——不许评论界面/背景/功能，
//   不许暴露机制（"我是 AI""生成"），不许 emoji。随机取一句当初次见面的第一句。
const BUBBLES = [
  '有阳光的地方就有我',
  '摸摸我嘛～ 我超乖的',
  '你回家的脚步声，我第一个听见',
  '今天也在等你呀',
  '我把最好看的一面留着给你看',
  '你不在的时候，我睡了好久',
  '要不要看看我今天做了什么',
];

// 今日心情候选已抽到 utils/moods.js（2026-08-08）：新的「改资料」页也要摆同一排，
//   两处各存一份迟早漂（本项目吃过「同一份数据抄 4 份」的亏）。去数值化红线与字段含义见该文件抬头。
const { MOOD_CHOICES } = require("../../utils/moods");

const PROFILE_DEFAULT = {
  sex: '',
  birthday: '',
  weight: '',
  sterilized: '',
  vaccine: '',
  allergies: '',
  medication: '',
  food: '',
  toilet: '',
  fears: '',
  comfort: '',
  ownerPhone: '',
  vet: '',
};
const PROFILE_LIMITS = {
  sex: 12,
  birthday: 20,
  weight: 20,
  sterilized: 20,
  vaccine: 80,
  allergies: 120,
  medication: 120,
  food: 160,
  toilet: 160,
  fears: 120,
  comfort: 120,
  ownerPhone: 40,
  vet: 100,
};
function normalizeProfile(profile) {
  const src = profile && typeof profile === 'object' ? profile : {};
  const out = Object.assign({}, PROFILE_DEFAULT);
  Object.keys(PROFILE_DEFAULT).forEach((k) => {
    out[k] = String(src[k] || '').trim().slice(0, PROFILE_LIMITS[k] || 80);
  });
  return out;
}

//   原来 4 张实景图(家里/公园/街区/游乐场)本就只有 304–435px 宽、真机 3x 屏拉伸后是全 App
//   面板从此只有「简约」+ 用户自己传过的背景 + ＋传一张，不再提供糊图。
//   4 张 scene-*.jpg 已从主包删除（省包体积，参考 PROJECT_STATUS「主包 2MB 硬上限」经验）。
//   name = 缩略图面板里图片下面那两个字；label = 别处要整句时用。
const SCENES = [
  { key: 'plain', bg: 'grad:dawn', name: '简约', label: '简约 · 纯色渐变，只看 TA' }
  // ⚠️ 'plain' 是默认舞台 → 它自带的台词就是【每个用户初次进来必见的第一句】。
  //   原来写的是「干净背景，更衬我吧～」——那是宠物在评论我们的界面设计，不是在跟主人说话，
  //   违反文案铁律（是那只宠物在跟主人说话，我们不在场）。去掉 bubble 字段 → 回落到 BUBBLES 那池真正的台词。
];
// 唯一的内置场景，也是没选过场景的人的默认舞台。
//   ⚠️ 只作"没选过"时的默认：用户自己选过的场景、上传过的自定义背景一律不覆盖（见 applyPet）。
const DEFAULT_SCENE_KEY = 'plain';

// 云托管 /media（透明动画 webp + gif + 静态资源）。?v 缓存版本号，换图时递增。
const MEDIA = 'https://your-service.example.com/media';
const { pickAnim } = require('../../utils/petMedia');
const clipPlayer = require('../../utils/clip-player'); // 动作片：计时从片子露出来起、按它自己的长度；第二次点用本机新文件从头放（2026-10-19）

// 官方咪咪「会动主页」透明动画切片（云托管 /media，iOS→webp 软边 / 安卓→gif）：
//   idle = 无缝循环待机；feed/play/talk = 摸摸(蹭)/玩耍(蹦)/呼唤(歪头) 三段互动切片。
//   ?v 缓存版本号，换素材时递增。互动切片需后端部署到 /media 后生效；未就绪时点按自动回退 idle（不空白）。
// ?v=7：2026-06-26 三段互动切片(摸摸/玩耍/呼唤)重做成「同构图 + 锁翠绿眼 + 动作温柔不跳」并替换 media/，
//   升版本号强制各端重新拉取新切片(否则读到旧的黄眼/忽大忽小缓存)。换素材时继续递增。
const CV = '?v=14';
// 每个动作各留一份 GIF 地址：GIF 在 iOS/安卓/开发者工具各端都能动。webp 在部分真机「加载失败/解码不了」时，
//   onIdleAnimError 先降级到这份 GIF（各端都动），再不行才退静态图 → 修「真机显示 png 不会动」的根因。
const CAT_GIF = {
  idle: MEDIA + '/pet-cat.gif' + CV,
  feed: MEDIA + '/pet-cat-nuzzle.gif' + CV,
  play: MEDIA + '/pet-cat-bounce.gif' + CV,
  talk: MEDIA + '/pet-cat-tilt.gif' + CV,
};
// 平台优先：iOS→webp(软 alpha 边最柔) / 安卓·开发者工具→gif。失败时由 onIdleAnimError 兜到 CAT_GIF。
const CAT_ANIM = {
  idle: pickAnim(MEDIA + '/pet-cat.webp' + CV, CAT_GIF.idle),
  feed: pickAnim(MEDIA + '/pet-cat-nuzzle.webp' + CV, CAT_GIF.feed),
  play: pickAnim(MEDIA + '/pet-cat-bounce.webp' + CV, CAT_GIF.play),
  talk: pickAnim(MEDIA + '/pet-cat-tilt.webp' + CV, CAT_GIF.talk),
};
// 互动切片(摸摸蹭/玩耍蹦/呼唤歪头)2026-06-26 已重做成「与 idle 同构图 + 锁翠绿眼 + 动作温柔不跳」并替换 media/(?v=7)，
//   故开关打开：点互动切到对应专属动作切片，约 3.2s 后无缝回 idle。
//   ⚠️ 依赖：新切片须已部署到云托管 /media(push→重建)，否则 ?v=7 拉不到新文件→onIdleAnimError 回退 idle(不空白但无专属动作)。
const USE_ACTION_CLIPS = true;
// 一段本领切片播多久再切回待机。切片＝5 秒素材经 boomerang 正放+倒放 ≈10 秒一轮，
//   所以停在 10 秒＝整整一轮跑完、画面回到起始姿态那一刻再切，接缝无感（和官方咪咪那条同一个道理）。
//   ⚠️ 改出片时长（--dur）就要同步改这里，否则会在动作中途被截断。
// 会动版生成次数上限(成本闸门)：每只宠物最多生成几次,到上限按钮消失。
//   后端 api/genai/video.js 是权威闸门(原子计数,超限拒,按内测码分级见 lib/quota.js)；此处仅 UI 同步隐藏按钮。
//   真实上限由 /api/me 返回的 videoGenLimit 决定(default 码=2、dev 码=无限以 9999 表示)，存到 this._videoLimit。
//   ⚠️ 不再前端认 DEMODEV 给 9999(脆弱)——dev 无限已由后端 dev 档接管。下方常量仅作拿不到后端额度时的兜底默认。
const VIDEO_LIMIT_FALLBACK = 1; // 与 free 档真实上限(lib/quota.js video:1)对齐——/api/me 失败时宁可少显不虚高，别让按钮可点却被后端拒
const GEN_VIDEO_POLL_MS = 5000;
const GEN_VIDEO_MAX_POLLS = 120;
//   只有这一个样本，所以说「大约 20 分钟」、不编范围；以后样本多了再改成范围。
//   弹层底下那句（pet.wxml .mk-foot）和「学着呢」那颗的 toast 都用这一个数，改一处两处一起改（test-flicker-entry-1019 守着）。
const SKILL_MAKE_MINUTES = '20';
function genVideoElapsedText(startedAt) {
  if (!startedAt) return '刚开始';
  const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (sec < 55) return '刚开始';
  return '已等 ' + Math.max(1, Math.floor(sec / 60)) + ' 分钟';
}
// 三个互动按钮各自的台词池（摸摸/玩耍/呼唤）：每组 2-3 句随机轮换、不连续重复同一句，
//   让 TA 不再永远只说一句（借鉴 H5 PET_REACT.lines）。台词纯文字零 emoji（UI_ICON_PLAYBOOK 铁律；
//   旧「emoji 只出现在气泡里」的豁免已作废——气泡 DOM 修复可见后一并清掉）。
const ACT_REACTS = {
  feed: ['蹭蹭你~ 最喜欢你啦', '你手心好暖，再摸摸~', '摸摸头，我就乖了'],
  play: ['一起玩！我超有活力的', '今天好有精神，冲呀～', '把球扔过来呀！'],
  talk: ['嗯？你在叫我吗~', '有阳光的地方就有我', '你的脚步声，我听见啦'],
};
// 待机「自言自语」台词池：14s 没人理 TA 时自己冒一句（比互动台词更慵懒、自然），配合微动作像「活着」。
const IDLE_SAYS = ['歪头看你，在干嘛呀～', '尾巴尖轻轻扫过地板~', '打了个哈欠，有点困', '晒着太阳，发会儿小呆', '咦，那是什么声音？'];

// ——「TA 会的把戏」技能系统 · Phase 1（纯前端框架 · 零后端零成本）——
//   不是升级打怪攒积分（去数值化红线）。Phase 1 只做右排框架：2 个免费基础把戏（点→复用现有 react/切片动画，
//   走 onAct 原逻辑）+「教新把戏」占位（敬请期待，先让用户感知"技能"概念）。Phase 2 才接生成 + 扣券（lib/quota）。
const BASIC_TRICKS = [
  { slot: 'nuzzle', act: 'feed', name: '撒娇', icon: '/assets/icons/heart.svg' },
  { slot: 'bounce', act: 'play', name: '蹦跳', icon: '/assets/icons/paw.svg' },
];
//   这是 SPECIAL_TRICKS 占位列的替身：占位列 2026-08-06 提审前收起、08-08 连入口一起删，
//   原因是「一列带锁标的未实现功能」既踩了文案铁律（敬请期待/暂未开放），也等于对审核员
//   自陈功能不完整。现在换成**意向登记**——点一下就真上报一条 trick_wish（复用早已部署的
//   /api/events，零后端零部署），跟商城「我想要这个」同一套做法（那套已过审跑通）。
//   好处不只是"让用户知道有这个功能"：Phase 2 开工时，先做票数最高的那个动作，不靠猜。
//   招牌动作用主人自己在主页里填的那句做个性化（撞名则不覆盖，避免两颗一样的 chip）。
const WISH_TRICKS = [
  { slot: 'tilt', name: '歪头杀', icon: '/assets/icons/star.svg' },
  { slot: 'spin', name: '转圈圈', icon: '/assets/icons/refresh.svg' },
  { slot: 'heart', name: '比心', icon: '/assets/icons/heart.svg' },
  { slot: 'hi', name: '打招呼', icon: '/assets/icons/message.svg' },
  { slot: 'signature', name: '招牌动作', icon: '/assets/icons/crown.svg' },
];
const WISH_TIP_IDLE = '点一下，TA 就先练这个';
const WISH_TIP_DONE = '记下了 · TA 先练这个';
//   一句"记下了"却关掉面板就忘 = 又一种"假的已保存"，比不给这个功能更伤信任。
//   存本地、按宠物分开（一家养两只，各自练的不一样）；上报 /api/events 那条是给我们做优先级排序的，
//   两者各干各的：埋点管统计，本地这份管"用户下次打开还看得见自己选过什么"。
const WISH_STORE_KEY = 'mm_trick_wish';           // { [petId]: ['heart','spin'] }
function readWish(petId) {
  try {
    const all = wx.getStorageSync(WISH_STORE_KEY) || {};
    const v = all[petId || '_local'];
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}
function writeWish(petId, slots) {
  try {
    const all = wx.getStorageSync(WISH_STORE_KEY) || {};
    all[petId || '_local'] = slots;
    wx.setStorageSync(WISH_STORE_KEY, all);
  } catch (e) {}
}
// 这组把戏的展示开关。〔一天之内翻过两次，把来龙去脉写清，别再来回改〕
//      分组标签**（`teachTopGrp` / 「TA 还在学」）。上午翻车的真因不是"露出未完成功能"，而是
//      **没有任何标记，用户默认点了就该得到它**；一旦分组说清"这些 TA 还在学"，期待就对齐了。
//      产品没做完，也是 2026-08-06 提审前把这排收起来的原因（一列"未上线"＝对审核员自陈功能不完整）。
//      正解＝把它读成宠物的状态：**「TA 还在学」**——不揭穿魔法、还正好是品牌语气。
//   ⚠️ 合进**提审包**那条线时，先把这里改回 false：审核员按一颗"还在学"的把戏、只得到一句
//      "还在练"，仍有被判功能不完整的余量。体验版（调研）开着没问题。
const TRICK_WISH_OPEN = true;

const DEMO_PET = {
  id: 'mimi',
  name: '咪咪', mood: '开心', moodEmoji: '😊',
  avatar: '/assets/mimi-avatar.png', // 顶栏小头像（200px 圆头照）；使用包内实际存在的小头像，避免上传版 500。
  // 静态底图：与待机动画同源同构图的透明全身首帧（440px，本地打包）→ 进房秒显、会动图加载好淡入盖上时几乎无感。
  //   ⚠️ 别退回用 avatar 当底图：那是个头像特写，铺到舞台上会先闪一颗大头再变全身。
  poster: '/assets/pet-cat-mini.png',
  idleAnim: CAT_ANIM.idle, // 待机=无缝循环
  idleAnimGif: CAT_GIF.idle, // webp 真机加载失败时降级到这份 GIF（各端都能动），再不行才退 avatar 静态图
  // 官方咪咪人格（与 utils/official-pets.js 对齐到 8 型：INFP 敏感小诗人）。官方试玩房不显示「测一测」钩子。
  persona: { type: 'INFP', name: '敏感小诗人', emoji: '🌸' },
  // 官方试玩房：给几项内容，让「主页装修」区默认摆得好看（只读展示，不落库）
  declaration: '晒太阳和被摸摸，是我的两大事业',
  signatureMove: '歪头杀',
  tags: ['黏人', '爱晒太阳', '小馋猫'],
  todayState: { mood: 'happy' },
};

// 「是不是同一张图」只看图片本体，不看 ?查询串 / #锚点——与后端 api/pets/index.js imageIdentity 同一口径
//   （候选页重试会给同一张图拼 ?t=<时间戳>，按整串比会把同一张当成两张）。
//   2026-09-19 起三处要比「这两张是不是同一张」：换回上一版（petroom-6）、会动版存回前（M-LOOK-VIDEO）、补发建宠前查重（create-6）。
function imgId(u) {
  const s = String(u == null ? '' : u).trim();
  const cut = s.search(/[?#]/);
  return cut < 0 ? s : s.slice(0, cut);
}
// 后端改字段时要过文字内容检查的字段（api/pets/[petId].js 的 patchTexts）。
//   petroom-8（2026-09-19）：这些字段被判「内容不能用」＝再补推一万次也过不了，不能进「稍后自动补上」的队列；
//   补推时也要各发各的，别让其中一句被拦、把同批别的改动一起拖住。
const TEXT_CHECKED = { name: 1, declaration: 1, signatureMove: 1, bio: 1, breed: 1, color: 1, tags: 1, persona: 1, personaName: 1, personaTagline: 1, profile: 1, homeLayout: 1 };
// create-6（2026-09-19）：候选页「没保存上 → 先去看看」时另存的那次完整建宠请求（候选页那一侧由 candidate.js 写）。
const PENDING_CREATE_KEY = 'mm_pending_create';
// 会动版是照「抠图没抠成」的白底图（存储键 -raw）做的：后台自愈补抠会把 image_url 换成透明那张，
//   样子没变、地址变了——这种不算「换了样子」（见 _pollVideo 存回前那道比对）。
const RAW_IMG_RE = /-raw\.(png|jpe?g|webp)(\?|#|$)/i;

const PET_PAGE = {
  data: {
    safeTop: 20,
    capsuleReserve: 96, // 顶栏右侧给微信胶囊让出的横向空间（onLoad 按真实胶囊位置算）
    // ── E7 首页（2026-10-11）· 首页 F（2026-10-12：撤了面板三档 / 左右滑 / 小点 / 日常流）──
    bellDot: false,        // 问候有新的 → 左上铃铛上一颗品牌淡紫小点（不做红色、不显示数字）
    checkins: [],          // 今天的打卡格 [{kind,label,icon,done,mine,who,time,sub,busy}]；后台没这个接口时空 → 整排不出现
    checkinSettings: null, // 编辑顺手记时「每天打卡」那段开关（只有主人拿得到）[{kind,label,icon,on,note}]
    ckUndo: null,          // 记完底部 5 秒那条 {kind,entryId,text}（G1）
    ckAsk: null,           // 喂饭 / 喂药一小时内有人记过，再点先问一句 {kind,line}（G1）
    ckDetail: null,        // 「明细 ›」半屏 {kind,title,rows,others}（G1 · checkin-view.detail）
    famSet: null,          // 家人版「我和 TA」半屏 {due}（排 bug 5-8）
    tagToast: '',          // 扫空白牌建好档第一次落地：「这块身份牌已经是 TA 的了」
    talkUrl: '',           // 底部紫钮「和 TA 说」的落点（空＝主人自己的聊天页）
    inTab: false,          // 这一页是不是底部「首页」标签页（pages/pet/pet）；家人视角 / 示例房走 pkg-social/pet-view＝false（2026-10-19）
    factLine: '',          // 头顶气泡正在说的那件家里真事（utils/pet-bubble.js 挑的）；bubble 等于它时右边小字＝factGo
    factGo: '',            // 那件事点了去哪（「问候 ›」「日常 ›」…；本领那条是空：点了 TA 当场做一遍）
    talkGo: '聊聊 ›',      // 平常话右边那行小字：主人「聊聊 ›」、家人「问问 TA ›」（朋友预览不摆）
    skillBuyOn: false,     // 没绑牌的猫狗：本领列最下面照样摆「做成动作」，点开是买牌半屏（首页 F2）
    showTagBuy: false,     // 「挂上身份牌，TA 就会动」半屏
    tagBuySkills: [],      // 那张半屏里送的 2 段动作 [{label,icon}]（10-19 起 3 → 2）
    dueStrip: null,        // 首页 F2：7 天内到日子的那件（整条紫色 +「做完了」），浏览态从网格里拿出来单独摆
    nextOn: false,         // 顺手记里有「接下来」这一格（主人没删）→ 摆那张小列表
    nextList: [],          // 「接下来」最多三件 [{id,kind,name,date,when,sub,fresh}]
    // 把本领做成动作（E7 E①–E④）
    skillMakeOn: false,    // 本领那列上面摆不摆「做成动作」小胶囊（_skillRailState 算）
    skillStuck: false,
    skillLearning: false,  // 正在学：右排是「学着呢」那几颗，不摆加本领 / 改本领
    showSkillMake: false,  // E② 半屏
    skillMakeOpts: [],     // [{label,icon,on}]（选中态挂在每项自己身上，wx:for 老坑）
    skillMakeN: 0,
    skillMakeMax: 3,
    skillMakeSub: '',
    skillMakeTip: '',
    dailyPosts: [], // 「TA 的日常」全部动态（装修 photo 块的图从这取；后端 /api/posts?petId；开发版兜底示例真照）
    dailyTotal: 0, // 有图公开/审核中动态条数（喂「我的记录」收起行显隐；口径与 pet-daily 全量不同，故行内不显数字）
    hasLogs: false, // 本地有私密动态 → 只写过私密动态的用户也进入「我的记录」时间线（入口现收在头像管理面板）
    petdataSub: '体重 · 疫苗 · 身体记录', // 「TA 的档案」行活副文案：疫苗/驱虫快到期时换成提醒
    petdataDue: '', // 头像管理面板「TA 的健康」行右侧暖橙到期胶囊文案（如「疫苗还有 3 天」）；无到期时空、不显示
    // 白卡顶部两行（2026-07-26）：一屏之内看得到「TA 是谁」和「TA 最近怎么样」，
    //   不必再穿五层进养宠数据。三个都为空 → 整行不渲染（见 _identityStatus 的空态纪律）。
    // 「主页上的 TA」半屏（名字/招牌动作/灵魂小传）已随 T-HOME 刀2（2026-07-29）删除：
    //   名字改成舞台上点名字直接跳写字页(见 .hc-name catchtap="onEditName")；灵魂小传本来就能
    //   摆进主页画布、跟悄悄话/性格一样点块就能改，不需要第二条写入路径；招牌动作本轮不给编辑
    // ──「TA 的样子」半屏（点舞台「AI 生成」角标打开）：重新画一版 / 教新把戏 ──
    showLook: false,
    stageTags: [],     // 舞台第四行「TA 的小标签」（前 3 个；与朋友那边一字不差）
    identityLine: '',  // 「博美 · 3 岁 · 男孩子」（品种为空时首段回落物种大类，与访客主页同口径）
    identitySolo: false, // ≥2 段才配独占一行；只剩 1 段时并进性格行，不给孤词一整行（**只有朋友视角态在用**，见 wxml）
    // 舞台第三行「一句自我介绍」（2026-08-08）：主人写过的那句 > 用真实字段拼的一句真话 > 一句可以点的邀请。
    //   introInvite=true 表示现在显示的是那句邀请（只换颜色，不换结构）。绝不出现「AI 猜的 / 暂无 / 敬请期待」。
    introLine: '',
    stageQuote: '',   // 朋友视角预览那一行（主人写的那句；别的型自带的按现在这一型显示，见 _introText）
    introInvite: false,
    // 多宠：点舞台左上头像要不要跟一枚向下箭头 + 弹切宠半屏。/api/me 回包后才知道，默认按「只有一只」走
    //   （单宠点头像＝直接进档案，不弹一个只有一只的列表）。
    multiPet: false,
    petList: [],       // [{id,name,avatar}]，来自 /api/me 的 pets[]
    petPickList: [],   // 打开半屏那一刻按当前这只算好 on 标记的副本（wx:for 项的选中态必须自带，不查外部数组）
    showPetPick: false,
    // 家人一起养（2d·Seg B）：我一起照顾的别人家宠物。切换半屏里单独一组「一起照顾的」，点了进家人主页。
    //   myCoRaisedPets 只给 petId/称呼，没名字头像 → 名字头像用 familyForPet 现拉（通常就一两只）。
    coRaised: [],      // [{id,name,avatar}]，_loadCoRaised 填
    coPickList: [],    // 打开半屏时的副本
    // statusWeight/statusDue（近况行专用）已随 T-HOME 刀1（2026-07-29）删除：
    //   唯一消费者 .home-recent 被工作台「体重」「接下来」两块接住，见 utils/bench-blocks.js。
    videoLimit: VIDEO_LIMIT_FALLBACK, // 会动版次数上限(教把戏面板兜底行判定用；applyPet 按后端权威值刷新)
    loading: true,
    isDemo: false,
    // 抠图没抠成的白底图（存储键带 -raw；抠成的是 -a）。fail-open 的产物：
    //   抠图服务缩容到 0 撞冷启动 / 没配 / 抠出来不是 AI 结果 → 宁可给白底图也不阻断出图。
    //   → 认出来之后做两件规避：① 不用用户的照片背景，回到默认渐变（浅底上白方块没那么刺眼）
    //                        ② 给图加圆角+投影，让它读起来像「一张照片」而不是「抠坏了」
    rawImg: false,
    //   pets.image_url 被直接覆盖，而我们刚确认「每次生成都不一样」，新的未必比旧的好。
    //   换之前把旧地址存本机，半屏里多一行让人换回去。⚠️ 只在这台手机上有效；
    //   完整版（读 media_assets 出这只宠物的历史形象）要后端，等真有人用得上再做。
    prevAvatar: '',
    //   历史上用过的形象图，换回任意一版。与上面 prevAvatar 的本机版是两层——
    //   本机版即时可用但只在这台手机；这一层跨设备、跨时间，是真正的「以前的样子」。
    lookHistory: [],   // [{ url, on }]。on 挂在项自身（wx:for class 依赖外部变量不重渲染，本仓通病）
    lookHistShow: false,
    // 判定期遮罩上那句话。P2-12：切宠后没拿到这一只的数据时，绝不拿本地缓存里的**上一只**顶上
    //   （mm_mypet 是单槽的，顶上去=永久停在错的那只，还会把改动写进旧宠物）→ 这里改成一句
    //   可以点的重试邀请，遮罩本身压在底栏之下，人随时能走开。
    bootTip: '正在推开小屋的门…',
    // 邀请朋友（次入口，复用 profile 同一面板组件）：CTA 走本页 onShareAppMessage（已带 &invite=）。
    //   🔴 回报仅「稀缺名额 + 社交反馈」，绝不给生成次数/积分/红包。
    invite: { quotaLeft: 0, invitedCount: 0 },
    // 宠物房图标全部本地打包（大陆 Vercel 不可达，先本地化保证渲染；后续统一迁 COS）
    //   翻译态 svg 描边=丁香紫 #9B86D9，白圆钮/浅底 chip 上直接用；nfcTap 在紫渐变主按钮上→用白色描边 nfc-white。
    icon: {
      edit: '/assets/icons/pencil.svg',
      download: '/assets/icons/download.svg',
      share: '/assets/icons/share.svg',
      sceneHome: '/assets/icons/home.svg',
      moodHeart: '/assets/icons/heart.svg',
      energyStar: '/assets/icons/star.svg',
      feed: '/assets/icons/bowl.svg',
      paw: '/assets/icons/paw.svg',
      play: '/assets/icons/sparkle.svg',
      chat: '/assets/icons/message.svg',
      nfcTap: '/assets/icons/nfc-white.svg', // 「碰一下交换主页」主按钮=紫渐变底 → 白色描边
    },
    pet: null,
    moodWord: '开朗',
    // §7.3/7.4 人格卡：emoji+四字母+名+tagline；personaIsGuess=AI 初判(非 quiz、非官方)时显示「测一测」钩子。
    // 写死 ISFP 默认已删——真实值由 applyPet 按「quiz > AI 初判 > hash 兜底」解析。
    personaType: '', personaName: '', personaEmoji: '', personaTagline: '', personaIsGuess: false,
    sceneKey: 'plain',
    sceneBg: 'grad:dawn', // 当前场景背景图，换场景时整屏切换；'grad:'=纯色渐变舞台
    sceneIsGrad: true, // 纯色渐变舞台('grad:'约定)：true 时渲染 CSS 渐变视图而非 <image>
    sceneLabel: '简约 · 纯色渐变，只看 TA',
    // 🔴 别改回空串：空串＝一进页面头顶什么都没有，要等 applyPet(拿到宠物数据)才「啵」地冒出来，
    //    先摆一句通用台词占住位，applyPet 拿到真数据后用 TA 自己那句盖掉，首帧就不空。
    //    BUBBLES[0] 本来就是正经台词、不是占位符，所以就算没被盖掉也不穿帮。
    bubble: BUBBLES[0],
    canGenVideo: false, // 「让 TA 动起来」按钮：有形象图、还没会动版时显示（点击才生成，省 token）
    //   关＝藏掉所有「让 TA 动起来」入口（管理员/dev 仍为开，做 demo 看得到）。默认 false：拿到 /api/me 前先不露。
    //   只管【生成入口】的显隐——已有会动版的老宠物照常动、换形象等其它功能都不受它影响。
    userVideoGen: false,
    genVideoing: false, // 正在生成会动版本（显示「生成中…」转圈）
    genVideoTitle: '',
    genVideoHint: '',
    genVideoElapsedText: '',
    genVideoError: '',
    genVideoErrorHint: '',
    reacting: false, // 点宠物/互动按钮的瞬间一弹（即时反馈）
    reactKind: '',   // 兜底反馈动画分型：feed=nuzzle(贴近轻蹭) / play=bounce(垂直双跳) / 其他=默认轻弹
    bubbleTick: 0,   // 台词「噗」地弹入：每次换台词在 0/1 间交替 → 重放 CSS 弹入动画（pop-a/pop-b）
    idleStir: false, // 14s 待机微动作：宠物轻轻晃一下（无放大，守「连贯数字分身」红线 [[pet-anim-continuous-digital-twin]]）
    particles: [],   // 点互动按钮时从宠物身上升起的小图标（爪印/毛线/对话）
    tricks: BASIC_TRICKS, // 右排「TA 会的把戏」：免费自带的基础把戏（点→onAct 现有动画）；见技能系统注释。挑了本领就换成本领（_skillRailState）
    skillMode: false,      // 这只能挂本领吗（狗 / 猫、不是示例宠、有真 petId）；能＝右排第三颗叫「加本领」、半屏换成本领清单
    skillsFull: false,     // 已挑满 3 样：右排只放 3 颗本领，「改本领」退成下面一颗小胶囊（高度预算见 pet.wxss .hc-rail 抬头）
    peekSkills: [],        // 「朋友看到的样子」预览态右排：挑了本领＝朋友那边右排就是这几颗（没挑＝照旧摸摸 / 打招呼 / 送心心）
    teachLabel: '教把戏',
    teachSkills: [],       // 半屏里的本领 chips [{label, icon, on}]（选中态用每项自带的 on·wx:for 老坑）
    teachSkillTip: '',
    teachSkillsDirty: false,
    // ──「教 TA 新把戏」半屏（舞台右排第三颗打开·2026-08-09 重建，见 WISH_TRICKS 抬头）──
    showTeach: false,
    teachCanMove: false,  // 顶部「让 TA 动起来」这张卡现在可点吗（＝还没会动 + 有形象 + 名额没用完）
    teachMoveDone: false, // 已经会动了 → 显示"已学会"，不摆一张灰着点不动的卡
    teachMoveSub: '',     // 两者都不成立时那句说得通的话（在 onTeachTrick 里算好，wxml 不堆三元表达式）
    teachTopGrp: '',      // 顶部那张卡的分组标签（已经学会 / 现在就能教）——和下面「TA 还在学」对照着读，
                          //   这一对标签就是让用户一眼分清"哪个现在能要、哪个还不能"的全部机关
    teachWish: [],        // 「想让 TA 学哪个」chips；选中态用每项自带的 on（wx:for 项 class 不查外部数组·老坑）
    teachWishTip: '',
    trickWishOpen: TRICK_WISH_OPEN, // 那组 chips 的总开关（现在关着，见 TRICK_WISH_OPEN 抬头）
    clipSrc: '', clipOn: false, clipFx: false, // 动作片那一层（舞台最上面）：地址 / 已经露出来 / 切换那几下不淡入淡出（见 _playClip）
    clipPreload: [], // 官方试玩房三段把戏切片的隐藏预加载列表；由 _armClipPreload 在待机图加载好之后才填（见 onIdleAnimLoad）
    showNfcAha: false, // U-2：首进主页紧贴「¥29 起」宠物防丢牌 CTA（复访不再硬推；价格字写在 pet.wxml .nfc-aha-s，改价两处同步）
    compare: null, // 重做完成后的「原版 vs 新版」对比挑选数据：{oldAnim,oldWebp,oldGif,newAnim,newWebp,newGif}
    animReady: false, // 会动图(远程 webp)是否已加载好。false=透出底层静态图(进房不空白)；bindload→true 淡入盖上
    baseFail: false,  // 底层那张会动图首帧（utils/pet-base.wxs 推出来的 poster）没加载出来 → 退回形象图（2026-10-14）
    videoDone: false, // 用户已确认「就用 TA」(本地存)→「满意吗」确认条永久消失,不再常驻按钮诱导点击/花钱

    // ── 浮层开关（「TA 的小屋」抽屉已整体下线，showHouse 状态位随死方法一起清掉，2026-07-26；
    //     bioGenLoading「让 AI 帮 TA 写一句」随「主页上的 TA」半屏一起于刀2删除）──
    canDelete: false,      // ③ 删除可见条件：仅「登录 + 有真实后端 petId」才显示（本地玩耍态/示例宠看不到）
    // 这只宠物有没有实体牌（决定主按钮说什么）：/api/me 早就按宠物返回 nfcTokens 映射，前端一直没读。
    //   token 只有走过实体牌写入流程才会被创建 → 约等于「有牌 / 正在配牌」。默认 false＝先当没牌，
    //   主按钮就是一跳分享（新用户的主路径），拿到数据再纠正，绝不让新用户先看到一个他做不到的动作。
    hasNfcTag: false,
    showMoodPick: false,   // ⑦ 今日心情·轻选浮层
    moodChoices: MOOD_CHOICES,

    // ── 主页「工作台」工具块（T-HOME 刀1只读 → 刀3拖拽自定义+加删）：见 utils/bench-blocks.js 抬头注释 ──
    benchBlocks: [], // [{id,type,tool:true,size,wide?,big?,unit?,label?,title?,hint?,view?}]，isDemo/无 petId 时空数组
    benchTail: [],   // 网格末尾静态尾格：浏览态=[{key:'all',label:'全部',arrow:true}]，装修态=[]（加块走下面的横滑条）
    benchAddTiles: [], // 装修态可加的类型候选（见 utils/bench-blocks.js availableToAdd，过滤逻辑与主页块相反）
    benchDragging: false, // 工作台网格正在拖拽/改大小 → 锁外层 scroll-view，跟主页块各自一个开关（坑2：两片网格不共用一个锁）
    benchPickRange: benchUtil.WEIGHT_RANGE, // 体重滚轮的两列（整数/小数）；组件只渲染，不懂量纲

    // ── 主页「装修」积木块（T-HOME）──
    homeLayout: [],        // 存储布局 [{id,type,size,postId?}]：只存「怎么摆」，内容实时读真实字段
    resolvedBlocks: [],    // 布局+实时字段拼出的展示块 [{id,type,size,icon,title,sub,img}]，喂给 pet-blocks 组件
    thumbCells: [false, false, false, false], // 主页入口行缩略图 2×2 格：resolvedBlocks 前 4 个是否有内容(浏览态跟 resolvedBlocks 天然同步)
    // 四态（刀2 引入 ''|'card'，刀3 补 'bench'，2026-07-29 真机反馈后补 'cardPreview'）：
    //   ''=浏览态 / 'cardPreview'=朋友视角只读 / 'card'=主页装修态 / 'bench'=工作台装修态。
    //   互斥由数据结构本身保证——同一时刻只能是一个值，不可能两片网格同时进编辑态。
    //   直接回首页，于是「我改完了，朋友到底看到啥样」这个问题**全程没有一屏回答过**。
    //   现在：摆过的主页点进来先看朋友视角(只读) → 想改点「编辑」→ 改完「改好了」回到预览
    //   再看一眼成果 → 返回才回首页。第一次没摆过的直接进编辑态，不让人先对着一张空主页发呆。
    editingZone: '',       // 主页块组件 editable 绑 {{editingZone==='card'}}；工具块绑 {{editingZone==='bench'}}
    // 派生布尔＝「现在是不是朋友视角态」(cardPreview 或 card)。wxml 里那七处「主人专属元素
    //   要隐藏」的判断统一用它——写 {{!friendView}} 比写两个字符串比较可读，也不会漏改一处。
    friendView: false,
    // 家人一起养（2d·Seg D）：家人打开的是别人家的宠物，走 familyForPet 白名单那一份数据，
    //   复用 friendView 把主人专属按钮藏掉，另起一套只读记录正文（见 applyFamilyPet / _familyRecords）。
    //   familyView 开着时：顶部多一条「你和主人一起照顾 TA」，白卡正文换成顺手记，主人那些入口全不出现。
    familyView: false,
    familyMeId: '',        // 自己的账号编号：记录流里判「你记的」用
    familyDue: null,       // 最近一件到期的养护（疫苗/驱虫/护理），{tag,name,days} 或 null
    familyDueText: '',     // 到期那句话（「还有 N 天」/「今天到期」/「已过期，记得补上」），预算好免得 wxml 里写比较
    familyWeight: '',      // 最近一次体重（"11.2kg" 或空）
    familyRecs: [],        // 最近记录流（图标+一句话+时间+谁记的）
    showFamilyIntro: false,// ⑦b 主人同意后第一次进来说一次「看不到什么」
    // 家人「记一条」半屏（2d·Seg D2）：家人也能记体重/便便/喂药/疫苗/驱虫/护理，走 api.healthOps 按条写。
    showFamRec: false,
    recKind: '',           // weight|poop|medication|vaccine|deworming|care
    recText: '',           // 文字类（喂药/疫苗/驱虫/护理）那一栏
    recWeight: '',         // 体重数字
    recPoop: '',           // 便便选的那一项（成形/偏软/稀/none）
    sheetFading: false,    // 切态转场：白卡内容大幅增减，切换瞬间先淡出再淡入，不做成原地消失/暴增
    scrollTop: 0,          // 切态时归零，配合 sheetFading 做成明确转场
    scrollInto: '',        // 头顶那句说「还没人带我出去玩」→ 点气泡把页面滚到顺手记（scroll-view scroll-into-view，id=benchSec）
    decoBio: '',    // 装修面板「灵魂小传」那行的当前值（截断显示）
    lostOn: false,  // 走丢求助开着（且没到期）→ 公开主页带主人电话，白卡里要如实说一句（见 applyPet）
    lostNoPhone: false, // 走丢开着却没留电话（走丢半屏电话 / 微信二选一，只留了微信）：轻提示一句「填个电话，捡到的人能直接打给你 ›」（2026-10-20 · 1.4.2 A）。
//   点了直接打开走丢半屏、停在电话那一格——🔴 不是去「主人信息」：走丢期间对外广播的电话只认走丢半屏里那一格（lib/pet-contact.js），
//   主人信息里的号只有手里拿着牌扫码的人能打，转发链接看到的人仍然打不了，「捡到的人能直接打给你」就只对一半。
    lostUntilText: '', // 「明天 14:00 自动关」；只在走丢态显示
    sightTop: null,   // 走丢时：最近一条路人告诉的位置 {place, ago}（2026-10-19）；没有就不渲染
    sightCount: 0,
    lostExpired: false, lostExpiredLine: '', // 到点自动关了、不到 7 天 → 红条位置问「TA 回来了吗？」（2026-09-19 · USER-2）
    litCount: 0,           // 已点亮的小小侧面数（=有真内容的块，占位空块不算）。轻量进度，不是分数/等级
    litDots: [],           // 上面那句话配的几颗小光点，wx:for 用（最多 8 颗）
    // showLitInvite/litInviteCount（「摆够 3 面 → 邀请去朋友视角看一眼」半屏）已删（2026-07-29）：
    //   「改好了」现在直接落回朋友预览态，这个半屏跟它说的是同一件事，而且会弹出来盖住
    blocksDragging: false, // 组件里正在拖拽/改大小 → 锁掉外层 scroll-view 纵向滚动，别跟手打架

    // ── 就地编辑：点某个积木块 → 弹对应内容编辑面板（浏览态点一下也能改，2026-07-26）──
    //   宣言/招牌动作那个带 focus 的输入浮层已整个撤掉：它是原生 <input>，而浏览态可点之后
    //   它会落在每天的主路径上，正踩 iOS 18.4+ 整页点击失效的雷 → 改跳 pages/post-text（见 _openTextPage）。
    showTagsEdit: false,   // 性格标签编辑面板
    tagsEditList: [],      // 编辑中的标签副本
    tagsEditSuggest: [],   // 候选标签（本型 3 个排最前，其余型补齐，来自 personas.js，不再让人打字）

    showScene: false,
    moodPick: [],   // 装修面板里那排心情 chips（每项自带 on，见 _decoState）
    decoTags: '',
    decoDecl: '',   // 装修面板「替 TA 说句心里话」那行：只认主人真写过的那句（petroom-12，见 _decoState）
    litCount: 0,    // 装修面板副标「已点亮 N 个小小侧面」（见 _litCount）   // 装修面板「用几个词形容 TA」那行的当前值（前 3 个）
    sceneTiles: [],        // 面板里的格子：内置场景 + 我传过的背景（每格自带 on 选中态，别在 wxml 里对外部数组做 indexOf）

    //   选完图先弹这张确认卡：预览 + 一句「主页是公开的、会先过审」+ 同意公约，确认才上传建帖。
    //      （该系统弹窗在部分 iOS 真机不显示/不回调，post-new 为此改过一次）。
    showCardPhoto: false,
    showGiftBack: false,   // 「回赠一张给朋友」半屏（2026-09-28）：看了朋友的名片才来建的，建完回来弹一次
    giftBackName: '',      // 带他来的那只宠物的名字（只用来展示那一句）
    cardPhotoSrc: '',        // 刚从相册选的本地临时路径（只用于预览，上传前还会压一次）
    cardPhotoAgreed: false,  // 《社区公约》同意；与发布页同一把钥匙 mm_agreed_community，同意过一次默认勾好
    cardPhotoBusy: false,    // 上传中：按钮换文案 + 防连点

    // ── 社交主页链接块（小红书/Instagram/网站…；内容存在块自己身上，不是真实宠物字段的镜像）──
    showLinkEdit: false,   // 加/改一个链接块的面板
    linkPlatforms: petBlocks.LINK_PLATFORMS, // 平台预设(小红书/Instagram/微博/抖音/网站)，喂 wxml chips
    linkPlatformKey: 'xhs',
    linkLabel: '',         // 显示标题（默认=平台名，可自定义，如「TA 的日常小号」）
    linkValue: '',         // 账号名或网址（纯文本；微信打不开外链，点开是复制+提示）
  },

  onLoad(query) {
    query = query || {};
    // ONBOARDING_UX §S2：?demo=1 → 复用本页承载「官方宠物试玩」isDemo 态（不新建覆盖层）
    const isDemo = query.demo === '1';
    // 首页成了底栏标签页（2026-10-19 · 1.4.1）：带 role=family / demo=1 直接打开【首页这个标签页】的——
    //   以前发出去的家人通知（api/pet/family.js、cron 家人到期提醒都写的 pages/pet/pet?role=family&petId=…）、老链接。
    //   这两种是「看别人家那只 / 示例那只」，不该占着主人自己的首页：整页换去非标签页 pkg-social/pet-view（同一份逻辑）。
    //   用 reLaunch 不用 navigateTo：只有家人身份、自己没养的人，留着这个首页会去拉「我的宠物」、拉不到就把人送回封面，连带把家人页关掉。
    if (this.route === 'pages/pet/pet' && (isDemo || (query.role === 'family' && query.petId))) {
      const enc = (v) => { let s = String(v); try { s = decodeURIComponent(s); } catch (e) {} return encodeURIComponent(s); };
      const qs = Object.keys(query).map((k) => k + '=' + enc(query[k])).join('&');
      wx.reLaunch({ url: '/pkg-social/pet-view/pet-view?' + qs });
      return;
    }
    // ?look=1（「我的」页「换 TA 的样子」进来）：落地就把「TA 的样子」半屏展开。
    //   示例宠物不展开——半屏里两件事都要真宠物（与 onOpenLook 同一条守卫）。
    if (query.look === '1' && !isDemo) this.setData({ showLook: true });
    // 顶栏与右上角微信胶囊「···⊙」同高摆放（填满顶部、不留空带）：
    //   safeTop=胶囊顶 → 名片牌升到胶囊那一行的左侧；
    //   capsuleReserve=给胶囊让出的右侧横向空间 → 保存/分享/记录排在胶囊左边、不被压住。
    let top = 28;
    let capsuleReserve = 96;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight + 4;
      const w = (i && i.windowWidth) || 375;
      const r = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
      if (r && r.top != null) {
        top = r.top;
        capsuleReserve = Math.max(84, (w - r.left) + 4);
      }
    } catch (e) {}
    // ⚠️ 互动切片的隐藏预加载【不在这里挂】：三段切片约 4.4MB，进房同一帧并发拉会跟待机图抢带宽、
    //    反而让 TA 更晚出现。改由 _armClipPreload() 在待机图 bindload 之后触发（见 onIdleAnimLoad）。
    // 〔排 bug 4-14 · 10-13 小屏实测〕右边那列（三样本领 + 改本领 + 做成动作 ≈ 253 高）从装修下面往下排，
    //   「AI 生成」合规标从舞台底往上数——iPhone 6/7/8（667 高）上两头碰到一起，做成动作把 AI 生成盖住一半。
    //   放不下就把这一列收紧一档（钮 40→34、间距收小，省 ~41），合规标不挪、不藏。
    //   数字照 pet.wxss：舞台 .home-cover 72vh（460–700）、.hc-ai bottom 48 + 高 21、这一列 top＝safeTop+165，再留 6 的缝。
    let railTight = false;
    try {
      const wi = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      const H = wi.windowHeight || 0;
      if (H) {
        const stageH = Math.min(700, Math.max(460, H * 0.72));
        railTight = (stageH - 48 - 21 - 6) - (top + 165) < 253;
      }
    } catch (e) {}
    this.setData({ safeTop: top, capsuleReserve, isDemo, railTight, inTab: this.route === 'pages/pet/pet' });
    // 家人一起养（2d·Seg D）：?role=family&petId= 进来＝家人打开别人家宝贝的主页。
    //   走独立的一条加载路径（familyForPet 白名单），绝不碰主人那套 setActivePetId/loadPet——
    //   那套是「我自己的宠物列表」逻辑，拿别人的 petId 去挑只会落空、还会把家人自己的当前宠物换掉。
    //   家人页不给分享（这是凭家人身份看的别人家的页，不是可转发的名片），所以在分享菜单之前就早退。
    if (!isDemo && query.role === 'family' && query.petId) {
      // 家人界面关着（build-flags FAMILY_UI_ENABLED · 2026-10-07 提审闸）：推送 / 链接带 role=family 进来的，回首页，不进家人版主页。
      if (!FAMILY_UI_ENABLED) { wx.reLaunch({ url: '/pages/home/home' }); return; }
      // 🔁 排 bug 5-5（2026-10-13）：以前只在这里藏一次，全局分享兜底（utils/share.js）每次 onShow 又把「转发给朋友」开回来——
      //   家人还能从右上角转发，封面是当前屏幕截图（家人才看得到的日常、打卡都在上面）。标成不给分享的页，onShow 那道也认。
      this.__noShare = true;
      try { wx.hideShareMenu && wx.hideShareMenu({ menus: ['shareAppMessage', 'shareTimeline'], fail() {} }); } catch (e) {}
      this.loadFamilyPet(String(query.petId), query.from === 'join');
      return;
    }
    // 右上角胶囊只开「转发给朋友」，不开「分享到朋友圈」（M-SHARE，2026-09-19）：
    //   朋友圈卡只能落回【被分享的这一页本身】，而这一页只会显示「打开的人自己的宠物」——
    //   朋友点开看到的是他自己家的、被弹回首页，或者一直停在「正在推开小屋的门…」。
    //   全局分享兜底（utils/share.js）每次 onShow 会把朋友圈重新打开，onShow 里再关一次（见 _hideTimelineMenu）。
    wx.showShareMenu && wx.showShareMenu({ withShareTicket: true, menus: ['shareAppMessage'] });
    this._hideTimelineMenu();
    // U-2 NFC aha「第一次进主页」只弹一次：记「来过了」挪到 applyPet 里真宝贝第一次渲染出来那一刻（nav-9，2026-09-19）。
    //   以前在这里一进来就记——那时还不知道有没有宝贝，没宝贝时误入一次（卡片根本没显示）就把这唯一一次曝光用掉了。
    // 以前发出去的朋友圈卡（petId=<分享人那只>&from=timeline）还挂在别人的朋友圈里（M-SHARE）：
    //   那个 petId 是【分享人】的，绝不能写进打开人自己的「当前在玩的是哪只」，换去朋友主页看分享人那只。
    if (!isDemo && query.from === 'timeline' && this._openTimelineCard(query)) return;
    // 从提醒直接点进某一只（?petId=xx；2026-09-13 起「一周没来」那条提醒带着它）：
    //   先把「当前在玩的是哪只」切到它，loadPet 就会挑它。这只要是已经不在了（删了 / 换了号），
    //   loadPet 会退回进页前自己选好的那只（_activeBefore，M-SHARE 2026-09-19），没有才回到第一只。
    if (!isDemo && query.petId) {
      try { this._activeBefore = store.getActivePetId() || ''; store.setActivePetId(String(query.petId)); } catch (e) {}
    }
    this.loadPet(isDemo);
    // 家人一起养（2d·Seg B）：顺手拉一次「我一起照顾的」，让切换半屏能切进别人家那只（独立于 loadPet，好了自己 setData）。
    if (!isDemo && FAMILY_UI_ENABLED) this._loadCoRaised(); // 关着＝切换半屏不出现「一起照顾的」那组
  },
  // M-SHARE（2026-09-19）：本页不给「分享到朋友圈」（原因见 onLoad）。
  //   ⚠️ menus 参数要基础库 2.11.3+，老版本会忽略它、把「转发给朋友」一起藏掉——那种老版本就不藏了，
  //      万一被发到朋友圈，onShareTimeline 只给一张不带任何宠物 id 的兜底卡。
  _hideTimelineMenu() {
    try {
      if (!wx.hideShareMenu) return;
      if (wx.canIUse && !wx.canIUse('hideShareMenu.object.menus')) return;
      wx.hideShareMenu({ menus: ['shareTimeline'], fail() {} });
    } catch (e) {}
  },
  // 老朋友圈卡落地（M-SHARE，2026-09-19）。返回 true＝这一页不用再加载自己的宠物了。
  //   · 朋友圈「单页模式」（场景 1154）：跳不了页、也认不出人 → 遮罩上说一句怎么看；
  //   · 点了「前往小程序」进来的：换去朋友主页（visitor 按 petId 渲染分享人那只，带上邀请人）。
  //   没带 petId 的兜底卡照常开自己的宠物房。
  _openTimelineCard(query) {
    const pid = String((query && query.petId) || '');
    if (!pid) return false;
    let scene = 0;
    try {
      const o = (wx.getEnterOptionsSync && wx.getEnterOptionsSync()) || (wx.getLaunchOptionsSync && wx.getLaunchOptionsSync()) || {};
      scene = Number(o.scene) || 0;
    } catch (e) {}
    if (scene === 1154) { this.setData({ bootTip: '点下面「前往小程序」，就能看到 TA' }); return true; }
    const inv = query.invite ? ('&invite=' + encodeURIComponent(query.invite)) : '';
    wx.redirectTo({
      url: '/pages/visitor/visitor?petId=' + encodeURIComponent(pid) + '&from=timeline' + inv,
      fail: () => { if (!this._dead) this.loadPet(false); }, // 跳不过去就照常开自己的宠物房（不写他的 petId）
    });
    return true;
  },

  // U-2：aha 周边入口 → 只指 nfc_kit（宠物防丢牌 ¥29.9，把 TA 的主页带到项圈上），高客单/其它周边不进此节点。禁解锁/升级（红线）
  onNfcAha() {
    track('product_view', { source: 'aha_card', sku: 'nfc_kit' });
    tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）：switchTab；商店页从来没读过 focus / from
  },
  onCloseNfcAha() { this.setData({ showNfcAha: false }); },

  // ONBOARDING_UX §S3：官方试玩房「这不是你的猫 · 做我自己的」→ 进创建（经 beta 闸门）。
  // 禁解锁/升级/限时利诱词（红线）。成本闸门在后端 lib/quota.js（新朋友送 1 张），这里不再前置拦人。
  onExitDemo() {
    wx.navigateTo({ url: '/pages/create/create' });
  },

  // 邀请制(冷启动 §A)：分享卡带 ?invite=<inviterUserId>，朋友落地页(visitor)静默建立邀请关系。
  //   仅登录态已知 userId 才带(loadPet 里 /api/me 后缓存)；没有就退化成普通分享，不影响主链路。
  //   🔴 回报仅「已邀请 N 位好友」的社交反馈(见 loadPet toast)，绝不给邀请人任何生成次数/积分。
  _inviteSuffix() {
    try {
      const uid = wx.getStorageSync('mm_user_id');
      return uid ? ('&invite=' + uid) : '';
    } catch (e) { return ''; }
  },
  // 微信会话分享（点页面分享按钮 / 右上角胶囊触发）。回报仅纯社交，禁解锁/换次数（红线）。
  onShareAppMessage(res) {
    // 家人版首页（排 bug 5-5）：老基础库藏不住菜单时，给不点名任何宠物、不截屏的兜底卡
    if (this.data.familyView || this.__noShare) return shareUtil.defaultShareAppMessage.call(this);
    const pet = this.data.pet || {};
    const id = pet.id; // 只用真实 id；不再 || 'mimi'（那会让朋友打开看到默认猫，不是这只）
    // 右上角「···」菜单转发（res.from === 'menu'）不经过任何按钮的 bindtap，onShareTap 记不到 → 这里补一笔 share_tap{from:'menu'}。
    //   2026-10-11 E7 拿掉了顶栏「发给朋友」（from:'topbar'），分享只剩面板里「让朋友认识 TA」（from:'footer'）和这条菜单：
    const via = (res && res.from) || '';
    if (via === 'menu') track('share_tap', { from: 'menu', petId: id || '', demo: !!this.data.isDemo });
    // 「回赠一张给朋友」半屏里那颗按钮（2026-09-28）：发的是回赠卡，格式和朋友页「回赠我的主页」完全一样
    //   （visitor.js _giftShare）——gift=1 + 我的宠物名，对方打开会看到「回赠给你」那条横幅，漏斗埋点也接得上。
    const fromGift = !!(res && res.from === 'button' && res.target && res.target.dataset && res.target.dataset.share === 'giftback');
    if (fromGift && id && !this.data.isDemo) {
      this.setData({ showGiftBack: false });
      const gname = String(pet.name || '').trim();
      track('gift_card_sent', { source: 'pet_after_create', hasPetId: true });
      return {
        title: gname ? ('回赠你一张主页，认识一下我家' + gname) : '回赠你一张主页，来认识我家宝贝',
        path: '/pages/visitor/visitor?petId=' + encodeURIComponent(id) + this._inviteSuffix()
          + '&gift=1&name=' + encodeURIComponent(gname) + '&from=share',
        imageUrl: '',
      };
    }
    track('share_to_chat', { source: 'pet', via });
    // 分享卡封面留空 → 微信用【当前页面截图】：截图里自带右上角紫色「AI生成」小标，合规标识随分享一起传出去。
    const imageUrl = '';
    // 官方试玩 / 本地宠物还没拿到真实 id → 不伪装主页深链(否则朋友打开是默认猫)，转发邀请卡
    if (!id || this.data.isDemo) {
      return { title: '我给我家宝贝做了张专属主页，你也来做一张～', path: '/pages/home/home?from=share', imageUrl };
    }
    track('invite_sent', { source: 'pet_share_chat' });
    const name = pet.name || '我家宝贝';
    return {
      // 走丢求助开着时，这张卡就是求助卡（USER-2，2026-09-19）：标题和朋友主页转发时同一句（visitor.js _shareTitle），
      //   不然朋友收到的是一张「认识一下」的萌宠卡，不会想到往下翻找主人的联系方式。
      title: this.data.lostOn ? ('帮我找找 ' + name + '，TA 走丢了') : ('认识一下 ' + name),
      path: '/pages/visitor/visitor?petId=' + id + '&from=share' + this._inviteSuffix(),
      imageUrl,
    };
  },
  // 朋友圈：本页已经不开这个菜单（M-SHARE，2026-09-19，见 onLoad / _hideTimelineMenu），这里只是老基础库关不掉菜单时的保险。
  //   🔴 不再带 petId：朋友圈卡落点就是这一页本身，它只显示打开人自己的宠物——带了分享人那只的 id 也看不到，
  //      以前还会被写进打开人的「当前在玩的是哪只」，把他自己选好的那只顶掉。
  onShareTimeline() {
    if (this.data.familyView || this.__noShare) return shareUtil.defaultShareTimeline.call(this); // 排 bug 5-5
    track('share_to_timeline', { source: 'pet' });
    return { title: '在 宠小传 给宝贝做了张专属主页，你也来～', query: 'from=timeline', imageUrl: '' };
  },

  // ONBOARDING_UX §1/§5-2：删 DEMO 回退。
  //   官方试玩(isDemo) → 显式加载内置 DEMO（带 isDemo 徽标，不冒充用户宠物）；
  //   真实房 → getMe 有 pet 才渲染；真无 pet（非 demo）→ reLaunch home，绝不自造 demo 猫。
  loadPet(isDemo, expectPetId) {
    this._videoLimit = VIDEO_LIMIT_FALLBACK; // 拿到 /api/me 前先用兜底默认（后端 dev 档=无限/9999、default=2）
    this._userVideoGen = false;
    if (isDemo) { this.applyPet(DEMO_PET, true); return; }
    // P1-7 主页「秒开」：先用本地缓存秒显上次的 TA（不空等网络），再用 /api/me 刷新。
    //   主页是本月传播主入口，打开速度直接影响分享转化；自己的图走 /api/me、不经审核闸，缓存安全。
    // 🔴 P2-12 秒显必须先对上号：本地宠物缓存 mm_mypet 是**单槽**的（utils/store.js），切完宠物它
    //   还装着上一只 —— 不比对就会先闪出上一只；再赶上弱网（下面 catch），就永久停在错的那只，
    //   而用户在这一屏改心情/名字/摆主页，全会写进旧宠物。对不上号就宁可多等一个网络往返。
    const cached = store.getMyPet();
    let expectId = expectPetId || '';
    if (!expectId) { try { expectId = (store.getActivePetId && store.getActivePetId()) || ''; } catch (e) { expectId = ''; } }
    // 🔴 2026-10-19（豆豆闪跳根因）：只认【完整缓存】＝首页自己存的那份（normalizeServerPet 出来的，一定带 idleAnim 这个键，没会动版也是空串）。
    //   「我的」页 / 身份牌页 / 封面页以前在跳过来之前只存 id、名字、大图——拿它秒开，舞台就先摆一层构图不同的大图，
    //   等 /api/me 回来才换成会动版：「显示静态的很大的豆豆，然后缩小成为动态的豆豆」。不知道有没有会动版的缓存不拿来摆舞台，
    //   那几页刚拉过 /api/me（60 秒内的缓存），这边很快就拿到完整的。
    const fullCache = !!cached && Object.prototype.hasOwnProperty.call(cached, 'idleAnim');
    const hadCache = !!(cached && cached.avatar) && fullCache && (!expectId || cached.id === expectId);
    this._loadFailed = false;
    if (this.data.bootTip !== '正在推开小屋的门…') this.setData({ bootTip: '正在推开小屋的门…' });
    this._homeAppliedFor = ''; // 这一次加载里摆过哪只（applyPet 认它判断「同一只第二遍」，见 applyPet again）
    // _fromCache：这一遍是本机缓存（可能是点「做成动作」之前存的）——_learningFor 不拿它删本机「开始时间」记录（2026-10-19 · 「重新试一次」）
    if (hadCache) this.applyPet(Object.assign({}, cached, { _fromCache: true }), false);
    // 发请求这一刻每只宠物的改动计数（2026-09-19 · M-DATA-OVERWRITE）：回来时交给 seedFromServer 判断
    //   这份快照是不是比刚记下的还旧（请求期间在首页记了一笔体重、而且已经推上去了 → 丢掉这份旧的）。
    const seqAt = petRecords.seqSnapshot();
    // 🔁 2026-10-14 页面加载提速：首页（封面）/ 别的页 60 秒内拉过、之后没写过就直接用，正在路上就等同一个（api.getMeCached）。
    //   写过（记了一笔、建了宠物…）一律重拉——上面 seqAt 那道「比刚记下的还旧就丢掉」的保护因此照旧成立。
    api.getMeCached(60000)
      .then((me) => {
        // 会动版上限按内测码分级，由后端 /api/me 返回 videoGenLimit（权威，dev 档=9999 视作无限）。
        if (me && typeof me.videoGenLimit === 'number') this._videoLimit = me.videoGenLimit;
        // 砍视频成本（2026-10-02）：用户端会动生成的总开关，后端权威（env 一关全员关、管理员/dev 恒开）。
        //   必须在下面 applyPet 之前设好——canGenVideo 就在 applyPet 里据它算。字段缺失＝按关处理（保守，不白露按钮）。
        this._userVideoGen = !!(me && me.userVideoGen === true);
        // 总闸（2026-10-04）：开着时连「绑牌解锁」的引导也不摆——绑了也解不开，摆了就是做不到的承诺。
        this._videoGenKill = !!(me && me.videoGenKill === true);
        // 邀请制(冷启动 §A)：缓存 userId 供分享卡带 ?invite=；已邀请数变多 → 纯社交反馈提示一下(不给任何奖励，红线)。
        try {
          if (me && me.userId) wx.setStorageSync('mm_user_id', me.userId);
          if (me && typeof me.invitedCount === 'number') {
            const seen = wx.getStorageSync('mm_invited_seen');
            if (typeof seen === 'number' && me.invitedCount > seen) {
              wx.showToast({ title: '又有朋友加入啦～已邀请 ' + me.invitedCount + ' 位', icon: 'none' });
            }
            wx.setStorageSync('mm_invited_seen', me.invitedCount);
          }
        } catch (e) {}
        // petroom-6（2026-09-19）：「重新画一版」前记下的旧样子——服务器上真换了才转正成「换回上一版」，没换就丢。
        try { this._settleAvatarStash(me); } catch (e) {}
        // create-6（2026-09-19）：候选页「没保存上 → 先去看看」留下的那次建宠，这里补发。
        //   要放在挑「当前在玩的是哪只」之前：查到服务器其实已经建好了，会先把当前这只指到它。
        //   ⚠️ 两句都包 try：这里抛错会掉进下面的 catch，被当成「没连上网」走离线那条路。
        let pendingCreating = false;
        try { pendingCreating = this._resendPendingCreate(me); } catch (e) {}
        // 服务器按微信身份(openid)取「我的宠物」。关键：字段名对齐——
        // 后端 /api/me 返回 imageUrl / personaType / personaName，前端渲染用 avatar / persona，
        // 不对齐就会一直判定"服务器没这只"→ 退回本地→清缓存就丢，正是"每次要重做"的根因。
        // 多宠物：按本地「当前在玩的是哪只」(activePetId) 从 pets[] 里挑那一只；没设/被删 → 回退第一只(me.pet)并清掉无效值。
        let serverPet = me && me.pet;
        try {
          const activeId = store.getActivePetId();
          if (activeId && me && Array.isArray(me.pets)) {
            const found = me.pets.find((p) => p && p.id === activeId);
            if (found) { serverPet = found; this._activeBefore = ''; }
            else {
              // active 指向的宠物已不在(被删/换号)。带着 ?petId= 进来的（提醒）→ 先退回进页前自己选好的那只，
              //   别清成空（清空＝退回第一只，他平时选好的当前宠物被换掉；M-SHARE 2026-09-19）；没有才用第一只。
              const back = this._activeBefore; this._activeBefore = '';
              const prevPet = (back && back !== activeId) ? me.pets.find((p) => p && p.id === back) : null;
              if (prevPet) { store.setActivePetId(back); serverPet = prevPet; } else store.setActivePetId('');
            }
          }
        } catch (e) {}
        // 这个账号一共几只：给「老的全局性格结果能不能算这一只的」当判据（见 resolveDisplayPersona），
        //   顺便喂舞台左上角那枚头像——≥2 只才跟一枚向下箭头、点了才弹切宠半屏（见 onAvatarTap）。
        //   ⚠️ 拿不到列表时什么都不改：一次接口抖动不该让箭头忽有忽无。
        try {
          if (me && Array.isArray(me.pets)) {
            const list = me.pets.filter((p) => p && p.id).map((p) => ({
              id: p.id, name: p.name || '我的宝贝', avatar: p.imageUrl || p.avatar || '',
            }));
            this._petCount = me.pets.length;
            this.setData({ petList: list, multiPet: (list.length + (this.data.coRaised || []).length) > 1 });
          }
        } catch (e) {}
        // 原始 profile 存一份再 normalize（normalizeProfile 会剥掉 health）：
        //   气泡活台词 / 档案行副文案要用服务器上的疫苗/驱虫到期数据兜底（新设备本地缓存空时）。
        this._serverProfile = (serverPet && serverPet.profile && typeof serverPet.profile === 'object') ? serverPet.profile : null;
        // 🔴 把服务器那份灌进本机（2026-09-19 · M-DATA-OVERWRITE）：以前这一页从不写本机，
        //   本机那份是空的（换手机 / 重装 / 退出登录）或旧的时，首页「顺手记」一笔就拿它整份盖掉服务器——
        //   疫苗、用药、账本、走丢电话全被清空，扫牌拨号被重新打开。合并规则只有 petRecords.seedFromServer 一份
        //   （资料页 / AI 助手同一份）；灌过之后首页记的每一笔才会往外推，而且只推改过的那一块。
        if (serverPet && serverPet.id) { try { petRecords.seedFromServer(serverPet.id, serverPet, seqAt[serverPet.id] || 0); } catch (e) {} }
        // 🔴 走失模式开着时，这只宠物的【公开主页】会露出主人的电话和微信
        //   （api/pet/public.js 的 lost 分支：主人手动开了走失，扫码/拿到链接的人就能看到联系方式，
        //   这是走失该有的样子）。而主按钮「让朋友认识 TA」发出去的正是那一页——
        //   于是主人以为自己在发一张可爱的主页，实际同时把手机号发了出去，界面上一个字都没说。
        //   这是「分享」和「寄养卡/走失」两条隐私边界之间的缝：两边各自都对，连起来看才是漏的。
        //   不拦分享（走失时本来就该让更多人看到、也才可能找回 TA），只在按钮下面如实说一句。
        //   2026-09-02 起还要看【有没有到期】：走丢求助可以设 24/72 小时自动关，
        //   过了点对外就已经不公开了，主人这边当然也不该还挂着一条红色的"电话公开中"。
        //   算法收进 _applyLostStrip（onShow 从资料页回来也要重算，见那里）。
        this._lostStripReady = true;
        this._applyLostStrip(serverPet && serverPet.id);
        let pet = this.normalizeServerPet(serverPet);
        if (pet && pet.avatar) {
          pet = this._mergeLocalEdits(pet); // P1-7 防「网络旧数据覆盖用户刚改的资料」：本地未同步的编辑优先
          try { store.setMyPet(pet); } catch (e) {} // 同步本地缓存：离线/下次秒开兜底
          this.applyPet(pet, false); // 不再进房自动生成会动版（改「点击才生成」onGenVideo，省 token）
          // ③ 删除可见条件：宠物来自后端(已登录 openid)且有真实 petId → 才允许删除。本地玩耍态(fromLocal)/示例宠不显示。
          // hasNfcTag：主按钮说「碰一下」还是「发给朋友」的判据。优先按当前这只宠物查 nfcTokens 映射，
          //   拿不到映射再退回 serverPet.nfcToken（/api/me 两处都给，多宠时映射才是对的那份）。
          const nfcMap = (me && me.nfcTokens) || null;
          const tagged = !!((nfcMap && pet.id && nfcMap[pet.id]) || (serverPet && serverPet.nfcToken));
          this.setData({ canDelete: !!pet.id, hasNfcTag: tagged });
        } else {
          // 服务端权威回包：这个账号名下一只宠物都没有。记下来——这是唯一有资格清「已建宠」脏标记的证据
          //   （见 goHome；网络失败/没问过一律不算）。
          this._serverSaysNoPet = true;
          // nav-8（2026-09-19）：账号里一只都没有了，本机却还挂着一只【落过库】（有 id）的——
          //   交接给了新家人，或者在别的手机上删光了。以前这里「有缓存就什么都不做」，那只已经送走的
          //   就一直留在屏幕上（改名、记录全存不上），首页还天天说「马上带你进 TA 的主页」。
          //   照「我的」页删除时的本地清理擦干净。⚠️ 没 id 的本地宠物不算：那是 _rescueLocalPet 要补救的。
          //   ⚠️ 只认服务端权威回包（有 userId、pets 是个空数组）；网络失败走的是下面 catch，不会到这。
          //   本机缓存已经空了、只剩「曾经落过库」的标记（mm_pet_id）也算（复核补 2026-09-19）：没有东西可补救，
          //   留着它首页和底栏房子每次都先把人带进宠物房、再被弹回来。
          let idMark = false;
          try { idMark = !!wx.getStorageSync('mm_pet_id'); } catch (e) {}
          const serverEmpty = !!(me && me.userId && Array.isArray(me.pets) && !me.pets.length);
          const stale = serverEmpty && !!((cached && cached.id) || (!cached && idMark));
          if (stale) this._dropStaleLocalPet();
          // create-6：刚补发的那次建宠还在路上 → 先停在遮罩上等它，别急着把人送回首页说「你还没有主页」
          if (pendingCreating) { if (!hadCache || stale) this.setData({ pet: null, bootTip: '正在把 TA 接回家…' }); return; }
          if (stale) { this.setData({ pet: null }); this.goHome(); return; }
          // 后端账号里一只都没有、本地却存着一只没 id 的 → 静默补落库一次（早期弱网没存上的兜底）
          this._rescueLocalPet(me);
          if (!hadCache) this.fromLocal(); // 已秒显缓存就别再退 demo（避免闪一下）
        }
      })
      .catch(() => {
        if (hadCache) return; // 秒显的就是要看的那一只 → 保持，不动
        // 🔴 缓存里那只不是要看的这只（切宠 + 弱网）：fromLocal 会把**上一只**捞出来顶上，
        //   看着像切换失败、还会把接下来的编辑写进旧宠物 → 宁可停在遮罩上请他再试一次。
        if (expectId && cached && cached.id && cached.id !== expectId) {
          this._loadFailed = true;
          this.setData({ bootTip: '点一下，再试一次' });
          wx.showToast({ title: '网络不太稳，先没能打开 TA', icon: 'none', duration: 2200 });
          return;
        }
        this.fromLocal();
      });
  },
  // 判定期遮罩上点一下＝重试（只有真失败过才响应，避免正常加载时误触多打一次 /api/me）
  onRetryLoad() {
    if (!this._loadFailed) return;
    this._loadFailed = false;
    if (this._familyRetryId) { const id = this._familyRetryId; this._familyRetryId = ''; this.loadFamilyPet(id); return; } // 家人版那条没连上（2026-10-14）
    this.loadPet(false);
  },
  // P1-7 合并：本地若有比服务端更新的编辑(_editedAt > server.updatedAt)，用户可编辑字段以本地为准；
  //   形象/会动版/persona 等仍以服务端为准。待 updatePet 同步上去后服务端 updatedAt 超过 _editedAt，自动以服务端为准。
  _mergeLocalEdits(serverPet) {
    try {
      const local = store.getMyPet();
      if (!local || !local._editedAt) return serverPet;
      if (local.id && serverPet.id && local.id !== serverPet.id) return serverPet; // 不是同一只，不合并
      const serverAt = serverPet.updatedAt ? Date.parse(serverPet.updatedAt) : 0;
      if (!(local._editedAt > serverAt)) return serverPet; // 服务端已比本地新 → 以服务端为准
      // ⚠️ 只合并「本抽屉可编辑」的字段。breed/age/profile 已移出(2026-07-04)：它们归养宠数据档案唯一填写，
      //   留在这会让"本地改个名字"连带把旧品种/旧档案盖回服务端新值(stale 合并坑，同 basicDirty 教训)。
      //   species/color 2026-07-29 同理移出：「TA 是谁」半屏瘦身后，这两项也归养宠数据档案唯一填写了，
      //   留在这会复现同一个坑——「在主页改个名字」会把档案里刚改的物种/毛色盖回旧值。
      const FIELDS = ['name', 'tags', 'signatureMove', 'declaration', 'bio', 'mood', 'moodEmoji', 'scene', 'homeLayout'];
      const merged = Object.assign({}, serverPet);
      // 空串也要合并：用户明确清空的字段（能走到这=上面 _editedAt 比服务端新，两道守卫已挡掉「没编辑过的缓存」）
      //   同样盖住服务器旧值，否则「清空简介/招牌动作」刷新后又被旧值顶回来。
      FIELDS.forEach((k) => { if (local[k] !== undefined) merged[k] = local[k]; });
      merged._editedAt = local._editedAt;
      return merged;
    } catch (e) { return serverPet; }
  },

  // 补落库兜底：getMe 正常返回但账号里一只宠物都没有，而本地存着一只没 id 的（早期弱网 createPet 没成功）→
  //   静默补发一次 createPet 把它存到后端，拿到真实 petId 分享深链/会动版/删除才都能用。
  //   幂等防重复：进行中防抖(_rescuing) + storage 标记同一天只试一次；失败静默（明天再试），不打扰用户。
  //   payload 对齐 candidate.onAccept 的 createPet 字段结构（name/imageUrl/species/persona/color + createNew）。
  _rescueLocalPet(me) {
    if (this.data.isDemo || this._rescuing) return;
    if (me && (me.pet || (Array.isArray(me.pets) && me.pets.length))) return; // 后端有宠物 → 不是这个坑
    const local = store.getMyPet();
    // 只救「有真实生成图(http)、且从没拿到过 id」的本地宠物；本地图路径救不回形象，不硬建空宠物
    if (!local || local.id || !/^https?:/i.test(local.avatar || '')) return;
    try { if (wx.getStorageSync('mm_pet_id')) return; } catch (e) {} // 曾拿到过 id(可能换号/被删) → 不自作主张重建
    // create-6（2026-09-19）：候选页留下了完整的那次建宠请求 → 由 _resendPendingCreate 补发（物种、品种都是真的），
    //   这里别再按本地这份残缺记录另建一只（会建出两只，而且狗、兔都会被存成猫）。
    if (this._readPendingCreate()) return;
    try {
      const tried = wx.getStorageSync('mm_pet_rescue_tried');
      if (tried && Date.now() - tried < 86400000) return; // 同一天只试一次
      wx.setStorageSync('mm_pet_rescue_tried', Date.now());
    } catch (e) {}
    this._rescuing = true;
    // 物种：本地记录从来没存过 species（create-6），同一次打开里刚做的那只还在 genInput 里，先认它；
    //   都拿不到才照旧交给后端默认。
    let gen = {};
    try { const app = getApp(); gen = (app && app.globalData && app.globalData.genInput) || {}; } catch (e) {}
    // ⚠️ 只认「就是这一只」的那次生成（复核补 2026-09-19）：重画别的宝贝、或名字对不上的那份，物种不是这只的
    if (gen.regenPetId || (gen.name && local.name && gen.name !== local.name)) gen = {};
    const payload = { name: local.name || '我的宝贝', imageUrl: local.avatar, species: local.species || gen.species || 'cat', createNew: true };
    if (local.breed || gen.breed) payload.breed = String(local.breed || gen.breed).trim().slice(0, 30);
    if (local.persona) payload.persona = local.persona;
    if (local.color) payload.color = local.color;
    api.createPet(payload).then((r) => {
      this._rescuing = false;
      const id = r && r.pet && (r.pet.id || r.pet.petId);
      if (!id) return; // 业务拒绝(如已达上限)也静默，别打扰
      try { wx.setStorageSync('mm_pet_id', id); wx.setStorageSync('mm_pet_created', 1); } catch (e) {}
      try { store.setActivePetId(id); } catch (e) {}
      const p = store.getMyPet();
      if (p) { p.id = id; store.setMyPet(p); }
      this.loadPet(false); // 拿到真实 id → 重拉一遍，分享/删除等入口即刻可用
    }).catch(() => { this._rescuing = false; }); // 弱网失败静默，下次进房再试
  },

  // nav-8（2026-09-19）：本机那只已经不在这个账号名下了（交接出去 / 别的手机删光）→ 擦掉本机痕迹。
  //   与「我的」页 profile._reallyDeletePet 删光最后一只时同一套：宠物缓存、当前在玩的是哪只、两个「已建宠」标记。
  //   两个标记必须一起擦：底栏房子（utils/home-nav.js）和首页都凭它判断「这台手机上有宝贝」。
  //   mm_pet_id 这次可以擦：它兼着 _rescueLocalPet「曾经落过库」的守卫，但本机缓存也一起清空了，没有东西可被重建。
  _dropStaleLocalPet() {
    try { store.setMyPet(null); } catch (e) {}
    try { store.setActivePetId(''); } catch (e) {}
    try { wx.removeStorageSync('mm_pet_id'); wx.removeStorageSync('mm_pet_created'); } catch (e) {}
  },

  // create-6：读候选页留下的那次建宠请求。候选页存的是 createPet 的整份请求
  //   （name / imageUrl / species / breed / persona / color / createNew，重画一版时带 id），也兼容包了一层 { payload, ts } 的写法。
  _readPendingCreate() {
    let raw = null;
    try { raw = wx.getStorageSync(PENDING_CREATE_KEY); } catch (e) {}
    if (!raw || typeof raw !== 'object') return null;
    const inner = (raw.payload && typeof raw.payload === 'object') ? raw.payload : raw;
    const pl = Object.assign({}, inner);
    if (!pl.ts) pl.ts = raw.ts || raw.at || raw.savedAt || inner.at || inner.savedAt || 0;
    return pl;
  },
  // create-6（2026-09-19）：候选页点「就是 TA」时没存上、用户选了「先去看看」——那次请求这里补发一次，
  //   不管账号里已经有几只（以前的补救只管「一只都没有」的新用户：已有宝贝的人这只就彻底丢了，出图次数白扣）。
  //   🔴 补发前先按图片本体查一遍：「没保存上」可能只是回包丢了、服务器其实已经建好，不查会建出两只一样的。
  //   返回 true＝补发请求已经发出去、结果还没回来。
  _resendPendingCreate(me, renamed) {
    if (this.data.isDemo) return false;
    if (this._pendingCreating) return true;
    const pl = this._readPendingCreate();
    if (!pl) return false;
    const drop = () => { try { wx.removeStorageSync(PENDING_CREATE_KEY); } catch (e) {} };
    const img = String(pl.imageUrl || pl.avatar || '');
    if (!/^https?:/i.test(img)) { drop(); return false; } // 没有真图救不回形象，别替他建一只挂默认头像的
    if (!me || !Array.isArray(me.pets)) return false;      // 这次拿不到完整名单 → 下次进来再说，别盲发
    const same = me.pets.find((p) => p && p.id && imgId(p.imageUrl || p.avatar) === imgId(img));
    if (same) {
      drop();
      // 服务器其实已经建好了（只是回包丢了）→ 这次打开就是 TA
      if (!pl.id) { try { store.setActivePetId(same.id); } catch (e) {} }
      return false;
    }
    if (pl.id) {
      // 「重新画一版」那种（带 id＝只改那一只）：那只得还在，而且只补 24 小时内的——
      //   没有时间戳的一律不补，免得几天后把一张旧样子盖回去。
      const ts = Number(pl.ts) || 0;
      if (!me.pets.some((p) => p && p.id === pl.id) || !ts || Date.now() - ts > 86400000) { drop(); return false; }
    }
    const payload = Object.assign({}, pl, { imageUrl: img });
    delete payload.ts; delete payload.avatar;
    if (!payload.id) payload.createNew = true;
    this._pendingCreating = true;
    api.createPet(payload).then((r) => {
      this._pendingCreating = false;
      const serverId = r && r.pet && (r.pet.id || r.pet.petId);
      // 「重新画一版」（带 id）存完落到哪一只，只认我们自己带过去的那只（复核补 2026-09-19，同 candidate.js _savePetThenGo）：
      //   线上后台重画完回的是账号里【最早建的那只】（getPetByOwner 取第一只）——拿它的 id 会切到别的宝贝身上。
      const id = serverId ? (pl.id || serverId) : '';
      if (!id) {
        if (r && r.error) {
          drop();
          if (!this._dead) wx.showToast({ title: String(r.error).slice(0, 30), icon: 'none', duration: 2400 });
        }
        this._afterPendingCreate('');
        return;
      }
      drop();
      // 重画的那只换了样子：之前还在做的那单会动版（旧样子）别再接回来（同 candidate.js _rememberSaved）
      if (pl.id) this._clearGenTask(pl.id);
      try { wx.setStorageSync('mm_pet_id', id); wx.setStorageSync('mm_pet_created', 1); } catch (e) {}
      try { store.setActivePetId(id); } catch (e) {}
      this._afterPendingCreate(id, renamed);
    }).catch((e) => {
      this._pendingCreating = false;
      // 名字没过文字检查（不是检测服务抖动）：再发一万次也过不了 → 先用「我的宝贝」把 TA 存住，名字回头再改。
      //   形象已经花过一次出图，丢了比名字不对更伤。
      const d = (e && e.data && typeof e.data === 'object') ? e.data : {};
      const blocked = !!(e && e.status === 422 && (e.code || d.code) === 'content_blocked' && !d.failClosed && d.reason !== 'sec_error');
      if (blocked && !renamed && payload.name !== '我的宝贝') {
        try { wx.setStorageSync(PENDING_CREATE_KEY, Object.assign({}, pl, { name: '我的宝贝' })); } catch (err) {}
        if (this._resendPendingCreate(me, true)) return;
      } else if (blocked) {
        // 换成「我的宝贝」也还是被拦（拦的是别的字）：留着只会每次进来白发一次、永远存不上 → 删掉（复核补 2026-09-19）
        drop();
      }
      this._afterPendingCreate(''); // 网络失败：留着，下次进来再补
    });
    return true;
  },
  _afterPendingCreate(id, renamed) {
    if (this._dead) return;
    if (id) {
      wx.showToast({ title: renamed ? '存好啦，原来的名字用不了，点名字换一个吧' : '刚才那只存好啦', icon: 'none', duration: 2400 });
      const cur = (this.data.pet && this.data.pet.id) || '';
      // 正看着另一只 → 走切宠的全套收尾（掐断会动版轮询、退出装修态），别把新那只套进旧那只的状态里
      if (cur && cur !== id) this.onPickPet({ currentTarget: { dataset: { id: id } } });
      else this.loadPet(false, id);
      return;
    }
    if (this.data.pet) return; // 屏幕上有宝贝在看，就不打扰
    // 一只都没有、正停在遮罩上等它：还留着没补上的 → 请他点一下再试；这次存不了（被拒）→ 照平常那条路走
    if (this._readPendingCreate()) { this._loadFailed = true; this.setData({ bootTip: '刚才那只还没存上，点一下再试一次' }); }
    else this.loadPet(false);
  },

  // petroom-6（2026-09-19）：「重新画一版」前记下的旧样子先放在「待定」槽（mm_prev_avatar_pending_<id>），
  //   服务器上这只的样子真变了才转正成「换回上一版」；没变（进了创建页又退回来 / 没保存上）就丢掉——
  //   不然「换回上一版」换回的就是现在这张：样子没变，会动版却被清掉、名额也不退。
  _settleAvatarStash(me) {
    if (!me || !Array.isArray(me.pets)) return;
    const pl = this._readPendingCreate();
    const waitingId = (pl && pl.id) || ''; // 那次重画没保存上、还等着补发（create-6）→ 先别丢
    me.pets.forEach((p) => {
      if (!p || !p.id) return;
      const key = 'mm_prev_avatar_pending_' + p.id;
      let old = '';
      try { old = wx.getStorageSync(key) || ''; } catch (e) {}
      if (!old) return;
      const now = p.imageUrl || p.avatar || '';
      if (now && imgId(now) !== imgId(old)) { try { wx.setStorageSync('mm_prev_avatar_' + p.id, old); } catch (e) {} }
      else if (p.id === waitingId) return;
      try { wx.removeStorageSync(key); } catch (e) {}
    });
  },

  // 后端宠物字段 → 前端渲染字段（后端 imageUrl/personaType/personaName ↔ 前端 avatar/persona）
  normalizeServerPet(p) {
    if (!p) return null;
    return {
      id: p.id,
      name: p.name || '我的宝贝',
      avatar: p.avatar || p.imageUrl || '',
      // 编辑主页要回填的资料字段（后端 /api/me 已带；缺则留空，编辑时填）
      species: p.species || '',
      age: p.age || '',
      // M-AGE（2026-09-19 合并时补）：首页成长气泡按「写下年龄那天」往上长要用到建档日；ageGrows＝新后台才有的标记（lib/pets.js）。
      createdAt: p.createdAt || '', ageGrows: !!p.ageGrows,
      breed: p.breed || '',
      color: p.color || '',
      tags: Array.isArray(p.tags) ? p.tags : [],
      signatureMove: p.signatureMove || '',
      declaration: p.declaration || '',
      bio: p.bio || '', // P0-4 灵魂小传（一句话故事）：后端 bio 列部署后由服务端带；未部署时由本地兜底
      homeLayout: Array.isArray(p.homeLayout) ? p.homeLayout : [], // 主页装修块布局(顺序/尺寸/类型)
      profile: normalizeProfile(p.profile),
      // 会的本领（2026-09-18）：从服务器原始 profile 读（normalizeProfile 不认这一项），只留清单里的词、最多 3 样。
      //   跟着 store.setMyPet 进本地缓存 → 离线秒开、朋友主页「主人预览」（visitor applyMine）都读得到。
      skills: petSkills.cleanLabels(p.profile && p.profile.skills),
      mood: p.mood,
      moodEmoji: p.moodEmoji,
      // 后端扁平字段 → persona 对象（含 emoji/tagline 等，AI 初判/测试都带）。
      // 缺则留 null，由 applyPet 按名字 hash 稳定兜底（绝不写死 ISFP）。
      persona: p.persona || (p.personaType ? { type: p.personaType, name: p.personaName, emoji: p.personaEmoji, tagline: p.personaTagline, match: p.personaMatch } : null),
      scene: p.scene || '',
      // 透明会动主页：worker 产出后由 _pollVideo 回填；服务器若已存则带上
      idleAnim: p.idleAnim || pickAnim(p.idleWebp, p.idleGif) || '',
      idleAnimGif: p.idleGif || '', // webp 真机加载失败时降级到 GIF（各端都能动），再不行才退静态头像
      idleWebp: p.idleWebp || '',   // 重做对比/重新持久化需原始 webp+gif（缺则选"原版"会存空、清掉动画）
      idleGif: p.idleGif || '',
      // 会的本领点下去要播的那几段（本领名 → {webp,gif}，后台 lib/pet-clips.js 发来；没有就 null）。
      skillClips: (p.skillClips && typeof p.skillClips === 'object') ? p.skillClips : null,
      // 「把本领做成动作」（2026-10-08 技能动画批 · /api/me 每只给）：能不能做、能做哪几样、还剩几段、有没有在学、在学哪几样。
      //   null＝这只做不了（没绑牌 / 非猫狗 / 老后台）→ 舞台上不摆「做成动作」（E7 E①）。
      skillGen: (p.skillGen && typeof p.skillGen === 'object') ? p.skillGen : null,
      // 「会动按绑定金属身份牌解锁」（2026-10-04）：后台按只给的两个字。老后台没有这两个键 → undefined，
      //   applyPet 里 videoGenOpen 缺省时回落账号级 _userVideoGen（老口径），animUnlocked 缺省按没绑。
      animUnlocked: p.animUnlocked === true,
      videoGenOpen: (typeof p.videoGenOpen === 'boolean') ? p.videoGenOpen : undefined,
      poster: p.poster || '',       // 会动版首帧静态图（占位，与视频完全重合；缺则占位落 avatar、构图略差）
      videoGenCount: p.videoGenCount || 0, // 会动版已生成次数（必修3：缺则按钮永远从0算、用满后还显示、点了报错）
      video: p.video || '',
      updatedAt: p.updatedAt || '', // P1-7 合并用：服务端最后更新时间，和本地 _editedAt 比较谁更新
    };
  },

  // ===== 家人一起养（2d·Seg D）：家人打开的别人家宝贝主页 =====
  // 家人那条接口拿回来的是 familyPetView 白名单那一份（lib/pet-access.js）——会动形象、本领、性格、
  //   相处、场景都在；开销 / 遛弯 / 走丢设置 / 主人联系方式这些后台根本不给。所以这条路径天然看不到
  //   私密的，不是「前端藏起来」。再用 friendView 把主人专属的按钮关掉，正文换成只读的顺手记。
  // 🔁 2026-10-14 页面加载提速：以前一进来只有一层「正在推开小屋的门…」，等家人信息回来才摆，打卡格再等一轮。
  //   现在：① 上一次看过这只就先摆上一次的（本机快照，按账号 + 这只）；② 今天的打卡和家人信息一起发，不再串着等；
  //   ③ 家人信息回来再按最新的摆一遍（打卡不重发）。后台说不是家人 / 没这只 → 照旧回首页，快照一起删掉。
  loadFamilyPet(petId, fromJoin) {
    if (!petId) { this._familyGone(); return; }
    this.setData({ bootTip: '正在推开小屋的门…', isDemo: false });
    // 发请求这一刻的改动计数：回来 seedFromServer 判断这份是不是比期间记的还旧（同 loadPet）。
    try { this._famSeqAt = (petRecords.seqSnapshot() || {})[petId] || 0; } catch (e) { this._famSeqAt = 0; }
    const ckP = api.getCheckins(petId);
    ckP.catch(() => {}); // 先接住：家人信息没回来之前这边失败，别冒成「未处理的错误」
    this._famCkEarly = { petId, p: ckP };
    const snapKey = 'fam_' + petId;
    const snap = pageCache.read(snapKey);
    if (snap && snap.v && snap.v.pet && snap.v.pet.id === petId) {
      this._famMe = snap.v.me || null;
      this.applyFamilyPet(snap.v.pet, snap.v.me || null, true);
    }
    api.familyForPet(petId).then((res) => {
      // 🔴 后端这条对「家人」返回的是 { role:'member', me, pet }（role 是看的人的身份；pet.role 里才是 'family'）。
      //   别判成 'family'（那是 res.pet.role）——判错会把家人一律当「不是家人」弹回首页。
      if (!res || res.role !== 'member' || !res.pet) { pageCache.drop(snapKey); this._familyGone(); return; }
      this._famMe = res.me || null; // 我在这家的那一行（到期提醒开没开，排 bug 5-8）
      this.applyFamilyPet(res.pet, res.me || null);
      pageCache.write(snapKey, { pet: res.pet, me: res.me || null });
      // ⑦b：主人同意后第一次进来，说一次「看不到什么」，点「知道啦」记个标记、以后不再出现。
      // 🔁 排 bug 低（2026-10-13）：以前只认 from=join——从推送 /「我的」/ 问候页第一次进来的家人一次都看不到。
      //   现在不管从哪进来，这一只没看过就说一次（标记照旧按宠物记）。fromJoin 留着给埋点用。
      void fromJoin;
      {
        let seen = false;
        try { seen = !!wx.getStorageSync('mm_fam_intro_' + petId); } catch (e) {}
        if (!seen) this.setData({ showFamilyIntro: true });
      }
    }).catch((e) => {
      // 总闸关着 → 后端 503，说一句温柔的。
      if (e && e.status === 503) { this.setData({ bootTip: '家人一起养还没开放，先回首页看看' }); return; }
      //   现在只有后台明确说不是 / 没这只（403 / 404 / 410）才回首页；没连上（没有状态码 / 5xx）就留在遮罩上说一句，点一下再拉（onRetryLoad）。
      const st = e && e.status;
      if (st === 403 || st === 404 || st === 410) { pageCache.drop(snapKey); this._familyGone(); return; }
      if (this.data.familyView && this.data.pet && this.data.pet.id === petId) return; // 已经摆着上一次的：留着，不盖成「没连上」
      this._familyRetryId = petId;
      this._loadFailed = true;
      this.setData({ bootTip: '刚才没连上，点一下再试' });
    });
  },
  _familyGone() { try { wx.reLaunch({ url: '/pages/home/home' }); } catch (e) {} },

  // 把 familyPetView 那一份映射成舞台要的样子。刻意【不走】主人的 applyPet——那后半段全是主人专属副作用
  //   （首访防丢牌、工作台、我的动态、会动版生成、回赠），对家人一条都不该跑；在那里挨个判 familyView
  //   去关，漏一个就是一次泄漏。这里只设家人该有的字段，复用三个纯函数：normalizeServerPet（字段对齐）、
  //   resolveDisplayPersona（性格）、_identityStatus（身份行）。主人专属按钮交给 friendView 关。
  //   fromSnap＝本机上一次的那份（loadFamilyPet 先摆的）：只摆，不灌进本机记录机——旧的那份不能当「刚从服务器对过」。
  applyFamilyPet(fpet, me, fromSnap) {
    const pet = this.normalizeServerPet(fpet);
    // 健康记录从服务器原始 profile 读（normalizeProfile 会把 health 剥掉）——和主人页同一处来源。
    this._serverProfile = (fpet && fpet.profile && typeof fpet.profile === 'object') ? fpet.profile : null;
    // 把白名单那份灌进本机记录机（和主人 loadPet 同一套）：① 顺手记读本机优先；② 家人「记一条」要本机先「对过」(isFresh)，
    //   否则 petRecords 会去调 /api/me（主人专属）重对——家人没有那条。灌完 isFresh=true，mutate 就能直接按条推 healthOps。
    if (!fromSnap) { try { if (pet && pet.id) petRecords.seedFromServer(pet.id, fpet, this._famSeqAt); } catch (e) {} }
    // 🔴 性格直接用接口给的这一份，【不走】resolveDisplayPersona：那个会先读本机 mm_persona 测试缓存，
    //   而家人模式没跑过 loadPet、_petCount 没设 → _onlyOnePet() 恒真 → 家人自己测过的那条老全局结果
    //   会被套到别人家的宠物上（显示成别人宠物的性格）。家人看的性格永远以主人那边的为准。
    const seed = pet.id || pet.name;
    const persona = resolvePersona(pet.persona ? Object.assign({ seed: seed }, pet.persona) : { seed: seed, source: 'ai_guess' });
    // 「你记的」判据＝自己的账号编号(userId)，不是接口 me.id（那是 pet_members 的行号，和记录里的 by.uid 对不上）。
    //   userId 在 /api/me 时缓存过 mm_user_id（petless 用户进首页也会 getMe，一般都有）；拿不到就不标「你记的」，不乱标。
    let meId = '';
    try { meId = wx.getStorageSync('mm_user_id') || ''; } catch (e) {}
    const patch = {
      loading: false, isDemo: false, pet,
      friendView: true,   // 复用：把主人专属的东西（装修 / 编辑 / 聊聊 / 发给朋友 / 那排把戏）整块藏掉
      familyView: true,
      editingZone: '',
      familyMeId: meId,
      personaType: persona.type, personaName: persona.name, personaEmoji: persona.emoji, personaTagline: persona.tagline,
      personaIsGuess: false,
      peekSkills: petSkills.normalizeSkills(pet && pet.skills), // 舞台右排本领（和朋友那边同一套，点了蹦一下）
      canGenVideo: false, rawImg: false, videoDone: true,
      bubble: '',
      baseFail: (this.data.pet && this.data.pet.id === pet.id) ? this.data.baseFail : false,
    };
    Object.assign(patch, this._identityStatus(pet, false, persona));
    // 名字下那行年龄＝白名单直接给的（familyPetView 带 age），不用再问一遍公开接口。
    patch.stageSubLine = this._stageSubLine(this._familyAgeText(pet), persona);
    // 场景（和 applyPet 同一套口径的压缩版）：内置只剩「简约渐变」，自定义上传背景走 http 分支。
    const isCustomBg = /^https?:\/\//i.test(pet.scene || '');
    const sc = SCENES.find((s) => s.key === pet.scene) || (isCustomBg ? null : SCENES.find((s) => s.key === DEFAULT_SCENE_KEY));
    if (sc) { patch.sceneKey = sc.key; patch.sceneBg = sc.bg; patch.sceneLabel = sc.label; patch.sceneIsGrad = /^grad:/.test(sc.bg); patch.bubble = sc.bubble; }
    else if (isCustomBg) { patch.sceneKey = pet.scene; patch.sceneBg = pet.scene; patch.sceneLabel = '我的背景'; patch.sceneIsGrad = false; }
    else { patch.sceneKey = 'plain'; patch.sceneBg = 'grad:dawn'; patch.sceneLabel = '简约 · 纯色渐变，只看 TA'; patch.sceneIsGrad = true; }
    if (!patch.bubble) patch.bubble = BUBBLES[0];
    Object.assign(patch, this._familyRecords(pet, meId));
    // E7（2026-10-11）：紫钮「和 TA 说」＝家人版问问 TA（绝不读主人私密日记，见 onAskAssistant 家人分支）。
    patch.talkUrl = '/pages/family-ask/family-ask?petId=' + encodeURIComponent(pet.id || '');
    patch.talkGo = '问问 TA ›'; // 头顶气泡说平常话时，右边那行小字（家人进的是家人版小助手）
    this.setData(patch);
    if (pet.idleAnim) this._armAnimReadyFallback();
    this._armIdle();
    // E7 B①②：家人也有今天的打卡（同一排，谁点的写谁）和日常流（家人 + 所有人两档），后台按身份给。
    //   🔁 2026-10-14：跟家人信息一起发出去的那一个（loadFamilyPet）先用上；同一次加载里第二遍摆不再发。
    if (pet.id) {
      const early = this._famCkEarly;
      if (early && early.petId === pet.id && !early.used) { this._famCkEarly = { petId: pet.id, used: true }; this._loadCheckins(pet.id, early.p); }
      else if (!(early && early.used && early.petId === pet.id)) this._loadCheckins(pet.id);
    }
  },
  _familyAgeText(pet) {
    const a = String((pet && pet.age) || '').trim();
    if (a) return a;
    try { return hookUtil.ageText(pet.id, pet, this._serverProfile) || ''; } catch (e) { return ''; }
  },
  // 家人首页正文（只读）：最近一件到期的养护 + 最近体重 + 最近几条记录。数据全来自白名单 health。
  //   「谁记的」这一刀只认得出自己记的（by.uid＝自己＝「你记的」）；别人记的要后台把称呼翻出来，
  //   跟后续那刀一起上（见 FAMILY_2D_PROGRESS）。不猜、不乱标。
  _familyRecords(pet, meId) {
    const out = { familyDue: null, familyDueText: '', familyWeight: '', familyRecs: [], famCards: [] };
    if (!pet || !pet.id) return out;
    try { out.familyDue = hookUtil.soonestDue(pet.id, this._serverProfile); } catch (e) {}
    if (out.familyDue) {
      const dd = out.familyDue.days;
      out.familyDueText = dd < 0 ? '已过期，记得补上' : (dd === 0 ? '今天到期' : '还有 ' + dd + ' 天');
    }
    try { out.familyWeight = hookUtil.latestWeight(pet.id, this._serverProfile) || ''; } catch (e) {}
    // 记录流读本机那份（seed 灌过、记一条又就地改过，是最新的）；本机空了才回落接口那份。
    let local = null;
    try { local = (store.getPetData(pet.id) || {}).health; } catch (e) {}
    const h = (local && typeof local === 'object' && Object.keys(local).length) ? local : ((this._serverProfile && this._serverProfile.health) || {});
    const rows = [];
    const push = (date, by, icon, title) => { if (title) rows.push({ date: String(date || ''), uid: (by && by.uid) || '', icon, title }); };
    (h.weights || []).forEach((r) => push(r.date, r.by, 'scale', r.value ? ('称了体重 · ' + r.value + (r.unit === 'g' ? ' 克' : ' 公斤')) : ''));
    (h.vaccines || []).forEach((r) => push(r.date, r.by, 'bell', (r.name ? '打了疫苗 · ' + r.name : '打了疫苗')));
    (h.deworming || []).forEach((r) => push(r.date, r.by, 'pill', (r.name ? '驱虫 · ' + r.name : '做了驱虫')));
    (h.cares || []).forEach((r) => push(r.date, r.by, 'paw', (r.name || '做了一次护理')));
    (h.medications || []).forEach((r) => push(r.date, r.by, 'pill', (r.name ? '喂了药 · ' + r.name : '喂了药')));
    (h.poops || []).forEach((r) => push(r.date, r.by, 'poop', (r.none ? '便便 · 今天没拉' : ('便便' + (r.shape ? ' · ' + r.shape : '')))));
    (h.symptoms || []).forEach((r) => push(r.date, r.by, 'heart', ('身体状况' + ((r.tags && r.tags.length) ? ' · ' + r.tags.slice(0, 2).join('、') : ''))));
    rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    out.familyRecs = rows.slice(0, 6).map((r) => ({
      icon: '/assets/icons/' + r.icon + '.svg',
      title: r.title,
      when: this._familyWhen(r.date),
      who: (meId && r.uid && r.uid === meId) ? '你记的' : '',
    }));
    // E7 B①②（2026-10-11）：家人那边的顺手记卡（打卡那一排在它上面）。和主人那边同一种「凹槽」卡，只是少了主人的事：
    //   没有「养宠开销」、没有「编辑」和「＋ 加个常用的」（家人这边没有的，见图 B② 说明）。
    //   ① 快到日子的那一件（7 天内整条变紫、「做完了」；远的照常一格）② 记体重（上次多少）③ 别喂这些（主人填过才有）④ 记一条（便便 / 喂药 / 护理…）
    const cards = [];
    const due = out.familyDue;
    if (due) {
      const near = due.days <= 7;
      cards.push({
        key: 'due', wide: true, purple: near, icon: '/assets/icons/bell.svg', title: due.name || due.tag || '下一件事',
        sub: out.familyDueText, act: (near && due.kind && due.id) ? '做完了' : '',
      });
    }
    cards.push({ key: 'weight', icon: '/assets/icons/scale.svg', title: '记体重', sub: out.familyWeight ? ('上次 ' + out.familyWeight) : '还没称过', arrow: true });
    const allergy = String((h && h.allergies) || '').trim();
    if (allergy && !/^(无|没有|暂无|没|不知道|不清楚)$/.test(allergy)) {
      cards.push({ key: 'allergy', icon: '/assets/icons/ban.svg', title: '别喂这些', sub: allergy.replace(/\s+/g, ' ').slice(0, 12), arrow: true, full: allergy });
    }
    cards.push({ key: 'rec', icon: '/assets/icons/note.svg', title: '记一条', sub: '便便 · 喂药 · 护理', arrow: true });
    out.famCards = cards;
    return out;
  },
  // 家人顺手记卡点了：体重 / 记一条 → 那张「记一条」半屏；别喂这些 → 把主人写的全文念一遍（只读，家人不改主人的资料）。
  onFamCardTap(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'weight') { this.setData({ showFamRec: true, recKind: 'weight', recText: '', recWeight: '', recPoop: '' }); return; }
    if (key === 'rec') { this.onFamRecordOpen(); return; }
    if (key === 'allergy') {
      const c = (this.data.famCards || []).find((x) => x.key === 'allergy');
      if (c) wx.showModal({ title: '别喂这些', content: c.full || c.sub, showCancel: false, confirmText: '知道了' });
    }
  },
  // 家人点「做完了」（快到日子的那一件）：补一条「今天做过了」的记录，下次日子照这件事的周期往后排。
  //   和主人那颗（onBenchToolAct）的区别：主人会顺手把旧那条的下次日期清掉；家人改不了主人记的那条（后台 onlyOwn），
  //   所以只新记一条——到期扫描按「同名里最新的那条」算（fieldChips.currentDueRecords），新的一条就把日子顶过去了。
  onFamDueDone() {
    const pet = this.data.pet;
    if (!pet || !pet.id || this.data.familyView !== true) return;
    let due = null;
    try { due = hookUtil.soonestDue(pet.id, this._serverProfile); } catch (e) {}
    const KIND_LIST = { vaccine: 'vaccines', deworming: 'deworming', care: 'cares' };
    const listKey = due && KIND_LIST[due.kind];
    if (!listKey || !due.id) return;
    const today = benchUtil.todayStr();
    const name = due.name || due.tag || '';
    let next = '';
    petRecords.mutate(pet.id, (d) => {
      d.health = d.health || {};
      const list = (d.health[listKey] || []).slice();
      const src = list.find((r) => r && r.id === due.id);
      const days = fieldChips.cycleDaysFor(due.kind, name, this._petAgeMonths(), { species: pet.species || '', cycle: Number(src && src.cycleDays) || 0 });
      next = days ? fieldChips.nextDueFrom(today, days) : '';
      const entry = { id: 'r' + Date.now().toString(36), name: name, date: today, next: next, note: '', cycleDays: Number(src && src.cycleDays) || 0 };
      if (this.data.familyMeId) entry.by = { uid: this.data.familyMeId };
      list.unshift(entry);
      d.health[listKey] = list;
    });
    this._refreshFamilyRecords();
    try { wx.vibrateShort({ type: 'light' }); } catch (e) {}
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(next || '');
    wx.showToast({ title: m ? ('记好了 · 下次 ' + Number(m[2]) + '月' + Number(m[3]) + '日') : '记好了', icon: 'none' });
    track('family_due_done', { petId: pet.id, kind: due.kind });
  },
  _familyWhen(date) {
    const d = String(date || '').trim();
    const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return d;
    return Number(m[2]) + '月' + Number(m[3]) + '日';
  },
  onFamilyIntroOk() {
    const petId = this.data.pet && this.data.pet.id;
    if (petId) { try { wx.setStorageSync('mm_fam_intro_' + petId, 1); } catch (e) {} }
    this.setData({ showFamilyIntro: false });
  },

  // ── 家人「记一条」（2d·Seg D2）：和主人记同一处（profile.health、同一套记录机），只是走按条写 healthOps ──
  //   权限由后端兜住：家人只能改删自己记的那条、文字格不能改（lib/pet-health-ops.js onlyOwn）。这里只管新记。
  _refreshFamilyRecords() {
    const pet = this.data.pet;
    if (pet && pet.id) this.setData(this._familyRecords(pet, this.data.familyMeId));
  },
  onFamRecordOpen() { this.setData({ showFamRec: true, recKind: '', recText: '', recWeight: '', recPoop: '' }); },
  onFamRecClose() { this.setData({ showFamRec: false }); },
  onFamRecKind(e) { this.setData({ recKind: (e.currentTarget.dataset.k || ''), recText: '', recWeight: '', recPoop: '' }); },
  onFamRecText(e) { this.setData({ recText: (e.detail && e.detail.value) || '' }); },
  onFamRecWeight(e) { this.setData({ recWeight: (e.detail && e.detail.value) || '' }); },
  // 排 bug 低（2026-10-13）：家人「记一条」不在本页放原生输入框（iOS 18.4+ 会让整页点不动），点一下去写字页填
  onFamRecWeightTap() {
    this._openTextPage({
      text: this.data.recWeight || '', title: '称了多少', placeholder: '直接填数字，比如 4.5', max: 8, multiline: false,
      onDone: (val) => this.setData({ recWeight: String(val || '').replace(/[^0-9.]/g, '') }),
    });
  },
  onFamRecTextTap() {
    const k = this.data.recKind;
    this._openTextPage({
      text: this.data.recText || '', title: k === 'medication' ? '喂了什么药' : (k === 'vaccine' ? '打了什么疫苗' : '驱的什么虫'),
      placeholder: k === 'medication' ? '比如 心丝虫预防药' : '可以不填', max: 30, multiline: false,
      onDone: (val) => this.setData({ recText: String(val || '').trim() }),
    });
  },
  onFamRecPoop(e) { this.setData({ recPoop: e.currentTarget.dataset.v || '' }); },
  onFamRecCare(e) { this.setData({ recText: e.currentTarget.dataset.v || '' }); },
  onFamRecSave() {
    const pet = this.data.pet;
    if (!pet || !pet.id || this.data.familyView !== true) return;
    const kind = this.data.recKind;
    const meId = this.data.familyMeId || '';
    const by = meId ? { uid: meId } : undefined; // 本机先标「你记的」；后端会按登录身份重新盖一遍（家人一定是自己）
    const today = benchUtil.todayStr();
    let listKey = '';
    let entry = null;
    let toast = '记好了';
    //   共养要看得到谁做的」一致）。以前是往用药清单里加一条、不带日期，清单越记越长；用药清单只有主人在资料里改。
    //   主人没打开「喂药」这一项时，这颗 chips 本来就不摆（famHasMed）；万一点到了就说一句。
    if (kind === 'medication') {
      if (!(this.data.checkins || []).some((c) => c && c.kind === 'med')) { wx.showToast({ title: '主人还没打开「喂药」这一项', icon: 'none' }); return; }
      this.setData({ showFamRec: false });
      this.onCheckinTap({ currentTarget: { dataset: { kind: 'med' } } }); // 一小时内有人喂过会先问一句，和首页点那格一样
      track('family_record_add', { petId: pet.id, kind: 'med_checkin' });
      return;
    }
    if (kind === 'weight') {
      const unit = fieldChips.weightUnitFor(pet.species || '');
      const value = fieldChips.roundWeight(Number(this.data.recWeight), unit);
      if (!(value > 0)) { wx.showToast({ title: '体重要大于 0 哦', icon: 'none' }); return; }
      listKey = 'weights';
      entry = { id: 'w' + Date.now().toString(36), value: value, unit: unit, date: today, source: 'user', verified: false, updatedAt: today };
      toast = '记下啦 · ' + value + unit;
    } else if (kind === 'poop') {
      const v = this.data.recPoop;
      if (!v) { wx.showToast({ title: '先选一个', icon: 'none' }); return; }
      listKey = 'poops';
      entry = (v === 'none') ? { id: 'p' + Date.now().toString(36), date: today, none: true } : { id: 'p' + Date.now().toString(36), date: today, shape: v };
    } else {
      const name = String(this.data.recText || '').trim();
      // 🔁 排 bug 5-10（2026-10-13）：家人记护理 / 疫苗 / 驱虫，下次日期照首页「做完了」同一套算（fieldChips.nextForDone：
      //   同名那条自己的周期 → 词表 → 疫苗驱虫常规周期，幼宠联苗按月龄）。以前 next 一律空——同名里这条最新，
      //   后台和首页都只看最新那条，主人那件的周期提醒从此消失（洗澡每月一次，妈妈记一笔就再也不提醒了）。
      //   只有「有同名的旧记录」或「名字在词表里」才算；一句泛泛的「疫苗」「驱虫」没有依据，不编日子。
      const nextFor = (k, nm) => {
        const lk = k === 'care' ? 'cares' : (k === 'vaccine' ? 'vaccines' : 'deworming');
        const h = ((store.getPetData(pet.id) || {}).health) || {};
        const same = (h[lk] || []).filter((r) => r && String(r.name || '').trim() === nm);
        const src = same.sort((a, b) => String(b.date || b.next || '').localeCompare(String(a.date || a.next || '')))[0] || null;
        if (!src && !fieldChips.reminderItem(nm, pet.species || '')) return { next: '', cycleDays: 0 };
        return fieldChips.nextForDone(k, nm, src, pet.species || '', this._petAgeMonths(), today);
      };
      const withNext = (base, k) => {
        const dn = nextFor(k, base.name);
        return Object.assign(base, { next: dn.next || '' }, Number(dn.cycleDays) > 0 ? { cycleDays: Number(dn.cycleDays) } : {});
      };
      if (kind === 'care') {
        if (!name) { wx.showToast({ title: '先选或写一个', icon: 'none' }); return; }
        listKey = 'cares'; entry = withNext({ id: 'r' + Date.now().toString(36), name: name, date: today, note: '' }, 'care');
      } else if (kind === 'medication') {
        if (!name) { wx.showToast({ title: '写一下喂了什么', icon: 'none' }); return; }
        listKey = 'medications'; entry = { id: 'm' + Date.now().toString(36), name: name };
      } else if (kind === 'vaccine') {
        listKey = 'vaccines'; entry = withNext({ id: 'v' + Date.now().toString(36), name: name || '疫苗', date: today, note: '' }, 'vaccine');
      } else if (kind === 'deworming') {
        listKey = 'deworming'; entry = withNext({ id: 'd' + Date.now().toString(36), name: name || '驱虫', date: today, note: '' }, 'deworming');
      }
      if (entry && entry.next) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.next);
        if (m) toast = '记好了 · 下次 ' + Number(m[2]) + '月' + Number(m[3]) + '日';
      }
    }
    if (!listKey || !entry) { wx.showToast({ title: '先选一类', icon: 'none' }); return; }
    if (by) entry.by = by;
    // mutate 本机就地改 + 自动按条推（isFresh 已由 seedFromServer 置真）→ api.healthOps，不触发整份 PATCH。
    petRecords.mutate(pet.id, (d) => {
      d.health = d.health || {};
      const list = (d.health[listKey] || []).slice();
      list.unshift(entry);
      d.health[listKey] = list;
    });
    this.setData({ showFamRec: false });
    this._refreshFamilyRecords();
    try { wx.vibrateShort({ type: 'light' }); } catch (e) {}
    wx.showToast({ title: toast, icon: 'none' });
    track('family_record_add', { petId: pet.id, kind: kind });
  },

  // 建设期：用户本地已创建的宠物(candidate.onAccept 存的 mm_mypet)。云托管由 getMe 真实数据替换。
  fromLocal() {
    const p = store.getMyPet();
    if (p && p.avatar) {
      // 老数据兜底：本地宠物没存 id 但 mm_pet_id 有(早于本次修复创建的)→ 回填，分享深链才指向这只
      if (!p.id) { try { const sid = wx.getStorageSync('mm_pet_id'); if (sid) p.id = sid; } catch (e) {} }
      this.applyPet(p, false); // 不再进房自动生成会动版（改「点击才生成」onGenVideo，省 token）
    } else this.goHome(); // 真无宠物 → 价值铺垫 home（绝不自造 demo 猫）
  },
  goHome() {
    // 防路由死循环：home 会把「已建宠老用户」自动送回宠物房 → 从宠物房主动去 home 前打个时间标，home 见标就不弹回
    try { wx.setStorageSync('mm_from_pet_nav', Date.now()); } catch (e) {}
    // 顺手清掉过期的「已建宠」脏标记：不清的话，那个时间标一过(8s)，下次冷启动 home 又会照着脏标记
    //   把人弹进宠物房、这里再把人弹回 home——冷启动 home↔pet 双闪循环。
    // 🚫 只认服务端权威证据(_serverSaysNoPet = getMe 成功回包且账号里一只都没有，且本地也拿不出宠物才走到这)。
    //    绝不按"本地没缓存"就判无宠——换新手机的有宠用户本地本来就是空的，那样清会把人锁在首页。
    // 🚫 只清 mm_pet_created，不动 mm_pet_id：后者还兼着 _rescueLocalPet 的「这只曾经落过库」守卫，
    //    清了会让用户自己删掉的宠物被静默重建。
    if (this._serverSaysNoPet) { try { wx.removeStorageSync('mm_pet_created'); } catch (e) {} }
    //    跳过来又被弹回去，全程一句话都没有，看着就是「点了没反应」）。
    //    home 收到 back 参数会说一句人话，并且因为 query 非空，它的「老用户自动直达宠物房」也不会再
    //    把人弹回来（那正是这一跳一回的另一半）。两种原因分开：
    //      nopet  = 服务端确认这个账号名下一只都没有 → 请他新建
    //      offline= 没问到（网络/接口不通，比如连的是测试号 appid 那种连不上后端的环境）→ 请他稍后再试，
    //               绝不能对他说「你没有宠物」，那是我们没问到、不是他没有。
    const why = this._serverSaysNoPet ? 'nopet' : 'offline';
    wx.reLaunch({ url: '/pages/home/home?back=' + why });
  },

  // 从性格报告页 / 测试返回时，按最新 mm_persona 刷新顶部「性格」卡（测完即时反映，不再显示旧的 AI 初判）。
  // 首次进入由 onLoad→applyPet 设置；pet 未就绪时跳过（避免覆盖加载态）。
  onShow() {
    // 页面级曝光（2026-08-08 补）：这一页此前**一个页面级埋点都没有**，等于所有转化率
    //   （分享率/装修率/记录率）都缺分母、算不出来。放在最前面、不受下面任何早退分支影响。
    track('pet_room_view', { demo: !!this.data.isDemo });
    // 全局分享兜底刚刚又把「分享到朋友圈」打开了（它的 onShow 先跑），这里再关掉（M-SHARE，原因见 onLoad）
    this._hideTimelineMenu();
    // 底栏是微信原生标签（2026-10-19）：亮「首页」那一格、紫钮去对地方；再接别处要求的事（看哪只 / 打开「TA 的样子」/ 重新加载）
    if (this.data.inTab) { tabNav.syncTabBar(this, { talkUrl: this.data.talkUrl || '' }); this._onTabIntent(true); }
    // 家人一起养（2d·Seg D）：家人看的是别人家的宠物，下面那套「按 activePetId 复查、不同就重新 loadPet」
    //   全是主人自己宠物列表的逻辑——跑下去会把家人自己的当前宝贝灌进这个家人页。家人页在 onLoad 一次性
    //   加载好，onShow 什么都不用做（这一刀只读）。以后要做「回到页面刷新记录」在这里补 loadFamilyPet。
    // E7（2026-10-11）：左上铃铛的小点每次回到首页都对一下（60 秒缓存，大多数时候不发请求）。
    if (!this.data.isDemo) this._armBell();
    // 从日常 / 帖子详情 / 问候回来：打卡格按后台刷新一次，头顶那句也重挑（第一次进页面由 applyPet 那一路拉，不重复）。
    const shownPet = this.data.pet;
    if (this._homeShownOnce && shownPet && shownPet.id && !this.data.isDemo) {
      // 🔁 2026-10-14：以前每回来一次都重拉。现在别处写过（记了一笔、打了卡…）或者隔了 1 分钟以上才拉。
      if (!pageCache.fresh(this._ckAt, 60000)) this._loadCheckins(shownPet.id);
      this._refreshBubble();
      if (this.data.skillLearning) this._pollSkill(); // 离开时停了问「做好没」，回来接着问
    }
    this._homeShownOnce = true;
    if (this.data.familyView) return;
    // 「顺手记」曝光按"这次真正打开页面看到了"记一次，不是每次 setData 记一次（同 _suggShownForKey 的做法）。
    //   ⚠️ 必须在下面所有 return 之前重置：首次进页面时 pet 还没到，onShow 会在 `if (!pet) return` 早退，
    //      真正渲染工作台的是随后的 applyPet → _rebuildBench。
    this._benchViewed = false;
    // 全封闭邀请制大门：pet 是老用户冷启动默认落点，非 member(且 INVITE_ONLY 开着)→ gate 引导页。
    //   有宠物的老用户后端 viaPet 豁免 + 本地缓存秒放行，绝不误伤；开关关(默认)时零动作。
    try { require('../../utils/circle').guardGate('pet'); } catch (e) {}
    // 切换宠物后回到这页要能感知到（2026-07-29）：档案页顶栏「切换 ⇄」现在是这页的常规去处
    //   （顶栏胶囊改开档案，见 onMore），「胶囊→切换→返回」成了主路径。loadPet 只在 onLoad 读一次
    //   activePetId，onShow 从不复查——以前几乎踩不到的边角，现在会天天发生：切完宠物回来，
    //   主页还停在旧那只。这里比对一次，不同就重新走 loadPet；先清空 pet 借用现成的 .boot-mask
    //   （它本来就是给"还没有 pet 数据"准备的柔光遮罩），绝不让旧宠物的舞台先露出来再被换掉。
    // 🔴 官方示例房不参与（petroom-7，2026-09-19）：示例房的 pet.id 是 'mimi'，有宝贝的人点首页
    //   「先翻翻别人家那一张」进来，这里一比「当前在玩的是哪只」≠ mimi，就把示例换成了他自己的宝贝——
    //   咪咪一闪就没了。示例房没有切宠入口，离开它都是跳新页，这条守卫没有副作用。
    try {
      const activeId = store.getActivePetId && store.getActivePetId();
      const curId = this.data.pet && this.data.pet.id;
      if (!this.data.isDemo && activeId && curId && activeId !== curId) {
        // ⚠️ 换宠物前必须先退出任何编辑态：applyPet 里「正在装修就不重置 homeLayout」那条守卫
        //   （防网络回包冲掉没保存的摆法）在这条路径上会反过来咬人——新宠物会套用上一只的摆法。
        //   这里显式清零，让 applyPet 老老实实按新宠物的 homeLayout 重铺。
        clearTimeout(this._sheetFadeTimer);
        // 🔴 P1-7 换宠物前必须先把「正在生成会动版」这条线掐断：轮询成功分支是按**当时**那只写库的，
        //   不掐断就会把猫 A 的会动版写进狗 B 的档案（B 原有的被盖掉、朋友看到的也是 A、A 那次额度白花）。
        //   任务记录还留在 storage 里（mm_genv_task_<A>），切回 A 时 _resumeGenVideo 会接着盯，不丢。
        clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
        this._genEpoch = (this._genEpoch || 0) + 1; // petroom-10：上一只还在路上的「让 TA 动起来」回包不许再碰这一页
        this._regenFrom = null;
        this.setData({ editingZone: '', friendView: false, sheetFading: false, blocksDragging: false, benchDragging: false, pet: null, genVideoing: false, compare: null });
        this.loadPet(false, activeId);
        return;
      }
    } catch (e) {}
    const pet = this.data.pet;
    if (!pet) return;
    this._refreshLostStrip(); // 2026-09-19 M-LOST-SYNC：从资料页开 / 关走丢回来，红条要立刻对上（见该函数）
    if (this.data.genVideoing) this._setGenVideoFeedback('resume');
    // 在做照护卡那页挑了本领（2026-09-18 · 第二个入口）：那边存成功时顺手写进了本地「我的宠物」，
    //   回到这页右排马上换上——这页 onShow 不会重新拉宠物，不接这一下就要等下次重新进页面。
    if (!this.data.isDemo && pet.id) this._pickUpSkills(pet);
    const persona = this.resolveDisplayPersona(pet, this.data.isDemo);
    this.setData({
      personaType: persona.type,
      personaName: persona.name,
      personaEmoji: persona.emoji,
      personaTagline: persona.tagline,
      personaIsGuess: persona.source === 'ai_guess' && !this.data.isDemo,
    });
    // 从 AI 助手/动态/养宠数据回来数据可能变了 → 气泡台词、档案行副文案、到期提醒跟着刷
    if (!this.data.isDemo && pet.id) {
      this._aiHook = hookUtil.buildHook(pet.id, pet, this._serverProfile);
      this.setData(Object.assign({
        aiBubble: this._aiHook.bubble, petdataSub: this._petdataSub(pet.id),
        petdataDue: this._petdataDue(pet.id), hasLogs: this._hasLocalLogs(pet.id),
        // ⚠️ persona 必须传进去（2026-08-08）：舞台第三行「一句自我介绍」在没有宣言时会用
        //   性格标签/tagline 拼一句真话，不传 persona 这一路就拼不出来 —— 返回本页时那句话
        //   会跟刚进页面时不一样（闪一下变成邀请语）。
      }, this._identityStatus(pet, false, persona))); // 刚在养宠数据里改完生日/称完体重 → 返回时这两行要立刻是新的
    }
    this._rebuildBlocks(); // 性格/心情可能在别的页改过 → 装修区的性格/心情块跟着刷新
    // 自动上台补算（T-HOME 刀4）：养宠数据页保存时已经调过 maybeAutoAdd 了（收口在那一个函数里，
    //   见 utils/bench-blocks.js），这里是兜底——全是幂等操作，多算不会重复添加，只防漏网。
    if (!this.data.isDemo && pet.id) {
      ['weight', 'walk', 'expense', 'medication', 'vet'].forEach((t) => benchUtil.maybeAutoAdd(pet.id, t, this._serverProfile));
    }
    // 建议曝光计数按"这次真正打开页面看到了"记，不是按每次重渲染记——每次 onShow 重置一下
    //   标记，让这次显示的建议能重新记一次曝光（见 _rebuildBench 里 _suggShownForKey 的用法）。
    this._suggShownForKey = null;
    this._rebuildBench(); // 从养宠数据页记完体重/疫苗返回 → 工作台数字跟着刷新
    this._retryPendingSave(); // 上一次主页内容没写上服务器（弱网）→ 回到这页补推一次，见 _updatePet
    this._armIdle(); // 从性格报告/测试返回 → 重新开始待机计时
  },

  // 别处要首页做的事（utils/tab-nav.js goTab('home', intent)）：switchTab 带不了参数，从这里取。
  //   petId：goTab 已经写进「当前在玩的是哪只」，onShow 下面那段「比对、不同就重新加载」会接住；
  //   look：落地就展开「TA 的样子」半屏（以前的 ?look=1）；reload：同一只、但别处改过（领完牌 / 换完样子），重拉一次。
  //   fromShow=false＝已经在首页时别处调的（goTab 直接叫这里，switchTab 不会再触发 onShow）。
  _onTabIntent(fromShow) {
    const it = tabNav.takeIntent('home');
    if (!it || this.data.isDemo || this.data.familyView) return;
    if (it.look) this.setData({ showLook: true });
    const activeId = store.getActivePetId && store.getActivePetId();
    const curId = this.data.pet && this.data.pet.id;
    if (!fromShow && activeId && curId && activeId !== curId) { this.onShow(); return; } // 已经在首页、要换一只：走 onShow 那段换宠物
    if (it.reload && this._homeShownOnce && (!activeId || !curId || activeId === curId)) this.loadPet(false);
  },

  // AI 助手轻气泡：带着活台词的问题直达对话页（零打字出答案）
  onAskAssistant() {
    // 家人视角（2d·Seg D4）：点气泡进【家人版】小助手（familyAssistant，绝不读主人私密日记），
    //   不能走下面主人专属的 assistant.js。
    if (this.data.familyView) {
      const pid = this.data.pet && this.data.pet.id;
      if (pid) wx.navigateTo({ url: '/pages/family-ask/family-ask?petId=' + encodeURIComponent(pid) });
      return;
    }
    if (this.data.editingZone === 'card') return; // 朋友视角态：这一态下气泡不露「聊聊›」文案，点击也不生效（双保险）
    const h = this._aiHook || {};
    const pid = this.data.pet && this.data.pet.id;
    // 只有 concern 点开就当天安静（2026-07-29 修，同 petdata.js onAskAI）：due/fill 都是客观
    // 事实/页面状态，不因为点开看了一眼就不存在，不该被 markHookUsed 静音掉。
    if (h.key === 'concern') hookUtil.markHookUsed(pid, h.key);
    // 成长提醒气泡：点开就标记这一档已知晓（对话页也会标；两边都做，直接开对话等边缘情况也不重复喊）
    if (h.key === 'growth' && h.milestoneKey && typeof hookUtil.markGrowthAcked === 'function') hookUtil.markGrowthAcked(pid, h.milestoneKey);
    track('assistant_entry', { source: 'pet', petId: (this.data.pet && this.data.pet.id) || '', hook: h.key || 'default' });
    let url = '/pkg-social/assistant/assistant';
    // 示例房的「聊聊」＝官方咪咪的本地演示对话（demo=1）——不带这条就串到主人自己的宠物了
    if (this.data.isDemo) url += '?demo=1';
    else if (h.fill) url += '?fill=1';
    else if (h.q) url += '?q=' + encodeURIComponent(h.q);
    wx.navigateTo({ url: url });
  },

  // 页面切到后台/被盖住 → 停掉待机计时，别在看不见时偷偷动/说话
  onHide() {
    clearTimeout(this._idleTimer); clearTimeout(this._stirTimer); clearTimeout(this._skillPollT); clearTimeout(this._ckUndoT);
    clearTimeout(this._skillWarmT); this._skillMaking = false; this._skillWarmN = 0;
    // 🔁 排 bug 4-9（2026-10-13）：记完 5 秒内离开首页，计时器被清了、撤回条却还在——回来一直挂着压住半屏，
    //   隔天再点撤回，后台只许删今天的，悄悄失败。离开就收起（撤回只在记完那一下有意义）。
    if (this.data.ckUndo) this.setData({ ckUndo: null });
  },
  onUnload() {
    this._dead = true;
    // 装修中途离开这页(不是点「改好了」，比如系统返回手势)：兜底把最后一次改动立刻存住，
    //   不等 800ms 防抖计时器——它不一定能在页面卸载后继续跑完。
    // ⚠️ 判据是「脏没脏」不是「有没有计时器」：防抖计时器早就烧完了、但那次请求失败了的情况下，
    //   只看计时器＝什么都不补，用户的摆法就只活在本机。请求本身不随页面销毁被掐断，值得再发一次。
    if (this._saveLayoutTimer || this._layoutDirty) this._flushSaveHomeLayout();
    this._retryPendingSave(); // 主页内容还有没写上服务器的 → 走之前最后再推一次（失败就只能留本地了）
    clearTimeout(this._reactTimer); clearTimeout(this._clipTimer); clearTimeout(this._partTimer); clearTimeout(this._idleTimer); clearTimeout(this._stirTimer); clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer); clearTimeout(this._animReadyTimer);
    // E7（2026-10-11）：面板吸附 / 铃铛 / 牌已绑好那句的计时器
    clearTimeout(this._tagToastT); clearTimeout(this._skillPollT); clearTimeout(this._saidT); clearTimeout(this._skillWarmT);
    clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk); clearTimeout(this._clipFxT);
    if (this._unarmBell) this._unarmBell();
  },

  onConfirmVideo() {
    // 官方试玩房的会动咪咪是我们做好的成品，没有「满意吗」这回事——真走到这只会往
    //   mm_genv_done_mimi 写一条谁也用不上的标记（P2-17）。
    if (this.data.isDemo) return;
    const pid = this.data.pet && this.data.pet.id;
    if (pid) { try { wx.setStorageSync('mm_genv_done_' + pid, 1); } catch (e) {} }
    this.setData({ videoDone: true });
    track('gen_video_confirm', { petId: pid || '' });
    wx.showToast({ title: '好啦，就用这个啦', icon: 'none' });
  },
  _setGenVideoFeedback(phase, opts) {
    opts = opts || {};
    const startedAt = opts.startedAt || this._genStartedAt || Date.now();
    this._genStartedAt = startedAt;
    const elapsed = genVideoElapsedText(startedAt);
    let title = '正在让 TA 动起来';
    let hint = '可能需要几分钟，完成后会自动出现。';
    if (phase === 'submitted') {
      title = '已经开始生成';
      hint = '不用重复点，等它自己完成就好。';
    } else if (phase === 'rendering') {
      title = elapsed === '刚开始' ? '正在让 TA 动起来' : '还在生成中';
      hint = elapsed === '刚开始'
        ? '可以先去忙别的，完成后会自动出现。'
        : '时间有点久，我还在等结果。';
    } else if (phase === 'saving') {
      title = '马上好了';
      hint = '正在保存这版会动的 TA。';
    } else if (phase === 'resume') {
      title = '还在接着生成';
      hint = '完成后会自动出现，不需要重新点。';
    } else if (phase === 'waking') {
      // 加工厂平时是睡着的（缩容到 0 省钱），当天第一个人要多等一会儿。
      //   这里绝不能出现"失败/出错/重试"字样——用户什么都没做错，也没被扣名额。
      title = '正在把 TA 叫醒';
      hint = '第一次会慢一点，我在等，不用关掉。';
    }
    this.setData({
      genVideoTitle: opts.title || title,
      genVideoHint: opts.hint || hint,
      genVideoElapsedText: elapsed,
      genVideoError: '',
      genVideoErrorHint: '',
    });
  },
  _clearGenVideoFeedback() {
    this._genStartedAt = 0;
    this.setData({
      genVideoTitle: '',
      genVideoHint: '',
      genVideoElapsedText: '',
    });
  },
  _setGenVideoError(title, hint) {
    this._clearWake((this.data.pet || {}).id);
    this._clearGenVideoFeedback();
    this.setData({
      genVideoing: false,
      genVideoError: title || '这次没生成成功',
      genVideoErrorHint: hint || '可以稍后再试一次；如果确实失败，次数会自动退回。',
    });
  },
  onDismissGenVideoError() {
    this.setData({ genVideoError: '', genVideoErrorHint: '' });
  },
  // 🔓 「会动按绑定金属身份牌解锁」（2026-10-04 · 规则只在后台 lib/pet-unlock.js，这里只认后台按只给的 videoGenOpen）。
  //   老后台不给 videoGenOpen → 回落账号级 _userVideoGen（10-02 口径），别因为字段缺了把入口全藏或全露。
  _genOpenFor(pet) {
    const v = pet && pet.videoGenOpen;
    return (typeof v === 'boolean') ? v : !!this._userVideoGen;
  },
  // 绑牌引导：去「我的身份牌」页——那里有怎么扫牌绑定的说明（绑定只能用微信扫实体牌，App 里拉不起扫码绑定）。
  _promptBindTag() {
    wx.showModal({
      title: '绑定身份牌就能解锁',
      content: '给 TA 绑上一块身份牌，就能让主页上的 TA 动起来。',
      confirmText: '怎么绑定',
      cancelText: '先不了',
      success: (r) => { if (r.confirm) this.goBindTag(); },
    });
  },
  goBindTag() {
    track('unlock_bind_cta', { petId: (this.data.pet || {}).id || '' });
    wx.navigateTo({ url: '/pages/tags/tags' });
  },
  // 「还没有身份牌？」→ 商店防丢牌（商店现在只剩这一样能买；想解锁 → 买牌 → 扫牌绑 → 解锁，这条路得通）。
  goShopTag() {
    track('unlock_shop_cta', { petId: (this.data.pet || {}).id || '' });
    tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）
  },
  // 「让 TA 动起来」——【用户点击才发起】会动主页视频生成（不再进房自动触发，省 token：老用户进房不白烧）。
  //   完整链路(压蓝底→Seedance→抠蓝→去边→合成)由云托管 worker 跑 gen-fullchain；本端建任务+轮询。
  //   生成中显示轻提示；好了自动变会动并存回；失败则恢复按钮可重试。
  onGenVideo() {
    const pet = this.data.pet || {};
    // 正在生成：这一页上本来就有「生成中…」在说话，但从半屏点进来的人看不到那张卡（2026-09-24），
    if (this.data.genVideoing) { wx.showToast({ title: 'TA 正在做啦，好了会自动出现', icon: 'none' }); return; }
    //   已动版也允许「重做」，只有示例宠 + 生成中不能走。
    //   ⚠️ toast 文案跟 onOpenLook 用同一句（微信 toast 两行就截断，长句会被切掉半句）。
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    //   温柔收一句、别走生成、别弹吓人的报错。管理员/dev（_userVideoGen=true）照常往下做 demo。
    //   🔓 2026-10-04：按这一只判断；没绑牌的引导去绑牌（总闸开着时才是「收起来啦」）。
    if (!this._genOpenFor(pet)) {
      if (this.data.bindCta) this._promptBindTag();
      else wx.showToast({ title: '这个功能先收起来啦～', icon: 'none' });
      return;
    }
    const img = pet.avatar;
    if (!img || img.indexOf('http') !== 0) { wx.showToast({ title: 'TA 的样子还在准备，稍等一下再来～', icon: 'none' }); return; }
    const count = pet.videoGenCount || 0;          // 已生成次数(成本闸门;后端权威,前端同步隐藏按钮)
    // 名额到顶：身上**有**会动版的（重做）就地拦下；身上**没有**会动版的（困死：名额烧光又没做出来）
    //   自愈不了才回 limit、走下面的诚实报错卡。前端在这里就地拦死的话，自愈永远没机会触发。
    if (count >= (this._videoLimit || VIDEO_LIMIT_FALLBACK) && pet.idleAnim) { wx.showToast({ title: '会动的名额用完了，填体验码可以再来', icon: 'none' }); this.setData({ canGenVideo: false }); return; }
    const isRegen = !!pet.idleAnim;                // 已有会动版 = 重做
    const last = ((this._videoLimit || VIDEO_LIMIT_FALLBACK) - count) <= 1;   // 这次是最后一次
    this._warmRetries = 0;   // 这一轮点击重新计数（go 自己重试时不清零，见下面 warming 分支）
    // petroom-10（2026-09-19）：点完「让 TA 动起来」马上切到另一只 B，这次请求的回包 / 15 秒后的叫醒重试
    //   会晚于切换才到——以前照写当前页面：B 显示 A 的已用次数、冒出 A 的报错卡（里面「再试一次」生成的是 B）、
    //   或者一直挂着「正在把 TA 叫醒」。认准发起时是哪一只、哪一轮（切宠 / 换样子时 _genEpoch 加一），
    //   对不上就不碰页面，只把 A 的任务号记下，切回 A 时 _resumeGenVideo 接着盯。
    const pid = pet.id || ''; // 还没落库（没 id）的本地宠物也照旧能点：两边都按空串比
    const epoch = this._genEpoch || 0;
    const stale = () => this._dead || epoch !== (this._genEpoch || 0) || (((this.data.pet || {}).id || '') !== pid);
    const go = () => {
      if (stale()) return; // 叫醒重试到点时已经换了一只 / 这一轮已作废
      // 重做：先记住当前这版(原版)，生成好后弹「原版 vs 新版」对比挑选、选了才存(不盲目覆盖,避免新版更差却退不回)。
      this._regenFrom = (isRegen && pet.idleAnim) ? { anim: pet.idleAnim, webp: pet.idleWebp || '', gif: pet.idleGif || '', poster: pet.poster || '' } : null;
      const regenFrom = this._regenFrom;
      this._genStartedAt = Date.now();
      clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
      this.setData({ genVideoing: true, canGenVideo: false, genVideoError: '', genVideoErrorHint: '' });
      this._setGenVideoFeedback('preparing');
      track('gen_video_click', { petId: pid || '', regen: isRegen });
      api.requestPetVideo(img, { petId: pid })
        .then((r) => {
          if (stale()) { if (r && r.taskId) this._saveGenTask(pid, r.taskId, img, regenFrom); return; }
          if (r && r.taskId) {
            this.setData({ 'pet.videoGenCount': (typeof r.count === 'number' ? r.count : count + 1) });
            this._saveGenTask(pid, r.taskId, img, regenFrom); // 连同「照哪张图做的」一起记下（M-LOOK-VIDEO，见 _pollVideo）
            this._setGenVideoFeedback('submitted');
            this._pollVideo(r.taskId, 0, pid); // 带上发起时是哪一只：轮询期间切了宠也不会写错档案（P1-7）
            return;
          } // 记下在飞任务(切走可续盯)+用后端权威 count 同步本地
          // 加工厂正在被叫醒（后端已把刚扣的名额退回来了，这一次不算）→ 自己隔一会儿再敲一次。
          //   不弹任何错误：他只是当天第一个来的人。最多自己重试两回，还不行才说话。
          if (r && r.status === 'warming') {
            if (typeof r.count === 'number') this.setData({ 'pet.videoGenCount': r.count });
            this._warmRetries = (this._warmRetries || 0) + 1;
            if (this._warmRetries <= 2) {
              this._setGenVideoFeedback('waking');
              this._noteWake(pid);   // 这会儿还没有任务号，只有本机这一笔记得「在叫醒」——见 _resumeGenWake
              clearTimeout(this._genWarmTimer);
              this._genWarmTimer = setTimeout(() => { if (!this._dead) go(); }, 15000);
              return;
            }
            this._setGenVideoError('TA 还没睡醒', '这次没能开始，名额没有扣。过一分钟再点一次，通常第二次就好了。');
            this.setData({ canGenVideo: true });
            return;
          }
          if (r && r.status === 'limit') {
            // 「下一期」不存在（额度是这只宠物一辈子的量，见 lib/quota.js），别许假承诺；真实的出路＝体验码提档
            this._setGenVideoError('会动的名额用完了', '有体验码的话，到「我的 › 设置 › 输入体验码」填上，就能再来一次');
            this.setData({ canGenVideo: false, 'pet.videoGenCount': (this._videoLimit || VIDEO_LIMIT_FALLBACK) });
            return;
          }
          if (r && r.status === 'disabled') {
            // 🔴 砍视频成本（2026-10-02）：后端这道闸把普通用户挡回（flag 关）。温柔收一句、不摆报错卡、不劝再点，
            //   并把入口一起收起来（_userVideoGen=false）。正常情况下入口早藏了走不到这，这是对旧缓存页的兜底。
            //   文案同 onGenVideo 守卫那句（已核定）。
            this._userVideoGen = false;
            this._videoGenKill = true; // 回 disabled＝总闸开着：绑牌引导也一起收（绑了也解不开，摆了就是做不到的承诺）
            this.setData({ genVideoing: false, canGenVideo: false, userVideoGen: false, bindCta: false, genVideoError: '', genVideoErrorHint: '' });
            wx.showToast({ title: '这个功能先收起来啦～', icon: 'none' });
            return;
          }
          if (r && r.status === 'locked') {
            // 🔓 2026-10-04：这只没绑金属身份牌（后台闸 lib/pet-unlock.js）。多半是页面开着时牌被解绑了——
            //   收起生成入口、换成绑牌引导，不摆报错卡、不扣次数（后台根本没建任务）。
            this.setData({ genVideoing: false, canGenVideo: false, userVideoGen: false, bindCta: !this._videoGenKill, genVideoError: '', genVideoErrorHint: '' });
            this._promptBindTag();
            return;
          }
          // 其它非预期返回(含 error 字段)：原始错误只记进控制台便于排查,不甩给用户看
          if (r && r.error) console.warn('[genVideo] 未预期返回:', r.error);
          this._setGenVideoError('这次没能开始', '刚刚没接住你的请求，歇一下再点一次就好～这次不扣次数。');
          this.setData({ canGenVideo: true });
        })
        .catch((e) => {
          if (stale()) return; // 已经换了一只：A 这次没发起成功、名额也没扣，不在 B 的页面上报错
          // 请求被拒(401/403/网络等)：原始错误只写进控制台便于排查,绝不甩技术报错给用户看
          const msg = (e && (e.errMsg || e.error || e.message)) || '网络/服务异常';
          console.warn('[genVideo] 请求失败:', msg);
          this._setGenVideoError('网络开小差了', '好像没连上，等一下再试一次就好～这次不会扣次数。');
          this.setData({ canGenVideo: true });
        });
    };
    // 重做会再花一次生成钱 → 弹确认防误点（说明会对比挑选、失败不扣次数）；首次生成直接走。
    if (isRegen) {
      wx.showModal({ title: '再生成一版？', content: '生成好后可以和现在这版对比挑选。会花几分钟、消耗一次生成，失败不扣。' + (last ? '这是最后一次机会。' : ''), confirmText: '生成新版', success: (r) => { if (r.confirm) go(); } });
    } else { go(); }
  },
  // petId = 发起这次生成时是哪一只（P1-7）。轮询期间用户可能从档案页切了宠物（onShow 那条 2026-07-29
  //   新加的路径），而成功分支是照着"当时那只"写库的 —— 不认死这个 id，就会把猫 A 的会动版写进
  //   狗 B 的档案：B 原有的会动版被盖掉、朋友打开看到的也是 A，A 那次付费额度还白花。
  //   对不上号就直接停手：任务记录仍在 storage（mm_genv_task_<petId>），切回那只时 _resumeGenVideo 接着盯。
  _pollVideo(taskId, n, petId) {
    if (this._dead) return;
    const curId = (this.data.pet && this.data.pet.id) || '';
    if (petId && petId !== curId) { clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer); return; }
    const pid = petId || curId;
    // 这一轮请求发出去之后用户也可能切宠 → 回包时再确认一次「还是当初那只吗」。
    //   ⚠️ 不确认就 return 是不够的：`this._genPollTimer` 是全页共用的一个变量，
    //   过期回包若照常 setTimeout，会把**新那只**刚排上的下一轮盖掉 → 新宠物永远停在「生成中」。
    // 还要认「这一轮」（M-LOOK-VIDEO / petroom-10，2026-09-19）：换了样子会把旧那单作废（_abandonGenVideo 让轮次加一），
    //   作废前已经发出去的那次查询回来时也得认出来，不然照样存回。
    const epoch = this._genEpoch || 0;
    const stillMine = () => epoch === (this._genEpoch || 0) && (!petId || petId === ((this.data.pet && this.data.pet.id) || ''));
    this._genPollN = n || 0;
    this._setGenVideoFeedback(n > 1 ? 'rendering' : 'submitted');
    if (n > GEN_VIDEO_MAX_POLLS) { this._genFail('等太久没接到，次数已退回，再点一下就好', taskId, pid); return; } // 超时(>10min)当失败:让后端反查决定退不退、恢复按钮
    api.pollPetVideo(taskId)
      .then((r) => {
        if (this._dead || !stillMine()) return;
        // 优先用透明动画（worker 跑 gen-fullchain 产出 idle.webp + idle.gif 后，应在结果里回 idleWebp/idleGif）。
        // 按平台选：iOS→webp(软边) / 安卓→gif（webp 在安卓不动）。
        let anim = r && pickAnim(r.idleWebp || r.webpUrl, r.idleGif || r.gifUrl);
        // 防串台：会动版必须是 webp/gif；若回的是静态图(png/jpg，多半是兜底默认头像)则不当会动版、不持久化。
        const animOk = anim && /\.(webp|gif)(\?|#|$)/i.test(anim);
        if (!animOk) anim = '';
        if (r && r.status === 'succeeded' && (anim || r.videoUrl)) {
          // M-LOOK-VIDEO（2026-09-19）：这单是照哪张图做的？中途换过样子（重新画一版 / 用我自己的图 / 换回上一版）
          //   就作废，不存回——存回去就是「新样子身上动的是旧那只」，朋友看到的也是旧的。
          //   老任务没记 src（这版之前发起的）就不比；白底图（-raw）会被后台补抠换地址，样子没变，也不比。
          let src = '';
          try { const job = wx.getStorageSync('mm_genv_task_' + pid); src = (job && job.src) || ''; } catch (e) {}
          const curAv = (this.data.pet && this.data.pet.avatar) || '';
          if (src && curAv && !RAW_IMG_RE.test(src) && imgId(src) !== imgId(curAv)) {
            this._clearGenTask(pid);
            this._regenFrom = null;
            this._clearGenVideoFeedback();
            this.setData({ genVideoing: false, canGenVideo: (this.data.pet.videoGenCount || 0) < (this._videoLimit || VIDEO_LIMIT_FALLBACK) });
            wx.showToast({ title: 'TA 换了新样子，刚才那版会动的就不用了', icon: 'none', duration: 2400 });
            return;
          }
          this._setGenVideoFeedback('saving');
          this._clearGenTask(pid); // 任务完成 → 清掉「在飞」记录,回房不再续盯
          const newWebp = r.idleWebp || '', newGif = r.idleGif || '', newPoster = r.idlePoster || '';
          const from = this._regenFrom; this._regenFrom = null;
          if (anim && from && from.anim) {
            // 重做完成 → 弹「原版 vs 新版」对比挑选(onPickAnim 选了才存)；不直接覆盖，新版更差也能退回原版。
            this._clearGenVideoFeedback();
            this.setData({ genVideoing: false, compare: { oldAnim: from.anim, oldWebp: from.webp, oldGif: from.gif, oldPoster: from.poster || '', newAnim: anim, newWebp: newWebp, newGif: newGif, newPoster: newPoster } });
          } else {
            // 首次生成 → 直接成为会动版 + 存回(本地也记 webp/gif/poster,供占位与日后重做对比)。animReady:false 让新图走淡入。
            if (anim) this.setData({ 'pet.idleAnim': anim, 'pet.idleWebp': newWebp, 'pet.idleGif': newGif, 'pet.poster': newPoster, animReady: false, baseFail: false });
            if (r.videoUrl) { store.setMyPetVideo(r.videoUrl); if (!anim) this.setData({ 'pet.video': r.videoUrl }); }
            if (pid && animOk && (newWebp || newGif)) {
              this._updatePet(pid, { idleWebp: newWebp, idleGif: newGif, idlePoster: newPoster }, {
                key: 'idleAnim', userInitiated: true, failToast: '这版还没存住，等网络好点会自动补上',
              });
            }
            this._clearGenVideoFeedback();
            this.setData({ genVideoing: false, canGenVideo: (this.data.pet.videoGenCount || 0) < (this._videoLimit || VIDEO_LIMIT_FALLBACK) });
            wx.showToast({ title: '会动版生成好啦', icon: 'none' });
          }
        } else if (r && r.status === 'failed' && r.code === 'image_changed') {
          // 2026-09-19 M-LOOK-VIDEO（接 api/genai/task.js）：做到一半 TA 换了新样子，旧样子那一单后台作废了——
          //   不是失败，别说「这次没成功，次数已退回」（那一单后台刻意不退，防「派活→换图」反复烧钱），静静收起「生成中」。
          this._regenFrom = null;
          clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
          this._clearGenTask(pid);
          this._clearGenVideoFeedback();
          this.setData({ genVideoing: false, canGenVideo: ((this.data.pet && this.data.pet.videoGenCount) || 0) < (this._videoLimit || VIDEO_LIMIT_FALLBACK) });
        } else if (r && r.status === 'failed') {
          this._genFail('这次没成功，次数已退回，再点一下就好', taskId, pid);
        } else {
          clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
          this._genPollTimer = setTimeout(() => this._pollVideo(taskId, n + 1, petId), GEN_VIDEO_POLL_MS);
        }
      })
      .catch(() => {
        if (this._dead || !stillMine()) return;
        this._setGenVideoFeedback('rendering', { hint: '网络有点慢，我还在等结果。' });
        clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
        this._genPollTimer = setTimeout(() => this._pollVideo(taskId, n + 1, petId), GEN_VIDEO_POLL_MS);
      }); // 单次轮询网络抖动 → 继续轮，别误判失败
  },
  // 生成失败/超时统一兜底：撤「生成中」+ 恢复按钮 + 请求退还(后端反查 worker 真失败才退,回包带权威 count → 同步本地)。
  //   放弃挑选(关对比框)不走此、算用掉。
  //   petId 由 _pollVideo 一路带下来（P1-7）：退次数要退给发起那只，不能退给"现在屏幕上这只"。
  _genFail(msg, taskId, petId) {
    this._regenFrom = null;
    clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
    const pet = this.data.pet || {};
    const pid = petId || pet.id;
    this._clearGenTask(pid); // 失败/超时 → 清掉「在飞」记录,不再续盯
    this.setData({ canGenVideo: true });
    if (pid) {
      api.refundPetVideo(pid, taskId)
        .then((r) => { if (r && typeof r.count === 'number') this.setData({ 'pet.videoGenCount': r.count, canGenVideo: r.count < (this._videoLimit || VIDEO_LIMIT_FALLBACK) }); })
        .catch(() => {});
    }
    this._setGenVideoError('这次没生成成功', msg || '次数会自动退回，可以稍后再试一次。');
  },
  // ── 会动版「断点续盯」：让生成不再被页面切换打断 ──
  //   真正的生成跑在云端 worker(切走也继续)；问题是旧逻辑只在本页盯进度、切走(本页被关)就丢了线索,
  //   结果没人接→没存回→回房按钮又出现→用户被迫重点=又烧一次钱。改:把在飞 taskId 按宠物存本地,
  //   切走/重进时自动接着盯,期间显示「生成中…」、不让重点;完成/失败再清掉。
  // src＝这单照哪张图做的（M-LOOK-VIDEO，2026-09-19，存回前要比）；from 由调用方显式带上（petroom-10：
  //   回包晚到时 this._regenFrom 可能已经被切宠清掉了），没带才用当前的。
  _saveGenTask(pid, taskId, src, from) {
    if (!pid || !taskId) return;
    this._clearWake(pid);   // 有正经任务号了，「在叫醒」那一笔用不上了
    const f = from !== undefined ? from : (this._regenFrom || null);
    try { wx.setStorageSync('mm_genv_task_' + pid, { taskId: taskId, ts: Date.now(), from: f || null, src: src || '' }); } catch (e) {}
  },
  // M-LOOK-VIDEO（2026-09-19）：TA 换了样子 → 还在做的那单会动版是照旧样子做的，作废：不再盯、不再存回。
  //   名额不另退（后端「重新画一版」时本来就把次数清零了）。轮次加一，已经发出去的查询回来也认得出过期。
  _abandonGenVideo(pid) {
    // 轮次 / 计时器是全页共用的：只在屏幕上正是这一只时才动它们（复核补 2026-09-19）——
    //   不然换 A 的样子会顺手把屏幕上 B 正在做的会动版掐断，B 一直挂着「正在…」。
    const cur = (this.data.pet && this.data.pet.id) || '';
    if (!pid || !cur || cur === pid) {
      this._genEpoch = (this._genEpoch || 0) + 1;
      clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
      this._regenFrom = null;
    }
    if (pid) this._clearGenTask(pid);
  },
  _clearGenTask(pid) {
    if (!pid) return;
    try { wx.removeStorageSync('mm_genv_task_' + pid); } catch (e) {}
  },
  // 进房/回到本页(applyPet)时调:若这只宠物有「正在生成」的任务(切走未完成)→ 自动接着盯,不再让用户重点、不重复发起。
  _resumeGenVideo(pet) {
    if (this.data.isDemo || !pet || !pet.id || this.data.genVideoing) return;
    let job = null;
    try { job = wx.getStorageSync('mm_genv_task_' + pet.id); } catch (e) {}
    if (!job || !job.taskId) {
      if (!this._resumeGenWake(pet)) this._resumeGenVideoFromServer(pet);
      return;
    }
    // 过期(>15min，worker 早该出结果/已丢)→ 清掉当作没有,恢复可重新生成,避免一直空盯。
    if (job.ts && (Date.now() - job.ts) > 15 * 60 * 1000) { this._clearGenTask(pet.id); return; }
    this._regenFrom = job.from || null;          // 续上「重做对比」的原版(若当时是重做任务)
    this._genStartedAt = job.ts || Date.now();
    this.setData({ genVideoing: true, canGenVideo: false, genVideoError: '', genVideoErrorHint: '' }); // 显示「生成中…」、藏掉按钮(防重点)
    this._setGenVideoFeedback('resume');
    this._pollVideo(job.taskId, 0, pet.id);      // 接着盯：好了照常存回/弹对比,失败照常退还（带上是哪一只，见 _pollVideo）
  },
  _wakeKey(pid) { return 'mm_genv_wake_' + pid; },
  _noteWake(pid) { if (pid) { try { wx.setStorageSync(this._wakeKey(pid), { ts: Date.now() }); } catch (e) {} } },
  _clearWake(pid) { if (pid) { try { wx.removeStorageSync(this._wakeKey(pid)); } catch (e) {} } },
  // 「加工厂还在睡、正在叫醒」的那几十秒（它平时缩容到 0 省钱，当天第一个人要等）：
  //   线上计数看得很清楚：7 次请求里 4 次都停在「叫醒」这一步。
  //   叫醒不扣名额、不花钱（后台会把刚占的位当场退回，见 lib/petvideo-jobs.js），所以回来就接着叫。
  _resumeGenWake(pet) {
    let w = null;
    try { w = wx.getStorageSync(this._wakeKey(pet.id)); } catch (e) {}
    if (!w || !w.ts) return false;
    if (Date.now() - w.ts > 2 * 60 * 1000) { this._clearWake(pet.id); return false; }
    if (pet.idleAnim) { this._clearWake(pet.id); return false; }
    this._clearWake(pet.id);          // 接着叫这一次会自己重新记一笔
    this.onGenVideo();                // 它自己会摆出「正在把 TA 叫醒」、藏掉按钮、继续敲
    return true;
  },
  // 本机那条「在飞任务」没了，但后台说这只正在做（pet.pendingVideo，lib/pets.js）→ 照样把「还在生成中」摆出来。
  //   本机那份只活在这台手机这次安装里；后台那份才是唯一权威，进页面就该照它说的摆。
  _resumeGenVideoFromServer(pet) {
    const sp = pet && pet.pendingVideo;
    if (!sp || !sp.at) return;                                    // 老后台没有这个字段 → 照旧什么都不做
    if (Date.now() - sp.at > 15 * 60 * 1000) return;              // 太久了（worker 早该出结果/已丢）：不空盯
    this._regenFrom = null;         // 「原版 vs 新版」的原版只记在本机；跨过一次闪退就不比了，做好了直接用
    this._genStartedAt = sp.at;
    this.setData({ genVideoing: true, canGenVideo: false, genVideoError: '', genVideoErrorHint: '' });
    this._setGenVideoFeedback('resume');
    if (sp.job) {                                                 // 活已经派出去了：任务号记回本机 + 照常盯
      this._saveGenTask(pet.id, sp.job, (pet.avatar || ''), null);
      this._pollVideo(sp.job, 0, pet.id);
      return;
    }
    // 还只是占位（刚点下去那几秒）：没有任务号可盯，过 20 秒重新读一次这只，拿到任务号再接着盯。
    //   最多重读 3 次（占位超过两分钟后台自己会退掉，见 RESERVE_STALE_MS），绝不无限转圈。
    this._genServerRecheck = (this._genServerRecheck || 0) + 1;
    if (this._genServerRecheck > 3) return;
    clearTimeout(this._genPollTimer);
    this._genPollTimer = setTimeout(() => {
      if (this._dead || !this.data.genVideoing) return;
      const cur = (this.data.pet || {}).id;
      if (!cur || cur !== pet.id) return;
      this.setData({ genVideoing: false });   // 让重新读进来的那份能再走一次 _resumeGenVideo
      this.loadPet(false, cur);
    }, 20000);
  },
  // 对比挑选：用户在「原版 vs 新版」点了哪个 → 那个成为会动版并存回，另一个丢弃。次数已在请求时计过,此处不再变。
  onPickAnim(e) {
    const which = (e.currentTarget.dataset.which) || 'new';
    const c = this.data.compare; if (!c) return;
    const isNew = which === 'new';
    const anim = isNew ? c.newAnim : c.oldAnim;
    const webp = isNew ? c.newWebp : c.oldWebp;
    const gif = isNew ? c.newGif : c.oldGif;
    const poster = isNew ? c.newPoster : c.oldPoster;
    // 用户在对比里主动选了一版 = 已满意 → 自动确认,不再弹「满意吗」条。
    this.setData({ 'pet.idleAnim': anim, 'pet.idleWebp': webp, 'pet.idleGif': gif, 'pet.poster': poster || '', compare: null, animReady: false, baseFail: false, videoDone: true,
      canGenVideo: (this.data.pet.videoGenCount || 0) < (this._videoLimit || VIDEO_LIMIT_FALLBACK) });
    const pid = this.data.pet && this.data.pet.id;
    if (pid) {
      try { wx.setStorageSync('mm_genv_done_' + pid, 1); } catch (e) {}
      this._updatePet(pid, { idleWebp: webp || '', idleGif: gif || '', idlePoster: poster || '' }, {
        key: 'idleAnim', userInitiated: true, failToast: '这版还没存住，等网络好点会自动补上',
      });
    }
    track('gen_video_pick', { petId: pid || '', which: which });
  },

  // 会动图(webp/gif)加载完成 → 淡入盖住底层静态图(animReady=true)。加载期间一直透出底图,绝不空白。
  //   顺带在这里(而不是进房那一帧)才去预热把戏切片，见 _armClipPreload。
  // 底层那张会动图首帧没加载出来（老宠物没存首帧 / 推出来的地址不对）→ 退回形象图，不空着（2026-10-14）
  // 底层那张没加载出来：只认「当前确实在要的那张」——空地址那一下（切宠物 / 数据还没回来）不算，免得一次误报把底层判成失败。
  onBaseErr(e) {
    const src = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.src) || '';
    if (!src) return;
    if (!this.data.baseFail) this.setData({ baseFail: true });
  },
  onIdleAnimLoad() {
    clearTimeout(this._animReadyTimer);
    if (!this.data.animReady) this.setData({ animReady: true });
    this._armClipPreload();
  },
  // 把戏切片隐藏预加载：把三段切片(摸摸/玩耍/呼唤)下进缓存，点把戏换 src 时直接命中→不闪、不消失。
  //   （换 <image> 的 src 必然空一帧，是本仓已验证的通病与修法：EXECUTION_BOARD §3 2026-06-26。）
  //   官方试玩房：三段把戏；2026-09-29 起也给【有本领真动作切片】的宠物（目前 72 号）：
  //   每只宠物武装一次（切换宠物后会重新武装那一只的）。
  _armClipPreload() {
    if (this._dead) return;
    const pet = this.data.pet || {};
    let list = [];
    if (USE_ACTION_CLIPS && this.data.isDemo) list = [CAT_ANIM.feed, CAT_ANIM.play, CAT_ANIM.talk];
    else if (pet.skillClips) list = Object.keys(pet.skillClips).map((k) => this._skillClipFor(k)).filter(Boolean);
    if (!list.length) return;
    // 按「这只 + 这几段」认（2026-10-19）：以前只按宠物 id，首页先拿旧缓存装过一次，服务器后来多出来的新片就再也装不上
    const key = (this.data.isDemo ? 'demo' : (pet.id || '')) + '|' + list.join('|');
    if (this._clipsArmedFor === key) return;
    this._clipsArmedFor = key;
    this.setData({ clipPreload: list });
  },
  // 兜底：动画 webp 的 bindload 在部分 iPhone 上不触发(home.js 同款坑) → 静态底图一直撤不掉、
  //   看着像"会动主页不会动"。2.5s 后强制当作已就绪(此时基本已下载完)，顺手把切片预热也带起来。
  //   舞台上 TA 整只不见了，要等图下完才出来。现在 2.5 秒还没好就问一下这张图（getImageInfo，下完才回），
  //   下完了才切；问不到（失败）就留着静态底图。最晚 12 秒照旧硬切（bindload 不触发的那些 iPhone 不至于一直不动）。
  _armAnimReadyFallback() {
    clearTimeout(this._animReadyTimer);
    clearTimeout(this._animReadyCap);
    if (this._dead || this.data.animReady) { this._armClipPreload(); return; }
    const src = this.data.pet && this.data.pet.idleAnim;
    const ready = () => {
      if (this._dead || (this.data.pet && this.data.pet.idleAnim) !== src) return;
      clearTimeout(this._animReadyCap);
      if (!this.data.animReady) this.setData({ animReady: true });
      this._armClipPreload();
    };
    this._animReadyTimer = setTimeout(() => {
      if (this._dead || this.data.animReady) return;
      if (src && typeof wx.getImageInfo === 'function') wx.getImageInfo({ src, success: ready, fail() {} });
      else ready();
    }, 2500);
    this._animReadyCap = setTimeout(ready, 12000);
  },
  // 动画加载失败时的兜底：
  //  ① （动作片 2026-10-19 起放在自己那一层，加载失败走 onClipError，不再碰这一层）
  //  ② 连 idle 都加载失败(老微信/网络) → 清掉，降级到视频或静态头像。
  //  ⚠️ 每条都要把 animReady 归 false：会动层此刻是空的，不放底图出来就是一块白。
  onIdleAnimError() {
    const pet = this.data.pet;
    if (!(pet && pet.idleAnim)) return;
    // ② idle 本身加载失败：webp 在该机型不被支持/解码不了/太大 → 先降级到 GIF（各端都能动），
    //    只有连 GIF 也失败才退静态头像。修「真机显示 png（webp binderror 直接退静态）」的根因。
    const gif = pet.idleAnimGif;
    if (gif && pet.idleAnim !== gif) {
      this.setData({ animReady: false, 'pet.idleAnim': gif });
      this._armAnimReadyFallback();
      return;
    }
    // 连 GIF 也不行 → 只剩静态底层，animReady 必须归 false 否则底图被 is-hidden 藏着=白屏
    clearTimeout(this._animReadyTimer);
    this.setData({ animReady: false, 'pet.idleAnim': '' });
  },

  // 换了一只（排 bug 4-2 · 2026-10-13）：上一只的打卡那排、撤回条、明细 / 再喂半屏、头顶那句话和它背后那件事、
  //   「接下来」都清掉——以前切过去还挂着上一只的，点打卡 / 点气泡（扫牌、心心）会落到这一只身上。
  //   在途的打卡请求靠 _ckGen 认出过期（_loadCheckins 回来只认当前轮次）。
  _resetPerPet() {
    clearTimeout(this._ckUndoT); clearTimeout(this._saidT);
    this._ckGen = (this._ckGen || 0) + 1;
    this._ckFor = ''; // 换了一只：那一排要重新摆（见 _loadCheckins）
    this._fact = null; this._facts = []; this._dueItem = null;
    this._endClip(); // 上一只正在放的动作片收起来（片子层不跟着换宠物走）
    this.setData({ checkins: [], checkinSettings: null, ckUndo: null, ckAsk: null, ckDetail: null, factLine: '', factGo: '', dueStrip: null, nextList: [] });
  },
  applyPet(pet, isDemo) {
    if (pet && pet.id && this._appliedPetId && this._appliedPetId !== pet.id) this._resetPerPet();
    this._appliedPetId = (pet && pet.id) || '';
    //   以前第二遍把打卡、动态、铃铛都重发一次，头顶那句也重新抽一次（一进来气泡换三四回）；
    //   打卡格还会因为第二次请求把第一次的结果作废（_ckGen），要等第二次回来才出现、把「接下来」往下推。
    //   同一次加载里同一只的第二遍：不再重发这几样、头顶那句不换。
    const again = !isDemo && !!(pet && pet.id) && this._homeAppliedFor === pet.id;
    // B2：本地记录/部分远程 pet 没有 mood/moodEmoji 字段 → 兜底，
    // 否则宠物房顶部会显示「undefined · 在线 undefined」。复制一份不改原对象。
    pet = Object.assign({}, pet);
    // P0-4 灵魂小传 local-first：后端暂没存 bio（bio 列未部署）时，用本地保存过的小传兜底，刷新不丢；
    //   部署后端 bio 列后服务端会带 bio，自然以服务端为准。
    if (!isDemo && !pet.bio) { try { const mp = store.getMyPet(); if (mp && mp.bio) pet.bio = mp.bio; } catch (e) {} }
    // 换形象后会动版被清空(idleWebp 为空) → 清掉旧的「已确认」本地标记,让新形象的会动版重新走「满意吗」确认流程。
    if (!isDemo && pet.id && !pet.idleWebp) { try { wx.removeStorageSync('mm_genv_done_' + pet.id); } catch (e) {} }
    // 防串台(2026-06-25)：idle 会动主页必须是 webp/gif。若它解析成了静态图(png/jpg)——多半是后端把空 idle
    //   兜底成了「默认头像=官方咪咪」——用户宠物就别拿它当会动版，置空 → 显示用户自己的头像，绝不把官方咪咪当「我的宠物」。
    if (!isDemo && pet.idleAnim && /\.(png|jpe?g)(\?|#|$)/i.test(pet.idleAnim)) pet.idleAnim = '';
    pet.mood = pet.mood || '开心';
    pet.moodEmoji = pet.moodEmoji || '😊';
    const moodWord = MOOD_WORD[pet.mood] || MOOD_WORD[pet.todayState && pet.todayState.mood] || pet.mood;
    // 恢复主人上次选的空间场景（云端/本地存的 scene key）；从没选过 → 默认「简约·纯色渐变」舞台。
    //   ⚠️ 自定义上传背景(scene 存的是 http url)不能被默认顶掉，交给下面的 isCustomBg 分支接管。
    const isCustomBg = /^https?:\/\//i.test(pet.scene || '');
    const sc = SCENES.find((s) => s.key === pet.scene)
      || (isCustomBg ? null : SCENES.find((s) => s.key === DEFAULT_SCENE_KEY));
    const persona = this.resolveDisplayPersona(pet, isDemo);
    // 「满意吗」确认条口径：确认过(本地标记)不再弹。老数据兜底——已有会动版却从没记过标记的老用户，
    //   只要没有进行中的生成任务(别打断刚生成完的确认/重做对比流程)，就视为已确认、自动补写标记，别每次进房都问。
    // 官方试玩房恒 true（P2-17）：那只会动咪咪是我们做好的成品，没有「满意吗 / 换一个」这回事。
    //   不置 true 的话，试玩房白卡上就只剩「喜欢这个会动的 TA 吗？」孤零零一条——其余内容全被 !isDemo 挡掉了。
    let videoDone = !!isDemo;
    try { videoDone = videoDone || !!(pet.id && wx.getStorageSync('mm_genv_done_' + pet.id)); } catch (e) {}
    if (!isDemo && !videoDone && pet.id && pet.idleAnim) {
      let inflight = null;
      try { inflight = wx.getStorageSync('mm_genv_task_' + pet.id); } catch (e) {}
      if (!(inflight && inflight.taskId)) {
        try { wx.setStorageSync('mm_genv_done_' + pet.id, 1); } catch (e) {}
        videoDone = true;
      }
    }
    const patch = {
      loading: false,
      isDemo,
      pet,
      moodWord,
      personaType: persona.type,
      personaName: persona.name,
      personaEmoji: persona.emoji,
      personaTagline: persona.tagline,
      // AI 初判（非测试确认、非官方试玩）才显示「准不准？测一测 →」钩子
      personaIsGuess: persona.source === 'ai_guess' && !isDemo,
      // 默认舞台（plain）故意不带台词（见 SCENES 注释）→ 回落到 BUBBLES 那池。以前写成 `sc ? sc.bubble : …`，
      //   默认舞台时 bubble 是 undefined：刚打开头顶什么都没有，要等 14 秒待机才冒出第一句（2026-10-12 截首页 F 真图时发现）。
      bubble: (again && this.data.bubble) || (sc && sc.bubble) || this._pickSay(BUBBLES, 'open'),
      baseFail: again ? this.data.baseFail : false,
      // 「让 TA 动起来 / 重新生成」按钮：真实宠物(非试玩)+有远程形象图 就显示。
      //   【点击才生成】(不进房自动触发,避免老用户各烧一次 token)；已有会动版时按钮变「重做」(带确认)。
      //   🔴 砍视频成本(2026-10-02)：再加一道总开关 this._userVideoGen——关了普通用户一律不露入口(管理员/dev 恒开)。
      //   🔓 2026-10-04 改成【按这一只】：绑了金属身份牌才能生成（后台每只给 videoGenOpen；老后台没有就回落账号级 _userVideoGen）。
      canGenVideo: this._genOpenFor(pet) && !isDemo && /^https?:/i.test(pet.avatar || '') && (pet.videoGenCount || 0) < (this._videoLimit || VIDEO_LIMIT_FALLBACK),
      userVideoGen: this._genOpenFor(pet), // 给 wxml 用：这一只能生成才摆「教把戏」面板里那张生成卡（已会动的老宠物展示不受影响）
      // 没绑牌的那一只：面板里摆一张通用「绑定身份牌」引导（不列具体本领——按技能出片还没通，列了就是做不到的承诺）。
      //   示例宠 / 还没落库的 / 总闸开着 / 本来就能生成（全员放开、管理员）都不摆。
      bindCta: !isDemo && !!pet.id && !pet.animUnlocked && !this._genOpenFor(pet) && !this._videoGenKill,
      // 抠图没抠成的白底图：存储键带 -raw（抠成的是 -a），见 data.rawImg 上方注释。
      //   只在【显示静态形象】时判——会动版是 worker 另做的透明 webp/gif，不受抠图影响。
      rawImg: !isDemo && !pet.idleAnim && /-raw\.(png|jpe?g|webp)(\?|#|$)/i.test(pet.avatar || ''),
      videoDone,
      videoLimit: this._videoLimit || VIDEO_LIMIT_FALLBACK, // 教把戏面板兜底行判定「名额用完 / 形象未就绪」用
      // 「TA 的档案」行活副文案 + 「我的记录」入口显示条件（只写过私密动态也给入口）
      petdataSub: (!isDemo && pet.id) ? this._petdataSub(pet.id) : '体重 · 疫苗 · 身体记录',
      hasLogs: !isDemo && this._hasLocalLogs(pet.id),

      genVideoing: false,
      genVideoError: '',
      genVideoErrorHint: '',
      genVideoTitle: '',
      genVideoHint: '',
      genVideoElapsedText: '',
    };
    // 装修布局工作副本：换宠物/刷新时重置。⚠️ 正在装修(editingZone)时 getMe 迟到回包不重置——
    //   否则用户还没「改好了」的摆放会被网络回包冲掉(§3-50)。
    if (!this.data.editingZone) {
      patch.homeLayout = Array.isArray(pet.homeLayout) ? pet.homeLayout : [];
      // editingZone 和 friendView 是一对，任何一处改了另一处必须跟着——这里进来时本就是浏览态，
      //   写死这对值只是把"这两个字段永远同步"这条约束在每个写入点都摆明（唯一的另一处是 _switchZone）。
      patch.editingZone = '';
      patch.friendView = false;
    }
    // AI 助手轻气泡（SPEC §6 次入口）：台词跟数据走(到期>近记录>缺档案>默认)；官方试玩房不显示(没档案可聊)。
    //   第三参传服务器原始 profile(normalizeProfile 会剥掉 health)——新设备本地缓存空时也读得到疫苗到期数据。
    this._aiHook = isDemo ? null : hookUtil.buildHook(pet.id, pet, this._serverProfile);
    patch.aiBubble = this._aiHook ? this._aiHook.bubble : '';
    // 头像管理面板「TA 的健康」行的到期暖胶囊（无到期=空、不显示）
    patch.petdataDue = (!isDemo && pet.id) ? this._petdataDue(pet.id) : '';
    // 白卡顶部两行：TA 是谁（品种·年龄·性别）、TA 最近怎么样（体重 + 到期提醒）
    Object.assign(patch, this._identityStatus(pet, isDemo, persona));
    // 合并气泡：有真 AI 提醒(疫苗到期等)时，进房就让 TA 先把提醒念出来(第一人称)，不必等 14s 待机；无提醒才用场景/默认台词。
    const remind = this._reminderSay();
    if (remind) patch.bubble = remind;
    if (sc) { patch.sceneKey = sc.key; patch.sceneBg = sc.bg; patch.sceneLabel = sc.label; patch.sceneIsGrad = /^grad:/.test(sc.bg); }
    // 主人自定义上传的背景：scene 存的是公网 url（非预设 key）→ 直接当背景图渲，标签「我的背景」。
    //   顺手补进「我传过的背景」清单：换设备/清过缓存/这功能上线前就传过的人，也能在面板里看见并换回来。
    else if (isCustomBg) { patch.sceneKey = pet.scene; patch.sceneBg = pet.scene; patch.sceneLabel = '我的背景'; patch.sceneIsGrad = false; this._rememberMyBg(pet.scene, pet.id); }
    // 主人从没换过背景（scene 空）→ 回到默认「简约纯色渐变」；换宠物时也别留上一只的场景（否则会串背景）。
    else { patch.sceneKey = 'plain'; patch.sceneBg = 'grad:dawn'; patch.sceneLabel = '简约 · 纯色渐变，只看 TA'; patch.sceneIsGrad = true; }
    // U-2 NFC aha「第一次进主页」的防丢牌推荐：只在【真宝贝第一次渲染出来】这一刻用掉那唯一一次（nav-9，2026-09-19）。
    //   以前 onLoad 一进来就记「来过了」——没宝贝时误入一次宠物房（卡片根本没显示）就把它用掉了，
    //   等他真做好宝贝进来，这张卡再也不出现。示例房、还没落库（没 id）的本地宠物都不算。
    // 🔁 排 bug 2-2（2026-10-13）：已经挂上牌的（扫牌建档进来的新人最常见）不推「给 TA 挂一枚身份牌 ¥29」——
    //   以前顶上刚说「牌已经是 TA 的了」，底下又推买牌。那唯一一次照样用掉（不留到下次再推）。
    //   本机那份可能还没带上 animUnlocked，服务器那份回来再走一遍 applyPet 时挂了牌就收起。
    if (!isDemo && pet.id) {
      try { if (!wx.getStorageSync('mm_pet_visited')) { if (!pet.animUnlocked) patch.showNfcAha = true; wx.setStorageSync('mm_pet_visited', 1); } } catch (e) {}
    }
    if (pet.animUnlocked && this.data.showNfcAha) patch.showNfcAha = false;
    Object.assign(patch, this._skillRailState(pet, isDemo)); // 右排：挑了本领就换掉撒娇 / 蹦跳（0918 本领线）
    this.setData(patch);
    // 会动层「加载好才淡入」的兜底计时（bindload 在部分机型不触发）；没有会动图就只有静态底层，无需兜底。
    if (pet.idleAnim) this._armAnimReadyFallback();
    this._initBlocks(); // 主页装修：算展示块（demo 无布局时给套默认摆法，只读）
    this._rebuildBench(); // 工作台工具块：接下来/今天吃了/体重（demo/无 petId 时整块不渲染）
    if (!again) this.loadDailyPosts(pet.id, pet.name); // 「TA 的日常」九宫格：拉该宠物动态照（开发版兜底示例真照）
    this._armIdle(); // 宠物就绪 → 开始 14s 待机计时（让 TA 像「活着」）
    this._resumeGenVideo(pet); // 若有「正在生成的会动版」(切走未完成)→ 接着盯,不让用户重点/重复发起(防白烧)
    this._retrySkills(pet);
    this._maybeGiftBack(pet, isDemo); // 看了朋友名片才来建的 → 弹一次「回赠一张给朋友」
    this._afterHomeApplied(pet, isDemo, again); // E7 首页：打卡 / 日常流 / 名字下的小点 / 紫钮落点（2026-10-11）
    if (!isDemo && pet.id) this._homeAppliedFor = pet.id;
  },

  //   这一段只管四件新事：面板三档吸附、左上铃铛、舞台上那段字 + 日常流、今天的打卡。舞台、本领、装修、顺手记的其余样子照旧。

  // 宠物落定之后（主人 / 示例房都走 applyPet）：拉今天的打卡、定紫钮落点、挑头顶那句话。
  //   again＝同一次加载里同一只的第二遍（见 applyPet）：打卡、铃铛第一遍已经在路上了，不再发。
  _afterHomeApplied(pet, isDemo, again) {
    this.setData({ talkUrl: isDemo ? '/pkg-social/assistant/assistant?demo=1' : '' });
    if (isDemo || !pet || !pet.id) { this.setData({ checkins: [], checkinSettings: null }); return; }
    if (!again) this._loadCheckins(pet.id);
    this._refreshBubble();
    // onShow 那次对铃铛时宠物还没到（拉不了「属于这只的新问候」）：宠物落定再对一次（60 秒缓存，多数时候不发请求）。
    if (!again) this._armBell();
    this._showTagToast(pet);
    // E7 E③：上次点了「把本领做成动作」还没做完（后台 /api/me 说在学，或本机记着单号）→ 接着「学着呢」、接着问做好没。
    if (this._learningFor(pet).length) this._enterLearning();
  },

  // ── 左上铃铛：最近的问候 ─────────────────────────────────────────────────────
  _armBell() {
    if (this._unarmBell) this._unarmBell();
    this._unarmBell = inboxUnread.arm((n) => {
      if (this._dead) return;
      if ((n > 0) !== this.data.bellDot) this.setData({ bellDot: n > 0 });
      // 头顶那句要用到「有人扫了牌 / 家人发了日常 / 学会本领」——只在真有新问候时才多拉一次列表（没有就不发请求）。
      if (n > 0) this._loadBubbleInbox();
    });
  },
  _loadBubbleInbox() {
    const pid = this.data.pet && this.data.pet.id;
    if (!pid || this.data.isDemo) return;
    api.getInbox().then((r) => {
      if (this._dead || !this.data.pet || this.data.pet.id !== pid) return;
      this._bubbleInbox = ((r && r.items) || []).filter((x) => x && x.isNew && x.petId === pid);
      this._refreshBubble();
    }).catch(() => {});
  },

  // ── 头顶那句话（首页 F3 · 挑哪句见 utils/pet-bubble.js）────────────────────────────
  //   有家里真事 → 说最要紧那件、记成「说过了」；没有 → 不动，照旧是场景那句 / 待机自言自语 / AI 提醒。
  //   点 TA 换下一句（onAct 里 _nextFact）；正在学本领时不插话（学着呢那句优先）。
  _refreshBubble() {
    const pet = this.data.pet;
    if (!pet || !pet.id || this.data.isDemo || this.data.skillLearning) return;
    let due = null;
    if (!this.data.familyView) { try { due = hookUtil.soonestDue(pet.id, this._serverProfile); } catch (e) {} }
    const newSkills = this.data.familyView ? [] : this._newSkills(pet.id);
    // 学会了还没点过的本领：问候里那条 skill_done 和本机记的「新学会」是同一件事，用本机那份（带具体哪样）。
    const cur = this._fact;
    this._facts = petBubble.factsFor({
      petId: pet.id, inbox: this._bubbleInbox || [], due: due, newSkills: newSkills,
      checkins: this.data.checkins || [], hour: new Date().getHours(),
    }).filter((f) => !cur || f.key !== cur.key);
    // 打卡和问候是分头回来的：先回来的那件已经在说了，后回来的更要紧（比如有人扫了牌）就顶上去；没那么要紧的排在后面，点 TA 再说。
    const top = this._facts[0];
    const showing = cur && this.data.bubble === this.data.factLine;
    if (top && (!showing || top.rank < cur.rank)) this._nextFact();
  },
  _nextFact() {
    const f = (this._facts || []).shift();
    if (!f) return false;
    this._fact = f;
    this.setData({ bubble: f.line, factLine: f.line, factGo: f.go, bubbleTick: this.data.bubbleTick ? 0 : 1 });
    // 在屏上停够 3 秒才记「说过了」：刚冒出来就被更要紧的那件顶掉的，下次还能说。
    const pid = this.data.pet && this.data.pet.id;
    clearTimeout(this._saidT);
    this._saidT = setTimeout(() => { if (this._fact === f) petBubble.markSaid(pid, f.key); }, 3000);
    return true;
  },
  // 点气泡：正在说那件事 → 去那件事；平常话 → 聊聊（家人：问问 TA）。朋友预览点了不跳。
  onBubbleTap() {
    if (this.data.friendView && !this.data.familyView) return;
    const f = this._fact;
    if (!f || this.data.bubble !== this.data.factLine) { this.onAskAssistant(); return; }
    track('home_story_tap', { petId: (this.data.pet && this.data.pet.id) || '', act: f.act });
    if (f.act === 'inbox') { this.onBell(); return; }
    if (f.act === 'skill') { this._onSkillAct(f.arg); return; }
    if (f.act === 'due') { this._openDueList(); return; }
    if (f.act === 'checkin') { this.setData({ scrollInto: '' }, () => this.setData({ scrollInto: 'benchSec' })); return; }
    if (f.act === 'daily') { this._openDaily(); return; }
    this.onAskAssistant();
  },
  // 「要按时做的」：资料里那一页（pages/petdata，首页 F2 改成完整列表）。家人那边没有这一页。
  _openDueList() {
    const pet = this.data.pet || {};
    if (!pet.id || this.data.familyView) return;
    wx.navigateTo({ url: '/pages/petdata/petdata?petId=' + encodeURIComponent(pet.id) + '&focus=due' });
  },
  // 底部「日常」那一格（pages/daily），只看这一只。
  _openDaily() {
    const pet = this.data.pet || {};
    // 日常是底栏标签页（2026-10-19）：switchTab 带不了参数，「先只看这一只」走意图（日常页从来没读过 role）
    tabNav.goTab('daily', { petId: pet.id || '' });
  },

  // ── 没挂牌的猫狗点「做成动作」：挂上身份牌就送（首页 F2 / 买牌时机①）────────────────────
  //   送的 2 段（10-19 起，之前领的 3 段由后台记着）：主人挑的本领里能做的优先，不够从能做的里补（和后台 lib/skill-anim.js 挑段的顺序一致）。
  _openTagBuy() {
    const pet = this.data.pet || {};
    const can = TAG_GIFT_SKILLS[pet.species] || [];
    const picked = petSkills.normalizeSkills(pet.skills).map((s) => s.label).filter((l) => can.indexOf(l) >= 0);
    const labels = picked.concat(can.filter((l) => picked.indexOf(l) < 0)).slice(0, 2);
    this.setData({ showTagBuy: true, tagBuySkills: labels.map((l) => ({ label: l, icon: petSkills.iconOf(l) })) });
    track('tag_buy_open', { petId: pet.id || '', from: 'make' });
  },
  closeTagBuy() { this.setData({ showTagBuy: false }); },
  // 我有牌 → 扫牌 → 领取页（已有的宝贝就绑到 TA 身上；和入场券说明页 pkg-shop/entry onScan 同一套认码）。
  onTagBuyScan() {
    track('tag_buy_scan', { petId: (this.data.pet || {}).id || '' });
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode', 'wxCode'],
      success: (r) => {
        const path = String((r && r.path) || '');
        const res = String((r && r.result) || '');
        let url = '';
        if (/^\/?pages\/claim\/claim/.test(path)) url = '/' + path.replace(/^\//, '');
        else if (/\/[nt]\/[^/?#\s]+/.test(res)) url = '/pages/claim/claim?q=' + encodeURIComponent(res);
        if (!url) { wx.showToast({ title: '没认出这块牌，换个角度再扫一次', icon: 'none' }); return; }
        this.setData({ showTagBuy: false });
        wx.navigateTo({ url });
      },
    });
  },
  // 还没有牌 → 商店那块牌（和说明页、「会动按绑定解锁」同一个落点）。
  onTagBuyShop() {
    this.setData({ showTagBuy: false });
    track('tag_buy_shop', { petId: (this.data.pet || {}).id || '' });
    tabNav.goTab('shop'); // 商店是底栏标签页（2026-10-19）
  },
  onBell() {
    try { wx.vibrateShort({ type: 'light', fail() {} }); } catch (e) {}
    inboxUnread.markSeen();
    if (this.data.bellDot) this.setData({ bellDot: false });
    track('home_bell_tap', { petId: (this.data.pet && this.data.pet.id) || '', family: !!this.data.familyView });
    wx.navigateTo({ url: '/pages/inbox/inbox' });
  },
  onAiTag() {
    if (this.data.familyView) return;
    this.onOpenLook();
  },
  onTalkTap() {
    track('assistant_entry', { source: 'tabbar', petId: (this.data.pet && this.data.pet.id) || '', family: !!this.data.familyView });
  },

  // ── 今天的打卡（入场券批 F · 后台 api/pet/checkin.js · 规矩在 lib/pet-checkins.js 文件头）────────
  //   p＝已经发出去的那一个（家人版首页和家人信息一起发，见 loadFamilyPet），没有就现发。
  //   🔁 2026-10-14 页面加载提速：先摆【今天】上一次拉到的那一排（本机快照，按账号 + 这只；昨天的一律不认），
  //   后台那份回来再换——以前每次进首页这一排都空着、2 秒后才冒出来，把「接下来」往下推。
  _loadCheckins(petId, p) {
    const gen = (this._ckGen = (this._ckGen || 0) + 1);
    this._ckAt = Date.now();
    const ckKey = 'ck_' + petId;
    if (this._ckFor !== petId && this.data.pet && this.data.pet.id === petId) {
      const c = pageCache.read(ckKey);
      if (c && c.v && c.v.on === benchUtil.todayStr() && c.v.r) { this._ckFor = petId; this._applyBoard(c.v.r); }
    }
    (p || api.getCheckins(petId)).then((r) => {
      if (gen !== this._ckGen || !this.data.pet || this.data.pet.id !== petId) return;
      this._ckFor = petId;
      this._applyBoard(r);
      pageCache.write(ckKey, { on: benchUtil.todayStr(), r });
      this._refreshBubble(); // 下午还没打的卡要等这一排回来才知道（头顶那句，首页 F3）
    }).catch((e) => {
      // 老后台没有这个接口（404）/ 没网：整排不出现，不摆点了没反应的卡。
      //   已经摆着今天上一次的、只是这次没连上：留着（404 才收起）。
      if (gen !== this._ckGen) return;
      if ((e && e.status === 404) || this._ckFor !== petId) this.setData({ checkins: [], checkinSettings: null });
    });
  },
  _applyBoard(r) {
    const items = (r && Array.isArray(r.items)) ? r.items : [];
    const checkins = items.map(ckView.card);
    const patch = { checkins, famHasMed: checkins.some((c) => c && c.kind === 'med') }; // 家人「记一条」里要不要摆「喂药」（排 bug 低）
    if (this.data.ckDetail) patch.ckDetail = ckView.detail(checkins, this.data.ckDetail.kind); // 明细开着：跟着刷新
    // 打卡项设置只有主人拿得到（后台 board.settings）；编辑顺手记时最上面那段开关用它。
    if (r && r.settings && Array.isArray(r.settings.all)) {
      const chosen = r.settings.chosen || [];
      patch.checkinSettings = r.settings.all.map((a) => ({
        kind: a.kind, label: a.label, icon: (CHECKIN_UI[a.kind] || {}).icon || '/assets/icons/check.svg',
        on: chosen.indexOf(a.kind) >= 0, note: (CHECKIN_UI[a.kind] || {}).note || '',
      }));
      this._ckChosen = chosen.slice();
    } else {
      patch.checkinSettings = null;
    }
    this.setData(patch);
  },
  // G1（2026-10-12）：点卡片＝记一次（一天能记好几次；再点不再是删）。喂饭 / 喂药一小时内有人记过，先问一句。
  onCheckinTap(e) {
    const kind = e.currentTarget.dataset.kind;
    const pet = this.data.pet;
    const c = (this.data.checkins || []).find((x) => x.kind === kind);
    if (!pet || !pet.id || !c || c.busy) return;
    const ask = ckView.recentAsk(c, Date.now());
    if (ask) { this.setData({ ckAsk: { kind: kind, line: ckView.askLine(kind, ask.who, ask.mins, pet.name) } }); return; }
    this._ckRecord(kind);
  },
  onCkAskNo() { this.setData({ ckAsk: null }); },
  onCkAskYes() { const k = this.data.ckAsk && this.data.ckAsk.kind; this.setData({ ckAsk: null }); if (k) this._ckRecord(k); },
  _ckRecord(kind) {
    const pet = this.data.pet;
    const list = this.data.checkins || [];
    const i = list.findIndex((x) => x.kind === kind);
    if (!pet || !pet.id || i < 0) return;
    const before = list.slice();
    // 先在屏上多一条（点了就有回应），后台回来再按它的为准；失败就退回原样。
    const optimistic = list.slice();
    optimistic[i] = Object.assign(ckView.card({ kind: kind, label: list[i].label, entries: [{ id: '', who: '你', at: new Date().toISOString(), mine: true }].concat(list[i].entries || []) }), { busy: true });
    this.setData({ checkins: optimistic });
    lightTap();
    track('home_checkin', { petId: pet.id, kind: kind, op: 'check', family: !!this.data.familyView });
    api.checkinOp(pet.id, 'check', { kind: kind }).then((r) => {
      if (!this.data.pet || this.data.pet.id !== pet.id) return;
      this._applyBoard(r);
      // 🔁 排 bug 4-10（2026-10-13）：后台没收（「今天没有这一项」——别的手机刚把这项关了 / 别的错），
      //   以前照样弹撤回条，条上没有记录号 → 点撤回走老办法「删我这项最新那条」，把别的真记录删了。
      if (!r || r.error || r.ok === false) {
        wx.showToast({ title: (r && r.code === 'bad_kind') ? '这一项今天不用记了' : '没记上，再点一下', icon: 'none' });
        return;
      }
      // 60 秒内连点（后台 dup）/ 老后台一天只收一条：不多记，说一句。
      if (r && r.created === false) { wx.showToast({ title: '刚刚已经记过了', icon: 'none' }); return; }
      clearTimeout(this._ckUndoT);
      this.setData({ ckUndo: { kind: kind, entryId: (r && r.entryId) || '', text: ckView.doneLine(kind, new Date().toISOString()) } });
      this._ckUndoT = setTimeout(() => this.setData({ ckUndo: null }), 5000);
    }).catch(() => {
      if (!this.data.pet || this.data.pet.id !== pet.id) return;
      this.setData({ checkins: before });
      wx.showToast({ title: '没记上，再点一下', icon: 'none' });
    });
  },
  onCkUndo() {
    const u = this.data.ckUndo;
    clearTimeout(this._ckUndoT);
    this.setData({ ckUndo: null });
    if (u) this._ckRemove(u.kind, u.entryId, 'undo_bar');
  },
  // 删一条：有 entry id 走 op:'remove'（只能删自己今天记的）；老后台没有 id → op:'undo'（删自己这件最新那条）。
  _ckRemove(kind, entryId, from) {
    const pet = this.data.pet;
    if (!pet || !pet.id) return;
    track('home_checkin', { petId: pet.id, kind: kind, op: 'remove', from: from, family: !!this.data.familyView });
    (entryId ? api.checkinOp(pet.id, 'remove', { entryId: entryId }) : api.checkinOp(pet.id, 'undo', { kind: kind })).then((r) => {
      if (this.data.pet && this.data.pet.id === pet.id) this._applyBoard(r);
      // 后台说没删（过了零点 / 不是你记的 / 已经删过）：说一句，别悄悄没反应（排 bug 4-9）
      if (r && (r.removed === false || r.undone === false)) wx.showToast({ title: '没删掉：只能删你今天记的', icon: 'none' });
    }).catch(() => wx.showToast({ title: '没删掉，再点一下', icon: 'none' }));
  },
  onCkDetail(e) {
    const kind = e.currentTarget.dataset.kind;
    this.setData({ ckDetail: ckView.detail(this.data.checkins, kind) });
    track('home_checkin', { petId: (this.data.pet && this.data.pet.id) || '', kind: kind, op: 'detail', family: !!this.data.familyView });
  },
  closeCkDetail() { this.setData({ ckDetail: null }); },
  // ── 家人版「我和 TA」（排 bug 5-8 · 2026-10-13）─────────────────────────────────────────
  //   后台早就有「到期提醒开关」（op:prefs）和「不再一起照顾」（op:leave），界面上一直没入口：家人收提醒关不掉、想退出退不了。
  _openFamSet() {
    try { subscribeUtil.maybeAskFamilySub('family_settings'); } catch (e) {}
    const me = this._famMe || {};
    this.setData({ famSet: { due: me.dueReminders !== false } });
    track('family_settings_open', { petId: (this.data.pet && this.data.pet.id) || '' });
  },
  closeFamSet() { this.setData({ famSet: null }); },
  onFamDueToggle() {
    const pet = this.data.pet || {};
    const cur = this.data.famSet;
    if (!cur || !pet.id || this._famSaving) return;
    const next = !cur.due;
    // 打开时顺手攒一张到期提醒的票（家人的到期提醒走的是到期提醒那个模板）
    if (next) { try { subscribeUtil.maybeAskReminderSub('family_due_on'); } catch (e) {} }
    this._famSaving = true;
    this.setData({ famSet: Object.assign({}, cur, { due: next }) });
    api.familySetPrefs(pet.id, next).then((r) => {
      this._famSaving = false;
      const on = !(r && r.dueReminders === false);
      this._famMe = Object.assign({}, this._famMe || {}, { dueReminders: on });
      if (this.data.famSet) this.setData({ famSet: Object.assign({}, this.data.famSet, { due: on }) });
      wx.showToast({ title: on ? '到日子会提醒你' : '好，不再提醒你', icon: 'none' });
      track('family_due_pref', { petId: pet.id, on: on ? 1 : 0 });
    }).catch(() => {
      this._famSaving = false;
      if (this.data.famSet) this.setData({ famSet: Object.assign({}, this.data.famSet, { due: cur.due }) });
      wx.showToast({ title: '没存上，再点一下', icon: 'none' });
    });
  },
  onFamLeave() {
    const pet = this.data.pet || {};
    if (!pet.id) return;
    wx.showModal({
      title: '不再一起照顾' + (pet.name ? ' ' + pet.name : '') + '？',
      content: '之后想再一起照顾，要主人重新同意。',
      confirmText: '不再照顾', cancelText: '再想想', confirmColor: '#C2546B',
      success: (m) => {
        if (!m.confirm) return;
        api.familyLeave(pet.id).then(() => {
          track('family_leave_tap', { petId: pet.id });
          this.setData({ famSet: null });
          wx.showToast({ title: '已经退出了', icon: 'none' });
          setTimeout(() => { try { wx.reLaunch({ url: '/pages/pet/pet' }); } catch (e) {} }, 900);
        }).catch(() => wx.showToast({ title: '没退出成功，再试一次', icon: 'none' }));
      },
    });
  },
  onCkDel(e) {
    const d = this.data.ckDetail;
    const row = d && d.rows.find((x) => x.key === e.currentTarget.dataset.key);
    if (!row || !row.mine) return;
    wx.showModal({
      title: '删掉这一条？', content: row.time + ' 你记的' + d.title.replace('今天的', ''), confirmText: '删掉', confirmColor: '#C2546B',
      success: (m) => { if (m.confirm) this._ckRemove(d.kind, row.id, 'detail'); },
    });
  },
  onCkWeek() {
    const pet = this.data.pet;
    if (!pet || !pet.id) return;
    this.setData({ ckDetail: null });
    wx.navigateTo({ url: '/pkg-social/checkin-week/checkin-week?petId=' + encodeURIComponent(pet.id) + '&name=' + encodeURIComponent(pet.name || '') });
  },
  // 编辑顺手记：最上面那段「每天打卡」开关（只有主人）。点一下就存，后台按 cleanKinds 排好顺序回来。
  onCheckinKindToggle(e) {
    const kind = e.currentTarget.dataset.kind;
    const pet = this.data.pet;
    if (!pet || !pet.id || !kind || this._ckSaving) return;
    const cur = (this._ckChosen || []).slice();
    const at = cur.indexOf(kind);
    if (at >= 0) cur.splice(at, 1); else cur.push(kind);
    const prev = this.data.checkinSettings;
    this.setData({ checkinSettings: (prev || []).map((x) => Object.assign({}, x, { on: x.kind === kind ? at < 0 : x.on })) });
    this._ckSaving = true;
    api.checkinOp(pet.id, 'kinds', { kinds: cur }).then((r) => {
      this._ckSaving = false;
      if (this.data.pet && this.data.pet.id === pet.id) this._applyBoard(r);
      track('home_checkin_kinds', { petId: pet.id, kinds: cur.join(',') });
    }).catch(() => {
      this._ckSaving = false;
      this.setData({ checkinSettings: prev });
      wx.showToast({ title: '没存上，再点一下', icon: 'none' });
    });
  },

  // ── 把本领做成动作（E7 E①–E④ · 技能动画批前端 · 后台 api/genai/skill.js + lib/skill-anim.js）──────────
  //   E① 本领那列上面一颗「做成动作」→ E② 半屏挑这几样（默认＝主人在「会的本领」里挑的，不够从能做的里补）→「开始做」
  //   → E③ 右排换成「学着呢」、头顶那句换成在学；可以离开，做好了问候里说一声（后台 noteSkillDone，只站内）
  //   → E④ 学好了：新学会的那几颗右上角淡紫小点，点了 TA 真的做那个动作。某一样没做好：照旧「点了蹦一下」，次数已退回。
  //   🔴 每一单都花真钱（每段约 ¥0.46）：只有主人点「开始做」才派；同一只同时只有一单（后台守着）。
  onSkillMakeOpen() {
    const pet = this.data.pet || {};
    if (this.data.familyView || this.data.isDemo) return;
    if (this.data.skillBuyOn) { this._openTagBuy(); return; } // 没绑牌：买牌半屏（首页 F2）
    const sg = pet.skillGen || null;
    if (!sg) return;
    const made = Object.keys(pet.skillClips || {});
    const opts = (sg.animatable || []).filter((l) => made.indexOf(l) < 0);
    const max = Math.max(0, Math.min(3, Number(sg.left) || 0, opts.length));
    if (!max) return;
    // 默认：主人挑过的本领里能做的（按他挑的顺序），不够从能做的里按清单顺序补（和后台 pickSkills 同一个规矩）。
    const chosen = petSkills.cleanLabels(pet.skills).filter((l) => opts.indexOf(l) >= 0);
    const pick = chosen.slice(0, max);
    const filled = [];
    opts.forEach((l) => { if (pick.length < max && pick.indexOf(l) < 0) { pick.push(l); filled.push(l); } });
    const left = Number(sg.left) || 0;
    this.setData({
      showSkillMake: true,
      skillMakeMax: max,
      skillMakeOpts: opts.map((l) => ({ label: l, icon: petSkills.iconOf(l), on: pick.indexOf(l) >= 0 })),
      skillMakeSub: '照 TA 现在会动的样子做，每样一小段。' + (left >= 3 ? '绑了身份牌送 3 段。' : ('还能做 ' + left + ' 段。')),
      skillMakeTip: chosen.length
        ? ('默认是你在「会的本领」里挑的' + (filled.length ? ('；不够 ' + max + ' 样，帮你补了' + filled.join('、')) : '') + '。点一下换。')
        : '先帮你挑了这几样，点一下换。',
      skillMakeN: pick.length,
    });
    track('skill_make_open', { petId: pet.id, left: left, opts: opts.length });
  },
  closeSkillMake() { this.setData({ showSkillMake: false }); },
  onSkillMakeChip(e) {
    const label = e.currentTarget.dataset.label;
    const list = this.data.skillMakeOpts || [];
    const hit = list.find((x) => x.label === label);
    if (!hit) return;
    const n = list.filter((x) => x.on).length;
    if (!hit.on && n >= (this.data.skillMakeMax || 3)) {
      wx.showToast({ title: '最多 ' + (this.data.skillMakeMax || 3) + ' 样，先取消一样', icon: 'none' });
      return;
    }
    const next = list.map((x) => (x.label === label ? Object.assign({}, x, { on: !x.on }) : x));
    this.setData({ skillMakeOpts: next, skillMakeN: next.filter((x) => x.on).length });
    try { wx.vibrateShort({ type: 'light', fail() {} }); } catch (e2) {}
  },
  onSkillMakeStart() {
    const pet = this.data.pet || {};
    const skills = (this.data.skillMakeOpts || []).filter((x) => x.on).map((x) => x.label);
    if (!pet.id || !skills.length) return;
    // 以前这里静默 return（上一次还在叫醒加工厂时再点＝按了没反应）→ 说一句
    if (this._skillMaking) { wx.showToast({ title: 'TA 在准备，好了会自动开始', icon: 'none' }); return; }
    this._skillMaking = true;
    this._skillWarmN = 0;
    this._skillStart(pet.id, skills, false);
  },
  // 「学着呢」卡住时的出口（2026-10-18）：再问后台一次——陈旧占位会被清掉重新派、还在跑的接着等、丢了的结掉退次数。名额不会多扣。
  onSkillRetry() {
    const pet = this.data.pet || {};
    if (!pet.id || this._skillMaking) return;
    const t = this._skillTaskOf(pet.id);
    const skills = (t && Array.isArray(t.skills) && t.skills.length) ? t.skills : this._learningFor(pet);
    if (!skills.length) return;
    track('skill_make_open', { petId: pet.id, retry: true }); // 埋点名要登记在后台白名单里（test-events-allowlist）：复用已有的「打开做成动作」，带 retry 标记
    this._skillMaking = true;
    this._skillWarmN = 0;
    this._skillStart(pet.id, skills, true);
  },
  // 真正去问后台。遇到 warming（加工厂在睡 / 在醒）自己隔 15 秒再敲，最多 6 次（约 90 秒，盖住加工厂冷启动实测约 75 秒；原来只敲 2 次＝30 秒，睡了一阵的实例醒不过来，主人还是看到「还没睡醒」）——和「让 TA 动起来」（onGenVideo）一个做法，
  _skillStart(petId, skills, retryMode) {
    wx.showLoading({ title: this._skillWarmN ? 'TA 在准备…' : '准备一下…', mask: true });
    api.makeSkillClips(petId, skills).then((r) => {
      wx.hideLoading();
      const pet = this.data.pet || {};
      const same = !this._dead && pet.id === petId;
      const st0 = (r && r.status) || '';
      if (r && r.taskId) { // 单已经派出去了：本机先记下（按宠物记，换了宠物 / 离开了也不丢）
        const got0 = (Array.isArray(r.skills) && r.skills.length) ? r.skills : skills;
        try { wx.setStorageSync('mm_skill_task_' + petId, { taskId: r.taskId, skills: got0, at: Date.now() }); } catch (e) {}
        // 本机缓存那份宠物也改成「在学」（2026-10-19）：下次进首页先摆缓存时就对，不会被当成「已经不学了」
        this._cacheSkillGen(petId, { pending: true, learning: got0, task: r.taskId });
      }
      if (!same) { this._skillMaking = false; return; } // 等的时候切了宠 / 离开了：不碰这一页
      if (!(r && r.taskId) && st0 === 'warming' && (this._skillWarmN || 0) < 6) {
        this._skillWarmN = (this._skillWarmN || 0) + 1;
        this.setData({ showSkillMake: false, bubble: '我在准备啦，马上开始学～', bubbleTick: this.data.bubbleTick ? 0 : 1 });
        clearTimeout(this._skillWarmT);
        this._skillWarmT = setTimeout(() => { if (this._dead) { this._skillMaking = false; return; } this._skillStart(petId, skills, retryMode); }, 15000);
        return; // _skillMaking 保持 true：防连点
      }
      this._skillMaking = false;
      if (r && r.taskId) {
        const got = (Array.isArray(r.skills) && r.skills.length) ? r.skills : skills;
        // 右排就是这几样（E③ 学着呢 → E④ 学会了）：顺手存成 TA「会的本领」，朋友和照护卡那边看到的也是这几样。
        //   存不上不影响做片子（右排先按本机这份摆），只是朋友那边还是旧的那几样。
        api.updatePet(pet.id, { profile: { skills: got } }).then(() => this._applySavedSkills(got)).catch(() => {});
        const sg = Object.assign({}, pet.skillGen || {}, { pending: true, learning: got, task: r.taskId, left: (typeof r.left === 'number') ? r.left : (pet.skillGen && pet.skillGen.left) });
        // 本机先换上这几样（学好以后右排就是它们）；后台那份存不上也不影响 TA 学会以后在首页做给主人看。
        this.setData({ showSkillMake: false, 'pet.skillGen': sg, 'pet.skills': got });
        this._enterLearning();
        track('skill_make_start', { petId: pet.id, skills: got, resumed: !!r.resumed });
        return;
      }
      const st = (r && r.status) || '';
      const say = {
        locked: '绑定身份牌以后，TA 才能学这些',
        disabled: '这会儿做不了，过一会儿再试',
        not_supported: 'TA 先会呼吸就好啦',
        need_idle: '先让 TA 动起来，才能学本领',
        limit: '送的动作都做完了',   // 不写几段：10-19 起新领 2 段、之前领的 3 段
        nothing_to_do: '能学的都学会啦',
        warming: 'TA 还没睡醒，次数没有扣，过一分钟再点一次',
        source_not_supported: '这只的样子做不了动作，换个样子再试',
      }[st] || '这次没开始，过一会儿再试';
      wx.showToast({ title: say, icon: 'none' });
      track('skill_make_blocked', { petId: pet.id, status: st });
      // 「重新试一次」没能派出新单（次数用完 / 能学的都学会了…）：后台已经把陈旧的清了，本机还摆着「学着呢」→ 重新拉一遍
      if (retryMode && st !== 'warming') { try { this.loadPet(false, petId); } catch (e) {} }
    }).catch((e) => {
      this._skillMaking = false;
      wx.hideLoading();
      wx.showToast({ title: '这次没开始，过一会儿再试', icon: 'none' });
      track('skill_make_fail', { petId: petId, err: String((e && e.message) || '').slice(0, 60) });
    });
  },
  // 进入「在学」：右排换成学着呢、头顶那句换成在学，然后盯着这一单（页面在前台时每 10 秒问一次）。
  _enterLearning() {
    const pet = this.data.pet || {};
    const rail = this._skillRailState(pet, this.data.isDemo);
    const learning = this._learningFor(pet);
    const patch = Object.assign({}, rail);
    if (learning.length) { patch.bubble = '我在学' + learning.join('、') + '，学会了叫你～'; patch.bubbleTick = this.data.bubbleTick ? 0 : 1; }
    this.setData(patch);
    this._pollSkill();
  },
  _pollSkill() {
    clearTimeout(this._skillPollT);
    const pet = this.data.pet || {};
    if (!pet.id || this._dead) return;
    const sg = pet.skillGen || {};
    const local = this._skillTaskOf(pet.id);
    const taskId = sg.task || (local && local.taskId) || '';
    if (!taskId) return; // 只知道在学、拿不到单号（占位还没换成真单）：等下次回到首页 /api/me 再说
    const petId = pet.id;
    this._skillPollT = setTimeout(() => {
      if (this._dead || !this.data.pet || this.data.pet.id !== petId) return;
      if (this.data.skillLearning) { const stuck = this._skillStuckFor(this.data.pet); if (stuck !== this.data.skillStuck) this.setData({ skillStuck: stuck }); }
      api.pollSkillTask(taskId).then((r) => {
        if (this._dead || !this.data.pet || this.data.pet.id !== petId) return;
        const st = (r && r.status) || 'running';
        if (st === 'succeeded') { this._skillLearned(r.clips || {}, r.failed || []); return; }
        if (st === 'failed') { this._skillLearned({}, ((this.data.pet.skillGen || {}).learning) || []); return; }
        this._pollSkill();
      }).catch(() => this._pollSkill());
    }, 10000);
  },
  // 学完了（全学会 / 学会几样 / 一样都没学会）：并进 TA 的本领片、新学会的标小点、头顶说一句，右排回到本领。
  _skillLearned(clips, failed) {
    const pet = this.data.pet || {};
    if (!pet.id) return;
    try { wx.removeStorageSync('mm_skill_task_' + pet.id); } catch (e) {}
    this._cacheSkillGen(pet.id, { pending: false, learning: [], task: '' }); // 本机缓存跟着改（下次先摆缓存时别又「学着呢」）
    const got = Object.keys(clips || {});
    const skillClips = Object.assign({}, pet.skillClips || {}, clips || {});
    const sg = Object.assign({}, pet.skillGen || {}, { pending: false, learning: [], task: '' });
    if (got.length) {
      const fresh = this._newSkills(pet.id);
      got.forEach((l) => { if (fresh.indexOf(l) < 0) fresh.push(l); });
      try { wx.setStorageSync('mm_skill_new_' + pet.id, fresh); } catch (e) {}
    }
    const next = Object.assign({}, pet, { skillClips, skillGen: sg });
    const patch = Object.assign({ pet: next }, this._skillRailState(next, this.data.isDemo));
    patch.bubble = got.length ? '学会啦！点一下我做给你看' : (failed.length ? (failed.join('、') + '这次没学会，次数退回了，可以再试') : this.data.bubble);
    patch.bubbleTick = this.data.bubbleTick ? 0 : 1;
    this.setData(patch);
    if (got.length) this._armClipPreload && this._armClipPreload();
    track('skill_make_done', { petId: pet.id, ok: got.length, failed: (failed || []).length });
  },
  _clearNewSkill(label) {
    const pet = this.data.pet || {};
    if (!pet.id) return;
    const fresh = this._newSkills(pet.id);
    const i = fresh.indexOf(label);
    if (i < 0) return;
    fresh.splice(i, 1);
    try { wx.setStorageSync('mm_skill_new_' + pet.id, fresh); } catch (e) {}
    this.setData({ tricks: (this.data.tricks || []).map((t) => (t.name === label ? Object.assign({}, t, { isNew: false }) : t)) });
  },

  // 扫空白牌建好档、第一次落到首页（入场券批 F）：顶上说一句「这块身份牌已经是 TA 的了」，4 秒后收起。
  //   create / candidate 那一路建档成功时写 mm_tag_bound_toast = { petId, at }（见 pages/candidate），这里读一次就删。
  _showTagToast(pet) {
    let rec = null;
    try { rec = wx.getStorageSync('mm_tag_bound_toast'); } catch (e) {}
    if (!rec || !rec.petId || rec.petId !== pet.id || Date.now() - (rec.at || 0) > 10 * 60 * 1000) {
      if (rec && rec.petId && Date.now() - (rec.at || 0) > 10 * 60 * 1000) { try { wx.removeStorageSync('mm_tag_bound_toast'); } catch (e) {} }
      return;
    }
    this.setData({ tagToast: rec.text || ('这块身份牌已经是 ' + (pet.name || 'TA') + ' 的了') });
    clearTimeout(this._tagToastT);
    // 真说完了（停够 4 秒）才把这条记录擦掉：首页刚打开那一下有时会被整页重开一次（启动守卫），
    //   一进来就擦的话，重开后的那一页就什么都不说了（2026-10-11 截图时撞到）。
    this._tagToastT = setTimeout(() => {
      try { wx.removeStorageSync('mm_tag_bound_toast'); } catch (e) {}
      if (!this._dead) this.setData({ tagToast: '' });
    }, 4000);
  },

  //   朋友页「给我家宝贝也做一张主页」那颗按钮会记下 mm_gift_back（是看了哪只的名片来的，见 visitor.js onCreate）；
  //   他建好、第一次回到自己主页时弹一次。只弹一次：不管点回赠还是「以后再说」都删掉，24 小时过期也删。
  //   ⚠️ 必须是【真宝贝、已落库有 id】才弹：示例房 / 还没落库的本地宠物发出去的卡是打不开的。
  //   ⚠️ 慢一拍再弹：让他先看见自己刚做好的 TA，再问要不要发——一进来就被半屏盖住，等于没看见成果。
  _maybeGiftBack(pet, isDemo) {
    if (isDemo || !pet || !pet.id || this._giftBackChecked) return;
    this._giftBackChecked = true;
    let g = null;
    try { g = wx.getStorageSync('mm_gift_back'); } catch (e) {}
    if (!g || !g.ts) return;
    const stale = Date.now() - g.ts > 24 * 3600 * 1000;
    if (stale || g.petId === pet.id) { try { wx.removeStorageSync('mm_gift_back'); } catch (e) {} return; }
    clearTimeout(this._giftBackTimer);
    this._giftBackTimer = setTimeout(() => {
      if (this._dead) return;
      try { wx.removeStorageSync('mm_gift_back'); } catch (e) {}
      this.setData({ showGiftBack: true, giftBackName: String(g.name || '').slice(0, 12) });
      track('gift_back_prompt_shown', { fromPetId: g.petId || '' });
    }, 1400);
  },
  closeGiftBack() {
    if (!this.data.showGiftBack) return;
    this.setData({ showGiftBack: false });
    track('gift_back_prompt_dismiss', {});
  },

  // 「TA 的日常」：主人看自己宠物的家 → 用「我的动态」(含审核中)，刚加的照片立刻算进张数；
  // 官方试玩房/兜底才用公开示例。开发/体验版为空时按名兜底示例真照。管理(看/删)统一在 pages/pet-daily。
  loadDailyPosts(petId, name) {
    const fallback = P_ALLOW_DEMO ? demoPetPosts(name) : [];
    this._setDaily(fallback);
    if (!petId) return;
    if (!this.data.isDemo) {
      api.getMyPosts().then((r) => {
        const all = (r && Array.isArray(r.items)) ? r.items : [];
        // 主页照与广场解耦后：主人自己「有图的帖」都算主页照来源——含被广场门降级成 private 的照片
        //   (那些图只要过审，朋友打开主页也能看到；不放宽的话主人摆过的主页照会因降级从主页消失)。
        //   ⚠️ 只放宽主页照来源，绝不把私密帖塞进别的公开地方(feed/广场仍走各自 gate)。每条带 imgApproved=图是否已过审。
        // 🔁 排 bug 5-2（2026-10-13）：「家人可见」的那条不进主页照（主页是朋友、路人都看得到的）——后台 v120 起把它报成 family，
        //   但图还在审核时报的是 reviewing，所以再按 visibility 挡一道。
        const mine = all.filter((p) => p && String(p.petId) === String(petId) && p.images && p.images.length
          && p.visibility !== 'family'
          && (p.status === 'public' || p.status === 'reviewing' || p.status === 'private'));
        if (mine.length) this._setDaily(mine);
      }).catch(() => {
        api.getPetPosts(petId).then((r) => { // 兜底：至少显已过审公开动态
          const items = (r && Array.isArray(r.items)) ? r.items : [];
          if (items.length) this._setDaily(items);
        }).catch(() => {});
      });
      return;
    }
    api.getPetPosts(petId).then((r) => {
      const items = (r && Array.isArray(r.items)) ? r.items : [];
      if (items.length) this._setDaily(items);
    }).catch(() => {});
  },
  // 统一设置日常：全量存 dailyPosts(装修 photo 块要全量)；主页「动态」只收起一行(略缩:小缩略图+最新一句+N条，见 .moment-row)。
  _setDaily(list) {
    const all = Array.isArray(list) ? list : [];
    this.setData({ dailyPosts: all, dailyTotal: all.length });
    this._rebuildBlocks(); // 装修区 photo 块的图从 dailyPosts 取 → 拉到照片就重拼
  },
  // 「TA 的档案」行活副文案：疫苗/驱虫快到期就提醒天数，否则安静列出内容（本地+服务器 profile，零请求）
  _petdataSub(petId) {
    let due = null;
    try { due = hookUtil.soonestDue(petId, this._serverProfile); } catch (e) {}
    if (!due) return '体重 · 疫苗 · 身体记录';
    if (due.days < 0) return due.tag + '已过期，记得补上';
    if (due.days === 0) return due.tag + '今天到期';
    return due.tag + '还有 ' + due.days + ' 天到期';
  },
  // 舞台身份行/性格行拼串（品种·年龄·性别 + 性格）。以前品种要穿五层去养宠数据改，
  //   年龄干脆没有入口 —— 一屏看不到 TA 的任何真实状态，现在把信息露在舞台上，只读 + 点了跳养宠数据。
  //   近况(体重/疫苗到期)原来也在这个函数里算，T-HOME 刀1（2026-07-29）起改由工作台
  //   「体重」「接下来」两块接住（见 utils/bench-blocks.js），这里只剩身份/性格。
  //   空态纪律：一段都没有就整行不渲染，绝不出现问号占位管新用户要东西。
  _identityStatus(pet, isDemo, persona) {
    const out = { identityLine: '' };
    // 「一句自我介绍」对试玩房也算（咪咪自己写了一句），所以在下面那条早退之前先算。
    Object.assign(out, this._introText(pet, isDemo, persona));
    if (isDemo || !pet || !pet.id) return out;   // 官方试玩房没有真实档案，不摆这行
    const sp = this._serverProfile;
    const parts = [];
    // 🔴 品种为空要回落到物种大类（2026-07-28 修）。服务端 api/pet/public.js buildIdentity 是
    //   `breed || species`，主人端以前只判 breed —— 同一只宠物，**朋友看到「猫 · 3 岁」，
    //   主人自己看到「3 岁」**，孤零零一个词还挂着箭头，看着像坏了。两端口径必须一致。
    //   「看图片就可以看出来了，这个信息」）。性别一并去掉，是为了让这一行和朋友那边**一字不差**：
    //   朋友端 visitor.js _whoLine 拼的就是「年龄 · 性格」。两页同一套版式是这一版的核心，
    //   身份行留一段两边不一样的，就会重新出现「我看到的和朋友看到的不一样」。
    //   ⚠️ 上面那条 2026-07-28 的「品种回落物种」注释因此作废（两端现在都不显示品种，仍然一致）。
    //   品种/性别本身没有丢：它们在「整理 TA 的资料」的档案里，需要时随时查得到。
    try {
      const age = hookUtil.ageText(pet.id, pet, sp);
      if (age) parts.push(age);
    } catch (e) {}
    out.identityLine = parts.join(' · ');
    // ≥2 段才配独占一行（与访客主页 identity.solo 同一口径）；只剩 1 段时并进性格行，
    //   不给一个孤词一整行 —— 拼串规则只存在这一处，wxml 不再自己拼第二遍。
    out.identitySolo = parts.length >= 2;
    // 小标签只摆前 3 个：舞台是一屏读完「TA 是谁」，不是标签仓库；多了会换行、把白卡顶下去。
    //   与朋友那边同一口径(visitor.js 也取前 3)，两页一字不差。
    //   2026-09-22：别的型自带的那组（性格换过、标签没跟上）按现在这一型显示——和朋友主页、性格页同一个判据（personas.freshTags）。
    out.stageTags = personas.freshTags(persona && persona.type, pet.tags).slice(0, 3);
    // 朋友视角那行的年龄＝朋友主页真拿到的那一份（_loadPublicAge 问公开接口拿的），不用上面本机算的；还没问到＝不显示
    const friendAge = (this._publicAgeFor === pet.id && this._publicAge) || '';
    out.stageSubLine = this._stageSubLine(friendAge, persona);
    return out;
  },
  // 舞台「一句自我介绍」（2026-08-08）—— 这一页唯一直接回答「这是一只什么样的狗」的地方。
  //   ① 主人自己写过的那句(declaration，主页上的「一句悄悄话」)→ 原样用，一个字不改；
  //   ② 灵魂小传(bio)填过 → 用它（也是主人自己的话，比机器拼的更像 TA）；
  //   ③ 都没写 → 用**真实字段**拼一句真话：性格标签 + 品种，例「超黏人又自来熟的柯基」。
  //      标签优先用主人自己填的 pet.tags，没有才用性格档案自带的那三个；两个词就够，多了不像话；
  //      连品种/物种都没有时收一个"小家伙"，不硬编造。⚠️ 拼出来的必须一行读得完（下游 nowrap 省略号兜底）。
  //   ④ 一样都没有 → 一句可以点的邀请。
  //   🔴 绝不出现「AI 猜的 / 暂无 / 待完善 / 敬请期待」：这行字朋友也会在主页上看到同源内容，
  //      自贬一句就等于当着朋友的面说"这产品没做完"。
  _introText(pet, isDemo, persona) {
    const p = pet || {};
    // 2026-09-22：别的型自带的那句（性格换过、那句话没跟上）按现在这一型的那句显示；主人自己写的一个字不动（personas.freshQuote）。
    //   stageQuote＝朋友视角预览那一行（朋友主页用同一个判据），和主人态这一行同源。
    const decl = personas.freshQuote(persona && persona.type, p.declaration);
    if (decl) return { introLine: decl, introInvite: false, stageQuote: decl };
    const bio = String(p.bio || '').trim();
    if (bio) return { introLine: bio, introInvite: false, stageQuote: '' };
    // ⚠️ species='other' 会被 _speciesLabel 翻成「其他」——「超黏人又自来熟的其他」不是人话，
    //    这一种当作没填，收到「小家伙」上。
    let kind = String(p.breed || '').trim() || this._speciesLabel(p.species || '');
    if (!kind || kind === '其他') kind = '小家伙';
    let tags = personas.freshTags(persona && persona.type, p.tags);
    if (!tags.length && persona && Array.isArray(persona.tags)) tags = persona.tags;
    tags = tags.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 2);
    if (tags.length >= 2) return { introLine: tags[0] + '又' + tags[1] + '的' + kind, introInvite: false, stageQuote: '' };
    if (tags.length === 1) return { introLine: tags[0] + '的' + kind, introInvite: false, stageQuote: '' };
    // 性格档案自带的一句话（如「走到哪嗨到哪，全世界都是 TA 的朋友。」）：句号去掉，跟上面几种一样是短句。
    const tagline = String((persona && persona.tagline) || '').replace(/[。．.]\s*$/, '').trim();
    if (tagline) return { introLine: tagline, introInvite: false, stageQuote: '' };
    // 试玩房不摆邀请语：那只猫不是他的，点了也只会被温柔挡回来。
    if (isDemo) return { introLine: '', introInvite: false, stageQuote: '' };
    return { introLine: '补一句，让朋友一眼认识 TA ›', introInvite: true, stageQuote: '' };
  },
  // 舞台第三行到底显示什么 —— 唯一的拼串处，wxml 只负责渲染这一个字符串。
  //   身份独占一行时（≥2 段）：第三行就是纯性格「ENFP · 社交小太阳」
  //   没有性格时：第三行就是身份本身，它同时是「TA 是谁」的入口
  //   ⚠️ persona 必须由调用方传进来：applyPet 里性格是**同一批 setData** 才写进去的，
  //      这时读 this.data.personaType 拿到的还是上一只宠物的性格（切换宠物时会串）。
  // 朋友视角态名字下面那一行＝朋友主页那一行，一字不差（「预览不许说谎」）：「3 岁 · ENFP · 社交小太阳」。
  //   朋友主页 visitor.js _whoLine 拼法＝[年龄, 性格串].join(' · ')，这里照同一个拼法。
  //   年龄只用公开接口真给出来的那一份（_loadPublicAge）：后台那笔要部署才公开，部署前朋友看不到，预览也不许提前显示（09-18 调度台核）。
  // 进朋友视角时问一次公开接口（朋友打开主页用的就是它）：给了「N 岁 / N 个月 / N 周」才显示，没给（后台还没部署 / 主人没填生日）就不显示。
  //   每只宠物问一次；问不到当没有，不影响别的。
  _loadPublicAge() {
    const pet = this.data.pet;
    if (!pet || !pet.id || this.data.isDemo || this._publicAgeFor === pet.id) return;
    this._publicAgeFor = pet.id;
    this._publicAge = '';
    api.getPublicPet(pet.id).then((r) => {
      const line = String((r && r.identity && r.identity.line) || '');
      const age = (line.match(/\d+\s*(?:岁|个月|周)/) || [''])[0]; // 和朋友主页 visitor.js _whoLine 同一个抠法
      const cur = this.data.pet;
      if (!age || !cur || cur.id !== pet.id) return;
      this._publicAge = age;
      this.setData({ stageSubLine: this._stageSubLine(age) });
    }).catch(() => {});
  },
  _stageSubLine(age, persona) {
    const src = persona || { type: this.data.personaType, name: this.data.personaName };
    const p = String(src.type || '').trim();
    const pn = String(src.name || '').trim();
    const personaTx = p ? (pn ? p + ' · ' + pn : p) : '';
    return [String(age || '').trim(), personaTx].filter(Boolean).join(' · ');
  },
  //   onSharePreview / onShareCare / onShareLost / onShareTransfer / onShareInvite。
  //   那个面板是纯重复入口——五件事各有归宿（见 pet.wxml 同批注释），这一页不再维护它们的状态副标。

  // 名字：舞台上点名字直接打字改（T-HOME 刀2，2026-07-29 起不再经「主页上的 TA」半屏中转，
  //   那个半屏已删——名字是半屏唯一没法并进主页画布的字段，改成舞台直达）。
  //   ⚠️ 独立写字页（本页零原生输入控件）。招牌动作/灵魂小传的新家见 onBlockEdit（走主页画布，
  onEditName() {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    if (this._familyReadOnly()) return;
    const pet = this.data.pet || {};
    this._openTextPage({
      text: pet.name || '', title: 'TA 叫什么', placeholder: '给 TA 起个名字', max: 16, multiline: false,
      onDone: (val) => {
        if (!val || val === String(pet.name || '').trim()) return; // 名字不许改成空
        // 「改好啦」等服务器收下了再说（petroom-8，2026-09-19）：以前先弹「改好啦」，
        //   名字被内容检查拦下时紧接着又弹「网络好点会自动补上」——两句互相打架，还都不是真话。
        this._persistPetFields({ name: val }).then((ok) => { if (ok) wx.showToast({ title: '改好啦', icon: 'success' }); });
      },
    });
  },
  // 点舞台第三行「一句自我介绍」→ 写字页改这一句（2026-08-08）。
  //   写的是 declaration —— 跟主页上那块「一句悄悄话」是同一个字段（不另起一份），
  //   在这儿改完，朋友翻主页看到的也跟着变，不会出现"两个地方两句话"。
  //   ⚠️ 本页零原生输入控件（iOS 18.4+ 会让整页点不动），打字一律在 pages/post-text 发生。
  onEditIntro() {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    if (this._familyReadOnly()) return;
    track('intro_tap', { petId: (this.data.pet && this.data.pet.id) || '', empty: !!this.data.introInvite });
    this._openFieldEdit('declaration', '一句自我介绍', '像 TA 自己在说话，如「见谁都要先打个招呼」', 30);
  },
  // onWhoSpecies/onWhoColor 已删（2026-07-29）：物种/毛色编辑搬去养宠数据档案表单
  // （pages/petdata 的 basic 表单，onEditorSpecies/onEditorSuggest），这里不再有第二份。

  // ──「TA 的样子」半屏（点舞台上那枚「AI 生成」角标打开）──────────────────────
  //   「重新画一版」是全 App 唯一的重画入口、而且**消耗出图额度**，编辑主页抽屉删掉后
  //   它必须有个找得到的家。⚠️ 不挂长按：长按在这一页已经是「进装修工作台」，
  //   两种长按两种结果；而且长按零可发现性，等于把这个付费入口删掉。
  onOpenLook() {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    if (this._familyReadOnly()) return;
    const cur = this.data.pet || {};
    let prev = this._readStash(cur.id || '');
    // petroom-6（2026-09-19）：存着的「上一版」就是现在这张 → 当没有，顺手删掉。
    //   不然「换回上一版」点下去样子没变，会动版却被清掉、名额也不退（老版本在换图成功前就记了上一版）。
    if (prev && imgId(prev) === imgId(cur.avatar)) {
      try { wx.removeStorageSync('mm_prev_avatar_' + cur.id); } catch (e) {}
      prev = '';
    }
    this.setData({ showLook: true, prevAvatar: prev });
    this._loadLookHistory();
    track('look_panel_open', { petId: (this.data.pet && this.data.pet.id) || '' });
  },
  closeLook() { this.setData({ showLook: false }); },
  // 拉这只宠物的历史形象。失败/只有一张就整块不显示——一行点了没用的死信息比没有更糟。
  _loadLookHistory() {
    const pet = this.data.pet || {};
    if (!pet.id || this.data.isDemo) { this.setData({ lookHistory: [], lookHistShow: false }); return; }
    api.getPetImageHistory(pet.id).then((r) => {
      const cur = pet.avatar || '';
      const list = ((r && r.images) || []).map((u) => ({ url: u, on: u === cur }));
      // 只有当前这一张时没得可换，不露面
      this.setData({ lookHistory: list, lookHistShow: list.length >= 2 });
    }).catch(() => this.setData({ lookHistory: [], lookHistShow: false }));
  },

  // 点某一版换回去。与 onLookRevert 同一条后端路（PATCH imageUrl），只是来源是历史列表。
  onPickHistory(e) {
    const url = e.currentTarget.dataset.url;
    const pet = this.data.pet || {};
    if (!url || !pet.id || url === pet.avatar) return;
    this.setData({ showLook: false });
    wx.showModal({
      title: '换成这一版', content: '会把 TA 的样子换成你选的这版。会动的效果要重新做一次。',
      confirmText: '换过去', cancelText: '先不了',
      success: (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '换回中…', mask: true });
        api.updatePet(pet.id, { imageUrl: url }).then((r) => {
          wx.hideLoading();
          if (r && r.error) { wx.showToast({ title: r.error, icon: 'none' }); return; }
          this._abandonGenVideo(pet.id); // M-LOOK-VIDEO：换了样子，旧样子那单会动版作废
          wx.showToast({ title: '换好啦', icon: 'success' });
          this.loadPet(false, pet.id);
        }).catch(() => { wx.hideLoading(); wx.showToast({ title: '没换成，网络可能不太稳', icon: 'none' }); });
      },
    });
  },

  // 把旧样子存本机（key 按宠物分，多宠互不干扰）。url 不给就用当前这张。
  //   petroom-6（2026-09-19）：只在【换图真成功之后】记——「用我自己的图」在上传成功那一刻用选图前的那张记；
  //   「重新画一版」要跳去别的页、结果回不到这里，pending=true 先记进「待定」槽，由 _settleAvatarStash 看服务器真换了才转正。
  _stashAvatar(petId, url, pending) {
    const cur = url || (this.data.pet && this.data.pet.avatar) || '';
    if (!petId || !cur || cur.indexOf('http') !== 0) return; // 本地兜底图不存
    try { wx.setStorageSync((pending ? 'mm_prev_avatar_pending_' : 'mm_prev_avatar_') + petId, cur); } catch (e) {}
  },
  _readStash(petId) {
    try { return (petId && wx.getStorageSync('mm_prev_avatar_' + petId)) || ''; } catch (e) { return ''; }
  },
  // 换回上一版。⚠️ 会动版补不回来：换形象时后端清了 idle_webp，换回来也不会自动恢复
  //   （要重新生成一次会动的，那是消耗额度的）——文案里必须说清，不然用户以为坏了。
  onLookRevert() {
    const pet = this.data.pet || {};
    const prev = this._readStash(pet.id);
    if (!pet.id || !prev) return;
    // petroom-6（2026-09-19）：再兜一次——「上一版」就是现在这张时不发请求：
    //   发了样子不变，后端却会把会动版清掉（换图就清），名额也不退。
    if (imgId(prev) === imgId(pet.avatar)) {
      try { wx.removeStorageSync('mm_prev_avatar_' + pet.id); } catch (e) {}
      this.setData({ prevAvatar: '' });
      wx.showToast({ title: '现在就是这一版', icon: 'none' });
      return;
    }
    this.setData({ showLook: false });
    wx.showModal({
      title: '换回上一版',
      content: '会把 TA 的样子换回上一版。会动的效果要重新做一次。',
      confirmText: '换回去', cancelText: '先不了',
      success: (m) => {
        if (!m.confirm) return;
        wx.showLoading({ title: '换回中…', mask: true });
        api.updatePet(pet.id, { imageUrl: prev }).then((r) => {
          wx.hideLoading();
          if (r && r.error) { wx.showToast({ title: r.error, icon: 'none' }); return; }
          try { wx.removeStorageSync('mm_prev_avatar_' + pet.id); } catch (e) {}
          this._abandonGenVideo(pet.id); // M-LOOK-VIDEO：换了样子，旧样子那单会动版作废
          this.setData({ prevAvatar: '' });
          wx.showToast({ title: '换回来了', icon: 'success' });
          this.loadPet(false, pet.id);
        }).catch(() => { wx.hideLoading(); wx.showToast({ title: '没换回来，网络可能不太稳', icon: 'none' }); });
      },
    });
  },

  onLookRegen() { this.setData({ showLook: false }); this.onRegenAvatar(); },

  //   主人自己 P 的、找人画的、我们单独发给他的一版，都从这里换上——不用另做后台。
  //   服务端（api/media/upload.js，assetType='generated_image'）一次做完三件事：
  //     ① 抠成透明 PNG（不抠的话舞台上是一块方的）② 自动更新 pets.image_url ③ 送内容安全
  //   ⚠️ 先弹确认：换形象会清掉会动版（后端既有逻辑），不说清用户会以为坏了。
  //   ⚠️ 示例宠物不给换（和「重新画一版」同一条线：那不是他的宠物）。
  onLookUseMine() {
    const pet = this.data.pet || {};
    if (!pet.id || this.data.isDemo) {
      wx.showToast({ title: '先做一张自己宝贝的主页吧', icon: 'none' });
      return;
    }
    this.setData({ showLook: false });
    wx.showModal({
      title: '用我自己的图',
      content: '会把 TA 的样子换成你选的这张。原来这版和会动的效果都会被替换掉。',
      confirmText: '去选图', cancelText: '先不了',
      success: (m) => { if (m.confirm) this._pickOwnAvatar(pet.id); },
    });
  },

  _pickOwnAvatar(petId) {
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'],
      success: (res) => {
        const f = (res.tempFiles && res.tempFiles[0]) || null;
        if (!f || !f.tempFilePath) return;
        // 选图前那张先捏在手里，换上了才记成「上一版」（petroom-6，2026-09-19；以前上传前就记，没换成也多出一个「换回上一版」）
        const cur0 = this.data.pet || {};
        const before = cur0.id === petId ? (cur0.avatar || '') : '';
        wx.showLoading({ title: '正在换上…', mask: true });
        // 与 uploadHomeBg 同一条路：读成 base64 data url 再传（本项目统一走 /api/media/upload 的 dataUrl）
        // 🔴 必须过压缩闸（2026-08-11 修复自己造的复发）：手机照片 base64 普遍 200KB–1.1MB，
        //   而云通道阈值约 90–100KB，原图直传必挂 -606001，且报错文案不提大小——
        //   用户看到的就是「点好几次才成功」。这与 2026-08-07 体检 P1-9 给商家录入台修的是同一个 bug，
        //   08-10 我写这条新路时照抄了「读文件→传 dataUrl」的形状，把闸门漏掉了
        //   （当时注释还写着「与 uploadHomeBg 同一条路」——那句是错的，uploadHomeBg 走 _shrinkForUpload）。
        // ⚠️ 但不能无脑压：压缩输出 JPEG 会毁掉透明通道，而这条路的一个真实用法就是
        //   「我们单独发给用户的那一版透明 PNG」——压成 JPEG 后服务端 already_transparent 快捷路径
        //   不再命中，会被当成实拍照重抠一遍。所以先量大小：够小就原样发（保住 alpha），超了才压。
        const fs = wx.getFileSystemManager();
        fs.readFile({
          filePath: f.tempFilePath, encoding: 'base64',
          success: (r) => {
            const raw = 'data:image/jpeg;base64,' + r.data;
            const small = (r.data || '').length <= imgUpload.MAX_B64;
            const prep = small
              ? Promise.resolve({ dataUrl: raw, kb: Math.round((r.data || '').length / 1024), path: 'raw-small' })
              : this._shrinkForUpload(f.tempFilePath);
            prep.then((c) => api.uploadPetAvatar(petId, c.dataUrl)
                .catch((e) => { try { if (e && e._kb == null) { e._kb = c.kb; e._path = c.path; } } catch (_) {} throw e; }))
              .then((resp) => {
                if (!resp || resp.error) { wx.hideLoading(); wx.showToast({ title: resp && resp.error || '没换上，再试一次', icon: 'none' }); return; }
                const newUrl = String(resp.key || resp.url || '');
                if (before && imgId(before) !== imgId(newUrl)) this._stashAvatar(petId, before);
                // M-LOOK-VIDEO（2026-09-19）：这条上传路（线上后端）只换了 image_url、没清会动版——
                //   舞台上还是原来那只在动、朋友看到的也是旧的，确认框里却说「会动的效果都会被替换掉」。
                //   后端修好要等部署；前端先止血：再走一次「换图」接口（公开图的 key/url 就是库里那一个地址），
                //   那条路会把旧的会动版清掉（次数不重置）。旧样子那单还在做的会动版也一并作废。
                const cur = this.data.pet || {};
                const hadAnim = cur.id === petId && !!(cur.idleAnim || cur.idleWebp || cur.idleGif);
                this._abandonGenVideo(petId);
                const finish = (animLeft) => {
                  wx.hideLoading();
                  if (animLeft) wx.showToast({ title: '样子换好了，会动的还是旧的，稍后再换一次', icon: 'none', duration: 2600 });
                  else wx.showToast({ title: '换好啦', icon: 'success' });
                  this.loadPet(false, petId);
                };
                if (!/^https?:/i.test(newUrl)) { finish(false); return; }
                api.updatePet(petId, { imageUrl: newUrl }).then(() => {
                  // 秒开缓存也换掉：不然 loadPet 先秒显出来的还是旧那只在动
                  try {
                    const lp = store.getMyPet();
                    if (lp && lp.id === petId) store.setMyPet(Object.assign({}, lp, { avatar: newUrl, idleAnim: '', idleAnimGif: '', idleWebp: '', idleGif: '', poster: '' }));
                  } catch (e) {}
                  finish(false);
                }).catch(() => finish(hadAnim));
              })
              .catch((err) => {
                wx.hideLoading();
                // 复用换背景那套失败分类：别把「图太大」「服务还在启动」都说成「网络不太稳」——
                //   那 4 类里至少 3 类重试一万次也不会好，用户会一直点。
                // ⚠️ _uploadErrInfo 返回的是 { kind, transient, sig }，**没有 msg 字段**——
                //   上一版我写成 info.msg，永远 undefined、永远落回那句笼统话，等于分类白做了。
                const info = (this._uploadErrInfo && this._uploadErrInfo(err)) || {};
                // ⚠️ 键必须对齐 _uploadErrInfo 真实产出的 kind（:2026-2032）：
                //   toobig / notfound / server / auth / read / network / unknown。
                //   超时【归在 network 里】，没有单独的 timeout kind——写了也永远不命中。
                const MSG = {
                  toobig: '这张图有点大，换张小一点的再试试',
                  read: '这张图没读出来，换一张相册里的照片试试',
                  notfound: '主页信息有点旧，下拉刷新一下再试',
                  auth: '登录状态过期了，退出重进一次就好',
                  server: '服务这会儿没响应，过一小会儿再试',
                  // 这条路服务端要同步抠图、冷启动可能很久，超时也落在这里——
                  //   所以不能只说「网络不稳」，要告诉他图可能真的换好了。
                  network: '等太久了。图可能还在路上，过一会儿回来看看',
                };
                wx.showToast({ title: MSG[info.kind] || '这张图没换上，稍后再试一次', icon: 'none' });
              });
          },
          fail: () => { wx.hideLoading(); wx.showToast({ title: '这张图没读出来，换一张试试', icon: 'none' }); },
        });
      },
    });
  },
  // 「让 TA 动起来」＝生成会动版。原来这条路只在「教新把戏」占位面板里（goGenVideo），
  //   那张面板 2026-08-08 撤掉时必须把它接住，否则还没会动的宠物就永远动不起来了。
  onLookGenVideo() { this.setData({ showLook: false }); this.onGenVideo(); },
  // 头像管理面板「TA 的健康」行右侧到期暖胶囊文案：疫苗/驱虫快到期时给一句极短提醒，无到期时空串（行内不显胶囊）。
  //   复用 _petdataSub 同源的 hookUtil.soonestDue，口径一致；这里给的是胶囊短句（比行副文案更短）。
  _petdataDue(petId) {
    let due = null;
    try { due = hookUtil.soonestDue(petId, this._serverProfile); } catch (e) {}
    if (!due) return '';
    if (due.days < 0) return due.tag + '已过期';
    if (due.days === 0) return due.tag + '今天到期';
    return due.tag + '还有 ' + due.days + ' 天';
  },
  // 唯一气泡里「TA 自己念出来的 AI 提醒」：仅当有真提醒(疫苗到期/近记录/缺档案，即 _aiHook.key !== 'default')时返回那句第一人称台词，
  //   否则空串 → 让气泡回到 TA 的互动/待机自言自语(data.bubble)。保证屏上只有一个气泡、疫苗提醒仍会冒出来。
  _reminderSay() {
    const h = this._aiHook;
    if (!h || !h.bubble || h.key === 'default') return '';
    // 「接下来」工作台块恒显示、已经用文字说过到期提醒（两者同一个 soonestDue，必然同步）→
    //   气泡不重复报同一件事，同一屏只报一次警（2026-07-29 T-HOME 刀1）。
    if (h.key === 'due') return '';
    return h.bubble;
  },
  // 本地有没有私密动态：决定「我的记录」入口显示（只写过私密动态也该有入口进 pet-daily）
  _hasLocalLogs(petId) {
    try { return !!(petId && (store.getLogs(petId) || []).length); } catch (e) { return false; }
  },
  // 「我的记录」收起行 → 完整时间线页（自己管理：私密+公开都在这看/删；点进单条同样是朋友圈式详情）
  onOpenDaily() {
    const pet = this.data.pet || {};
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    if (!pet.id) { this.onAddPhoto(); return; }
    // 一条动态都没有时，「记第一条」要真的能记 —— 直接去写，别把人送进一个空列表再让他自己找发布入口。
    if (!(this.data.dailyPosts || []).length && !this.data.hasLogs) {
      track('pet_daily_first_compose', { petId: pet.id });
      wx.navigateTo({ url: '/pkg-social/post-new/post-new?petId=' + encodeURIComponent(pet.id) });
      return;
    }
    track('pet_daily_all_enter', { petId: pet.id });
    wx.navigateTo({ url: '/pages/pet-daily/pet-daily?petId=' + encodeURIComponent(pet.id) + '&name=' + encodeURIComponent(pet.name || '') + '&mine=1' });
  },
  // §7.4 人格显示优先级：测试结果(quiz) > AI 初判(pet.persona) > 按名字 hash 兜底。
  // 官方试玩房(isDemo)不读用户的 quiz 结果（用官方自己的定制人格）。返回补全后的完整 persona。
  //   🔴 必须按 petId 读（2026-07-26 修）：以前读的是不带宠物的全局键 mm_persona，
  //      多宠家庭给第二只测出来的性格会直接顶掉第一只主页上显示的性格——A 的房间显示 B 的结果。
  //      现在只认这一只自己的那份；老用户存量的全局键仅在「它就是这一只的」时才认（quiz 写镜像时带了 petId），
  //      认不出归属就宁可不用，回落 AI 判断，绝不张冠李戴。
  // 这台设备上是不是只有一只。⚠️ 拿不到列表时**返回 true**：老用户绝大多数只有一只，
  //   这时保持原来的行为（老的全局测试结果照常显示）；只有在确知 ≥2 只时才收紧。
  _onlyOnePet() { return !(this._petCount > 1); },
  resolveDisplayPersona(pet, isDemo) {
    let raw = null;
    if (!isDemo) {
      try {
        const pid = pet && pet.id;
        let q = pid ? wx.getStorageSync('mm_persona_' + pid) : null;
        if (!q || !q.type) {
          const legacy = wx.getStorageSync('mm_persona');
          // 老全局键：带 petId 且正是这一只 → 用；带了别人的 → 不用；两边都没 petId(更老的数据)
          // 且这台设备上只有这一只 → 才当作它的。
          if (legacy && legacy.type) {
            if (legacy.petId) q = (legacy.petId === pid) ? legacy : null;
            else if (!pid || this._onlyOnePet()) q = legacy;
          }
        }
        if (q && q.type) raw = Object.assign({}, q, { source: 'quiz' });
      } catch (e) {}
    }
    if (!raw && pet.persona) raw = Object.assign({}, pet.persona);
    const seed = pet.id || pet.name;
    return resolvePersona(raw ? Object.assign({ seed: seed }, raw) : { seed: seed, source: 'ai_guess' });
  },

  // §7.4 顶部「性格」卡 → 性格报告页（人格身份证；报告页内含「测一测/重新测」）。
  //   把当前已解析好的人格代号 + 是否 AI 初判带过去，报告页直接显示、与房里一致。官方试玩房只给轻提示。
  onOpenPersona() {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    track('persona_report_enter', { from: 'pet_room', guess: this.data.personaIsGuess });
    const d = this.data;
    // 🔁 排 bug 5-16（2026-10-13）：家人版首页点进来，看的是这一只（访客态：名字 / 头像 / 号都带上），
    //   以前没带 viewer=1，性格页按 store 里「我的那只」显示——家人看到的是自己宠物的头像、名字和「重新测一测」。
    if (d.familyView) {
      const pet = d.pet || {};
      const av = /^https?:/i.test(pet.avatar || '') ? pet.avatar : '';
      wx.navigateTo({ url: '/pages/persona/persona?pt=' + encodeURIComponent(d.personaType) + '&viewer=1&name=' + encodeURIComponent(pet.name || '') + '&pid=' + encodeURIComponent(pet.id || '') + (av ? '&av=' + encodeURIComponent(av) : '') });
      return;
    }
    wx.navigateTo({ url: '/pages/persona/persona?pt=' + encodeURIComponent(d.personaType) + '&guess=' + (d.personaIsGuess ? 1 : 0) });
  },
  // ⑦ 顶部「心情」卡 → 轻量「今日心情」轻选：弹一排心情词，选了换主页气泡/氛围。
  //   去数值化红线：只覆盖「今天 TA 是什么心情」一个词，不存历史/不连续天数/不打卡/不曲线/不积分。
  onMoodTap() {
    // 家人版首页：心情是主人选的，家人看一眼就好（排 bug 5-14）
    if (this.data.isDemo || this.data.familyView) { wx.showToast({ title: 'TA 今天心情：' + (this.data.moodWord || '开朗'), icon: 'none' }); return; }
    this.setData({ showMoodPick: true });
  },
  closeMoodPick() { this.setData({ showMoodPick: false }); },
  onPickMood(e) {
    const i = +e.currentTarget.dataset.i;
    const c = MOOD_CHOICES[i];
    if (!c) { this.setData({ showMoodPick: false }); return; }
    // 只覆盖「当下心情」一个值 + 配套气泡；不写任何历史/计数。
    this.setData({ showMoodPick: false, moodWord: c.word, bubble: c.bubble, bubbleTick: this.data.bubbleTick ? 0 : 1, 'pet.mood': c.mood, 'pet.moodEmoji': c.emoji });
    // 装修面板开着时，那排 chips 的高亮跟着挪（面板选完不关，用户可以接着改别的）
    if (this.data.showScene) this.setData({ moodPick: MOOD_CHOICES.map((x) => Object.assign({}, x, { on: x.mood === c.mood })) });
    this._rebuildBlocks(); // 心情块跟随今日心情实时刷新
    this._resetIdle();
    // 落库：本地 + 后端（单值覆盖，换设备/访客主页也跟着是这个心情）。官方试玩不存。
    const pet = this.data.pet || {};
    const mp = store.getMyPet();
    if (mp) { mp.mood = c.mood; mp.moodEmoji = c.emoji; mp._editedAt = Date.now(); store.setMyPet(mp); }
    this._updatePet(pet.id, { mood: c.mood, moodEmoji: c.emoji }, { key: 'mood', userInitiated: true });
    wx.showToast({ title: '今天 ' + c.word, icon: 'none' }); // 零 emoji：toast 只留文字（c.emoji 仍写 moodEmoji 走后端契约）
  },

  // 互动（摸摸/玩耍/呼唤）：三个按钮各自不同的反馈。
  //  ① 立刻换对应气泡台词 + 宠物轻轻一弹（模拟器即可见，不依赖视频切片）；
  //  ② 官方咪咪：切到对应互动动画切片(蹭/蹦/歪头)，约 3 秒后自动回 idle 无缝循环
  //     （切片需后端部署到 /media 后才显示；没就绪时 onIdleAnimError 自动回退 idle，不空白）。
  onAct(e) {
    const a = (e.currentTarget.dataset.act) || 'feed';
    if (a === 'skill') { this._onSkillAct(e.currentTarget.dataset.name); return; } // 主人挑的本领（见 _onSkillAct）
    if (a === 'learning') { // E7 E③ 正在学的那几颗：说清大概多久（2026-10-19），本机记了开始时间就说已经学了几分钟
      lightTap();
      const t = this._skillTaskOf(this.data.pet && this.data.pet.id);
      const mins = t && t.at ? Math.floor((Date.now() - Number(t.at)) / 60000) : -1;
      wx.showToast({ title: mins >= 1 ? ('已经学了 ' + mins + ' 分钟，一般 ' + SKILL_MAKE_MINUTES + ' 分钟左右') : ('还在学呢，一般 ' + SKILL_MAKE_MINUTES + ' 分钟左右，学会了叫你'), icon: 'none' });
      return;
    }
    lightTap(); // 摸摸/玩耍/呼唤的瞬间轻震一下，给「真的摸到 TA」的手感（失败静默）
    // 会不会切到专属动作切片（官方咪咪 + 切片就绪）
    const willPlayClip = USE_ACTION_CLIPS && this.data.isDemo && CAT_ANIM[a] && this.data.pet && this.data.pet.idleAnim;
    // ① 即时反馈：换气泡台词 + 升起小图标。
    //    ⚠️ 连贯数字分身红线[[pet-anim-continuous-digital-twin]]：要播专属动作时【不叠加放大回弹 .react】——
    //    那个缩放会有「播放视频切片」的割裂感；动作切片本身就是反馈，宠物本体保持连贯。
    //    只有【没有专属切片】的宠物(用户自有宠物只有 idle)才用 .react 轻弹兜底反馈。
    // 台词从该动作的池子里随机取一句（不连续重复），并「噗」地弹入（bubbleTick 交替→重放动画）。
    const line = this._pickSay(ACT_REACTS[a] || ACT_REACTS.feed, a);
    // 撒娇(feed)/蹦跳(play)各配专属兜底动画(react-nuzzle 轻蹭 / react-bounce 双跳)，不再共用同一段弹跳；
    //   其他动作仍走默认 .react。只影响无专属切片的宠物，isDemo 的动作切片逻辑(willPlayClip)不动。
    const reactKind = a === 'feed' ? 'nuzzle' : (a === 'play' ? 'bounce' : '');
    // 首页 F3：点 TA（feed）＝换下一句——还有没说的家里真事就说那件（_nextFact 自己换气泡），没有了才说撒娇那句。
    const toldFact = a === 'feed' && !this.data.isDemo && !(this.data.friendView && !this.data.familyView) && this._nextFact();
    const sayPatch = toldFact ? {} : { bubble: line, bubbleTick: this.data.bubbleTick ? 0 : 1 };
    this.setData(Object.assign(sayPatch, { idleStir: false, reacting: willPlayClip ? false : true, reactKind: willPlayClip ? '' : reactKind }));
    if (!willPlayClip) {
      clearTimeout(this._reactTimer);
      this._reactTimer = setTimeout(() => this.setData({ reacting: false }), reactKind === 'bounce' ? 780 : 640);
    }
    this._emitParticles(a);
    this._resetIdle(); // 用户有操作 → 重置 14s 待机计时
    track('pet_interact', { act: a, demo: this.data.isDemo });
    // ② 官方咪咪切互动动画切片（同源同构图、boomerang 头尾帧无缝）。
    //    ⚠️ 切回 idle 的时机 = 让动作【播满一整个来回(rest→动作→rest)】再切，这样是「动完回到原位」才接回待机、不在半路截断
    if (willPlayClip) this._playClip(CAT_ANIM[a], clipPlayer.DEFAULT_MS, a);
  },
  // ──「教 TA 新把戏」半屏（舞台右排第三颗打开·2026-08-09 重建）─────────────────
  //   顶部那张卡三态一次算清，别让 wxml 去判：
  //     可点   ＝ 还没会动 + 有形象图 + 名额没用完（canGenVideo 在 applyPet 里已按后端权威值算好）
  //     已学会 ＝ 这只已经有会动版
  //     其余   ＝ 给一句说得通的话（示例宠 / 名额用完 / 形象还没生成），不摆灰按钮也不说「暂未开放」
  onTeachTrick() {
    const pet = this.data.pet || {};
    const sig = pet.signatureMove || '';
    const taken = WISH_TRICKS.map((t) => t.name);
    const picked = readWish(pet.id); // 上次选过"先练哪个"→ 打开就还在（见 WISH_STORE_KEY 抬头）
    // 招牌动作用主人填的那句个性化；与现有 chip 撞名则保持原名，避免面板里出现两颗一样的
    const teachWish = WISH_TRICKS.map((t) => {
      const on = picked.indexOf(t.slot) >= 0;
      return (t.slot === 'signature' && sig && taken.indexOf(sig) < 0) ? { ...t, name: sig, on } : { ...t, on };
    });
    const done = !!pet.idleAnim;
    const canMove = !!this.data.canGenVideo && !done;
    let sub = '';
    if (!canMove && !done) {
      // ⚠️ 这三句都进 .teach-s（单行 nowrap，可用约 20 字）——写长了会被裁成「…」
      if (this.data.isDemo) sub = '做一张你自己的宠物，就能教 TA 了';
      // ⚠️ 别写「下一期/下一轮」——会动名额是这只宠物一辈子的量（lib/quota.js），没有按期刷新这回事。
      //   真实出路＝体验码提档（free 1 次 → default 2 次）；单行放不下完整路径（完整路径在点了之后的报错卡里），只点到「体验码」。
      else if ((pet.videoGenCount || 0) >= (this.data.videoLimit || VIDEO_LIMIT_FALLBACK)) sub = '名额用完了，填体验码可以再来';
      else sub = '先把 TA 的形象生成好，就能教这个了';
    }
    this.setData(Object.assign({
      teachWish, teachWishTip: picked.length ? WISH_TIP_DONE : WISH_TIP_IDLE, // 选过的：打开就说"记下了"，别又催一遍
      teachCanMove: canMove, teachMoveDone: done, teachMoveSub: sub, showTeach: true,
      teachTopGrp: done ? '已经学会' : (canMove ? '现在就能教' : '第一个把戏'),
    }, this.data.skillMode ? this._skillSheetState() : {})); // 狗 / 猫：下面那组换成「TA 会什么」本领清单
    // 提前叫醒加工厂：那台服务平时缩到 0，叫醒要 30~45s，而用户读完这一屏往往就十几秒。
    //   在这里先打一枪，等他真按下「让 TA 动起来」时它多半已经站起来了（不扣名额、不花钱、失败静默）。
    if (canMove) api.warmPetVideo();
    track('teach_trick_open', { demo: this.data.isDemo, canMove });
  },
  // 点一颗「TA 还在学」的把戏＝告诉 TA 先练这个：**立刻落本地**（下次打开还在，见 WISH_STORE_KEY），
  //   同时上报一条 trick_wish（/api/events 早已部署，零后端）供 Phase 2 排优先级。
  //   再点一下＝取消（本地同步去掉；埋点不报取消，票只统计"想要过"）。可以选多个：这是一张愿望单。
  onWishTrick(e) {
    const slot = e.currentTarget.dataset.slot;
    const teachWish = (this.data.teachWish || []).map((t) => (t.slot === slot ? { ...t, on: !t.on } : t));
    const hit = teachWish.filter((t) => t.slot === slot)[0];
    const on = !!(hit && hit.on);
    this.setData({ teachWish, teachWishTip: on ? WISH_TIP_DONE : WISH_TIP_IDLE });
    // ⚠️ 存盘要在 return 之前：取消也是一次改动，不写回去的话"取消"关掉面板又会自己回来
    writeWish((this.data.pet && this.data.pet.id) || '', teachWish.filter((t) => t.on).map((t) => t.slot));
    if (!on) return;
    // 除了 chip 变色 + 下面那行提示，再给一句 toast：底下那行小字容易被没注意到
    wx.showToast({ title: 'TA 会先练「' + hit.name + '」', icon: 'none' });
    try { wx.vibrateShort({ type: 'light' }); } catch (e2) {}
    track('trick_wish', { slot, name: hit.name, petId: (this.data.pet && this.data.pet.id) || '' });
  },
  closeTeach() { this.setData({ showTeach: false }); },
  // 「让 TA 动起来」从这张面板进（与「TA 的样子」半屏的 onLookGenVideo 同一条路，两个门都通到 onGenVideo）
  goGenVideo() { this.setData({ showTeach: false }); this.onGenVideo(); },

  //   ② 挑了就把右排写死的「撒娇 / 蹦跳」换成 TA 真会的（没挑先保留，主页不空着）；
  //   ③ 同一份（pets.profile.skills）照护卡舞台右边、朋友主页名字下面都显示。清单 / 图标在 utils/pet-skills.js。
  //   示例宠、其他物种照旧：撒娇 / 蹦跳 / 教把戏 +「TA 还在学」。
  //   右排最多 3 颗（高度预算见 pet.wxss .hc-rail 抬头）：挑满 3 样时「改本领」退成三颗下面的一颗小胶囊。
  _skillRailState(pet, isDemo) {
    const skillMode = !isDemo && !!(pet && pet.id) && petSkills.supportsSkills(pet.species);
    const picked = skillMode ? petSkills.normalizeSkills(pet.skills) : [];
    const out = {
      skillMode,
      tricks: picked.length ? picked.map((s, i) => ({ slot: 'skill' + i, act: 'skill', name: s.label, icon: s.icon })) : BASIC_TRICKS,
      skillsFull: picked.length >= petSkills.MAX_SKILLS,
      teachLabel: skillMode ? '加本领' : '教把戏',
      // 预览态照朋友主页摆：朋友那边只看后台存的有没有（不看物种），所以这里也只看有没有；示例宠朋友那边本来就没有。
      peekSkills: isDemo ? [] : petSkills.normalizeSkills(pet && pet.skills),
      skillLearning: false,
      skillMakeOn: false,
      skillBuyOn: false,
      skillStuck: false,
    };
    if (!skillMode) return out;
    // ── 把本领做成动作（E7 E①–E④ · 2026-10-11）──
    //   E③ 在学：右排换成正在学的那几样，字换成「学着呢」、外圈一道淡紫的圈转着（不摆「加本领」）。
    //   E④ 学好了：新学会的那几颗右上角一颗淡紫小点，点过一次就消失（本机记，mm_skill_new_<petId>）。
    //   E① 还没做：本领那列上面多一颗「做成动作」小胶囊——绑了牌、有呼吸、还有免费段数、还有能做而没做的才出现。
    const sg = pet.skillGen || null;
    const learning = this._learningFor(pet);
    if (learning.length) {
      out.tricks = learning.map((label, i) => ({ slot: 'learn' + i, act: 'learning', name: '学着呢', icon: petSkills.iconOf(label), learning: true, label }));
      out.skillsFull = true;
      out.skillLearning = true;
      out.skillStuck = this._skillStuckFor(pet);
      return out;
    }
    const fresh = this._newSkills(pet.id);
    if (fresh.length) out.tricks = out.tricks.map((t) => (t.act === 'skill' && fresh.indexOf(t.name) >= 0 ? Object.assign({}, t, { isNew: true }) : t));
    const made = Object.keys(pet.skillClips || {});
    const todo = (sg && Array.isArray(sg.animatable)) ? sg.animatable.filter((l) => made.indexOf(l) < 0) : [];
    // 🔴 2026-10-12 补「绑了牌」这一条（animUnlocked）：以前只看 skillGen，而后台给管理员的每一只都有 skillGen（额度无限、
    //   不看牌）→ 管理员没绑牌的宠物也亮这颗，点了真花钱出片，做出来又被读出闸（lib/pets.js 绑牌才下发）滤掉＝花钱看不到
    out.skillMakeOn = !!(pet.animUnlocked && sg && !sg.pending && !sg.needIdle && Number(sg.left) > 0 && todo.length && pet.idleAnim);
    // 首页 F2 / 买牌时机①：没绑牌的猫狗照样摆这一颗，点开是「挂上身份牌，TA 就会动」。总闸开着（谁都做不了）就不摆——送不出去。
    out.skillBuyOn = !pet.animUnlocked && !this._videoGenKill;
    return out;
  },
  // 正在学哪几样：后台 /api/me 给的（skillGen.learning）为准；刚点了「开始做」、/api/me 还没刷新时用本机记下的那份。
  _learningFor(pet) {
    if (!pet || !pet.id) return [];
    const sg = pet.skillGen || null;
    if (sg && sg.pending && Array.isArray(sg.learning) && sg.learning.length) return sg.learning.slice(0, 3);
    // 后台说已经没在学了（做完 / 退了）：本机那份作废，别让右排一直「学着呢」。
    //   还写着没在学——拿它删了本机记录，服务器那份回来说在学，_skillStuckFor 找不到开始时间就判成卡住。缓存那一遍不删、也不信它，看本机记录。
    if (sg && !sg.pending && !pet._fromCache) { try { wx.removeStorageSync('mm_skill_task_' + pet.id); } catch (e) {} return []; }
    const t = this._skillTaskOf(pet.id);
    return (t && Array.isArray(t.skills) && Date.now() - (t.at || 0) < 2 * 3600 * 1000) ? t.skills.slice(0, 3) : [];
  },
  _skillTaskOf(petId) { try { return wx.getStorageSync('mm_skill_task_' + petId) || null; } catch (e) { return null; } },
  // 改本机缓存那份宠物的 skillGen（只改这一只、只在它本来就是这一只时；缓存里没有 skillGen 就不凭空造）
  _cacheSkillGen(petId, patch) {
    try {
      const mp = store.getMyPet();
      if (mp && mp.id === petId && mp.skillGen) store.setMyPet(Object.assign({}, mp, { skillGen: Object.assign({}, mp.skillGen, patch) }));
    } catch (e) {}
  },
  //   本机记着「点开始做」那一刻（mm_skill_task_<petId>.at），超过 30 分钟、或本机根本没记（换过手机 / 清过缓存）就摆「重新试一次」。
  //   点它＝再问后台一次（onSkillRetry）：后台会清掉陈旧占位 / 接着等还在跑的 / 结掉丢了的，随后正常往下走——没有副作用。
  //   只在「学着呢」时才会用到，30 分钟是 worker 整单上限（60 分钟）的一半：真在正常出片的单不会被打扰太久。
  _skillStuckFor(pet) {
    if (!pet || !pet.id) return false;
    const t = this._skillTaskOf(pet.id);
    const at = t ? Number(t.at) : 0;
    return !at || Date.now() - at > 30 * 60 * 1000;
  },
  _newSkills(petId) { try { const v = wx.getStorageSync('mm_skill_new_' + petId); return Array.isArray(v) ? v : []; } catch (e) { return []; } },
  // 点一颗本领：
  //   · 这只有这个本领的现成切片（pet.skillClips）→ **TA 真的做那个动作**，做完无缝回到待机；
  //   · 没有 → 退回老样子：蹦一下 + 头顶气泡说「我会握手哦」+ 冒几颗小星星（和照护卡、朋友主页一致）。
  //   2026-09-27 之前这里只有后一种，注释写着「不是真的握手动画（逐项做视频要花出片的钱）」——
  //   现在 72 号那四段已经做出来了（待机/握手/击掌/转圈，同源、同尺寸位置、接缝是同一张图），
  //   所以这条路打开了。切片从哪来见 lib/pet-clips.js。
  //   ⚠️ 播切片时【不叠加放大回弹 .react】：那个缩放会有「在放一段视频」的割裂感，
  //      动作切片本身就是反馈（连贯数字分身红线，和 onAct 里 willPlayClip 同一条规矩）。
  _skillClipFor(label) {
    const pet = this.data.pet || {};
    const c = pet.skillClips && pet.skillClips[label];
    if (!c) return '';
    return pickAnim(c.webp, c.gif) || '';
  },
  _onSkillAct(label, peek) {
    if (!label) return;
    lightTap();
    // E7 E④：新学会的那颗点过一次，右上角的淡紫小点就收起来（本机记）。
    if (!peek) this._clearNewSkill(label);
    const clip = this._skillClipFor(label);
    this.setData({
      bubble: petSkills.skillLine(label), bubbleTick: this.data.bubbleTick ? 0 : 1, idleStir: false,
      reacting: clip ? false : true, reactKind: clip ? '' : 'bounce',
    });
    if (!clip) {
      clearTimeout(this._reactTimer);
      this._reactTimer = setTimeout(() => this.setData({ reacting: false }), 780);
    }
    this._emitParticles('play');
    this._resetIdle();
    if (!peek) track('pet_interact', { act: 'skill', skill: label, demo: this.data.isDemo, clip: clip ? 1 : 0 });
    if (!clip) return;
    // 放这一段；切片是 boomerang 出来的（末帧=首帧），放满它自己的长度时画面正好在起始姿态，收起片子层露出呼吸，无缝。
    const c = (this.data.pet && this.data.pet.skillClips && this.data.pet.skillClips[label]) || null;
    this._playClip(clip, clipPlayer.clipMs(c), 'skill');
  },
  //   以前是把呼吸那张图的地址直接换成动作片、从点下去就数 10 秒：片子还没下完就在数（起身还没做完就被切回），
  //   换回呼吸时那张图又要重新挂一次。现在：
  //   · 呼吸那层一直在、地址不换；动作片挂在它上面一层（clipSrc），**加载好（bindload）才露出来**、同时把呼吸藏住（不然透明处两只叠着）；
  //   · 从露出来那一刻起，按这一段自己的长度计时（后台记了 ms 就用，老片子 10 秒），到点收起片子层、呼吸露出来；
  //   · 同一个网址第二次起换本机新文件（utils/clip-player.js：iPhone 同网址动图共用播放进度，新文件才从第 0 帧放）；
  //   · 等加载等太久：3 秒问一下这张图（getImageInfo，下完才回），好了就露；12 秒还没好就不放了，呼吸一直在，不会空。
  //   ⚠️ 放片子时不叠放大回弹 .react（连贯数字分身红线），片子层露出来 / 收起那一下不淡入淡出（clipFx），淡入会有一瞬两只叠着。
  _playClip(url, ms, busy) {
    if (!url || this._dead) return;
    const played = this._clipPlayed || (this._clipPlayed = {});
    let src = '';
    if (played[url]) src = clipPlayer.freshCopy(url); else clipPlayer.prefetch(url);
    played[url] = 1;
    this._clipBusy = busy;
    this._clipUrl = url;
    this._clipMs = ms || clipPlayer.DEFAULT_MS;
    this._clipWant = src || url;
    clearTimeout(this._clipTimer); clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk); clearTimeout(this._clipFxT);
    // 先拿掉再挂：同一个地址连点时片子层还挂着同一个 src，不拿掉就不会再 bindload
    this.setData({ clipSrc: '', clipOn: false, clipFx: true }, () => {
      if (this._dead || this._clipWant !== (src || url)) return;
      this.setData({ clipSrc: this._clipWant });
      this._armClipWait(this._clipWant);
    });
  },
  _armClipWait(want) {
    this._clipLoadAsk = setTimeout(() => {
      if (this._dead || this.data.clipOn || this.data.clipSrc !== want || typeof wx.getImageInfo !== 'function') return;
      wx.getImageInfo({ src: want, success: () => this._clipStarted(want), fail() {} });
    }, 3000);
    this._clipLoadCap = setTimeout(() => { if (!this.data.clipOn && this.data.clipSrc === want) this._endClip(); }, 12000);
  },
  onClipLoad() { this._clipStarted(this.data.clipSrc); },
  _clipStarted(src) {
    if (this._dead || !src || src !== this.data.clipSrc || this.data.clipOn) return;
    clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk);
    this.setData({ clipOn: true });
    clearTimeout(this._clipTimer);
    this._clipTimer = setTimeout(() => this._endClip(), this._clipMs || clipPlayer.DEFAULT_MS);
  },
  // 片子没加载出来：本机那份不行 → 这台手机以后不再用本机文件、这次改用网址再放一次；网址也不行 → 不放了，呼吸一直在
  onClipError() {
    const src = this.data.clipSrc;
    if (!src) return;
    if (clipPlayer.isLocal(src) && this._clipUrl) {
      clipPlayer.markBad();
      this._clipWant = this._clipUrl;
      clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk);
      this.setData({ clipSrc: this._clipUrl, clipOn: false });
      this._armClipWait(this._clipUrl);
      return;
    }
    this._endClip();
  },
  _endClip() {
    clearTimeout(this._clipTimer); clearTimeout(this._clipLoadCap); clearTimeout(this._clipLoadAsk);
    this._clipBusy = null;
    this._clipWant = '';
    if (this.data.clipSrc || this.data.clipOn) this.setData({ clipSrc: '', clipOn: false });
    // 呼吸那层先不淡入、直接露出来；过一下再把淡入淡出还给它（换宠物 / 会动版下完那些地方还要用）
    clearTimeout(this._clipFxT);
    this._clipFxT = setTimeout(() => { if (!this._dead && this.data.clipFx && !this.data.clipSrc) this.setData({ clipFx: false }); }, 200);
  },
  // 预览态右排的本领：朋友点了是什么样，这里就是什么样（蹦一下 + 那句话），只是不记成一次互动——这是自己在看。
  onPeekSkill(e) { this._onSkillAct(e.currentTarget.dataset.name, true); },
  // 半屏里的本领清单：这个物种能挑的按清单顺序；以前挑过、但不在现在物种清单里的（后来改了物种）也列出来，好让主人取消。
  //   上次「没挂上」的（_unsavedSkills）打开时还选着、主按钮是「挂上去」，点一下就能再试；只留这一次，关掉就不再带。
  _skillSheetState() {
    const pet = this.data.pet || {};
    const saved = petSkills.cleanLabels(pet.skills);
    const unsaved = (this._unsavedSkills && this._unsavedSkills.id === pet.id) ? this._unsavedSkills.labels : null;
    this._unsavedSkills = null;
    const picked = unsaved || saved;
    const opts = petSkills.skillOptions(pet.species);
    saved.concat(picked).forEach((l) => { if (opts.indexOf(l) < 0) opts.push(l); });
    const teachSkills = opts.map((label) => ({ label, icon: petSkills.iconOf(label), on: picked.indexOf(label) >= 0 }));
    const dirty = picked.slice().sort().join('|') !== saved.slice().sort().join('|');
    return { teachSkills, teachSkillsDirty: dirty, teachSkillTip: this._skillTip(picked.length) };
  },
  _skillTip(n) {
    if (!n) return '点一下挑上，再点一下取消';
    if (n < petSkills.MAX_SKILLS) return '挑了 ' + n + ' 样，还能再挑 ' + (petSkills.MAX_SKILLS - n) + ' 样';
    return '挑满 3 样了，想换就先取消一样';
  },
  onSkillChip(e) {
    const label = e.currentTarget.dataset.label;
    const chips = this.data.teachSkills || [];
    const hit = chips.filter((c) => c.label === label)[0];
    if (!hit) return;
    if (!hit.on && chips.filter((c) => c.on).length >= petSkills.MAX_SKILLS) {
      wx.showToast({ title: '最多挑 3 样，先取消一样', icon: 'none' });
      return;
    }
    const teachSkills = chips.map((c) => (c.label === label ? { ...c, on: !c.on } : c));
    const picked = teachSkills.filter((c) => c.on).map((c) => c.label);
    const saved = petSkills.cleanLabels((this.data.pet || {}).skills);
    this.setData({ teachSkills, teachSkillsDirty: picked.slice().sort().join('|') !== saved.slice().sort().join('|'), teachSkillTip: this._skillTip(picked.length) });
    try { wx.vibrateShort({ type: 'light' }); } catch (e2) {}
  },
  // 「挂上去」：存进 pets.profile.skills（后台只收清单里的词、最多 3 样）。没改过＝「知道了」直接关。
  //     以前要等后台回话才关：存一次要跟库来回四五趟（认人 → 读宠物 → 写 → 再读一遍），库在美国（Neon us-east），
  //     一趟就要大半秒，按下去干等一两秒。根治＝迁境内库（DB_MIGRATE_CN_2026-09-14.md），这里先让人不用等。
  //   🔴 存没存上仍以后台回的为准，绝不假装成功——假的「已保存」比不给这个功能更伤信任（上面 WISH_STORE_KEY 那段是同一个教训）：
  //      「挂好了」那句等后台回了才说；回包里的 profile.skills 对不上 / 出错 → 右排退回后台认的那几颗、说「没挂上」，
  //      刚挑的记进 _unsavedSkills，下次打开半屏还选着，点一下「挂上去」就能再试。
  //   连着存两次（前一次还没回）：以最后一次为准；前一次先存上了，就把「退回去退到哪」挪到它那份。
  onSaveSkills() {
    if (!this.data.teachSkillsDirty) { this.closeTeach(); return; }
    const pet = this.data.pet || {};
    if (!pet.id) return;
    const labels = (this.data.teachSkills || []).filter((c) => c.on).map((c) => c.label);
    const prev = this._skillSaving;
    const job = { id: pet.id, before: (prev && prev.id === pet.id) ? prev.before : petSkills.cleanLabels(pet.skills) };
    this._skillSaving = job;
    this._unsavedSkills = null;
    this._noteSkillsWip(pet.id, labels);   // 后台还没答话就被杀掉（闪退）也不丢，见 _retrySkills
    this._showSkills(labels, { showTeach: false, teachSkillsDirty: false });
    api.updatePet(pet.id, { profile: { skills: labels } }).then((r) => {
      const got = r && r.pet && r.pet.profile && r.pet.profile.skills;
      this._clearSkillsWip(pet.id);        // 后台答话了（收下）→ 那条补推记录用不上了
      if (!Array.isArray(got) || got.join('|') !== labels.join('|')) throw new Error('skills not stored');
      if (this._skillSaving !== job) {
        if (this._skillSaving && this._skillSaving.id === job.id) this._skillSaving.before = labels;
        return;
      }
      this._skillSaving = null;
      this._applySavedSkills(labels);
      wx.showToast({ title: labels.length ? '挂好了，朋友和帮忙照看的人都看得到' : '先不挂了', icon: 'none' });
      // skills 带上挑了哪几样：以后做「本领动起来」时，先做挑的人最多的那几样
      track('pet_skills_save', { n: labels.length, petId: pet.id, skills: labels });
    }).catch(() => {
      this._clearSkillsWip(job.id);
      if (this._skillSaving !== job) return;
      this._skillSaving = null;
      this._unsavedSkills = { id: job.id, labels };
      if ((this.data.pet || {}).id === job.id) this._showSkills(job.before);
      wx.showToast({ title: '没挂上，再点「加本领」试一次', icon: 'none' });
    });
  },
  // 只换这页上看得到的（pet.skills + 右排），不碰本地缓存——本地那份只记后台认过的（_applySavedSkills）。
  _showSkills(labels, extra) {
    const pet = Object.assign({}, this.data.pet || {}, { skills: labels });
    this.setData(Object.assign({ 'pet.skills': labels }, this._skillRailState(pet, this.data.isDemo), extra || {}));
  },
  //   而且一句提示都没有（「没挂上」那句是在回包里说的，人都没了，谁也没说）。
  _skillsWipKey(pid) { return 'mm_skills_wip_' + pid; },
  _noteSkillsWip(pid, labels) { try { wx.setStorageSync(this._skillsWipKey(pid), { labels: labels, ts: Date.now() }); } catch (e) {} },
  _clearSkillsWip(pid) { try { wx.removeStorageSync(this._skillsWipKey(pid)); } catch (e) {} },
  _retrySkills(pet) {
    if (this.data.isDemo || !pet || !pet.id) return;
    let wip = null;
    try { wip = wx.getStorageSync(this._skillsWipKey(pet.id)); } catch (e) {}
    if (!wip || !Array.isArray(wip.labels)) return;
    if (wip.ts && Date.now() - wip.ts > 24 * 60 * 60 * 1000) { this._clearSkillsWip(pet.id); return; }
    const labels = petSkills.cleanLabels(wip.labels);
    if (labels.join('|') === petSkills.cleanLabels(pet.skills).join('|')) { this._clearSkillsWip(pet.id); return; } // 其实早存上了
    this._showSkills(labels);
    api.updatePet(pet.id, { profile: { skills: labels } }).then((r) => {
      const got = r && r.pet && r.pet.profile && r.pet.profile.skills;
      if (!Array.isArray(got) || got.join('|') !== labels.join('|')) throw new Error('skills not stored');
      this._clearSkillsWip(pet.id);
      if ((this.data.pet || {}).id === pet.id) this._applySavedSkills(labels);
    }).catch(() => {
      if ((this.data.pet || {}).id === pet.id) this._unsavedSkills = { id: pet.id, labels: labels };
    });
  },
  // 别的页（做照护卡那页）改过本领 → 本地「我的宠物」里那份比这页手上的新，换上。
  //   本地那份只会和这页一样或更新：进页面拉到宠物时同一份就写进了本地（loadPet），之后只有存本领成功才改它的 skills。
  _pickUpSkills(pet) {
    let mp = null;
    try { mp = store.getMyPet(); } catch (e) {}
    if (!mp || mp.id !== pet.id || !Array.isArray(mp.skills)) return;
    const labels = petSkills.cleanLabels(mp.skills);
    if (labels.join('|') !== petSkills.cleanLabels(pet.skills).join('|')) this._applySavedSkills(labels);
  },
  _applySavedSkills(labels) {
    const pet = Object.assign({}, this.data.pet || {}, { skills: labels });
    if (this._serverProfile) this._serverProfile.skills = labels;
    try { const mp = store.getMyPet(); if (mp && mp.id === pet.id) store.setMyPet(Object.assign({}, mp, { skills: labels })); } catch (e) {}
    this.setData(Object.assign({ 'pet.skills': labels }, this._skillRailState(pet, this.data.isDemo)));
  },
  // —— P0-1 宠物「自己活着」：台词随机轮换（不连续重复）+ 14s 待机微动作 + 气泡弹入 ——
  // 从台词池随机取一句，避开上一次那句（池长度 1 时直接返回）。按 key 分组记忆，互动池与待机池各自不重复。
  _pickSay(pool, key) {
    if (!pool || !pool.length) return '';
    if (pool.length === 1) return pool[0];
    this._lastSay = this._lastSay || {};
    const last = this._lastSay[key];
    let i;
    do { i = Math.floor(Math.random() * pool.length); } while (i === last);
    this._lastSay[key] = i;
    return pool[i];
  },
  // 用户任何操作后调用 → 重新计时，14s 内不再自动待机。
  _resetIdle() { this._armIdle(); },
  _armIdle() {
    clearTimeout(this._idleTimer);
    if (this._dead) return;
    this._idleTimer = setTimeout(() => this._onIdle(), 14000);
  },
  // 14s 没人理 TA → 自己动一下：官方咪咪切「歪头」切片当微动作；用户自有宠物用 CSS 轻晃（无放大）。
  //   再配一句慵懒「自言自语」弹入。守「连贯数字分身」红线：同一形象、不放大、不割裂。页面隐藏时不触发。
  _onIdle() {
    if (this._dead) return;
    if (this.data.genVideoing) { this._armIdle(); return; }
    const pet = this.data.pet;
    if (!pet) { this._armIdle(); return; }
    if (USE_ACTION_CLIPS && this.data.isDemo && CAT_ANIM.talk && pet.idleAnim && !this._clipBusy) {
      this._playClip(CAT_ANIM.talk, clipPlayer.DEFAULT_MS, 'idle');
    } else {
      this.setData({ idleStir: true });
      clearTimeout(this._stirTimer);
      this._stirTimer = setTimeout(() => this.setData({ idleStir: false }), 1400);
    }
    // 待机常态说话：有真 AI 提醒(疫苗到期等)时，让 TA 自己把提醒念出来(第一人称)；否则回到慵懒自言自语。
    //   合并气泡后疫苗提醒不再单独占一个气泡，而是由 TA 在待机时冒出来 → 屏上始终只有一个气泡。
    const remind = this._reminderSay();
    // E7 E③：正在学本领时，头顶那句一直是「我在学…学会了叫你～」，不被待机的自言自语换掉。
    const learning = this.data.skillLearning ? this._learningFor(pet) : [];
    const say = learning.length ? ('我在学' + learning.join('、') + '，学会了叫你～') : (remind || this._pickSay(IDLE_SAYS, 'idle'));
    if (say !== this.data.bubble) this.setData({ bubble: say, bubbleTick: this.data.bubbleTick ? 0 : 1 });
    this._armIdle(); // 接着等下一次待机
  },
  // 点互动按钮：从宠物身上升起一串小图标（摸摸=爪印 / 玩耍=毛线 / 呼唤=对话），纯前端动画，不依赖网络/视频
  _emitParticles(a) {
    // 飘起来的用立体插画 PNG（与 visitor / social 两页的同名互动同一套素材）；
    // this.data.icon.* 是线性 UI 图标，只适合按钮，飘在宠物身上会变成一堆几何线框。
    const PART = { feed: '/assets/social-ill-paw.png', play: '/assets/mm-p5-energy-star-v5.png', talk: '/assets/mm-icon-chat-v4.png' };
    const ic = PART[a] || PART.feed;
    this._pid = (this._pid || 0) + 1;
    const parts = [];
    for (let k = 0; k < 5; k++) {
      parts.push({
        id: this._pid * 100 + k,
        icon: ic,
        left: 38 + Math.round(Math.random() * 24),   // 38%~62% 横向起点
        dx: Math.round((Math.random() - 0.5) * 84),    // -42~42px 漂移
        delay: k * 70,                                  // 错开冒出
        size: 22 + Math.round(Math.random() * 12),      // 22~34px
      });
    }
    this.setData({ particles: parts });
    clearTimeout(this._partTimer);
    this._partTimer = setTimeout(() => this.setData({ particles: [] }), 1300);
  },
  //   更看不见「我传过的那张」→ 改成一眼看到图的九宫格）。内容 = 内置场景 + 我传过的背景 + ＋传一张。
  // 打开「装修」面板（2026-08-08 起它不止换背景，还带朋友会看到的那几项）。
  //   面板里的 chips/行值都在这一刻算好：面板是低频打开的，与其常驻在 data 里跟着每次
  //   setData 走，不如开的时候算一次。
  onScene() {
    this.setData(Object.assign({ sceneTiles: this._buildSceneTiles(), showScene: true }, this._decoState()));
  },
  // 「装修」面板第二段要显示的当前值。心情 chip 的选中态必须挂在项自己身上（wx:for 项样式
  //   只能依赖自身属性，依赖外部数组 indexOf 时 setData 后不重渲染——本项目踩过）。
  _decoState() {
    const pet = this.data.pet || {};
    return {
      moodPick: MOOD_CHOICES.map((c) => Object.assign({}, c, { on: c.mood === pet.mood })),
      // 只摆前 3 个：这一行是"现在填了什么"的一瞥，不是完整清单（完整的在 pages/card-edit）
      decoTags: (pet.tags || []).filter(Boolean).slice(0, 3).join(' · '),
      // 截 18 字：这一行是"现在写了什么"的一瞥，完整的一段在写字页里看
      decoBio: String(pet.bio || '').trim().slice(0, 18),
      // 「替 TA 说句心里话」只摆主人真写过的那句（petroom-12，2026-09-19）。以前摆的是舞台第三行那句
      //   （没写时会拿小传 / 标签+品种拼一句）——看着像已经写好、朋友能看到，点进去却是空的，朋友那边也没有。
      //   舞台上那行用拼出来的句子是设计；错的只是这里拿它冒充「心里话」。
      decoDecl: String(pet.declaration || '').trim().slice(0, 18),
      litCount: this._litCount(pet),
    };
  },
  // 「已点亮 N 个小小侧面」——主页上**朋友真能看到**的那几面，填了几面就是几。
  //   ⚠️ 它只是一句描述，不是开关：用户不需要理解「点亮」是个要按的东西，填一样就 +1。
  //   口径（每一项都必须对应朋友主页上一块**真实会出现**的内容，且字段真实存在）：
  //     ① 一句悄悄话 declaration  ② 性格 persona  ③ 小标签 tags
  //     ④ 灵魂小传 bio  ⑤ 最近的样子（发过带图动态＝dailyTotal>0）
  //   ⚠️ 心情不计：它已经不在主页上单独占一块，只驱动气泡那句话——算进来的话，
  //      数字会在主人没做任何事时自己变，那就不是"我点亮了几面"了。
  //   ⚠️ 「常出没在」不计也不做：2026-08-09 我一度把它写进面板，查下来
  //      **项目里根本没有这个字段**（profile 无 city）。位置归「附近」那套 geohash 粗网格 +
  //      独立隐私开关管，不该在装修面板里被随手填一下就公开出去。
  //   ⚠️ dailyTotal 才是真字段：本页没有 posts/moments（那两个是访客页的），
  //      写错了会让这一项永远算 0，而且不报错。
  _litCount(pet) {
    const p = pet || {};
    const has = [
      String(p.declaration || '').trim(),
      String(p.personaName || (p.persona && p.persona.name) || '').trim(),
      (p.tags || []).filter(Boolean).length ? '1' : '',
      String(p.bio || '').trim(),
      (this.data.dailyTotal || 0) > 0 ? '1' : '',
    ];
    return has.filter(Boolean).length;
  },
  closeScene() { this.setData({ showScene: false }); },
  // 拼面板要显示的格子：内置场景 → 我传过的背景（新的在前） → ＋传一张（官方试玩没自己的宠物，不给传）。
  //   on = 现在用的就是这张（面板里打勾高亮）；grad 的格子用 CSS 渐变画，不占图片位。
  _buildSceneTiles() {
    const cur = this.data.sceneKey || '';
    const tiles = SCENES.map((s) => ({
      key: s.key, name: s.name, bg: s.bg, grad: /^grad:/.test(s.bg), mine: false, on: cur === s.key,
    }));
    if (!this.data.isDemo) {
      const petId = (this.data.pet || {}).id || '';
      this._myBgs(petId).forEach((url) => tiles.push({ key: url, name: '我的', bg: url, grad: false, mine: true, on: cur === url }));
    }
    return tiles;
  },
  // 「我传过的背景」清单：只存在这台手机上（键 mm_my_bgs，按宠物分组，最多留 6 张，新的在前）。
  //   ⚠️ 为什么需要它：宠物身上只有 pet.scene 一个位子，换成内置场景就把自定义图的地址覆盖没了——
  //     图本身在云端好好的，这里存的只是"地址备忘录"；换台手机会丢，属已知取舍(要跨设备得后端加字段)。
  //   ⚠️ petId 一律显式传：applyPet 里 this.data.pet 还没被 setData 更新，读它会拿到上一只/空的。
  _myBgs(petId) {
    if (!petId) return [];
    let all = {};
    try { all = wx.getStorageSync('mm_my_bgs') || {}; } catch (e) {}
    return (all[petId] || []).filter((u) => /^https?:\/\//i.test(u));
  },
  // 传成功 / 进页面时发现当前背景是自己传的 → 记进清单（去重、置顶、最多 6 张）。
  _rememberMyBg(url, petId) {
    const id = petId || (this.data.pet || {}).id || '';
    if (!id || !url || !/^https?:\/\//i.test(url)) return;
    const next = [url].concat(this._myBgs(id).filter((u) => u !== url)).slice(0, 6);
    let all = {};
    try { all = wx.getStorageSync('mm_my_bgs') || {}; } catch (e) {}
    all[id] = next;
    try { wx.setStorageSync('mm_my_bgs', all); } catch (e) {}
  },
  // 从「我传过的背景」清单里删掉一张（2026-07-27 补：之前传过的图只会越攒越多、6 张满了就悄悄挤掉
  //   只删「地址备忘录」这一条，云端原图不动（如果这张正被访客主页用着，链接失效前它还在）；
  //   删的如果正是当前用着的这张，得跟着把展示切回默认，不然主页上还留着一张"已经找不到入口"的图。
  onDeleteMyBg(e) {
    const url = e.currentTarget.dataset.key || '';
    if (!url) return;
    wx.showModal({
      title: '不再显示这张背景？',
      content: '从「我传过的背景」里移掉，以后不会再出现在选择面板里。',
      confirmText: '移除', confirmColor: '#d65b5b', cancelText: '再想想',
      success: (r) => {
        if (!r.confirm) return;
        const pet = this.data.pet || {};
        const petId = pet.id || '';
        if (!petId) return;
        let all = {};
        try { all = wx.getStorageSync('mm_my_bgs') || {}; } catch (err) {}
        all[petId] = (all[petId] || []).filter((u) => u !== url);
        try { wx.setStorageSync('mm_my_bgs', all); } catch (err) {}
        // 删的正是当前在用的这张 → 切回默认简约，别让主页继续挂着一张面板里已经找不到的图
        if (this.data.sceneKey === url) {
          const plain = SCENES.find((s) => s.key === DEFAULT_SCENE_KEY);
          this.setData({
            sceneKey: plain.key, sceneBg: plain.bg, sceneLabel: plain.label, sceneIsGrad: true,
            bubble: plain.bubble, bubbleTick: this.data.bubbleTick ? 0 : 1,
          });
          if (!this.data.isDemo) {
            const mp = store.getMyPet();
            if (mp) { mp.scene = plain.key; mp._editedAt = Date.now(); store.setMyPet(mp); }
            this._updatePet(petId, { scene: plain.key }, { key: 'scene', userInitiated: true });
            this.setData({ 'pet.scene': plain.key });
          }
        }
        this.setData({ sceneTiles: this._buildSceneTiles() }); // 面板留着开，直接刷新格子
        wx.showToast({ title: '已移除', icon: 'none' });
      },
    });
  },
  onPickScene(e) {
    const key = e.currentTarget.dataset.key || '';
    this.setData({ showScene: false });
    if (key === 'upload') { this.onUploadBg(); return; }
    const s = SCENES.find((x) => x.key === key);
    // 自己传过的背景：key 就是图片地址，直接套用（图早就在云端，不用重传）
    const bg = s ? s.bg : key;
    const label = s ? s.label : '我的背景';
    if (!s && !/^https?:\/\//i.test(key)) return;
    // sceneKey/sceneBg 一变，整屏背景跟着切
    this.setData({
      sceneKey: key, sceneBg: bg, sceneLabel: label, sceneIsGrad: /^grad:/.test(bg),
      bubble: s ? s.bubble : '这是我们自己的角落～', bubbleTick: this.data.bubbleTick ? 0 : 1,
    });
    this._resetIdle();
    track('scene_change', { scene: s ? s.key : 'custom_bg' });
    // 记住主人的选择：本地落库 + 真实宠物同步到后端（访客主页背景才会跟着变）。官方试玩(demo)不存。
    const pet = this.data.pet || {};
    if (!this.data.isDemo) {
      const mp = store.getMyPet();
      if (mp) { mp.scene = key; mp._editedAt = Date.now(); store.setMyPet(mp); }
      this._updatePet(pet.id, { scene: key }, { key: 'scene', userInitiated: true, failToast: '背景这次没存上，朋友那边先还是原来的' });
      this.setData({ 'pet.scene': key });
    }
  },
  // 上传我的背景：从相册/相机选 1 张 → 压缩 → 传到云端(走内容安全) → 落库 pet.scene=公网url → 整屏切成这张。
  //   背景公开(访客主页同背景)：软启动期先即时显示、后台异步审核；若审核不过，后端回调把 scene 回退成默认。
  onUploadBg() {
    const pet = this.data.pet || {};
    if (!pet.id) { wx.showToast({ title: '先做一张你自己的主页', icon: 'none' }); return; }
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'],
      success: (res) => {
        const f = (res.tempFiles || [])[0];
        if (!f || !f.tempFilePath) return;
        this._applyHomeBg(f.tempFilePath);
      },
    });
  },
  _applyHomeBg(tempPath, _retried) {
    const pet = this.data.pet || {};
    wx.showLoading({ title: '上传中…', mask: true });
    this._shrinkForUpload(tempPath)
      .then((r) => api.uploadHomeBg(pet.id, r.dataUrl)
        .then((rr) => ({ rr, kb: r.kb }))
        .catch((e) => { try { if (e && e._kb == null) { e._kb = r.kb; e._path = r.path; } } catch (_) {} throw e; })) // 把上传体积+压缩路径贴到错误上，诊断「是不是图太大」
      .then(({ rr, kb }) => {
        const url = rr && rr.url;
        if (!url) throw new Error('empty-url');
        // 内容安全闸（微信审核 3.2 整改）：背景图访客主页也看得到＝对外发布，必须等判定。
        //   违规 → 弹窗提示用户 + 这张绝不落库、绝不上屏（此前是「先放后审」，当场看不出被拦，正是被驳回的点）。
        return imgCheck.gate(rr && rr.checkId).then((ok) => {
          if (!ok) { try { track('photo_blocked', { petId: pet.id || '', stage: 'home_bg' }); } catch (e) {} return; }
          this._applyHomeBgApproved(pet, url, kb);
        });
      })
      .catch((err) => {
        const info = this._uploadErrInfo(err);
        // 云通道偶发闪断/冷启动 → 自动重试一次（仅一次，保持 loading）。多数「网络不太稳」是瞬时抖动，重试即好；
        //   「图太大/主页没同步/没登录」等确定性错误不重试（重试也没用，直接给暖提示）。
        if (!_retried && info.transient) {
          try { track('home_bg_upload_retry', { petId: pet.id || '', err: info.sig.slice(0, 90) }); } catch (e) {}
          setTimeout(() => this._applyHomeBg(tempPath, true), 900);
          return;
        }
        this._reportBgFail(pet, info, err, _retried);
      });
  },
  // 过审后才真正生效的那一段（落库 + 上屏 + 提示）。抽出来是为了让上面的内容安全闸能干净地把它挡在门外。
  _applyHomeBgApproved(pet, url, kb) {
    // 落库 pet.scene=url（owner/visitor 共用 scene 渲背景）+ 本地缓存 + 整屏切换。
    this._updatePet(pet.id, { scene: url }, { key: 'scene', userInitiated: true, failToast: '背景这次没存上，朋友那边先还是原来的' });
    const mp = store.getMyPet();
    if (mp) { mp.scene = url; mp._editedAt = Date.now(); store.setMyPet(mp); }
    this._rememberMyBg(url); // 记进「我传过的背景」，之后换成内置场景也还找得回来
    this.setData({ 'pet.scene': url, sceneKey: url, sceneBg: url, sceneLabel: '我的背景', sceneIsGrad: false, bubble: '这是我们自己的角落～', bubbleTick: this.data.bubbleTick ? 0 : 1 });
    this._resetIdle();
    track('scene_change', { scene: 'custom_bg', kb: kb || 0 });
    wx.hideLoading();
    wx.showToast({ title: '背景换好啦', icon: 'success' });
  },
  // 换背景失败的收场（自动重试已在调用处判过，走到这里就是要如实告诉用户了）。
  _reportBgFail(pet, info, err, _retried) {
    wx.hideLoading();
    // 绝不静默吞错误（同 post-new 私密照片「消失之谜」的解药）：留真实原因(console+埋点) + 分类翻成暖话术
    //   （UI 文案铁律：不露技术黑话/不自贬）。每类话术互不相同 → 用户报「看到哪句」就能反推真凶。
    console.error('[home_bg] 背景上传失败:', info.code, info.raw, info.kb + 'KB', err);
    try { track('home_bg_upload_fail', { petId: pet.id || '', err: info.sig.slice(0, 90), retried: _retried ? 1 : 0 }); } catch (e) {}
    const MSG = {
      toobig: '这张图有点大，换张小一点的再试试',
      notfound: '主页还在同步，稍等一下再换一次就好',
      server: '服务器开小差了，稍等一下再换一次',
      auth: '登录状态断了一下，退出重进小程序就好',
      read: '这张图没读出来，换一张相册里的照片试试',
      network: '网络好像不太稳，换个网络再试一次',
    };
    if (info.kind === 'notfound') this.loadPet(false); // 后台重拉权威 pet.id，纠正本地陈旧 id → 下次重试即可用
    const msg = MSG[info.kind] || '这张图没换上，稍后再试一次';
    // 真实原因只进 console + 埋点（上面两行）；用户只看得到翻译过的暖话术——之前这里还拼了
    // 一段"诊断：xxx"把原始错误码/图片体积甩到弹窗里，是留言标了"诊断期临时、修好就删"但一直没删掉，
    // 一个普通用户看到"toobig 413 87KB"这种字符串只会觉得这是个半成品（对外文案铁律，2026-07-27 补删）。
    wx.showModal({ title: '背景没换上', content: msg, showCancel: false, confirmText: '知道了' });
  },
  // 上传类失败的统一诊断（换背景 / 主页照直传共用——两条链路都是「压图 → 云通道上传」，坏起来长得一模一样）：
  //   callContainer 拒绝时常只有 errMsg/errCode 而没有 message → 全捞出来拼成 sig(写 console + 埋点)，
  //   再归到一个 kind，调用方据 kind 说自己那句暖话、做自己的补救动作。返回 transient=值不值得自动重试一次。
  _uploadErrInfo(err) {
    const raw = (err && (err.message || err.errMsg)) || '';
    const code = (err && err.errCode != null) ? String(err.errCode) : '';
    const kb = (err && err._kb) || 0;                                        // 上传体积(KB)——诊断「是不是图太大」的命门，放最前防被截断
    const path = (err && err._path) ? (err._path + ' ') : '';                // 压图收场：compress(达标) / compress-over(压到最小档仍超) / compress-fail
    const sig = ((kb ? kb + 'KB ' : '') + path + raw + ' ' + code).trim();
    let kind = 'unknown';
    if ((err && err._tooBig) || /large|413|too big|太大/i.test(raw)) kind = 'toobig';
    else if (/not found|pet/i.test(raw)) kind = 'notfound';
    else if (/empty-url|no-url|empty-post/i.test(raw)) kind = 'server';
    else if (/unauthor|401|登录|token/i.test(raw)) kind = 'auth';
    else if (/读取照片|img-load/i.test(raw)) kind = 'read';
    else if (/timeout|network|fail|-60\d|cloud|网络|callcontainer/i.test(sig)) kind = 'network';
    const transient = kind !== 'toobig' && /callcontainer|cloud|timeout|network|request:fail|-60\d/i.test(sig);
    return { raw, code, kb, sig, kind, transient };
  },
  // 压图【不在本页自己实现】：统一走 utils/img-upload.js 的 compressForUpload（全 App 唯一入口，
  //   逐档压 + 每档实测 base64 长度，不达标就再降一档）。本页两条上传链路（换背景 / 主页照直传）都用它。
  //   🔴 别再在这儿写一套「只按尺寸缩到 1024/1280」的压缩：那样 base64 常仍有 300–600KB，经
  //      详见该文件抬头）。本函数只剩「翻译」职责：把 {dataUrl,b64len,ok} 翻成本页要的 {dataUrl,kb,path}，
  //      失败翻成带 _kb/_path 的 Error 交给 _uploadErrInfo 归类。
  _shrinkForUpload(tempPath) {
    return compressForUpload(tempPath).then((c) => {
      const kb = Math.round((c.b64len || 0) / 1024);
      if (!c.dataUrl) { const e = new Error('读取照片失败'); e._kb = kb; e._path = 'compress-fail'; throw e; }
      // ok=false = 压到最小档仍超阈值（极罕见）：照样试传一次（阈值本身留了余量，多半仍能过），
      //   只是把这个情况记进诊断串；真挂了会走下面的分类暖提示，不会静默。
      return { dataUrl: c.dataUrl, kb: kb, path: c.ok ? 'compress' : 'compress-over' };
    });
  },
  // 函数保留待命，想恢复只需在 pet.wxml 重新加回按钮或 .hc-pet 的 bindlongpress="onSave"。
  onSave() {
    track('save_poster', { source: 'pet' });
    const pet = this.data.pet || {};
    const img = pet.avatar || pet.poster || pet.shareImage || '';
    if (!img || img.indexOf('http') !== 0) { wx.showToast({ title: '图片还没准备好', icon: 'none' }); return; }
    wx.showLoading({ title: '保存中…', mask: true });
    wx.downloadFile({
      url: img,
      success: (res) => {
        if (res.statusCode !== 200 || !res.tempFilePath) { wx.hideLoading(); wx.showToast({ title: '保存失败', icon: 'none' }); return; }
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => { wx.hideLoading(); wx.showToast({ title: '已保存到相册', icon: 'success' }); },
          fail: (e) => {
            wx.hideLoading();
            if (/auth|deny/i.test((e && e.errMsg) || '')) {
              wx.showModal({ title: '需要相册权限', content: '去设置里打开「保存到相册」，就能存下 TA 的主页啦', confirmText: '去设置', success: (m) => { if (m.confirm) wx.openSetting(); } });
            } else { wx.showToast({ title: '保存失败', icon: 'none' }); }
          },
        });
      },
      fail: () => { wx.hideLoading(); wx.showToast({ title: '下载失败，检查网络', icon: 'none' }); },
    });
  },
  onShare() { wx.navigateTo({ url: '/pages/share/share' }); },
  //   这是全页唯一对所有用户恒存在的一级入口——身份行要 identitySolo 才渲染、近况行要有体重/到期
  //   才渲染，新用户两个都没有；胶囊不认这个前提，才配当「每天都要用」的门。
  //   官方示例宠(isDemo)：只 toast 引导做自己的。
  //   切换宠物没有丢：档案页(pages/petdata)顶栏自带「切换 ⇄」半屏，比这里以前能做到的更多
  //   （这里以前点开是静态的「TA 是谁」，压根没有切换能力）。
  onMore() {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    this.onGoPetData();
  },
  // 点舞台左上那枚圆头像（2026-08-08）：
  //   养了两只以上 → 弹切宠半屏（头像旁边那枚向下小箭头就是在说这件事）；
  //   只有一只 → 维持原来的 onMore（直接进档案）。点开一个只有一只的列表＝让人空跑一趟。
  onAvatarTap() {
    // 家人看的是别人家的 TA：左上那颗不切换（家人页是从主人自己的切换半屏另开的），点开「我和 TA」（排 bug 5-8）
    if (this.data.familyView) { this._openFamSet(); return; }
    const list = this.data.petList || [];
    const co = this.data.coRaised || [];
    // ≤1 只（自己的 + 一起照顾的加起来）＝没得切 → 点头像直接进档案（onMore）。
    if (this.data.isDemo || (list.length + co.length) <= 1) { this.onMore(); return; }
    const cur = (this.data.pet && this.data.pet.id) || '';
    // 选中态每格自带（不在 wxml 里比外部数组）——wx:for 项的 class 依赖外部数组时 setData 后不重渲染。
    this.setData({
      petPickList: list.map((p) => Object.assign({}, p, { on: p.id === cur })),
      coPickList: co.slice(),
      showPetPick: true,
    });
  },
  // 家人一起养（2d·Seg B）：拉一次「我一起照顾的别人家宠物」，让切换半屏里多一组「一起照顾的」。
  //   myCoRaisedPets 只给 petId/称呼，名字头像用 familyForPet 现拉（通常就一两只；拉不到的跳过，不影响自己的宠物）。
  //   ⚠️ 只在主人态页调（家人态页是 navigateTo 另开的、friendView 藏了头像入口，不需要）。
  //   🔁 2026-10-14 页面加载提速：/api/me 本来就带着这一份（sharedPets，和 /api/pet/family?petId= 同一个 familyPetView，
  //   家人一起养第二期 2026-09-30 起就有，线上 v122 核过）——直接用 loadPet 正在拉的那一个 /api/me（getMeCached 等同一个），不再另发「家人名单 → 每只名字」两轮。
  //   老后台没有这个字段才退回原来那条路。
  _loadCoRaised() {
    if (this.data.isDemo || this.data.familyView) return;
    const viaMe = typeof api.getMeCached === 'function'
      ? api.getMeCached(60000).then((me) => ((me && Array.isArray(me.sharedPets)) ? me.sharedPets : null)).catch(() => null)
      : Promise.resolve(null);
    viaMe.then((shared) => {
      if (shared) return shared.filter((p) => p && p.id).map((p) => ({ id: p.id, name: p.name || '一起照顾的', avatar: p.imageUrl || p.poster || '' }));
      return api.myCoRaisedPets().then((mems) => {
        const ids = (mems || []).map((m) => m && m.petId).filter(Boolean);
        if (!ids.length) return [];
        return Promise.all(ids.map((pid) => api.familyForPetCached(pid)
          .then((r) => (r && r.role === 'member' && r.pet) ? { id: r.pet.id, name: r.pet.name || '一起照顾的', avatar: r.pet.imageUrl || '' } : null)
          .catch(() => null))).then((pets) => pets.filter(Boolean));
      });
    }).then((co) => {
      if (this._dead || !Array.isArray(co)) return;
      if (!co.length && !(this.data.coRaised || []).length) return;
      this.setData({ coRaised: co, multiPet: ((this.data.petList || []).length + co.length) > 1 });
    }).catch(() => {});
  },
  // 切换半屏里点了「一起照顾的」某一只 → 另开家人主页（pet 页家人模式）。不动当前这只（主人自己的）。
  onPickCoPet(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    this.setData({ showPetPick: false });
    if (!id) return;
    wx.navigateTo({ url: '/pkg-social/pet-view/pet-view?role=family&petId=' + encodeURIComponent(id) }); // 家人版首页走非标签页（2026-10-19）
  },
  closePetPick() { this.setData({ showPetPick: false }); },
  //   🔑 **顺便切过去**是刻意的：改完退回来屋里就是 TA，想接着发主页/记一笔都不用再切一次；
  //      也不会出现「我在改 cici，屋里却是图图」那种懵的瞬间。切换的全套收尾复用 onPickPet，一步都不能省。
  //   同一只（眼前这只）不触发切换，直接进资料页——最常改的就是眼前这只。
  onPickPetData(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    const cur = (this.data.pet && this.data.pet.id) || '';
    if (id && id !== cur) this.onPickPet(e);
    else this.setData({ showPetPick: false });
    this.onGoPetData();
  },
  // 「＋ 再添一只」：和「我的」页同一条创建流程（createNew=1＝新建一只、旧的留着）。
  //   🔴 删除故意不放这半屏：不可逆动作留在「我的」页，别和每天都可能点的切换挤在一屏。
  onAddPetFromPick() {
    this.setData({ showPetPick: false });
    wx.navigateTo({ url: '/pages/create/create?createNew=1' });
  },
  // 切到另一只：走跟 onShow 里那条「切宠后回来」完全相同的收尾，一步都不能省——
  //   🔴 先掐断正在跑的会动版轮询（否则猫 A 的会动版会写进狗 B 的档案，A 那次额度也白花）；
  //   🔴 先退出任何装修态（applyPet 里「正在装修就不重置 homeLayout」那条守卫会让新宠物套用上一只的摆法）；
  //   🔴 pet 置空借用现成的 .boot-mask 柔光遮罩，别让上一只的舞台先露出来再被换掉。
  onPickPet(e) {
    const id = (e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    this.setData({ showPetPick: false });
    const cur = (this.data.pet && this.data.pet.id) || '';
    if (!id || id === cur) return;
    try { store.setActivePetId(id); } catch (err) {}
    clearTimeout(this._sheetFadeTimer);
    clearTimeout(this._genPollTimer); clearTimeout(this._genWarmTimer);
    // petroom-10（2026-09-19）：光清计时器不够——A 那次「让 TA 动起来」的请求可能还在路上，
    //   回包晚于这里才到，会把 A 的次数、报错卡、叫醒计时器写到 B 的页面上。轮次加一，回包自己认得出过期了。
    this._genEpoch = (this._genEpoch || 0) + 1;
    this._regenFrom = null;
    this._resetPerPet(); // 上一只的打卡 / 气泡 / 接下来，换过去的那一刻就清（排 bug 4-2）
    // animReady / baseFail 也清掉（2026-10-19）：以前沿用上一只的 animReady=true → 新这只的底层首帧被藏起来、会动层又没下好，舞台空一下。
    this.setData({ editingZone: '', friendView: false, sheetFading: false, blocksDragging: false, benchDragging: false, pet: null, genVideoing: false, compare: null, animReady: false, baseFail: false });
    this.loadPet(false, id);
  },
  // 分享来源埋点（2026-08-08）：顶栏胶囊和白卡主按钮都是原生 <button open-type="share">，
  //   两颗都会走同一个 onShareAppMessage，光看那里分不出人是从哪儿点的。
  //   ⚠️ bindtap 只记一笔就走，绝不 return/preventDefault —— 拦了分享面板就弹不出来了。
  // ⚠️ 待定（2026-08-08）：本页分享卡故意不给 imageUrl，微信拿【当前页面截图】当封面
  //   屏幕上正压着 .fv-bar 那条浮条，封面可能带进一颗紫色按钮。
  //   试过在这里 _switchZone('') 先退出这一态把画面弄干净——【不成立】：_switchZone 有
  //   130ms 淡出动画，转发面板起得比它快，截到的会是"淡出到一半的半透明白卡"，比不退更糟。
  //   真要根治只有给 imageUrl（宠物静图），但那会让这条分享丢掉 AI 标＝动 07-06 拍的板，
  onShareTap(e) {
    const from = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.from) || '';
    track('share_tap', { from: from, petId: (this.data.pet && this.data.pet.id) || '', demo: !!this.data.isDemo });
  },
  // 预览态右侧那三颗（摸摸/打招呼/送心心）是**只读示意**：如实照出朋友那边能做什么，
  //   但这是我自己的房间，点了不真的触发互动，只回一句说明。
  //   点了不真的触发互动：这是我自己的房间，对自家宠物「送心心」没有意义，也会污染真实互动数
  //   （那三颗在访客页是要落库计数的）。
  //      宠物脸上，这一态偏偏就是「让主人看清 TA 长什么样」的一态，挡脸是最不该挡的地方。
  //      改走顶部那颗台词气泡（.pet-says，top=safeTop+72，本来就在宠物上方、不挡脸），
  //      顺带比一句干巴巴的说明更像"TA 在跟你讲朋友那边会怎样"。
  //      bubbleTick 必须翻转，否则连点同一颗时弹入动画不重放、看起来像没反应。
  onPeekAct(e) {
    const a = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.a) || '';
    const SAYS = {
      paw: '朋友摸我的时候，我会蹭过去～',
      hi: '有人跟我打招呼，我会歪着头看 TA',
      heart: '收到心心，我能开心一整天',
    };
    this.setData({ bubble: SAYS[a] || '朋友打开，就能这样逗我', bubbleTick: this.data.bubbleTick ? 0 : 1 });
  },
  noop() {}, // 面板内点击：吃掉冒泡，避免点到面板把它关掉（蒙版才关）
     // 翻看「我的记录」→ 朋友圈式时间线(pages/pet-daily?mine=1，私密+已公开都在这看)
  // goGenVideo 已删（2026-08-08）：它的唯一调用方是「教新把戏」占位面板，那张面板整个撤掉了。
  //   「让 TA 动起来」现在走 onLookGenVideo（「TA 的样子」半屏），同样是 this.onGenVideo()。
  // 首页封面「预览朋友看到的样子」→ 用真实 petId 打开访客主页(所见即所享,主人一键核对两边一致)
  onPreviewCard() { const id = (this.data.pet && this.data.pet.id) || ''; wx.navigateTo({ url: '/pages/visitor/visitor?petId=' + id + '&from=preview' }); },
  // 首页照片九宫格「＋加照片」→ 发一条带图动态(朋友能看到的日常照)
  // 首页「＋加照片」= 往「对外的日常」加一张 → 直接进公开发布(不是私密动态)，否则照片进了私密动态、日常九宫格永远看不到。
  onAddPhoto() { wx.navigateTo({ url: '/pkg-social/post-new/post-new?visibility=public' }); },

  // ── 主页「装修」积木块（T-HOME）：数据只存「怎么摆」(homeLayout)，内容实时读真实字段(改主页自动同步) ──
  // 把当前宠物实时字段整理成解析器要的 ctx（宣言/招牌动作/性格/心情/标签/日常照）
  _blockCtx() {
    const pet = this.data.pet || {};
    const photoById = {};
    // pending = 图还没过内容安全审核（朋友暂时看不到）；只在主人自己的装修态标出来，见 pet-blocks 组件角标。
    (this.data.dailyPosts || []).forEach((p) => { if (p && p.id && p.images && p.images[0]) photoById[p.id] = { img: p.images[0], text: p.text || '', pending: p.imgApproved === false }; });
    return {
      declaration: pet.declaration || '',
      signatureMove: pet.signatureMove || '',
      bio: pet.bio || '', // 灵魂小传：以前只活在编辑抽屉的输入框里，填了自己也看不见，现在可以摆上主页
      persona: { type: this.data.personaType || '', name: this.data.personaName || '' },
      moodWord: this.data.moodWord || '',
      tags: pet.tags || [],
      photoById,
    };
  },
  // 用当前布局 + 实时字段重算展示块（编辑态 keepEmpty=true：空块保留占位可删；展示态丢空块）
  _rebuildBlocks() {
    const layout = this.data.homeLayout || [];
    const blocks = petBlocks.resolveBlocks(layout, this._blockCtx(), { keepEmpty: this.data.editingZone === 'card' });
    const patch = { resolvedBlocks: blocks };
    // 浏览态主页入口行的缩略图：resolvedBlocks 在浏览态本来就已经过滤掉空块(keepEmpty=false)，
    //   前 4 个天然=「填满的格子」，不需要另算一份 litCount——两者浏览态下永远同一个数。
    patch.thumbCells = [0, 1, 2, 3].map((i) => i < blocks.length);
    // 工作台态：顺手刷新「还能点亮哪一面」的小样 + 顶部「已点亮 N 个小小侧面」。
    //   只在工作台里算，平时浏览零额外开销。
    if (this.data.editingZone === 'card') {
      patch.addContentTiles = this._addContentTiles();
      // 「点亮」只数真有内容的块——占位空块(ph)不算，别让人以为摆了个空格子就算数
      const lit = blocks.filter((b) => b && !b.ph).length;
      patch.litCount = lit;
      patch.litDots = Array.apply(null, { length: Math.min(lit, 8) }).map((v, i) => i); // 最多点 8 颗，再多就只看数字
    }
    this.setData(patch);
  },
  // 工作台工具块：见 utils/bench-blocks.js 抬头注释（刀1只读默认三块 → 刀3拖拽自定义+加删 → 刀4建议+自动上台）。
  //   isDemo/官方试玩房或还没有真实 petId → 整块不渲染(空数组)，工作台记录需要 petId 才存得下。
  _rebuildBench() {
    const pet = this.data.pet;
    if (this.data.isDemo || !pet || !pet.id) { this.setData({ benchBlocks: [], benchTail: [] }); return; }
    let blocks = benchUtil.resolveBench(pet.id, this._serverProfile, pet.species || '');
    // 〔2026-10-11 · E7〕顺手记排法：今天的打卡在最前（单独那一排，见 wxml .ck-grid）→ 7 天内到日子的（整条变紫占两列、
    //   只在浏览态重排：编辑态要如实显示主人存的顺序，不然一拖就跳。
    // 〔2026-10-12 · 首页 F2〕浏览态把「接下来」从网格里拿出来，单独画在打卡下面：7 天内那件照旧整条变紫带「做完了」（dueStrip），
    //   下面一张小列表最多三件、都带日期（nextList，utils/bench-blocks upcomingDue），右上「＋」加提醒、「全部 ›」进「要按时做的」。
    //   网格一格高度是写死的（components/pet-blocks ROW_H），放不下三行，所以不在网格里长高。编辑态照旧留在网格里能拖能删；
    //   主人把「接下来」从顺手记里删了（摆法里没有 due）就两样都不摆。
    const dueBlock = blocks.find((b) => b && b.type === 'due');
    const benchPatch = { dueStrip: null, nextOn: false, nextList: [] };
    this._dueItem = null;
    if (this.data.editingZone !== 'bench' && dueBlock) {
      blocks = blocks.filter((b) => b !== dueBlock);
      const near = typeof dueBlock.days === 'number' && dueBlock.days <= 7;
      if (near) {
        benchPatch.dueStrip = Object.assign({}, dueBlock, { level: 'due7', actLabel: dueBlock.act ? '做完了' : '' });
        this._dueItem = benchPatch.dueStrip;
      }
      const fresh = this._freshDue(pet.id);
      benchPatch.nextOn = true;
      benchPatch.nextList = benchUtil.upcomingDue(pet.id, this._serverProfile, {
        skipId: near ? dueBlock.dueId : '', limit: 3, species: pet.species || '', ageMonths: this._petAgeMonths(),
      }).map((it) => Object.assign(it, { fresh: !!(fresh && (fresh.id ? fresh.id === it.id : fresh.name === it.name)) })); // 有编号按编号认（排 bug 低），老标记只有名字照旧
      if (near && benchPatch.dueStrip) {
        const nx = benchUtil.upcomingDue(pet.id, this._serverProfile, { limit: 6 }).find((x) => x.id === dueBlock.dueId);
        benchPatch.dueStrip.dateLine = nx ? (nx.date + ' · ' + nx.when) : dueBlock.hint;
      }
    }
    // 滚轮的两列跟着物种换：公斤制＝整数+一位小数，克制＝十位+个位（0–1999 克）。
    //   页面级属性即可——一页只有一只宠物，不会同时出现两种量纲。
    const pickRange = benchUtil.weightRangeFor(pet.species || '');
    let tail;
    if (this.data.editingZone === 'bench') {
      // 装修态不挂尾格——加块走下面常驻的横滑条(.bench-add)，跟主页块的 .deco-add 同一套模式，
      //   别在网格里再塞一个意思相近的「＋」增加理解成本。
      tail = [];
    } else {
      // ⚠️ 「全部」不做成网格里的尾格（2026-07-29 改版）：卡片行高提到 104 之后，一个 104px 高
      //   只写三个字的格子看着就是个空洞。它本来也不是一张"数据卡"，是条导航——挪到网格下面
      //   做一行轻文字链（见 wxml .bench-all），网格里只留等高的数据卡和建议格，整齐得多。
      tail = [];
      // 建议格（T-HOME 刀4）：与「加一个」同一格双身份，跟在数据卡后面当网格最后一格。
      //   suggestionFor 已经把 ≥5 块/全空两条短路收在里面，这里只管拿结果拼格子 + 记一次曝光
      //   (每次页面真正显示只记一次，不是每次 setData 都记，见 _suggShownForKey 那个内存标记)。
      // ⚠️ 朋友视角态下整个工作台是 wx:if 掉的，这时候算建议＝没人看见却白烧一次曝光额度
      //   （3 次就永久撤下那条建议）。所以这一态直接跳过。
      const sugg = this.data.friendView ? null : benchUtil.suggestionFor(pet.id, pet, blocks.length);
      if (sugg) {
        const suggKey = 'sugg:' + sugg;
        if (this._suggShownForKey !== suggKey) { this._suggShownForKey = suggKey; benchUtil.noteSuggestionShown(pet.id, sugg); }
        tail.unshift({ key: suggKey, label: benchUtil.suggestionLabel(sugg), sug: true });
      }
      // E7（2026-10-11）：没有建议格时，「＋ 加个常用的」改成网格下面一条细的虚线行、一直在（以前满 5 格就藏）——
      //   「自己加一个」永远加得了，这一行永远有去处。放进网格的话它会和数据卡一样高（104px），像个空洞。见 wxml .bench-addrow。
    }
    this.setData(Object.assign({ benchBlocks: blocks, benchTail: tail, benchPickRange: pickRange }, benchPatch));
    // 「顺手记」曝光（2026-08-08）：2026-08-08 把它从白卡第一块下沉到了动态行下面，
    //   两周后要能回答「下沉有没有伤到记录率」，就必须先有这一笔曝光当分母。
    //   ⚠️ 每次真正打开页面只记一次（_benchViewed 在 onShow 最前面重置），不是每次 setData 记一次；
    //      朋友视角态整块 wx:if 掉了、没人看得见，也不记。
    if (!this._benchViewed && !this.data.friendView) {
      this._benchViewed = true;
      track('bench_view', { petId: pet.id, blocks: blocks.length });
    }
  },
  //   理由见 utils/bench-blocks.js 那两处 ⏪ 注释）。现在没有任何一种块带 step:true，
  //   这个事件永远不会被触发；留一个空实现是因为 components/pet-blocks 的 wxml 上仍然
  //   绑着 bindtoolstep，删掉绑定要连组件一起动，而组件是主页块和工具块共用的。
  //   🔴 真要把「喂了没」做回来，正确形态是**多人共养对账**（上一顿是谁、几点喂的），
  //      不是给自己数数的 ±——别照着这段把老形态复活。
  onBenchToolStep() {},

  // ── 首页「接下来」（首页 F2）：紫条「做完了」/ 列表「全部 ›」/ 右上「＋」 ─────────────────────
  onDueStripDone() { this.onBenchToolAct({ detail: { type: 'due' } }); },
  onNextAll() {
    const pet = this.data.pet || {};
    if (!pet.id) return;
    wx.navigateTo({ url: '/pages/petdata/petdata?petId=' + encodeURIComponent(pet.id) + '&focus=due' });
  },
  onNextAdd() {
    const pet = this.data.pet || {};
    if (!pet.id) return;
    // 「加个提醒」半屏在资料页（add=pick 由 petdata onLoad 接住，和原来「接下来」空格子同一个入口）
    wx.navigateTo({ url: '/pages/petdata/petdata?petId=' + encodeURIComponent(pet.id) + '&focus=due&add=pick' });
  },
  // 刚在「加个提醒」里记好的那一条（petdata 记好时写 mm_due_fresh_<petId>）：30 分钟内回到首页，那一行亮一下、标「刚加」。
  _freshDue(petId) {
    try {
      const v = wx.getStorageSync('mm_due_fresh_' + petId);
      return (v && v.name && Date.now() - Number(v.at || 0) < 30 * 60000) ? v : null;
    } catch (e) { return null; }
  },

  //   在此之前处理一件到期的事要五步：点开这格 → 进健康页 → 找到那条 → 点已经打了 → 存表单。
  //   现在首页一点就办完：补一条"今天做过了"的记录 + 把下次日期自动往后排一个周期 +
  //   把旧那条的 next 清掉（不清它会一直挂在到期里念叨，跟档案页 dueSrc 那套完全同一个口径）。
  //
  //   🔴 三条安全线，改这段之前先读：
  //   ① 认不出是哪条记录就不做。bench-blocks 只在 kind+id 齐全时才给出 act，这里再兜一次底——
  //      猜一条去改，等于凭空篡改一条医疗记录，比让用户多点两下严重得多。
  //   ② 周期一律走 fieldChips.cycleDaysFor / nextDueFrom，绝不在这儿另写一套日期算法
  //      （幼宠联苗 21 天那条特例就活在里面；这儿自己算必然漏掉它）。
  //   ③ 算不出下次日期（cycleDaysFor 返回 0，例如用户自定义的护理项）→ next 留空，
  //      **不瞎编一个日期**。事情照样归档，只是不再自动提醒，用户可以自己去补。
  onBenchToolAct(e) {
    const pet = this.data.pet;
    if (this.data.isDemo || !pet || !pet.id) return;
    if ((e.detail || {}).type !== 'due') return;
    // 浏览态「接下来」不在网格里了（首页 F2：上面那条紫色 dueStrip），从 _dueItem 拿；编辑态网格里那格不摆按钮。
    const item = (this.data.benchBlocks || []).find((b) => b && b.type === 'due') || this._dueItem;
    if (!item || item.act !== 'done' || !item.dueKind || !item.dueId) return;

    // 顺手攒一张微信推送额度：这一下是全 App 和提醒最相关的手势，而且此刻用户正在
    //   处理一件到期的事，问他"要不要到期时喊你"最自然。必须在同步流程里调（见 utils/subscribe）。
    try { subscribeUtil.maybeAskReminderSub('bench_due_done'); } catch (e2) {}

    const KIND_LIST = { vaccine: 'vaccines', deworming: 'deworming', care: 'cares' };
    const listKey = KIND_LIST[item.dueKind];
    if (!listKey) return;
    const today = benchUtil.todayStr();
    const name = item.dueName || item.title || '';
    // 月龄：只有疫苗用得上（幼宠联苗 21 天一针）。算不出就不传，cycleDaysFor 会回落成年口径。
    const months = this._petAgeMonths();
    // ⚠️ next 必须声明在 mutate 回调外面——下面那句 toast 要用它说出算好的日子。
    let next = '';

    // 🔁 排 bug 4-3（2026-10-13）：本机找不到紫条对应的那条原记录（在资料页删了 / 改了 / 别的手机删了）→ 什么都不记，
    //   刷新一下首页。以前照样插一条「今天做过」——凭空多出一条主人没做过的记录（安全线 ① 说的就是这个）。
    const here = ((store.getPetData(pet.id) || {}).health || {})[listKey];
    if (!Array.isArray(here) || !here.some((r) => r && r.id === item.dueId)) {
      this._rebuildBench();
      wx.showToast({ title: '这件刚在别处改过了，看看最新的', icon: 'none' });
      return;
    }
    let found = false;
    petRecords.mutate(pet.id, (d) => {
      d.health = d.health || {};
      const list = (d.health[listKey] || []).slice();
      const src = list.find((r) => r && r.id === item.dueId);
      if (!src) return; // 读到写之间被删了：同上，不凭空记
      found = true;
      // 🔴 2026-08-21：周期要先看这条记录自己带的 cycleDays（用户在「多久一次」里点的），
      //    再看词表。在此之前用户自己写的那条永远算不出下次日期＝办完一次就再也不来找他了。
      //    物种也要传：同名项按物种取（「换水」龟 3 天 / 鱼 7 天）。
      const days = fieldChips.cycleDaysFor(item.dueKind, name, months, {
        species: (pet && pet.species) || '',
        cycle: Number(src && src.cycleDays) || 0,
      });
      next = days ? fieldChips.nextDueFrom(today, days) : '';
      if (src) src.next = ''; // 旧那条办完了，别再进到期扫描
      // 首页 F2：「上次是哪天 → 不记得了」建的那条只有下次日期、没有做过的日期——办完以后它什么也不剩，
      //   整条拿掉（不然「查看全部」里会多一条没日期的空行）。有日期的照旧只清下次日期，做过的记录留着。
      if (src && !src.date) list.splice(list.indexOf(src), 1);
      // 周期跟着新记录一起往下传，否则下一次补记又回到"算不出来"
      list.unshift({ id: 'r' + Date.now().toString(36), name: name, date: today, next: next, note: '', cycleDays: Number(src && src.cycleDays) || 0 });
      d.health[listKey] = list;
    });
    if (!found) { this._rebuildBench(); wx.showToast({ title: '这件刚在别处改过了，看看最新的', icon: 'none' }); return; }
    try { wx.vibrateShort({ type: 'light' }); } catch (e2) {}
    this._rebuildBench();
    // 把算好的日子说出来——这一句就是这个功能的全部价值，不说等于没做。
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(next || '');
    wx.showToast({
      title: m ? ('记好了 · 下次 ' + Number(m[2]) + '月' + Number(m[3]) + '日') : '记好了',
      icon: 'none',
    });
    track('bench_due_done', { petId: pet.id, kind: item.dueKind, hasNext: m ? 1 : 0 });
  },
  // 这只宠物几个月大：生日优先，其次年龄文本；都算不出返回 null（＝按成年口径估，绝不瞎猜）。
  //   与 petdata 页 petAgeMonths 同口径——那边是页面内私有函数，这里只需要生日这一支。
  //   取值顺序＝本地镜像优先、服务器档案兜底，与 bench-blocks 各 resolver 同一套（本地可能有
  //   还没同步上去的改动）。⚠️ 服务器那份在 this._serverProfile（不是 pet.profile——
  //   this.data.pet 上没有 profile 这个字段，写成那样会永远取不到、静默回落成年口径）。
  _petAgeMonths() {
    const pet = this.data.pet || {};
    const b = ((store.getPetData(pet.id) || {}).basic) || {};
    const bd = b.birthday || (this._serverProfile && this._serverProfile.birthday) || '';
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(bd || ''));
    if (!mm) return null;
    const born = new Date(Number(mm[1]), Number(mm[2]) - 1, Number(mm[3]));
    const now = new Date();
    const months = (now.getFullYear() - born.getFullYear()) * 12 + (now.getMonth() - born.getMonth())
      - (now.getDate() < born.getDate() ? 1 : 0);
    return months >= 0 ? months : null;
  },
  //   人一直待在首页。写入格式与档案页 formToRecord/_meta 完全一致（同一条 weights 列表，
  //   两边都要能读能改），走 petRecords 那套三道保护。
  onBenchToolPick(e) {
    const pet = this.data.pet;
    if (this.data.isDemo || !pet || !pet.id) return;
    const d0 = e.detail || {};
    if (d0.type !== 'weight') return;
    // 单位跟着物种走：仓鼠/鸟/爬宠这些按克存，按公斤存会被取整抹掉精度（见 field-chips 体重那节）
    const unit = fieldChips.weightUnitFor(pet.species || '');
    const value = fieldChips.roundWeight(benchUtil.weightFromPick(d0.value, unit), unit);
    if (!(value > 0)) { wx.showToast({ title: '体重要大于 0 哦', icon: 'none' }); return; }
    const today = benchUtil.todayStr();
    petRecords.mutate(pet.id, (d) => {
      d.health = d.health || {};
      const list = (d.health.weights || []).slice();
      // 同一天再称一次＝改写今天那条，不堆两条（跟档案页「一天一条」的直觉一致）
      const i = list.findIndex((r) => r && r.date === today);
      const rec = { id: (i >= 0 && list[i].id) || ('w' + Date.now().toString(36)), value: value, unit: unit, date: today,
        source: 'user', verified: false, updatedAt: today };
      if (i >= 0) list[i] = rec; else list.unshift(rec);
      d.health.weights = list;
    });
    try { wx.vibrateShort({ type: 'light' }); } catch (e2) {}
    this._rebuildBench();
    wx.showToast({ title: '记下啦 · ' + value + unit, icon: 'none' });
    track('bench_weight_pick', { petId: pet.id, value: value });
  },
  // 浏览态点一格工具块（点的是卡片本身，不是那两颗 ± 按钮——它们 catchtap 掉了不会走到这）：
  //   ① dial（TA 的医院填过电话）→ 一键拨号。红线要求"问兽医"只做常驻拨号出口、不做触发式提示。
  //      也很不好用」——以前只传 view，落在概览页还得自己再找一次「称一次体重」。现在点下去
  //      就是表单，填完保存正好停在对应详情页看见刚记的那条。
  //   ③ 只有 view → 跳去看详情（有到期项的「接下来」、已有几种药的「在吃的药」属于这类）。
  onBenchTapBlock(e) {
    const pet = this.data.pet;
    if (this.data.isDemo || !pet || !pet.id) return;
    const type = e.detail && e.detail.type;
    const item = (this.data.benchBlocks || []).find((b) => b && b.type === type);
    if (!item) return;
    if (item.dial) { wx.makePhoneCall({ phoneNumber: item.dial, fail: () => {} }); return; }
    const q = [];
    // 健康类的格子指向的是 hdue/hcond/habout 三个独立分页，不再全落进 view=health
    //   （2026-07-31，见 petdata.js onLoad 里 VIEWS 那段注释）。
    if (item.view) q.push('view=' + item.view);
    if (item.add) q.push('add=' + item.add);
    wx.navigateTo({ url: '/pages/petdata/petdata' + (q.length ? ('?' + q.join('&')) : '') });
    track('bench_block_open', { petId: pet.id, type: type || '', add: item.add || '' });
  },
  // 浏览态长按任意一格 → 掀开工作台装修态（照 iOS 桌面那套手感）。已经在别的装修态就什么都不做，
  //   互斥由 editingZone 三态本身保证（坑3）。
  onBenchRequestEdit() {
    if (this.data.editingZone || this.data.isDemo) return;
    lightTap();
    this._enterBenchEdit();
  },
  _enterBenchEdit() {
    const pet = this.data.pet;
    if (!pet || !pet.id) return;
    // 起手若还没存过布局：把当前默认摆法定格存下来，往后就按这份走（见 bench-blocks.js 存储演进）。
    //   🔁 排 bug 4-1（2026-10-13）：要按完整的摆法存——浏览态的 benchBlocks 已经把「接下来」（due）拿出去单独画了，
    //   以前拿它定格，第一次点「编辑」就把「接下来」整块存没了。
    if (!store.getBenchLayout(pet.id)) store.setBenchLayout(pet.id, benchUtil.resolveBench(pet.id, this._serverProfile, pet.species || '').map((b) => b.type));
    // friendView 显式带 false：工作台装修态不是朋友视角（进来前必然是浏览态、本来就是 false，
    //   写出来是为了守住"editingZone 一改 friendView 必须跟着"这条约束，别留定时炸弹）。
    this.setData({ editingZone: 'bench', friendView: false, benchAddTiles: benchUtil.availableToAdd(pet.id) });
    this._rebuildBench();
    track('bench_decorate_enter', { petId: pet.id });
  },
  // 装修态右上角「完成」：跟主页块「改好了」同一个意思，工作台不需要整页转场(不动舞台/白卡其它区)，
  //   所以没有 sheetFading/scrollTop 那套——摆法本来就边摆边存，这颗按钮只是退出装修态。
  onBenchDone() {
    this.setData({ editingZone: '', friendView: false, benchDragging: false });
    this._rebuildBench();
    track('bench_decorate_done', { petId: (this.data.pet && this.data.pet.id) || '' });
  },
  // 组件里正在拖拽/改大小 → 锁外层滚动（跟主页块各自一个开关，见 data.benchDragging 注释，坑2）。
  onBenchDragState(e) { this.setData({ benchDragging: !!(e.detail && e.detail.dragging) }); },
  // 组件回传新摆法（顺序）：工具块没有 postId/link 那类内容字段要带回来，直接落一份类型顺序。
  onBenchBlocksChange(e) {
    const pet = this.data.pet;
    if (!pet || !pet.id) return;
    const types = ((e.detail && e.detail.blocks) || []).map((b) => b.type).filter(Boolean);
    store.setBenchLayout(pet.id, types);
    this._rebuildBench();
  },
  // 组件请求删块：从布局里剔掉，且永久记进「删过的类型」——刀4 的自动上台会跳过它（不会自己回来）。
  onBenchBlockDelete(e) {
    const pet = this.data.pet;
    const type = e.detail && e.detail.id; // 工具块 id 恒等于 type，见 bench-blocks.js
    if (!pet || !pet.id || !type) return;
    const types = (store.getBenchLayout(pet.id) || []).filter((t) => t !== type);
    store.setBenchLayout(pet.id, types);
    store.markBenchRemoved(pet.id, type);
    this._rebuildBench();
    this.setData({ benchAddTiles: benchUtil.availableToAdd(pet.id) });
    track('bench_block_delete', { petId: pet.id, type });
  },
  // 尾格点击：「sugg:类型」＝命中一条建议，一步加上（命中即停，不需要二次确认——建议本来
  //   就是「点了就是要」）；「add」＝全不命中时的通用兜底，掀开装修态自己挑。
  onBenchTailTap(e) {
    const key = e.detail && e.detail.key;
    // 'all' 那一格已挪出网格、改成下方的 .bench-all 文字链（见 _rebuildBench 注释），这里不再有它
    if (key === 'add') { this._enterBenchEdit(); return; }
    if (key && key.indexOf('sugg:') === 0) {
      this._addBenchType(key.slice(5));
      track('bench_sugg_hit', { petId: (this.data.pet && this.data.pet.id) || '', type: key.slice(5) });
    }
  },
  // 装修态常驻的横滑加块条（复用主页块 .deco-add 同一套交互，只是候选来自 bench-blocks.js
  //   availableToAdd——过滤逻辑跟主页块相反：不看有没有数据，只看有没有已经摆上去，见该文件抬头注释）。
  onBenchAddPick(e) {
    const type = e.currentTarget.dataset.type;
    if (this._addBenchType(type)) track('bench_block_add', { petId: this.data.pet.id, type });
  },
  //   走档案页现成的「记一次护理」表单（存进 health.cares），存完首页多一格只看这个名字的（utils/bench-blocks.js care:<名字>）。
  onBenchAddOwn() {
    const pet = this.data.pet;
    if (!pet || !pet.id) return;
    track('bench_block_add', { petId: pet.id, type: 'care_own' });
    wx.navigateTo({ url: '/pages/petdata/petdata?view=hdue&add=care&own=1' });
  },
  // 把一个类型加进工作台布局（手动加/建议命中 共用）：已经在布局里就什么都不做（幂等）。
  _addBenchType(type) {
    const pet = this.data.pet;
    if (!pet || !pet.id || !type) return false;
    const cur = store.getBenchLayout(pet.id) || [];
    if (cur.indexOf(type) >= 0) return false;
    store.setBenchLayout(pet.id, cur.concat([type]));
    this._rebuildBench();
    if (this.data.editingZone === 'bench') this.setData({ benchAddTiles: benchUtil.availableToAdd(pet.id) });
    return true;
  },
  // 可加的「主页内容」格子：availableAddTypes 已过滤"有内容且未放过"，末尾恒挂一格照片(没日常照也能进选图弹层去发一条)。
  //   顺带把可选的日常照存进 _addBlockPhotos，供加块弹层/内联小样共用。
  _addContentTiles() {
    const ctx = this._blockCtx();
    const types = petBlocks.availableAddTypes(ctx, this.data.homeLayout);
    const placed = {};
    (this.data.homeLayout || []).forEach((b) => { if (b && b.type === 'photo' && b.postId) placed[b.postId] = true; });
    this._addBlockPhotos = (this.data.dailyPosts || []).filter((p) => p && p.id && p.images && p.images[0] && !placed[p.id]);
    const ICON = petBlocks.ICON;
    // 加块格子的名字＝软光主页视觉稿上的块名（与块左上角小标签同一套说法，别一处叫「宣言」一处叫「悄悄话」）
    const SHORT = { declaration: '一句悄悄话', persona: '性格名片', mood: '今天心情', tags: 'TA 的小标签', photo: '照片故事' };
    // 拟人化副标：说的是「这一面点亮了，朋友会认识 TA 的什么」，不是「你还差几项没填」。
    const HINT = {
      declaration: '替 TA 说句心里话',
      persona: 'TA 是什么样的小性子',
      mood: 'TA 今天心情怎么样',
      tags: '朋友一眼记住 TA 的几个词',
      photo: 'TA 最好看的那一张',
    };
    // 小样带真内容预览：性格显 TA 自己的代号、心情显今天那个词、照片显第一张日常，
    //   让人点之前就看得见"点亮以后长什么样"，而不是对着一个抽象图标猜。
    const thumb = (this._addBlockPhotos[0] && this._addBlockPhotos[0].images && this._addBlockPhotos[0].images[0]) || '';
    const deco = (t) => ({
      code: t === 'persona' ? (this.data.personaType || '') : '',
      word: t === 'mood' ? (this.data.moodWord || '') : '',
      thumb: t === 'photo' ? thumb : '',
    });
    const content = types.map((o) => Object.assign(
      { type: o.type, label: SHORT[o.type] || o.label, hint: HINT[o.type] || '', icon: ICON[o.type] || ICON.declaration },
      deco(o.type),
    ));
    content.push(Object.assign({ type: 'photo', label: SHORT.photo, hint: HINT.photo, icon: ICON.photo }, deco('photo')));
    return content;
  },
  // 首次进房算展示块：官方试玩房无布局 → 给套默认摆法（只读展示、不落库）；真实宠物用自己的布局
  _initBlocks() {
    let layout = this.data.homeLayout || [];
    if (this.data.isDemo && !layout.length) {
      layout = petBlocks.defaultLayout(this._blockCtx());
      this.setData({ homeLayout: layout });
    }
    this._rebuildBlocks();
  },
  // ── 主页四态流转（2026-07-29 真机反馈后重做）──────────────────────────────
  //   首页 ──点主页行──▶ 没摆过：直接进【编辑】／摆过：先进【朋友预览】
  //   朋友预览 ──「编辑」──▶【编辑】 ──「改好了」──▶ 回【朋友预览】(先看一眼成果) ──返回──▶ 首页
  //   任何一态左上角都有返回箭头，不会把人困住（见 wxml .hc-back）。
  //
  // 统一切态：淡出 → 换数据 → 淡入。白卡内容在这几态之间大幅增减（工作台/动态/谁能看到/
  //   主按钮整块隐现），不做成原地消失/暴增（220ms，见 pet.wxss .petroom）。
  _switchZone(zone, after) {
    this.setData({ sheetFading: true });
    clearTimeout(this._sheetFadeTimer);
    this._sheetFadeTimer = setTimeout(() => {
      this.setData({
        editingZone: zone,
        friendView: zone === 'card' || zone === 'cardPreview',
        blocksDragging: false,
        scrollTop: 0,
        sheetFading: false,
      });
      this._rebuildBlocks(); // keepEmpty 跟着 editingZone 走：只有真编辑态才留占位空块
      this._rebuildBench();
      if (zone === 'card' || zone === 'cardPreview') this._loadPublicAge(); // 朋友视角那行的年龄只认公开接口给的
      if (after) after();
    }, 130);
  },
  // 点白卡上那行主页入口：
  //   从没摆过 → 直接进编辑态（第一次就让人对着一张空主页"预览"没有意义，是在浪费一步）
  //   已经摆过 → 先看朋友视角，想改再点「编辑」
  onOpenCard() {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    // 2026-08-08 起唯一调用方＝舞台右上角那颗「装修」圆钮（白卡上那行主页入口已撤）
    track('decorate_tap', { petId: (this.data.pet && this.data.pet.id) || '' });
    // 坑3（互斥）：工作台还在装修态时点主页行——不能直接改写 editingZone（那样工作台的装修 UI
    //   没退出就悄悄消失），但也不能静默不响应（点了没反应＝以为坏了）。正解是先规规矩矩地
    //   收掉工作台装修态，再走下面的正常流程。
    if (this.data.editingZone === 'bench') this.onBenchDone();
    if ((this.data.homeLayout || []).length || this._cardTouched()) {
      // 摆过又全删光的人也走预览：那一态有「朋友现在还看不到什么 / 点编辑给 TA 添几笔」的如实空态，
      //   比二话不说把他推回编辑器、再铺一遍他刚删掉的默认摆法要诚实（P2-14）。
      this._switchZone('cardPreview');
      track('card_preview_enter', { petId: (this.data.pet && this.data.pet.id) || '' });
      return;
    }
    this._enterCardEdit();
  },
  // 舞台右侧「改资料」→ 朋友会看到的那张主页，内容都在那一页填（2026-08-08 定版）。
  //   取代了原来顶栏那颗调色板圆钮＋整页换态的「装修」。为什么不再做装修、为什么入口在这儿，
  //   见 pet.wxml .hc-edit-btn 与 pages/card-edit/card-edit.js 抬头。
  // 「装修」面板里那几行 → 直接就地干活，人不离开这一页。
  //      根子就是"点一下就被丢到另一个界面、还得自己找路回来"。这几件事宠物房里本来就有
  //      就地编辑的家——标签弹半屏、写字去写字页（本页零原生输入控件的老规矩，绕不开）、
  //      性格进性格报告——直接复用，比再造一页更少一层跳转，也不会两处维护同一批字段而漂移。
  //   ⚠️ 先把面板收起来：不收的话，弹出来的标签半屏会盖在装修面板上，两层浮层叠着；
  //      写字页返回时装修面板也还在，看着像没退出去。
  //   pages/card-edit 本轮保留但没有入口了（同 friendView 那套）——先跑一版再决定清不清。
  onEditCard(e) {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    const go = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.go) || '';
    track('card_edit_tap', { petId: (this.data.pet && this.data.pet.id) || '', from: go });
    this.setData({ showScene: false });
    switch (go) {
      case 'tags': this._openTagsEdit(); break;
      case 'declaration': this._openFieldEdit('declaration', '一句悄悄话', '替 TA 说一句，如「晒太阳，是我今天的大事」', 30); break;
      case 'bio': this._openFieldEdit('bio', '灵魂小传', '如「怕打雷却敢偷袜子，头上的小鸭伙伴从不离开」', 60); break;
      case 'persona': this.onOpenPersona(); break;
      default: break;
    }
  },
  onCardEdit() { this._enterCardEdit(); },          // 预览态「继续装修」
  // 这只宠物的主页「摆过没有」。🔴 P2-14：不能用 homeLayout.length 当判据——那把「用户一块块删光」
  //   和「从没摆过」当成了同一件事，于是系统默认摆法自己回来、还跟着落库到后端＝用户没动手却替他写了数据。
  //   判据两条：本地摆过一次就记的标记（见 _saveHomeLayout）+ 服务器上本来就有非空布局（老用户/换设备兜底）。
  //   ⚠️ 已知缺口：换设备 + 服务器布局为空（正是"删光"那一种）时读不到本地标记，默认摆法仍会回来一次。
  //      彻底解决要后端给 pets 加一个「主页摆过了」的标记位，见交付说明的 concerns。
  _cardTouched() {
    const pid = (this.data.pet && this.data.pet.id) || '';
    if (!pid || this.data.isDemo) return false;
    if (Array.isArray(this.data.pet.homeLayout) && this.data.pet.homeLayout.length) return true;
    try { return !!wx.getStorageSync('mm_card_touched_' + pid); } catch (e) { return false; }
  },
  _enterCardEdit() {
    let layout = this.data.homeLayout || [];
    if (!layout.length && !this._cardTouched()) layout = petBlocks.defaultLayout(this._blockCtx());
    this.setData({ homeLayout: layout });
    this._switchZone('card', () => track('home_decorate_enter', { petId: (this.data.pet && this.data.pet.id) || '' }));
  },
  //   改完得能立刻看见「朋友碰一下会看到什么」，不然改了半天不知道改成了什么样。
  onCardDone() {
    this._flushSaveHomeLayout(true);
    this._switchZone('cardPreview');
    track('home_decorate_done', { petId: (this.data.pet && this.data.pet.id) || '' });
  },
  // 左上角返回：编辑态 → 退回预览（等同「改好了」，也要落库）；预览态 → 回首页
  onFriendViewBack() {
    // 家人视角（2d·Seg D）：这一态不是主人的装修预览，返回就是走开——有上一页回上一页，没有回首页。
    if (this.data.familyView) {
      try { wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/home' }) }); } catch (e) { wx.reLaunch({ url: '/pages/home/home' }); }
      return;
    }
    if (this.data.editingZone === 'card') { this.onCardDone(); return; }
    this._switchZone('');
  },
  // 布局自动落库：拖拽/加/删/换图 边操作边存，退出装修不用等——小程序拦不住系统返回手势
  //   (Android 物理返回键/iOS 侧滑)，只能弹一个系统确认对话框，而本项目禁弹窗打扰，
  //   所以「每次改动都落库」是唯一保证不丢数据的办法。debounce 800ms 避免拖拽连续触发时狂发请求；
  //   退出装修/关键动作(上传照片)改走 flush，不等 800ms、也不用怕和 debounce 撞车(flush 先清定时器)。
  _scheduleSaveHomeLayout() {
    clearTimeout(this._saveLayoutTimer);
    this._saveLayoutTimer = setTimeout(() => { this._saveLayoutTimer = null; this._saveHomeLayout(); }, 800);
  },
  // userInitiated：这次 flush 是不是用户刚点了「改好了」/「保存」这类明确动作（决定没存上要不要当场说）
  _flushSaveHomeLayout(userInitiated) {
    clearTimeout(this._saveLayoutTimer);
    this._saveLayoutTimer = null;
    this._saveHomeLayout({ userInitiated: !!userInitiated });
  },
  // 组件里正在拖拽/改大小 → 锁外层滚动，别跟手打架
  onBlocksDragState(e) { this.setData({ blocksDragging: !!(e.detail && e.detail.dragging) }); },
  // 组件只认「怎么摆」，不碰 postId/link 内容——按类型把这些内容字段从旧布局里带回来（换位/改大小/落库都要经这个，不然会丢内容）。
  _blockExtraFields(b) {
    if (!b) return {};
    if (b.type === 'photo') return b.postId ? { postId: b.postId } : {};
    if (b.type === 'link') return { platform: b.platform, label: b.label, value: b.value };
    return {};
  },
  // 组件回传新摆法(顺序/尺寸)：按 id 把原布局的内容字段(postId/链接内容)带回来（组件是纯展示、不碰这些）
  onBlocksChange(e) {
    const arr = (e.detail && e.detail.blocks) || [];
    const oldById = {};
    (this.data.homeLayout || []).forEach((b) => { if (b && b.id) oldById[b.id] = b; });
    const layout = arr.map((b) => {
      const old = oldById[b.id] || {};
      return Object.assign({ id: b.id, type: b.type, size: b.size || 's11' }, this._blockExtraFields(old));
    });
    this.setData({ homeLayout: layout });
    this._rebuildBlocks();
    this._scheduleSaveHomeLayout();
  },
  // 组件请求删块：从布局里剔掉该 id
  onBlockDelete(e) {
    const id = e.detail && e.detail.id;
    if (!id) return;
    const layout = (this.data.homeLayout || []).filter((b) => b.id !== id);
    this.setData({ homeLayout: layout });
    this._rebuildBlocks();
    this._scheduleSaveHomeLayout();
  },
  // 组件请求加块：弹「有内容可加」的类型列表（照片单独选一张日常）
  // 加块选择器：自绘「分类图标网格」底部弹层(替代原生 action sheet 的纯文字菜单)。
  //   主页内容格 = 现有可加的内容型(宣言/性格/心情/标签，availableAddTypes 已过滤"有内容且未放过") + 一张日常照片；
  //   主页链接格 = LINK_PLATFORMS 五个平台(恒可加、允许多个)，色块+简称徽标不用商标 logo。
  onBlockAdd() {
    this.setData({ showAddBlock: true, addContentTiles: this._addContentTiles(), addLinkTiles: petBlocks.LINK_PLATFORMS });
  },
  closeAddBlock() { this.setData({ showAddBlock: false }); },
  onAddBlockPick(e) {
    const type = e.currentTarget.dataset.type;
    this.setData({ showAddBlock: false });
    if (!type) return;
    if (type === 'photo') { this._pickPhotoBlock(this._addBlockPhotos || []); return; }
    this._appendBlock(type, type === 'declaration' ? 's21' : 's11');
  },
  onAddBlockLink(e) {
    this.setData({ showAddBlock: false });
    this._openLinkEdit({ platform: e.currentTarget.dataset.key || 'xhs' });
  },
  // 选照片走自绘缩略图网格弹层(替代原生 action sheet)。加新照片块 = 'add' 模式。
  //   还一张日常照都没有 → 别弹一个只有「传新的」的空弹层，直接开相册（少一次点击，见 _pickCardPhoto）。
  _pickPhotoBlock(photos) {
    const list = photos || [];
    if (!list.length) { this._pickCardPhoto('add', ''); return; }
    this._openPhotoPick(list, 'add', '');
  },
  // 加块选图 / 换图 共用：photos=[{id,images,text}]，mode='add'|'edit'，blockId=改图时的目标块。
  _openPhotoPick(photos, mode, blockId) {
    this.setData({
      showPhotoPick: true,
      photoPickMode: mode,
      photoPickBlockId: blockId || '',
      photoPickList: photos.map((p) => ({ id: p.id, img: p.images[0], text: p.text || '' })),
    });
  },
  closePhotoPick() { this.setData({ showPhotoPick: false }); },
  //   带上当前是「加一块」还是「换这一块的图」，传完直接落到对的位置。
  onPhotoPickAddNew() {
    const mode = this.data.photoPickMode || 'add';
    const blockId = this.data.photoPickBlockId || '';
    this.setData({ showPhotoPick: false });
    this._pickCardPhoto(mode, blockId);
  },
  onPhotoPick(e) {
    const id = e.currentTarget.dataset.id;
    const mode = this.data.photoPickMode;
    const blockId = this.data.photoPickBlockId;
    this.setData({ showPhotoPick: false });
    if (!id) return;
    if (mode === 'edit' && blockId) {
      const layout = (this.data.homeLayout || []).map((b) => (b.id === blockId ? Object.assign({}, b, { postId: id }) : b));
      this.setData({ homeLayout: layout });
      this._rebuildBlocks();
      this._scheduleSaveHomeLayout();
    } else {
      this._appendBlock('photo', 's11', id);
    }
  },
  _appendBlock(type, size, postId) {
    const id = 'b' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    const entry = { id, type, size: size || 's11' };
    if (postId) entry.postId = postId;
    const layout = (this.data.homeLayout || []).concat([entry]);
    this.setData({ homeLayout: layout });
    this._rebuildBlocks();
    this._scheduleSaveHomeLayout();
  },

  // ── 主页照「相册直传」：点一下 → 系统相册 → 确认卡 → 就地上传送审 → 直接摆上主页 ────────────────
  //   🔒 红线一条没松：照片照旧走 media/upload(post_image=公开+送内容安全) + 建一条真实动态拿 postId，
  //      访客主页仍按「帖属于这只宠物 + 首图过审」白名单取图（api/pet/public.js resolveHomeLayout）。
  //      变的只是主人在哪一步操作，不是「照片凭什么能公开」。
  _pickCardPhoto(mode, blockId) {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    const pet = this.data.pet || {};
    if (!pet.id) { wx.showToast({ title: '主页还在同步，稍等一下再试', icon: 'none' }); return; }
    this._cardPhotoMode = mode || 'add';        // 'add'=加一块照片 / 'edit'=换掉某块的图
    this._cardPhotoBlockId = blockId || '';
    // ⚠️ sourceType 只给 album：两个来源时微信会先弹一张「拍摄 / 从手机相册选择」的系统选择表 = 又多一步。
    wx.chooseMedia({
      count: 1, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album'],
      success: (res) => {
        const f = (res.tempFiles || [])[0];
        if (!f || !f.tempFilePath) return;
        let agreed = false;
        try { agreed = !!wx.getStorageSync('mm_agreed_community'); } catch (e) {} // 同意过一次 → 默认勾好（同发布页口径）
        this.setData({ showCardPhoto: true, cardPhotoSrc: f.tempFilePath, cardPhotoAgreed: agreed, cardPhotoBusy: false });
        track('card_photo_pick', { petId: pet.id, mode: this._cardPhotoMode });
      },
    });
  },
  closeCardPhoto() { if (!this.data.cardPhotoBusy) this.setData({ showCardPhoto: false, cardPhotoSrc: '' }); },
  onCardPhotoAgain() {
    if (this.data.cardPhotoBusy) return;
    this.setData({ showCardPhoto: false });
    this._pickCardPhoto(this._cardPhotoMode, this._cardPhotoBlockId);
  },
  onCardPhotoAgree() { if (!this.data.cardPhotoBusy) this.setData({ cardPhotoAgreed: !this.data.cardPhotoAgreed }); },
  onOpenPolicy() { wx.navigateTo({ url: '/pages/policy/policy' }); },
  onCardPhotoConfirm() {
    if (this.data.cardPhotoBusy) return;
    // 合规红线：公开内容发布前显式同意（这里只是把发布页那一勾搬到了确认卡上，没有省掉）
    if (!this.data.cardPhotoAgreed) { wx.showToast({ title: '勾一下同意就能摆上去～', icon: 'none' }); return; }
    const src = this.data.cardPhotoSrc;
    if (!src) { this.setData({ showCardPhoto: false }); return; }
    try { wx.setStorageSync('mm_agreed_community', 1); } catch (e) {} // 记住已同意 → 下次默认勾好、不再问第二遍
    this._uploadCardPhoto(src);
  },
  // 压图 → 上传送审 → 建帖拿 postId → 摆上主页。压图/上传两段与「换背景」同一套（_shrinkForUpload + 云通道），
  //   故失败诊断共用 _uploadErrInfo：同样绝不静默吞错，留真实原因 + 分类暖提示 + 瞬时抖动自动重试一次。
  _uploadCardPhoto(tempPath, _retried) {
    const pet = this.data.pet || {};
    this.setData({ cardPhotoBusy: true });
    wx.showLoading({ title: '上传中…', mask: true });
    this._shrinkForUpload(tempPath)
      .then((r) => api.uploadPostImage(pet.id, r.dataUrl)
        .then((rr) => ({ rr, kb: r.kb }))
        .catch((e) => { try { if (e && e._kb == null) e._kb = r.kb; } catch (_) {} throw e; })) // 把上传体积贴到错误上
      .then(({ rr, kb }) => {
        const url = rr && rr.url;
        if (!url) throw new Error('empty-url');
        // 内容安全闸（微信审核 3.2 整改）：主页上的照片朋友都看得到＝对外发布，先等判定再建帖。
        //   违规 → 弹窗提示用户，帖子根本不建、主页上也不会出现这一块。
        return imgCheck.gate(rr && rr.checkId).then((ok) => {
          if (!ok) {
            try { track('photo_blocked', { petId: pet.id || '', stage: 'card_photo' }); } catch (e) {}
            this.setData({ showCardPhoto: false, cardPhotoSrc: '', cardPhotoBusy: false });
            return null;
          }
          // 建一条真实动态：主页 photo 块只存 postId，访客端凭它按白名单取图。文字留空（这就是一张照片，不逼人写字）。
          return api.publishPost({
            petId: pet.id, title: '', images: [url], text: '', tags: [],
            agreePublic: true, agreeSensitive: true, // 合规双同意＝确认卡那一勾；服务端同样校验
          }).then((pr) => ({ url, kb, post: (pr && pr.post) || {} }));
        });
      })
      .then((carried) => {
        if (!carried) return; // 上一步被内容安全闸拦下（用户已看到提示），到此为止
        const { url, kb, post } = carried;
        const postId = post.id;
        if (!postId) throw new Error('empty-post');
        const reviewing = post.status === 'reviewing'; // 正式对外后含图要等微信图审回调；软启动期直接可见
        // 先把这条塞进本地日常：块的图从 dailyPosts 取 → 摆上就看得见，不用等下次拉取（下次以服务端为准）
        this._setDaily([{ id: postId, petId: pet.id, images: [url], text: '', status: post.status || 'public', imgApproved: !reviewing }]
          .concat(this.data.dailyPosts || []));
        if (this._cardPhotoMode === 'edit' && this._cardPhotoBlockId) {
          const layout = (this.data.homeLayout || []).map((b) => (b.id === this._cardPhotoBlockId ? Object.assign({}, b, { postId }) : b));
          this.setData({ homeLayout: layout });
          this._rebuildBlocks();
        } else {
          this._appendBlock('photo', 's11', postId);
        }
        this._flushSaveHomeLayout(true); // 摆上就立刻存住(不等 800ms 防抖)：别让刚传的照片因为没点「改好了」就白传了
        wx.hideLoading();
        this.setData({ showCardPhoto: false, cardPhotoSrc: '', cardPhotoBusy: false });
        track('card_photo_upload', { petId: pet.id || '', mode: this._cardPhotoMode, reviewing: reviewing ? 1 : 0, kb: kb || 0 });
        wx.showToast({ title: reviewing ? '摆上啦，过审后朋友就能看到' : '摆上主页啦', icon: 'none', duration: 2200 });
      })
      .catch((err) => {
        const info = this._uploadErrInfo(err);
        if (!_retried && info.transient) { // 云通道闪断/冷启动 → 自动重试一次（保持 loading，用户无感）
          try { track('card_photo_upload_retry', { petId: pet.id || '', err: info.sig.slice(0, 90) }); } catch (e) {}
          setTimeout(() => this._uploadCardPhoto(tempPath, true), 900);
          return;
        }
        wx.hideLoading();
        this.setData({ cardPhotoBusy: false });
        console.error('[card_photo] 主页照上传失败:', info.code, info.raw, info.kb + 'KB', err);
        try { track('card_photo_upload_fail', { petId: pet.id || '', err: info.sig.slice(0, 90), retried: _retried ? 1 : 0 }); } catch (e) {}
        const MSG = {
          toobig: '这张图有点大，换张小一点的再试试',
          notfound: '主页还在同步，稍等一下再摆一次就好',
          server: '服务器开小差了，稍等一下再摆一次',
          auth: '登录状态断了一下，退出重进小程序就好',
          read: '这张图没读出来，换一张相册里的照片试试',
          network: '网络好像不太稳，换个网络再试一次',
        };
        if (info.kind === 'notfound') this.loadPet(false);
        // 后端把话说清楚了（例如内容审核没过）→ 原样温柔转达，别用兜底句盖掉真原因
        const msg = MSG[info.kind] || (/[一-龥]/.test(info.raw) ? info.raw : '这张照片没能摆上去，稍后再试一次');
        wx.showModal({ title: '照片没摆上去', content: msg, showCancel: false, confirmText: '知道了' });
      });
  },
  // ── 主页内容写服务器的唯一入口（P2-11）───────────────────────────────────────
  //   🔴 以前每一处都是 api.updatePet(...).catch(() => {})：服务器没存上，界面照样说「改好啦」，
  //      用户对着一个假的成功状态，换设备/清缓存那天才发现全没了。统一收到这里：
  //        · userInitiated（他刚点了保存/确认/选择）→ 当场温柔说一句这次没存上，别骗他；
  //        · 后台防抖自动保存 → 不打扰，攒成待补推，onShow 回到这页、onUnload 走之前各补一次。
  //   ⚠️ 待补推只留在内存、不写 storage：把旧字段留到下次冷启动再 replay，可能盖掉别处已经改新的值
  //      （和 _mergeLocalEdits 抬头写的 stale 合并坑同一类）。本地 store.setMyPet 那份照旧写，
  //      所以界面不会丢东西，丢的只是"服务器上也有一份"。
  //   ⚠️ 逐字段编号（seq/_saveAck）不是装饰：弱网下两次保存可能乱序回来——先发的那次慢慢超时失败、
  //      后发的那次已经成功了。不比编号就会把**旧值**攒进待补推、回头再推上去盖掉新的。
  //   永远 resolve（true=服务器收下了 / false=没收下），调用方不用再写 catch。
  //   petroom-8（2026-09-19）：被内容检查拦下（422 content_blocked，且不是检测服务自己不通）是另一回事——
  //      再补推一万次也过不了：不进待补推、如实说「换个说法」、页面和本机缓存退回改之前的值
  //      （调用方用 opts.rollback 带进来；补推那条路没带，就回服务器上的值），不然主人看着是新的、朋友那边一直是旧的。
  _updatePet(petId, fields, opts) {
    const o = opts || {};
    if (!petId || this.data.isDemo) return Promise.resolve(false);
    const names = Object.keys(fields || {});
    const seq = (this._saveSeq = (this._saveSeq || 0) + 1);
    const ack = (this._saveAck = this._saveAck || {});
    const sent = (this._saveSent = this._saveSent || {}); // 每个字段最后一次是哪一发：回滚只回「后面没人再改过」的字段
    names.forEach((n) => { sent[n] = seq; });
    return api.updatePet(petId, fields)
      .then(() => {
        names.forEach((n) => { if (seq > (ack[n] || 0)) ack[n] = seq; });
        const p = this._pendingSave;
        if (p && p.petId === petId) {
          // 只清「不比这次新」的待补推；比这次还新的失败值留着，别当成已经存上了
          names.forEach((n) => { if ((p.seq[n] || 0) <= seq) { delete p.fields[n]; delete p.seq[n]; } });
          if (!Object.keys(p.fields).length) this._pendingSave = null;
        }
        return true;
      })
      .catch((e) => {
        const msg = (e && (e.errMsg || e.error || e.message)) || '网络异常';
        console.warn('[pet] 没写上服务器:', o.key || names.join(','), msg);
        try { track('pet_save_fail', { petId: petId, key: o.key || '', err: String(msg).slice(0, 90) }); } catch (err) {}
        if (this._isContentBlocked(e)) { this._onSaveBlocked(petId, fields, seq, o); return false; }
        if (!this._pendingSave || this._pendingSave.petId !== petId) this._pendingSave = { petId: petId, fields: {}, seq: {} };
        const p = this._pendingSave;
        names.forEach((n) => {
          if ((ack[n] || 0) > seq) return;            // 这个字段已经有更晚的一次存成功了 → 旧值丢掉
          if ((p.seq[n] || 0) > seq) return;          // 待补推里已经是更新的值
          p.fields[n] = fields[n];
          p.seq[n] = seq;
        });
        if (!Object.keys(p.fields).length) this._pendingSave = null;
        if (o.userInitiated) wx.showToast({ title: o.failToast || '这次没存上，网络好点会自动补上', icon: 'none', duration: 2400 });
        return false;
      });
  },
  // 是不是「这句话过不了内容检查」——只有它才该停止补推、请用户换个说法（口径同 candidate.js _isTextBlocked）。
  //   ⚠️ 同一个 422 也会盖住「检测服务自己不通 / 被限频」（failClosed / sec_error）：那种过一会儿就好，照旧攒着补推。
  _isContentBlocked(e) {
    if (!e || e.status !== 422) return false;
    const d = (e.data && typeof e.data === 'object') ? e.data : {};
    if (d.failClosed || d.reason === 'sec_error') return false;
    return (e.code || d.code) === 'content_blocked';
  },
  // petroom-8（2026-09-19）：被内容检查拦下的那一发。
  _onSaveBlocked(petId, fields, seq, o) {
    const names = Object.keys(fields || {});
    // ① 待补推里若正排着同一个值（补推那条路发出去的就是它）→ 撤掉；排着的是更早的旧值就留着（那正是要退回去的值）
    const p = this._pendingSave;
    if (p && p.petId === petId) {
      const same = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (err) { return a === b; } };
      names.forEach((n) => { if (n in p.fields && same(p.fields[n], fields[n])) { delete p.fields[n]; delete p.seq[n]; } });
      if (!Object.keys(p.fields).length) this._pendingSave = null;
    }
    if (names.indexOf('homeLayout') >= 0) this._layoutDirty = false; // 被拦的摆法别让 onUnload 再推一次
    // ② 页面和本机缓存退回去：只退「这一发之后没人再改过」的字段。
    //   走丢那份（profile）由 onLostBack 自己退，这里不碰。
    const sent = this._saveSent || {};
    const mine = names.filter((n) => sent[n] === seq && n !== 'profile');
    if (mine.length) {
      if (o.rollback) {
        const back = {};
        mine.forEach((n) => { if (n in o.rollback) back[n] = o.rollback[n]; });
        if (mine.indexOf('tags') >= 0 && 'persona' in o.rollback) back.persona = o.rollback.persona;
        this._applyFieldRollback(petId, back);
      } else {
        this._restoreFieldsFromServer(petId, mine);
      }
    }
    // ③ 如实说：用户刚点的保存 → 请他换个说法；补推时才被拦 → 告诉他那句已经退回原来的了
    if (names.indexOf('profile') >= 0) {
      if (o.userInitiated) wx.showToast({ title: o.failToast || '这次没存上，稍后再试一次', icon: 'none', duration: 2400 });
    } else if (o.userInitiated) {
      wx.showToast({ title: '这句话里有不能用的词，换个说法吧', icon: 'none', duration: 2400 });
    } else if (mine.length) {
      wx.showToast({ title: '有句话没通过检查，先换回原来的了', icon: 'none', duration: 2400 });
    }
  },
  // 把几个字段退回给定的值：本机缓存 + 屏幕上这只（还是同一只的话）+ 舞台第三行 + 主页块。
  _applyFieldRollback(petId, back) {
    if (!back || !Object.keys(back).length) return;
    try { const lp = store.getMyPet(); if (lp && lp.id === petId) store.setMyPet(Object.assign({}, lp, back)); } catch (e) {}
    const cur = this.data.pet;
    if (this._dead || !cur || cur.id !== petId) return;
    const pet = Object.assign({}, cur, back);
    const patch = { pet: pet };
    if (back.homeLayout !== undefined) patch.homeLayout = Array.isArray(back.homeLayout) ? back.homeLayout : [];
    this.setData(patch);
    this.setData(this._introText(pet, this.data.isDemo, this.resolveDisplayPersona(pet, this.data.isDemo)));
    this._rebuildBlocks();
  },
  // 补推那条路被拦时不知道「改之前」是什么 → 回服务器上的值（朋友那边看到的就是它）。拿不到就算了，下次进来 loadPet 会再对一遍。
  _restoreFieldsFromServer(petId, names) {
    api.getMe().then((me) => {
      const sp = me && Array.isArray(me.pets) ? me.pets.find((x) => x && x.id === petId) : null;
      if (!sp) return;
      const norm = this.normalizeServerPet(sp) || {};
      const back = {};
      names.forEach((n) => { if (norm[n] !== undefined) back[n] = norm[n]; });
      if (back.tags !== undefined && norm.persona) back.persona = norm.persona;
      this._applyFieldRollback(petId, back);
    }).catch(() => {});
  },
  // 补推攒下的改动：回到这页(onShow)、离开这页(onUnload)各试一次。不成功就继续攒着，不轰炸、不再提示。
  _retryPendingSave() {
    const p = this._pendingSave;
    if (!p || !p.petId || !p.fields || !Object.keys(p.fields).length) return;
    if (this._retrying) return; // 上一次补推还在路上，别叠着发
    const curId = (this.data.pet && this.data.pet.id) || '';
    // 已经换了一只 → 等切回来再补，绝不在别人的页面上替这只写。
    //   ⚠️ 这句必须在上锁之前（petroom-11，2026-09-19）：以前先上锁再在这里 return、锁没人解，
    //      切过一次宝贝之后，这一页所有没存上的（包括离开时最后那次）都再也不会补推。
    if (curId && curId !== p.petId) return;
    this._retrying = true;
    const fields = Object.assign({}, p.fields);
    // 要过文字检查的字段各发各的（petroom-8）：整批一起发，其中一句被拦，整批都存不上、一直拖住别的改动。
    const groups = [];
    const plain = {};
    Object.keys(fields).forEach((k) => { if (TEXT_CHECKED[k]) groups.push({ [k]: fields[k] }); else plain[k] = fields[k]; });
    if (Object.keys(plain).length) groups.unshift(plain);
    Promise.all(groups.map((g) => this._updatePet(p.petId, g, { key: 'retry' })))
      .then((oks) => {
        this._retrying = false;
        const i = groups.findIndex((g) => 'homeLayout' in g);
        if (i >= 0 && oks[i]) this._layoutDirty = false; // 补推带上了摆法 → 脏标记跟着清，别让 onUnload 再白发一次
      });
  },
  // 落库：本地 store（换设备/秒开兜底）+ 后端 updatePet（前端每次送完整数组，[]=清空）。官方试玩不存。
  //   userInitiated=用户刚点了「改好了」/「保存」这类明确动作 → 没存上要当场说；防抖自动保存则安静补推。
  _saveHomeLayout(opts) {
    const o = opts || {};
    const layout = (this.data.homeLayout || []).map((b) => Object.assign({ id: b.id, type: b.type, size: b.size || 's11' }, this._blockExtraFields(b)));
    const pet = Object.assign({}, this.data.pet, { homeLayout: layout });
    pet._editedAt = Date.now();
    try { store.setMyPet(pet); } catch (e) {}
    this.setData({ 'pet.homeLayout': layout });
    // P2-14：摆过一次(哪怕摆完又全删光)就记一笔——「空」和「从没摆过」从此分得开，
    //   系统默认摆法不会再自己回来、更不会替用户写回后端。
    if (pet.id && !this.data.isDemo) { try { wx.setStorageSync('mm_card_touched_' + pet.id, 1); } catch (e) {} }
    if (pet.id && !this.data.isDemo) {
      this._layoutDirty = true; // 服务器确认收下才清；没清就由 onUnload 再补发一次
      this._updatePet(pet.id, { homeLayout: layout }, {
        key: 'homeLayout', userInitiated: !!o.userInitiated, failToast: '摆法这次没存上，网络好点会自动补上',
      }).then((ok) => { if (ok) this._layoutDirty = false; });
    } else {
      this._layoutDirty = false; // 没有 petId / 官方试玩房：存进本地就算落地，本来就没有服务器这一步
    }
    track('home_decorate_save', { petId: pet.id || '', blocks: layout.length });
  },

  // ── 就地编辑：点某个积木块 → 按 type 弹对应内容编辑面板（统一编辑，不用再跳去独立资料抽屉）──
  //   mood→今日心情轻选(复用) / persona→性格报告页(复用) / declaration·signatureMove→单字段文本面板
  //   / tags→性格标签面板 / photo→换一张日常照。改完写回真实字段 + 落库 + 重拼块(不存快照)。
  onBlockEdit(e) {
    if (this.data.isDemo) { wx.showToast({ title: '这是官方的示例，做一张你自己的吧', icon: 'none' }); return; }
    // 朋友预览态是**只读**的（所见即朋友所见），点块不直接改内容——但也不能毫无反应，
    //   所以顺势进编辑态：想改就在改，语义还是"预览只是看，编辑才是改"，两态不糊在一起。
    if (this.data.editingZone === 'cardPreview') { this._enterCardEdit(); return; }
    const d = e.detail || {};
    const type = d.type;
    if (type !== 'persona' && this._familyReadOnly()) return; // 家人只看性格，不改主页块（排 bug 5-14）
    this._editingBlockId = d.id || '';
    switch (type) {
      case 'mood': this.setData({ showMoodPick: true }); break;
      case 'persona': this.onOpenPersona(); break;
      case 'tags': this._openTagsEdit(); break;
      case 'photo': this._editPhotoBlock(d.id); break;
      case 'link': this._openLinkEdit((this.data.homeLayout || []).find((b) => b && b.id === d.id)); break;
      case 'declaration': this._openFieldEdit('declaration', '一句悄悄话', '替 TA 说一句，如「晒太阳，是我今天的大事」', 30); break;
      case 'signatureMove': this._openFieldEdit('signatureMove', '招牌动作', 'TA 最有代表性的小动作，如「歪头杀」', 20); break;
      case 'bio': this._openFieldEdit('bio', '灵魂小传', '如「怕打雷却敢偷袜子，头上的小鸭伙伴从不离开」', 60); break;
      default: break;
    }
  },
  // 点「链接」块(非装修态，含访客看主页)→ 微信打不开外部链接/App，复制账号名或网址 + 提示去对应 App 打开
  onBlockTapLink(e) {
    // 同 onBlockEdit：预览态点任何块都是「想改」，别在这一态执行"复制链接"这种朋友端的动作
    if (this.data.editingZone === 'cardPreview') { this._enterCardEdit(); return; }
    const d = e.detail || {};
    const b = (this.data.homeLayout || []).find((x) => x && x.id === d.id);
    if (!b || !b.value) return;
    const preset = petBlocks.linkPreset(b.platform);
    wx.setClipboardData({
      data: b.value,
      success: () => wx.showToast({ title: '已复制' + preset.label + '，去 App 里粘贴打开吧', icon: 'none' }),
    });
  },
  // 🔁 排 bug 5-14（2026-10-13）：家人版首页只看不改 TA 的资料（名字 / 一句话 / 标签 / 主页块 / 心情 / 重画）——这些是主人的。
  //   以前家人点名字能进「改名」，改完写进的是自己手机上「我的宠物」那份（store.setMyPet），把自己那只的缓存弄乱；
  //   后台也会拒，但手机上已经乱了。返回 true＝挡下了（顺手说一句）。
  _familyReadOnly() {
    if (!this.data.familyView) return false;
    wx.showToast({ title: 'TA 的资料由主人来改', icon: 'none' });
    return true;
  },
  // 把改动的真实字段落库（本地 store + 后端 updatePet）并重拼装修块。宣言/招牌/标签/心情共用。
  //   返回 _updatePet 的结果（true＝服务器收下了）；还没落库的本地宠物（没 id）只存本机，算存好了。
  _persistPetFields(fields) {
    if (this._familyReadOnly()) return Promise.resolve(false); // 兜底：别把别人家那只写进自己手机的「我的宠物」（排 bug 5-14）
    const prev = this.data.pet || {};
    // 改之前的值记一份：被内容检查拦下时退回去（petroom-8，2026-09-19，见 _onSaveBlocked）
    const before = {};
    Object.keys(fields || {}).forEach((k) => { before[k] = prev[k] !== undefined ? prev[k] : (k === 'tags' ? [] : ''); });
    if (fields.tags) before.persona = prev.persona || null;
    const pet = Object.assign({}, prev, fields);
    if (fields.tags && pet.persona) pet.persona = Object.assign({}, pet.persona, { tags: fields.tags }); // 性格档案/照护卡读得到
    pet._editedAt = Date.now(); // P1-7 防下次 getMe 旧数据盖回刚改的
    try { store.setMyPet(pet); } catch (err) {}
    // 用户刚在写字页/标签面板点了完成 → 没写上服务器要当场说（P2-11，收口见 _updatePet）
    const saving = pet.id
      ? this._updatePet(pet.id, fields, { key: Object.keys(fields || {}).join(','), userInitiated: true, rollback: before })
      : Promise.resolve(!this.data.isDemo);
    this.setData({ pet });
    // 舞台第三行「一句自我介绍」跟着立刻变（2026-08-08）：declaration/bio/tags 这三个字段都会影响它，
    //   不在这儿重算就得等下一次 onShow —— 而写字页返回时 onShow 与本回调的先后没保证，
    //   会出现「刚改完那行还是旧的」。这里算的是同一个函数，多算一次没有副作用。
    this.setData(this._introText(pet, this.data.isDemo, this.resolveDisplayPersona(pet, this.data.isDemo)));
    this._rebuildBlocks();
    track('pet_card_save', { petId: pet.id || '', from: 'block' });
    return saving;
  },
  // ── 需要打字的地方，一律跳独立写字页 ─────────────────────────────────────────
  //   🔴 这一页任何时候都不许挂原生 <input>/<textarea>：iOS 18.4+ 上会让**整页点击失效**
  //      （真机实锤两次，模拟器完全正常，排查极贵）。原来「一句悄悄话 / 招牌动作」是一个
  //      带 focus 的浮层输入框，而浏览态点块就能改之后，它从「进装修才可能开」变成了每天的主路径，
  //      风险被放大——所以整个换成 pages/post-text：主页面零输入控件，打字在另一页发生。
  //   ⚠️ 写字页的完成/返回都会回传（包括用户直接左上角返回，不丢字），所以这里只管拿值落库。
  _openTextPage(opts) {
    const o = opts || {};
    const onDone = o.onDone;
    wx.navigateTo({
      url: '/pages/post-text/post-text',
      events: {
        done: (res) => {
          const text = String((res && res.text) || '').trim();
          if (typeof onDone === 'function') onDone(text);
        },
      },
      success: (r) => {
        if (r && r.eventChannel) {
          r.eventChannel.emit('init', {
            text: o.text || '', title: o.title || '', placeholder: o.placeholder || '',
            max: o.max || 30, multiline: o.multiline !== false,
          });
        }
      },
      fail: () => wx.showToast({ title: '这会儿打不开，待会再试试', icon: 'none' }),
    });
  },
  // 单字段文本（宣言 / 招牌动作）→ 写字页
  _openFieldEdit(key, label, placeholder, max) {
    const pet = this.data.pet || {};
    this._openTextPage({
      text: pet[key] || '', title: label, placeholder: placeholder, max: max || 30, multiline: false,
      onDone: (val) => {
        if (val === String(pet[key] || '').trim()) return; // 没改动就别白写一次库
        // 「改好啦」等服务器收下了再说（petroom-8，2026-09-19，同 onEditName）
        this._persistPetFields({ [key]: val }).then((ok) => { if (ok) wx.showToast({ title: '改好啦', icon: 'success' }); });
      },
    });
  },
  // 性格标签编辑面板（chip 增删，≤6）
  //   🔴 原来这里是「一个空输入框 + 加上」按钮：8 型人格文案里每型本来就自带 3 个标签、性格测试也产出标签，
  //      本型的 3 个标签排最前，其余按型轮换当候选，点一下就加；真想自己写才跳写字页（本页零输入控件）。
  _openTagsEdit() {
    const pet = this.data.pet || {};
    const list = (pet.tags || []).slice(0, 6);
    this.setData({ showTagsEdit: true, tagsEditList: list, tagsEditSuggest: this._tagSuggest(list) });
  },
  // 候选词：本型 3 个排最前，其余型的按顺序补齐；已经选上的不再出现在候选里。
  _tagSuggest(chosen) {
    const picked = {};
    (chosen || []).forEach((t) => { picked[t] = 1; });
    const my = ((this.data.pet || {}).persona || {}).type || '';
    const mine = [];
    const rest = [];
    (personas.PERSONAS || []).forEach((p) => {
      (p.tags || []).forEach((t) => { if (!picked[t]) (p.type === my ? mine : rest).push(t); });
    });
    return mine.concat(rest).slice(0, 12);
  },
  onTagsEditPick(e) {
    const t = String(e.currentTarget.dataset.t || '').trim();
    if (!t) return;
    this._addTag(t);
  },
  // 「我自己写」→ 独立写字页（本页任何时候都不挂原生输入控件，见 _openTextPage 上的说明）
  onTagsEditCustom() {
    this._openTextPage({
      title: '自己写一个', placeholder: '如 黏人 / 慢热 / 吃货', max: 8, multiline: false,
      onDone: (val) => this._addTag(val),
    });
  },
  _addTag(raw) {
    const t = String(raw || '').trim().replace(/[,，、\s]+/g, '');
    if (!t) return;
    const tags = (this.data.tagsEditList || []).slice();
    if (tags.length >= 6) { wx.showToast({ title: '最多 6 个标签哦', icon: 'none' }); return; }
    if (tags.indexOf(t) >= 0) return;
    tags.push(t);
    this.setData({ tagsEditList: tags, tagsEditSuggest: this._tagSuggest(tags) });
  },
  onTagsEditRemove(e) {
    const i = +e.currentTarget.dataset.i;
    const tags = (this.data.tagsEditList || []).slice();
    tags.splice(i, 1);
    this.setData({ tagsEditList: tags });
  },
  closeTagsEdit() { this.setData({ showTagsEdit: false }); },
  saveTagsEdit() {
    const tags = (this.data.tagsEditList || []).slice(0, 6);
    this.setData({ showTagsEdit: false });
    // 「改好啦」等服务器收下了再说（petroom-8，2026-09-19，同 onEditName）：自己写的标签也要过内容检查
    this._persistPetFields({ tags }).then((ok) => { if (ok) wx.showToast({ title: '改好啦', icon: 'success' }); });
  },
  // 照片块「换一张」：从还没被别的照片块占用的日常照里挑一张，换掉这个块的 postId（随「完成」一起落库）
  _editPhotoBlock(blockId) {
    if (!blockId) return;
    const placed = {};
    (this.data.homeLayout || []).forEach((b) => { if (b && b.type === 'photo' && b.postId && b.id !== blockId) placed[b.postId] = true; });
    const photos = (this.data.dailyPosts || []).filter((p) => p && p.id && p.images && p.images[0] && !placed[p.id]);
    if (!photos.length) { this._pickCardPhoto('edit', blockId); return; } // 没别的可换 → 直接开相册，别弹空弹层
    this._openPhotoPick(photos, 'edit', blockId);
  },
  // 「社交主页链接」块——加/改都走这个面板（选平台 + 标题 + 账号名/网址）。existing=null 新加，否则改这个块。
  _openLinkEdit(existing) {
    const b = existing || {};
    const platform = b.platform || 'xhs';
    const preset = petBlocks.linkPreset(platform);
    this._linkEditId = b.id || '';
    this.setData({
      showLinkEdit: true,
      linkPlatformKey: platform,
      linkLabel: b.label || preset.label,
      linkValue: b.value || '',
    });
  },
  // 换平台：标题若还是"上一个平台的默认名"（用户没自定义过）→ 跟着换成新平台默认名；改过的自定义标题不动
  onLinkPlatformPick(e) {
    const key = e.currentTarget.dataset.key;
    const next = petBlocks.linkPreset(key);
    const cur = petBlocks.linkPreset(this.data.linkPlatformKey);
    const patch = { linkPlatformKey: key };
    if (!this.data.linkLabel || this.data.linkLabel === cur.label) patch.linkLabel = next.label;
    this.setData(patch);
  },
  // 标题/网址都跳写字页写（本页零原生输入控件）。⚠️ 写字页是 navigateTo 开的新页，
  //   回来时本浮层还在（没被销毁），setData 直接生效，不必重开面板。
  onEditLinkLabel() {
    this._openTextPage({
      text: this.data.linkLabel || '', title: '显示标题', placeholder: '如「TA 的小红书」', max: 16, multiline: false,
      onDone: (val) => this.setData({ linkLabel: val }),
    });
  },
  onEditLinkValue() {
    this._openTextPage({
      text: this.data.linkValue || '', title: '账号或网址', placeholder: '粘贴过来就行', max: 200, multiline: false,
      onDone: (val) => this.setData({ linkValue: val }),
    });
  },
  closeLinkEdit() { this.setData({ showLinkEdit: false }); },
  saveLinkEdit() {
    const value = (this.data.linkValue || '').trim();
    if (!value) { wx.showToast({ title: '填一下账号名或网址吧', icon: 'none' }); return; }
    const platform = this.data.linkPlatformKey;
    const preset = petBlocks.linkPreset(platform);
    const label = (this.data.linkLabel || '').trim() || preset.label;
    const id = this._linkEditId || ('b' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36));
    const entry = { id, type: 'link', size: 's11', platform, label, value };
    const layout = this._linkEditId
      ? (this.data.homeLayout || []).map((b) => (b.id === id ? entry : b))
      : (this.data.homeLayout || []).concat([entry]);
    this.setData({ homeLayout: layout, showLinkEdit: false });
    this._rebuildBlocks();
    // 🔴 P1-6 这一步以前漏了（同文件另外 4 处改布局的入口都跟了落库，只有这里没有）：
    //   链接是唯一「内容就存在布局项自身」的块类型（见 utils/pet-blocks.js 抬头），homeLayout 不落库
    //   ＝用户填的账号/网址本地和服务器两边都没有，离开这页就永远消失。用户刚点的是「保存」，
    //   所以走 flush 立刻存、且没存上要当场告诉他，不等 800ms 防抖。
    this._flushSaveHomeLayout(true);
    wx.showToast({ title: '加好啦', icon: 'success' });
  },

  // _colorsFor 已删（2026-07-29）：毛色 chips 只有养宠数据档案表单这一处消费者了
  // （pages/petdata 的 onEditorSpecies 直接调 fieldChips.colorChipsFor），这份就不需要了。
  _speciesLabel(sp) {
    return ({ cat: '猫', dog: '狗', rabbit: '兔', bird: '鸟', hamster: '仓鼠', other: '其他' })[sp] || '';
  },
  // onAiWriteBio（P0-4「让 AI 帮 TA 写一句」灵魂小传草稿）已随「主页上的 TA」半屏一起于
  //   T-HOME 刀2（2026-07-29）删除：灵魂小传现在跟悄悄话/性格一样，统一走"加一块→点块编辑"
  //   这一套通用机制（见 onBlockEdit case 'bio'），不再单独给一条"AI 先起草"的快捷路径。
  //   想恢复：api.genPetBio(petId) 接口还在，重新挂个入口即可。
  // 主页瘦身：健康/基础/寄养资料统一在「养宠数据」填 → 从编辑主页里点这条跳过去(不关编辑框,回来还在)。
  // 2026-07-29 加了可选深链 data-view：近况行知道用户点的是"体重"还是"疫苗到期"，直接落到对应
  // 详情视图，不用先落概览页再点第二下。其余调用点(内部方法调用/无 dataset 的胶囊+身份行)不传，
  // e 拿不到 currentTarget.dataset 就照旧落概览页，行为不变。
  onGoPetData(e) {
    const view = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.view) || '';
    wx.navigateTo({ url: '/pages/petdata/petdata' + (view ? ('?view=' + view) : '') });
  },
  // 主按钮下面那半句「电话公开中」→ 直接进走失模式那个开关（2026-08-09）。
  //   把它关掉的路，只能干着急。**任何"你现在正处于某个状态"的提示，都必须能一步点到关掉它的地方。**
  onGoLostSetting() {
    wx.navigateTo({ url: '/pages/petdata/petdata?lost=1' });
  },
  // 走丢开着却没留电话那一行提示：打开走丢半屏、光标停在电话那一格（见 data.lostNoPhone 的说明）
  onLostAddPhone() {
    wx.navigateTo({ url: '/pages/petdata/petdata?lost=1&focus=phone' });
  },
  // 红条该不该挂、挂哪一种（2026-09-19 · M-LOST-SYNC / USER-2）：
  //   开着且没到期 → 「电话正在对外公开 · TA 回来了」；到点自动关了、还不到 7 天 → 「走丢求助 X 已经自动关了，TA 回来了吗？」。
  //   数据只认服务器那份：本次打开期间最近一次从服务器拿到的（petRecords.serverLost，资料页刚存的也在里面），
  //   拿不到才用进页那一刻的 _serverProfile。🚫 别改成读本机那份：新设备上本机是空的，会把真开着的红条藏掉
  //   ——这条红条就是「你的电话正在公开」的唯一提醒。
  _applyLostStrip(petId) {
    const known = petId ? petRecords.serverLost(petId) : null;
    if (known && this._serverProfile) this._serverProfile.lost = known;
    const l = known || (this._serverProfile && this._serverProfile.lost) || null;
    const on = lostWin.isActive(l);
    const expired = !on && lostWin.recentlyExpired(l);
    this.setData({
      lostOn: on, lostUntilText: on ? lostWin.untilText(l && l.until) : '',
      lostNoPhone: on && !String((l && l.phone) || '').trim(),
      lostExpired: expired, lostExpiredLine: expired ? lostWin.expiredLine(l && l.until) : '',
    });
    if ((on || expired) && petId) this._loadSightings(petId);
    else if (this.data.sightTop) this.setData({ sightTop: null, sightCount: 0 });
  },
  //   拿不到就不显示，不打扰。只有主人的接口给得出来（家人版首页 / 别人看不到）。
  _loadSightings(petId) {
    if (typeof api.getSightings !== 'function') return; // 老接口层 / 测试里的假接口没有它：不显示，别把走失条那段一起带崩
    const sg = require('../../utils/sighting');
    this._sightPetId = petId;
    Promise.resolve().then(() => api.getSightings(petId)).then((r) => {
      const items = (r && r.items) || [];
      const top = items[0];
      this.setData({ sightTop: top ? { place: sg.placeOf(top), ago: sg.agoText(top.at) } : null, sightCount: items.length });
    }).catch(() => {});
  },
  onGoSightings() {
    const pid = this._sightPetId || (this.data.pet && this.data.pet.id) || '';
    wx.navigateTo({ url: '/pkg-shop/sightings/sightings' + (pid ? ('?petId=' + encodeURIComponent(pid)) : '') });
  },
  // onShow 调：从资料页开 / 关了走丢回来，红条立刻对上；页面一直开着过了时限，回来也重算。
  //   资料页存好会更新 petRecords 里那份，这里不用再问服务器；只有「刚才不确定存没存上」那种情况
  //   （那份被清掉了）才重新问一次，20 秒内最多一次。进页那次 /api/me 还没回来时不动（_lostStripReady）。
  _refreshLostStrip() {
    const pet = this.data.pet;
    if (!pet || !pet.id || this.data.isDemo || !this._lostStripReady) return;
    this._applyLostStrip(pet.id);
    if (petRecords.serverLost(pet.id)) return;
    const now = Date.now();
    if (this._lostAskedAt && now - this._lostAskedAt < 20000) return;
    this._lostAskedAt = now;
    const pid = pet.id;
    petRecords.refreshLost(pid).then((l) => {
      if (l && this.data.pet && this.data.pet.id === pid) this._applyLostStrip(pid);
    });
  },
  // 「TA 回来了」：在主页一步关掉走丢广播，不用再进档案页（2026-09-02）。
  //   接着上面那条铁律往下走一步——能一步点到，就该能一步关掉。
  //   🔴 2026-09-19 改：只推 lost 这一块、以【服务器最新那份】为底（petRecords.saveLost）——以前拿进页那一刻的
  //      旧 lost 整份写回去，刚在资料页关掉的扫牌拨号、刚换的新号会被改回去；而且以前先撤红条、失败再补回来，
  //      现在等服务器回执成功才撤、才说关上了。成功后本机那份也一起改成关（saveLost 里做），
  //      之后首页再记一笔也不会把走丢推回开着（日常记录已经不带 lost 了）。
  //   到点已经自动关了的那张「TA 回来了吗？」卡上的「回来了」也走这里：把库里还记着的「开」清掉。
  onLostBack() {
    const pet = this.data.pet || {};
    if (!pet.id || this.data.isDemo || this._lostBusy) return;
    const wasOn = this.data.lostOn;
    this._lostBusy = true;
    try { wx.showLoading({ title: wasOn ? '正在关' : '正在保存', mask: true }); } catch (e) {}
    petRecords.saveLost(pet.id, { on: false, until: '' }).then((r) => r, () => ({ ok: false, kind: 'unsure' })).then((r) => {
      this._lostBusy = false;
      try { wx.hideLoading(); } catch (e) {}
      if (r.ok) {
        this._applyLostStrip(pet.id);
        try { track('pet_lost_back', { petId: pet.id }); } catch (e) {}
        wx.showToast({ title: wasOn ? '已关掉，欢迎 TA 回家' : '好的，欢迎 TA 回家', icon: 'none' });
        return;
      }
      wx.showToast({ title: lostWin.failText(r.kind, wasOn ? 'close' : 'closeExpired', '再点一次'), icon: 'none', duration: 3200 });
    });
  },
  // 到点自动关了、TA 还没回来 →「还没，再开 72 小时」。联系方式沿用上次的（服务器那份）；
  //   一个都没留过就进资料页的走丢半屏去填（那里有「开启走丢求助？」的确认）。
  onLostReopen() {
    const pet = this.data.pet || {};
    if (!pet.id || this.data.isDemo || this._lostBusy) return;
    const l = petRecords.serverLost(pet.id) || (this._serverProfile && this._serverProfile.lost) || {};
    if (!l.phone && !l.wechat) { this.onGoLostSetting(); return; }
    this._lostBusy = true;
    try { wx.showLoading({ title: '正在打开', mask: true }); } catch (e) {}
    petRecords.saveLost(pet.id, { on: true, until: lostWin.untilFromDuration('72h') }).then((r) => r, () => ({ ok: false, kind: 'unsure' })).then((r) => {
      this._lostBusy = false;
      try { wx.hideLoading(); } catch (e) {}
      if (r.ok) {
        this._applyLostStrip(pet.id);
        wx.showToast({ title: '又开了 72 小时，先别急，我们一起找', icon: 'none', duration: 2200 });
        return;
      }
      wx.showToast({ title: lostWin.failText(r.kind, 'reopen', '再点一次'), icon: 'none', duration: 3200 });
    });
  },
  // ④ 重新生成形象（换形象入口）：点前明确「会重新画一版，原来的会被替换」，确认才去创建页。
  onRegenAvatar() {
    wx.showModal({
      title: '重新画一版 TA？',
      content: '会按新照片重新画一版 TA 的样子，原来这版会被替换掉。要继续吗？',
      confirmText: '重新画', cancelText: '先不了',
      success: (m) => {
        if (!m.confirm) return;
        
        // 多宠物：带上当前这只的 id → 重新画【只覆盖这一只】，不会误改别的宠物。
        const pid = (this.data.pet && this.data.pet.id) || '';
        // 重画前先把当前这张存下来，回不去太难受。⚠️ 先记进「待定」槽（petroom-6，2026-09-19）：
        //   进了创建页又退回来 / 没保存上，这张就还是现在这张，转正了只会多出一个换回去样子不变、会动版却被清掉的「换回上一版」。
        this._stashAvatar(pid, '', true);
        wx.navigateTo({ url: '/pages/create/create' + (pid ? '?regenPetId=' + encodeURIComponent(pid) : '') });
      },
    });
  },
};

module.exports = PET_PAGE;
