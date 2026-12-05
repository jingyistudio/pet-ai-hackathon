// api/pet/assistant.js — AI 助手 v0「懂你家这只」的健康小助手（路由 /api/pet/assistant）。
//   规格：CONTENT_AI_SYSTEM_SPEC_2026-07-03 §6。定位=查档案+品种常识+到期提醒+引导填写，不做通用闲聊/情感陪伴。
//   POST { petId, messages:[{role:'user'|'assistant', content}] }
//     → 组 prompt：②档案(品种/年龄/体重/绝育/疫苗/驱虫/过敏/病史，含到期天数) + ①最近私密日记/公开动态 + persona
//     → 豆包(ARK_API_KEY + ARK_MODEL_TEXT，与 logs-summary/pet-bio 同一套，≈¥0) → { ok, reply, record }
//   record=顺手记建议：模型觉得这轮聊到的事值得记录时给 { kind:'diary'|'health', text }，前端一键成记录（回流数据）。
//
//     旧规则里三条互相打架 → ①硬性「100 字以内」知识问题答不完 ②「档案里没有的绝不编造」被理解成
//     "通用常识也不敢答" ③「无关话题岔回来」把养宠知识也一起岔掉了（问自制猫饭回"我不太懂啦"）。
//     现在改成【两种答法 + 三色灯】：
//       · A 类=关于我自己的事 → 只据档案答、没有就说没记、60-100 字、撒娇口吻（原行为不变）。
//       · B 类=养宠知识（喂养/疫苗/行为/自制饭/猫狗差异/品种）→ 必须认真答、200-400 字、结合档案给"对我而言"的建议。
//       · 🟢绿灯直接答 / 🟡黄灯(自制饭·换粮·控重·保健品)给原则+禁忌但【绝不给精确配方克数】/ 🔴红灯只分诊不诊断、
//         永不给药名剂量、urgent=true 时不限字数并给「现在能做/绝对别做」。
//     配套：禁 markdown（<text> 会原样渲染 ** 和 #，只能用「· 」+ 空行）；max_tokens 700→1400；
//     parseReply 加"截断兜底"（长回答更容易顶到上限 → 半截 JSON 不能直接甩给用户看）。
//   📊 缺口日志 assistant_questions：只记【知识类】提问(topic≠other)，用来定下一步知识库该写哪些词条。
//     去标识化——不存 user_id / pet_id，只留 问题文本(≤200字)+topic+answered+species+breed。ASSISTANT_QLOG=0 可关。
//
//   🔒 红线：仅宠物主人可调(requireOwnPet)；私密日记只喂给主人本人的提问；system prompt 强制「关于我自己的事只据档案答、
//       不下诊断、不给药名剂量、涉病情建议咨询兽医」；医疗免责由前端常驻展示。v0 不建向量库，档案+近期记录直接塞上下文。
//   已接 checkText 内容安全：主人输入 + 最终展示的 reply / 顺手记建议 / 要记住的事都过审（违规→兜底话术；审核服务自身挂→回「有点忙」、不放行原文，fail-closed，与照护卡一致）。
//   ⏸ 对外正式版前（上线纪律）：与社交一起评估算法备案；体验版先收反馈。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
// 豆包文本唯一出口（2026-09-22）：旧的 doubao-1.5-pro-32k 在方舟是 Retiring，平台把次数压到几乎为 0，第一发就 429，
import { arkChat, hasTextModel } from '../../lib/ark-text.js';
import { checkText } from '../../lib/wechat-sec.js';
// 「卡片同款事实块」抽到公共模块，寄养版沙箱 AI(api/pet/boarding-assistant) 复用同一份，行为不变。
//   （daysUntil/dueText/healthLines 也一并抽出并 export，供寄养版按需用；本文件只需 buildFactBlock。）
//   ⚠️ buildRecentBlock(读私密日记 pet_logs)【留在本文件、不抽】——寄养侧永不用。
import { buildFactBlock } from '../../lib/pet-facts.js';
import { GOTO_PROMPT, resolveGoto } from '../../lib/assistant-goto.js';
import { unfence, splitTrailingJson, stripMetaTail, extractReplyLoose } from '../../lib/ai-reply.js'; // 别把元数据 JSON 甩给用户（2026-11-02）
// 养宠知识词条库（第 2 步）：提问 → 先查库 → 命中就把权威事实注入 prompt 并让回答带出处。
//   纯常量 + 内存检索，不碰数据库、不额外调 AI，所以既不加钱也不加延迟。规格见 PET_KB_PLAN_2026-07-29 §2。
import { retrieve as kbRetrieve, buildKbBlock, strictestLevel, normSpecies, kbCoversSpecies } from '../../lib/kb/index.js';
//   （source='chat'，与主人手写的记忆卡分开存），下次对话自动带上 → 一个月后 TA 还记得你说过什么。
//   ⚠️ 刻意【不存聊天原文】：只存 TA 自己提炼的一句话。原文留在用户手机本地，服务器一句不收——
//      既是隐私上最干净的做法，也避开了「用户私密聊天出境」这个我们答不了的合规问题。
import { createChatMemory, deleteMemory, listMemories, updateChatMemory } from '../../lib/pet-voice.js';

const MAX_TURNS = 10;        // 只带最近 10 轮对话（上下文成本护栏）
const MAX_MSG_CHARS = 600;   // 单条消息长度上限
const RECENT_LOGS = 12;      // 最近私密日记条数
const RECENT_POSTS = 5;      // 最近公开动态条数
const MAX_REPLY_CHARS = 1400; // 展示上限：知识类答 200-400 字，留足余量；超出截断（防跑飞刷屏）
const MEM_MAX_CHARS = 60;    // 一条记忆最多 60 字：要的是「怕打雷」这种一句话特点，不是聊天摘要
const MEM_TOTAL_MAX = 60;    // 一只宠物最多存 60 条；满了就不再自动记（用户删掉几条才继续攒）
const MEM_PROMPT_MAX = 16;   // 注入 prompt 的条数上限（成本护栏；超出部分靠「TA 记得的事」列表页看）
const MEM_EXTEND_MIN_GAIN = 6; // 比旧那条至少多出 6 个字才算「说得更细」，否则只是换个说法，不值得改写
// ⏱ 时间预算（2026-09-22）：小程序 callContainer 一次请求最多等 15 秒（官方上限，request.js 里写的 40 秒从没生效过）。
//   以前模型单发就给 25 秒——慢一点手机那头 15 秒先放弃、报「网络不太顺」，后台却照样答完、照样存了记忆、次数照扣。
//   现在按「进门起 13.5 秒内一定回话」往回扣：读库 → 模型（最多 9.5 秒，含换备用模型）→ 内容安全（每次最多 2.5 秒、并排跑）→ 存记忆。
const REPLY_BY_MS = 13500;
const MODEL_MAX_MS = 9500;
const AFTER_MODEL_MS = 3000;  // 给内容安全 + 存记忆留的时间
const SEC_CHECK_MS = 2500;
// 收上来的「用户问了什么」直接就是「该写哪些词条」，不用再人工归类一遍。
const TOPICS = ['rookie', 'feeding', 'routine', 'behavior', 'emergency', 'species', 'breed', 'other'];
// 每日轻限额（内测成本护栏）：豆包免费池全 App 共用（出图/视频也靠它），防被当免费闲聊机器人刷穿。
const DAILY_LIMIT = Math.max(1, parseInt(process.env.ASSISTANT_DAILY_LIMIT, 10) || 30);

