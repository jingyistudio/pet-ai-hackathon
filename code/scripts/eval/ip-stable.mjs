// 稳定出图+抠图配方：软糯发光质感(对标 style_ref 图2) + 纯白底 + 轮廓锐利不外溢光晕
// → rembg 柔滑抠图(不收边,只羽化,保尾巴) → 透明 IP 宠物图(对标图3)。
// 不修改锁定口令 image-cn-v1.md：本脚本在其文本块上局部改写【背景/光感/构图/白毛】四段。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const N = Number(process.argv[2] || 1); // 出几张(验证稳定性)
const RUN = path.join('generation-runs', `ip-stable-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src, tag) => { const o = path.join(RUN, `_in_${tag}.jpg`); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

// 以锁定口令文本块为底，局部改写四段为「可稳定抠图」版
const md = fs.readFileSync('lib/prompts/image-cn-v1.md', 'utf8');
let block = md.split('```text')[1].split('```')[0].trim();
// ① 风格：发光留在表面,禁止外溢光晕
block = block.replace(
  /表面光滑细腻、轮廓有非常轻微的暖色柔光\(soft warm glow \/ gentle bloom\)。/,
  '表面光滑细腻、有柔和的光泽与极轻微的边缘 rim light(柔光只停留在毛发表面)；严禁任何光晕/辉光向背景外溢，背景中不得出现 bloom/halo/glow(no glow, no bloom, no halo bleeding into the background)。'
);
// ② 构图：完整尾巴、不裁切、不触边
block = block.replace(
  /构图：1:1 正方形，单只宠物完整身体居中，坐姿，正面或轻微 3\/4 角度，主体占画面高度约 75%-85%，四周窄边距，不裁切任何部位，不要大量空白。/,
  '构图：1:1 正方形，单只宠物完整身体居中，坐姿，正面或轻微 3/4 角度，主体占画面高度约 75%-82%，四周留窄边距；必须完整显示尾巴(full tail fully visible)，不裁切任何身体部位(尤其不要裁到尾巴/耳朵/爪子)，主体不触碰画面边缘。'
);
// ③ 背景：纯白,轮廓锐利,无投影
block = block.replace(
  /背景：干净、单一、均匀的纯蓝色\(#0047BB\)，无渐变、无纹理、无场景、无道具、无投影，主体边缘清晰锐利便于抠图。/,
  '背景：纯白色(#FFFFFF)、干净、均匀、无缝，无渐变、无纹理、无场景、无道具、无地面投影、无接触阴影；宠物作为边缘清晰、完整独立的主体呈现，轮廓干净锐利(clean crisp silhouette)便于精确抠图。注意：只学习参考图2中动物的【质感/造型/光感/配色】，不要采用参考图2的米色背景。白色部位(白胸/白爪/白下巴)需带非常轻微的柔和明暗与边缘过渡，与纯白背景保持可分辨边界。'
);
const IDENTITY = '橘白短毛猫、橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子、成年猫体态';
const PROMPT = block.replace('{{IDENTITY}}', IDENTITY);
fs.writeFileSync(path.join(RUN, '_prompt.txt'), PROMPT);

const ID = dataUrl('咪咪/正面.jpeg', '正面'), STYLE = dataUrl('参考/style_ref.png', 'style_ref');
const sharp = (await import('sharp')).default;

async function genOne(idx) {
  const t0 = Date.now();
  const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
  const j = await r.json();
  const url = j?.data?.[0]?.url;
  if (!url) { console.error(`❌ #${idx} 失败:`, j?.error?.message || r.status); return; }
  const raw = path.join(RUN, `ip_${idx}_白底原图.png`);
  fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
  console.log(`✅ #${idx} 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s tokens ${j?.usage?.total_tokens}`);
  // 柔滑抠图(不收边+羽化) + 居中
  const trans = path.join(RUN, `ip_${idx}_透明.png`);
  console.log(execSync(`python3 scripts/eval/rembg_soft.py ${JSON.stringify(raw)} ${JSON.stringify(trans)} 0.8 0.82`).toString().trim());
  // 合成检查：贴 App 紫底 + 贴白底(对标图3)
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, `ip_${idx}_检查_紫底.png`));
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, `ip_${idx}_检查_白底.png`));
}

console.log(`稳定配方出图 x${N}（软糯发光+纯白底+完整尾巴 → 柔滑抠图）…`);
for (let i = 1; i <= N; i++) await genOne(i);
console.log('目录:', RUN);
