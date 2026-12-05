/**
 * AI shape-based matte (tools rembg-key.py parity).
 * Priority order (first available wins):
 *   1. IMAGE_MATTE_PYTHON=1 → local scripts/rembg-matte.py (dev machine only)
 *   2. VERCEL=1 → Python /api/matte (u2netp onnxruntime, auto-wired)
 *   3. FAL_API_KEY    → fal.ai BiRefNet v2 (optional cloud)
 *   4. REMOVEBG_API_KEY → remove.bg API (optional cloud)
 *   5. (none)          → falls through to HSV chroma in lib/image-matte.js
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const PYTHON_SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../scripts/rembg-matte.py',
);

function matteEngine() {
  return (process.env.IMAGE_MATTE_ENGINE || 'auto').toLowerCase();
}

function minFilter3Alpha(alpha, width, height) {
  const src = Buffer.from(alpha);
  const out = Buffer.from(alpha);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      let min = 255;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = src[(y + dy) * width + (x + dx)];
          if (v < min) min = v;
        }
      }
      out[y * width + x] = min;
    }
  }
  return out;
}

/** Match tools rembg-key.py: MinFilter(3) + GaussianBlur(1.2) on alpha. */
export async function refineAlphaEdges(buffer) {
  const { data, info } = await sharp(buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  if (channels !== 4) return sharp(buffer).ensureAlpha().png().toBuffer();

  let alpha = Buffer.alloc(width * height);
  for (let i = 0, p = 0; i < data.length; i += channels, p++) alpha[p] = data[i + 3];
  alpha = minFilter3Alpha(alpha, width, height);
  const edgeBlur = Number(process.env.IMAGE_MATTE_EDGE_BLUR ?? 0.65);
  const alphaBlurredRaw = await sharp(alpha, { raw: { width, height, channels: 1 } })
    .blur(edgeBlur)
    .raw()
    .toBuffer();
  // Sharp may expand 1-channel to multi-channel; sample stride to get one value per pixel.
  const bpp = Math.round(alphaBlurredRaw.length / (width * height));
  for (let i = 0, p = 0; i < data.length; i += channels, p++) data[i + 3] = alphaBlurredRaw[p * bpp];

  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

function removeWithPython(buffer) {
  return new Promise((resolve, reject) => {
    const proc = spawn('python3', [PYTHON_SCRIPT, '--stdin-base64'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const chunks = [];
    const errs = [];
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => errs.push(c));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(Buffer.concat(errs).toString('utf8') || `rembg python exit ${code}`));
    });
    proc.stdin.write(buffer.toString('base64'));
    proc.stdin.end();
  });
}