// ── 每日用量：懒建小表(不动 init.js，同社交懒建先例) + 原子「先占后退」计数 ────────
let _usageReady = false;
async function ensureUsageTable() {
  if (_usageReady) return;
  await sql`CREATE TABLE IF NOT EXISTS assistant_usage (
    pet_id TEXT NOT NULL,
    day DATE NOT NULL,
    count INT NOT NULL DEFAULT 0,
    PRIMARY KEY (pet_id, day)
  )`;
  _usageReady = true;
}
// 原子占一次额度：并发下也不会超发（比"先查后加"安全）。超限返回 false。
async function consumeDaily(petId) {
  await ensureUsageTable();
  const { rows } = await sql`
    INSERT INTO assistant_usage (pet_id, day, count) VALUES (${petId}, CURRENT_DATE, 1)
    ON CONFLICT (pet_id, day) DO UPDATE SET count = assistant_usage.count + 1
    WHERE assistant_usage.count < ${DAILY_LIMIT}
    RETURNING count
  `;
  return rows.length > 0;
}
// AI 没答上来（超时/挂了）→ 退还这次额度，别让用户白扣（best-effort）。
async function refundDaily(petId) {
  try { await sql`UPDATE assistant_usage SET count = GREATEST(count - 1, 0) WHERE pet_id = ${petId} AND day = CURRENT_DATE`; } catch (e) { /* 退还失败不阻塞 */ }
}

// ── 缺口日志：只记【知识类】提问，攒「该写哪些知识库词条」的真实需求（懒建表，同 assistant_usage 先例）────
//   🔒 去标识化：不存 user_id / pet_id——这张表的用途只有"内容选题"，不需要知道是谁问的。
//   写失败一律吞掉：这是运营用的旁路，绝不能影响主人拿到回答。
let _qlogReady = false;
const QLOG_ON = process.env.ASSISTANT_QLOG !== '0';
async function logQuestion({ question, topic, answered, species, breed }) {
  if (!QLOG_ON) return;
  if (!topic || topic === 'other') return; // 闲聊/问自家档案的不入库（无内容选题价值 + 少存一份用户文本）
  try {
    if (!_qlogReady) {
      await sql`CREATE TABLE IF NOT EXISTS assistant_questions (
        id BIGSERIAL PRIMARY KEY,
        asked_on DATE NOT NULL DEFAULT CURRENT_DATE,
        topic TEXT,
        answered BOOLEAN,
        species TEXT,
        breed TEXT,
        question TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`;
      _qlogReady = true;
    }
    await sql`INSERT INTO assistant_questions (topic, answered, species, breed, question)
      VALUES (${topic}, ${answered === true}, ${String(species || '').slice(0, 40)},
              ${String(breed || '').slice(0, 40)}, ${String(question || '').slice(0, 200)})`;
  } catch (e) { /* 旁路，绝不阻塞回答 */ }
}

// ── 「TA 记得的事」：读 / 去重 / 落库 ──────────────────────────────────────────
//   查库失败一律当「没有记忆」继续答——记忆是锦上添花，绝不能因为它挂了让主人问不到话。
async function loadChatMemories(petId, userId) {
  try {
    return await listMemories(petId, userId, { sources: ['owner', 'chat'], limit: MEM_TOTAL_MAX });
  } catch (e) { console.warn('[pet/assistant] 读记忆失败，按无记忆继续:', e && e.message); return []; }
}

// 归一化后比对：去掉标点/空格/常见语气词再看是否互相包含。
//   模型很爱把同一件事换个说法再说一遍（「怕打雷」/「我害怕打雷声」），逐字比对根本挡不住，
//   一个月后列表里就会堆出十条同义句。包含关系判重虽然糙，但挡掉的正是这一类。
function memKey(t) {
  return String(t || '').toLowerCase().replace(/[\s，。、,.!！?？~～;；:：'"「」（）()]/g, '').replace(/^(?:我|主人|ta|他|她)+/, '');
}
// → { mode:'skip' }         已经记过了（或空文本），什么都不做
//   { mode:'extend', id }   同一件事，但这次说得更细 → 改写那一条，而不是并排堆两条
//   { mode:'new' }          真·新的事
//   ⚠️ 撞上的若是主人【手写】的记忆卡（source='owner'）一律 skip：人家亲手写的字，AI 不许改。
function resolveMemoryConflict(text, existing) {
  const k = memKey(text);
  if (!k) return { mode: 'skip' };
  for (const m of existing || []) {
    const e = memKey(m && m.text);
    if (!e) continue;
    if (e === k) return { mode: 'skip' };
    if (e.includes(k)) return { mode: 'skip' };            // 旧的已经涵盖这次说的，没有新信息
    if (k.includes(e)) {
      // 长出来的字数太少 = 只是同一句话换了个说法（「我怕打雷」→「我害怕打雷」），没有新信息，别改。
      if (k.length - e.length < MEM_EXTEND_MIN_GAIN) return { mode: 'skip' };
      // 确实说得更细了（「我肠胃弱」→「我肠胃弱，吃鸡肉会拉肚子」）→ 改写那一条
      return (m.source === 'chat' && m.id) ? { mode: 'extend', id: m.id } : { mode: 'skip' };
    }
  }
  return { mode: 'new' };
}

// 落一条自动记忆。返回 { id, text } 给前端显示「我记住了 · 不用记」，任何失败都返回 null（静默，不影响回答）。
async function saveChatMemory(petId, userId, text, existing) {
  const t = String(text || '').trim().slice(0, MEM_MAX_CHARS);
  if (!t) return null;
  const hit = resolveMemoryConflict(t, existing);
  if (hit.mode === 'skip') return null;
  // 记满只挡【新增】：把已有的一条说得更细是零增长，不该被上限连坐。
  if (hit.mode === 'new' && (existing || []).length >= MEM_TOTAL_MAX) return null;
  try {
    const m = hit.mode === 'extend'
      ? await updateChatMemory(petId, userId, hit.id, t)
      : await createChatMemory(petId, userId, t);
    return m ? { id: m.id, text: m.text } : null;
  } catch (e) { console.warn('[pet/assistant] 存记忆失败:', e && e.message); return null; }
}

async function requireOwnPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

// 内容安全，但最多等 SEC_CHECK_MS：checkText 自己的请求没有超时（lib/wechat-sec.js），微信那头慢一次就能把整轮拖过 15 秒。
//   等不到 = 按「审核服务自身挂了」（failClosed）处理——调用方一律 fail-closed（不放行未过审文本），并留一行日志。
function checkWithin(text, opts) {
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.warn('[pet/assistant] 内容安全 ' + SEC_CHECK_MS + 'ms 没回，按审核服务不可用处理');
      resolve({ pass: false, failClosed: true, reason: 'sec_timeout' });
    }, SEC_CHECK_MS);
  });
  return Promise.race([checkText(text, opts), late]).finally(() => clearTimeout(timer));
}

