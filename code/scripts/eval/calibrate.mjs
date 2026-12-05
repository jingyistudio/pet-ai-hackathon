//   严格按批准范围：恰好 3 张图(Seedream 4.5) + 1 条视频(Seedance 2.0)，不重复生成。
//   用 GENERATION_PIPELINE.md 纠正后的 prompt：柔和真实毛发质感 / 干净纯蓝底(非针毡·非薰衣草紫场景烧死) / video-idle-v3 逐字。
//   产出: generation-runs/calibrate-<ts>/ 下保存 3图+1视频 + 对应 golden 副本 + compare.md
// 用法: node scripts/eval/calibrate.mjs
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
const RUN = path.join('generation-runs', `calibrate-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const log = [];
const rec = (o) => { log.push(o); console.log('·', o.label, o.http || o.status || '', o.ms ? o.ms + 's' : '', o.err ? 'ERR:' + o.err : (o.tokens ?? '')); };

function refDataUrl(src) {
  const out = path.join(RUN, '_input_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg');
  execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(out)} >/dev/null 2>&1`);
  return 'data:image/jpeg;base64,' + fs.readFileSync(out).toString('base64');
}
async function download(url, dest) {
  const r = await fetch(url); const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf); return buf.length;
}
async function seedream(prompt, refUrl, outName) {
  const t0 = Date.now(); let http, json, err;
  try {
    const r = await fetch(`${BASE}/images/generations`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: M.img45, prompt, image: refUrl, size: '2048x2048', response_format: 'url', watermark: false }),
    });
    http = r.status; json = await r.json();
  } catch (e) { err = String(e); }
  const ms = ((Date.now() - t0) / 1000).toFixed(1);
  const url = json?.data?.[0]?.url; let bytes = 0;
  if (url) { try { bytes = await download(url, path.join(RUN, outName)); } catch (e) { err = 'dl:' + e; } }
  const o = { kind: 'image', model: M.img45, label: outName, http, ms, tokens: json?.usage?.total_tokens, bytes, err: err || json?.error?.message, url: url || null };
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
  const o = { kind: 'video', model: M.vid20, label: outName, http, ms, status, tokens: usage?.total_tokens, bytes, err, taskId };
  rec(o); return o;
}

// ── 纠正后 Prompt（来自 GENERATION_PIPELINE.md §2，毛发质感/干净底/逐字 idle）──
const P_IDLE =
  '把照片里这只猫做成高质量 3D 角色渲染的专属形象：柔和、蓬松、可触摸的真实毛发质感，毛丝分层清晰，高端可爱，治愈感。' +
  '准确保留橘白短毛猫的橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子，保持成年猫体态不要幼猫化，不要把白色区域画丢。' +
  '端正坐姿，完整身体，居中构图，主体不出框留约10%边距。' +
  '背景用干净、单一、均匀的纯蓝色 (#0047BB)，主体边缘清晰锐利、无投影无倒影，便于按形状抠图。' +
  '不要拟人化，不要穿衣服，不要变成狗，不要换毛色，不要改变眼睛颜色，不要项圈蝴蝶结，不要复杂或渐变背景，不要文字边框水印。';
const P_SKU =
  '基于这只橘白短毛猫的 3D 形象，生成一张 Moodmold 宠物周边——3D 手办预约预览图。' +
  '把猫形象转成精致桌面摆件/手办效果，材质像高质量树脂或 3D 打印上色样品，柔和真实质感，' +
  '保留橘色虎斑、白胸四白袜、绿眼粉鼻特征与可爱体型，底座简单干净。' +
  '画面像真实电商商品图/精致产品预览，高端可爱，柔雾紫干净浅色背景，1:1 居中留约10%边距。' +
  '不要过度玩具化，不要幼崽化，不要穿衣服或加配饰，不要文字价格水印，不要人手，不要第二只动物。';
const P_CARD =
  '把照片里这只橘白短毛猫放进温馨梦幻的房间场景：飘窗暖阳、紫色圆坐垫、毛线球、猫爬架。' +
  '猫端正坐在紫色圆坐垫上，柔和、蓬松的真实毛发质感，治愈高质感，柔和电影级光影。' +
  '准确保留橘色虎斑、白胸四白袜、绿色眼睛、粉色鼻子，成年猫体态。' +
  '整体柔雾紫梦幻氛围，适合做社交名片主图，居中构图，无文字无水印。';
