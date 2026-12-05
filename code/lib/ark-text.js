// lib/ark-text.js — 豆包文本模型的唯一出口（2026-09-22 · 「AI 开小差了」）。
//   小助手、照护卡小助手、和 TA 聊聊、近况、小传、提醒招呼，全走这一个函数，别再各写一份 fetch。
//
// 🔴 起因：六处都写死 `ARK_MODEL_TEXT || 'doubao-1.5-pro-32k-250115'`。这个模型 2026-09 在方舟 /models 里是
//   Retiring（下线中），平台先把它的每分钟次数压到几乎为 0——09-22 实测第一发就回 429 RateLimitExceeded.EndpointRPMExceeded。
//   六处全在静默失败：小助手说「AI 开小差了」、TA 什么都记不住、近况和小传写不出来。等它真关停那天会变成 404，一样的死法。
//   同一个病 09-13 在照片校验（vision）上已经犯过一次（见 lib/validate-photo.js 抬头）——这次把文本这边一次收口。
//
// 规矩：
//   ① 模型顺序 = [环境变量 ARK_MODEL_TEXT（要是没指着已知下线的旧模型）, 主模型, 备用模型]，去重。
//      一个不行（429 / 404 / 5xx / 超时 / 空回答）立刻换下一个，只要时间预算还够。
//   ② Seed 系列默认会「深度思考」，一句话能想十几秒——走小程序 callContainer 的请求一次最多等 15 秒，
//      所以一律关掉思考（thinking: disabled）。09-22 实测：关掉后 2.8K 字的提示词 1.6–3.8 秒答完。
//   ③ deadlineMs 是整次调用（含换模型）的总预算，不是每一发的。调用方按「手机最多等 15 秒」往回扣：
//      读库、内容安全、存库都要时间，模型这一段一般给 9 秒左右。
//   ④ 失败只返回 null，不抛错——调用方原来就是「null → 温柔降级」那套，照旧。每一发的失败分类记进 /healthz 的 ai 块。
//
// 换模型怎么换：先跑 /models 看 status（Retiring / Shutdown 的别用），再用 scratchpad 探针真打一发看耗时，
//   改下面 DEFAULT_PRIMARY / DEFAULT_FALLBACK，或者在云托管设 ARK_MODEL_TEXT（设了就排第一个）。
import { fetchWithTimeout, isAbort } from './fetch-timeout.js';
import { noteAiCall, noteAiFail, noteAiOk, noteAiChain } from './ai-stats.js';
import { noteArkError } from './ark-arrears.js';

const BASE = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
const KEY = process.env.ARK_API_KEY || '';

//   lite  2.8K 字提示词约 3–4 秒，回答更稳；mini 约 1.5 秒，便宜，做备用。
export const DEFAULT_PRIMARY = 'doubao-seed-2-0-lite-260428';
export const DEFAULT_FALLBACK = 'doubao-seed-2-0-mini-260428';

// 已知下线中 / 已关停的：环境变量要是还指着它们，直接跳过（别每次先吃一个 429 再换）。
const RETIRED = new Set([
  'doubao-1.5-pro-32k-250115', 'doubao-1-5-pro-32k-250115',
  'doubao-1.5-lite-32k-250115', 'doubao-1-5-lite-32k-250115',
  'doubao-1-5-pro-32k-character-250715',
  'doubao-seed-1-6-250615', 'doubao-seed-1-6-251015',
  'doubao-seed-1-6-flash-250615', 'doubao-seed-1-6-flash-250828',
  'doubao-seed-1-8-251228',
]);

export function textModelChain(env = process.env) {
  const out = [];
  const add = (m) => { const v = String(m || '').trim(); if (v && !RETIRED.has(v) && out.indexOf(v) < 0) out.push(v); };
  add(env.ARK_MODEL_TEXT);
  add(env.ARK_MODEL_TEXT_FALLBACK);
  add(DEFAULT_PRIMARY);
  add(DEFAULT_FALLBACK);
  return out.slice(0, 3);
}

const CHAIN = textModelChain();
noteAiChain(CHAIN);

export function hasTextModel() { return !!KEY; }

// HTTP 状态 → 失败分类（和 lib/ai-stats.js 的 KINDS 对齐）
function kindOf(status) {
  if (status === 429) return 'rate';
  if (status === 404) return 'model';
  if (status === 401 || status === 403) return 'auth';
  if (status === 400) return 'bad';
  if (status >= 500) return 'server';
  return 'net';
}

/**
 * 问一次豆包文本模型。
 * @param {object} o
 *   messages    [{role, content}]（system 放第一条）
 *   maxTokens   回答上限
 *   temperature 默认 0.7
 *   deadlineMs  整次调用（含换模型）的总时间预算，默认 9000
 *   tag         用处：assistant / boarding / voice / summary / bio / reminder（只进计数）
 *   （要 JSON 的在提示词里说清楚、自己解析兜底——2.0 lite / mini 在 /models 里标的是不支持 response_format json_object）
 * @returns {Promise<{text:string, model:string, ms:number, fallback:boolean, usage:object|null}|null>}
 *   usage＝方舟原样回的 {prompt_tokens, completion_tokens, total_tokens}（要记 token 的地方用，比如 lib/pet-reply.js）
 */
export async function arkChat(o = {}) {
  const tag = o.tag || 'other';
  noteAiCall(tag);
  if (!KEY) { noteAiFail('auth', ''); return null; }
  const t0 = Date.now();
  const budget = Math.max(1000, Number(o.deadlineMs) || 9000);
  for (let i = 0; i < CHAIN.length; i++) {
    const model = CHAIN[i];
    const left = budget - (Date.now() - t0);
    // 剩不到 1.5 秒就别再发了：发出去也等不回来，反而让手机那头先超时。
    if (left < 1500) break;
    const body = {
      model,
      temperature: o.temperature == null ? 0.7 : o.temperature,
      max_tokens: o.maxTokens || 800,
      messages: o.messages || [],
    };
    if (/seed/i.test(model)) body.thinking = { type: 'disabled' };
    try {
      const r = await fetchWithTimeout(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }, left);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const kind = kindOf(r.status);
        noteAiFail(kind, model);
        console.warn(`[ark-text] ${tag} ${model} → ${r.status} ${kind}:`, (j && j.error && (j.error.code || j.error.message)) || '');
        // 火山欠费（2026-10-19）：/healthz arrears 亮灯；换下一个模型也一样被拒，别再白等，直接收手（调用方照旧温柔降级）
        if (noteArkError('text', r.status, `${(j && j.error && j.error.code) || ''} ${(j && j.error && j.error.message) || ''}`)) break;
        continue;
      }
      const txt = (j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      if (!String(txt).trim()) {
        noteAiFail('empty', model);
        console.warn(`[ark-text] ${tag} ${model} → 空回答`);
        continue;
      }
      const ms = Date.now() - t0;
      noteAiOk(tag, model, ms, i > 0);
      return { text: String(txt), model, ms, fallback: i > 0, usage: (j && j.usage) || null };
    } catch (e) {
      const kind = isAbort(e) ? 'timeout' : 'net';
      noteAiFail(kind, model);
      console.warn(`[ark-text] ${tag} ${model} → ${kind}:`, e && e.message);
    }
  }
  return null;
}
