// Kling (可灵) official Open Platform image-to-video adapter — thin API spike only.
//
// Flow: sign JWT (AccessKey/SecretKey) -> POST /v1/videos/image2video (base64 image + prompt)
//       -> poll /v1/videos/image2video/{task_id} until "succeed" -> download mp4.
//
// Required .env fields:
//   VIDEO_API_BASE_URL   e.g. https://api-singapore.klingai.com (国际) 或 https://api.klingai.com (国内)
//   KLING_ACCESS_KEY     可灵开放平台 AccessKey
//   KLING_SECRET_KEY     可灵开放平台 SecretKey
// Optional .env fields:
//   VIDEO_MODEL          default kling-v1-6   (如 kling-v1 / kling-v1-6 / kling-v2-master)
//   KLING_MODE           std | pro            default std
//   KLING_DURATION       5 | 10               default 5
//   KLING_CFG_SCALE      0-1                  default 0.5
//
// Safety: keys are read from env only and never written into the result/raw payload.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 10 * 60 * 1000; // 10 min hard cap for one short clip

export async function generateVideo({ env, imagePath, prompt, action, outputPath }) {
  const baseUrl = (env.VIDEO_API_BASE_URL || "").replace(/\/+$/, "");
  const accessKey = env.KLING_ACCESS_KEY;
  const secretKey = env.KLING_SECRET_KEY;

  if (!baseUrl) throw new Error("Missing VIDEO_API_BASE_URL in .env (e.g. https://api-singapore.klingai.com)");
  if (!accessKey || !secretKey) {
    throw new Error("Missing KLING_ACCESS_KEY / KLING_SECRET_KEY in tools/pet-video-pipeline/.env");
  }

  const model = env.VIDEO_MODEL || "kling-v1-6";
  const mode = env.KLING_MODE || "std";
  const duration = String(env.KLING_DURATION || "5");
  const cfgScale = Number(env.KLING_CFG_SCALE ?? 0.5);

  const imageBase64 = (await readFile(imagePath)).toString("base64"); // no data: prefix
  const motionPrompt = extractPrompt(prompt);

  const token = signJwt(accessKey, secretKey);
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  // 1) Create task
  const createBody = {
    model_name: model,
    mode,
    duration,
    image: imageBase64,
    prompt: motionPrompt,
    cfg_scale: cfgScale,
  };

  console.log(`[kling] submitting ${action} task (model=${model}, mode=${mode}, duration=${duration}s)…`);
  const createResp = await fetch(`${baseUrl}/v1/videos/image2video`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify(createBody),
  });
  const createJson = await safeJson(createResp);
  if (!createResp.ok || createJson.code !== 0) {
    throw new Error(`Create failed (HTTP ${createResp.status}): ${createJson.message || JSON.stringify(createJson)}`);
  }
  const taskId = createJson.data?.task_id;
  if (!taskId) throw new Error(`No task_id in create response: ${JSON.stringify(createJson)}`);
  console.log(`[kling] task_id=${taskId}, polling…`);

  // 2) Poll until succeed/failed/timeout
  const startedAt = Date.now();
  let lastData = null;
  while (Date.now() - startedAt < POLL_TIMEOUT_MS) {
    await sleep(POLL_INTERVAL_MS);
    const pollResp = await fetch(`${baseUrl}/v1/videos/image2video/${taskId}`, { headers: authHeaders });
    const pollJson = await safeJson(pollResp);
    if (!pollResp.ok || pollJson.code !== 0) {
      throw new Error(`Poll failed (HTTP ${pollResp.status}): ${pollJson.message || JSON.stringify(pollJson)}`);
    }
    lastData = pollJson.data;
    const status = lastData?.task_status;
    console.log(`[kling] status=${status} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
    if (status === "succeed") break;
    if (status === "failed") {
      throw new Error(`Kling task failed: ${lastData?.task_status_msg || "unknown reason"}`);
    }
  }

  if (lastData?.task_status !== "succeed") {
    throw new Error(`Timed out after ${Math.round(POLL_TIMEOUT_MS / 1000)}s; last status=${lastData?.task_status || "none"}`);
  }

  const videoUrl = lastData?.task_result?.videos?.[0]?.url;
  if (!videoUrl) throw new Error(`No video url in succeed response: ${JSON.stringify(lastData)}`);

  // 3) Download mp4 (Kling returns mp4; save with correct extension)
  const mp4Path = outputPath.replace(/\.webm$/i, ".mp4");
  await mkdir(path.dirname(mp4Path), { recursive: true });
  const fileResp = await fetch(videoUrl);
  if (!fileResp.ok) throw new Error(`Download failed (HTTP ${fileResp.status}) for ${videoUrl}`);
  const bytes = Buffer.from(await fileResp.arrayBuffer());
  await writeFile(mp4Path, bytes);
  console.log(`[kling] saved ${bytes.length} bytes -> ${mp4Path}`);

  return {
    outputPath: mp4Path,
    providerJobId: taskId,
    cost: null, // Kling poll response has no cost field; check credit usage in the Kling console
    raw: {
      model_name: model,
      mode,
      duration,
      cfg_scale: cfgScale,
      task_id: taskId,
      task_status: lastData.task_status,
      video: { url: videoUrl, fileBytes: bytes.length },
      note: "Cost not returned by API; confirm credit consumption in the Kling console.",
    },
  };
}

// --- helpers (zero-dependency) ---

// Kling JWT: HS256, payload { iss: accessKey, exp: now+1800, nbf: now-5 }, signed with secretKey.
function signJwt(accessKey, secretKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iss: accessKey, exp: now + 1800, nbf: now - 5 }));
  const signature = crypto.createHmac("sha256", secretKey).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function b64url(input) {
  return Buffer.from(input).toString("base64url");
}

// Prompt files are markdown; pull the text inside ```text fences so the API gets a clean motion prompt.
function extractPrompt(markdown) {
  const blocks = [...markdown.matchAll(/```text\s*([\s\S]*?)```/g)].map((m) => m[1].trim());
  const joined = blocks.join("\n\n").trim();
  return joined || markdown.trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeJson(resp) {
  const text = await resp.text();
  try {
    return JSON.parse(text);
  } catch {
    return { code: -1, message: text.slice(0, 500) };
  }
}
