// api/pet/boarding-assistant.js — 寄养专用 AI「问问 TA」沙箱（路由 /api/pet/boarding-assistant）。
//   给临时照顾这只宝贝的人一个能对话的数字分身：只答【照护卡上已有的信息】（健康/过敏/性格/习惯/急诊），
//   把「卡片」变「活的分身」。POST { token, messages:[{role,content}], code? } → { ok, reply, urgent }。
//
//   🔒 全线红线（EXEC_BRIEF_FOSTER §4）：
//   1. 私密永不外泄：只喂 lib/pet-facts.buildFactBlock（白名单档案+persona），【绝不读 pet_logs 日记/账本/遛弯】——
//      源头切断：本文件根本不 import buildRecentBlock，寄养侧上下文里不存在私密日记。
//   2. 只读：不写主人任何档案（无「顺手记」，assistant 的 record 逻辑寄养版整个不做）。
//      2026-09-15 起还会读「这几天的照看记录」（朋友在这张卡上记的最近 10 条，lib/care-notes），照样只读、不写。
//   3. 同寿命可作废：token 失效/过期 → 直接 {ok:false,reason:'expired'}，据实时回源判活，不靠缓存。
//   5. 无奖励：不给任何生成次数/积分。
//   7. 去 emoji + 对外文案铁律：system prompt 自信温柔；医疗免责保留（涉病情让联系兽医/主人）。
//
//   独立成本护栏：懒建 boarding_assistant_usage(token/day/count)，按 token 原子占额，绝不和主人额度(assistant_usage)混。
//   内容安全：先审用户输入，再审模型输出；openid=云托管注入的 x-wx-openid，退回前端 wx.login code→code2session。
//            这是公开 bearer 入口，审核未配置或异常时宁可不答，也不把未审文本交给模型或访客。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { getPetById } from '../../lib/pets.js';
import { resolveBoardingToken } from '../../lib/boarding.js';
import { buildFactBlock } from '../../lib/pet-facts.js';
import { listForCard, noteLine } from '../../lib/care-notes.js';
import { clientIp, corsPreflight, json, error, noStore, readJson } from '../../lib/http.js';
import { arkChat, hasTextModel } from '../../lib/ark-text.js'; // 豆包文本唯一出口（2026-09-22 · 旧 1.5-pro 下线中、第一发就 429）
import { checkText } from '../../lib/wechat-sec.js';
import { getWxOpenid } from '../../lib/auth.js';
import { code2Session } from '../../lib/wechat.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { noteCareAi } from '../../lib/care-ai-stats.js';
import { stripMetaTail, replyFromLooseOutput } from '../../lib/ai-reply.js'; // 别把元数据 JSON / 半截 JSON 甩给照顾的人（2026-11-02）

//   加起来还在小程序通道 15 秒以内——以前审核没有超时，微信那头一卡，手机上就只剩「网络不太顺」。
const SEC_BUDGET_MS = 2500;
// 审核这一下没接上（超时 / 服务没配 / 出错）≠ 这句话有问题：换一句能再试的说法，别让照顾的人以为问错了。
const BUSY_TEXT = '小助手这会儿有点忙，稍后再问我一次～';
function secUnavailable(sec) { return !!(sec && (sec.skipped || sec.failClosed)); }

// Existing feature keeps its current behaviour unless an operator explicitly turns
// this kill switch off. It lets support stop public AI replies without a rebuild.
const BOARDING_AI_ENABLED = String(process.env.BOARDING_AI_ENABLED || 'true').toLowerCase() !== 'false';

const MAX_TURNS = 10;        // 只带最近 10 轮对话（上下文成本护栏）
const MAX_MSG_CHARS = 600;   // 单条消息长度上限
// 每日轻限额（内测成本护栏，按 token 计）：豆包免费池全 App 共用，防被当免费闲聊机器人刷穿。
const DAILY_LIMIT = Math.max(1, parseInt(process.env.BOARDING_ASSISTANT_DAILY_LIMIT, 10) || 20);

