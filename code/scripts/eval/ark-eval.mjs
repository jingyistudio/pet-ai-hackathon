// 火山方舟 Seedream/Seedance 评估实验
//   图像: Seedream 4.5 vs 4.0 × Mimi 三任务(数字分身/场景/姿态) 图生图
//   视频: Seedance 2.0 vs 2.0-fast × idle 图生视频(取一张分身做输入)
//   产出: generation-runs/ark-eval-<ts>/ 下保存所有图/视频 + report.md(含用量与成本)
// 用法: node scripts/eval/ark-eval.mjs  (会真实计费, 已获 PM 授权)
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

function loadEnv(p) {
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i > 0) out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}
const env = loadEnv('.env.local');
const KEY = env.ARK_API_KEY, BASE = env.ARK_BASE_URL;
const M = {
  img45: env.ARK_MODEL_SEEDREAM_45, img40: env.ARK_MODEL_SEEDREAM_40,
  vid20: env.ARK_MODEL_SEEDANCE_20, vid20f: env.ARK_MODEL_SEEDANCE_20_FAST,
};
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 运行目录
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `ark-eval-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const log = [];
const rec = (o) => { log.push(o); console.log('·', o.label, o.http || '', o.ms ? o.ms + 's' : '', o.err ? 'ERR:' + o.err : (o.tokens ?? '')); };

// 缩放输入照片到 1024，转 dataURL
function refDataUrl(src) {
  const out = path.join(RUN, '_input_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg');
  execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(out)} >/dev/null 2>&1`);
  return 'data:image/jpeg;base64,' + fs.readFileSync(out).toString('base64');
}
async function download(url, dest) {
  const r = await fetch(url);
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

async function seedream(model, prompt, refUrl, outName) {
  const t0 = Date.now();
  let http, json, err;
  try {
    const r = await fetch(`${BASE}/images/generations`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model, prompt, image: refUrl, size: '2048x2048', response_format: 'url', watermark: false }),
    });
    http = r.status; json = await r.json();
  } catch (e) { err = String(e); }
  const ms = ((Date.now() - t0) / 1000).toFixed(1);
  const url = json?.data?.[0]?.url;
  let bytes = 0;
  if (url) { try { bytes = await download(url, path.join(RUN, outName)); } catch (e) { err = 'dl:' + e; } }
  const tokens = json?.usage?.total_tokens;
  const o = { kind: 'image', model, label: outName, http, ms, tokens, bytes, err: err || json?.error?.message, file: url ? outName : null, url };
  rec(o); return o;
}

async function seedance(model, prompt, imageUrl, outName) {
  const t0 = Date.now();
  let http, json, err, taskId;
  try {
    const r = await fetch(`${BASE}/contents/generations/tasks`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model, content: [ { type: 'text', text: prompt }, { type: 'image_url', image_url: { url: imageUrl } } ] }),
    });
    http = r.status; json = await r.json(); taskId = json?.id;
  } catch (e) { err = String(e); }
  let videoUrl, status = json?.status, usage;
  // 轮询
  for (let i = 0; taskId && !err && i < 60; i++) {
    await sleep(5000);
    try {
      const r = await fetch(`${BASE}/contents/generations/tasks/${taskId}`, { headers: H });
      const j = await r.json();
      status = j?.status;
      usage = j?.usage || usage;
      if (status === 'succeeded') { videoUrl = j?.content?.video_url; break; }
      if (status === 'failed') { err = j?.error?.message || 'failed'; break; }
    } catch (e) { err = String(e); break; }
  }
  const ms = ((Date.now() - t0) / 1000).toFixed(1);
  let bytes = 0;
  if (videoUrl) { try { bytes = await download(videoUrl, path.join(RUN, outName)); } catch (e) { err = 'dl:' + e; } }
  const o = { kind: 'video', model, label: outName, http, ms, status, tokens: usage?.total_tokens, bytes, err, file: videoUrl ? outName : null };
  rec(o); return o;
}

// ── 实验 ──
console.log('运行目录:', RUN);
const ref = refDataUrl('咪咪/正面.jpeg');

