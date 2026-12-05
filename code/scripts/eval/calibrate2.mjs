//   关键修正(R1 漏掉的)：给 Seedream 喂【两张图】= 用户照(身份) + style_ref(画风样板)，复刻原 Nano Banana 工作流。
//   保护：第一张图若失败(可能是多图格式不被接受)立即中止，不浪费视频额度。
//   恰好 3 图(Seedream 4.5) + 1 视频(Seedance 2.0)，与 参考/golden/ 并排。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

function loadEnv(p) {
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim(); if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('='); if (i > 0) out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}
const env = loadEnv('.env.local');
const KEY = env.ARK_API_KEY, BASE = env.ARK_BASE_URL;
const M = { img45: env.ARK_MODEL_SEEDREAM_45, vid20: env.ARK_MODEL_SEEDANCE_20 };
if (!KEY) { console.error('❌ 缺 ARK_API_KEY'); process.exit(1); }
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `calibrate2-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const results = [];
const rec = (o) => { results.push(o); console.log('·', o.label, o.http || o.status || '', o.ms ? o.ms + 's' : '', o.err ? 'ERR:' + o.err : (o.tokens ?? '')); };

function dataUrl(src, px) {
  const out = path.join(RUN, '_in_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg');
  execSync(`sips -Z ${px} ${JSON.stringify(src)} --out ${JSON.stringify(out)} >/dev/null 2>&1`);
  return 'data:image/jpeg;base64,' + fs.readFileSync(out).toString('base64');
}
async function download(url, dest) {
  const r = await fetch(url); const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf); return buf.length;
}
// images 可为字符串或数组（多图参考）
async function seedream(prompt, images, outName) {
  const t0 = Date.now(); let http, json, err;
  try {
    const r = await fetch(`${BASE}/images/generations`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: M.img45, prompt, image: images, size: '2048x2048', response_format: 'url', watermark: false }),
    });
    http = r.status; json = await r.json();
  } catch (e) { err = String(e); }
  const ms = ((Date.now() - t0) / 1000).toFixed(1);
  const url = json?.data?.[0]?.url; let bytes = 0;
  if (url) { try { bytes = await download(url, path.join(RUN, outName)); } catch (e) { err = 'dl:' + e; } }
  const o = { kind: 'image', label: outName, http, ms, tokens: json?.usage?.total_tokens, bytes, err: err || json?.error?.message, url: url || null };
  rec(o); return o;
}
async function seedance(prompt, imageUrl, outName) {
  const t0 = Date.now(); let http, json, err, taskId;
  try {
    const r = await fetch(`${BASE}/contents/generations/tasks`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: M.vid20, content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: imageUrl } }] }),
    });
    http = r.status; json = await r.json(); taskId = json?.id;
  } catch (e) { err = String(e); }
  let videoUrl, status = json?.status, usage;
  for (let i = 0; taskId && !err && i < 80; i++) {
    await sleep(5000);
    try {
      const r = await fetch(`${BASE}/contents/generations/tasks/${taskId}`, { headers: H });
      const j = await r.json(); status = j?.status; usage = j?.usage || usage;
      if (status === 'succeeded') { videoUrl = j?.content?.video_url; break; }
      if (status === 'failed') { err = j?.error?.message || 'failed'; break; }
    } catch (e) { err = String(e); break; }
  }
  const ms = ((Date.now() - t0) / 1000).toFixed(1); let bytes = 0;
  if (videoUrl) { try { bytes = await download(videoUrl, path.join(RUN, outName)); } catch (e) { err = 'dl:' + e; } }
  rec({ kind: 'video', label: outName, http, ms, status, tokens: usage?.total_tokens, bytes, err });
}

// ── 双图输入：图1=身份(咪咪正面)，图2=画风样板(style_ref 六宠) ──
const ID = dataUrl('咪咪/正面.jpeg', 1024);
const STYLE = dataUrl('参考/style_ref.png', 1024);
const REFS = [ID, STYLE];

const P_IDLE =
  '参考图1=真实宠物照(身份基准)。参考图2=画风样板(六只示例宠物的毛绒质感样板，只学其【柔软蓬松的真实毛发质感、治愈系造型语言、柔和光感、配色】，严禁复制其中任何动物的身份/花色/多宠排版)。' +
  '把参考图1这只橘白短毛猫做成高质量 3D 角色专属形象：像参考图2那种柔软、蓬松、可触摸的真实毛发质感(治愈毛绒手感)；不是写实照片、不是硬质针毡、不是塑料光面。' +
  '准确保留橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子，成年猫体态不要幼猫化。端正坐姿，完整身体，居中，留约10%边距。' +
  '背景用干净纯蓝色(#0047BB)，边缘清晰锐利无投影便于抠图。不要拟人化、不要穿衣、不要变成狗、不要换毛色、不要文字水印。';
const P_SKU =
  '参考图1=真实宠物照(身份基准)。参考图2=画风样板(只学其柔软毛绒质感与治愈风，不复制身份)。' +
  '基于参考图1这只橘白短毛猫，生成 3D 手办预约预览图：精致桌面摆件，材质像高质量树脂上色样品但保留柔和毛绒观感，' +
  '保留橘虎斑、白胸四白袜、绿眼粉鼻与可爱体型，底座简单干净。像真实电商商品图，柔雾紫干净浅色背景，1:1 居中留约10%边距。' +
  '不要过度玩具化、不要幼崽化、不要穿衣加配饰、不要文字价格水印、不要人手、不要第二只动物。';
const P_CARD =
  '参考图1=真实宠物照(身份基准)。参考图2=画风样板(只学其柔软毛绒质感与治愈风，不复制身份)。' +
  '把参考图1这只橘白短毛猫放进温馨梦幻房间：飘窗暖阳、紫色圆坐垫、毛线球、猫爬架；猫端正坐在紫色圆坐垫上，' +
  '柔软蓬松的真实毛发质感、治愈高质感、柔和电影级光影。准确保留橘虎斑、白胸四白袜、绿眼、粉鼻，成年猫体态。' +
  '整体柔雾紫梦幻氛围，适合做社交名片主图，居中构图，无文字无水印。';
const P_VIDEO =
  '（居中构图，纯蓝色背景，背景纯净均匀单一颜色、保持不变不晃动不更换、不出现任何场景或道具），镜头固定。' +
  '这只猫安静坐着，眼睛看镜头，缓慢轻柔地呼吸，胸口非常轻微起伏，偶尔慢慢眨一下眼，耳朵轻微抖动，慵懒满足。' +
  '动作非常非常轻、幅度小、自然。恒定柔和环境光，无光影闪烁。主体始终完整在画面内，严格保持橘白花色、绿眼、粉鼻、体型不变，毛发纹理稳定不蠕动。' +
  '整段约5秒，无缝循环：最后一帧回到与第一帧完全相同的姿态/位置/表情，可无限循环不跳帧，高画质。不要变形、不要张嘴叫唤、不要第二只动物、不要文字水印。' +
  ' --resolution 480p --duration 5 --ratio adaptive';

console.log('运行目录:', RUN, '| 双图输入: 咪咪正面 + style_ref');
// 图1 先跑，失败(多图格式不被接受等)即中止，保护视频额度
const a = await seedream(P_IDLE, REFS, 'img1_idle形象_2img_sd45.png');
if (!a.url) {
  console.error('\n❌ 第一张图失败(可能多图格式不被接受)，已中止，未消耗视频额度。错误:', a.err);
  fs.writeFileSync(path.join(RUN, 'raw-log.json'), JSON.stringify({ ts: TS, aborted: true, results }, null, 2));
  process.exit(1);
}
await seedream(P_SKU, REFS, 'img2_周边手办_2img_sd45.png');
await seedream(P_CARD, REFS, 'img3_社交名片_2img_sd45.png');
await seedance(P_VIDEO, a.url, 'vid1_idle_seedance20.mp4');

// golden 并排副本
const gd = path.join(RUN, 'golden'); fs.mkdirSync(gd, { recursive: true });
for (const [s, d] of [
  ['参考/golden/images/02-mimi角色金标准·透明精细毛绒.png', 'golden_idle形象.png'],
  ['参考/golden/images/04-社交名片版.png', 'golden_社交名片.png'],
]) { try { fs.copyFileSync(s, path.join(gd, d)); } catch (e) {} }

fs.writeFileSync(path.join(RUN, 'raw-log.json'), JSON.stringify({ ts: TS, prompts: { P_IDLE, P_SKU, P_CARD, P_VIDEO }, results }, null, 2));
const tot = (k) => results.filter(r => r.kind === k).reduce((s, r) => s + (r.tokens || 0), 0);
console.log(`\n完成。图 tokens:${tot('image')} 视频 tokens:${tot('video')}。目录:${RUN}`);