async function removeWithRemoveBgApi(buffer) {
  const key = process.env.REMOVEBG_API_KEY;
  if (!key) return null;
  const form = new FormData();
  form.append('image_file', new Blob([buffer], { type: 'image/png' }), 'pet.png');
  form.append('size', 'auto');
  form.append('format', 'png');
  const resp = await fetch('https://api.remove.bg/v1.0/removebg', {
    signal: AbortSignal.timeout(30000), // 2026-09-30 超时
    method: 'POST',
    headers: { 'X-Api-Key': key },
    body: form,
  });
  if (!resp.ok) {
    const err = new Error(`remove.bg HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return Buffer.from(await resp.arrayBuffer());
}

function rembgServiceUrl() {
  const explicit = (process.env.IMAGE_REMBG_URL || '').trim();
  if (explicit) return explicit;
  const internal = (process.env.IMAGE_REMBG_INTERNAL_URL || '').trim();
  if (internal) return internal;
  if (process.env.IMAGE_MATTE_VERCEL_REMBG === '0') return null;
  if (!process.env.VERCEL) return null;
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL
    || process.env.VERCEL_URL
    || process.env.VERCEL_BRANCH_URL;
  if (!host) return null;
  if (host.startsWith('http')) return `${host.replace(/\/$/, '')}/api/matte`;
  return `https://${host}/api/matte`;
}

// 预热：matte 服务「缩容到 0」省钱，冷启动要几十秒。等 persistAndMatte 真要抠图时才第一次去敲门，
//   第一发几乎必撞 60s 冷启动超时——正式版前端 78s 就放弃整单，用户看到的就是
//   「第一次点生成必失败、第二次才成功」（后端其实在 ~90s 后默默做完了，重试只是把它接了回来）。
//   所以在「照片刚上传 / 生成刚提交」这些比抠图早 25s~几分钟的时刻先把服务叫醒：
//   出图那 25-90s 顺便当它的启动时间，轮到抠图时已经热了。
//   节流 90s：实例醒着时反复敲门没有意义；fire-and-forget，绝不拖慢调用方响应。
let _lastWarmAt = 0;
export function warmupRembgService() {
  const url = rembgServiceUrl();
  if (!url) return;
  const now = Date.now();
  if (now - _lastWarmAt < 90000) return;
  _lastWarmAt = now;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 55000);
  // GET 即探活（deploy/birefnet/server.py do_GET 恒 200，进程启动时就预载模型）：
  //   请求本身就是叫醒信号，网关会把它挂到实例起来为止，响应内容无所谓。
  fetch(url, { method: 'GET', signal: ac.signal })
    .then((r) => console.log('[rembg] 预热 ping 返回', r.status))
    .catch((e) => console.warn('[rembg] 预热 ping 未响应(冷启动中/服务未部署):', e && e.message))
    .finally(() => clearTimeout(t));
}

async function removeWithRembgUrl(buffer) {
  const url = rembgServiceUrl();
  if (!url) return null;
  const headers = { 'Content-Type': 'application/json' };
  const secret = (process.env.IMAGE_REMBG_SECRET || '').trim();
  if (secret) headers['X-Matte-Secret'] = secret;
  const bypass = (process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '').trim();
  if (bypass) headers['x-vercel-protection-bypass'] = bypass;
  // 云托管公网网关对请求体有大小上限：2048 PNG(数 MB)会被拒(HTTP 500/连接断)，抠图整段失败→保留不透明原图。
  //   抠图只需「形状」、内部还会缩到 320 推理，故发送前缩到 ≤1536 + JPEG(~200-350KB)足够，输出透明 PNG 仍清晰。
  let payload = buffer;
  try {
    payload = await sharp(buffer).resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
  } catch (e) { console.warn('rembg payload downscale 失败，按原图发送:', e && e.message); }
  // matte 服务设了「缩容到 0」省钱：第一发常撞冷启动(连接失败/5xx)。带 60s 超时 + 失败重试 1 次，
  const body = JSON.stringify({ imageBase64: payload.toString('base64') });
  const attempt = async () => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 60000);
    try {
      const resp = await fetch(url, { method: 'POST', headers, body, signal: ac.signal });
      if (!resp.ok) throw new Error(`rembg service HTTP ${resp.status}`);
      return await resp.json();
    } finally { clearTimeout(t); }
  };
  // 3 发（原来 2 发）：出图提交时已经 warmupRembgService() 叫过一次，正常情况下第一发就该成。
  //   加到 3 发是给「叫醒 ping 自己也撞上冷启动」那种最坏情况留的最后一道兜底——
  //   抠图跑在出图的异步任务里，不占用户等待，多等一发没有体验代价，掉进白底才有。
  //   ⚠️ 就算 3 发都失败也不阻断出图（fail-open 不变），但现在有 lib/genai/rematte.js 事后补抠兜着。
  // 冷启动时 matte 服务是【立刻回 HTTP 503】，不是慢慢超时——2026-08-15 线上日志实锤：
  //   20:02:41 第一发 503、同一秒第二发也 503 → 直接降级白底。原来「失败就立刻重试」等于
  //   连着撞两次墙，一点用没有（服务还没起来，你再快也没用）。
  //   → 每发之间必须【等】：0s / 8s / 20s / 35s，总共给服务约 63 秒醒过来的时间。
  //   抠图跑在出图的异步任务里，不占用户等待，多等一分钟没有体验代价，掉进白底才有。
  const BACKOFF_MS = [0, 8000, 20000, 35000];
  let json;
  for (let i = 0; ; i += 1) {
    if (BACKOFF_MS[i]) await new Promise((r) => setTimeout(r, BACKOFF_MS[i]));
    try { json = await attempt(); break; }
    catch (e) {
      if (i >= BACKOFF_MS.length - 1) throw e;
      console.warn(`[rembg] 第 ${i + 1} 发失败(缩0冷启动会立刻回503)，等 ${BACKOFF_MS[i + 1] / 1000}s 再试:`, e && e.message);
    }
  }
  const b64 = json.pngBase64 || json.dataUrl?.split(',')[1];
  if (!b64) throw new Error('rembg service: missing pngBase64');
  return Buffer.from(b64, 'base64');
}

