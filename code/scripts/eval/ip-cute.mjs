// 更可爱版：在稳定配方(白底/不外溢光晕/完整尾巴/柔滑抠图)基础上，
// 把比例改成参考图那种【幼态大头小身 Q 萌】+ 软绒毛质感。一次出两档大头程度供挑选。
// 不修改锁定口令 image-cn-v1.md：改写都在脚本内。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `ip-cute-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src, tag) => { const o = path.join(RUN, `_in_${tag}.jpg`); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

const md = fs.readFileSync('lib/prompts/image-cn-v1.md', 'utf8');
const base = md.split('```text')[1].split('```')[0].trim();
const IDENTITY = '橘白短毛猫、橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子、成年猫体态';

// headRatio: 头占整体高度比例描述；bodyWord: 身体描述
function buildPrompt({ headRatio, level }) {
  let b = base;
  // ① 风格：幼态 Q 萌 + 软绒毛 + 发光留表面不外溢
  b = b.replace(
    /风格要求：.*?不是粗糙哑光毛毡。/s,
    '风格要求：生成 super cute chibi 软糯发光毛绒吉祥物(kawaii 3D mascot)。婴儿幼态比例(baby/chibi proportions)：大圆头、小圆身、短粗四肢，整体软糯圆润、呆萌治愈。质感为柔软的绒毛纤维(soft fuzzy plush fur，边缘有轻柔绒毛绒边)，表面有柔和光泽与极轻微的边缘 rim light(柔光只停留在毛发表面)；不是写实宠物写真、不是 2D 插画、不是塑料光面、不是粗糙厚重毛毡。'
  );
  // ② 身份：保留特征同时做 Q 萌幼态化
  b = b.replace(
    /Preserve likeness first, stylize second。?/,
    'Preserve likeness first, stylize second。在保留以上身份特征的前提下做 Q 萌幼态化：脸更圆、脸颊更鼓、眼睛更大更圆且位置偏低、耳朵相对头部更小，神态呆萌可爱(毛色/花纹/瞳色不变)。'
  );
  // ③ 构图：幼态大头比例
  b = b.replace(
    /构图：1:1 正方形，单只宠物完整身体居中，坐姿，正面或轻微 3\/4 角度，主体占画面高度约 75%-85%，四周窄边距，不裁切任何部位，不要大量空白。/,
    `构图：1:1 正方形，单只宠物完整身体居中，坐姿，正面或轻微 3/4 角度。【幼态大头比例】头部明显偏大(约占整体高度 ${headRatio})，身体小巧圆润短胖(蛋形/水滴形轮廓)，四肢短小；大而圆的眼睛、圆鼓的脸颊、呆萌神态。主体占画面高度约 72%-80%，四周留窄边距，必须完整显示尾巴(full tail fully visible)，不裁切任何部位(尤其尾巴/耳朵/爪子)，主体不触碰画面边缘。`
  );
  // ④ 背景：纯白、轮廓锐利、光不外溢
  b = b.replace(
    /背景：干净、单一、均匀的纯蓝色\(#0047BB\)，无渐变、无纹理、无场景、无道具、无投影，主体边缘清晰锐利便于抠图。/,
    '背景：纯白色(#FFFFFF)、干净均匀无缝，无渐变、无纹理、无场景、无道具、无地面投影、无接触阴影；严禁光晕/辉光向背景外溢(no glow/bloom/halo into background)，宠物作为边缘清晰、完整独立的主体呈现，轮廓干净便于精确抠图。只学参考图2中动物的【质感/造型/光感/配色】，不要采用参考图2的米色背景。白色部位(白胸/白爪/白下巴)需带轻微柔和明暗与边缘过渡，与纯白背景保持可分辨边界。'
  );
  return b.replace('{{IDENTITY}}', IDENTITY);
}

const VARIANTS = [
  { tag: 'A_适度大头', headRatio: '38%-42%' },
  { tag: 'B_更强大头', headRatio: '45%-50%' },
];

const ID = dataUrl('咪咪/正面.jpeg', '正面'), STYLE = dataUrl('参考/style_ref.png', 'style_ref');
const sharp = (await import('sharp')).default;

async function genOne(v) {
  const PROMPT = buildPrompt(v);
  fs.writeFileSync(path.join(RUN, `_prompt_${v.tag}.txt`), PROMPT);
  const t0 = Date.now();
  const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
  const j = await r.json();
  const url = j?.data?.[0]?.url;
  if (!url) { console.error(`❌ ${v.tag} 失败:`, j?.error?.message || r.status); return; }
  const raw = path.join(RUN, `${v.tag}_白底原图.png`);
  fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
  console.log(`✅ ${v.tag} 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s tokens ${j?.usage?.total_tokens}`);
  const trans = path.join(RUN, `${v.tag}_透明.png`);
  console.log('  ' + execSync(`python3 scripts/eval/rembg_soft.py ${JSON.stringify(raw)} ${JSON.stringify(trans)} 0.8 0.82`).toString().trim());
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, `${v.tag}_检查_紫底.png`));
}

console.log('幼态大头 Q 萌版出图(A 适度 / B 更强)…');
for (const v of VARIANTS) await genOne(v);
console.log('目录:', RUN);
