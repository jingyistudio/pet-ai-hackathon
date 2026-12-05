// 生成中 sc-gen · 接真实出图(/api/genai/image 走方舟 Seedream)
// 流程: 上传照片(来自 create) → 调后端生成 → 进度动画 → 候选页展示结果
// 后端未部署/无 key(预览期)时: 端点回 mock 或请求失败 → 回退 DEMO 形象, 流程仍跑通
const api = require('../../utils/api');
const { track } = require('../../utils/track');
const { lightTap } = require('../../utils/haptics');
const { resolvePersona } = require('../../utils/personas');

// 情绪文案（大白话·一步一句）：把「30-60s 等待」讲成「AI 正在温柔地认识 TA」，比技术词更有期待感。
// 5 句对应进度 5 段（见 _runProgress 的 si 映射），同一时刻只显示当前这一句、柔和交叉淡入。
// ⚠️ 第三句原为「正在记住 TA 的小脾气」——「记住」在这条语义线上会往"留住/纪念"靠（见对外文案铁律）。
//    换成保真语义，顺带把用户注意力引到"像不像"这件我们真正在做的事上。
const STEPS = ['正在为 TA 打光布景', '正在读懂 TA 的表情', '正在对 TA 的花色和体型', '正在为 TA 细细上色', '正在做最后的润色'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 出图整体等待上限（2026-08-06 提审前体检再调）：后端最坏路径 = 火山出图(超时上限 90s) +
//   抠图 60s×失败重试一次 + 取图 15s ≈ 225s；其中「抠图服务缩容到 0 的冷启动」是审核员/
//   部署后第一个用户几乎必撞的（典型 25s 出图 + 60s 抠图首发超时 = 85s，旧值 78s 就差这一口）。
//   前端先判死的代价极高：后端其实成功了却不退额度，用户白丢一次。160s 覆盖「冷启动 + 一次
//   抠图重试」的常见最坏（完整 225s 极端不追——等太久体验更糟，重试会先查旧 taskId 不再扣费）。
const GEN_TIMEOUT = 160000;

// 建档页的草稿（和 pages/create/create.js 的 DRAFT_KEY 同一个键，改一处必须改另一处）。
const CREATE_DRAFT_KEY = 'mm_create_draft';
// 2026-09-19 M-CREATE-RETRY：这张照片不再带回建档页——生成页「换一张照片」、照片里没认出小动物、
//   出图模型画不了这张时调。以前草稿只在建完那一刻才清，失败 / 被拦都不清：
//   回到建档页还是这张，顶上还写着「上次的照片还在，直接开始就行」，照做就再失败一次。
//   只删草稿里的【这一张】（和这次交给出图的是同一份压缩图才删），名字和物种留着。
//   重画一版那条线不存草稿，草稿要是有，那是另一次还没做完的新建，不去碰它。
function dropDraftPhoto(gen) {
  gen = gen || {};
  if (gen.regenPetId || !gen.photo) return;
  try {
    const d = wx.getStorageSync(CREATE_DRAFT_KEY);
    if (!d || typeof d !== 'object' || !d.photoData || d.photoData.front !== gen.photo) return;
    if (!String(d.name || '').trim()) { wx.removeStorageSync(CREATE_DRAFT_KEY); return; }
    d.photoData = { front: '' };
    d.frontSubject = ''; d.frontPersona = ''; d.speciesAuto = false;
    wx.setStorageSync(CREATE_DRAFT_KEY, d);
  } catch (e) {}
}

Page({
  data: {
    safeTop: 20,
    // 建档时可以先不起名字（2026-09-13）→ 这里就叫「TA」。以前兜底成「咪咪」——那是官方示例猫的名字，
    //   用户会读成「它把我家的画成别家的了」。
    name: 'TA',
    petImg: '/assets/mimi-avatar.png',
    steps: STEPS, stepIdx: 0, pct: 0,
    failed: false, // 真实出图失败/超时 → 显式失败态（重新生成/换照片；B4：不再用示例橙猫冒充结果）
    failKind: '',
    failTitle: '这次没画出来',
    failSub: '可能是网络或照片不太清晰，换张正面清晰照通常更好。',
    failPrimaryText: '再画一版',
    failSecondaryText: '换一张照片',
    // 与 App 统一（圆形聚光）：auraOpacity=等待时光晕亮度(随进度渐亮)；revealed=完成时透明形象浮现站定；
    // revealImg=完成时展示的透明形象(resultUrl 抠好的图；无图回退 petImg=透明头像)。
    auraOpacity: 0.3,
    revealed: false,
    revealImg: '',
  },

  onLoad(query) {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    const input = (getApp().globalData && getApp().globalData.genInput) || {};
    // B1：create.js 用 encodeURIComponent 把名字编进 URL（如「狗狗」→ %E7%8B%97%E7%8B%97），
    // 这里必须 decode 回中文；更稳的是优先用内存里的中文名（不经 URL）。
    let qn = '';
    try { qn = query.name ? decodeURIComponent(query.name) : ''; } catch (e) { qn = query.name || ''; }
    // ①(§6.1)：预览图显示用户刚上传的照片(input.photo=dataURL)，不再固定显示 demo 橙猫
    this.setData({ safeTop: top, name: input.name || qn || 'TA', petImg: input.photo || '/assets/mimi-avatar.png' });
    this.startGen(input);
  },

  async startGen(input) {
    this._dead = false;
    // 🔁 排 bug 2-12（2026-10-13）：每一轮编个号。160 秒超时先到时，上一轮的轮询还在跑；这时点「再画一版」
    //   会有两轮同时查同一个任务、各自改 _pollExhausted / _lastTaskId。旧的那轮看到号变了就自己停。
    const round = (this._round = (this._round || 0) + 1);
    this._got = false;
    this._pollExhausted = false; // 每次重开都清：别让上一轮的超时标记污染这一轮的失败归因
    this._netErr = false;        // 同上：这一轮是不是「没连上后台」（失败文案要说真话，见下面 error 分支）
    this._input = input;
    this.setData({
      failed: false, failKind: '', failTitle: '这次没画出来',
      failSub: '可能是网络或照片不太清晰，换张正面清晰照通常更好。',
      failPrimaryText: '再画一版',
      failSecondaryText: '换一张照片',
      pct: 0, stepIdx: 0, auraOpacity: 0.3, revealed: false, revealImg: '',
    });
    // 真实生成请求：直接把(已压缩的)照片交给后端出图。无 key/失败 → null。
    const apiP = input.photo
      ? this.genImage(input, round).catch((e) => {
        console.error('[gen] 出图请求异常:', (e && (e.errMsg || e.message)) || e);
        // 没带 HTTP 状态码＝请求压根没到后台 / 没回来（断网、云通道超时）→ 这才叫「网络」；
        //   带状态码的是后台回了错，不许说成网络问题（2026-09-19 失败文案说真话）。
        this._netErr = !(e && e.status);
        return null;
      })
      : Promise.resolve(null);

    // 进度条与真实出图并行：缓慢持续爬升到 ~95%（越后越慢、始终在动，不卡死），出来了再跳 100%。
    this._runProgress();

    // 等真实结果(最多 GEN_TIMEOUT); 超时/失败 → 显式失败态
    const raced = await Promise.race([apiP, wait(GEN_TIMEOUT).then(() => '__t')]);
    this._got = true;
    const result = (raced && raced !== '__t') ? raced : null;
    const resultUrl = result ? result.url : null;
    const petId = result ? result.petId : '';
    const rerollLeft = result && typeof result.rerollLeft === 'number' ? result.rerollLeft : null; // 后端权威剩余次数
    if (this._dead) return;

    // 出图额度到顶（后端拦截）→ 显式说清是哪种情况，不显示成普通失败（误导用户以为是出错）。
    //   文案由后端按档给（lib/quota.js 的 free 档=新朋友刚用掉免费那张，其余=码的额度用完），
    //   这里只兜底，避免后端老版本没带字段时空白。
    if (result && result.limit) {
      const isFree = result.limitTier === 'free';
      this.setData({
        failed: true,
        failKind: 'limit',
        failTitle: result.limitTitle || (isFree ? '想再做一张？' : '这一轮的次数用完啦'),
        failSub: result.error || (isFree
          ? '每位新朋友可以先免费做一张。想给 TA 换个样子、或者再做一只，输入内测码就能继续。'
          : '这个体验码的次数用完了。换一个码填上，就能接着用这张照片画。'),
        failPrimaryText: isFree ? '输入邀请码' : '输入新的邀请码',
        failSecondaryText: '先回去看看',
      });
      track('generation_result', { ok: false, fallback: false, limit: true, tier: result.limitTier || '' });
      return;
    }

    // 入场券拦下（2026-10-11）：记下「不能不带牌新建」（本机记的旧了 / 从没拉过 /api/me 的人，下次点建档直接去说明页），
    //   扫的那块牌被占了就把它从手里扔掉，然后换成说明页（redirectTo：返回不回到这张没画的进度页）。
    if (result && result.entry) {
      try {
        const gate = require('../../utils/entry-gate');
        gate.remember(false);
        if (result.entry === 'tag_taken') { try { wx.removeStorageSync('mm_pending_tag'); } catch (e) {} }
        track('generation_result', { ok: false, fallback: false, entry: result.entry });
        wx.redirectTo({ url: gate.PAGE + '?from=gen' + (result.entry === 'tag_taken' ? '&taken=1' : '') });
      } catch (e) {}
      return;
    }

    // 出图前「是不是宠物」闸拦下（2026-09-14 · 人脸宠物）：不是出错，是这张照片里没有小动物 → 直接引导换一张。
    //   2026-09-19：后台识别挪到出图时并行跑之后（contract-3），轮询回 code=not_pet 也走这里。
    //   第二颗按钮藏掉：以前它写着「先回去看看」，做的却和主按钮是同一件事（都是换照片）。想走就点右上角 ✕。
    //   这张照片一定会再被拦 → 现在就把它从建档页草稿里删掉，并留标记让建档页回来时清掉照片格（✕ / 返回手势也一样）。
    if (result && result.notPet) {
      this._markDropPhoto(input);
      this.setData({
        failed: true,
        failKind: 'not_pet',
        failTitle: '换一张 TA 的照片吧',
        failSub: result.error || '这张照片里好像没有小动物。换一张能看清 TA 的照片，再画一次。',
        failPrimaryText: '换一张照片',
        failSecondaryText: '',
      });
      track('generation_result', { ok: false, fallback: false, notPet: true });
      return;
    }

    // 出图模型的内容审核拦下了这张照片（2026-09-19 create-10）：再画一版还是同一张、结果一样，
    //   以前却显示「可能是网络有点波动，重试一下」，用户反复白等。后台把 code 带进任务表之后才分得出来；
    //   老后台不带 code，照旧走下面的普通失败。
    if (result && result.blocked) {
      this._markDropPhoto(input);
      this.setData({
        failed: true,
        failKind: 'blocked',
        failTitle: '这张照片没能画出来',
        failSub: '换一张 TA 的照片试试。',
        failPrimaryText: '换一张照片',
        failSecondaryText: '',
      });
      track('generation_result', { ok: false, fallback: false, blocked: true });
      return;
    }

    // 观测出图成功率/超时回退率
    track('generation_result', { ok: !!resultUrl, fallback: !resultUrl });

    // 真实出图失败/超时（且确实发起过出图）→ 显式失败态，给用户控制，不静默丢 DEMO
    if (!resultUrl && input && input.photo) {
      // 超时判定（2026-08-06 修）：除了外层 Promise.race 的 '__t'，genImage 自己轮询耗尽返回 null
      //   同样是超时（之前这条路被归成 'error'，文案说"照片不够清晰"——审核员/用户会被误导去
      //   反复换照片重试、反复扣额度，实际是后端慢）。_pollExhausted 由 genImage 置位。
      const isTimeout = raced === '__t' || this._pollExhausted;
      // 2026-09-19 失败文案说真话：以前除了超时一律写「可能是网络有点波动」——后台明明回了「画失败了」
      //   也这么说。现在只有请求真没到后台 / 没回来（_netErr）才说网络；后台说画失败了就说没画好。
      const isNet = !isTimeout && this._netErr;
      this.setData({
        failed: true,
        failKind: isTimeout ? 'timeout' : (isNet ? 'network' : 'error'),
        failTitle: isTimeout ? '等太久了' : (isNet ? '这次没连上' : '这次没画出来'),
        // ⚠️ 别再写「不会白扣额度」：那是句兑现不了的承诺——重试会先去接这一张回来，
        //   但后端的任务表只活在处理它的那台实例的内存里，实例换了 / 重启了就再也接不回来，
        //   那时只能重新画一张（额度确实会再扣一次）。界面不许许一个自己保证不了的事。
        failSub: isTimeout ? '这张可能还在路上。点再画一版，会先去把它接回来。'
          : (isNet ? '网络有点不稳。等信号好一点，再画一版就行。' : '这一版没画好。再画一版，多数时候就好了。'),
        failPrimaryText: '再画一版',
        failSecondaryText: '换一张照片',
      });
      return;
    }

    // 完成「显影」：膜完全褪去 → 生成好的肖像淡入叠上(resultUrl，无图回退 petImg) → 相纸归位盖「已完成」。
    //   刻意做成安静的「就位」而非撒花弹窗(设计定调：完成是一次克制的落定)。用 AI 形象非真实照(红线)。
    // 先只落 revealImg：让透明形象这张 image 以 opacity:0 先挂载(已有一帧)，
    // 300ms 后再加 .revealed → 才能真的走上浮淡入过渡(同一次 setData 会跳过过渡)。
    this.setData({ pct: 100, stepIdx: 5, revealImg: resultUrl || this.data.petImg, auraOpacity: 0.24 });
    lightTap(); // TA 站上舞台这一刻，轻震一下（失败静默）
    await wait(300);
    if (this._dead) return;
    // 透明形象上浮淡入、站定（接地影同步淡入）
    this.setData({ revealed: true });
    await wait(1500);
    if (this._dead) return;
    // §7.2 AI 初判人格：优先用豆包给的人格代号(input.personaType)，没有→按 petId/名字稳定 hash 落到 8 种之一
    //（同一只永远同一个，绝不写死 ISFP）。只把代号传给候选页，候选页自行补全文案。
    //   种子兜底（2026-09-13）：名字可以晚点起了，没 petId 又没名字时别用空串——空串让所有没起名的都落到同一型。
    const persona = resolvePersona({ type: input.personaType, seed: petId || input.name || (input.photo ? String(input.photo).slice(-48) : String(Date.now())), source: 'ai_guess' });
    // rerollLeft 带去候选页：候选页据此显示「再试一次（剩 N 次）」(后端权威剩余，不再写死 1)。
    const q = (resultUrl ? '&img=' + encodeURIComponent(resultUrl) : '') + (petId ? '&petId=' + encodeURIComponent(petId) : '') + (rerollLeft != null ? '&rerollLeft=' + rerollLeft : '');
    wx.redirectTo({ url: `/pages/candidate/candidate?pt=${encodeURIComponent(persona.type)}${q}` });
  },

  // 进度缓慢爬升到 ~95%：分段越后越慢，始终在动（不卡在某个数字给人「卡死」感）。
  // 真实结果到达(this._got) 或离开页面(this._dead) 即停；成功后由 startGen 跳 100%。
  async _runProgress() {
    let p = 0;
    while (!this._dead && !this._got && p < 95) {
      const inc = p < 60 ? 3 : (p < 85 ? 1 : 0.5);   // 前段快给信心、后段很慢防到顶
      const gap = p < 60 ? 500 : 900;                 // 全程 ≤900ms 一动，配 0.8s 过渡近似连续爬升
      p = Math.min(95, p + inc);
      const si = Math.min(4, Math.floor(p / 19));
      // 等待时光晕随进度渐亮（TA 在光里一点点聚形）
      const aura = 0.3 + 0.35 * (p / 100);
      this.setData({ pct: Math.round(p), stepIdx: si, auraOpacity: Number(aura.toFixed(3)) });
      await wait(gap);
    }
  },

  // 问一声旧任务的近况。故意问【好几次】：单次探测撞上一次网络抖动（catch → null），或者被路由到
  //   「没有这个任务」的另一台实例（后端任务表只在实例内存里，回 'unknown'），都会让调用方误判
  //   「旧任务没了」→ 另起一个新的 → 额度白扣第二次。多问几次就能把这两种抖动滤掉。
  //   拿到确定答复（done / running / error）立刻返回；一直不确定就把最后一次结果原样交回去判断。
  async _probeTask(taskId) {
    let last = null;
    for (let i = 0; i < 3; i++) {
      if (this._dead) return null;
      if (i) await wait(1200);
      last = await api.request('/api/genai/image?taskId=' + encodeURIComponent(taskId)).catch(() => null);
      if (last && (last.status === 'done' || last.status === 'running' || last.status === 'error')) return last;
    }
    return last;
  },

  // 直接把(微信已压缩的)照片 base64 交给后端出图。火山 Seedream 接受 base64（已实测可用），
  // 压缩后照片体积小、单次上传最稳。早前"先传图换 URL"依赖对象存储(COS)，
  // 桶配置异常时反而多一次失败上传、把整条流程拖到超时，故去掉。
  async genImage(input, round) {
    const stale = () => this._dead || (round !== undefined && round !== this._round); // 已经开了新的一轮 → 这轮作废
    const t0 = Date.now();

    // 重试优先复用上一个任务（2026-07-29 修「等超时点重试可能被偷偷多扣一次额度」）：
    //   上次没等到结果就判超时/点了重试，那个任务很可能还在后端跑着、甚至已经跑完——先问一声它的
    //   近况，避免「旧任务悄悄成功 + 这次又发起一个新的、又扣一次额度」的双重扣费。只有旧任务真的
    //   报错了，才会往下走「另起一个新任务」（会真的再扣一次，这时候扣是对的）。
    let taskId = this._lastTaskId || '';
    if (taskId) {
      const t = await this._probeTask(taskId);
      if (t && t.status === 'done' && t.url) {
        // mock 必须拒收（与下面轮询/同步两处对齐）：mock=true 意味着后端没配出图密钥、把用户原照片
        //   原样回给了我们——当成「AI 形象」展示还打 AI 标是双重事故。
        if (t.mock) { console.error('[gen] ✗ 旧任务回的是 mock（出图服务未配置），按失败处理'); this._lastTaskId = ''; return null; }
        this._lastTaskId = '';
        return { url: t.url, petId: t.petId || '', rerollLeft: t.rerollLeft };
      }
      if (t && t.status === 'error') {
        this._lastTaskId = ''; taskId = ''; // 旧任务确实失败了 → 另起一个（这时候再扣一次是对的）
      } else if (!t || t.status === 'unknown') {
        // 「查不到」≠「失败」，两者必须分开处理。后端的任务表只活在【处理它的那台实例的内存里】，
        //   多实例 / 实例重启都会让别的实例回 'unknown'——而额度早在提交那一刻就扣掉了、图很可能
        //   也已经出好。直接判死另起新任务 = 白扣第二次。
        //   所以第一次遇到先接着轮询等它（不重复扣费）；已经这样等过一轮还是查不到，才认它真丢了、
        //   另起一个新的——否则用户会被永远困在等一个再也回不来的任务上，一张图都生不出来。
        if (this._resumedUnknown === taskId) { this._resumedUnknown = ''; this._lastTaskId = ''; taskId = ''; }
        else this._resumedUnknown = taskId;
      }
      // status === 'running' → 原样接着往下轮询
    }

    if (!taskId) {
      // isNewPetFirstShot：这是不是「一只还没落库的新宠物、第一次提交」——决定 free 档走「前 3 只免费」
      // 还是「改样子」共享池子（lib/quota.js）。regen(重画既有宠物) / 已经看过候选图再换照片(isReroll)
      // / 「再试一次」都不算「第一次」。
      const isNewPetFirstShot = (input.mode === 'create' || input.mode === 'create_new') && !input.isReroll;
      // 入场券（2026-10-11）：新宠物第一张要带上一小时内扫到的那块空白牌——后台开关开着时，没牌的人这一步就被拦
      //   （api/genai/image.js），扫空白牌来建档的人不带牌号会被当成没牌（草图 ⑥b 那条路就走不通了）。
      let entryTagId = '';
      if (isNewPetFirstShot) { try { entryTagId = require('../../utils/entry-gate').pendingTag(); } catch (e) {} }
      // 异步：POST 秒回 taskId（避开微信 callContainer 对"挂 8 秒等出图"的 -606001），再快速轮询取结果。
      const start = await api.request('/api/genai/image', {
        // rerollReason = 候选页那六颗 chip 的 id（只传 id，后端白名单查表）。没点过就是空串。
        method: 'POST', data: { imageBase64: input.photo, tier: '40', style: 'plush', async: true, isNewPetFirstShot,
                                rerollReason: input.rerollReason || '', entryTagId },
      });
      // 重新生成次数已用完（后端按内测码分级的权威闸门）→ 不当成「失败」，回特定标记给用户清晰提示。
      if (start && start.status === 'limit') { return { limit: true, limitTier: start.limitTier || '', limitTitle: start.limitTitle || '', error: start.error || '' }; }
      // 入场券拦下（没牌 / 扫的那块牌已经有主人了）：没扣次数、没花出图钱 → 去「一块身份牌，一个 TA 的家」，不显示成出错。
      if (start && (start.status === 'entry_ticket_required' || start.status === 'tag_taken')) { return { entry: start.status }; }
      // 出图前「是不是宠物」闸拦下（2026-09-14 · 人脸宠物，api/genai/image.js）：没扣次数，引导换一张照片。
      if (start && start.status === 'not_pet') { return { notPet: true, error: start.error || '' }; }
      taskId = start && start.taskId;
      if (!taskId) {
        // 后端未支持异步(旧版) → start 可能直接是同步结果
        return (start && !start.mock && start.url) ? { url: start.url, petId: start.petId || start.id || '', rerollLeft: start.rerollLeft } : null;
      }
      this._lastTaskId = taskId; // 记下来：万一这次又超时、用户点了重试，下次先查它而不是又开一个新的
    }

    this._pollExhausted = false;
    for (let i = 0; i < 100; i++) {  // 100×1.5s=150s，配合 GEN_TIMEOUT 160s（后端冷启动最坏路径见顶部注释）
      if (stale()) return null;
      await wait(1500);
      if (stale()) return null;
      const t = await api.request('/api/genai/image?taskId=' + encodeURIComponent(taskId)).catch(() => null);
      if (t && t.status === 'done' && t.url) {
        // ⚠️ mock 必须拒收（2026-08-06 补，与下面同步分支的 !start.mock 对齐）：mock=true 意味着
        //   后端没配出图密钥、把用户原照片原样回给了我们——当成"AI 形象"展示还打 AI 标是双重事故。
        if (t.mock) { console.error('[gen] ✗ 后端返回 mock（出图服务未配置），按失败处理'); this._lastTaskId = ''; return null; }
        this._lastTaskId = ''; // 已经拿到结果，清掉——避免下次意外又去查一个早就用完的旧任务
        return { url: t.url, petId: t.petId || '', rerollLeft: t.rerollLeft }; // rerollLeft=后端权威剩余,带去候选页显示
      }
      if (t && t.status === 'error') {
        console.error('[gen] ✗ 出图失败:', t.error, t.code || '');
        this._lastTaskId = '';
        // 2026-09-19：后台把失败原因（code）写进任务表以后，这两种要和普通失败分开说（老后台不带 code → 普通失败）。
        //   ⚠️ t.error 是后台 / 模型的原始报错，不给用户看，文案用前端自己的。
        if (t.code === 'not_pet') return { notPet: true, error: '' };            // contract-3：出图时并行跑的识别判定没有小动物
        if (t.code === 'content_blocked') return { blocked: true };             // create-10：出图模型的内容审核拦下了这张
        return null;
      }
    }
    if (stale()) return null;
    console.error('[gen] ✗ 轮询超时 · 耗时=' + (Date.now() - t0) + 'ms（taskId 留着，点重试会先去接它，接不回来才重新画）');
    this._pollExhausted = true; // 告诉失败态：这是超时不是出错，文案别引导人换照片
    return null;
  },

  // 失败态：只给「重试 / 换照片」。B4：绝不把示例橙猫当成用户的生成结果展示（不伪装）。
  onRetry() {
    if (this.data.failKind === 'limit') {
      wx.redirectTo({ url: '/pages/beta/beta?returnTo=generating' });
      return;
    }
    // 这张照片里没有小动物 / 模型画不了这张：再画还是这张，直接去换
    if (this.data.failKind === 'not_pet' || this.data.failKind === 'blocked') { this.onChangePhoto(); return; }
    this.startGen(this._input || {});
  },
  // 第二颗按钮（2026-09-19 M-CREATE-RETRY）：以前恒定绑 onChangePhoto，只换了字——
  //   次数用完时写着「先回去看看」，做的却是新开一页建档页。现在按字办事：「先回去看看」就是回上一页。
  onSecondary() {
    if (this.data.failKind === 'limit') { this.onCancel(); return; }
    this.onChangePhoto();
  },
  // 留标记给建档页：回去时把这张照片清掉（建档页 onShow / onLoad 读 createDropPhoto），草稿里的这张也删掉。
  _markDropPhoto(input) {
    try {
      const app = getApp();
      app.globalData = app.globalData || {};
      app.globalData.createDropPhoto = true;
    } catch (e) {}
    dropDraftPhoto(input || this._input || (getApp().globalData && getApp().globalData.genInput));
  },
  onChangePhoto() {
    // 多宠物：换照片回创建页要保住「新建一只 / 重画哪只」的意图（不然会退回覆盖第一只）。
    const gen = (getApp().globalData && getApp().globalData.genInput) || {};
    this._dead = true;
    this._markDropPhoto(gen);
    // 2026-09-19 M-CREATE-RETRY：上一页就是建档页（生成页就是从那儿 navigateTo 进来的）→ 直接回那一页。
    //   以前一律 redirectTo 新开一页建档页，原来那页还压在底下：点左上角返回会看到同一个建档页再出现一次，
    //   每失败一圈栈里多一层，满 10 层后建档页的「开始」点了没反应。回那一页，「新建 / 重画哪只」的意图也都还在。
    let prevIsCreate = false;
    try {
      const pages = getCurrentPages() || [];
      const prev = pages.length >= 2 ? pages[pages.length - 2] : null;
      prevIsCreate = !!prev && String(prev.route || '').replace(/^\//, '') === 'pages/create/create';
    } catch (e) {}
    if (prevIsCreate) {
      wx.navigateBack({ delta: 1, fail: () => this._redirectCreate(gen) });
      return;
    }
    this._redirectCreate(gen);
  },
  // 上一页不是建档页时（建档页那次是栈满 redirectTo 过来的）才新开一页。
  _redirectCreate(gen) {
    gen = gen || {};
    const parts = [];
    if (gen.createNew) parts.push('createNew=1');
    else if (gen.regenPetId) parts.push('regenPetId=' + encodeURIComponent(gen.regenPetId));
    // 只【延续】已经存在的 reroll 标记，绝不无条件补一个：
    //   ① 这只本来就已经看过候选图、这次是重做（gen.isReroll）→ 不带的话，绕一圈失败页就把标记洗掉了，
    //      「新宠物第一次免费」的名额能被反复刷；
    //   ② 真·第一次就生成失败的用户 → 他什么都没拿到，不该被推去花更紧张的「改样子」额度。
    if (gen.isReroll) parts.push('reroll=1');
    wx.redirectTo({ url: '/pages/create/create' + (parts.length ? '?' + parts.join('&') : '') });
  },

  onUnload() { this._dead = true; },
  onCancel() {
    this._dead = true;
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) });
  },
});
