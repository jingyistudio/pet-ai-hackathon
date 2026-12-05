// 性格测试 sc-quiz · 7 题选项 → 8 型人格。
// 完成 → 落库（mm_persona_<petId> + /api/quiz 带 petId）→ redirect 到「性格报告页」展示身份证（不再内联、不再做完就消失）。
// ⚠️ 结果一律【按宠物】存：以前存在不带宠物的全局键上，多宠家庭给第二只测出来的性格会顶掉第一只主页上的。
const store = require('../../utils/store');
const singlePage = require('../../utils/single-page');
const { track } = require('../../utils/track');
// 8 型人格全套文案抽到共享常量（生成端/测试端/展示端同一份，详见 utils/personas.js + UI_DEAI_DESIGN §7.1）
const { PERSONAS, personaOfTags } = require('../../utils/personas');

const QUESTIONS = [
  // ⚠️ 2026-08-21：选项不能写死猫狗行为——这套题所有物种都会做（养蛇养鸟的人也在填）。
  //   原来是「汪/喵一声警告」「清晨遛弯」，兔子鹦鹉守宫都对不上；改成任何动物都成立的说法。
  { q: 'TA 看到陌生人会怎么做？', opts: ['凑上去打招呼', '先躲起来观察', '装作没看见', '出声警告'] },
  { q: 'TA 最喜欢的时间段？', opts: ['清晨最精神', '午后晒太阳', '傍晚玩耍', '深夜蹦迪'] },
  { q: '拿出零食时 TA？', opts: ['立刻冲过来', '矜持地等一等', '先闻一闻', '看都不看'] },
  { q: 'TA 的睡姿通常是？', opts: ['摊成一张饼', '卷成一团', '找个高处', '黏着主人'] },
  { q: '面对新玩具，TA？', opts: ['玩到坏为止', '玩两下就丢', '警惕地绕圈', '完全无视'] },
  { q: '出门 TA 最想？', opts: ['认识新朋友', '探索新路线', '到处找吃的', '赶紧回家'] },
  { q: 'TA 表达爱的方式？', opts: ['蹭蹭你', '送你「礼物」', '安静陪着你', '大声呼唤你'] },
];