async function tryPythonRembg(buffer) {
  const engine = matteEngine();
  if (engine === 'chroma') return null;
  if (engine !== 'python' && engine !== 'auto' && engine !== 'rembg') return null;
  if (engine === 'auto' && process.env.IMAGE_MATTE_PYTHON !== '1') return null;
  try {
    const out = await removeWithPython(buffer);
    if (!out?.length) return null;
    return { buffer: out, matte: 'rembg_python' };
  } catch (e) {
    if (engine === 'python') throw e;
    console.warn('rembg python unavailable:', e.message);
    return null;
  }
}

/**
 * Upload a PNG buffer to fal.ai's file storage; returns a temporary public URL.
 * fal.ai BiRefNet requires a publicly accessible URL (not data URIs).
 */
async function uploadToFalStorage(buffer, key) {
  const filename = `pet-matte-${Date.now()}.png`;
  const resp = await fetch('https://fal.run/files/upload', {
    signal: AbortSignal.timeout(30000), // 2026-09-30 超时
    method: 'POST',
    headers: {
      'Authorization': `Key ${key}`,
      'Content-Type': 'image/png',
      'X-Fal-Target-Path': filename,
    },
    body: buffer,
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`fal storage upload HTTP ${resp.status}: ${txt.slice(0, 120)}`);
  }
  const json = await resp.json();
  const url = json?.url || json?.file_url || json?.access_url;
  if (!url) throw new Error(`fal storage upload: unexpected response ${JSON.stringify(json).slice(0, 120)}`);
  return url;
}

async function removeWithFalBirefnet(buffer) {
  const key = (process.env.FAL_API_KEY || '').trim();
  if (!key) return null;

  const imageUrl = await uploadToFalStorage(buffer, key);

  const resp = await fetch('https://fal.run/fal-ai/birefnet/v2', {
    signal: AbortSignal.timeout(30000), // 2026-09-30 超时
    method: 'POST',
    headers: {
      'Authorization': `Key ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      image_url: imageUrl,
      model: 'General Use (Heavy)',
      operating_resolution: '1024x1024',
      output_format: 'png',
    }),
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`fal BiRefNet HTTP ${resp.status}: ${txt.slice(0, 120)}`);
  }

  const json = await resp.json();
  const resultUrl = json?.image?.url;
  if (!resultUrl) throw new Error(`fal BiRefNet: missing image.url — ${JSON.stringify(json).slice(0, 120)}`);

  const imgResp = await fetch(resultUrl, { signal: AbortSignal.timeout(30000) }); // 2026-09-30 超时
  if (!imgResp.ok) throw new Error(`fal BiRefNet result download HTTP ${imgResp.status}`);
  return Buffer.from(await imgResp.arrayBuffer());
}

async function tryCloudRembg(buffer) {
  const engine = matteEngine();
  if (engine === 'chroma' || engine === 'python') return null;

  const rembgUrl = rembgServiceUrl();
  const hasFal = Boolean((process.env.FAL_API_KEY || '').trim());
  const hasRemoveBg = Boolean(process.env.REMOVEBG_API_KEY);
  if (!rembgUrl && !hasFal && !hasRemoveBg) return null;

  try {
    let segmented = null;
    let matte = '';

    if (rembgUrl && engine !== 'removebg' && engine !== 'fal' && engine !== 'birefnet') {
      segmented = await removeWithRembgUrl(buffer);
      matte = process.env.VERCEL && !(process.env.IMAGE_REMBG_URL || '').trim()
        ? 'rembg_vercel_python'
        : 'rembg_service';
    } else if (hasFal && engine !== 'removebg' && engine !== 'rembg') {
      segmented = await removeWithFalBirefnet(buffer);
      matte = 'birefnet_fal';
    } else if (hasRemoveBg) {
      segmented = await removeWithRemoveBgApi(buffer);
      matte = 'rembg_removebg_api';
    }

    if (!segmented?.length) return null;
    const refined = await refineAlphaEdges(segmented);
    return { buffer: refined, matte };
  } catch (e) {
    if (engine === 'rembg' || engine === 'removebg' || engine === 'fal' || engine === 'birefnet') throw e;
    console.warn('cloud rembg failed:', e.message);
    return null;
  }
}

/**
 * Shape-based background removal (tools rembg-key.py).
 * @param {Buffer} input
 * @returns {Promise<{ buffer: Buffer, matte: string } | null>}
 */
export async function rembgCharacterImage(input) {
  const png = await sharp(input).ensureAlpha().png().toBuffer();
  const py = await tryPythonRembg(png);
  if (py) return py;
  return tryCloudRembg(png);
}
