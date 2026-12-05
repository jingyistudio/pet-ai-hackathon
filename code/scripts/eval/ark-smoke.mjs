// 火山方舟 Seedream 最小连通测试（文生图 1 张）
// 用法: node scripts/eval/ark-smoke.mjs
import fs from 'node:fs';

function loadEnv(p) {
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}

const env = loadEnv('.env.local');
const KEY = env.ARK_API_KEY;
const BASE = env.ARK_BASE_URL;
const MODEL = env.ARK_MODEL_SEEDREAM_40;

const t0 = Date.now();
const res = await fetch(`${BASE}/images/generations`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: MODEL,
    prompt: '一只橘白相间的可爱小猫，3D 卡通毛绒质感，坐姿，柔和薰衣草紫背景，干净构图',
    size: '1024x1024',
    response_format: 'url',
    watermark: false,
  }),
});
const dt = ((Date.now() - t0) / 1000).toFixed(1);
const text = await res.text();
let json;
try { json = JSON.parse(text); } catch { json = null; }

console.log('HTTP', res.status, `(${dt}s)`);
if (!json) { console.log('原始响应(前 600):', text.slice(0, 600)); process.exit(res.ok ? 0 : 1); }

// 不打印密钥；打印结构与用量
const url = json?.data?.[0]?.url;
console.log('图片 URL:', url ? url.slice(0, 80) + '…' : '(无)');
console.log('usage:', JSON.stringify(json.usage || json.error || {}, null, 0));
if (json.error) console.log('error.message:', json.error.message);