// ── 每日用量：懒建小表(不动 init.js·仿 assistant_usage/invites 先例) + 原子「先占后退」计数 ────────
let _usageReady = false;
async function ensureUsageTable() {
  if (_usageReady) return;
  await sql`CREATE TABLE IF NOT EXISTS boarding_assistant_usage (
    token TEXT NOT NULL,
    day DATE NOT NULL,
    count INT NOT NULL DEFAULT 0,
    PRIMARY KEY (token, day)
  )`;
  // 2026-09-19 care-6：这张表以前拿照护卡的【原文钥匙】当键（卡还开着时，拿到这张表就能打开卡、看到主人电话），
  //   注销账号时按 boarding_tokens.token（摘要）去删也一行都对不上。现在只存摘要（见 consumeDaily 的调用处）。
  //   每个新容器起来清一次还留着原文的旧行——只是「今天问了几次」的计数，清掉＝当天从 0 重新数，没有别的影响。
  //   🔴 判据必须是 left(token,3) <> 'h1_'（'h1_' = lib/secret-token.js 的摘要前缀）：
  //      别写 length(token) <> 64（摘要是 'h1_'+64 位＝67 位，会把新行也删掉），
  //      也别写 NOT LIKE 'h1_%'（LIKE 里 '_' 是通配符，原文刚好以 h1 开头的会漏掉）。
  try { await sql`DELETE FROM boarding_assistant_usage WHERE left(token, 3) <> 'h1_'`; } catch (e) { console.warn('[pet/boarding-assistant] 清旧计数失败，下次再清:', e && e.message); }
  _usageReady = true;
}
// 原子占一次额度（并发安全）：超限返回 false。按卡计——每张交接卡一份配额，绝不动主人额度。
//   传进来的是卡的摘要（resolved.tokenKey），不是原文钥匙（2026-09-19 care-6）。
async function consumeDaily(token) {
  await ensureUsageTable();
  const { rows } = await sql`
    INSERT INTO boarding_assistant_usage (token, day, count) VALUES (${token}, CURRENT_DATE, 1)
    ON CONFLICT (token, day) DO UPDATE SET count = boarding_assistant_usage.count + 1
    WHERE boarding_assistant_usage.count < ${DAILY_LIMIT}
    RETURNING count
  `;
  return rows.length > 0;
}
// AI 没答上来（超时/挂了）→ 退还这次额度，别让用户白扣（best-effort）。
async function refundDaily(token) {
  try { await sql`UPDATE boarding_assistant_usage SET count = GREATEST(count - 1, 0) WHERE token = ${token} AND day = CURRENT_DATE`; } catch (e) { /* 退还失败不阻塞 */ }
}

// 客户端带来的对话历史 → 干净的 messages（只认 user/assistant、限轮数限长度）。
function cleanMessages(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const m of arr) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    // 手机传回来的旧回答要是带着元数据尾巴（2026-11-02 之前那种），洗掉再给模型，免得它照着错格式接着写
    let content = String(m.content || '').trim();
    if (m.role === 'assistant') content = stripMetaTail(content);
    content = content.slice(0, MAX_MSG_CHARS);
    if (!content) continue;
    out.push({ role: m.role, content });
  }
  return out.slice(-MAX_TURNS);
}

// 内容安全用的 openid：① 云托管网关注入的 x-wx-openid（生产主路径，零配置）；
//   ② 退回前端静默 wx.login 的 code → code2session（未配 AppSecret 会抛，吞掉）；③ 都没有 → null（审核服务仍会决定是否可答）。
async function resolveOpenid(req, code) {
  const injected = getWxOpenid(req);
  if (injected) return injected;
  if (code) { try { const wx = await code2Session(String(code)); return (wx && wx.openid) || null; } catch (e) { /* 未配 AppSecret/换取失败 → 放行匿名 */ } }
  return null;
}

// 模型输出 → { reply, urgent }。约定输出 JSON；带围栏/夹杂文字尽力剥；
//   JSON 里没 reply → 用 JSON 前后的文字 / 截断的半句 / 去了尾巴的人话（lib/ai-reply.js）；一个字不剩 → null（退次数、请对方再问）。
//   🔴 2026-11-02 以前最后一道是「原文整段当回答」，会把 {"urgent":false,…} 甩给照顾的人看。
//   寄养版【不做顺手记 record】——寄养人不写主人档案。
function parseReply(txt) {
  const raw = String(txt || '').trim();
  if (!raw) return null;
  let s = raw;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  if (fenced) s = fenced[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const j = JSON.parse(s.slice(start, end + 1));
      const reply = String(j.reply || '').trim();
      if (reply) return { reply: reply.slice(0, 1200), urgent: j.urgent === true };
    } catch (e) { /* 非合法 JSON → 走下面的兜底 */ }
  }
  const got = replyFromLooseOutput(raw);
  if (!got.reply) return null;
  return { reply: got.reply.slice(0, 1200), urgent: !!(got.json && got.json.urgent === true) };
}