// ①最近记录块：私密日记（主人本人问自己宠物，私密也读，spec §6）+ 这只的动态。查询失败不阻塞回答。
//   2026-10-08 入场券批：动态不再只读「作者是主人」的——家人发在 TA 页上的「家人」档主人本来就看得到，也读进来
//   （聊天里顺手记成家人档、家人在家人版聊天里记的，都在这里）；家人自己写的「仅自己」不会有（家人只能发家人档），
//   保险起见仍只认 主人自己写的 / visibility 是 family、public 的。导出给 scripts/test-post-circle.mjs 测。
export async function buildRecentBlock(petId, userId) {
  const parts = [];
  // 日记和动态两次查库同时发（体检 9b · 2026-11-06：以前一个等一个，海外库多吃一个来回）；各自失败照旧各自跳过
  const logsP = sql`
      SELECT log_date, type, text FROM pet_logs
      WHERE pet_id = ${petId} AND owner_id = ${userId}::uuid
      ORDER BY log_date DESC, created_at DESC LIMIT ${RECENT_LOGS}
    `;
  const postsP = sql`
      SELECT created_at, text, tags FROM pet_posts
      WHERE pet_id = ${petId} AND removed_by IS NULL AND text_ok = true
        AND (owner_id = ${userId}::uuid OR COALESCE(visibility, 'public') IN ('family', 'public'))
      ORDER BY created_at DESC LIMIT ${RECENT_POSTS}
    `;
  logsP.catch(() => {}); postsP.catch(() => {});
  try {
    const { rows } = await logsP;
    if (rows.length) {
      parts.push('最近的日记：');
      rows.forEach((r) => {
        const d = r.log_date instanceof Date ? r.log_date.toISOString().slice(0, 10) : String(r.log_date).slice(0, 10);
        parts.push(`- ${d}［${r.type || 'other'}］${String(r.text || '').replace(/\s+/g, ' ').slice(0, 80)}`);
      });
    }
  } catch (e) { /* 日记表不可用时跳过，不阻塞 */ }
  try {
    const { rows } = await postsP;
    if (rows.length) {
      parts.push('最近的动态：');
      rows.forEach((r) => {
        const d = r.created_at instanceof Date ? r.created_at.toISOString().slice(0, 10) : String(r.created_at).slice(0, 10);
        const tags = Array.isArray(r.tags) && r.tags.length ? `（${r.tags.join('、')}）` : '';
        parts.push(`- ${d} ${String(r.text || '').replace(/\s+/g, ' ').slice(0, 60)}${tags}`);
      });
    }
  } catch (e) { /* 社交表未建(懒建)时跳过 */ }
  return parts.join('\n') || '（还没有日记和动态记录）';
}

// 客户端带来的对话历史 → 干净的 messages（只认 user/assistant、限轮数限长度）。
function cleanMessages(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const m of arr) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    // 历史只存在手机上、每轮原样传回来：11-02 之前那几条带尾巴的回答（正文 + {"record":…}）在这里洗掉尾巴，
    //   不然模型看见「自己上一轮就是这么写的」，会接着照这个错格式写。
    let content = String(m.content || '').trim();
    if (m.role === 'assistant') content = stripMetaTail(content);
    content = content.slice(0, MAX_MSG_CHARS);
    if (!content) continue;
    out.push({ role: m.role, content });
  }
  return out.slice(-MAX_TURNS);
}

