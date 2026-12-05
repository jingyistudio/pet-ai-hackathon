/**
 * Kling image-to-video — blue-screen mp4 for idle (and other actions).
 * Ported from tools/pet-video-pipeline/providers/kling.mjs for Vercel API use.
 */

import crypto from 'node:crypto';

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 4 * 60 * 1000;

function parseDataUrl(dataUrl) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mime: match[1], data: match[2] };
}

function signJwt(accessKey, secretKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss: accessKey, exp: now + 1800, nbf: now - 5 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secretKey).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

async function safeJson(resp) {
  const text = await resp.text();
  try {
    return JSON.parse(text);
  } catch {
    return { code: -1, message: text.slice(0, 500) };
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function hasKlingConfig() {
  return Boolean(
    process.env.KLING_ACCESS_KEY
    && process.env.KLING_SECRET_KEY
    && (process.env.VIDEO_API_BASE_URL || process.env.KLING_API_BASE_URL)
  );
}

/** @returns {{ buffer: Buffer, mime: string, providerJobId: string }} */
export async function generateIdleVideo({ imageDataUrl, prompt, negativePrompt }) {
  const baseUrl = (process.env.VIDEO_API_BASE_URL || process.env.KLING_API_BASE_URL || '').replace(/\/+$/, '');
  const accessKey = process.env.KLING_ACCESS_KEY;
  const secretKey = process.env.KLING_SECRET_KEY;

  if (!baseUrl || !accessKey || !secretKey) {
    const err = new Error('Kling API not configured');
    err.status = 503;
    throw err;
  }

  const parsed = parseDataUrl(imageDataUrl);
  if (!parsed) {
    const err = new Error('Invalid image data URL for video input');
    err.status = 400;
    throw err;
  }

  const model = process.env.VIDEO_MODEL || 'kling-v1-6';
  const mode = process.env.KLING_MODE || 'std';
  const duration = String(process.env.KLING_DURATION || '5');
  const cfgScale = Number(process.env.KLING_CFG_SCALE ?? 0.5);

  const token = signJwt(accessKey, secretKey);
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const createBody = {
    model_name: model,
    mode,
    duration,
    image: parsed.data,
    prompt,
    cfg_scale: cfgScale,
  };
  if (negativePrompt) createBody.negative_prompt = negativePrompt;

  const createResp = await fetch(`${baseUrl}/v1/videos/image2video`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify(createBody),
  });
  const createJson = await safeJson(createResp);
  if (!createResp.ok || createJson.code !== 0) {
    const err = new Error(`Kling create failed: ${createJson.message || JSON.stringify(createJson)}`);
    err.status = 502;
    throw err;
  }

  const taskId = createJson.data?.task_id;
  if (!taskId) {
    const err = new Error('Kling returned no task_id');
    err.status = 502;
    throw err;
  }

  const startedAt = Date.now();
  let lastData = null;
  while (Date.now() - startedAt < POLL_TIMEOUT_MS) {
    await sleep(POLL_INTERVAL_MS);
    const pollResp = await fetch(`${baseUrl}/v1/videos/image2video/${taskId}`, { headers: authHeaders });
    const pollJson = await safeJson(pollResp);
    if (!pollResp.ok || pollJson.code !== 0) {
      const err = new Error(`Kling poll failed: ${pollJson.message || JSON.stringify(pollJson)}`);
      err.status = 502;
      throw err;
    }
    lastData = pollJson.data;
    const status = lastData?.task_status;
    if (status === 'succeed') break;
    if (status === 'failed') {
      const err = new Error(`Kling task failed: ${lastData?.task_status_msg || 'unknown'}`);
      err.status = 502;
      throw err;
    }
  }

  if (lastData?.task_status !== 'succeed') {
    const err = new Error(`Kling timed out; last status=${lastData?.task_status || 'none'}`);
    err.status = 504;
    throw err;
  }

  const videoUrl = lastData?.task_result?.videos?.[0]?.url;
  if (!videoUrl) {
    const err = new Error('Kling succeed response missing video url');
    err.status = 502;
    throw err;
  }

  const fileResp = await fetch(videoUrl);
  if (!fileResp.ok) {
    const err = new Error(`Kling video download failed HTTP ${fileResp.status}`);
    err.status = 502;
    throw err;
  }

  const buffer = Buffer.from(await fileResp.arrayBuffer());
  return {
    buffer,
    mime: 'video/mp4',
    providerJobId: taskId,
    promptVersion: 'video-idle-v3',
  };
}
