// lib/genai/index.js — AI 生成「市场分流门面」。业务端点只 import 本文件，不直连具体供应商。
// 经 lib/market.js providerFor() 解析：
//   china   → Seedream/Seedance（./provider.js，已算法备案，用户侧合规）
//   overseas→ Nano Banana/Kling（lib/gemini-image.js / lib/kling-video.js，由 feature/h5-overseas 接入）
// 海外侧未接线前调用即抛 501（market_not_implemented），绝不静默回落到 Seedream。
import { providerFor, marketNotImplemented } from '../market.js';
import * as china from './provider.js';
import * as chinaValidate from '../validate-photo.js'; // 中国: 豆包 vision 照片识别

export function isConfigured() { return china.isConfigured(); }
// 出图阶梯统计（primary/retry/swap/failed）→ 挂在 /healthz 上，线上一条 curl 就能看到主路径掉链子的频率。
export function imageGenStats() { return china.imageGenStats(); }

// 上传照片识别(是否宠物)。china→豆包 vision(国产备案)；overseas→Gemini(伙伴版)
export async function validatePhoto(opts) {
  const p = providerFor('validate');
  if (p === 'doubao-vision') return chinaValidate.validatePetPhoto(opts);
  if (p === 'gemini') {
    const g = await import('../gemini-validate-photo.js'); // 懒加载，中国侧不加载海外版
    return g.validatePetPhoto(opts);
  }
  throw marketNotImplemented(`validate:${p}`);
}
export function canValidatePhotos() {
  const p = providerFor('validate');
  if (p === 'doubao-vision') return chinaValidate.canValidatePhotos();
  if (p === 'gemini') {
    return Boolean(process.env.GEMINI_API_KEY)
      || process.env.GENERATION_MOCK === '1' || process.env.GENERATION_MOCK === 'true';
  }
  return false;
}

export async function generateImage(opts) {
  const p = providerFor('image'); // china:'seedream' | overseas:'nano-banana'
  if (p === 'seedream') return china.generateImage(opts);
  throw marketNotImplemented(`image:${p}`); // 海外接 lib/gemini-image.js（伙伴）
}

// 周边产品 mockup（宠物形象图 + 产品参考底图 → 商品效果图）。中国: Seedream 双图。
export async function generateProductMockup(opts) {
  const p = providerFor('image'); // china:'seedream' | overseas:'nano-banana'
  if (p === 'seedream') return china.generateProductMockup(opts);
  throw marketNotImplemented(`mockup:${p}`);
}

export async function createVideoTask(opts) {
  const p = providerFor('video'); // china:'seedance' | overseas:'kling'
  if (p === 'seedance') return china.createVideoTask(opts);
  throw marketNotImplemented(`video:${p}`); // 海外接 lib/kling-video.js（伙伴）
}

export async function pollVideoTask(taskId) {
  const p = providerFor('video');
  if (p === 'seedance') return china.pollVideoTask(taskId);
  throw marketNotImplemented(`video:${p}`);
}

export default { isConfigured, imageGenStats, generateImage, generateProductMockup, createVideoTask, pollVideoTask, validatePhoto, canValidatePhotos };
