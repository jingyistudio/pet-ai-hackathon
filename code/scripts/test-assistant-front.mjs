/**
 * AI 对话页（pkg-social/assistant）2026-09-22 那一批 —— 前端单测
 *   吃真文件：vm 沙盒跑小程序源码（真 store / pet-records / assistant-hook / field-chips / breed-list + 真页面），接口打桩。
 *
 * 跑法：node scripts/test-assistant-front.mjs
 *
 *   ① 老记录清一次：v1 里一轮轮叠出来的开场白 / 我在呢 / 补档案问答 / 报错 / 没人答的自动追问 → 只剩真问答；存回 v2
 *   ② 打开秒出：本机有这只的聊天，onLoad 当场就摆出来（不等 /api/me）
 *   ③ 再打开不加东西：接着上次聊时不再说「我在呢」，记录条数不变
 *   ④ 首页气泡 fill=1：只问缺的；答一题、跳一题 → 只留一行「记进小档案啦」，问答过场不落盘；
 *   ⑥ 提醒只说一次：标已读失败，下次打开也不重说；提醒接口超过 3.5 秒不等
 *   ⑧ 按住说话：没插件＝不出按钮；有插件：按住 → 开录 → 边说边出字 → 松开发出去；上滑取消不发；按太短不发
 *   ⑨ 首页气泡算缺口：点过「以后再说」30 天内不算；不是猫狗的不算品种
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const MP = ROOT + '/miniprogram';
let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

// ── 假 wx ──
let STORE = {};
let LOG = {};
let SETTING = { 'scope.record': true };
function resetWx() { STORE = {}; LOG = { toast: [], modal: [], vibrate: 0 }; SETTING = { 'scope.record': true }; }
resetWx();
const wx = {
  getStorageSync: (k) => (k in STORE ? JSON.parse(JSON.stringify(STORE[k])) : ''),
  setStorageSync: (k, v) => { STORE[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: (k) => { delete STORE[k]; },
  showToast: (o) => { LOG.toast.push(o.title); },
  showModal: (o) => { LOG.modal.push(o.title); if (o.success) o.success({ confirm: false }); },
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  navigateTo: () => {}, reLaunch: () => {}, redirectTo: () => {}, navigateBack: () => {},
  vibrateShort: () => { LOG.vibrate += 1; },
  requirePrivacyAuthorize: (o) => o.success && o.success(),
  getSetting: (o) => o.success({ authSetting: Object.assign({}, SETTING) }),
  authorize: (o) => { SETTING[o.scope] = true; o.success && o.success(); },
  openSetting: () => {},
  setClipboardData: () => {},
  makePhoneCall: () => {},
};

function loadCjs(rel, requireMap, extra = {}) {
  let cfg = null;
  const box = Object.assign({
    module: { exports: {} }, console, Date, Math, JSON, Object, Array, String, Number, Promise, RegExp, Error, isNaN, isFinite, parseInt,
    encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout,
    wx, getApp: () => ({ globalData: {} }), Page: (c) => { cfg = c; }, getCurrentPages: () => [],
  }, extra);
  box.exports = box.module.exports;
  box.require = (p) => {
    const key = Object.keys(requireMap).find((k) => p.endsWith(k));
    if (!key) throw new Error('测试没给这个依赖：' + p + '（' + rel + '）');
    return requireMap[key];
  };
  vm.runInContext(readFileSync(MP + rel, 'utf8'), vm.createContext(box), { filename: rel });
  return { cfg, exports: box.module.exports };
}

// 接口桩（每个用例自己换）
const api = {};
const CALLS = { chat: [], updatePet: [], markRead: 0, reminders: 0 };
function resetApi() {
  CALLS.chat = []; CALLS.updatePet = []; CALLS.markRead = 0; CALLS.reminders = 0;
  Object.assign(api, {
    getMe: () => Promise.resolve({ pets: [PET] }),
    updatePet: (id, p) => { CALLS.updatePet.push(p); return Promise.resolve({ pet: {} }); },
    assistantChat: (id, msgs) => { CALLS.chat.push(msgs); return Promise.resolve({ ok: true, reply: '好呀～', record: null, memory: null }); },
    assistantMemories: () => Promise.resolve({ ok: true, memories: [{ id: 'm1', text: '我怕打针', source: 'chat' }] }),
    assistantForget: () => Promise.resolve({ ok: true }),
    getPetReminders: () => { CALLS.reminders += 1; return Promise.resolve({ ok: true, items: [] }); },
    markPetRemindersRead: () => { CALLS.markRead += 1; return Promise.resolve({ ok: true }); },
    getVoiceProfile: () => Promise.resolve({ available: false }),
    voiceChat: () => Promise.resolve({ ok: true, reply: '嗯' }),
  });
}
let PET = null;
resetApi();

const store = loadCjs('/utils/store.js', { './request': { request: () => Promise.resolve({}) } }).exports;
const breedList = loadCjs('/utils/breed-list.js', {}).exports;
const fc = loadCjs('/utils/field-chips.js', { './breed-list.js': breedList }).exports;
const hook = loadCjs('/utils/assistant-hook.js', { './store': store, './field-chips': fc }).exports;
const petRecords = loadCjs('/utils/pet-records.js', { './store': store, './api': api }).exports;

let SPEECH = null; // 假「同声传译」插件：null＝没声明
function loadPage() {
  return loadCjs('/pkg-social/assistant/assistant.js', {
    '/utils/api': api, '/utils/store': store, '/utils/pet-records': petRecords, '/utils/assistant-hook': hook,
    '/utils/subscribe': { requestReminderSub: () => {} }, '/utils/request': { request: () => Promise.resolve({}) },
    '/utils/track': { track: () => {} }, '/utils/breed-list.js': breedList, '/utils/share': { DEFAULT_TITLE: '', DEFAULT_PATH: '' },
    '/utils/tab-nav': { goTab: () => {}, tabOfRoute: () => '', takeIntent: () => null, syncTabBar: () => {} }, // 10-19 带路去底栏标签页走 tab-nav（细节在 test-tab-switch-1019 G）
  }, { requirePlugin: (name) => { if (name === 'WechatSI' && SPEECH) return SPEECH; throw new Error('plugin not defined'); } }).cfg;
}
function makePage(cfg) {
  const page = Object.assign({}, cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data));
  page.setData = function (o) { Object.keys(o).forEach((k) => { this.data[k] = o[k]; }); };
  return page;
}
// 页面上看得见的（不含正在输入、不含 hidden、不含分隔线）
const visible = (p) => p.data.msgs.filter((m) => m.role !== 'sep' && !m.typing && !m.hidden).map((m) => (m.role === 'me' ? '我:' : 'TA:') + m.text);
const savedMsgs = (petId) => { const s = STORE['mm_ai_chat_' + petId + '_care']; return s ? s.msgs : []; };

function setupPet(extra) {
  // 年龄给 2 岁：正好 1 岁会落进「1 岁成长提醒」的窗口，首页气泡优先说成长、不说补档案（那是另一条规则，不是这里要测的）
  PET = Object.assign({ id: 'p1', name: '72号', species: 'dog', breed: '骑士查理王小猎犬', age: '2 岁', profile: {} }, extra || {});
  store.setMyPet({ id: PET.id, name: PET.name, species: PET.species, breed: PET.breed, age: PET.age });
  store.setActivePetId(PET.id);
}

// ════════ ① 老记录清一次 ════════
resetWx(); resetApi(); setupPet();
const legacy = [
  { id: 'a1', role: 'ai', text: '嗨～我是72号。', isSystemLine: true },
  { id: 'a2', role: 'ai', text: '健康、疫苗、吃喝护理，我自己的事我都清楚，想问什么都行～', isSystemLine: true },
  { id: 'a3', role: 'ai', text: '先帮我把小档案补齐好不好～几个小问题，点一下就行，随时能跳过哦', isSystemLine: true },
  { id: 'a4', role: 'ai', text: '我做过绝育了吗？', isSystemLine: true },
  { id: 'u5', role: 'me', text: '未绝育', isSystemLine: true },
  { id: 'a6', role: 'ai', text: '我有什么过敏或忌口吗？', isSystemLine: true },
  { id: 'u7', role: 'me', text: '以后再说', isSystemLine: true },
  { id: 'u8', role: 'me', text: '根据 72号 现在的档案，最值得注意的几件事是什么？' },
  { id: 'a9', role: 'ai', text: 'AI 开小差了，稍后再试～', isSystemLine: true },
  { id: 'u10', role: 'me', text: '它能吃苹果吗？' },
  { id: 'a11', role: 'ai', text: '可以吃一点点苹果，', histText: '可以吃一点点苹果，去籽去核。切小块当零食就好。', canRate: true },
  { id: 'a12', role: 'ai', text: '去籽去核。切小块当零食就好。', isSystemLine: true },
  { id: 'a13', role: 'ai', text: '我在呢～接着说？', isSystemLine: true },
  { id: 'a14', role: 'ai', text: '先帮我把小档案补齐好不好～几个小问题，点一下就行，随时能跳过哦', isSystemLine: true },
  { id: 'a15', role: 'ai', text: '我做过绝育了吗？', isSystemLine: true },
  { id: 'u16', role: 'me', text: '未绝育', isSystemLine: true },
  { id: 'u17', role: 'me', text: '根据 72号 现在的档案，最值得注意的几件事是什么？' },
  { id: 'a18', role: 'ai', text: 'AI 开小差了，稍后再试～', isSystemLine: true },
  { id: 'a19', role: 'ai', text: '我在呢～接着说？', isSystemLine: true },
];
STORE['mm_ai_chat_p1_care'] = { v: 1, ts: Date.now(), msgs: legacy };
STORE['mm_ai_fill_ts_p1'] = Date.now();
let cfg = loadPage();
let pg = makePage(cfg);
pg.onLoad({});
check('① 老记录：只剩真问答（苹果那一问一答两段）',
  JSON.stringify(visible(pg)) === JSON.stringify(['我:它能吃苹果吗？', 'TA:可以吃一点点苹果，', 'TA:去籽去核。切小块当零食就好。']), JSON.stringify(visible(pg)));
check('① 末尾有「以上是我们上次聊的」', pg.data.msgs[pg.data.msgs.length - 1].role === 'sep');
check('① 清过的存回新格式 v2', STORE['mm_ai_chat_p1_care'].v === 2 && STORE['mm_ai_chat_p1_care'].msgs.length === 3, JSON.stringify(STORE['mm_ai_chat_p1_care']).slice(0, 120));

// ════════ ② 打开秒出（不等 /api/me） ════════
resetWx(); resetApi(); setupPet();
STORE['mm_ai_chat_p1_care'] = { v: 2, ts: Date.now(), msgs: [{ id: 'u1', role: 'me', text: '它怕打雷' }, { id: 'a2', role: 'ai', text: '我记住啦', histText: '我记住啦' }] };
STORE['mm_ai_fill_ts_p1'] = Date.now();
let resolveMe;
api.getMe = () => new Promise((r) => { resolveMe = r; });
pg = makePage(loadPage());
pg.onLoad({});
check('② /api/me 还没回来，上次的聊天已经摆出来了', visible(pg).length === 2 && pg.data.petName === '72号', JSON.stringify(visible(pg)));
resolveMe({ pets: [PET] });
await tick(); await sleep(50); await tick();

// ════════ ③ 再打开不加东西 ════════
await sleep(3800); await tick(); // 等提醒最长 3.5 秒 + 落盘 350ms
check('③ 接着上次聊：不再说「我在呢」，看得见的还是那 2 条', visible(pg).length === 2 && !pg.data.msgs.some((m) => /我在呢/.test(m.text)), JSON.stringify(visible(pg)));
pg.onUnload();
check('③ 存下来的也还是 2 条', savedMsgs('p1').length === 2, JSON.stringify(savedMsgs('p1')));
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(3800); await tick(); pg.onUnload();
check('③ 连开两次，记录一条没多', savedMsgs('p1').length === 2, JSON.stringify(savedMsgs('p1').map((m) => m.text)));

// ════════ ④ 首页气泡 fill=1 ════════
resetWx(); resetApi(); setupPet({ profile: { vaccine: '一年内打过' } }); // 缺：绝育、过敏
check('④ 进来之前：首页气泡算出缺 2 项（绝育、过敏）→ 会喊 fill', hook.missingKeyCount('p1', PET, PET.profile) === 2 && hook.buildHook('p1', PET, PET.profile).fill === true);
pg = makePage(loadPage());
pg.onLoad({ fill: '1' });
await tick(); await sleep(4200); await tick(); // 欢迎语两段 + 提醒最多等 3.5 秒
let fillQ = pg.data.msgs.filter((m) => m.chips && !m.chipsDone);
check('④ 开始问第一题：绝育', fillQ.length === 1 && /绝育/.test(fillQ[0].text), JSON.stringify(visible(pg)));
pg.onFillChip({ currentTarget: { dataset: { label: '未绝育', mid: fillQ[0].id } } });
fillQ = pg.data.msgs.filter((m) => m.chips && !m.chipsDone);
check('④ 第二题：过敏', fillQ.length === 1 && /过敏/.test(fillQ[0].text));
pg.onFillChip({ currentTarget: { dataset: { label: '以后再说', mid: fillQ[0].id } } });
await tick(); await sleep(1600); await tick(); // 自动追问 + 回答
const sumLine = pg.data.msgs.find((m) => m.fillSummary);
check('④ 只留一行「记进小档案啦：未绝育」', sumLine && sumLine.text === '记进小档案啦：未绝育', sumLine && sumLine.text);
const hiddenQ = pg.data.msgs.find((m) => m.role === 'me' && m.hidden);
check('④ 自动追问不显示成她说的话，但真的问了（进了上下文）', hiddenQ && /最值得注意/.test(hiddenQ.text) && CALLS.chat.length === 1
  && CALLS.chat[0][CALLS.chat[0].length - 1].content === hiddenQ.text && !visible(pg).some((t) => /最值得注意/.test(t)), JSON.stringify(CALLS.chat[0] || null));
check('④ 绝育真存了（本机档案）', store.getPetData('p1').basic.sterilized === '未绝育');
pg.onUnload();
const saved4 = savedMsgs('p1').map((m) => m.text);
check('④ 记录里没有补档案的问题和她点的答案', !saved4.some((t) => /做过绝育了吗|过敏或忌口|先帮我把小档案|^未绝育$|^以后再说$|^嗨～|想问健康/.test(t)), JSON.stringify(saved4));
check('④ 首页气泡：过敏点过「以后再说」、绝育答了 → 不再喊 fill', hook.missingKeyCount('p1', PET, PET.profile) === 0 && hook.buildHook('p1', PET, PET.profile).fill === false);
const before4 = savedMsgs('p1').length;
pg = makePage(loadPage()); pg.onLoad({ fill: '1' }); await tick(); await sleep(3800); await tick();
check('④ 再从气泡进来：什么都不问', !pg.data.msgs.some((m) => m.chips && !m.chipsDone) && !pg.data.fillOn, JSON.stringify(visible(pg)));
pg.onUnload();
check('④ 记录一条没多', savedMsgs('p1').length === before4, `before=${before4} after=${savedMsgs('p1').length}`);
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(3800);
pg.onSugTap({ currentTarget: { dataset: { q: '帮 TA 补齐档案' } } });
fillQ = pg.data.msgs.filter((m) => m.chips && !m.chipsDone);
check('④ 她自己点「帮 TA 补齐档案」：点过「以后再说」的过敏照问', fillQ.length === 1 && /过敏/.test(fillQ[0].text), JSON.stringify(visible(pg)));
pg.onUnload();

// ════════ ⑤ 没答上来 → 再问一次 ════════
resetWx(); resetApi(); setupPet({ profile: { vaccine: '一年内打过', sterilized: '已绝育', health: { allergies: '无' } } });
STORE['mm_ai_fill_ts_p1'] = Date.now();
let n5 = 0;
api.assistantChat = (id, msgs) => { CALLS.chat.push(msgs); n5 += 1; return n5 === 1 ? Promise.reject(new Error('timeout')) : Promise.resolve({ ok: true, reply: '可以的，少量就好～' }); };
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(3800);
pg.setData({ inputVal: '它能吃梨吗？' }); pg.onSend(); await tick(); await sleep(50);
const err = pg.data.msgs.find((m) => m.retry);
check('⑤ 没连上：气泡下有「再问一次」，宠物口吻', err && /再问我一次/.test(err.text) && err.eph === true, err && err.text);
pg.onRetry({ currentTarget: { dataset: { mid: err.id } } }); await tick(); await sleep(50);
check('⑤ 点了用原话再问，答上来了；她那句只出现一次', visible(pg).filter((t) => t === '我:它能吃梨吗？').length === 1 && visible(pg).includes('TA:可以的，少量就好～') && !pg.data.msgs.some((m) => m.retry),
  JSON.stringify(visible(pg)));
check('⑤ 第二次请求的最后一句就是那句原话', CALLS.chat[1] && CALLS.chat[1][CALLS.chat[1].length - 1].content === '它能吃梨吗？');
api.assistantChat = () => Promise.resolve({ ok: false, reason: 'limit', error: '今天聊得够多啦，明天再来找我吧～' });
pg.setData({ inputVal: '再问一个' }); pg.onSend(); await tick(); await sleep(50);
const lim = pg.data.msgs[pg.data.msgs.length - 1];
check('⑤ 撞每日限额：不给「再问一次」（再问也没用）', lim && /明天再来/.test(lim.text) && !lim.retry, JSON.stringify(lim));
pg.onUnload();
check('⑤ 报错那几句不落盘', !savedMsgs('p1').some((m) => /明天再来|再问我一次/.test(m.text)), JSON.stringify(savedMsgs('p1').map((m) => m.text)));

// ════════ ⑥ 提醒只说一次 ════════
resetWx(); resetApi(); setupPet({ profile: { vaccine: '一年内打过', sterilized: '已绝育', health: { allergies: '无' } } });
STORE['mm_ai_fill_ts_p1'] = Date.now();
const REM = { id: 'r1', dedupeKey: 'growth:dog-1y', kind: 'growth', read: false, body: '主人，我悄悄长到 1 岁啦～', topics: [{ chip: '吃什么', q: '1 岁以后吃什么？' }] };
api.getPetReminders = () => { CALLS.reminders += 1; return Promise.resolve({ ok: true, items: [REM] }); };
api.markPetRemindersRead = () => { CALLS.markRead += 1; return Promise.reject(new Error('net')); }; // 标已读失败
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(2500); await tick();
check('⑥ 第一次打开：TA 主动说了成长提醒', pg.data.msgs.some((m) => m.reminderTag === '成长提醒' && /1 岁/.test(m.text)), JSON.stringify(visible(pg)));
pg.onUnload();
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(2500); await tick();
check('⑥ 标已读失败，第二次打开也不重说（本机记着说过了）', pg.data.msgs.filter((m) => m.reminderTag).length === 1, JSON.stringify(visible(pg)));
pg.onUnload();
resetWx(); resetApi(); setupPet({ profile: { vaccine: '一年内打过', sterilized: '已绝育' } }); // 缺过敏、第一次打开 → 等完提醒就该开始问
api.getPetReminders = () => new Promise(() => {}); // 一直不回
let t0 = Date.now();
pg = makePage(loadPage()); pg.onLoad({}); await tick();
while (!pg.data.fillOn && Date.now() - t0 < 6000) await sleep(100);
check('⑥ 提醒接口一直不回：3.5 秒后照常往下走（开始问过敏），不挂「正在输入」干等', pg.data.fillOn && Date.now() - t0 < 5000 && !pg.data.msgs.some((m) => m.typing), `ms=${Date.now() - t0}`);
pg.onUnload();

// ════════ ⑦ 「TA 记得的事」 ════════
resetWx(); resetApi(); setupPet({ profile: { vaccine: '一年内打过' } });
STORE['mm_ai_fill_ts_p1'] = Date.now();
store.setPetData('p1', { basic: { sterilized: '未绝育' }, health: { weights: [{ id: 'w1', value: 7.5, date: '2026-09-01' }] } });
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(50);
pg.onOpenMemories(); await tick();
const facts = pg.data.memFacts.map((f) => f.k + ':' + f.v);
check('⑦ 小档案：品种、年龄、绝育、疫苗、体重都在', ['品种:骑士查理王小猎犬', '绝育:未绝育', '疫苗:一年内打过', '体重:7.5kg'].every((x) => facts.includes(x)) && facts.some((x) => /^年龄:/.test(x)), JSON.stringify(facts));
check('⑦ 缺的一项：过敏', pg.data.memMissing === '过敏', pg.data.memMissing);
check('⑦ 聊天里记住的也在', pg.data.memList.length === 1 && pg.data.memList[0].text === '我怕打针');
pg.onFillFromSheet();
fillQ = pg.data.msgs.filter((m) => m.chips && !m.chipsDone);
check('⑦ 点「现在告诉 TA」：关掉半屏，在对话里问过敏', !pg.data.memSheet && fillQ.length === 1 && /过敏/.test(fillQ[0].text));
pg.onUnload();

// ════════ ⑧ 按住说话 ════════
resetWx(); resetApi(); setupPet({ profile: { vaccine: '一年内打过', sterilized: '已绝育', health: { allergies: '无' } } });
STORE['mm_ai_fill_ts_p1'] = Date.now();
SPEECH = null;
pg = makePage(loadPage()); pg.onLoad({}); await tick();
check('⑧ 没声明插件：麦克风按钮不出现', pg.data.vInAvail === false);
pg.onUnload();
const MGR = { started: 0, stopped: 0, start(o) { this.started += 1; this.lastOpts = o; }, stop() { this.stopped += 1; } };
SPEECH = { getRecordRecognitionManager: () => MGR };
pg = makePage(loadPage()); pg.onLoad({}); await tick(); await sleep(3800);
check('⑧ 有插件：出现麦克风切换', pg.data.vInAvail === true);
pg.onToggleVoiceInput();
check('⑧ 切到「按住说话」', pg.data.vInMode === true);
pg.onVoiceStart({ touches: [{ clientY: 700 }] }); await tick();
check('⑧ 按住：开始听（中文、最长 60 秒）', MGR.started === 1 && MGR.lastOpts.lang === 'zh_CN' && pg.data.vRec === true);
MGR.onRecognize({ result: '它今天吃了' });
check('⑧ 边说边出字', pg.data.vText === '它今天吃了');
await sleep(550);
pg.onVoiceEnd();
MGR.onStop({ result: '它今天只吃了半碗饭' }); await tick(); await sleep(50);
check('⑧ 松开：识别好的字发出去', CALLS.chat.length === 1 && CALLS.chat[0][CALLS.chat[0].length - 1].content === '它今天只吃了半碗饭' && visible(pg).includes('我:它今天只吃了半碗饭'), JSON.stringify(visible(pg)));
pg.onVoiceStart({ touches: [{ clientY: 700 }] }); await tick();
pg.onVoiceMove({ touches: [{ clientY: 600 }] });
check('⑧ 上滑超过 60：进入「松开取消」', pg.data.vCancel === true);
await sleep(550);
pg.onVoiceEnd(); MGR.onStop({ result: '这句不要' }); await tick();
check('⑧ 上滑松开：不发', CALLS.chat.length === 1 && !visible(pg).includes('我:这句不要'));
pg.onVoiceStart({ touches: [{ clientY: 700 }] }); await tick();
pg.onVoiceEnd(); MGR.onStop({ result: '嗯' }); await tick();
check('⑧ 按太短：不发，温柔提示一句', CALLS.chat.length === 1 && LOG.toast.some((t) => /按住说/.test(t)), JSON.stringify(LOG.toast));
SETTING = {}; // 第一次用：还没给过麦克风权限
const startedBefore = MGR.started;
pg.onVoiceStart({ touches: [{ clientY: 700 }] }); await tick();
check('⑧ 第一次授权那一下：不自动开录（手已经松开了），请她再按一次', MGR.started === startedBefore && SETTING['scope.record'] === true && LOG.toast.some((t) => /按住就能说/.test(t)));
pg.onVoiceEnd();
pg.onUnload();
SPEECH = null;

// ════════ ⑨ 首页气泡算缺口 ════════
resetWx(); resetApi();
const rabbit = { id: 'r9', name: '团团', species: 'rabbit', breed: '', age: '1 岁', profile: { vaccine: '还没打过', sterilized: '未绝育', allergies: '无' } };
check('⑨ 兔子没填品种：不算缺（对话页只问猫狗的品种）', hook.missingKeyCount('r9', rabbit, rabbit.profile) === 0);
const dog = { id: 'd9', name: '豆豆', species: 'dog', breed: '', age: '', profile: {} };
check('⑨ 狗：五项都缺', hook.missingKeyCount('d9', dog, {}) === 5);
hook.markFillSkipped('d9', 'breed'); hook.markFillSkipped('d9', 'age');
check('⑨ 点过两项「以后再说」：只算 3 项', hook.missingKeyCount('d9', dog, {}) === 3 && hook.missingKeyCount('d9', dog, {}, { ignoreSkip: true }) === 5);
STORE.mm_ai_fill_skip['d9:breed'] = Date.now() - 31 * 86400000;
check('⑨ 过了 30 天：又算进去', hook.missingKeyCount('d9', dog, {}) === 4);

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
