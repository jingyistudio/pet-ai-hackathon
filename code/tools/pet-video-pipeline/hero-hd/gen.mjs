#!/usr/bin/env node
// 首页高清版 · 第一步：重出一段待机（只出片 + 抠蓝 + 去边；裁切/对齐/压缩在 post.py）。
// 用法：node gen.mjs --pet cat --image <透明形象图.png> --prompt video-idle-mimi-v1 --out <目录> [--seed 42] [--res 720p] [--ledger <账本.jsonl>] [--cap 10]
//   和 gen-fullchain.mjs 的区别：不缩到 600 方图（那一步把清楚度丢了），输入裁成 3:4 竖幅让宠物占满画面高度，
//   720p 出来是 834×1112，宠物约 970px 高（旧的 600 方图里只有 ~430）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PIPE = path.resolve(here, '..');
const repoRoot = path.resolve(here, '../../..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const loadEnv = (p) => { const o = {}; if (!fs.existsSync(p)) return o; for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const s = l.split('#')[0].trim(); const i = s.indexOf('='); if (i > 0) o[s.slice(0, i).trim()] = s.slice(i + 1).trim().replace(/^['"]|['"]$/g, ''); } return o; };
const KEY = loadEnv(arg('env', path.join(repoRoot, '.env.local'))).ARK_API_KEY || process.env.ARK_API_KEY;
if (!KEY) throw new Error('缺 ARK_API_KEY（.env.local 或环境变量；worktree 里没有 .env.local 就用 --env 指到主目录那份）');
const BASE = 'https://ark.cn-beijing.volces.com/api/v3';
const MODEL = 'doubao-seedance-2-0-mini-260615';
const PRICE_PER_M = 9.2;
const IMG = arg('image'), PROMPT = arg('prompt', 'video-idle-seedance-v1'), OUT = arg('out');
const SEED = arg('seed', '42'), RES = arg('res', '720p'), CAP = Number(arg('cap', '10'));
const LEDGER = arg('ledger', path.join(path.dirname(OUT), 'ledger.jsonl'));
if (!IMG || !OUT) throw new Error('需 --image 和 --out');
const spent = () => !fs.existsSync(LEDGER) ? 0 : fs.readFileSync(LEDGER, 'utf8').trim().split('\n').filter(Boolean).reduce((s, l) => s + (JSON.parse(l).yuan || 0), 0);
if (spent() + 1.2 > CAP) { console.error(`会超封顶 ¥${CAP}：已花 ¥${spent().toFixed(2)}`); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const py = (a) => execFileSync('python3', a, { stdio: 'inherit' });

py([path.join(here, 'prep.py'), IMG, path.join(OUT, '_in_blue.jpg')]);
const md = fs.readFileSync(path.join(PIPE, 'prompts', PROMPT + '.md'), 'utf8');
const text = md.match(/```text\s*([\s\S]*?)```/)[1].trim() + ` --resolution ${RES} --duration 5 --ratio adaptive --seed ${SEED}`;
const img = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(OUT, '_in_blue.jpg')).toString('base64');
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const t0 = Date.now();
// generate_audio:false 只认顶层字段（写进口令末尾会静默失效、多付一倍钱），见 gen-fullchain.mjs 同处
const r = await fetch(`${BASE}/contents/generations/tasks`, { method: 'POST', headers: H, signal: AbortSignal.timeout(30000),
  body: JSON.stringify({ model: MODEL, generate_audio: false, content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: img } }] }) });
const cj = await r.json().catch(() => ({}));
if (!cj.id) throw new Error('建任务失败 ' + r.status + ' ' + JSON.stringify(cj).slice(0, 300));
let pj;
for (let i = 0; i < 160; i++) {
  await new Promise((s) => setTimeout(s, 5000));
  try { pj = await (await fetch(`${BASE}/contents/generations/tasks/${cj.id}`, { headers: H, signal: AbortSignal.timeout(30000) })).json(); } catch (e) { continue; }
  if (pj.status === 'succeeded' || pj.status === 'failed') break;
}
const tokens = pj?.usage?.total_tokens || 0;
const rec = { at: new Date().toISOString(), pet: arg('pet', ''), seed: SEED, res: RES, model: MODEL, task: cj.id, status: pj?.status, tokens,
  yuan: +(tokens / 1e6 * PRICE_PER_M).toFixed(4), ms: Date.now() - t0, prompt: PROMPT, err: pj?.error?.message || '' };
fs.appendFileSync(LEDGER, JSON.stringify(rec) + '\n');
console.log(JSON.stringify(rec));
if (pj?.status !== 'succeeded') process.exit(1);
fs.writeFileSync(path.join(OUT, '_blue.mp4'), Buffer.from(await (await fetch(pj.content.video_url, { signal: AbortSignal.timeout(120000) })).arrayBuffer()));
py([path.join(PIPE, 'pipeline/key-chroma.py'), path.join(OUT, '_blue.mp4'), path.join(OUT, '_keyed.mov'), '--keep-corner']);
py([path.join(PIPE, 'pipeline/defringe-alpha-video.py'), path.join(OUT, '_keyed.mov'), path.join(OUT, '_defr'), '24', '2']);
console.log('done', OUT, '累计 ¥' + spent().toFixed(2));
