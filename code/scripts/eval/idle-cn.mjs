// 用锁定的 image-cn-v1 口令确认重跑：双图 → Seedream → 蓝幕去背景 → 重新居中 → 透明 PNG
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
process.env.IMAGE_MATTE_ENGINE = 'chroma';
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `idle-cn-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src) => { const o = path.join(RUN, '_in_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg'); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

// 读锁定口令的 ```text 块，注入咪咪身份
const md = fs.readFileSync('lib/prompts/image-cn-v1.md', 'utf8');
const block = md.split('```text')[1].split('```')[0].trim();
const PROMPT = block.replace('{{IDENTITY}}', '橘白短毛猫、橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子、成年猫体态');

const ID = dataUrl('咪咪/正面.jpeg'), STYLE = dataUrl('参考/style_ref.png');
console.log('用 image-cn-v1 锁定口令生成中…');
const t0 = Date.now();
const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
const j = await r.json();
const url = j?.data?.[0]?.url;
if (!url) { console.error('❌ 失败:', j?.error?.message || r.status); process.exit(1); }
const raw = path.join(RUN, 'idle_cn_raw.png');
fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
console.log(`✅ 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s tokens ${j?.usage?.total_tokens}`);

// 蓝幕去背景
const { matteCharacterImage } = await import('../../lib/image-matte.js');
const { buffer, matte } = await matteCharacterImage(fs.readFileSync(raw));

// 重新居中(sharp: trim 透明边 → 缩放到画布~82% → 居中贴正方透明画布)
const sharp = (await import('sharp')).default;
const trimmed = await sharp(buffer).trim().toBuffer({ resolveWithObject: true });
const S = 1024, target = Math.round(S * 0.82);
const sm = trimmed.info; const scale = target / Math.max(sm.width, sm.height);
const nw = Math.round(sm.width * scale), nh = Math.round(sm.height * scale);
const resized = await sharp(trimmed.data).resize(nw, nh).png().toBuffer();
const centered = await sharp({ create: { width: S, height: S, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: resized, left: Math.round((S - nw) / 2), top: Math.round((S - nh) / 2) }]).png().toBuffer();
const out = path.join(RUN, 'idle_cn_透明_居中.png');
fs.writeFileSync(out, centered);
// 合柔雾紫检查
await sharp({ create: { width: S, height: S, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: out }]).png().toFile(path.join(RUN, '_check_合柔雾紫.png'));
console.log(`✅ 去背景 method=${matte} + 居中 → ${out}`);
console.log('目录:', RUN);