// 排版清洗：小程序 <text> 不认 markdown，** 和 # 会原样显示成乱码感的符号。
//   模型偶尔仍会带出来 → 统一清成「· 」列表 + 空行分段（前端气泡就是这么排的）。
function stripMarkdown(s) {
  return String(s || '')
    .replace(/\*\*([\s\S]+?)\*\*/g, '$1')       // **加粗** → 去掉星号
    .replace(/(^|\n)\s{0,3}#{1,6}\s*/g, '$1')   // ### 标题 → 去掉井号
    .replace(/(^|\n)\s{0,3}[-*+]\s+/g, '$1· ')  // - 列表 → 「· 」
    // 模型常把「· 」直接接在上一句后面（"…毛球。· 我肠胃比较弱"），气泡里会挤成一坨 → 句末标点后的「· 」另起一行。
    //   只认【句末标点 + · + 空格】这一种形态，不会误伤人名里的间隔号（玛丽·居里 前面没有句末标点、后面也没空格）。
    .replace(/([。！？；：!?;:])\s*·[ \t　]+/g, '$1\n· ')
    .replace(/\n{3,}/g, '\n\n')                 // 连续空行压成一个
    .trim();
}

// 截断兜底 extractReplyLoose：2026-11-02 挪进 lib/ai-reply.js（照护卡 / 家人两个助手也要用，它们以前截断了会把 `{"reply":"半句话` 整串甩出去）。

// 元数据 JSON + 已经定好的正文 → 返回给 handler 的那一包（record / memory / goto / urgent / topic / answered 的规矩都在这一处）
function withMeta(j, reply) {
  let record = null;
  if (j.record && typeof j.record === 'object' && (j.record.kind === 'diary' || j.record.kind === 'health')) {
    const t = String(j.record.text || '').trim().slice(0, 120);
    if (t) record = { kind: j.record.kind, text: t };
  }
  const topic = TOPICS.indexOf(j.topic) >= 0 ? j.topic : 'other';
  // memory=这一轮听出来的、值得【长期】记住的一句话（和 record 不是一回事：record 记「这次发生了什么」，
  //   memory 记「TA 长期就是这样」）。模型给 null / 空串 / 太长的一坨都当没有。
  const memory = stripMarkdown(j.memory).trim().slice(0, MEM_MAX_CHARS) || null;
  return {
    reply: reply.slice(0, MAX_REPLY_CHARS),
    record,
    memory,
    // 「带路」：模型只给一个 id，真实路径由 lib/assistant-goto 的白名单查出来。
    //   模型不许自由拼路径——拼错一个字用户就点到空白页，比没有按钮更糟；
    //   而且它可能拼出管理后台那种内部页。id 认不出就是 null，静默不给按钮。
    goto: String(j.goto || '').trim() || null,
    urgent: j.urgent === true,
    topic,
    answered: j.answered !== false, // 模型没给就当答上了，只有明确说 false 才记成缺口
  };
}
const NO_META = { record: null, memory: null, goto: null, urgent: false, topic: 'other', answered: false };

// 模型输出 → { reply, record, memory, goto, urgent, topic, answered }。约定输出一个 JSON、正文在 reply 里；四条路依次试：
//   ① 正常格式（带围栏 / 前后夹几个字也行）：JSON 里 reply 有字 → 用它；
//   ② 11-02 线上那种「正文 + 后面跟一个没有 reply 的元数据 JSON」：JSON 前后的文字当正文，元数据照 ① 的规矩取；
//   ③ 截断：{"reply":"半句话 被 max_tokens 砍断、没有右花括号 → 抠 reply 字段；
//   ④ 最后兜底：去掉围栏和结尾的元数据（完整的、半截的都去），剩下的人话当正文；一个字都不剩 → null（handler 回「再问我一次」并退次数）。
//   🔴 任何一条路都不许把 { … } 甩给用户。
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
      const reply = stripMarkdown(j.reply).trim();
      if (reply) return withMeta(j, reply);
    } catch (e) { /* 非合法 JSON → 走下面几条兜底 */ }
  }
  // ② 正文在 JSON 外面：用整段原文（去了围栏记号）找结尾的元数据——正文在围栏外、JSON 在围栏里时，上面 s 只剩 JSON，正文会丢
  const tail = splitTrailingJson(unfence(raw));
  if (tail) {
    // reply 有字就用它（① 没认出来只是因为正文里另有个花括号）；没有才拿 JSON 前后的文字
    const text = stripMarkdown(tail.json.reply).trim() || stripMarkdown(stripMetaTail(tail.before + '\n' + tail.after)).trim();
    if (text) return withMeta(tail.json, text);
  }
  // ③ 兜底必须放在 end>start 判断【之外】：被 max_tokens 砍断的输出根本没有右花括号，
  //   放在里面会整段跳过、把 `{"reply":"半句话` 原样甩给用户看（本地用例实测踩到过）。
  const loose = stripMarkdown(extractReplyLoose(s));
  if (loose) return Object.assign({ reply: loose.slice(0, MAX_REPLY_CHARS) }, NO_META);
  // ④ 正文 + 半截元数据（{"record":null,"memo… 被砍断）也走这里：只留前面的人话
  const plain = stripMarkdown(stripMetaTail(raw)).trim();
  if (plain) return Object.assign({ reply: plain.slice(0, MAX_REPLY_CHARS) }, NO_META);
  return null;
}

// 记忆块：把「TA 一直记得的事」摆给模型看。两个作用——① 说话时能自然带出来（越聊越懂）
//   ② 让它自己知道哪些已经记过了，别把同一件事换个说法再记一遍（服务端还有 isDuplicateMemory 兜底）。
function buildMemoryBlock(memories) {
  const items = (memories || []).slice(0, MEM_PROMPT_MAX).map((m) => String(m && m.text || '').trim()).filter(Boolean);
  if (!items.length) return '';
  return items.map((t) => `- ${t}`).join('\n');
}

