// api/pet/family-assistant.js — 家人版「问问 TA」（路由 /api/pet/family-assistant · 家人一起养第二期 2f · 2026-09-30）
//   POST { petId, messages:[{role,content}] } → { ok, reply, urgent, record }
//     气泡下一键记进 TA 的日常——只能存「家人」档（家人只能发家人档，api/posts 那边也卡着）。要人点一下才记，不自动记。
//     text 单独过审，没明确过审一律丢掉（和主人版一样 fail closed）。
//
//   🔴 为什么另起一个、不放宽 api/pet/assistant.js（CARE_SHARING_PLAN §10.2 红线）：
//     主人那个会把主人最近的私密日记喂给模型（buildRecentBlock），还会往「TA 记得的事」里写东西。
//     家人版照 boarding-assistant.js 的写法另起：身份换成「登录 + 是这只的家人」，其余规矩一样。
//   喂给模型的只有：
//     ① familyPetView 那一份档案（lib/pet-access.js：没有开销、遛弯、走丢设置、主人电话微信、拿私密日记写的近况）；
//     ② 最近记下的健康记录，带「谁记的」（主人 / 家人的称呼）——家人最常问的就是「今天喂过药没、谁喂的」；
//     ③ 朋友在照护卡上记的照看记录（主人隐藏的不带）。
//   不做：不读私密日记 / 开销 / 遛弯，不读也不写「TA 记得的事」，不「顺手记」（家人要记就去健康记录里记，那里记得下是谁记的）。
//   内容安全：输入、输出都审；审核没配 / 出错时宁可不答（照 boarding-assistant，非主人 AI 一律 fail closed）。
//   每日用量：按「人 × 宠物 × 天」原子占额（family_assistant_usage），和主人额度、照护卡额度各算各的。
//   急停：FAMILY_AI_ENABLED=false。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { requirePetAccess, familyPetView, FAMILY } from '../../lib/pet-access.js';
import { activeMembership } from '../../lib/pet-members.js';
import { buildFactBlock } from '../../lib/pet-facts.js';
import { listForOwner, noteLine } from '../../lib/care-notes.js';
import { arkChat, hasTextModel } from '../../lib/ark-text.js';
import { checkText } from '../../lib/wechat-sec.js';
import { assertRateLimit } from '../../lib/safety-rate-limit.js';
import { corsPreflight, json, error, noStore, readJson } from '../../lib/http.js';
import { stripMetaTail, replyFromLooseOutput } from '../../lib/ai-reply.js'; // 别把元数据 JSON / 半截 JSON 甩给家人（2026-11-02）

const FAMILY_AI_ENABLED = () => String(process.env.FAMILY_AI_ENABLED || 'true').toLowerCase() !== 'false';
const MAX_TURNS = 10;
const MAX_MSG_CHARS = 600;
const DAILY_LIMIT = Math.max(1, parseInt(process.env.FAMILY_ASSISTANT_DAILY_LIMIT, 10) || 20);
const RECENT_DAYS = 14;
const KIND_LABEL = { vaccines: '疫苗', deworming: '驱虫', cares: '护理', symptoms: '不舒服', poops: '便便', medications: '吃药', weights: '体重' };

function cleanMessages(raw) {
  const out = [];
  for (const m of (Array.isArray(raw) ? raw : [])) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    // 手机传回来的旧回答要是带着元数据尾巴（2026-11-02 之前那种），洗掉再给模型
    let content = String(m.content || '').trim();
    if (m.role === 'assistant') content = stripMetaTail(content);
    content = content.slice(0, MAX_MSG_CHARS);
    if (content) out.push({ role: m.role, content });
  }
  return out.slice(-MAX_TURNS);
}

