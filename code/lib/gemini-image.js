/**
 * Gemini 2.5 Flash Image — photo + image-v3 prompt → transparent PNG data URL.
 */

import { matteDataUrl } from './image-matte.js';
import { loadStyleReferenceDataUrl } from './style-ref-image.js';

function parseDataUrl(dataUrl) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mime: match[1], data: match[2] };
}

function buildImagePrompt(basePrompt, { name, species } = {}) {
  let prompt = basePrompt;
  if (name) prompt += `\n\n宠物名字:${name}。`;
  if (species) prompt += `\n物种类别:${species}。`;
  return prompt;
}

function imageErrorChineseHint(msg) {
  if (/free_tier|quota|RESOURCE_EXHAUSTED|rate.?limit|limit:\s*0/i.test(msg)) {
    return '卡通形象生成额度不足，请稍后再试或开通 Gemini 生图付费额度';
  }
  if (/PERMISSION_DENIED|denied access/i.test(msg)) return '卡通形象生成无访问权限';
  if (/not configured|503/i.test(msg)) return '卡通形象生成服务未配置';
  if (/returned no image|no image/i.test(msg)) {
    return '未能生成卡通形象，请换一张更清晰的正面照重试';
  }
  if (/SAFETY|blocked|policy/i.test(msg)) return '照片未通过内容安全审核，请换一张照片';
  return '卡通形象生成失败，请稍后重试';
}

function formatGeminiImageError(json, status) {
  const raw = String(json?.error?.message || '').trim();
  if (!raw) return imageErrorChineseHint(`Gemini HTTP ${status}`);
  return imageErrorChineseHint(raw);
}

function photoPart(label, dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  return [
    { text: label },
    { inline_data: { mime_type: parsed.mime, data: parsed.data } },
  ];
}

export async function generateCharacterImage({
  frontPhoto,
  sidePhoto,
  closeupPhoto,
  prompt,
  name,
  species,
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY not configured');
    err.status = 503;
    throw err;
  }

  const parts = [];
  const front = photoPart('图片1 = front_photo(真实宠物正面照,身份参考:毛色/花纹/品种/五官比例)。', frontPhoto);
  if (!front) {
    const err = new Error('Invalid frontPhoto data URL');
    err.status = 400;
    throw err;
  }
  parts.push(...front);

  const styleRef = await loadStyleReferenceDataUrl();
  if (styleRef) {
    const style = photoPart(
      '图片2 = style_reference_photo(六只示例的方形画风样板集,只学【毛绒3D质感/造型语言/光感/配色】。严禁复制其中任何动物的身份、多宠排版或画幅;你的输出必须是单宠头像式 1:1 正方形,构图跟随 front_photo 取景而非本图)。',
      styleRef,
    );
    if (style) parts.push(...style);
  }

  if (sidePhoto) {
    const side = photoPart('补充身份参考:侧面照。', sidePhoto);
    if (side) parts.push(...side);
  }
  if (closeupPhoto) {
    const closeup = photoPart('补充身份参考:特写照。', closeupPhoto);
    if (closeup) parts.push(...closeup);
  }

  parts.push({ text: buildImagePrompt(prompt, { name, species }) });

  const model = process.env.IMAGE_MODEL || 'gemini-2.5-flash-image';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: '1:1' },
      },
    }),
  });

  const json = await resp.json();
  if (!resp.ok || json.error) {
    const err = new Error(formatGeminiImageError(json, resp.status));
    err.status = 502;
    err.code = 'image_generation_failed';
    err.rawMessage = json.error?.message || null;
    err.model = model;
    throw err;
  }

  const candParts = json.candidates?.[0]?.content?.parts || [];
  const imgPart = candParts.find((p) => p.inlineData?.data || p.inline_data?.data);
  if (!imgPart) {
    const textOut = candParts.map((p) => p.text).filter(Boolean).join(' ');
    const finish = json.candidates?.[0]?.finishReason || '';
    const err = new Error(imageErrorChineseHint(
      `returned no image: ${textOut.slice(0, 120) || finish || 'empty'}`
    ));
    err.status = 502;
    err.code = 'image_empty_response';
    err.model = model;
    throw err;
  }

  const b64 = imgPart.inlineData?.data || imgPart.inline_data?.data;
  const mime = imgPart.inlineData?.mimeType || imgPart.inline_data?.mime_type || 'image/png';
  let dataUrl = `data:${mime};base64,${b64}`;
  let matte = 'skip';
  const matteDisabled = process.env.IMAGE_MATTE_DISABLE === 'true' || process.env.IMAGE_MATTE_DISABLE === '1';
  if (!matteDisabled) {
    try {
      const m = await matteDataUrl(dataUrl);
      dataUrl = m.dataUrl;
      matte = m.matte;
    } catch (e) {
      console.warn('image matte failed:', e.message);
      matte = 'failed';
    }
  }
  return {
    dataUrl,
    model,
    promptVersion: 'image-v3',
    matte,
    styleReferenceUsed: Boolean(styleRef),
    raw: { finishReason: json.candidates?.[0]?.finishReason, usage: json.usageMetadata },
  };
}

export function getImageModel() {
  return process.env.IMAGE_MODEL || 'gemini-2.5-flash-image';
}