const P_VIDEO =
  '（居中构图，纯蓝色背景，背景纯净、均匀、单一颜色，保持不变、不晃动、不更换、不出现任何场景或道具），镜头固定。' +
  '这只猫安静地坐着，眼睛看镜头，缓慢轻柔地呼吸，胸口非常轻微地起伏，偶尔慢慢眨一下眼睛，耳朵轻微抖动，显得慵懒满足。' +
  '动作非常非常轻、幅度小、自然。恒定柔和的环境光，没有光影闪烁。' +
  '主体始终完整在画面内，严格保持橘白花色、绿眼、粉鼻和体型不变，毛发纹理稳定不蠕动。' +
  '整段约5秒，是一个无缝循环：最后一帧回到与第一帧完全相同的姿态、位置和表情，可无限循环不跳帧，高画质。' +
  '不要变形，不要张嘴叫唤，不要第二只动物，不要文字水印。 --resolution 480p --duration 5 --ratio adaptive';

// ── 执行（恰好 3 图 + 1 视频）──
console.log('运行目录:', RUN);
const ref = refDataUrl('咪咪/正面.jpeg');
const results = [];
const a = await seedream(P_IDLE, ref, 'img1_idle形象_seedream45.png');
results.push(a);
results.push(await seedream(P_SKU,  ref, 'img2_周边手办_seedream45.png'));
results.push(await seedream(P_CARD, ref, 'img3_社交名片_seedream45.png'));

// 视频输入用 idle 形象的 http URL（最稳）；失败回退原图 dataURL
const vidInput = (a && a.url) ? a.url : ref;
results.push(await seedance(P_VIDEO, vidInput, 'vid1_idle_seedance20.mp4'));

// ── 把对应 golden 副本放进来便于并排 ──
const goldDst = path.join(RUN, 'golden');
fs.mkdirSync(goldDst, { recursive: true });
const golds = [
  ['参考/golden/images/02-mimi角色金标准·透明精细毛绒.png', 'golden_idle形象.png'],
  ['参考/golden/images/05-人设卡·NFC周边版.png', 'golden_社交人设卡.png'],
  ['参考/golden/images/04-社交名片版.png', 'golden_社交名片.png'],
  ['参考/golden/videos/01-idle待机·晒太阳慵懒·无缝循环·金标准.mov', 'golden_idle视频.mov'],
];
for (const [src, dst] of golds) { try { fs.copyFileSync(src, path.join(goldDst, dst)); } catch (e) { console.log('golden 复制跳过:', src); } }

// ── 记录 ──
fs.writeFileSync(path.join(RUN, 'raw-log.json'), JSON.stringify({ ts: TS, prompts: { P_IDLE, P_SKU, P_CARD, P_VIDEO }, results }, null, 2));
const row = (r) => `| ${r.kind} | ${r.label} | ${r.http ?? r.status ?? '-'} | ${r.ms}s | ${r.tokens ?? '-'} | ${r.bytes ? (r.bytes / 1024).toFixed(0) + 'KB' : '-'} | ${r.err ? '❌ ' + String(r.err).slice(0, 50) : '✅'} |`;
const md = `# 小批量画风校准 · ${TS}

> 真实计费(已批准)。模型: Seedream 4.5(图) / Seedance 2.0(视频)。输入: 咪咪/正面.jpeg。
> Prompt 来源: GENERATION_PIPELINE.md §2(纠正后)。与 golden/ 并排验收。

## 产出明细
| 类型 | 文件 | HTTP/状态 | 耗时 | tokens | 大小 | 结果 |
|------|------|-----------|------|--------|------|------|
${results.map(row).join('\n')}

## 并排对照(与 ./golden/)
| 生成 | ↔ golden | 验收看点 |
|------|----------|----------|
| img1_idle形象 | golden_idle形象.png | 毛发柔细真实(非针毡)、橘虎斑/绿眼/粉鼻/四白袜身份一致、底干净可抠 |
| img2_周边手办 | golden_社交人设卡.png | 手办质感、身份一致、柔雾紫商品感 |
| img3_社交名片 | golden_社交名片.png | 坐垫场景、治愈氛围、身份一致 |
| vid1_idle | golden_idle视频.mov | idle 动作幅度小/自然、无缝循环、背景稳定、身份不漂移 |

## 用量
- 图像 tokens: ${results.filter(r=>r.kind==='image').reduce((s,r)=>s+(r.tokens||0),0)}（${results.filter(r=>r.kind==='image'&&!r.err).length}/3 成功）
- 视频 tokens: ${results.filter(r=>r.kind==='video').reduce((s,r)=>s+(r.tokens||0),0)}（${results.filter(r=>r.kind==='video'&&!r.err).length}/1 成功）

## 画风对齐结论(待 项目负责人 验收)
- Seedream 能否复刻金标准毛发质感 →
- 身份特征(橘虎斑/绿眼/粉鼻/四白袜)保真度 →
- Seedance idle 动作/无缝/稳定性 vs 可灵金标准 →
- 是否对齐、可否进入完整评估/批量 →
`;
fs.writeFileSync(path.join(RUN, 'compare.md'), md);
console.log('\n完成。对照报告:', path.join(RUN, 'compare.md'));
console.log('运行目录:', RUN);
