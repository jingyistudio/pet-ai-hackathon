// 端到端测试一张全新宠物照(柯基)：vision 识别 → 定稿通用口令(含强化全身构图，不含"整洁轮廓") → Seedream → defringe 去污抠图。
// 用法: node ip-test.mjs <photo路径> [标签]
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL;
const SEEDREAM = process.env.ARK_MODEL_SEEDREAM_45, VISION = process.env.ARK_MODEL_VISION || 'doubao-1.5-vision-pro';
const SRC = process.argv[2] || '/path/to/pet-photos/WechatIMG85.jpg';
const TAG = process.argv[3] || '柯基';
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `ip-test-${TAG}-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const sharp = (await import('sharp')).default;

async function toDataUrl(src, tag) {
  const buf = await sharp(src).rotate().resize(1024, 1024, { fit: 'inside' }).jpeg({ quality: 92 }).toBuffer();
  fs.writeFileSync(path.join(RUN, `_in_${tag}.jpg`), buf);
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}

const DESCRIBE = '请观察这张宠物照片，用一句简洁的中文描述这只宠物的身份特征，以便据此画出同一只宠物。必须包含：物种(猫/狗/兔等)、品种或外观类型、主要毛色与花纹分布、毛发长短(长毛/短毛/卷毛)、眼睛颜色、鼻子颜色、耳朵形状、以及真实的体型胖瘦(偏瘦/匀称/圆胖)。只输出这一句描述本身，不要任何前后缀、不要换行。';
async function describePet(dataUrl) {
  const r = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: VISION, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl } }, { type: 'text', text: DESCRIBE }] }], temperature: 0.2, max_tokens: 200 }) });
  const j = await r.json();
  if (!r.ok) throw new Error('vision: ' + (j?.error?.message || r.status));
  return String(j?.choices?.[0]?.message?.content || '').trim().replace(/\s+/g, '');
}

// 定稿通用口令(= ip-frame 强化全身构图版；不含被否的"整洁轮廓不飞毛"条款)
function buildPrompt(ID) {
  return `参考图1=front_photo(真实宠物身份参考)；参考图2=style_reference_photo(画风样板，只学其【软糯发光的3D毛绒质感/柔和光感/治愈氛围/配色倾向】，严禁照搬其中任何动物的身份、物种、姿势或多宠排版)。

任务：基于参考图1，生成一张该宠物的单只标准 IP 形象图。

身份要求(最重要)：严格保留 front_photo 中这一只宠物的真实身份特征——${ID}。物种/品种、毛色与花纹分布、眼睛颜色、鼻子颜色、耳朵形状、毛发长短(长毛/短毛)、以及【真实的体型胖瘦与身材比例】都必须与照片一致；该胖则胖、该瘦则瘦、该蓬松则蓬松，不要凭空增减胖瘦或改变毛长，不要重新设计成另一只宠物。Preserve likeness first, stylize second.

可爱化(适度)：在保留以上真实身份的前提下做适度 Q 萌化——头部可略微放大、眼睛略放大更圆更有神，神态可爱治愈；但整体一眼仍能认出就是照片里这一只宠物，绝不要做成与照片不符的胖圆球或大头娃娃。

视线：双眼睁圆、直视镜头正前方，与观众形成对称的目光交流(looking straight ahead directly at the camera, symmetric eye contact)，视线不要偏向侧面或上方。

风格质感：软糯发光的 3D 吉祥物渲染(soft glowing 3D render)，柔软、软糯、圆润、治愈，表面有自然柔软的毛绒质感与柔和光泽、极轻微的表面 rim light(只在毛发表面)。不是毛绒/布偶玩具，不是塑料光面，不是厚重毛毡，不是 2D 插画，不是写实宠物写真。

【构图(关键,务必遵守)】：1:1 正方形，单只宠物【完整全身坐姿】居中——这是一张全身像 full body shot：从头顶、躯干、四肢一直到坐着的前爪与后腿都必须完整出现在画面内。这【不是面部特写、不是半身像、不是大头照】。镜头拉远一点，让主体占画面高度约 68%-78%，头顶上方与爪子下方都留出明显空白边距；绝不裁切身体任何部位(尤其爪子、下半身)，主体不触碰画面边缘。

光照与背景：均匀柔和的散射光，无暖色底光、无从下方打的光、无彩色光晕、无 bloom/halo 向背景外溢；背景为纯白色(#FFFFFF)、干净均匀无缝，无渐变、无纹理、无场景、无道具、无地面投影、无接触阴影；宠物轮廓清晰、作为完整独立主体便于精确抠图；浅色/白色部位需带轻微柔和明暗，与纯白背景保持可分辨边界。

负面：不要面部特写、不要半身像、不要大头照、不要裁切身体或爪子、不要穿衣戴胸背带项圈配饰、不要出现人手或其它物体、不要写实宠物写真、不要塑料感、不要厚重毛毡、不要拟人、不要变成别的物种、不要第二只动物、不要文字、不要水印、不要边框。`;
}

console.log(`端到端测试: ${TAG}  (VISION=${VISION})`);
const ID = await toDataUrl(SRC, TAG + '_原图');
const identity = await describePet(ID);
console.log('vision 识别:', identity);
fs.writeFileSync(path.join(RUN, `_identity.txt`), identity);
const PROMPT = buildPrompt(identity);
fs.writeFileSync(path.join(RUN, `_prompt.txt`), PROMPT);
const STYLE = await toDataUrl('参考/style_ref.png', 'style_ref');

const t0 = Date.now();
const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: SEEDREAM, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
const j = await r.json();
const url = j?.data?.[0]?.url;
if (!url) { console.error('❌ 失败:', j?.error?.message || r.status); process.exit(1); }
const raw = path.join(RUN, `${TAG}_白底原图.png`);
fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
console.log(`✅ 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s tokens ${j?.usage?.total_tokens}`);
const trans = path.join(RUN, `${TAG}_透明.png`);
console.log(execSync(`python3 scripts/eval/rembg_soft.py ${JSON.stringify(raw)} ${JSON.stringify(trans)} 0.5`).toString().split('\n').filter(l => l.includes('✅') || l.includes('bbox')).join(' '));
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, `${TAG}_检查_紫底.png`));
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, `${TAG}_检查_白底.png`));
console.log('目录:', RUN);