function parseReply(txt) {
  const raw = String(txt || '').trim();
  if (!raw) return null;
  let s = raw;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  if (fenced) s = fenced[1].trim();
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      const j = JSON.parse(s.slice(a, b + 1));
      const reply = String(j.reply || '').trim();
      let record = null;
      if (j.record && typeof j.record === 'object') {
        const t = String(j.record.text || '').trim().slice(0, 120);
        if (t) record = { kind: 'diary', text: t };
      }
      if (reply) return { reply: reply.slice(0, 1200), urgent: j.urgent === true, record };
    } catch (e) { /* 不是 JSON → 走下面的兜底 */ }
  }
  // 🔴 2026-11-02 以前这里是「原文整段当回答」，会把 {"record":null,…} 甩给家人看。
  //   现在：JSON 前后的文字 / 截断的半句 / 去了尾巴的人话；一个字不剩 → null（handler 退次数、请对方再问）。
  const got = replyFromLooseOutput(raw);
  if (!got.reply) return null;
  const j = got.json || {};
  let record = null;
  if (j.record && typeof j.record === 'object') {
    const t = String(j.record.text || '').trim().slice(0, 120);
    if (t) record = { kind: 'diary', text: t };
  }
  return { reply: got.reply.slice(0, 1200), urgent: j.urgent === true, record };
}

async function consumeDaily(userId, petId) {
  const { rows } = await sql`
    INSERT INTO family_assistant_usage (user_id, pet_id, day, count) VALUES (${userId}::uuid, ${petId}, CURRENT_DATE, 1)
    ON CONFLICT (user_id, pet_id, day) DO UPDATE SET count = family_assistant_usage.count + 1
    WHERE family_assistant_usage.count < ${DAILY_LIMIT}
    RETURNING count`;
  return rows.length > 0;
}
async function refundDaily(userId, petId) {
  try { await sql`UPDATE family_assistant_usage SET count = GREATEST(count - 1, 0) WHERE user_id = ${userId}::uuid AND pet_id = ${petId} AND day = CURRENT_DATE`; } catch (e) { /* 退不回去不挡 */ }
}

// 最近两周记下的健康记录，每行带「谁记的」：主人记的叫「主人」，家人记的用主人给的称呼；没有 by 的老记录算主人的。
async function recentRecordsBlock(pet, viewerId) {
  const h = (pet.profile && pet.profile.health) || {};
  const since = new Date(Date.now() + 8 * 3600e3 - RECENT_DAYS * 86400e3).toISOString().slice(0, 10);
  const rows = [];
  Object.keys(KIND_LABEL).forEach((kind) => {
    (Array.isArray(h[kind]) ? h[kind] : []).forEach((r) => {
      if (r && String(r.date || '') >= since) rows.push({ kind, r });
    });
  });
  if (!rows.length) return '';
  const uids = [...new Set(rows.map((x) => x.r.by && x.r.by.uid).filter(Boolean))];
  const names = {};
  if (uids.length) {
    const { rows: ms } = await sql`
      SELECT user_id, label FROM pet_members WHERE pet_id = ${pet.id} AND user_id = ANY(${uids}::uuid[])
      ORDER BY created_at DESC`;
    ms.forEach((m) => { if (!names[m.user_id]) names[m.user_id] = m.label || '家里人'; });
  }
  const who = (r) => {
    const uid = r.by && r.by.uid;
    if (!uid || uid === pet.ownerId) return '主人';
    if (uid === viewerId) return '你';
    return names[uid] || '家里人';
  };
  const text = (kind, r) => {
    if (kind === 'weights') return `体重 ${r.value}${r.value ? ' 公斤' : ''}`;
    if (kind === 'poops') return `便便${r.none ? '（没拉）' : (r.shape ? '：' + r.shape : '')}${Array.isArray(r.flags) && r.flags.length ? '，' + r.flags.join('、') : ''}`;
    if (kind === 'symptoms') return `不舒服：${(Array.isArray(r.tags) ? r.tags.join('、') : '') || r.note || ''}`;
    if (kind === 'medications') return `吃药：${r.name || ''}${r.dose ? ' ' + r.dose : ''}`;
    return `${KIND_LABEL[kind]}：${r.name || ''}`;
  };
  return rows.sort((a, b) => String(b.r.date).localeCompare(String(a.r.date))).slice(0, 20)
    .map(({ kind, r }) => `- ${String(r.date).slice(0, 10)} ${who(r)}记：${text(kind, r)}${r.note && kind !== 'symptoms' ? `（${String(r.note).slice(0, 40)}）` : ''}`)
    .join('\n');
}

