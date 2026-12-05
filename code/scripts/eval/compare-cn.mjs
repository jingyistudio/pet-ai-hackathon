// 用锁定的 image-cn-v1 口令新生成 N 张（验证稳定性）→ 蓝幕去背景 + 居中 → 合柔雾紫
// 用法: node scripts/eval/compare-cn.mjs [N=2]
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
process.env.IMAGE_MATTE_ENGINE = 'chroma';
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const N = Number(process.argv[2] || 2);
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `compare-cn-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src) => { const o = path.join(RUN, '_in_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg'); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

const md = fs.readFileSync('lib/prompts/image-cn-v1.md', 'utf8');
const PROMPT = md.split('```text')[1].split('```')[0].trim().replace('{{IDENTITY}}', '橘白短毛猫、橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子、成年猫体态');
const ID = dataUrl('咪咪/正面.jpeg'), STYLE = dataUrl('参考/style_ref.png');
const { matteCharacterImage } = await import('../../lib/image-matte.js');
const sharp = (await import('sharp')).default;

async function one(k) {
  const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
  const j = await r.json(); const url = j?.data?.[0]?.url;
  if (!url) { console.log(`run${k} ❌`, j?.error?.message); return null; }
  const raw = Buffer.from(await (await fetch(url)).arrayBuffer());
  const { buffer } = await matteCharacterImage(raw);
  const trimmed = await sharp(buffer).trim().toBuffer({ resolveWithObject: true });
  const S = 1024, target = Math.round(S * 0.82), sc = target / Math.max(trimmed.info.width, trimmed.info.height);
  const nw = Math.round(trimmed.info.width * sc), nh = Math.round(trimmed.info.height * sc);
  const resized = await sharp(trimmed.data).resize(nw, nh).png().toBuffer();
  const comp = await sharp({ create: { width: S, height: S, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: resized, left: Math.round((S - nw) / 2), top: Math.round((S - nh) / 2) }]).png().toBuffer();
  const f = path.join(RUN, `run${k}_合柔雾紫.png`); fs.writeFileSync(f, comp);
  console.log(`run${k} ✅ tokens ${j?.usage?.total_tokens}`); return f;
}
console.log(`image-cn-v1 生成 ${N} 张(并发)…`);
const outs = (await Promise.all(Array.from({ length: N }, (_, i) => one(i + 1)))).filter(Boolean);
console.log('完成:', outs.join(' '), '\n目录:', RUN);
