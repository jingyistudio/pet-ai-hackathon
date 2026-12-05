/**
 * Gemini Flash — lightweight pet photo validation before image generation.
 * Uses text+vision model (not gemini-2.5-flash-image).
 */

import { loadPrompt } from './prompts.js';

let cachedValidatePrompt = null;

async function getValidatePrompt() {
  if (cachedValidatePrompt) return cachedValidatePrompt;
  cachedValidatePrompt = await loadPrompt('photo-validate-v1');
  return cachedValidatePrompt;
}

function parseDataUrl(dataUrl) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mime: match[1], data: match[2] };
}

function isMockMode() {
  return process.env.GENERATION_MOCK === 'true' || process.env.GENERATION_MOCK === '1';
}

const SLOT_LABELS = { front: '正面照', side: '侧面照', closeup: '特写照' };

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    valid: { type: 'boolean' },
    subject: { type: 'string' },
    confidence: { type: 'string' },
    message: { type: 'string' },
    rejectReason: { type: 'string' },
    angleMatch: { type: 'string' },
  },
  required: ['valid', 'message'],
};

function normalizeSlot(slot) {
  const s = String(slot || 'front').trim().toLowerCase();
  return SLOT_LABELS[s] ? s : 'front';
}

function slotHint(slot) {
  const map = {
    front: '槽位类型:正面照。需可见宠物面部或半正面，适合作为主形象参考。',
    side: '槽位类型:侧面照。需可见宠物侧身、体型轮廓、尾巴或侧面花纹；纯背影且无法辨认则不合格。',
    closeup: '槽位类型:特写照。需可见宠物面部/眼睛/鼻子/毛色等细节；过远或严重模糊则不合格。',
  };
  return map[slot] || map.front;
}

function speciesHint(species) {
  const map = {
    cat: '用户声明这是一只猫。', dog: '用户声明这是一只狗。', rabbit: '用户声明这是一只兔子。',
    hamster: '用户声明这是一只仓鼠。', guineapig: '用户声明这是一只豚鼠。', chinchilla: '用户声明这是一只龙猫。',
    bird: '用户声明这是一只鸟（多为鹦鹉）。', turtle: '用户声明这是一只龟。',
    reptile: '用户声明这是一只爬宠（蜥蜴/蛇/守宫一类）。', fish: '用户声明这是观赏鱼或观赏虾。',
  };
  return map[species] || (species ? `用户声明物种类别:${species}。` : '');
}

function apiErrorChineseHint(msg) {
  if (/free_tier|quota|RESOURCE_EXHAUSTED|rate.?limit|limit:\s*0/i.test(msg)) {
    return '照片识别暂时不可用，请稍后再试';
  }
  if (/PERMISSION_DENIED|denied access/i.test(msg)) return '照片识别无访问权限';
  if (/not configured|503/i.test(msg)) return '照片识别服务未配置';
  return '照片识别失败，请稍后重试';
}

function formatGeminiError(json, status) {
  const raw = String(json?.error?.message || '').trim();
  if (!raw) return `Gemini validate HTTP ${status}`;
  return apiErrorChineseHint(raw);
}

function defaultRejectMessage(slot) {
  const label = SLOT_LABELS[slot] || '照片';
  return `未检测到合适的宠物${label}，请换一张更清晰的照片`;
}

function normalizeResult(raw, slot) {
  const valid = Boolean(raw?.valid);
  const label = SLOT_LABELS[slot] || '照片';
  return {
    valid,
    slot,
    subject: String(raw?.subject || '').trim() || null,
    confidence: String(raw?.confidence || '').trim() || null,
    angleMatch: String(raw?.angleMatch || '').trim() || null,
    message: String(raw?.message || '').trim() || (valid ? `已识别为宠物${label}` : defaultRejectMessage(slot)),
    rejectReason: String(raw?.rejectReason || '').trim() || null,
    promptVersion: 'photo-validate-v1',
  };
}

/**
 * @param {{ photo: string, species?: string, slot?: string }} opts
 */
export async function validatePetPhoto({ photo, species, slot: slotRaw }) {
  const slot = normalizeSlot(slotRaw);
  if (isMockMode()) {
    return {
      valid: true,
      slot,
      subject: species || 'cat',
      confidence: 'high',
      angleMatch: slot,
      message: `已识别为宠物${SLOT_LABELS[slot]}（mock）`,
      rejectReason: null,
      promptVersion: 'photo-validate-v1',
      mock: true,
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('Photo validation not configured (set GEMINI_API_KEY or GENERATION_MOCK=true)');
    err.status = 503;
    throw err;
  }

  const parsed = parseDataUrl(photo);
  if (!parsed) {
    const err = new Error('Invalid photo data URL');
    err.status = 400;
    throw err;
  }

  const model = process.env.VALIDATE_MODEL || process.env.GEMINI_VALIDATE_MODEL || 'gemini-2.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const basePrompt = await getValidatePrompt();
  const hints = [slotHint(slot), speciesHint(species)].filter(Boolean);
  const instruction = hints.length ? `${basePrompt}\n\n${hints.join('\n')}` : basePrompt;

  const parts = [
    { inline_data: { mime_type: parsed.mime, data: parsed.data } },
    { text: instruction },
  ];

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
        maxOutputTokens: 200,
        temperature: 0.2,
      },
    }),
  });

  const json = await resp.json();
  if (!resp.ok || json.error) {
    const err = new Error(formatGeminiError(json, resp.status));
    err.status = 502;
    throw err;
  }

  const textPart = json.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (!textPart) {
    const err = new Error('Gemini validate returned no JSON text');
    err.status = 502;
    throw err;
  }

  let parsedJson;
  try {
    parsedJson = JSON.parse(textPart);
  } catch {
    const err = new Error(`Gemini validate invalid JSON: ${textPart.slice(0, 200)}`);
    err.status = 502;
    throw err;
  }

  return {
    ...normalizeResult(parsedJson, slot),
    model,
    raw: { finishReason: json.candidates?.[0]?.finishReason, usage: json.usageMetadata },
  };
}

export function canValidatePhotos() {
  return Boolean(process.env.GEMINI_API_KEY) || isMockMode();
}
