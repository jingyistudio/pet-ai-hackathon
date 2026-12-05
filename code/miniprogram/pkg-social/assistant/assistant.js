// AI 助手 v0（CONTENT_AI_SYSTEM_SPEC_2026-07-03 §6）——「懂你家这只」的健康小助手。
//   定位：查档案 + 品种常识 + 到期提醒 + 引导填写；不做通用闲聊/情感陪伴。
//   · 对话：带最近几轮历史调 /api/pet/assistant（后端把档案+日记+动态+persona 塞上下文问豆包）。
//     每答立刻存档案(source:'user' 语义：用户自己点的)、可「以后再说」；填完自动来一句个性化回答（填了立刻有用）。
//   · 顺手记：AI 觉得这轮聊到的事值得留档时返回 record → 气泡下一键记进 TA 的日常（默认家人能看，/api/posts visibility=family；
//     点「只给自己」＝私密日记 /api/logs）或 健康档案(health.history)。2026-10-08 入场券批，见 onSaveRecord。
//   · 档案写入走 utils/pet-records.js（2026-09-19 起和资料页 / 宠物房同一条通道）：本地 store 即存，
//     这次打开没和服务器对过就先灌再合并着推、只推改过的那一块、永远不带走丢设置——
//     新设备本地是空的，直接推会拿空 health 整块盖掉服务器档案。
//   🔒 医疗免责常驻顶栏；后端 system prompt 强制「只据档案答、只做参考、涉病情找兽医、不编造」。
//
//   ① 打开秒出：本机存着的上次聊天，不等 /api/me 就先摆出来；提醒接口最多等 3.5 秒，等不到这次就不说。
//      补完档案只留一行「记进小档案啦：……」。老版本已经存下的重复过场，恢复时按 cleanLegacy 清掉一次。
//      首页气泡带 fill=1 进来也只问【没点过「以后再说」】的那几题（assistant-hook 记 30 天），问完不再每次重来。
//   ③ 记得住：后端换了在售模型（旧模型下线中、第一发就 429 ＝「AI 开小差了」），「主人在告诉我」会记下来；
//      「TA 记得的事」除了聊天里记住的，也把 TA 的小档案（品种 / 年龄 / 绝育 / 疫苗 / 过敏 / 体重）摆出来——
//   ④ 没答上来：气泡下给「再问一次」，不用重打一遍。
//   ⑤ 按住说话：微信官方「同声传译」插件（边说边出字、松开就发、上滑取消）。插件没在 app.json 声明 / 后台没添加时，
//      麦克风按钮不出现，其它一切照旧（speechPlugin 返回 null）。
const api = require('../../utils/api');
const store = require('../../utils/store');
const petRecords = require('../../utils/pet-records'); // 档案写入的唯一通道（2026-09-19，见下面「档案落库」）
const hookUtil = require('../../utils/assistant-hook');
const subscribeUtil = require('../../utils/subscribe'); // 微信一次性订阅授权（攒推送额度）
const { request } = require('../../utils/request');
const { track } = require('../../utils/track');

const SKIP_LABEL = '以后再说';
const OTHER_LABEL = '其他，我打字说';
const FILL_FLAG_PREFIX = 'mm_ai_fill_ts_'; // 引导填写别每次进来都追问：问过一轮就记时间戳，下次只留建议气泡
const HIST_KEY_PREFIX = 'mm_ai_chat_';     // 聊天记录本地留存（按 宠物+模式 分开存，换宠/换模式互不串）
const HIST_VER = 2;                         // 2 = 过场台词(eph)不落盘的新格式；1 = 老格式，恢复时清一次（cleanLegacy）
const HIST_MAX = 60;                        // 最多留最近 60 条（够翻上次聊的，又不撑爆本地存储）
const HIST_TTL_MS = 30 * 24 * 3600 * 1000;  // 超过 30 天的旧聊天不再恢复（当新对话开）
const REM_SHOWN_KEY = 'mm_ai_rem_shown';    // { '<petId>': [提醒的 dedupeKey…] }：一条提醒在对话里只说一次（标已读失败也不重说）
const REMINDER_WAIT_MS = 3500;              // 打开时最多等提醒接口这么久；等不到这次就不说（下次打开还在）
const FIELD_LABEL = { breed: '品种', age: '年龄', sterilized: '绝育', vaccine: '疫苗', allergies: '过敏' };
const VIN_PREF_KEY = 'mm_ai_vin';            // 上次用的是「按住说话」还是打字：下次打开照旧（和微信聊天一样）

//   病根：示例房的台词气泡点「聊聊」，这页拿的是「当前那只」＝主人自己的宠物，聊天记录/档案全是别人的。
//   现在示例房带 demo=1 进来：整页是本地设计好的演示对话，不碰 /api/pet/assistant、不读写任何真宠物档案。
//   不假装懂用户家的宠物（那要接真档案，是真助手才做的事）。聊天不落盘，每次进来干净开场。
const DEMO_PET = { name: '咪咪', img: '/assets/mimi-avatar.png' };
const DEMO_QA = [
  { k: ['吃', '饭', '零食', '罐', '馋'], a: '我呀，最馋冻干啦！不过救我的姐姐说，好吃的东西也要定量，不然肚子会咕咕抗议的。' },
  { k: ['几岁', '多大', '年龄', '生日'], a: '我是成年猫啦。至于几岁嘛……猫猫的世界里，遇到对的人之后，才算真正开始长大～' },
  { k: ['玩', '玩具', '逗猫', '游戏'], a: '逗猫棒！每次它从沙发后面探出头，我全身的毛都会立起来——预备，冲！' },
  { k: ['睡', '觉'], a: '晒着太阳把肚皮翻上来睡，是猫猫的最高礼仪。只有在觉得绝对安全的地方，才睡得这么放心哦。' },
  { k: ['你好', '您好', 'hi', 'hello', '嗨', '哈喽'], a: '你好呀！我是咪咪，这里的官方示例猫。摸摸我、问问我，猫猫界的事我都接得住～' },
  { k: ['你是', '谁呀', '介绍'], a: '我叫咪咪，是给大家做示范的小猫。等你做好自己宝贝的主页，那只也会像我现在这样，跟你有一搭没一搭地聊天。' },
  { k: ['记', '记住', '记得'], a: '真正陪着你家的那只，会把你说过的事都记在小本本上——「TA 记得的事」里随时能看、能删，只有你看得到。' },
  { k: ['天气', '下雨', '冷', '热'], a: '天气变化之前，我家姐姐会多留意我一些。等你家那位住进来，变天的时候 TA 也会主动跟你说悄悄话的～' },
];
const DEMO_FALLBACK = '这个问题问住我啦，我只是一只示例小猫，懂的牌面不多。要不要问问我爱吃什么？等你做好自己宝贝的主页，TA 会认真回答你的每一个问题哦。';
const DEMO_SUGGEST = ['你最爱吃什么呀？', '你平时喜欢玩什么？', '你怎么睡觉的呀？'];
const DEMO_GREETING = '嗨，我是咪咪！这间小屋是给你做示范的。随便问，猫猫界的事我最在行～';

const LEGACY_EPH = [
  /^我在呢～接着说？$/, /^先帮我把小档案补齐好不好/, /^我是什么品种呀？/, /^我大概多大啦？/, /^我做过绝育了吗？$/,
  /^我最近一次疫苗是啥时候打的呀？$/, /^我有什么过敏或忌口吗？$/, /^好～想到什么随时问我/, /^好，你打给我～$/,
  /^我这边该记的都齐啦/, /^刚才那段聊天还在「/, /^嗨～我是.{0,24}。$/, /^健康、疫苗、吃喝护理，我自己的事我都清楚/,
  /^到了这个阶段，有几件养护小事想跟你念叨/, /^我是 .{1,24}。$/, /^你留下的那些小事，我会慢慢记在心里。$/,
  /开小差|网络不太顺|忙不过来|今天聊得够多啦|今天聊的次数用完了|等我回完这条|明天再来问我/,
];
const LEGACY_AUTO_Q = /^根据 .{1,30} 现在的档案，最值得注意的几件事是什么？$/;
function isLegacyEph(text) { const t = String(text || ''); return LEGACY_EPH.some((re) => re.test(t)); }

//   其余（欢迎语、我在呢、补档案问句、报错）去掉；③ 没人答上来的「根据 X 现在的档案…」自动追问去掉；
//   ④ 连着两条一模一样的（重试留下的）只留一条。
function cleanLegacy(items) {
  const out = [];
  let inRun = false; // 正在一条真回答（或主动提醒）的后几段里
  (items || []).forEach((m) => {
    if (!m || !m.text) return;
    if (m.role === 'me') {
      inRun = false;
      if (m.isSystemLine) return;
      out.push(m);
      return;
    }
    if (!m.isSystemLine) { out.push(m); inRun = true; return; }
    if (m.reminderTag && !isLegacyEph(m.text)) { out.push(m); inRun = true; return; }
    if (inRun && !isLegacyEph(m.text)) { out.push(m); return; }
    inRun = false;
  });
  const answered = (i) => { // 这条 me 后面、下一条 me 之前，有没有一条真回答
    for (let j = i + 1; j < out.length; j++) {
      if (out[j].role === 'me') return false;
      if (!out[j].isSystemLine) return true;
    }
    return false;
  };
  const kept = out.filter((m, i) => !(m.role === 'me' && LEGACY_AUTO_Q.test(m.text) && !answered(i)));
  return kept.filter((m, i) => !(i > 0 && kept[i - 1].role === m.role && kept[i - 1].text === m.text));
}

