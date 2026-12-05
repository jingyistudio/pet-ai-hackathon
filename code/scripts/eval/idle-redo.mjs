// 关键修正：风格用「soft glowing 3D mascot / 软糯圆润 / wool-felt 毛绒纤维 / 不是写实宠物写真」，去掉之前误用的「真实毛发质感」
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
const RUN = path.join('generation-runs', `idle-redo-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src) => { const o = path.join(RUN, '_in_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg'); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

const PROMPT =
  '参考图1=front_photo(真实宠物身份参考)；参考图2=style_reference_photo(六只示例的方形画风样板，只学其【毛绒3D质感/软糯圆润造型/柔和光感/配色】，严禁照搬任何动物身份或多宠排版)。' +
  '任务：基于参考图1生成一张单只宠物的标准 IP 形象图。' +
  '身份要求：保留同一只猫的核心特征——橘白短毛猫、橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子、成年猫体态与神态；不要重新设计成另一只宠物，不要换毛色或瞳色。' +
  '风格要求：生成 soft glowing 3D pet mascot render。整体为柔软、软糯、圆润、治愈的 3D 吉祥物风格，带有 plush-fiber / wool-felt-like 毛绒纤维质感。不是 2D 插画，不是绘本风，不是写实宠物写真，不是塑料光面。' +
  '构图：1:1 正方形，单只宠物完整身体居中，主体占画面高度约 75%-85%，四周窄边距，不要大量空白。' +
  '背景：干净、单一、均匀的纯蓝色(#0047BB)，无渐变无投影无外发光，主体边缘清晰锐利便于抠图。' +
  '负面：不要写实宠物写真、不要塑料感、不要拟人、不要穿衣项圈、不要变成狗、不要第二只动物、不要文字水印边框。';

const ID = dataUrl('咪咪/正面.jpeg'), STYLE = dataUrl('参考/style_ref.png');
console.log('生成中(双图: 身份照 + style_ref, wool-felt mascot 口令)…');
const t0 = Date.now();
const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
const j = await r.json();
const url = j?.data?.[0]?.url;
if (!url) { console.error('❌ 生成失败:', j?.error?.message || r.status); process.exit(1); }
const raw = path.join(RUN, 'idle_raw_蓝底.png');
fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
console.log(`✅ 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s, tokens ${j?.usage?.total_tokens}`);

// 去背景
const { matteCharacterImage } = await import('../../lib/image-matte.js');
const { buffer, matte } = await matteCharacterImage(fs.readFileSync(raw));
const trans = path.join(RUN, 'idle_透明.png');
fs.writeFileSync(trans, buffer);
// 合柔雾紫检查
const sharp = (await import('sharp')).default;
const m = await sharp(trans).metadata();
await sharp({ create: { width: m.width, height: m.height, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, '_check_合柔雾紫.png'));
console.log(`✅ 去背景 method=${matte}`);
console.log('目录:', RUN);