async function notesBlockFor(pet, resolved) {
  try {
    const notes = await listForCard({ petId: pet.id, ownerId: resolved.ownerId, since: resolved.createdAt, limit: 10 });
    return notes.map(noteLine).join('\n');
  } catch (e) { return ''; }
}

async function askDoubao(pet, history, notesBlock) {
  const today = new Date().toISOString().slice(0, 10);
  const name = pet.name || 'TA';
  const system = [
    `你是宠物「${name}」的照护小助手（今天是 ${today}），正帮临时照顾 ${name} 的人度过这几天。下面是 ${name} 的照护档案：`,
    '',
    `【档案】\n${buildFactBlock(pet)}`,
    ...(notesBlock ? ['', `【这几天的照看记录（帮忙照看的朋友在卡上记的，新的在前）】\n${notesBlock}`] : []),
    '',
    '回答规则（必须全部遵守）：',
    `1. 只根据上面的档案答「怎么照顾 ${name}」（怎么喂、怕什么、能不能吃、疫苗/驱虫、日常习惯、紧急怎么办）；档案里没有的信息【绝不编造】，如实说"主人还没记这个哦"。`,
    '2. 可以结合该品种/物种的公开养护常识给照顾建议，但要说清哪些是常识、哪些来自 TA 的档案。',
    `3. 涉及疾病、症状、用药判断时，一律建议联系兽医或主人，不做诊断、不代替就医。`,
    `4. 疫苗/驱虫到期天数以档案中标注的为准，主动提醒快到期或已过期的项。`,
    `5. 你只知道"照顾 ${name} 需要的信息"。被问到主人的隐私（住址、年龄、花了多少钱、主人其他事等）一律温柔回一句："我只知道照顾 TA 需要的信息哦"，不要透露、也不要猜。`,
    `6. 只聊照顾 ${name} 的事；无关话题温柔地拉回来。`,
    '7. 语气：温柔、口语、大白话，像在说一只真实、活生生的小家伙；120 字以内说清楚；不用 emoji；不用任何打卡/积分/连续天数式表达。',
    '8. 照看记录是朋友随手记下的事实（吃了没、便便怎么样、喂过药没），可以用来答「今天喂过没 / 上次喂药是什么时候」；不要据此判断 TA 生没生病，身体上的问题照第 3 条让联系兽医或主人。',
    '',
    '输出格式：只输出一个 JSON 对象，不要任何其他文字：',
    '{"reply":"给照顾者的回答","urgent":false}',
    `仅当照顾者这一轮描述的情况可能需要【尽快就医】时把 urgent 设为 true——红旗信号如：反复呕吐/呕吐或便血、抽搐、疑似误食有毒物（巧克力/药物/百合等）、呼吸困难、超过一天不吃不喝、精神极差叫不醒、外伤大量出血、中暑。普通咨询、轻微或单次的小状况一律 false。urgent=true 时 reply 里也要明确建议尽快联系兽医或主人。`,
  ].join('\n');
  // 2026-09-22：走 lib/ark-text（旧的 1.5-pro 在方舟是 Retiring，第一发就 429）；总预算 9 秒——
  //   手机 callContainer 一次最多等 15 秒，前后还有读卡、内容安全两次、记账。
  const out = await arkChat({
    tag: 'boarding',
    temperature: 0.5,
    maxTokens: 700,
    deadlineMs: 9000,
    messages: [{ role: 'system', content: system }, ...history],
  });
  if (!out) return null;
  return parseReply(out.text);
}

// 纯函数导出（只给本地自测用，运行时路由只认 default export）：scripts/test-ai-reply-tail-1102.mjs 对着真文件跑
export { parseReply, cleanMessages };