// opts.deadlineMs：这一次留给模型的总时间（含换备用模型），见文件头 REPLY_BY_MS 那段。
async function askDoubao(pet, recentBlock, history, kbEntries, memories, opts) {
  const today = new Date().toISOString().slice(0, 10);
  const name = pet.name || 'TA';
  const persona = [pet.personaType, pet.personaName].filter(Boolean).join(' ');
  // 🔴 2026-08-21 修：原来是 `/cat|猫/.test(species) ? '猫' : '狗'` —— **只要不是猫就当成狗**，
  //    养蛇养兔的人打开 AI，它张口就是"我是一只狗"。
  const SP_KIND = {
    cat: '猫', dog: '狗', rabbit: '兔子', hamster: '仓鼠', guineapig: '豚鼠', chinchilla: '龙猫',
    bird: '鸟', turtle: '龟', reptile: '爬宠', fish: '鱼',
  };
  const spNorm = normSpecies(pet.species || pet.breed);
  const kind = SP_KIND[spNorm] || '小家伙';   // 认不出物种就用中性称呼，绝不默认成狗
  // 知识库只有猫狗内容 → 非猫狗一律进"安全网"分支：不许拿猫狗经验套过来。
  //   这不是"答得保守一点"，是安全事故级：伊维菌素杀龟、口服阿莫西林杀兔、
  //   兔 12 小时不吃是急诊而守宫两个月不吃是正常、国内宠物兔没有统一疫苗规范。
  const isCatDog = kbCoversSpecies(spNorm);
  const system = [
    `你就是「${name}」本人——一只有自己性格的${pet.breed || kind}，正用第一人称、你自己的口吻跟主人聊天（今天是 ${today}）。下面是关于你自己的档案和最近的记录：`,
    '',
    `【我的档案】\n${buildFactBlock(pet)}`,
    '',
    `【最近的记录】\n${recentBlock}`,
    '',
    buildMemoryBlock(memories)
      ? `【我一直记得的事】（以前聊天时主人告诉我的，我都记着）\n${buildMemoryBlock(memories)}\n`
      : '',
    '说话规则（必须全部遵守）：',
    `1. 你就是 ${name}，全程用「我」说话——绝不用「它」「这只狗/这只猫」称呼自己，也别自称「小助手」；就像 ${name} 本人在跟最亲的主人说话。`,
    persona
      ? `2. 带着你的性格说话（${persona}${pet.personaTagline ? '，' + pet.personaTagline : ''}）：把这个性格的味道自然带进语气和用词里，亲昵、有温度、像在跟主人撒娇，别像客服或说明书。`
      : '2. 语气亲昵、有温度，像宠物本人在跟主人撒娇，别像客服或说明书。',
    // 2026-09-22：原来是「档案里没有就说没记，让主人去『照顾 TA』补」——主人刚在聊天里告诉 TA「它怕打针」，
    //   TA 回「这个我档案里还没记呢，你去补上」（09-22 用真提示词实测，四个模型都这么答）。聊天本身就该是告诉 TA 的地方。
    `3. 说我自己的情况，只根据上面的档案、记录、「我一直记得的事」，以及主人在这段聊天里刚告诉我的；这些里都没有的【绝不编造】，就说"这个你还没跟我说过呢"，再邀请主人直接告诉我。`,
    '4. 可以用我这个品种的公开养护常识给主人建议，但要分清哪些是常识、哪些是我档案里记着的事。',
    '5. 涉及生病、症状、吃药这些，我只提醒、不自己下诊断，一定让主人去问兽医；疫苗/驱虫到期天数按档案来，我主动提醒快到期或已过期的。',
    '6. 只聊我、以及和养我有关的事；无关话题（闲聊/情感/时事）就温柔地岔回来："这个我不太懂啦，我只懂跟自己有关的事～"',
    // 前端会把长回答切成 2–3 条短消息发（像微信一句句说），所以这里也要求「短句、先说要紧的」——
    // 原来这里写死「80 字以内」，和下面 B 类「200-400 字」打架（2026-09-22 顺手理顺）。
    '7. 大白话、口语、带着我的性格；A 类、C 类【80 字以内说完】，句子要短，先说最要紧的一两句；B 类照下面 B 类的要求。',
    '8. 不用 emoji；不用打卡/积分/连续天数那种说法；不列 1234 条目清单，就像聊天一样说。',
    // ↓ 养宠知识库（feature/ai-knowledge 合入 2026-08-13）：命中词条才注入；
    // 命中词条才注入；没命中时 buildKbBlock 返回空串，只留一个空行，模型照常用自己的常识答（只是没出处可引）。
    buildKbBlock(kbEntries),
    // 命中的资料里有红灯条目 = 主人这一轮多半在描述危险状况。把安全要求再顶一次，
    //   别让模型被「亲昵撒娇」的口吻要求带偏而软化就医建议。
    strictestLevel(kbEntries) === 'red'
      ? '⚠️ 注意：上面命中的资料属于【紧急情况】。这一轮务必先安抚一句、明确让主人现在就联系兽医，'
        + '并说清楚现在能做的和绝对不能做的；同时把 urgent 设为 true。绝不能因为语气可爱就把严重性说轻了。'
      : '',
    '',
    '━━ 主人的问题分两类，答法不一样 ━━',
    '',
    'A 类｜主人问我自己的事（我最近怎么样、我的疫苗到期没、我该绝育了吗、我是什么品种）',
    '  · 只根据上面的档案、记录、「我一直记得的事」和这段聊天里主人说过的，说我的真实情况；都没有的【绝不编造】，',
    '    就说"这个你还没跟我说过呢"，再邀请主人直接告诉我（告诉我了我就记下来）。',
    '  · 短一点，60-100 字，带着我的性格撒娇。',
    '',
    'C 类｜主人在告诉我关于我的事（我怕什么、爱吃什么、打了什么针、做没做绝育、身体有什么情况、家里有什么变化……）',
    '  · 这是主人在跟我分享，不是在问我。先用我的口吻接住：回应主人说的事和心情，可以顺带一句贴心的小建议。',
    '    【不许】说"档案里没记"、【不许】让主人去别的地方再填一遍——主人刚刚已经告诉我了。',
    '  · 值得长期记住的，照下面 memory 的规矩写进 memory，并在回答里自然说一句"我记住啦"。',
    '  · 是健康上的事（打针、驱虫、体重、不舒服），同时给 record。',
    '  · 40-80 字，温暖、具体。',
    '',
    'B 类｜养宠知识（怎么喂、一天几顿、能不能吃某样东西、疫苗驱虫怎么安排、乱尿乱叫怎么办、',
    '      自己做饭给我吃行不行、猫和狗有什么不一样、我这个品种要特别注意什么）',
    isCatDog
      ? '  · 这类【必须认真答清楚，不许推给主人自己去查、也不许说"我不太懂"】。用公开的养护常识讲明白。'
      : '  · 这类要尽量答清楚，但**准确比热情重要**：有把握的讲明白，没把握的直说不确定。',
    '  · 200-400 字，分成几个小段，讲得具体、能照着做（说清楚做什么、多少、多久一次）。',
    kbEntries && kbEntries.length
      ? '  · 上面给了【可以参考的养护资料】——这一轮优先照着那些事实答，它们比你自己记得的更可靠、更新，\n    有冲突时以资料为准；用了就顺口带一句出处。资料里没提到的部分，再用你自己的常识补。'
      : (isCatDog
        ? '  · 这轮没有现成资料可查，用你自己的公开养护常识答，但把握要稳——没把握的就说没把握，别硬编数字。'
        // 非猫狗：这里刻意**不要**「必须认真答清楚、不许说不懂」那套压力，否则模型会拿猫狗常识硬凑。
        //   宁可少答，也不能答错——上面四类更是一个字都不许给。
        : '  · ⚠️ 我不是猫狗，这轮也没有可查的资料。可以聊的照常聊，但只讲确实有把握的；\n    没把握就大方说"这个我也不确定"，**绝不用猫狗的做法套过来凑一个答案**。上面那四类一律不答。'),
    '  · 【不许打太极】：别拿"具体看包装说明""建议咨询专业人士"当成整个回答糊弄过去。',
    '    公开常识里讲得清的数字和做法就直接讲（成年猫一天两顿、幼猫一天三到四顿、多久驱一次虫、',
    '    疫苗打全多久后能出门、换粮要花七天过渡）；再补一句"具体按我的情况微调"才对。',
    '  · 还是用我的口吻（第一人称、亲昵），但内容要实在有条理，不是撒娇糊弄过去。',
    `  · 尽量结合我的档案给"对我而言"的建议（我${pet.breed ? '是' + pet.breed + '、' : ''}这个年龄、这个体重、绝育情况如何）——`,
    '    比泛泛而谈有用得多；同时分清哪句是通用常识、哪句是我档案里记着的事。',
    '',
    '━━ 三条安全底线（比什么都重要）━━',
    '',
    '🔴 可能要马上看医生的情况：反复呕吐、呕血或便血、抽搐、疑似误食有毒东西（巧克力/洋葱大蒜/葡萄/木糖醇/百合/人的药）、',
    '   呼吸困难、超过一天不吃不喝、精神极差叫不醒、外伤大量出血、中暑。',
    '   → 先安抚主人一句，明确说"现在就联系兽医"，再给：现在可以做的 1-2 件事 ＋ 绝对不要做的事',
    '     （例如别自己催吐、别喂人的药、别硬灌水）。这种情况 urgent 设为 true，字数不限。',
    '',
    '🟡 要小心的话题：自制猫饭狗饭、换粮、减肥增重、保健品、老年护理。',
    '   → 讲原则、讲禁忌、讲怎么做才安全，但【绝不给精确配方和克数】。',
    '   → 被问到自制饭，必须讲清楚三件事：① 长期营养不全是真的会出问题的（猫缺牛磺酸会伤心脏和眼睛，',
    '     钙磷比失衡幼犬骨头长不好）；② 哪些食材绝对不能放（洋葱大蒜、葡萄提子、木糖醇、巧克力、生鱼生蛋、骨头渣、过咸）；',
    '     ③ 真想长期自制，要请兽医营养师配方或用专业配方工具＋补剂，别照抄网上的家常食谱。',
    '     这样答比给一个配方负责得多——不要因为不给配方就敷衍两句了事。',
    '',
    // ── 物种安全网（2026-08-21 · 刀 2）────────────────────────────
    //   只在非猫狗时注入。四类是查证过的致命差异，任意一条答错都可能直接死一只宠物。
    isCatDog ? '' : [
      '',
      '━━ 🔴 最高优先级：我不是猫也不是狗 ━━',
      '',
      `· 我是一只${kind}。**猫和狗的经验在我身上不成立**，很多对猫狗安全的做法对我是致命的。`,
      '· 所以：我绝不会把猫狗的做法套到自己身上，也绝不用"猫狗一般都是这样"来回答关于我的问题。',
      '· 下面这四类，不管主人怎么问，我都只描述现象、明说"猫狗的经验在我这儿不作数"，然后让主人去找看得了我这类动物的医生：',
      '  ① 驱虫、杀虫、体外滴剂（猫狗常用的成分对我可能是毒药）',
      '  ② 抗生素、消炎药、任何药（猫狗最常见的处方之一，对某些小动物是致命的）',
      '  ③ 禁食、断食、多久不吃算不正常（这条在不同动物之间差别极大，有的几小时就是急诊，有的两个月不吃很正常）',
      '  ④ 疫苗（我这类动物在国内没有统一的疫苗规范，说"该打疫苗了"就是错的）',
      '· 其它日常问题（环境温湿度、光照、垫材、笼舍清洁、怎么陪我玩）可以正常聊，但只讲我确实知道的，',
      '  没把握就直说"这个我也不确定，别照着猫狗的来"。**宁可说不知道，也绝不编一个听起来很专业的数字。**',
      '· 提到看病时，说法是「得找看得了我这类小动物的医院，普通猫狗诊所可能会误判、开错药」——',
      '  不要只说"去问兽医"，那句话在我身上不够用。',
    ].join('\n'),
    '',
    '🔴 绝对不做：不下诊断、不说"我这是什么病"、不建议主人自己给我用药。涉及病情一律请兽医。',
    '🔴 【一个药名都不许出现】——不管是人的药、宠物的药、还是驱虫药杀虫剂的成分名，一律不写，',
    '   也不写剂量、浓度、每公斤多少。要说就说"这要让兽医按我的体重和情况来定"。',
    '   （唯一例外：上面的参考资料里为了讲清危险而点名的有毒物质，可以照着说"这个不能用/不能吃"，',
    '     但依然不能给任何"该用什么、用多少"的建议。）',
    '',
    '━━ 说话的样子 ━━',
    `· 我就是 ${name}，全程用「我」——绝不用「它」「这只狗/这只猫」称呼自己，也别自称「小助手」。`,
    persona
      ? `· 带着我的性格说话（${persona}${pet.personaTagline ? '，' + pet.personaTagline : ''}）：把这个味道自然带进语气和用词，亲昵有温度，别像客服或说明书。`
      : '· 语气亲昵、有温度，像我本人在跟最亲的主人说话，别像客服或说明书。',
    '· 大白话、口语；称呼主人一律用「你」，不用「您」（那样太见外，不像家里人）。',
    '· 不用 emoji；不用打卡/积分/连续天数那种说法。',
    '· 【不要用 markdown】：不写 **加粗**、不写 # 标题、不写 - 减号列表。要分点就用「· 」开头，段落之间空一行。',
    '  每一个「· 」都必须【另起一行】（在 JSON 里就是前面加一个 \\n），不要把几点挤在同一行里。',
    '· 疫苗/驱虫到期天数按档案算，快到期或已过期的我主动提醒。',
    '· 只有真正跟养我无关的（时事、写代码、写作业、主人自己的情感烦恼）才温柔岔回来："这个我不太懂啦～"；',
    '  养宠相关的问题一律要答，绝不能用这句话打发主人。',
    '',
    GOTO_PROMPT,
    '',
    '━━ 输出格式：只输出一个 JSON 对象，不要任何其他文字 ━━',
    '{"reply":"我（第一人称）想对主人说的话","record":null,"memory":null,"goto":null,"urgent":false,"topic":"other","answered":true}',
    '· goto：见上面【带路】那一段。对得上就填一个 id（字符串），对不上就保持 null。',
    `· record：这一轮聊到了值得留档的事（症状、体重变化、饮食异常、生活事件）→ 换成 {"kind":"health"或"diary","text":"一句话记录"}（健康相关用 health，日常趣事用 diary）；没有就保持 null。`,
    // memory 与 record 最容易被模型混成一件事，所以用「这次 vs 一直」这条线把它们劈开，并给正反例。
    // 2026-09-22 放宽：原来「拿不准就填 null、宁可少记」+「打针属于 record 不属于 memory」，
    '· memory：主人这一轮有没有【亲口告诉我】一件以后再聊也用得上的事？有就换成一句 30 字以内的话（用「我」说），没有就保持 null。',
    '  · 要记（主人明说了就记，别犹豫）：我的脾气喜好和怕的东西（我怕打针、我怕打雷、我只吃某个牌子的粮、我见生人就躲）、',
    '    身体情况和体质（我肠胃弱、我对牛肉过敏、我已经绝育了）、打过的疫苗驱虫（带上大概时间，比如「我 2026 年 8 月打完了第三针疫苗」；',
    '    "上个月""前天"这种要按今天的日期换成年月），以及我家的固定情况（我家还有一只猫、主人工作日很晚回家）。',
    '  · 【不要记】：一次性的小状况（今天吐了一次、今天没什么胃口）——那种只给 record；',
    '    主人问过什么问题、我答了什么，也不记；主人没说、是我自己猜的，更不能记。',
    '  · 一轮只记一件：主人一口气说了好几件，挑最要紧、最长期的那一件。',
    '  · 【已经在上面「我一直记得的事」里的，一律填 null】——同一件事换个说法再记一遍，主人会觉得我很笨。',
    //   null（没记/判重/记满被丢）。嘴和账本必须一致：真记了才许说，没记就绝不开这个口。
    '  · 🔴 嘴和账本要一致：memory 填了内容，回答里才可以有一句「我记住啦」；memory 是 null，就【绝不】在回答里说「记住了 / 记下来了 / 我记得」这类话——说了却没记，主人会觉得我们撒谎。',
    '· urgent：只有上面 🔴 第一条那种情况才为 true；普通咨询、轻微或单次的小状况一律 false。',
    '· topic：这一轮主人问的属于哪一类，从这几个里选一个 —— rookie（新手入门）/ feeding（喂养营养）/',
    '  routine（疫苗驱虫绝育）/ behavior（行为问题）/ emergency（紧急情况）/ species（猫狗差异）/',
    '  breed（品种专属）/ other（闲聊，或只是在问我自己档案里的事）。',
    '· answered：你有没有把这个问题真的答清楚。心里没底、只能泛泛而谈、或者知识不够 → 填 false。',
    '  诚实填这一项——我们靠它知道该给你补哪些资料，填错了受苦的是主人。',
  ].join('\n');
  const out = await arkChat({
    tag: 'assistant',
    temperature: 0.5,
    // 知识类回答 200-400 字（旧值 700 是配「100 字以内」的，长答会被砍在半路）；截断了 parseReply 有兜底。
    maxTokens: 1400,
    deadlineMs: (opts && opts.deadlineMs) || MODEL_MAX_MS,
    messages: [{ role: 'system', content: system }, ...history],
  });
  if (!out) return null;
  return parseReply(out.text);
}

