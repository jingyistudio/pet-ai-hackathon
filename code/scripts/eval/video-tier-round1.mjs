#!/usr/bin/env node
//   同一金标准 Mimi 图 + 同一 idle prompt，i2v，按 P0→P1→参照 优先级跑。
//   读 generation-runs/video-tier-eval-2026-06-15/models.env 取 endpoint id；ARK_API_KEY 从 .env.local。
//   喂图：TOS 未配 → 金标准图转 base64 data url 直接喂 Seedance（Ark 支持，免图床）。
// 用法:
//   node scripts/eval/video-tier-round1.mjs --smoke      # 只跑 V1 验证通路
//   node scripts/eval/video-tier-round1.mjs --p0         # 只跑 P0(V1–V5,重点)
//   node scripts/eval/video-tier-round1.mjs              # 跑全部 9 格
//   ...附加 --seeds=42,7 跑双 seed（默认单 seed 42）
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const EVAL_DIR = 'generation-runs/video-tier-eval-2026-06-15';
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const seedsArg = (argv.find((a) => a.startsWith('--seeds=')) || '').split('=')[1];
const SEEDS = seedsArg ? seedsArg.split(',').map((s) => +s.trim()) : [42];

function loadEnv(p) {
  const o = {};
  if (!fs.existsSync(p)) return o;
  for (const l of fs.readFileSync(p, 'utf8').split('\n')) {
    const s = l.split('#')[0].trim(); if (!s) continue;
    const i = s.indexOf('='); if (i < 0) continue;
    o[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return o;
}
const root = loadEnv('.env.local');
const M = loadEnv(path.join(EVAL_DIR, 'models.env'));
const KEY = root.ARK_API_KEY;
const BASE = root.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
if (!KEY) { console.error('✗ 缺 ARK_API_KEY(.env.local)'); process.exit(1); }

// 9 格矩阵 [tag, 模型名, endpoint, 分辨率, 时长, 优先级]
let MATRIX = [
  ['V1', '1.0-lite-i2v', M.SEEDANCE_10_LITE_I2V, '480p', 5, 'P0'],
  ['V2', '1.0-lite-i2v', M.SEEDANCE_10_LITE_I2V, '720p', 5, 'P0'],
  ['V3', '1.0-lite-i2v', M.SEEDANCE_10_LITE_I2V, '720p', 3, 'P0'],
  ['V4', '1.0-pro-fast', M.SEEDANCE_10_PRO_FAST, '720p', 5, 'P0'],
  ['V5', '1.0-pro-fast', M.SEEDANCE_10_PRO_FAST, '480p', 5, 'P0'],
  ['V6', '1.5-pro',      M.SEEDANCE_15_PRO,      '720p', 5, 'P1'],
  ['V7', '1.0-pro',      M.SEEDANCE_10_PRO,      '720p', 5, 'P1'],
  ['V8', '2.0-fast',     M.SEEDANCE_20_FAST,     '720p', 5, '参照'],
  ['V9', '2.0',          M.SEEDANCE_20,          '720p', 5, '参照'],
  ['V10', '1.0-pro',     M.SEEDANCE_10_PRO,      '480p', 5, 'P1b'],
].filter((m) => m[2]);
const only = (argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
if (only) MATRIX = MATRIX.filter((m) => only.split(',').includes(m[0]));
else if (has('--smoke')) MATRIX = MATRIX.filter((m) => m[0] === 'V1');
else if (has('--p0')) MATRIX = MATRIX.filter((m) => m[5] === 'P0');

// idle 动作 prompt
let idle = '';
const pf = 'tools/pet-video-pipeline/prompts/video-idle-seedance-v1.md';
if (fs.existsSync(pf)) {
  const md = fs.readFileSync(pf, 'utf8');
  const mm = md.match(/```text\s*([\s\S]*?)```/);
  idle = mm ? mm[1].trim() : md.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('>')).join(' ').trim();
}
if (!idle) idle = '宠物轻轻呼吸起伏，偶尔眨眼，耳朵尾巴自然微动，温柔治愈的 idle 待机动作，镜头稳定';

// 金标准图 → 1024 jpeg(透明→白底)→ base64 data url（sips,免 npm 依赖）
function imageDataUrl() {
  const src = M.GOLDEN_IMAGE;
  if (!src || !fs.existsSync(src)) throw new Error('金标准图不存在: ' + src);
  const tmp = path.join(EVAL_DIR, '_in_golden.jpg');
  execSync(`sips -s format jpeg -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(tmp)} >/dev/null 2>&1`);
  return 'data:image/jpeg;base64,' + fs.readFileSync(tmp).toString('base64');
}

const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function createTask(model, text, imageUrl) {
  const r = await fetch(`${BASE}/contents/generations/tasks`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ model, content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: imageUrl } }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error(j?.error?.message || `HTTP ${r.status}`);
  return j.id;
}
async function poll(taskId) {
  for (let i = 0; i < 180; i++) {
    await sleep(5000);
    const r = await fetch(`${BASE}/contents/generations/tasks/${taskId}`, { headers: H });
    const j = await r.json().catch(() => ({}));
    if (j?.status === 'succeeded') return { url: j?.content?.video_url, tokens: j?.usage?.total_tokens };
    if (j?.status === 'failed') throw new Error(j?.error?.message || 'failed');
    process.stdout.write('.');
  }
  throw new Error('poll timeout(>15min)');
}

async function main() {
  fs.mkdirSync(EVAL_DIR, { recursive: true });
  console.log(`视频分档评估 · ${MATRIX.length} 格 × ${SEEDS.length} seed · seeds=[${SEEDS}]`);
  const imageUrl = imageDataUrl();
  console.log(`输入图: ${M.GOLDEN_IMAGE}（base64）\n动作: ${idle.slice(0, 44)}…\n`);

  const results = [];
  for (const [tag, label, model, res, dur, prio] of MATRIX) {
    for (const seed of SEEDS) {
      const text = `${idle} --resolution ${res} --duration ${dur} --ratio adaptive --seed ${seed}`;
      const t0 = Date.now();
      process.stdout.write(`▶ [${prio}] ${tag} ${label} ${res}/${dur}s seed=${seed} … `);
      try {
        const id = await createTask(model, text, imageUrl);
        const { url, tokens } = await poll(id);
        const s = Math.round((Date.now() - t0) / 1000);
        const out = path.join(EVAL_DIR, `${tag}_${label}_${res}_${dur}s_seed${seed}.mp4`);
        let bytes = 0;
        if (url) { const buf = Buffer.from(await (await fetch(url)).arrayBuffer()); fs.writeFileSync(out, buf); bytes = buf.length; }
        console.log(` ✓ ${s}s, ${tokens ?? '?'} tok, ${(bytes / 1e6).toFixed(2)}MB`);
        results.push({ tag, label, res, dur, seed, prio, ok: true, tokens, s, bytes, file: path.basename(out), model });
      } catch (e) {
        console.log(` ✗ ${e.message}`);
        results.push({ tag, label, res, dur, seed, prio, ok: false, err: e.message, model });
      }
      writeNotes(results, idle); // 边跑边落盘,中断也不丢
    }
  }
  console.log(`\n完成。样片 + result-notes.md 在 ${EVAL_DIR}/`);
}

function writeNotes(results, idleText) {
  fs.writeFileSync(path.join(EVAL_DIR, 'prompts.md'),
    `# 输入参数\n\n- 形象图: \`${M.GOLDEN_IMAGE}\`（base64 喂入,sips转1024 jpeg）\n- 动作 prompt: ${idleText}\n- 各格 endpoint:\n${[...new Set(results.map((r) => `  - ${r.label}: \`${r.model}\``))].join('\n')}\n- 参照视频: \`${M.GOLDEN_REF_VIDEO || ''}\`\n`);
  const ok = results.filter((r) => r.ok);
  const totalTok = ok.reduce((a, r) => a + (r.tokens || 0), 0);
  const rows = results.map((r) =>
    `| ${r.tag} | ${r.label} ${r.res} ${r.dur}s${r.seed !== 42 ? ' s' + r.seed : ''} | ${r.ok ? (r.tokens ?? '?') + ' tok / ' + r.s + 's' : '✗ ' + r.err} | | | | | |`).join('\n');
  fs.writeFileSync(path.join(EVAL_DIR, 'result-notes.md'),
    `# 视频分档评估 result-notes（${new Date().toISOString().slice(0, 10)}）

输入: \`${M.GOLDEN_IMAGE}\` + idle prompt（全格同输入,只变 模型/分辨率/时长）。
并排参照金标准: \`${M.GOLDEN_REF_VIDEO || '参考/golden/videos/01-idle…'}\`

## 成本/额度日志（走「协作奖励」5M/日免费采集额度,测试 ≈ ¥0；上线付费价见文档 §1）

- 成功 ${ok.length} 条,合计 **${totalTok.toLocaleString()} tokens**（免费额度内）
${ok.map((r) => `- ${r.tag} ${r.label} ${r.res}/${r.dur}s seed${r.seed}: ${r.tokens ?? '?'} tok, ${r.s}s → ${r.file}`).join('\n') || '（暂无成功项）'}

## 对比表（客观项已填；主观分 1–5 留空待 项目负责人 真机）

| V# | 模型/规格 | 消耗token/耗时 | 毛发柔软 | 身份保真 | 动作自然 | 整体萌度 | 够免费档? |
|---|---|---|---|---|---|---|---|
${rows}
`);
}

main().catch((e) => { console.error('✗', e.message); process.exit(1); });