export default async function handler(req, res) {
  corsPreflight(res, req);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const body = await readJson(req);
    const token = String(body.token || '').trim();
    if (!token) { noteCareAi('badRequest'); return json(res, 400, { error: 'token required' }, req); }

    await assertRateLimit({ scope: 'boarding_ai_token', subject: token, limit: 10, windowSeconds: 60 });
    await assertRateLimit({ scope: 'boarding_ai_ip', subject: clientIp(req), limit: 30, windowSeconds: 60 });

    // 同寿命可作废：token 失效/过期即拒答（实时回源判活，不靠缓存）。
    const resolved = await resolveBoardingToken(token);
    if (!resolved) { noteCareAi('expired'); return json(res, 200, { ok: false, reason: 'expired' }, req); }
    if (!BOARDING_AI_ENABLED) { noteCareAi('notOpen'); return json(res, 200, { ok: false, reason: 'not_open', error: '问问 TA 正在休息，稍后再试。' }, req); }
    const pet = await getPetById(resolved.petId);
    if (!pet) { noteCareAi('expired'); return json(res, 200, { ok: false, reason: 'expired' }, req); }

    const history = cleanMessages(body.messages);
    if (!history.length || history[history.length - 1].role !== 'user') {
      noteCareAi('badRequest');
      return json(res, 400, { error: 'messages 需以用户提问结尾' }, req);
    }
    if (!hasTextModel()) { noteCareAi('noModel'); return json(res, 200, { ok: false, reason: 'ai_unavailable', error: '小助手还没准备好，过会儿再来～' }, req); }

    // Public, bearer-token AI must fail safe. We never send clearly unsafe input to
    // the model, and an unavailable review service is not a reason to show raw output.
    const openid = await resolveOpenid(req, body.code);
    const inputSec = await checkText(history[history.length - 1].content, { openid, scene: 2, req, budgetMs: SEC_BUDGET_MS });
    if (secUnavailable(inputSec)) {
      noteCareAi('secInUnavailable');
      return json(res, 200, { ok: false, reason: 'busy', error: BUSY_TEXT }, req);
    }
    if (!inputSec.pass) {
      noteCareAi('secInBlocked');
      return json(res, 200, { ok: false, reason: 'security', error: '这句话暂时不能帮忙处理，换个照顾 TA 的问题试试。' }, req);
    }

    // 每日轻限额（按 token）：先原子占额（并发安全），AI 真没答上来再退还。
    //   计数的键用卡的摘要（resolved.tokenKey），不用请求里的原文钥匙（2026-09-19 care-6）。
    const allowed = await consumeDaily(resolved.tokenKey);
    if (!allowed) {
      noteCareAi('limit');
      return json(res, 200, { ok: false, reason: 'limit', error: '今天问得够多啦，明天再来问我吧～ 要是有急事，记得直接联系主人或兽医。' }, req);
    }

    const out = await askDoubao(pet, history, await notesBlockFor(pet, resolved));
    if (!out) {
      await refundDaily(resolved.tokenKey);
      noteCareAi('modelFail');
      return json(res, 200, { ok: false, reason: 'ai_unavailable', error: '小助手开小差了，稍后再试～' }, req);
    }

    // 内容安全：展示给照顾者的 reply 出门前过 checkText。公开 bearer 入口不能
    // 因审核不可用而放行原文；安全降级同时退还本次额度。
    const secReply = await checkText(out.reply, { openid, scene: 2, req, budgetMs: SEC_BUDGET_MS });
    if (secUnavailable(secReply)) {
      await refundDaily(resolved.tokenKey);
      noteCareAi('secOutUnavailable');
      return json(res, 200, { ok: false, reason: 'busy', error: BUSY_TEXT }, req);
    }
    if (!secReply.pass) {
      await refundDaily(resolved.tokenKey);
      noteCareAi('secOutBlocked');
      return json(res, 200, { ok: false, reason: 'security', error: '这个问题暂时没法稳妥回答，遇到紧急情况请直接联系主人或兽医。' }, req);
    }
    noteCareAi('ok');
    return json(res, 200, { ok: true, reply: out.reply, urgent: out.urgent === true }, req);
  } catch (e) {
    noteCareAi(e && e.status === 429 ? 'rateLimited' : 'error');
    return error(res, e);
  }
}