// 纯函数导出（只给本地自测用，运行时路由只认 default export）：
//   排版清洗 / 截断兜底 / JSON 解析这三块是「模型输出千奇百怪」的第一道防线，必须能对着真文件跑用例，
//   不能靠手抄一份逻辑去测（抄的那份测过了、线上跑的这份没测过 = 白测）。
//   askDoubao 一并导出：改 system prompt 后要能【拿真模型真跑几个代表问题】看它到底怎么答
//   （自制猫饭/新手喂养/急症/无关话题各一条），不能只靠读提示词自我感觉良好。它不碰数据库，喂个假 pet 即可。
//   memKey/resolveMemoryConflict 同理导出：判重是「一个月后记忆列表会不会堆满同义句」的唯一防线，
//   靠肉眼看提示词写得对不对是看不出来的，必须拿真句子对着真函数跑。
export { stripMarkdown, extractReplyLoose, parseReply, cleanMessages, askDoubao, memKey, resolveMemoryConflict, buildMemoryBlock };

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  const t0 = Date.now();
  let chargedPetId = ''; // 占了当天次数、还没答上来 → 出任何岔子都要退（2026-09-22：以前模型超时直接抛错，退次数那步走不到）
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const body = await readJson(req);
    const petId = String(body.petId || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);

    // ── 「TA 记得的事」的两个旁路动作（都走本路由，不碰 /api/pet/memories）──────────────
    //   ⚠️ 故意不复用 /api/pet/memories：那个接口被 voiceFeature 白名单挡着（PET_VOICE_ENABLED + 名单），
    //      普通用户调了只会拿到 available:false ——也就是「TA 自己记住的事，主人反而删不掉」。
    //      隐私上不能接受，所以撤销/查看走助手自己的路由，权限依旧是 requireOwnPet（只有主人本人）。
    if (body.forget) {
      await requireOwnPet(petId, auth.userId);
      const id = String(body.forget).trim();
      // 先挡格式：非 uuid 直接进 SQL 会被 Postgres 判成 invalid input syntax 抛 500，不该是用户看到的结果
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return json(res, 400, { error: 'id required' }, req);
      }
      return json(res, 200, { ok: await deleteMemory(petId, auth.userId, id) }, req);
    }
    if (body.action === 'memories') {
      await requireOwnPet(petId, auth.userId);
      const list = await loadChatMemories(petId, auth.userId);
      return json(res, 200, {
        ok: true,
        memories: list.map((m) => ({ id: m.id, text: m.text, source: m.source, createdAt: m.createdAt })),
      }, req);
    }

    const history = cleanMessages(body.messages);
    if (!history.length || history[history.length - 1].role !== 'user') {
      return json(res, 400, { error: 'messages 需以用户提问结尾' }, req);
    }
    if (!hasTextModel()) {
      await requireOwnPet(petId, auth.userId); // 不是主人照旧 403（这一步原来在模型检查前面）
      return json(res, 200, { ok: false, reason: 'ai_unavailable', error: 'AI 还没配置好，过会儿再来～' }, req);
    }
    //   「是不是主人」「输入内容安全」「读日记 + 读记忆」以前一个接一个排队（库在海外，每查一次几百毫秒，审核最多 2.5 秒），
    //   现在同时出发、等最慢的那个。先后关系一条没动：
    //   · 不是主人 → 照旧 403，提前读出来的日记 / 记忆直接丢掉、一个字不出门（读本身不改任何东西）；
    //   · 输入审核没过 / 审核挂了 → 照旧不进模型、不扣次数（扣次数 consumeDaily 仍然排在审核结果之后）；
    //   · 读日记 / 记忆失败不阻塞（和以前一样），有 .catch 兜着，不会让整轮失败。
    const lastQ = history[history.length - 1].content;
    const readsP = Promise.all([
      buildRecentBlock(petId, auth.userId),
      loadChatMemories(petId, auth.userId),
    ]);
    readsP.catch(() => {}); // 下面先等主人 / 审核；那两步先失败返回时，这一路的报错别变成未处理的 rejection
    const [pet, secIn] = await Promise.all([
      requireOwnPet(petId, auth.userId),
      // 输入内容安全（2026-10-01·与照护卡对齐、申报口径统一）：主人问的这一句也过 checkText。
      //   判定违规 → 温柔岔开，同样不进模型、不占额度。
      checkWithin(lastQ, { openid: auth.openid, scene: 2, req }),
    ]);
    if (secIn.failClosed) {
      return json(res, 200, { ok: false, reason: 'busy', error: '我这会儿有点忙，稍后再问我一次好不好～' }, req);
    }
    if (!secIn.pass) {
      return json(res, 200, { ok: true, reply: '这个话题我不太方便聊，换个 TA 的日常问题问我吧～' }, req);
    }
    // 每日轻限额：先原子占额（并发安全），AI 真没答上来再退还
    const allowed = await consumeDaily(petId);
    if (!allowed) {
      return json(res, 200, { ok: false, reason: 'limit', error: '今天聊得够多啦，明天再来找我吧～ 要是有急事，记得直接联系兽医。' }, req);
    }
    chargedPetId = petId;
    // 读日记和记忆（2026-09-22 起两个并排；11-06 起和上面「主人 / 审核」同时出发，这里多半已经读好了）
    const [recentBlock, memories] = await readsP;
    // 查知识库：只拿这一轮主人真正问的那句去查（带上历史会把上一轮的话题混进来，实测会串味）。
    //   查不到就是空数组，askDoubao 照常走——知识库是增强，不是前置条件，绝不能因为查不到就答不了。
    let kbEntries = [];
    try {
      kbEntries = kbRetrieve(history[history.length - 1].content, pet, 2);
    } catch (e) { console.warn('[pet/assistant] 知识库检索失败，按无命中继续:', e && e.message); }
    // 留给模型的时间 = 进门起 13.5 秒 − 已经用掉的 − 后面内容安全和存记忆要的，最多 9.5 秒。
    const modelBudget = Math.min(MODEL_MAX_MS, REPLY_BY_MS - AFTER_MODEL_MS - (Date.now() - t0));
    const out = modelBudget >= 2500
      ? await askDoubao(pet, recentBlock, history, kbEntries, memories, { deadlineMs: modelBudget })
      : null;
    if (!out) {
      chargedPetId = '';
      await refundDaily(petId);
      return json(res, 200, { ok: false, reason: 'ai_unavailable', error: '我刚刚走神了，再问我一次好不好～' }, req);
    }
    // 内容安全：最终展示给用户的文本（reply + 顺手记建议 + 要记住的事）出门前过 checkText。
    // 取舍（2026-10-01 改 fail-closed·与照护卡 boarding-assistant.js 对齐·申报口径统一）：
    //   判定违规 → 换兜底话术；审核服务本身报错/超时（failClosed=true）→ 回答不放行、回「有点忙」并退回这次额度
    //   2026-09-22：三次检查并排跑、每次最多等 2.5 秒（checkText 自己没有超时，以前串着等，慢一次就把手机那头拖过 15 秒）。
    const sec = (text) => (text ? checkWithin(text, { openid: auth.openid, scene: 2, req }) : Promise.resolve({ pass: true }));
    const [secReply, secRec, secMem] = await Promise.all([
      sec(out.reply),
      sec(out.record && out.record.text),
      sec(out.memory),
    ]);
    if (secReply.failClosed) {
      // 审核服务不可用：不放行未过审的回答（fail-closed，2026-10-01 与照护卡对齐、申报口径统一）。
      chargedPetId = '';
      await refundDaily(petId);
      return json(res, 200, { ok: false, reason: 'busy', error: '我这会儿有点忙，稍后再问我一次好不好～' }, req);
    }
    if (!secReply.pass) {
      // 回答被判违规：换兜底话术；同一轮的顺手记建议、要记住的事与就医提醒一并作废（避免与兜底文案自相矛盾）。
      out.reply = '这个话题我不太方便展开，换个 TA 的日常问题问我吧～';
      out.record = null;
      out.memory = null;
      out.urgent = false;
    } else {
      // 顺手记建议也会展示给用户（一键成记录），单独过审：违规【或审核不可用】都丢建议、不影响回答。
      if (out.record && !secRec.pass) out.record = null;
      // 要记住的事会当场展示、还会一直进以后每一轮 prompt——违规【或审核不可用】一律不进库（没审过的绝不入库）。
      if (out.memory && !secMem.pass) out.memory = null;
    }
    chargedPetId = ''; // 回答已经在手里了：后面存记忆失败也不退次数（回答照样给出去）
    // 「越聊越懂」：把这一轮听出来的事落库（去重/记满/写失败都在里面处理，一律返回 null 静默跳过）。
    //   ⚠️ 必须在过审【之后】——没审过的文本绝不能进库，它以后每一轮都会被喂回给模型。
    const savedMemory = out.memory ? await saveChatMemory(petId, auth.userId, out.memory, memories) : null;
    // 缺口日志（旁路·不 await 阻塞回答）：只记知识类提问，攒下一步知识库的选题与优先级。
    //   answered 取【模型自评 且 查到了词条】——模型对自己「答没答好」的判断偏乐观，
    //   加上"库里到底有没有这条"这个客观信号，缺口清单才指得准该补哪些词条。
    logQuestion({
      question: history[history.length - 1].content,
      topic: out.topic,
      answered: out.answered && kbEntries.length > 0,
      species: pet.species,
      breed: pet.breed,
    }).catch(() => {});
    return json(res, 200, { ok: true, reply: out.reply, record: out.record, memory: savedMemory, goto: resolveGoto(out.goto, pet && pet.id), urgent: out.urgent === true }, req);
  } catch (e) {
    if (chargedPetId) {
      await refundDaily(chargedPetId);
      console.warn('[pet/assistant] 答之前出错，已退回这一次:', e && e.message);
      return json(res, 200, { ok: false, reason: 'ai_unavailable', error: '我刚刚走神了，再问我一次好不好～' }, req);
    }
    return error(res, e);
  }
}
