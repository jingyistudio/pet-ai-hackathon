/**
 * 火山方舟 Doubao Vision — 【中国市场】上传宠物照片识别/校验（drop-in 兼容 gemini-validate-photo.js）。
 * 用已算法备案的国产视觉模型（合规：海外 Gemini 禁入中国小程序用户侧链路），复用 photo-validate-v1 判别口令。
 * 市场分流：china→本文件 / overseas→lib/gemini-validate-photo.js（见 lib/genai/index.js）。
 * 接口：validatePetPhoto({photo, species?, slot?}) → {valid, slot, subject, confidence, angleMatch, message, rejectReason, promptVersion}
 */
import { loadPrompt } from './prompts.js';
import { noteArkError } from './ark-arrears.js';

const BASE = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
const KEY = process.env.ARK_API_KEY || '';
// 豆包视觉理解模型接入点。需在方舟「在线推理」开通后填 ARK_MODEL_VISION（或对齐此默认值）。
// 2026-09-13 换（并入 caa5f47 · 08-12 做好但一直没进主线）：原默认 doubao-seed-1-6-vision-250815 在 /models 里是
//   Retiring（下线中，随时关停；关停那天「传照片 → 识别是不是宠物 / 什么角度 / 猜人格」这一步会整段静默失效）。
//   现默认 = doubao-seed-2-0-mini-260428（在售）。08-12 用【本文件真函数】跑正/侧/特写 + 一张无宠物负样本
//   4/4 全过（物种 / 角度 / 置信度 / 人格判定与旧模型一致），延迟 2.8–3.8s 比旧款(2.5–6.3s)更稳。
//   ⚠️ 别换 seed-2-1-turbo / seed-2-1-pro：同样能判对，但实测 8–83s，会把「上传照片」这步拖到用户以为卡死。
const VISION_MODEL = process.env.ARK_MODEL_VISION || 'doubao-seed-2-0-mini-260428';

let cachedPrompt = null;
async function getPrompt() {
  if (!cachedPrompt) cachedPrompt = await loadPrompt('photo-validate-v1');
  return cachedPrompt;
}

// ── AI 初判人格（§7.2 魔法感）──
// 复用本就要调的豆包 vision（成本≈0），顺手让它从 8 种里挑最贴这只宠物气质的一个。
// 仅中国侧追加（不改中外共用的 photo-validate-v1.md，零跨线影响）；与小程序 utils/personas.js 同一套 8 型。
const PERSONA_TYPES = new Set(['ENFP', 'INFJ', 'ESTP', 'ISFJ', 'ENTP', 'INFP', 'ENFJ', 'ISTP']);
const PERSONA_INSTRUCTION =
  '另外，请从以下 8 种「宠物人格」里挑最贴这只宠物神态/姿态/品种气质的一个，把它的四字母代号输出到字段 suggestedPersona：\n' +
  'ENFP=社交小太阳(自来熟、黏人、精力无限)；INFJ=温柔守护者(慢热、敏感、深情)；ESTP=拆家冒险家(精力旺、爱探索、闲不住)；' +
  'ISFJ=暖心管家(乖巧、恋家、听话)；ENTP=鬼点子大王(机灵、爱捣蛋、花样多)；INFP=敏感小诗人(温柔、内向、爱发呆)；' +
  'ENFJ=团宠领袖(高情商、会撒娇、万人迷)；ISTP=高冷酷盖(独立、高冷、口是心非)。\n' +
  'suggestedPersona 必须是上面 8 个代号之一（大写四字母）；无法判断时填 ""。';

//   valid=false 太宽：模糊、角度不对、3D 渲染图、手绘都会是 false，「重新画一版」拿旧形象当参考时也会 false。
//   出图前只拦「根本没有动物」和「主体是人」这两种，所以让模型单独答这两个问题
//   （仅中国侧追加，不改中外共用的 photo-validate-v1.md）。判法在 lib/pet-photo-gate.js decidePetPhoto。
const SUBJECT_INSTRUCTION =
  '另外请额外输出两个布尔字段：hasAnimal——画面里有没有动物（真实照片、手绘、卡通或 3D 形象里的动物都算 true；只有人、风景、物品、文字时为 false）；' +
  'humanMain——画面的主体是不是人（人的脸或身体占了画面主要部分时为 true；人抱着宠物、宠物清楚可见时为 false）。这两个字段都必须输出 true 或 false。';

// mock / 兜底：按物种稳定给一个（不随机），让无 key 的本地预览也能看到非 ISFP 的魔法感。
const MOCK_PERSONA_BY_SPECIES = { cat: 'INFP', dog: 'ENFP', rabbit: 'ISFJ', bird: 'ENTP', hamster: 'ISTP' };

