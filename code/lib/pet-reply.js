// lib/pet-reply.js — 「TA 回的一句」（2026-10-11 · E7 首页日常流）
//
// 主人 / 家人在 TA 的页上发了一条【有字】的日常 → TA 用自己的口吻回一句（12–24 个字），挂在那条日常下面。
//   ① 只回有字的：只有照片的不回。
//   ② 进去的字、出来的字都过微信文本内容安全，而且必须是【明确通过】（suggest=pass）——
//      审核没配置 / 超时 / 判「review」/ 判违规，一律不显示、不重试（fail-closed）。
//   ③ 不占主人每天和 TA 聊天的次数，不碰任何额度（这里一个额度函数都不调）。
//   ④ 只给主人和家人看：lib/social.js finalizeList 只在 role=owner/member 时把它带出去；
//      广场、路人看名片、问候摘要一律不带（toPostView 是白名单字段，本来就不会漏）。
//   ⑤ 提审前隐私补充文档要加一句「你发的日常会交给 AI 生成 TA 的回话，只给你和家人看」（提审清单里，不在代码里）。
//   ⑥ 每次生成都记 tokens（输入 / 输出分开）进 pet_posts.pet_reply_meta——没生成成的也记一笔为什么（不含原文）。
//
// 🔴 开关 PET_REPLY_ENABLED（默认关）：不设＝一条都不生成、和以前一模一样。
//   为什么要开关：后台会比新版小程序先上线，⑤ 那句隐私说明没更新之前，不能先把用户写的日常交给 AI。
//
// 单价参考（2026-10-11）：方舟定价页是动态页、抓不到；第三方 DataLearner 报 seed-2.0-lite 输入 ¥0.6 / 输出 ¥3.6 每百万 tokens。
//   一条回话 ≈ 输入 300 + 输出 20 tokens ≈ ¥0.00025。准数以方舟控制台「费用中心」为准，meta 里的 tokens 乘上去就是。
import { sql } from './db.js';
import { checkText } from './wechat-sec.js';
import { arkChat } from './ark-text.js';

export const PET_REPLY_PRICE_REF = { inPerM: 0.6, outPerM: 3.6, note: 'seed-2.0-lite 第三方报价，准数看方舟控制台' };

export function petReplyOn(env = process.env) {
  return /^(1|true|on|yes)$/i.test(String(env.PET_REPLY_ENABLED || ''));
}

// 明确通过＝微信真给了答复、而且是 pass。没配置时 checkText 回 {pass:true, skipped:true}——那不算（②）。
export function explicitPass(r) {
  return !!(r && r.pass === true && !r.skipped && r.reason === 'pass');
}

const SPECIES_CN = { cat: '猫', dog: '狗', rabbit: '兔子', hamster: '仓鼠', bird: '鸟', parrot: '鹦鹉', fish: '鱼', turtle: '乌龟', lizard: '蜥蜴', ferret: '雪貂', guinea_pig: '豚鼠' };
// 回话里不许出现的：揭穿魔法 / 对外禁用词（CLAUDE.md 对外文案铁律、UI_DESIGN_PLAYBOOK §5）
const BANNED = /AI|人工智能|模型|系统|程序|机器人|数字分身|数字孪生|数字生命|数字永生|作为一只/i;