const TASKS = [
  { key: 'A专属形象', prompt: '把照片里这只猫做成可爱的 3D 毛绒针毡质感卡通专属形象，准确保留橘白花色、脸型与五官特征；端正坐姿，干净薰衣草紫背景，柔和光影，治愈高质感，居中构图' },
  { key: 'B场景融合', prompt: '把照片里这只猫放进温馨梦幻的猫咪房间：飘窗暖阳、紫色圆坐垫、毛线球、猫爬架；保留猫的橘白花色与特征，柔和治愈风，电影级光影' },
  { key: 'C俏皮姿态', prompt: '照片里这只猫的可爱 3D 卡通形象，俏皮回头、尾巴上翘的活泼姿态，准确保留橘白花色与五官，干净浅紫背景' },
];

const results = [];
for (const t of TASKS) {
  results.push(await seedream(M.img45, t.prompt, ref, `img_${t.key}_seedream45.png`));
  results.push(await seedream(M.img40, t.prompt, ref, `img_${t.key}_seedream40.png`));
}

// 取任务 A 的 4.0 结果做视频输入(若失败回退原图 dataURL)
const aFor = results.find((r) => r.label.includes('A数字分身_seedream40') && r.file);
const a45 = results.find((r) => r.label.includes('A数字分身_seedream45') && r.file);
let vidInput = ref;
const pick = aFor || a45;
if (pick && pick.url) vidInput = pick.url; // 用图片 http URL 作图生视频输入(比 base64 稳)

const VID_PROMPT = '小猫轻轻呼吸起伏，偶尔眨眼，耳朵和尾巴自然微动，温柔治愈的 idle 待机动作，镜头稳定不晃 --resolution 480p --duration 5 --ratio adaptive';
results.push(await seedance(M.vid20, VID_PROMPT, vidInput, 'vid_seedance20.mp4'));
results.push(await seedance(M.vid20f, VID_PROMPT, vidInput, 'vid_seedance20fast.mp4'));

// ── 报告 ──
fs.writeFileSync(path.join(RUN, 'raw-log.json'), JSON.stringify(results, null, 2));
const row = (r) => `| ${r.kind} | ${r.model} | ${r.label} | ${r.http ?? r.status ?? '-'} | ${r.ms}s | ${r.tokens ?? '-'} | ${r.bytes ? (r.bytes / 1024).toFixed(0) + 'KB' : '-'} | ${r.err ? '❌ ' + r.err.slice(0, 40) : '✅'} |`;
const md = `# 火山方舟评估结果 · ${TS}

> 真实计费实验。图像 Seedream 4.5 vs 4.0(三任务图生图)，视频 Seedance 2.0 vs 2.0-fast(idle 图生视频)。
> 输入: 咪咪/正面.jpeg。所有产出图/视频在本目录。

## 明细
| 类型 | 模型 | 文件 | HTTP/状态 | 耗时 | tokens | 大小 | 结果 |
|------|------|------|-----------|------|--------|------|------|
${results.map(row).join('\n')}

## 用量与成本(待填单价)
- 图像合计 tokens: ${results.filter(r=>r.kind==='image').reduce((s,r)=>s+(r.tokens||0),0)}（${results.filter(r=>r.kind==='image'&&r.file).length} 张成功）
- 视频合计 tokens: ${results.filter(r=>r.kind==='video').reduce((s,r)=>s+(r.tokens||0),0)}（${results.filter(r=>r.kind==='video'&&r.file).length} 条成功）
- 单价以方舟控制台账单为准；单宠物全套 = 1 张分身图 + 1 条 idle 视频。

## 观感对比(人工填)
- Seedream 4.5 vs 4.0: 还原度 / 质感 / 一致性 →
- Seedance 2.0 vs 2.0-fast: 流畅度 / 自然度 / 耗时 →
- 选型结论 →
`;
fs.writeFileSync(path.join(RUN, 'report.md'), md);
console.log('\n完成。报告:', path.join(RUN, 'report.md'));
