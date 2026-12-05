// v2 可爱化但保真：保留咪咪【瘦长匀称体型 + 窄脸】，只做适度可爱化(略大头/略大眼)，
// 眼睛直视镜头，质感走参考图软糯短毛绒(非毛绒玩具/非塑料/非厚毛毡)，纯白底+不外溢光晕+完整尾巴+柔滑抠图。
// 输入照片先转正(CW90)。不修改锁定口令 image-cn-v1.md，改写在脚本内。出两档：V1 保真 / V2 萌一点。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `ip-cute2-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const sharp = (await import('sharp')).default;

// 输入：正面照转正(CW90) + 缩到 1024 → dataURL；style_ref 直接缩放
async function dataUrlRot(src, tag, rot) {
  const buf = await sharp(src).rotate(rot).resize(1024, 1024, { fit: 'inside' }).jpeg({ quality: 92 }).toBuffer();
  fs.writeFileSync(path.join(RUN, `_in_${tag}.jpg`), buf);
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}

const md = fs.readFileSync('lib/prompts/image-cn-v1.md', 'utf8');
const base = md.split('```text')[1].split('```')[0].trim();
const IDENTITY = '橘白短毛猫：头顶/背部为橘色虎斑(额头有经典 M 形条纹)，白色口鼻、下巴、前胸、肚子，四只白袜，绿色眼睛，粉色鼻子；【体型偏瘦长、匀称、纤细的成年家猫，脸型偏窄(略倒三角)，四肢细长——不是胖猫、不是圆脸】';

function buildPrompt({ headWord, eyeWord }) {
  let b = base;
  // ① 质感：软糯发光 3D 渲染 + 自然短毛绒，但不是毛绒玩具/塑料/厚毛毡
  b = b.replace(
    /风格要求：.*?不是粗糙哑光毛毡。/s,
    '风格要求：生成软糯发光的 3D 吉祥物渲染(soft glowing 3D pet render)，柔软、软糯、圆润、治愈；表面有自然的短毛绒质感(soft short fur，像参考图2中那只橘白猫的质感)，带柔和光泽与极轻微的边缘 rim light(只在毛发表面)。不是毛绒玩具/布偶玩具(NOT a plush stuffed toy)、不是塑料光面、不是厚重毛毡、不是 2D 插画、不是写实宠物写真。'
  );
  // ② 适度可爱化但保真：身材必须保持瘦长，禁止做胖/大头娃娃
  b = b.replace(
    /Preserve likeness first, stylize second。?/,
    `Preserve likeness first, stylize second。在保留以上身份特征前提下做适度可爱化：${headWord}${eyeWord}但【身材必须保持真实照片里那种偏瘦长、匀称、纤细的成年猫体型，绝不要做成肥胖的圆球或大头娃娃】，脸型保持偏窄(倒三角)不要做成圆胖脸；整体一眼能认出是同一只瘦长橘白猫(毛色/花纹/瞳色不变)。`
  );
  // ③ 眼睛直视镜头正前方
  b = b.replace(
    /构图：1:1 正方形，单只宠物完整身体居中，坐姿，正面或轻微 3\/4 角度，主体占画面高度约 75%-85%，四周窄边距，不裁切任何部位，不要大量空白。/,
    '构图：1:1 正方形，单只宠物完整身体居中，端正坐姿，正面朝向镜头。【双眼睁圆、直视镜头正前方，与观众形成对称的目光交流(looking straight ahead directly at the camera, symmetric eye contact with the viewer)，视线不要偏向侧面或上方】。主体占画面高度约 76%-84%，四周留窄边距，必须完整显示尾巴(full tail fully visible)，不裁切任何部位(尤其尾巴/耳朵/爪子)，主体不触碰画面边缘。'
  );
  // ④ 背景纯白 + 均匀散射光 + 严禁暖底光/光晕外溢
  b = b.replace(
    /背景：干净、单一、均匀的纯蓝色\(#0047BB\)，无渐变、无纹理、无场景、无道具、无投影，主体边缘清晰锐利便于抠图。/,
    '光照：均匀柔和的散射光(even soft diffuse studio light)，无暖色底光、无从下方打的光、无彩色光晕、无 bloom/halo 向背景外溢。背景：纯白色(#FFFFFF)、干净均匀无缝，无渐变、无纹理、无场景、无道具、无地面投影、无接触阴影；宠物作为边缘清晰、完整独立的主体呈现，轮廓干净便于精确抠图。只学参考图2中动物的【质感/造型/光感/配色】，不要采用参考图2的米色背景。白色部位(白胸/白爪/白下巴)需带轻微柔和明暗，与纯白背景保持可分辨边界。'
  );
  return b.replace('{{IDENTITY}}', IDENTITY);
}

const VARIANTS = [
  { tag: 'V1_保真', headWord: '头部仅比真实略大一点点(自然不夸张)、', eyeWord: '眼睛略放大显得有神，' },
  { tag: 'V2_萌一点', headWord: '头部适度放大、', eyeWord: '眼睛明显放大更圆更有神、脸颊略鼓一点，' },
];

const ID = await dataUrlRot('咪咪/正面.jpeg', '正面_转正', 90);
const STYLE = await dataUrlRot('参考/style_ref.png', 'style_ref', 0);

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

console.log('可爱化但保真版出图(V1 保真 / V2 萌一点，瘦长身材+直视镜头)…');
for (const v of VARIANTS) await genOne(v);
console.log('目录:', RUN);