// 照护卡上主人写的「怎么照顾」（buildFactBlock 里没有这几格：怎么喂、别喂什么、厕所、怕什么 / 怎么安抚、作息习惯、叮嘱）。
//   用的是 familyPetView 那一份，主人的电话微信、拿私密日记写的近况本来就不在里面。
function careBlock(view) {
  const b = (view.profile && view.profile.boarding) || {};
  const rows = [['怎么喂', b.feeding], ['吃什么', b.feedWhat], ['别喂', b.forbidden], ['厕所 / 遛弯', b.toilet],
    ['怕什么 / 怎么安抚', b.cautions], ['作息习惯', b.habit], ['主人的叮嘱', b.note], ['急诊医院', b.owner && b.owner.emergencyVet]];
  return rows.filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}：${String(v).trim().slice(0, 200)}`).join('\n');
}

async function friendNotesBlock(pet) {
  try {
    const { items } = await listForOwner({ petId: pet.id, ownerId: pet.ownerId, limit: 10, visibleOnly: true });
    return (items || []).map(noteLine).join('\n');
  } catch (e) { return ''; }
}

async function ask(view, me, history, recent, notes) {
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const name = view.name || 'TA';
  const system = [
    `你是宠物「${name}」的照护小助手（今天是 ${today}）。现在跟你说话的是和主人一起照顾 ${name} 的家里人「${me.label || '家里人'}」。下面是 ${name} 的档案：`,
    '',
    `【档案】\n${buildFactBlock(view)}`,
    ...(careBlock(view) ? ['', `【主人写的怎么照顾】\n${careBlock(view)}`] : []),
    ...(recent ? ['', `【最近两周记下的（新的在前，「你」＝正在跟你说话的这位）】\n${recent}`] : []),
    ...(notes ? ['', `【帮忙照看的朋友在照护卡上记的（新的在前）】\n${notes}`] : []),
    '',
    '回答规则（必须全部遵守）：',
    `1. 只根据上面的内容答「怎么照顾 ${name}」（怎么喂、怕什么、能不能吃、疫苗驱虫、日常习惯、今天谁记了什么）；没有的信息【绝不编造】，如实说"还没人记这个哦"。`,
    '2. 可以结合该品种 / 物种的公开养护常识给建议，但要说清哪些是常识、哪些来自 TA 的档案。',
    '3. 涉及疾病、症状、用药判断时，一律建议联系兽医或主人，不做诊断、不代替就医。',
    '4. 疫苗 / 驱虫到期天数以档案中标注的为准，主动提醒快到期或已过期的项。',
    `5. 主人自己的动态、花了多少钱、主人的联系方式和其他私事，你不知道也不猜；被问到就温柔地说一句"这部分只有主人自己看得到哦"。`,
    `6. 只聊照顾 ${name} 的事；无关话题温柔地拉回来。`,
    '7. 语气：温柔、口语、大白话，像在说一只真实、活生生的小家伙；120 字以内说清楚；不用 emoji；不用任何打卡 / 积分 / 连续天数式表达。',
    '8. 记下的内容只是事实，不要据此判断 TA 生没生病；身体上的问题照第 3 条处理。想记新的，告诉对方"在健康记录里记一条，主人也会看到"。',
    '',
    '输出格式：只输出一个 JSON 对象，不要任何其他文字：',
    '{"reply":"给家里人的回答","urgent":false,"record":null}',
    `record：这一轮家里人说到了 ${name} 今天真实发生的一件事（吃了什么、去了哪儿、做了什么好玩的）、值得记进 TA 的日常 → 换成 {"text":"一句话记录"}（用平常说话的口气写这件事本身，不加评价，不超过 40 字）；只是在提问、没讲发生了什么、或者是身体不舒服的事（照第 3 条处理）→ 保持 null。`,
    '仅当这一轮描述的情况可能需要【尽快就医】时把 urgent 设为 true——红旗信号如：反复呕吐 / 呕吐或便血、抽搐、疑似误食有毒物、呼吸困难、超过一天不吃不喝、精神极差叫不醒、外伤大量出血、中暑。urgent=true 时 reply 里也要明确建议尽快联系兽医或主人。',
  ].join('\n');
  const out = await arkChat({ tag: 'family', temperature: 0.5, maxTokens: 700, deadlineMs: 9000, messages: [{ role: 'system', content: system }, ...history] });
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
    const auth = await requireAuth(req);
    const body = (await readJson(req)) || {};
    const petId = String(body.petId || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    await assertRateLimit({ scope: 'family_ai_user', subject: auth.userId, limit: 10, windowSeconds: 60 });
    // 只给家人：主人用自己那个（会读私密日记的那个本来就是给主人的）
    const { pet } = await requirePetAccess(petId, auth.userId, { allow: [FAMILY] });
    if (!FAMILY_AI_ENABLED()) return json(res, 200, { ok: false, reason: 'not_open', error: '问问 TA 正在休息，稍后再试。' }, req);
    const history = cleanMessages(body.messages);
    if (!history.length || history[history.length - 1].role !== 'user') return json(res, 400, { error: 'messages 需以用户提问结尾' }, req);
    if (!hasTextModel()) return json(res, 200, { ok: false, reason: 'ai_unavailable', error: '小助手还没准备好，过会儿再来。' }, req);

    const inputSec = await checkText(history[history.length - 1].content, { openid: auth.openid, scene: 2, req });
    if (!inputSec.pass || inputSec.skipped) return json(res, 200, { ok: false, reason: 'security', error: '这句话暂时不能帮忙处理，换个照顾 TA 的问题试试。' }, req);

    if (!(await consumeDaily(auth.userId, pet.id))) {
      return json(res, 200, { ok: false, reason: 'limit', error: '今天问得够多啦，明天再来问我吧。要是有急事，记得直接联系主人或兽医。' }, req);
    }
    const view = familyPetView(pet);
    const me = (await activeMembership(pet.id, auth.userId)) || {};
    const out = await ask(view, me, history, await recentRecordsBlock(pet, auth.userId), await friendNotesBlock(pet));
    if (!out) { await refundDaily(auth.userId, pet.id); return json(res, 200, { ok: false, reason: 'ai_unavailable', error: '小助手开小差了，稍后再试。' }, req); }

    const outSec = await checkText(out.reply, { openid: auth.openid, scene: 2, req });
    if (!outSec.pass || outSec.skipped) {
      await refundDaily(auth.userId, pet.id);
      return json(res, 200, { ok: false, reason: 'security', error: '这个问题暂时没法稳妥回答，遇到紧急情况请直接联系主人或兽医。' }, req);
    }
    // 顺手记建议单独过审：违规【或审核不可用】都丢建议、不影响回答（和主人版 assistant.js 一样）。要就医的那一轮不给建议。
    let record = null;
    if (out.record && out.urgent !== true) {
      const recSec = await checkText(out.record.text, { openid: auth.openid, scene: 2, req });
      if (recSec.pass && !recSec.skipped) record = out.record;
    }
    return json(res, 200, { ok: true, reply: out.reply, urgent: out.urgent === true, record }, req);
  } catch (e) {
    return error(res, e);
  }
}