// 模型偶尔会带引号、「回复：」、表情、换行——收拾干净；不像一句话（太短 / 太长 / 碰了禁用词）就不要（宁缺）。
export function cleanReply(raw) {
  let t = String(raw || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
  t = t.replace(/^(回复|回答|回话|TA说|它说|我说)\s*[:：]\s*/i, '');
  t = t.replace(/^["“”'‘’「」『』\s]+|["“”'‘’「」『』\s]+$/g, '');
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{2B00}-\u{2BFF}]/gu, '').trim();
  const n = [...t].length;
  if (n < 4 || n > 36 || BANNED.test(t)) return '';
  return t;
}

function buildMessages({ pet, who, text }) {
  const name = String((pet && pet.name) || 'TA').slice(0, 12);
  const kind = String((pet && pet.breed) || SPECIES_CN[pet && pet.species] || '小动物').slice(0, 12);
  const persona = pet && pet.personaName ? `，性格是「${String(pet.personaName).slice(0, 10)}」` : '';
  const system = [
    `你是${name}，一只${kind}${persona}。${who}刚在你的主页上记了一条日常，请你用自己的口吻回一句话。`,
    '要求：',
    '- 用第一人称「我」，像一只宠物在跟家里人说话：口语、温柔、带一点俏皮；',
    '- 12 到 24 个字，只说一句；',
    '- 不用表情符号，不加引号，不要「回复：」之类的开头；',
    '- 只接着这条日常说，不编造没写到的事；',
    '- 不给任何医疗、用药、喂食、训练上的建议；写到身体不舒服、看病，只说依赖和安心（比如「有你陪着我就不怕」）；',
    '- 不提 AI、模型、系统、程序。',
    '只输出那一句话。',
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: `${who}记的：${String(text).slice(0, 300)}` },
  ];
}

async function authorWho(petId, authorUserId, authorIsOwner) {
  if (authorIsOwner) return '主人';
  try {
    const { rows } = await sql`SELECT label FROM pet_members WHERE pet_id = ${petId} AND user_id = ${authorUserId}::uuid AND status = 'active' LIMIT 1`;
    const l = String((rows[0] && rows[0].label) || '').trim();
    return l ? l.slice(0, 8) : '家里人';
  } catch (e) { return '家里人'; }
}

async function save(postId, reply, meta) {
  await sql`
    UPDATE pet_posts SET
      pet_reply = ${reply || null},
      pet_reply_at = CASE WHEN ${!!reply} THEN now() ELSE NULL END,
      pet_reply_meta = ${JSON.stringify(meta)}::jsonb
    WHERE id = ${postId}::uuid AND removed_by IS NULL
  `;
}

const ckTag = (r) => (r ? (r.skipped ? 'skipped:' + (r.reason || '') : String(r.reason || (r.pass ? 'pass' : 'fail'))) : 'none');

/**
 * 给一条刚发出去的日常生成「TA 回的一句」。发帖接口里 fire-and-forget 调，绝不拖慢发帖、绝不抛错。
 * @returns {Promise<{reply?:string, skipped?:string, meta?:object}>}
 */
export async function makePetReply({ postId, pet, text, authorUserId, authorIsOwner, openid, req }) {
  try {
    if (!petReplyOn()) return { skipped: 'off' };
    const input = String(text || '').trim();
    if (!postId || !pet || !input) return { skipped: 'no_text' };                          // ①
    const meta = { at: new Date().toISOString() };
    const inCk = await checkText(input, { openid, scene: 3, req });
    meta.inCheck = ckTag(inCk);
    if (!explicitPass(inCk)) { meta.skipped = 'in_check'; await save(postId, null, meta); return { skipped: 'in_check', meta }; } // ②
    const who = await authorWho(pet.id, authorUserId, authorIsOwner);
    const r = await arkChat({ messages: buildMessages({ pet, who, text: input }), maxTokens: 64, temperature: 0.8, deadlineMs: 10000, tag: 'pet_reply' });
    if (!r) { meta.skipped = 'model'; await save(postId, null, meta); return { skipped: 'model', meta }; }
    const u = r.usage || {};
    meta.model = r.model; meta.ms = r.ms;
    meta.tokens = { in: Number(u.prompt_tokens) || 0, out: Number(u.completion_tokens) || 0, total: Number(u.total_tokens) || 0 }; // ⑥
    const reply = cleanReply(r.text);
    if (!reply) { meta.skipped = 'shape'; await save(postId, null, meta); return { skipped: 'shape', meta }; }
    const outCk = await checkText(reply, { openid, scene: 3, req });
    meta.outCheck = ckTag(outCk);
    if (!explicitPass(outCk)) { meta.skipped = 'out_check'; await save(postId, null, meta); return { skipped: 'out_check', meta }; } // ②
    await save(postId, reply, meta);
    return { reply, meta };
  } catch (e) {
    console.warn('[pet-reply] 没生成成（不影响发帖）:', e && e.message);
    return { skipped: 'error' };
  }
}