const SLOT_LABELS = { front: '正面照', side: '侧面照', closeup: '特写照' };
function normalizeSlot(slot) {
  const s = String(slot || 'front').trim().toLowerCase();
  return SLOT_LABELS[s] ? s : 'front';
}
function slotHint(slot) {
  const m = {
    front: '槽位类型:正面照。需可见宠物面部或半正面，适合作为主形象参考。',
    side: '槽位类型:侧面照。需可见宠物侧身、体型轮廓、尾巴或侧面花纹；纯背影且无法辨认则不合格。',
    closeup: '槽位类型:特写照。需可见宠物面部/眼睛/鼻子/毛色等细节；过远或严重模糊则不合格。',
  };
  return m[slot] || m.front;
}
function speciesHint(species) {
  const m = {
    cat: '用户声明这是一只猫。', dog: '用户声明这是一只狗。', rabbit: '用户声明这是一只兔子。',
    hamster: '用户声明这是一只仓鼠。', guineapig: '用户声明这是一只豚鼠。', chinchilla: '用户声明这是一只龙猫。',
    bird: '用户声明这是一只鸟（多为鹦鹉）。', turtle: '用户声明这是一只龟。',
    reptile: '用户声明这是一只爬宠（蜥蜴/蛇/守宫一类）。', fish: '用户声明这是观赏鱼或观赏虾。',
  };
  return m[species] || (species ? `用户声明物种类别:${species}。` : '');
}
function isMockMode() {
  return process.env.GENERATION_MOCK === 'true' || process.env.GENERATION_MOCK === '1';
}
function defaultRejectMessage(slot) {
  const l = SLOT_LABELS[slot] || '照片';
  return `未检测到合适的宠物${l}，请换一张更清晰的照片`;
}
function normalizePersona(raw) {
  const up = String(raw || '').trim().toUpperCase();
  return PERSONA_TYPES.has(up) ? up : null; // 不在 8 种内 → null（前端按名字 hash 稳定兜底）
}
function normalizeResult(raw, slot) {
  const valid = Boolean(raw?.valid);
  const label = SLOT_LABELS[slot] || '照片';
  return {
    valid, slot,
    subject: String(raw?.subject || '').trim() || null,
    confidence: String(raw?.confidence || '').trim() || null,
    angleMatch: String(raw?.angleMatch || '').trim() || null,
    message: String(raw?.message || '').trim() || (valid ? `已识别为宠物${label}` : defaultRejectMessage(slot)),
    rejectReason: String(raw?.rejectReason || '').trim() || null,
    suggestedPersona: normalizePersona(raw?.suggestedPersona), // §7.2 AI 初判人格（4 字母代号或 null）
    // 出图前闸门用（lib/pet-photo-gate.js）：模型没答或答得不是布尔 → null，按「不确定」放行，别当成 false 误拦真宠物
    hasAnimal: typeof raw?.hasAnimal === 'boolean' ? raw.hasAnimal : null,
    humanMain: typeof raw?.humanMain === 'boolean' ? raw.humanMain : null,
    promptVersion: 'photo-validate-v1',
  };
}
// 容错解析：去 markdown 围栏、截取第一个 {...}
function extractJson(text) {
  if (!text) return null;
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) t = t.slice(a, b + 1);
  try { return JSON.parse(t); } catch { return null; }
}

/** @param {{ photo: string, species?: string, slot?: string }} opts  photo: data:URL 或 http(s) URL */
export async function validatePetPhoto({ photo, species, slot: slotRaw }) {
  const slot = normalizeSlot(slotRaw);
  // 用哪个视觉模型只由服务端环境变量决定。
  //   （内测期这里曾允许请求体传 model 临时覆盖，用来核对方舟接入点名；对外开放前已移除——
  //     那是个任何调用方都能改后端行为的口子，注释里自己也标着「放量前移除」。）
  const model = VISION_MODEL;
  if (isMockMode()) {
    return {
      valid: true, slot, subject: species || 'cat', confidence: 'high', angleMatch: slot,
      message: `已识别为宠物${SLOT_LABELS[slot]}（mock）`, rejectReason: null,
      suggestedPersona: MOCK_PERSONA_BY_SPECIES[species] || 'ENFP',
      hasAnimal: true, humanMain: false,
      promptVersion: 'photo-validate-v1', mock: true,
    };
  }
  if (!KEY) {
    const e = new Error('照片识别未配置（设 ARK_API_KEY 或 GENERATION_MOCK=true）');
    e.status = 503; throw e;
  }
  const p = String(photo || '');
  if (!/^data:[^;]+;base64,/.test(p) && !/^https?:\/\//.test(p)) {
    const e = new Error('Invalid photo（需 data:URL 或 http URL）'); e.status = 400; throw e;
  }

  const basePrompt = await getPrompt();
  const hints = [slotHint(slot), speciesHint(species)].filter(Boolean);
  // 人格初判只在正面照判（主形象参考），侧/特写不重复判，省 token 也避免不同槽位给冲突结果。
  if (slot === 'front') hints.push(PERSONA_INSTRUCTION);
  hints.push(SUBJECT_INSTRUCTION); // 每个槽位都答：出图前闸门只看这两个字段
  const instruction = hints.length ? `${basePrompt}\n\n${hints.join('\n')}` : basePrompt;

  const resp = await fetch(`${BASE}/chat/completions`, {
    signal: AbortSignal.timeout(20000),
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: photo } },
          { type: 'text', text: instruction },
        ],
      }],
      temperature: 0.2,
      max_tokens: 300,
      response_format: { type: 'json_object' },
    }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    noteArkError('vision', resp.status, `${json?.error?.code || ''} ${json?.error?.message || ''}`); // 欠费 → /healthz arrears 亮灯（2026-10-19）
    const e = new Error(json?.error?.message || `照片识别 HTTP ${resp.status}`); e.status = 502; throw e;
  }
  const content = json?.choices?.[0]?.message?.content;
  const parsed = extractJson(content);
  if (!parsed) {
    const e = new Error(`照片识别返回非 JSON: ${String(content || '').slice(0, 200)}`); e.status = 502; throw e;
  }
  return { ...normalizeResult(parsed, slot), model, raw: { usage: json?.usage } };
}

export function canValidatePhotos() {
  return Boolean(KEY) || isMockMode();
}