Page({
  data: {
    safeTop: 20,
    total: QUESTIONS.length,
    idx: 0,
    pct: Math.round((1 / QUESTIONS.length) * 100),
    cur: QUESTIONS[0],
    score: 0,
    petName: '',   // 「给 图图 的小测试」：有就出这一行，让页面知道是在为谁测
    petAva: '',
    sel: -1,       // 本题选中的选项（170ms 主色回音后翻题；翻题时复位 -1）
  },

  onLoad() {
    let top = 20;
    try {
      const i = (wx.getWindowInfo && wx.getWindowInfo()) || (wx.getSystemInfoSync && wx.getSystemInfoSync()) || {};
      if (i.statusBarHeight) top = i.statusBarHeight;
    } catch (e) {}
    this.setData({ safeTop: top });
    this._picks = [];   // 每题选了第几个选项（下标即题号）。见 onOpt 的说明
    try {
      const mp = (store.getMyPet && store.getMyPet()) || null;
      this.setData({ petName: (mp && mp.name) || '', petAva: (mp && (mp.avatar || mp.imageUrl)) || '' });
    } catch (e) {}
    wx.showShareMenu && wx.showShareMenu({ menus: ['shareAppMessage'] });
  },

  // 结果 = PERSONAS[score % 8]，而 score 就是「每题选了第几个选项」的累加。
  // ⚠️ 所以 score 必须永远等于【当前这份答卷】重新算一遍的结果：原来只留一个累加数、点「返回上一题」
  //    只退题号不退分，改完答案旧那一分还留在里面 → 测出来的性格不是他答的，而且页面上完全看不出来
  //    （2026-08-07 修）。改成留一份逐题的选择 _picks，每次从头加一遍，怎么来回翻都不会算错。
  onOpt(e) {
    if (this._locking) return;              // 回音那 170ms 里再点不算数
    // 朋友圈单页模式：存不了、测完也跳不到报告页（以前点完最后一题没反应）→ 先说一句（排 bug 2-11）
    if (singlePage.blockIfSinglePage('点下面「前往小程序」，就能测了')) return;
    const idx = this.data.idx;
    const choice = Number(e.currentTarget.dataset.i) || 0;
    this._locking = true;
    this.setData({ sel: choice });          // 先让选中的那格亮一下（主色实心），再翻题——点按有回音
    const picks = (this._picks || []).slice(0, idx); // 只保留这一题之前的；后面的（如果翻回来过）一律作废
    picks[idx] = choice;
    this._picks = picks;
    const score = this._sum(picks);
    const next = idx + 1;
    const go = () => {
      this._locking = false;
      if (next >= QUESTIONS.length) {
        // 就近归类（宠物测试重好玩，不求严谨）。复制一份 + 打 source=quiz（别改共享常量），
        // 宠物房据此让「测试结果」覆盖「AI 初判」（§7.4）。
        const result = Object.assign({}, PERSONAS[score % PERSONAS.length], { source: 'quiz' });
        this.savePersona(result);
        // 测完直接落到性格报告页（常驻、可反复看、可分享）。redirect 不把 quiz 留在栈里。
        wx.redirectTo({ url: '/pages/persona/persona?from=quiz' });
        return;
      }
      this.setData({ idx: next, score, cur: QUESTIONS[next], pct: Math.round(((next + 1) / QUESTIONS.length) * 100), sel: -1 });
    };
    setTimeout(go, 170);
  },

  // 当前测的是哪一只：切宠记忆 → 本地宠物 → 落过库的 mm_pet_id（'mine' 是占位、不算真 id）。
  // ⚠️ 同一份逻辑现在有三份，改一处必须三处一起改（等哪次动 utils/store.js 时抽成一个导出函数收口）：
  //    ① 这里　② pages/persona/persona.js 顶部的 myPetId()　③ pages/visitor/visitor.js 的 _myPetId()
  //    优先级与 components/pet-switcher 保持一致，别另起一套。
  myPetId() {
    const clean = (v) => { const s = String(v || '').trim(); return (s && s !== 'mine') ? s : ''; };
    let id = '';
    try { id = clean(store.getActivePetId && store.getActivePetId()); } catch (e) {}
    if (!id) { try { const mp = (store.getMyPet && store.getMyPet()) || null; id = clean(mp && mp.id); } catch (e) {} }
    if (!id) { try { id = clean(wx.getStorageSync('mm_pet_id')); } catch (e) {} }
    return id;
  },

  // 落库：本地按【这一只】持久（mm_persona_<petId>）+ 后端 best-effort（/api/quiz 带 petId 写对那只）。
  //   本地那个 petId 有可能已经失效（宠物转走了、删过宠但本地键还留着）→ 后端会降级写到账号里的第一只，
  //   并在响应里告诉我们真正写到了哪只；拿到就把本地也对齐过去（见 _reconcile），别让两边各说各话。
  //   后端自己认不出「哪几个标签是用户挑的」——8 型的默认标签只存在于小程序端的 personas.js。
  //   所以这里把【上一型的默认标签】一起传上去当判据：
  //     现在库里的 tags 和上一型默认的一模一样 → 用户没动过 → 重测就更新；
  //     只要有一处不同（加过、删过、自己写过）→ 那是他挑的 → 一个字不动。
  //   拿不到上一型（宠物还没落库 / 没有 persona）→ 不传，后端维持「测完就更新」的老口径。
  _prevDefaultTags() {
    try {
      const p = (store.getMyPet && store.getMyPet()) || null;
      // 2026-09-22：现在的小标签逐字等于【任何一型】自带的那组 → 系统替 TA 填的 → 重测就换。
      //   只认「上一型」不够：性格从别的路改过一次（出图那页点「像」换了一型、别的设备测过），上一型就已经不是
      //   填标签的那一型了，后端比对不上，当成「主人挑的」一直留着——主页于是「社交小太阳」底下挂「独立 高冷 口是心非」。
      const hit = personaOfTags(p && p.tags);
      if (hit) return hit.tags.slice();
      const t = p && p.persona && p.persona.type;
      if (!t) return null;
      const def = (PERSONAS || []).find((x) => x.type === t);
      return (def && Array.isArray(def.tags)) ? def.tags.slice() : null;
    } catch (e) { return null; }
  },

  savePersona(result) {
    const petId = this.myPetId();
    this._writeLocal(result, petId);
    try {
      const { request } = require('../../utils/request');
      const data = { persona: result };
      if (petId) data.petId = petId;
      const prev = this._prevDefaultTags();
      if (prev) data.prevDefaultTags = prev;
      // 失败不打扰用户：本地已经存好、报告页照常出；只把原因留在控制台便于排查。
      request('/api/quiz', { method: 'POST', data: data })
        .then((resp) => { this._reconcile(result, petId, resp); })
        .catch((err) => { console.warn('[quiz] 性格结果同步后端失败（本地已存，报告页照常显示）', err); });
    } catch (e) { console.warn('[quiz] 性格结果同步请求未发出', e); }
  },

  // 本地写一份：读侧只认 mm_persona_<petId> 这份（宠物房 / 报告页都是）。
  _writeLocal(result, petId) {
    const saved = petId ? Object.assign({}, result, { petId: petId }) : result;
    try {
      if (petId) wx.setStorageSync('mm_persona_' + petId, saved);
      // ⛳ 退役标记（grep：mm_persona 全局镜像退役）——下一个人看到这里请照这条判断：
      //   这行全局镜像现在只剩两个用处：① 还认不出是哪只（宠物没落库）时唯一的落点；
      //   ② 老版本装过的用户，宠物房 pet.js / 报告页 persona.js 仍会把它当「老数据」兜底显示。
      //   等这两条都不需要了（＝pet.js `resolveDisplayPersona` 与 persona.js `readQuizPersona` 里的
      //   legacy 兜底分支删掉时），**这一行镜像和 persona.js 的老数据兜底一起删**，别只删一半。
      wx.setStorageSync('mm_persona', saved);
    } catch (e) {}
    return saved;
  },

  // 后端说真正写到了哪只 → 本地对齐到同一只，否则换台设备/重装后性格永远是旧的。
  //   （原来那份 mm_persona_<失效 id> 留着不动：那只已经不在这个账号里，读不到、也不会串到别人身上。）
  _reconcile(result, sentPetId, resp) {
    const r = resp || {};
    if (!r.ok) { console.warn('[quiz] 性格结果没能落库：' + (r.reason || 'unknown')); return; }
    const realId = String(r.petId || '').trim();
    if (!realId || realId === sentPetId) return;
    console.warn('[quiz] 本地宠物 id 与账号对不上，性格结果已写到 ' + realId + '（本地原为 ' + (sentPetId || '空') + '），本地同步对齐');
    this._writeLocal(result, realId);
  },

  // 测试中途的分享（社交货币：拉朋友也来测）。回报纯社交，无解锁/换次数（红线）
  onShareAppMessage() {
    track('share_to_chat', { source: 'quiz' });
    return {
      title: '来测测你家宝贝是什么性格 →',
      // 🔁 排 bug 2-5（2026-10-13）：卡上写「来测测」，朋友点开就该是测一测——以前落首页，首页没有测一测入口
      path: '/pages/quiz/quiz?from=share',
      imageUrl: '',
    };
  },
  // 朋友圈（单页模式）：同样拉朋友来测。回报纯社交（红线）
  onShareTimeline() {
    track('share_to_timeline', { source: 'quiz' });
    return {
      title: '来测测你家宝贝是什么性格 →',
      query: 'from=quiz',
      imageUrl: '',
    };
  },

  _sum(picks) {
    return (picks || []).reduce((s, v) => s + (Number(v) || 0), 0);
  },

  onBack() {
    if (this.data.idx > 0) {
      const prev = this.data.idx - 1;
      // 退回上一题 = 那一题要重答 → 连它的选择一起丢掉，分数跟着退回去（不退分就是「改了答案不算数」）
      const picks = (this._picks || []).slice(0, prev);
      this._picks = picks;
      this.setData({ idx: prev, score: this._sum(picks), cur: QUESTIONS[prev], pct: Math.round(((prev + 1) / QUESTIONS.length) * 100) });
      return;
    }
    wx.navigateBack({ delta: 1, fail: () => wx.reLaunch({ url: '/pages/pet/pet' }) });
  },
});