// 「按住说话」：微信官方「同声传译」插件（WechatSI）。要在 app.json 声明、且小程序后台「插件管理」添加过才拿得到；
//   拿不到 → null → 麦克风按钮不出现。只在第一次用到时 require（避免没声明时页面一加载就报错）。
let _speech = null;
function speechPlugin() {
  if (_speech !== null) return _speech || null;
  _speech = false;
  try {
    if (typeof requirePlugin === 'function') {
      const p = requirePlugin('WechatSI');
      if (p && typeof p.getRecordRecognitionManager === 'function') _speech = p;
    }
  } catch (e) { _speech = false; }
  return _speech || null;
}

function uid() { return (Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).replace(/[^A-Za-z0-9_-]/g, ''); }
function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
// 'YYYY-MM-DD' → 「2026 年 8 月」（小档案里只要大概时间）
function ymText(ymd) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(ymd || ''));
  return m ? (m[1] + ' 年 ' + Number(m[2]) + ' 月') : '';
}
function latestRec(list) {
  const arr = (Array.isArray(list) ? list : []).filter((r) => r && (r.name || r.date));
  if (!arr.length) return null;
  return arr.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
}

// 2026-08-13：不再各留一份。品种与年龄选项统一取 utils/breed-list.js（由后端知识库生成）。
//   原来这里是 6-7 个、field-chips 是 10 个、知识库是 36 个，三份对不上。
const breedList = require('../../utils/breed-list.js');
const tabNav = require('../../utils/tab-nav'); // 底部标签（2026-10-19 · switchTab + 意图）
const CAT_BREEDS = breedList.topBreeds('cat', 8);
const DOG_BREEDS = breedList.topBreeds('dog', 8);

// pets.species 存的是代号（cat/dog/…），直接拼进界面会出现「dog日常要注意什么？」这种半英文文案。
//   一律先翻成人话再上屏；认不出（兔/鸟/其它）返回空串，由调用处换成不带物种的说法。
const SPECIES_WORD = { cat: '猫咪', dog: '狗狗', rabbit: '兔子', bird: '鸟儿', hamster: '仓鼠' };
function speciesWord(sp) {
  const s = String(sp || '').trim().toLowerCase();
  if (SPECIES_WORD[s]) return SPECIES_WORD[s];
  if (s.indexOf('猫') >= 0) return '猫咪';
  if (s.indexOf('狗') >= 0 || s.indexOf('犬') >= 0) return '狗狗';
  return '';
}

// 一大段话拆成 2–3 条短消息：一坨文字甩过来看着累，一句句冒出来才像 TA 在说话。
//   按句末标点/换行切句，再攒成每条 ~45 字的短段；短回答原样一条，不硬切。
const SEG_ONE_MAX = 48;  // 不超过这个长度就一条说完
const SEG_TARGET = 45;   // 每条大致多长
const SEG_MAX = 3;       // 最多切几条（再多就变刷屏了）
function splitSegments(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  if (s.length <= SEG_ONE_MAX) return [s];
  const sentences = [];
  s.split(/\n+/).forEach((para) => {
    const t = para.trim();
    if (!t) return;
    (t.match(/[^。！？!?；;~～]+[。！？!?；;~～]*/g) || [t]).forEach((p) => { const q = p.trim(); if (q) sentences.push(q); });
  });
  const want = Math.min(SEG_MAX, Math.max(2, Math.round(s.length / SEG_TARGET)));
  const per = Math.ceil(s.length / want);
  const out = [];
  let cur = '';
  sentences.forEach((sen) => {
    if (!cur) { cur = sen; return; }
    if (cur.length >= per && out.length < want - 1) { out.push(cur); cur = sen; } else { cur += sen; }
  });
  if (cur) out.push(cur);
  // 收尾防呆：切出个孤零零的短尾巴就并回上一条（"好的～" 单独一条很怪）
  if (out.length > 1 && out[out.length - 1].length < 12) { out[out.length - 2] += out[out.length - 1]; out.pop(); }
  return out;
}

Page({
  data: {
    safeTop: 20,
    petId: '', petName: '宝贝', petImg: '/assets/mimi-avatar.png', species: '',
    noPet: false,
    netErr: false, // 第一次拉「我」就没连上、本机也没有宠物：给「再试一次」，不给「去创建」（2026-10-14）
    // { id, role:'ai'|'me'|'sep', text, typing, eph(过场·不落盘), hidden(不显示·进上下文), chips:[label]|null, chipsDone,
    //   record:{kind,text,kindLabel,saved}|null, memory, goto, urgent, canRate, rated, retry(没答上来·可再问一次) }
    msgs: [],
    inputVal: '',
    sending: false,
    sugs: [],
    mode: 'care', // care=照顾 TA（既有健康助手）/ voice=和 TA 聊聊（白名单显式开启）
    voiceAvailable: false,
    fillOn: false,       // 引导填写中（一次一个，隐藏推荐问题防分心）
    fillExpectText: false, // 当前步等用户打字（点了「其他」）
    scrollTo: '',
    memSheet: false, memLoading: false, memList: [], // 「TA 记得的事」半屏（越聊越懂攒下来的，看得到也删得掉）
    memFacts: [], memMissing: '',                   // 同一屏上半截：TA 的小档案 + 还没告诉 TA 的几项
    vInAvail: false, // 「按住说话」能不能用（插件拿得到）
    vInMode: false,  // 输入栏现在是「按住说话」（true）还是打字（false）
    vRec: false,     // 正按着在说
    vCancel: false,  // 手指上滑了：松开就不发
    vText: '',       // 边说边出的字
  },

  _msgSeq: 0,
  _fillQueue: [],
  _fillAnswered: 0,
  _fillAnswers: [],
  _pet: null, // 服务端权威 pet（updatePet 用字段来自这）
  _hydrated: false, // 本地养宠数据是否已从服务器灌过（防拿空本地整份盖掉服务器档案）

  onLoad(options) {
    let top = 20;
    try { const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {}; if (i.statusBarHeight) top = i.statusBarHeight; } catch (e) {}
    this.setData({ safeTop: top });

    // 入口直达（活台词优化）：?q=带着问题进来(AI 直接开答、零打字)；?fill=1 直达引导补档案。
    options = options || {};
    this._demo = options.demo === '1';
    if (this._demo) {
      this.setData({ demo: true, petId: '', petName: DEMO_PET.name, petImg: DEMO_PET.img, species: 'cat', noPet: false });
      this.startDemo();
      track('assistant_view', { source: 'assistant', demo: 1 });
      return; // 不拉 /api/me、不接提醒、不引导填写：示例房里这些都不该发生
    }
    try { this._pendingQ = options.q ? decodeURIComponent(options.q).slice(0, 200) : ''; } catch (e) { this._pendingQ = String(options.q || '').slice(0, 200); }
    this._forceFill = options.fill === '1';
    // 带着 petId 进来（2026-09-19 · M-DEEPLINK / nav-4）：成长提醒的落点是 assistant?petId=X&reminder=1，
    //   以前这页根本不读它——养两只的人点「团子到 6 个月啦」进来，看到的是当前在看的另一只，
    //   团子的那条提醒出不来，另一只的提醒还被顺手标成已读。先记下，getMe 回来**确认是自己的宝贝**
    //   再切过去（同 pages/pet onLoad 读 query.petId 的做法）；不是自己的（别人转发的、被改过的链接）就当没带。
    //   老推送没带 petId＝照旧看当前那只。
    this._wantPetId = options.petId ? String(options.petId) : '';
    this._initSpeech();

    // 本地秒显：本机缓存的就是现在这只（且深链没指着另一只）→ 名字、头像、上次的聊天立刻摆出来，不等 /api/me。
    const local = store.getMyPet();
    const activeId = (store.getActivePetId && store.getActivePetId()) || (local && local.id) || '';
    if (local && local.id && local.id === activeId && (!this._wantPetId || this._wantPetId === local.id)) {
      this._pet = local;
      this.setData({ petId: local.id, petName: local.name || '宝贝', petImg: local.avatar || local.imageUrl || this.data.petImg, species: local.species || '' });
      this._openLocal();
    }

    api.getMe().then((me) => {
      if (this._unloaded) return;
      const pets = (me && Array.isArray(me.pets) ? me.pets : []).filter((p) => p && p.id);
      let pet = me && me.pet;
      const want = this._wantPetId ? pets.find((p) => p.id === this._wantPetId) : null;
      if (want && store.setActivePetId) store.setActivePetId(want.id); // 确认是自己的才切（见 onLoad 顶上 _wantPetId）
      const aId = store.getActivePetId && store.getActivePetId();
      if (aId) { const f = pets.find((p) => p.id === aId); if (f) pet = f; }
      if (!pet && pets.length) pet = pets[0];
      if (pet && pet.id) {
        if (this.data.petId && this.data.petId !== pet.id) this._resetForPet(); // 本机缓存的不是这只：清掉刚摆出来的，按这只重开
        this._pet = pet;
        this.setData({ petId: pet.id, petName: pet.name || '宝贝', petImg: pet.avatar || pet.imageUrl || this.data.petImg, species: pet.species || '', noPet: false });
        this._seedFromServer(pet); // 先把服务器档案灌进本地（petdata 同款），引导填写/顺手记才不会拿空本地盖服务器
        this._openLocal();
        this.start();
        this._loadVoiceAvailability(pet.id);
      } else if (!this.data.petId) {
        this.setData({ noPet: true });
      }
    }).catch(() => {
      if (this._unloaded) return;
      // 后端不可用：有本地宠物就照常开场（对话会失败提示）。
      // 🔁 2026-10-14：本机没有宠物时以前判成「你还没有自己的宝贝 · 去创建」——换了新手机、网又慢的有宝贝的人被带去建档。
      //   没连上不等于没有：给「刚才没连上 · 点一下再试」（netErr），不给「去创建」。
      if (this.data.petId) { this._openLocal(); this.start(); } else this.setData({ netErr: true });
    });

    track('assistant_view', { source: 'assistant', petId: activeId });
  },

  onUnload() { // 分段说话用 setTimeout 延迟冒泡，页面退出后别再 setData；退出前把这段聊天落盘
    this._unloaded = true;
    clearTimeout(this._slowT);
    if (this.data.vRec && this._speechMgr) { this._vCancelled = true; try { this._speechMgr.stop(); } catch (e) {} }
    if (this._persistT) { clearTimeout(this._persistT); this._persistT = null; this._saveHistory(); }
  },
  onBack() { wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) }); },
  onGoCreate() { wx.reLaunch({ url: '/pages/home/home' }); },
  // 没连上那个空态：整页重开一次（宠物、开场白都按头来）
  onRetryMe() { wx.redirectTo({ url: '/pkg-social/assistant/assistant', fail: () => wx.reLaunch({ url: '/pkg-social/assistant/assistant' }) }); },

  // 换了一只宝贝（深链指着另一只 / 本机缓存的不是 getMe 认的这只）：清屏、清状态，按新的这只重新开
  _resetForPet() {
    this._opened = false;
    this._started = false;
    this._welcomeDone = false;
    this._afterWelcome = null;
    this._fillQueue = [];
    this.setData({ msgs: [], sugs: [], fillOn: false, fillExpectText: false });
  },

  _loadVoiceAvailability(petId) {
    if (!petId || typeof api.getVoiceProfile !== 'function') return;
    api.getVoiceProfile(petId).then((r) => this.setData({ voiceAvailable: !!(r && r.available) })).catch(() => {});
  },
  onToggleMode(e) {
    const next = String(e.currentTarget.dataset.mode || 'care');
    if (next === this.data.mode || (next === 'voice' && !this.data.voiceAvailable)) return;
    this._started = false;
    this._opened = false;
    this._welcomeDone = false;
    this._afterWelcome = null;
    this._fillQueue = [];
    // 两个模式的聊天是分开存的（_histKey 带 mode）。切过去空空如也，很容易被当成「我的记录丢了」——
    //   所以只在【这边真的有内容、那边却是空的】时候，先讲一句它还在哪儿。
    const hadMsgs = this.data.msgs.some((m) => m && m.role !== 'sep' && !m.eph && !m.isSystemLine && m.text);
    this._leftBehind = hadMsgs ? (this.data.mode === 'care' ? '照顾 TA' : '和 TA 聊聊') : '';
    this.setData({ mode: next, msgs: [], sugs: [], fillOn: false, fillExpectText: false, inputVal: '' });
    if (next === 'voice') this.startVoice(); else { this._openLocal(); this.start(); }
  },
  startVoice() {
    if (this._started) return;
    this._started = true;
    this._opened = true;
    const name = this.data.petName;
    const restored = this._restoreHistory();
    this._sayLeftBehind(restored);
    this.setData({ sugs: ['你最喜欢什么？', '陌生人来了我该怎么陪你？', '你想对我说什么？'] });
    if (!restored) this.sayLines(['我是 ' + name + '。', '你留下的那些小事，我会慢慢记在心里。'], { all: { isSystemLine: true, eph: true } });
    track('pet_voice_view', { source: 'assistant', petId: this.data.petId });
  },
  // 「刚才那段还在隔壁」。只在这边确实空着时说——那边有记录会自己恢复出来，再解释一遍反而啰嗦。
  _sayLeftBehind(restored) {
    const from = this._leftBehind; this._leftBehind = '';
    if (!from || restored) return;
    this.pushAi('刚才那段聊天还在「' + from + '」里，随时切回去就能看到～', { isSystemLine: true, eph: true });
  },
  onGoto(e) {
    const url = String(e.currentTarget.dataset.url || '');
    if (!url) return;
    track('assistant_goto', { source: 'assistant', petId: this.data.petId, to: String(e.currentTarget.dataset.gid || '') });
    // 两类目的地特殊落（2026-09-19 · nav-3）：
    //   ① 「换 TA 的样子」老后台给的是出图确认页 candidate——那一页没带图时显示官方咪咪，
    //      点「就用这张」还会多建一只挂默认头像的宝贝。一律改去宠物房、落地就展开「TA 的样子」半屏
    //      （pet?look=1，和「我的」页「换 TA 的样子」同一条路；带上 petId，落到正在聊的这只）。
    //   ② 宠物房是全 App 最重的一页，navigateTo 会在栈里再压一份；和「我的」页一样用 reLaunch。
    const pid = this.data.petId || '';
    // 2026-10-19 起首页 / 日常 / 商店 / 我的是底栏标签页：switchTab 带不了参数，「看哪只 / 打开 TA 的样子」走意图（utils/tab-nav.js）
    if (/^\/?pages\/candidate\/candidate(\?|$)/.test(url)) {
      tabNav.goTab('home', { look: 1, petId: pid });
      return;
    }
    const tabName = tabNav.tabOfRoute(url.split('?')[0]);
    if (tabName) {
      const q = {};
      (url.split('?')[1] || '').split('&').forEach((kv) => { const i = kv.indexOf('='); if (i > 0) { try { q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (err) {} } });
      tabNav.goTab(tabName, tabName === 'home' ? { petId: q.petId || pid, look: q.look === '1' ? 1 : 0 } : (q.petId ? { petId: q.petId } : null));
      return;
    }
    // 页面栈满 10 层时 navigateTo 会失败：退一步用 redirectTo 换掉这一页（聊天记录退出时已存在本机，回来还在）。
    //   只在栈真满了才换（2026-09-19 复核补）：别的原因失败（页面不在这个版本里、连点两下撞上正在跳转）
    //   照旧提示打不开，不把对话页从栈里拿掉。
    const toastFail = () => wx.showToast({ title: '这一页暂时打不开', icon: 'none' });
    wx.navigateTo({ url, fail: () => {
      let full = false;
      try { full = typeof getCurrentPages === 'function' && getCurrentPages().length >= 10; } catch (err) {}
      if (full) wx.redirectTo({ url, fail: toastFail }); else toastFail();
    } });
  },

  onVoiceProfile() { wx.navigateTo({ url: '/pages/voice-profile/voice-profile?petId=' + encodeURIComponent(this.data.petId || '') }); },
  // 清空 = 连本地留存的聊天记录一起清（不再只是清屏），所以先问一句
  onClearConversation() {
    wx.showModal({
      title: '清空这段聊天？',
      content: '清空后这些消息就找不回来了，TA 的档案和记得的事不受影响。',
      confirmText: '清空', cancelText: '再想想', confirmColor: '#7556AA',
      success: (r) => { if (r && r.confirm) this._doClearConversation(); },
    });
  },
  _doClearConversation() {
    this._clearHistory();
    this._started = false;
    this._opened = false;
    this._welcomeDone = false;
    this._afterWelcome = null;
    this._fillQueue = [];
    this.setData({ msgs: [], sugs: [], fillOn: false, fillExpectText: false, inputVal: '' });
    if (this.data.mode === 'voice') this.startVoice(); else { this._openLocal(); this.start(); }
  },
  onCopyConversation() {
    const text = this.data.msgs.filter((m) => m && m.text && !m.typing && !m.hidden && m.role !== 'sep')
      .map((m) => (m.role === 'me' ? '我：' : this.data.petName + '：') + m.text).join('\n\n');
    if (!text) return;
    wx.setClipboardData({ data: text, success: () => wx.showToast({ title: '这段聊天已复制', icon: 'none' }) });
  },

  onShareAppMessage() {
    // 缩略图给宠物头像；不给的话微信兜底截「当前页」= AI 对话界面，分享出去是聊天截图不是宝贝。
    //   只认 https 静态图、排除会动 webp/gif（分享缩略图不支持动图）。
    const u = this.data.petImg || '';
    const imageUrl = (/^https:\/\//.test(u) && !/\.(webp|gif)(\?|#|$)/i.test(u)) ? u : '';
    // 🔴 2026-09-19（M-SHARE · nav-5 / social-11）：原来落在 /pages/pet/pet?from=share——宠物房只会加载
    //   【打开的人自己】的宠物，朋友点开看到的是他自己家的，或被弹回首页「还没有主页」。
    //   现在落到这只的公开主页（visitor，和 social / inbox 的「认识一下」同一个口径），带上邀请人；
    //   还没落库拿不到真 id 就退回首页那张通用卡，绝不发无效深链。
    const clean = (v) => { const x = String(v || '').trim(); return (x && x !== 'mine') ? x : ''; };
    const id = clean(this.data.petId);
    if (!id) { const sh = require('../../utils/share'); return { title: sh.DEFAULT_TITLE, path: sh.DEFAULT_PATH, imageUrl }; }
    let invite = '';
    try { const uid = wx.getStorageSync('mm_user_id'); if (uid) invite = '&invite=' + encodeURIComponent(uid); } catch (e) {}
    return {
      title: '我家 TA 现在会自己跟我聊天啦～',
      path: '/pages/visitor/visitor?petId=' + encodeURIComponent(id) + '&from=share' + invite,
      imageUrl,
    };
  },

  // ── 官方示例宠（demo=1）：本地设计好的演示对话，不发请求、不落盘 ──
  startDemo() {
    if (this._started) return;
    this._started = true;
    this.pushAi(DEMO_GREETING, { isSystemLine: true });
    this.pushAi('', { demoChips: DEMO_SUGGEST });
  },
  onDemoAsk(e) {
    const label = String((e && e.currentTarget && e.currentTarget.dataset.label) || '');
    if (label) this.demoAsk(label);
  },
  demoAsk(text) {
    if (this.data.sending) return;
    this.pushMe(text);
    const typingId = this.pushAi('', { typing: true });
    this.setData({ sending: true });
    const t = String(text || '');
    let ans = DEMO_FALLBACK;
    for (const q of DEMO_QA) { if (q.k.some((k) => t.indexOf(k) >= 0)) { ans = q.a; break; } }
    // 小小停顿再回，像真的在想；演示对话不写盘（_persist 在 demo 态直接 return，见下）
    setTimeout(() => {
      if (this._unloaded) return;
      this.replaceMsg(typingId, { text: ans, typing: false });
      this.setData({ sending: false });
    }, 700 + Math.round(Math.random() * 500));
  },

  // ── 开场第一段（本机就能做的，不等网络）：接上次的聊天，没有就欢迎语；推荐问题 ──
  //   onLoad 本地秒显、getMe 回来、切回「照顾 TA」、清空之后都会走到这里；同一只同一模式只做一次。
  _openLocal() {
    if (this._opened || !this.data.petId || this.data.mode !== 'care') { this.buildSugs(); return; }
    this._opened = true;
    const restored = this._restoreHistory(); // 上次聊的还在 → 接着聊，不再重放开场白
    this._restored = restored;
    this._sayLeftBehind(restored);
    this.buildSugs();
    if (!restored) {
      // ⚠️ 开场白原为「你回来啦～是我呀，{名字}。」——「回来 + 是我呀」是重逢语义，
      //    与本页文件头自陈的定位（不做通用闲聊 / 情感陪伴）正好相反，也是"被读成给去世宠物做 AI 陪伴"
      this.sayLines([
        '嗨～我是' + this.data.petName + '。',
        '健康、疫苗、吃喝护理都可以问我；跟我说说我的小习惯，我会一件件记下来～',
      ], { all: { isSystemLine: true, eph: true }, done: () => { this._welcomeDone = true; if (this._afterWelcome) { const f = this._afterWelcome; this._afterWelcome = null; f(); } } });
    } else {
      this._welcomeDone = true;
    }
  },

  // ── 开场第二段（要等 /api/me）：带问题直达就直接答；否则先看有没有提醒，再看要不要补档案 ──
  start() {
    if (this._started) return; // getMe 可能晚于本地渲染再回来一次，别重复开场
    this._started = true;
    // 开场白是两条分着说的，后面的一切都等它说完再接，否则会插到开场白中间。
    const afterWelcome = (fn) => { if (this._welcomeDone) fn(); else this._afterWelcome = fn; };
    // 带着问题进来（入口活台词点开）：不劫持去引导填写，直接开答——"它怎么知道我想问这个"。
    const pendingQ = this._pendingQ; this._pendingQ = '';
    if (pendingQ) { afterWelcome(() => { if (!this._unloaded) this.sendText(pendingQ); }); return; }

    // 先看有没有「TA 主动想说的提醒」（成长里程碑到了）；有就先让 TA 说、跳过引导填写，没有再走引导。
    //   2026-09-22：不再挂「正在输入」干等——最多等 3.5 秒，等不到就先走下面（这条提醒下次打开还在）。
    this.maybeShowReminder().then((shown) => {
      if (shown || this._unloaded) return;
      afterWelcome(() => {
        if (this._unloaded) return;
        // 接着上次聊：只有从「补齐档案」入口直达的才问；不再每次说一句「我在呢～接着说？」（那句会一轮轮叠进记录里）
        if (this._restored && !this._forceFill) return;
        this.runOnboarding(this._forceFill ? 'forced' : 'auto');
      });
    });
  },

  runOnboarding(how) {
    const explicit = how === 'explicit';
    this._fillQueue = this.buildFillQueue(explicit);
    if (!this._fillQueue.length) {
      if (explicit) this.pushAi('我这边该记的都齐啦～想补细节，可以去「照顾 TA」里慢慢加。', { isSystemLine: true, eph: true });
      return; // forced 进来却没什么可问（都点过「以后再说」）：安安静静，不再刷一句
    }
    if (how === 'auto' && this.fillAskedBefore()) {
      // 问过一轮还有缺口：不追问，留一个建议气泡温柔引导
      const sugs = this.data.sugs.filter((q) => q !== '帮 TA 补齐档案').slice(0, 3); sugs.push('帮 TA 补齐档案');
      this.setData({ sugs: sugs });
      return;
    }
    this._fillAnswered = 0;
    this._fillAnswers = [];
    this.setData({ fillOn: true });
    this.pushAi('先帮我把小档案补齐好不好～几个小问题，点一下就行，随时能跳过哦', { isSystemLine: true, eph: true });
    this.askNextFill();
  },

  // 返回 Promise<boolean>：true=展示了提醒（此时跳过引导填写，别一次塞太多）。care 模式、有自己的宠物才显示。
  maybeShowReminder() {
    const petId = this.data.petId;
    if (!petId || this.data.noPet || this.data.mode !== 'care') return Promise.resolve(false);
    if (typeof api.getPetReminders !== 'function') return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => { settled = true; resolve(false); }, REMINDER_WAIT_MS);
      api.getPetReminders(petId).then((r) => {
        if (settled || this._unloaded) return;
        clearTimeout(timer); settled = true;
        const shown = this._remShown();
        const items = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
        const unread = items.filter((it) => it && !it.read && it.kind === 'growth' && shown.indexOf(it.dedupeKey || it.id) < 0);
        if (!unread.length) { resolve(false); return; }
        const rem = unread[0]; // 最新一条未读（列表已按新→旧）
        const go = () => {
          if (this._unloaded) return;
          this.presentReminder(rem);
          this._markRemShown(rem.dedupeKey || rem.id);
          api.markPetRemindersRead(petId).catch(() => {}); // 展示即已读（best-effort；标不上本机也记着说过了）
          track('reminder_shown', { source: 'assistant', petId: petId, kind: rem.kind });
        };
        if (this._welcomeDone) go(); else this._afterWelcome = go;
        resolve(true);
      }).catch(() => { if (!settled) { clearTimeout(timer); settled = true; resolve(false); } });
    });
  },
  _remShown() {
    try { const m = wx.getStorageSync(REM_SHOWN_KEY) || {}; return Array.isArray(m[this.data.petId]) ? m[this.data.petId] : []; } catch (e) { return []; }
  },
  _markRemShown(key) {
    if (!key || !this.data.petId) return;
    try {
      const m = wx.getStorageSync(REM_SHOWN_KEY) || {};
      const arr = Array.isArray(m[this.data.petId]) ? m[this.data.petId] : [];
      if (arr.indexOf(key) < 0) arr.push(key);
      m[this.data.petId] = arr.slice(-30);
      wx.setStorageSync(REM_SHOWN_KEY, m);
    } catch (e) {}
  },

  // 把一条提醒插成 TA 主动发的消息：招呼(带小标签) →(停顿 0.5s)→ 引导问句 + 话题按钮。
  presentReminder(rem) {
    const tagText = rem.kind === 'weather' ? '天气提醒' : '成长提醒';
    // 标记主页气泡「这一档已看过」→ 不再喊（dedupeKey 形如 growth:dog-6m → 里程碑键 dog-6m）。
    if (rem.dedupeKey && typeof hookUtil.markGrowthAcked === 'function') {
      const mkey = String(rem.dedupeKey).replace(/^growth:/, '');
      if (mkey) hookUtil.markGrowthAcked(this.data.petId, mkey);
    }
    const topics = (Array.isArray(rem.topics) ? rem.topics : []).filter((t) => t && t.chip && t.q).slice(0, 3);
    // 每个话题一颗按钮 + 末尾「都告诉我」（想一次看全的人也照顾到）。
    const chips = topics.concat([{ chip: '都告诉我', q: '这个阶段要注意的事，你都跟我说说吧～' }]);
    this.sayLines(splitSegments(rem.body || '主人，我有件小事想跟你说～'), {
      all: { isSystemLine: true },
      first: { reminderTag: tagText }, // 小标签只挂第一条，别每段都重复挂一个
      done: () => {
        setTimeout(() => {
          if (this._unloaded) return; // 页面已退就别再 setData
          // 引导问句 + 按钮是一次性的过场（按钮恢复出来也点不动），不落盘
          this.pushAi('到了这个阶段，有几件养护小事想跟你念叨，你想先听哪个呀？', { isSystemLine: true, eph: true, topicChips: chips });
        }, 500);
      },
    });
  },

  // 点引导按钮 → 把对应问题当一句提问发给现有问答（走豆包），并锁掉这条按钮。
  onTopicChip(e) {
    const q = String(e.currentTarget.dataset.q || '');
    const mid = e.currentTarget.dataset.mid;
    if (!q) return;
    const msgs = this.data.msgs.map((m) => (m.id === mid ? Object.assign({}, m, { chipsDone: true }) : m));
    this.data.msgs = msgs;
    this.setData({ msgs: msgs });
    // 顺手攒一条微信提醒额度：在这个点击手势里请求订阅授权（微信要求手势触发），一次会话只请求一次，拒绝也不影响对话
    if (!this._subAsked) { this._subAsked = true; try { subscribeUtil.requestReminderSub(); } catch (e) {} }
    track('reminder_topic', { source: 'assistant', petId: this.data.petId });
    this.sendText(q);
  },

  fillAskedBefore() { try { return !!wx.getStorageSync(FILL_FLAG_PREFIX + this.data.petId); } catch (e) { return false; } },
  markFillAsked() { try { wx.setStorageSync(FILL_FLAG_PREFIX + this.data.petId, Date.now()); } catch (e) {} },

  buildSugs() {
    if (this.data.mode !== 'care') return;
    const name = this.data.petName;
    const pet = this._pet || {};
    const sugs = [];
    // 传服务器 profile 兜底：新设备本地缓存全空时，到期提醒也能从服务器档案算出来
    const due = this.data.petId ? hookUtil.soonestDue(this.data.petId, (this._pet && this._pet.profile) || null) : null;
    if (due) {
      sugs.push(due.days < 0
        ? (due.tag + '已经过期 ' + (-due.days) + ' 天了，现在补来得及吗？')
        : (due.days === 0 ? (due.tag + '今天到期，要做什么？') : (due.tag + '还有 ' + due.days + ' 天到期，要准备什么？')));
    }
    // ⚠️ species 是代号(cat/dog)，别直接拼进文案（曾出现「dog日常要注意什么？」）——先 speciesWord 翻成人话
    const spWord = speciesWord(this.data.species);
    sugs.push(pet.breed ? (pet.breed + '要注意哪些健康问题？') : (spWord ? (spWord + '日常要注意什么？') : '日常照顾要注意什么？'));
    if (!due) sugs.push('帮我看看 ' + name + ' 的疫苗和驱虫，缺不缺？');
    sugs.push(name + ' 最近状态怎么样？');
    // 具体问题＞笼统问题：给一个能立刻看出「TA 真的会答」的喂养问题（旧「喂养和护理有什么建议？」太泛，答出来也泛）
    const sp = String(this.data.species || '');
    const isCatSug = sp.indexOf('猫') >= 0 || /cat/i.test(sp);
    sugs.push(isCatSug ? '我一天该吃多少、喂几顿？' : '我一天该吃多少、要遛多久？');
    this.setData({ sugs: sugs.slice(0, 4) });
  },

  // ── 引导填写：缺哪几项和首页气泡同一个口径（assistant-hook.missingKeys）──────────────
  buildFillQueue(explicit) {
    const pet = this._pet || {};
    const keys = hookUtil.missingKeys(this.data.petId, pet, (pet.profile && typeof pet.profile === 'object') ? pet.profile : null, { ignoreSkip: !!explicit });
    const isCat = hookUtil.speciesKind(this.data.species || pet.species) === 'cat';
    const q = [];
    keys.forEach((key) => {
      if (key === 'breed') q.push({ key, q: '我是什么品种呀？你还没正式告诉我呢～', chips: (isCat ? CAT_BREEDS : DOG_BREEDS).concat([OTHER_LABEL, SKIP_LABEL]) });
      // 🔴 别改回区间。'1-3 岁' 会被 lib/reminders.ageInDays 抠成上界 3 岁、'3-7 岁' 抠成 7 岁——
      //   一只 3 岁的猫会被判成老年、站内冒出「安排老年体检」。给具体值，估的也比区间准。
      //   （2026-08-13 实测并修了解析侧：区间一律当年龄不明。两边都要守住。）
      if (key === 'age') q.push({ key, q: '我大概多大啦？帮我记一下嘛～', chips: breedList.AGE_CHIPS.concat([SKIP_LABEL]) });
      if (key === 'sterilized') q.push({ key, q: '我做过绝育了吗？', chips: ['已绝育', '未绝育', '不确定', SKIP_LABEL] });
      if (key === 'vaccine') q.push({ key, q: '我最近一次疫苗是啥时候打的呀？', chips: ['一年内打过', '超过一年了', '还没打过', '记不清了', SKIP_LABEL] });
      if (key === 'allergies') q.push({ key, q: '我有什么过敏或忌口吗？', chips: ['没有', '海鲜过敏', '牛奶过敏', '鸡肉过敏', OTHER_LABEL, SKIP_LABEL] });
    });
    return q;
  },

  askNextFill() {
    const step = this._fillQueue[0];
    if (!step) { this.finishFill(); return; }
    this.pushAi(step.q, { chips: step.chips, isSystemLine: true, eph: true });
  },

  onFillChip(e) {
    const label = String(e.currentTarget.dataset.label || '');
    const mid = e.currentTarget.dataset.mid;
    if (!this.data.fillOn || !this._fillQueue.length) return;
    // 锁掉这条消息的 chips（防连点/回头点）
    const msgs = this.data.msgs.map((m) => (m.id === mid ? Object.assign({}, m, { chipsDone: true }) : m));
    this.data.msgs = msgs;
    this.setData({ msgs: msgs });
    if (label === OTHER_LABEL) {
      this.setData({ fillExpectText: true, vInMode: false });
      this.pushAi('好，你打给我～', { isSystemLine: true, eph: true });
      return;
    }
    this.answerFill(label === SKIP_LABEL ? null : label);
  },

  // value=null 表示跳过。存值：每答立刻存档案（本地 store + 后端），失败静默 dirty 兜底。
  answerFill(value) {
    const step = this._fillQueue.shift();
    this.setData({ fillExpectText: false });
    if (!step) { this.finishFill(); return; }
    if (value == null) {
      this.pushMe(SKIP_LABEL, { isSystemLine: true, eph: true });
      hookUtil.markFillSkipped(this.data.petId, step.key);
    } else {
      this.pushMe(value, { isSystemLine: true, eph: true });
      this._fillAnswered += 1;
      this._fillAnswers.push(value);
      this.saveFillValue(step.key, value);
    }
    if (this._fillQueue.length) { this.askNextFill(); } else { this.finishFill(); }
  },

  saveFillValue(key, value) {
    const petId = this.data.petId;
    if (!petId) return;
    if (key === 'breed' || key === 'age') {
      // 年龄按钮上的字 ≠ 存进去的值（2026-09-19 · petdata-9）：「半岁」存成「6 个月」、「10 岁以上」存成「10 岁」，
      if (key === 'age') value = breedList.ageValueOf(value);
      const patch = {}; patch[key] = value;
      api.updatePet(petId, patch).catch(() => {});
      if (this._pet) this._pet[key] = value;
      const mp = store.getMyPet();
      if (mp && mp.id === petId) { mp[key] = value; store.setMyPet(mp); }
      if (key === 'breed') this.buildSugs();
      return;
    }
    if (key === 'sterilized') {
      const v = value === '不确定' ? '未知' : value; // 对齐养宠数据页的选项口径(已绝育/未绝育/未知)
      this.mutatePetData((d) => { d.basic = d.basic || {}; d.basic.sterilized = v; });
      return;
    }
    if (key === 'vaccine') {
      // 口述档位存 flat profile.vaccine（寄养卡同款字段）；详细记录引导去养宠数据补
      api.updatePet(petId, { profile: { vaccine: value } }).catch(() => {});
      if (this._pet) { this._pet.profile = Object.assign({}, this._pet.profile || {}, { vaccine: value }); } // 这次打开里别再当成「缺」
      return;
    }
    if (key === 'allergies') {
      this.mutatePetData((d) => { d.health = d.health || {}; d.health.allergies = (value === '没有' ? '无' : value); });
    }
  },

  finishFill() {
    this.markFillAsked();
    this.setData({ fillOn: false, fillExpectText: false });
    if (this._fillAnswered > 0) {
      track('assistant_fill', { source: 'assistant', petId: this.data.petId, answered: this._fillAnswered });
      // 记录里只留这一行（过场问答不落盘）：往上翻能看到补过什么，又不会一轮轮叠。
      this.pushAi('记进小档案啦：' + this._fillAnswers.join(' · '), { isSystemLine: true, fillSummary: true });
      // §3-46 afterFill 标记：这句是我们自动问的，万一撞每日限额，报错话术别怪用户「聊太多」。
      this.sendText('根据 ' + this.data.petName + ' 现在的档案，最值得注意的几件事是什么？', { afterFill: true, hidden: true });
    } else {
      this.pushAi('好～想到什么随时问我，也可以直接跟我说说我的小习惯。', { isSystemLine: true, eph: true });
    }
  },

  // ── 对话 ─────────────────────────────────────────────
  onInput(e) { this.setData({ inputVal: e.detail.value }); },
  onSugTap(e) {
    const q = String(e.currentTarget.dataset.q || '');
    if (!q) return;
    if (this.data.mode === 'voice') { this.sendText(q); return; }
    if (q === '帮 TA 补齐档案') {
      this.setData({ sugs: this.data.sugs.filter((s) => s !== q) });
      this.runOnboarding('explicit');
      return;
    }
    this.sendText(q);
  },
  onSend() {
    const t = String(this.data.inputVal || '').trim();
    if (!t) return;
    this.setData({ inputVal: '' });
    this._submitText(t);
  },
  // 打的字和说的话走同一条路：引导填写中点了「其他」→ 这句是答案，不走 AI；否则发给 TA
  _submitText(t) {
    if (this.data.fillOn && this.data.fillExpectText) { this.answerFill(t.slice(0, 40)); return; }
    this.sendText(t);
  },

  // opts.afterFill=true：这条是引导填写完自动追问的（finishFill 发起），撞限额时换安心话术（§3-46）。
  //   opts.hidden=true：不显示成主人说的话（自动追问），但进上下文。
  sendText(text, opts) {
    if (this._demo) { this.demoAsk(text); return; } // 示例宠：本地设计好的回答，不走 AI、不耗额度
    if (this.data.sending) { wx.showToast({ title: '等我回完这条～', icon: 'none' }); return; }
    if (!this.data.petId) { wx.showToast({ title: '你还没有自己的宝贝', icon: 'none' }); return; }
    opts = opts || {};
    this.pushMe(text, opts.hidden ? { hidden: true } : null);
    this._ask(opts);
  },

  // 这一轮要给 AI 的上下文：只带真实问答（过场台词 eph / 给人看的系统台词 isSystemLine 都不带），最近 10 条。
  //   histText＝一条回答的完整原文（长回答上屏时切成了几条短消息，只有第一条留全文、后几条标 isSystemLine 不重复进上下文）
  _historyForAi() {
    return this.data.msgs
      .filter((m) => m && !m.typing && m.role !== 'sep' && !m.eph && !m.isSystemLine && (m.histText || m.text))
      .map((m) => ({ role: m.role === 'me' ? 'user' : 'assistant', content: m.histText || m.text }))
      .slice(-10);
  },

  _ask(opts) {
    opts = opts || {};
    const afterFill = !!opts.afterFill;
    const isVoice = this.data.mode === 'voice';
    const typingId = this.pushAi('', { typing: true });
    this.setData({ sending: true });
    clearTimeout(this._slowT);
    this._slowT = setTimeout(() => { this.replaceMsg(typingId, { slow: true }); }, 6000);
    track(isVoice ? 'pet_voice_ask' : 'assistant_ask', { source: 'assistant', petId: this.data.petId });

    const history = this._historyForAi();
    const ask = isVoice ? api.voiceChat(this.data.petId, history) : api.assistantChat(this.data.petId, history);
    ask
      .then((r) => {
        if (r && r.ok && r.reply) {
          // 回答上屏前先切段：一坨长文字甩过来看着累，改成一句句冒出来（顺手记/评价/就医卡都挂最后一条）
          const segs = splitSegments(r.reply);
          const last = { canRate: true, rated: '' };
          if (isVoice) {
            last.voiceCare = !!r.needsCareMode;
          } else {
            if (r.record && r.record.text && (r.record.kind === 'diary' || r.record.kind === 'health')) {
              last.record = { kind: r.record.kind, text: r.record.text, kindLabel: r.record.kind === 'health' ? '记进身体记录' : '记进 TA 的日常 · 家人能看', saved: false };
            }
            // 带路：AI 判断这轮问的事 App 里有专门的地方 → 气泡下给一个能点的按钮。
            //   后端已按白名单把 id 解析成真实路径（lib/assistant-goto.js），前端只管渲染和跳。
            //   而用户会说的是一句人话「我把狗卖了，资料怎么给新主人」。
            if (r.goto && r.goto.url && r.goto.label) last.goto = r.goto;
            // 「越聊越懂」：TA 自己记住的一件事。必须【当场明示 + 一键撤销】——
            //   悄悄把主人说的话存起来当长期记忆，哪怕出发点是好的也不行；
            //   而且「TA 记住了我说的」看得见，本来就是这个功能最动人的地方，藏起来反而亏。
            if (r.memory && r.memory.id && r.memory.text) {
              last.memory = { id: r.memory.id, text: r.memory.text, forgotten: false };
              track('assistant_memory_add', { source: 'assistant', petId: this.data.petId });
            }
            // urgent=后端判定可能需尽快就医 → 带一键拨打常去医院
            if (r.urgent) {
              const vet = this.getVetInfo();
              last.urgent = true; last.vetName = vet.name; last.vetPhone = vet.phone;
              track('assistant_urgent', { source: 'assistant', petId: this.data.petId, hasVet: vet.phone ? 1 : 0 });
            }
          }
          // 第一条顶掉「正在输入」并留全文（histText 供上下文用），后几条隔一小会儿再冒
          this.replaceMsg(typingId, Object.assign({ text: segs[0], typing: false, slow: false, histText: r.reply }, segs.length === 1 ? last : null));
          if (segs.length > 1) {
            this._streaming = true;
            this._streamRest(segs.slice(1), { isSystemLine: true }, last, () => {
              this._streaming = false;
              this.setData({ sending: false });
            });
          }
        } else {
          // §3-46 刚填完档案就撞每日限额：别说「聊太多」——档案是记好了的，换成安心话术
          let errText = (r && r.error) || '我这会儿有点忙不过来，稍后再问我一次～';
          if (afterFill && r && r.reason === 'limit') errText = '档案记好了！今天聊的次数用完了，明天再来问我～';
          // 没答上来是过场（不落盘）；限额 / 内容不合适 这类再问也没用的，不给「再问一次」
          const canRetry = !(r && (r.reason === 'limit' || r.reason === 'security' || r.reason === 'consent_required'));
          this.replaceMsg(typingId, { text: errText, typing: false, slow: false, isSystemLine: true, eph: true, retry: canRetry });
        }
      })
      .catch(() => { this.replaceMsg(typingId, { text: '刚刚没连上，再问我一次好吗～', typing: false, slow: false, isSystemLine: true, eph: true, retry: true }); })
      .then(() => { clearTimeout(this._slowT); if (!this._streaming) this.setData({ sending: false }); }); // 还在一条条说 → 说完再解锁（_streamRest 的 done 里解）
  },

  onRetry(e) {
    const mid = e.currentTarget.dataset.mid;
    if (this.data.sending) { wx.showToast({ title: '等我回完这条～', icon: 'none' }); return; }
    const hist = this.data.msgs.filter((m) => m.id !== mid);
    const lastReal = hist.filter((m) => m && !m.typing && !m.eph && m.role !== 'sep').slice(-1)[0];
    if (!lastReal || lastReal.role !== 'me') { this.removeMsg(mid); return; }
    this.data.msgs = hist;
    this.setData({ msgs: hist });
    track('assistant_retry', { source: 'assistant', petId: this.data.petId });
    this._ask({ afterFill: !!lastReal.hidden });
  },

  // 「不用记」：当场撤销 TA 刚记住的这件事。乐观更新——先划掉再发请求，失败了再把话说回来。
  onForgetMemory(e) {
    const mid = e.currentTarget.dataset.mid;
    const msg = this.data.msgs.find((m) => m.id === mid);
    if (!msg || !msg.memory || !msg.memory.id || msg.memory.forgotten) return;
    const id = msg.memory.id;
    this._patchMemory(mid, { forgotten: true });
    track('assistant_memory_forget', { source: 'assistant', petId: this.data.petId });
    api.assistantForget(this.data.petId, id)
      .then((r) => { if (!r || r.ok !== true) throw new Error('failed'); this._dropMemoryFromSheet(id); })
      .catch(() => {
        this._patchMemory(mid, { forgotten: false });
        wx.showToast({ title: '没撤回成功，再试一次', icon: 'none' });
      });
  },
  _patchMemory(mid, patch) {
    const msgs = this.data.msgs.map((m) => (m.id === mid && m.memory ? Object.assign({}, m, { memory: Object.assign({}, m.memory, patch) }) : m));
    this.data.msgs = msgs; // 与 replaceMsg 同一条注意事项：pushAi 直接往 this.data.msgs 上 push，两边必须是同一个数组
    this.setData({ msgs: msgs });
    this._persist();
  },

  // ── 「TA 记得的事」半屏：上半截是 TA 的小档案（本机就有，秒出），下半截是聊天里记住的（要问后台）──────────
  //   刻意不做成独立页面：主包/分包都在紧巴巴地省体积，而这一屏只是一张列表，页内半屏足够。
  onOpenMemories() {
    if (!this.data.petId) return;
    const facts = this._buildFacts();
    this.setData({ memSheet: true, memLoading: true, memList: [], memFacts: facts.facts, memMissing: facts.missing });
    track('assistant_memory_list', { source: 'assistant', petId: this.data.petId });
    this._fetchMemories();
  },
  _buildFacts() {
    const petId = this.data.petId;
    const pet = this._pet || {};
    const prof = (pet.profile && typeof pet.profile === 'object') ? pet.profile : {};
    const ph = (prof.health && typeof prof.health === 'object') ? prof.health : {};
    const d = store.getPetData(petId) || {};
    const h = d.health || {};
    const b = d.basic || {};
    const facts = [];
    const add = (k, v) => { const t = String(v || '').trim(); if (t) facts.push({ k: k, v: t }); };
    add('品种', pet.breed || b.breed);
    add('年龄', hookUtil.ageText(petId, pet, prof));
    const st = String(b.sterilized || h.sterilized || prof.sterilized || ph.sterilized || '').trim();
    if (st && st !== '未知') add('绝育', st);
    const vac = latestRec((h.vaccines && h.vaccines.length) ? h.vaccines : ph.vaccines);
    add('疫苗', vac ? [vac.name || '疫苗', ymText(vac.date)].filter(Boolean).join(' · ') : prof.vaccine);
    const dew = latestRec((h.deworming && h.deworming.length) ? h.deworming : ph.deworming);
    if (dew) add('驱虫', [dew.name || '驱虫', ymText(dew.date)].filter(Boolean).join(' · '));
    const al = String(h.allergies || ph.allergies || prof.allergies || '').trim();
    if (al) add('过敏', al === '无' ? '没有' : al);
    add('体重', hookUtil.latestWeight(petId, prof));
    const missing = hookUtil.missingKeys(petId, pet, prof, { ignoreSkip: true }).map((k) => FIELD_LABEL[k]).filter(Boolean);
    return { facts: facts, missing: missing.join('、') };
  },
  _fetchMemories() {
    return api.assistantMemories(this.data.petId)
      .then((r) => {
        const list = (r && Array.isArray(r.memories) ? r.memories : [])
          .map((m) => ({ id: m.id, text: m.text, byOwner: m.source === 'owner' }))
          .filter((m) => m.id && m.text);
        this.setData({ memList: list, memLoading: false });
      })
      .catch(() => this.setData({ memLoading: false }));
  },
  onCloseMemories() { this.setData({ memSheet: false }); },
  onFillFromSheet() {
    this.setData({ memSheet: false });
    if (this.data.fillOn) return;
    track('assistant_fill_from_sheet', { source: 'assistant', petId: this.data.petId });
    this.runOnboarding('explicit');
  },
  onForgetInSheet(e) {
    const id = String(e.currentTarget.dataset.id || '');
    if (!id) return;
    const before = this.data.memList;
    this.setData({ memList: before.filter((m) => m.id !== id) });
    track('assistant_memory_forget', { source: 'assistant_list', petId: this.data.petId });
    api.assistantForget(this.data.petId, id)
      .then((r) => {
        if (!r || r.ok !== true) throw new Error('failed');
        this._markForgottenInMsgs(id); // 消息流里那句「这件事我记住了」也要跟着改口，两处不能对不上
      })
      .catch(() => {
        this.setData({ memList: before });
        wx.showToast({ title: '没删掉，再试一次', icon: 'none' });
      });
  },
  // 气泡上点了「不用记」→ 半屏列表里同步去掉（列表可能已经拉过、开着）
  _dropMemoryFromSheet(id) {
    if (!id || !this.data.memList.length) return;
    this.setData({ memList: this.data.memList.filter((m) => m.id !== id) });
  },
  // 半屏里删掉一条 → 消息流里那条气泡改成「好，这件事我不记了」
  _markForgottenInMsgs(id) {
    let hit = false;
    const msgs = this.data.msgs.map((m) => {
      if (m.memory && m.memory.id === id && !m.memory.forgotten) {
        hit = true;
        return Object.assign({}, m, { memory: Object.assign({}, m.memory, { forgotten: true }) });
      }
      return m;
    });
    if (!hit) return;
    this.data.msgs = msgs;
    this.setData({ msgs: msgs });
    this._persist();
  },
  noop() {},

  // ── 按住说话（WechatSI 插件）──────────────────────────────────────────
  _initSpeech() {
    const p = speechPlugin();
    if (!p) return;
    let mgr = null;
    try { mgr = p.getRecordRecognitionManager(); } catch (e) { mgr = null; }
    if (!mgr) return;
    this._speechMgr = mgr;
    let pref = false;
    try { pref = !!wx.getStorageSync(VIN_PREF_KEY); } catch (e) {}
    mgr.onRecognize = (res) => {
      if (this._unloaded || !this.data.vRec) return;
      const t = res && res.result;
      if (t) this.setData({ vText: String(t) });
    };
    mgr.onStop = (res) => { if (!this._unloaded) this._onSpeechDone(res && res.result); };
    mgr.onError = (res) => {
      if (this._unloaded) return;
      this.setData({ vRec: false, vCancel: false, vText: '' });
      if (this._vCancelled) { this._vCancelled = false; return; }
      console.warn('[assistant] 语音识别出错', res && res.retcode, res && res.msg);
      wx.showToast({ title: '没听清，再说一次好吗', icon: 'none' });
    };
    this.setData({ vInAvail: true, vInMode: pref });
  },
  onToggleVoiceInput() {
    const next = !this.data.vInMode;
    this.setData({ vInMode: next });
    try { wx.setStorageSync(VIN_PREF_KEY, next ? 1 : 0); } catch (e) {}
    track('assistant_voice_input_toggle', { source: 'assistant', petId: this.data.petId, on: next ? 1 : 0 });
  },
  onVoiceStart(e) {
    if (!this._speechMgr) return;
    if (this.data.sending) { wx.showToast({ title: '等我回完这条～', icon: 'none' }); return; }
    const t = e && e.touches && e.touches[0];
    this._vStartY = t ? t.clientY : 0;
    this._vPressAt = Date.now();
    this._vHeld = true;
    this._vCancelled = false;
    this._micReady().then((ok) => {
      if (!ok || !this._vHeld || this._unloaded) return; // 手已经松开了（第一次授权那一下）：不自动开录
      this.setData({ vRec: true, vCancel: false, vText: '' });
      try { wx.vibrateShort && wx.vibrateShort({ type: 'light' }); } catch (err) {}
      try { this._speechMgr.start({ duration: 60000, lang: 'zh_CN' }); } catch (err) {
        this.setData({ vRec: false });
        wx.showToast({ title: '语音暂时用不了，先打字告诉我吧', icon: 'none' });
      }
    });
  },
  onVoiceMove(e) {
    if (!this.data.vRec) return;
    const t = e && e.touches && e.touches[0];
    if (!t) return;
    const up = (this._vStartY - t.clientY) > 60;
    if (up !== this.data.vCancel) this.setData({ vCancel: up });
  },
  onVoiceEnd() {
    this._vHeld = false;
    if (!this.data.vRec) return;
    this._vCancelled = !!this.data.vCancel;
    this._vTooShort = !this._vCancelled && (Date.now() - this._vPressAt < 500);
    if (this._vTooShort) this._vCancelled = true;
    this.setData({ vRec: false, vCancel: false });
    try { this._speechMgr.stop(); } catch (err) {}
  },
  _onSpeechDone(result) {
    const text = String(result || '').trim();
    this.setData({ vText: '' });
    if (this._vCancelled) {
      this._vCancelled = false;
      if (this._vTooShort) { this._vTooShort = false; wx.showToast({ title: '按住说，说完再松开～', icon: 'none' }); }
      return;
    }
    if (!text) { wx.showToast({ title: '没听清，再说一次好吗', icon: 'none' }); return; }
    track('assistant_voice_input', { source: 'assistant', petId: this.data.petId, len: text.length });
    this._submitText(text.slice(0, 200));
  },
  // 麦克风能不能用：先过微信隐私弹窗，再看 scope.record。返回 Promise<这一次能不能直接开录>。
  _micReady() {
    const askSetting = () => wx.showModal({
      title: '打开麦克风',
      content: '在设置里打开麦克风，就能按住跟 TA 说话了',
      confirmText: '去打开', cancelText: '先不用', confirmColor: '#7556AA',
      success: (r) => { if (r && r.confirm && wx.openSetting) wx.openSetting({}); },
    });
    const check = () => new Promise((resolve) => {
      if (!wx.getSetting) { resolve(true); return; }
      wx.getSetting({
        success: (s) => {
          const v = s && s.authSetting && s.authSetting['scope.record'];
          if (v === true) { resolve(true); return; }
          if (v === false) { askSetting(); resolve(false); return; }
          wx.authorize({
            scope: 'scope.record',
            success: () => { wx.showToast({ title: '好啦，按住就能说了', icon: 'none' }); resolve(false); },
            fail: () => { askSetting(); resolve(false); },
          });
        },
        fail: () => resolve(true),
      });
    });
    if (typeof wx.requirePrivacyAuthorize !== 'function') return check();
    return new Promise((resolve) => {
      wx.requirePrivacyAuthorize({
        success: () => { check().then(resolve); },
        fail: () => { wx.showToast({ title: '同意隐私说明后才能用语音哦', icon: 'none' }); resolve(false); },
      });
    });
  },

  // 常去医院（读本地养宠数据，填过就有）：紧急时一键拨打；没填则引导去补
  getVetInfo() {
    const d = store.getPetData(this.data.petId);
    const h = (d && d.health) || {};
    return { name: (h.vetName || '').trim() || '常去的医院', phone: String(h.vetPhone || '').replace(/\s/g, '') };
  },
  onCallVet(e) {
    const mid = e.currentTarget.dataset.mid;
    const msg = this.data.msgs.find((m) => m.id === mid);
    if (!msg || !msg.vetPhone) return;
    track('assistant_urgent_call', { source: 'assistant', petId: this.data.petId });
    wx.makePhoneCall({ phoneNumber: msg.vetPhone, fail: () => {} });
  },
  onGoFillVet() {
    track('assistant_urgent_fillvet', { source: 'assistant', petId: this.data.petId });
    wx.navigateTo({ url: '/pages/petdata/petdata' });
  },
  onSwitchCare() { this.onToggleMode({ currentTarget: { dataset: { mode: 'care' } } }); },

  // 轻反馈（内测收数据的核心通道）：只记「有用/没用」行为，不上传聊天内容（隐私红线）
  onRate(e) {
    const mid = e.currentTarget.dataset.mid;
    const v = e.currentTarget.dataset.v === 'down' ? 'down' : 'up';
    const msg = this.data.msgs.find((m) => m.id === mid);
    if (!msg || !msg.canRate || msg.rated) return;
    const msgs = this.data.msgs.map((m) => (m.id === mid ? Object.assign({}, m, { rated: v }) : m));
    this.data.msgs = msgs;
    this.setData({ msgs: msgs });
    this._persist();
    track('assistant_rate', { source: 'assistant', petId: this.data.petId, rate: v });
  },

  // ── 顺手记：一键把聊到的事变成记录（回流数据）────────────────────
  onSaveRecord(e) {
    const mid = e.currentTarget.dataset.mid;
    const msg = this.data.msgs.find((m) => m.id === mid);
    if (!msg || !msg.record || msg.record.saved || this._recSaving) return;
    const rec = msg.record;
    const petId = this.data.petId;
    // visibility 只进埋点 props（统计「聊天里一键记进日常」记成了哪一档），不动帖子的 source 列。
    const markSaved = (savedText, visibility) => {
      const msgs = this.data.msgs.map((m) => (m.id === mid ? Object.assign({}, m, { record: Object.assign({}, m.record, { saved: true, savedText: savedText || '已记好 ✓' }) }) : m));
      this.data.msgs = msgs;
      this.setData({ msgs: msgs });
      this._persist();
      track('assistant_record', { source: 'assistant', petId: petId, kind: rec.kind, visibility: visibility || '' });
    };
    if (rec.kind === 'health') {
      this.mutatePetData((d) => {
        d.health = d.health || {};
        const line = todayStr() + ' ' + rec.text;
        d.health.history = (d.health.history ? d.health.history + '\n' : '') + line;
      }).then((saved) => {
        if (!saved) return; // 没有宠物 id 时写不了；没连上服务器时手机上照样存着，pet-records 会温柔说一声
        markSaved();
        wx.showToast({ title: '已记进身体记录', icon: 'none' });
      });
      return;
    }
    //   点「只给自己」＝照旧私密日记（/api/logs），失败落本地（时间线会合并显示）。
    //   聊天里只给这两档：想给所有人看的走「发日常」那页（那边有同意公开、照片敏感信息两道勾，气泡里不塞）。
    //   家人档存不上（没网 / 老后台不认 visibility 回 422）→ 退回存成只有自己能看的日记，内容不丢。
    const saveLog = () => request('/api/logs', { method: 'POST', data: { petId: petId, date: todayStr(), type: 'other', text: rec.text, photos: [], source: 'ai' } })
      .catch(() => { store.addLog(petId, { id: 'local_' + uid(), date: todayStr(), type: 'other', text: rec.text, photos: [], source: 'ai', synced: false }); });
    this._recSaving = true;
    if (e.currentTarget.dataset.vis === 'private') {
      saveLog().then(() => { this._recSaving = false; markSaved('已记好 · 只有你能看', 'private'); wx.showToast({ title: '已记下了', icon: 'none' }); });
      return;
    }
    request('/api/posts', { method: 'POST', data: { petId: petId, text: rec.text, visibility: 'family' } })
      .then((r) => {
        if (!r || r.ok === false || !r.post || r.post.status !== 'family') throw new Error('not_family');
        this._recSaving = false;
        markSaved('已记好 · 家人能看', 'family');
        wx.showToast({ title: '记进 TA 的日常了', icon: 'none' });
      })
      .catch(() => saveLog().then(() => {
        this._recSaving = false;
        markSaved('已记好 · 只有你能看', 'private');
        wx.showToast({ title: '先替你存成只有你能看的', icon: 'none', duration: 2500 });
      }));
  },

  // ── 档案落库（2026-09-19 · M-DATA-OVERWRITE：和资料页 / 宠物房共用 utils/pet-records.js 那一套）──
  //   以前这里自己一份灌法、一份推法：推的时候把 health/expenses/walks/daily/lost 整份带上，
  //   本机空或旧时会把服务器上的记录整块盖掉，还会把走丢求助 / 扫牌拨号按本机那份推回去。
  //   现在：灌进本机只走 petRecords.seedFromServer（lost 一律以服务器为准）；
  //   写只走 petRecords.mutate——本机先存上，这次打开没和服务器对过就先拉一次再合并着推，
  //   只推改过的那一块，永远不带 lost；拉不到就留在手机上，并温柔说一声「连上后会自动补上」。
  _seedFromServer(pet) {
    if (!pet || !pet.id) return;
    try {
      petRecords.seedFromServer(pet.id, pet);
      this._hydrated = true;
    } catch (e) {}
  },
  // 写档案前的保险丝：保证本地已从服务器灌过一次。resolve(false)=还是没拿到服务器档案。
  _hydrateFromServer() {
    const petId = this.data.petId;
    if (!petId) return Promise.resolve(false);
    return petRecords.ensureFresh(petId).then((ok) => { if (ok) this._hydrated = true; return ok; });
  },
  // 返回 Promise<写成没有>：本机一定先存上（petRecords.mutate）；没连上服务器时由它提示「记在手机上了」。
  mutatePetData(fn) {
    const petId = this.data.petId;
    if (!petId) return Promise.resolve(false);
    return Promise.resolve(!!petRecords.mutate(petId, fn));
  },
  // 老名字留着（别处要是还有人调）：推这只宠物还没推上去的改动，规矩同上。
  pushSections(petId) {
    return petRecords.pushToServer(petId);
  },

  // ── 消息流小工具 ──────────────────────────────────────
  pushAi(text, extra) {
    const id = 'a' + (++this._msgSeq);
    const msg = Object.assign({ id: id, role: 'ai', text: text || '', typing: false, chips: null, chipsDone: false, record: null }, extra || {});
    this.data.msgs.push(msg);
    this.setData({ msgs: this.data.msgs, scrollTo: 'm' + id });
    this._persist();
    return id;
  },
  pushMe(text, extra) {
    const id = 'u' + (++this._msgSeq);
    this.data.msgs.push(Object.assign({ id: id, role: 'me', text: text, typing: false, chips: null, chipsDone: false, record: null }, extra || {}));
    this.setData({ msgs: this.data.msgs, scrollTo: 'm' + id });
    this._persist();
    return id;
  },
  replaceMsg(id, patch) {
    const msgs = this.data.msgs.map((m) => (m.id === id ? Object.assign({}, m, patch) : m));
    this.data.msgs = msgs; // 显式换回来：后面 pushAi 是直接往 this.data.msgs 上 push 的，两边必须是同一个数组
    this.setData({ msgs: msgs, scrollTo: 'm' + id });
    this._persist();
  },
  removeMsg(id) {
    this.data.msgs = this.data.msgs.filter((m) => m.id !== id);
    this.setData({ msgs: this.data.msgs });
    this._persist();
  },

  // 一段话分几条短消息说出去：第一条立刻出，后面每条先冒「正在输入」再落字（像 TA 一句句在说）。
  //   opts = { all:挂每一条的字段, first:只挂第一条(如提醒小标签), last:只挂最后一条(顺手记/评价), done:说完的回调 }
  sayLines(lines, opts) {
    opts = opts || {};
    const arr = (lines || []).filter(Boolean);
    if (!arr.length) { if (opts.done) opts.done(); return ''; }
    const one = arr.length === 1;
    const id = this.pushAi(arr[0], Object.assign({}, opts.all, opts.first, one ? opts.last : null));
    if (one) { if (opts.done) opts.done(); } else { this._streamRest(arr.slice(1), opts.all, opts.last, opts.done); }
    return id;
  },
  _streamRest(rest, allExtra, lastExtra, done) {
    const step = (i) => {
      if (this._unloaded || i >= rest.length) { if (done) done(); return; }
      const tid = this.pushAi('', Object.assign({}, allExtra, { typing: true }));
      const wait = Math.min(1200, 380 + rest[i].length * 20); // 长一点的句子多"想"一会儿，节奏更像人
      setTimeout(() => {
        if (this._unloaded) return;
        this.replaceMsg(tid, Object.assign({ text: rest[i], typing: false }, i === rest.length - 1 ? lastExtra : null));
        step(i + 1);
      }, wait);
    };
    step(0);
  },

  // ── 聊天记录本地留存：退出再进来能接着上次聊（只存这台手机，不上传）──────────
  _histKey() { return HIST_KEY_PREFIX + (this.data.petId || '') + '_' + this.data.mode; },
  _persist() { // 一条条消息落盘太碎，攒一下再写（demo 演示对话不落盘：每次进来都干净开场）
    if (this._demo) return;
    if (this._persistT) clearTimeout(this._persistT);
    this._persistT = setTimeout(() => { this._persistT = null; this._saveHistory(); }, 350);
  },
  _saveHistory() {
    if (this._demo) return;
    if (!this.data.petId) return;
    // 只存重新渲染用得上的字段：过场台词（eph）、正在输入、快答按钮、引导话题都不存，免得恢复出一堆点不动的旧按钮、一轮轮叠
    const items = this.data.msgs
      .filter((m) => m && !m.typing && !m.eph && m.text && m.role !== 'sep')
      .slice(-HIST_MAX)
      .map((m) => ({
        id: m.id, role: m.role, text: m.text,
        isSystemLine: !!m.isSystemLine, hidden: !!m.hidden, histText: m.histText || '',
        reminderTag: m.reminderTag || '', record: m.record || null, memory: m.memory || null,
        goto: m.goto || null, canRate: !!m.canRate, rated: m.rated || '',
      }));
    try {
      if (items.length) wx.setStorageSync(this._histKey(), { v: HIST_VER, ts: Date.now(), msgs: items });
      else wx.removeStorageSync(this._histKey());
    } catch (e) {}
  },
  _clearHistory() { try { wx.removeStorageSync(this._histKey()); } catch (e) {} },
  // 返回「有没有恢复出上次的【真聊天】」：true 时开场不再重放欢迎语，只在末尾放一条分隔线。
  //   只剩「记进小档案啦」这种过场总结时照样摆出来，但返回 false（欢迎语照说）。
  _restoreHistory() {
    if (!this.data.petId) return false;
    let saved = null;
    try { saved = wx.getStorageSync(this._histKey()); } catch (e) {}
    let items = (saved && Array.isArray(saved.msgs)) ? saved.msgs.filter((m) => m && m.text && m.role !== 'sep') : [];
    if (saved && saved.ts && Date.now() - saved.ts > HIST_TTL_MS) { this._clearHistory(); return false; } // 太久远的当新对话开
    const legacy = !!(saved && saved.v !== HIST_VER);
    if (legacy) items = cleanLegacy(items); // 老格式里一轮轮叠出来的过场台词，清一次
    if (!items.length) { if (legacy) this._clearHistory(); return false; }
    // 新消息的 id 是 a/u + 自增号，接着旧记录的最大号往下走，别和恢复出来的撞 id
    items.forEach((m) => { const n = parseInt(String(m.id || '').slice(1), 10); if (n > this._msgSeq) this._msgSeq = n; });
    const msgs = items.map((m) => Object.assign({ typing: false, chips: null, chipsDone: true, record: null, memory: null }, m));
    // 只剩「记进小档案啦」这种过场总结、没有一句看得见的真聊天：不算「上次聊的」，别挂分隔线
    const real = msgs.some((m) => !m.hidden && (!m.isSystemLine || m.reminderTag));
    if (real) msgs.push({ id: 's' + (++this._msgSeq), role: 'sep', text: '以上是我们上次聊的' });
    this.data.msgs = msgs;
    this.setData({ msgs: msgs, scrollTo: 'mend' });
    if (legacy) this._saveHistory(); // 清过的这份立刻按新格式存回去，下次不用再清
    return real;
  },
});
