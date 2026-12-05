#!/usr/bin/env node
// 宠物形象图 + 产品参考底图 → 商品效果图。
//
// 🔑 与线上【完全同一条链路】：口令直接读 lib/prompts.js loadMockupPrompt(sku)，产品底图直接读
//    lib/genai/product-refs/<sku>.jpg，模型 / size / 双图顺序都照抄 lib/genai/provider.js。
//    ⚠️ 2026-08-08 前这里手抄过一份口令副本 → 调线上口令时试片不会跟着变，试片通过 ≠ 线上一样。
//    以后改口令只改 lib/prompts/product-mockup-v1.md 一处，这个脚本自动跟上。
//
// 用法: node tools/pet-image-studio/gen-product-mockup-test.mjs [sku...]   例: … keychain baseball_cap
//      不带参数默认跑 keychain。每个 sku × 3 只测试宠物(猫/约克夏/柯基)，验证跨品种是否稳定。
// 💰 一次调用 = 一次真实付费出图，别无脑全跑。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadMockupPrompt } from '../../lib/prompts.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const loadEnv = (p) => { const o = {}; if (!fs.existsSync(p)) return o; for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const s = l.split('#')[0].trim(); if (!s) continue; const i = s.indexOf('='); if (i < 0) continue; o[s.slice(0, i).trim()] = s.slice(i + 1).trim(); } return o; };
const env = loadEnv(path.join(repoRoot, '.env.local'));
const KEY = env.ARK_API_KEY, BASE = env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3';
const MODEL = env.ARK_MODEL_SEEDREAM_45 || 'doubao-seedream-4-5-251128';
if (!KEY) throw new Error('缺 ARK_API_KEY');
const FF = execSync('python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"').toString().trim();
const OUT = path.join(here, '_mockup_test');
fs.mkdirSync(OUT, { recursive: true });

// 宠物形象图：缩到 ≤1024 再转 base64（原图太大会拖慢/超时）
const petDataUrl = (src) => {
  if (!fs.existsSync(src)) throw new Error('测试宠物图不存在: ' + src);
  const tmp = path.join(OUT, '_in_' + path.basename(src).replace(/[^\w.]/g, '_') + '.png');
  execSync(`"${FF}" -y -i ${JSON.stringify(src)} -vf "scale='min(1024,iw)':-1" ${JSON.stringify(tmp)}`, { stdio: 'ignore' });
  return 'data:image/png;base64,' + fs.readFileSync(tmp).toString('base64');
};
// 产品参考底图：原样读线上那张 jpg（和 api/genai/image.js productRefDataUrl 逐字节一致，不经 ffmpeg）
const productDataUrl = (sku) => {
  const f = path.join(repoRoot, 'lib/genai/product-refs', sku + '.jpg');
  if (!fs.existsSync(f)) throw new Error(`没有 ${sku} 的产品底图：${f}（新增 SKU 要先把底图放进 lib/genai/product-refs/）`);
  return 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64');
};

const PETS = {
  cat: path.join(repoRoot, '参考/golden/images/02-mimi角色金标准·透明精细毛绒.png'),
  dog: path.join(repoRoot, 'generation-runs/2026-06-17T05-39-37-374Z-G1yorkie-seedream-image/output/G1yorkie-character_front.png'),
  corgi: path.join(repoRoot, 'generation-runs/2026-06-16T16-50-26-845Z-A2corgi-seedream-image/output/A2corgi-character_front.png'),
};
const SKUS = process.argv.slice(2).filter(Boolean);
// 只重跑某一只（省钱：调完口令通常只需要验证最难的那只）：PET=dog node …/gen-product-mockup-test.mjs keychain
const ONLY = (process.env.PET || '').split(',').map((s) => s.trim()).filter(Boolean);
const COMBOS = [];
for (const sku of (SKUS.length ? SKUS : ['keychain'])) for (const pet of Object.keys(PETS)) if (!ONLY.length || ONLY.includes(pet)) COMBOS.push([pet, sku]);

const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const gen = async (petKey, sku) => {
  const label = `${petKey}-${sku}`;
  const t0 = Date.now();
  const prompt = await loadMockupPrompt(sku);      // ← 线上同一份口令
  const petUrl = petDataUrl(PETS[petKey]);
  const prodUrl = productDataUrl(sku);
  const r = await fetch(`${BASE}/images/generations`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ model: MODEL, prompt, image: [petUrl, prodUrl], size: '2048x2048', response_format: 'url', watermark: false }),
  });
  const j = await r.json();
  const url = j?.data?.[0]?.url;
  if (!url) { console.error(`[${label}] 失败: ${j?.error?.message || r.status}`); return null; }
  const out = path.join(OUT, label + '.png');
  fs.writeFileSync(out, Buffer.from(await (await fetch(url)).arrayBuffer()));
  console.error(`[${label}] ✓ ${((Date.now() - t0) / 1000).toFixed(1)}s ${j?.usage?.total_tokens || '?'}tok → ${out}`);
  return out;
};

const outs = (await Promise.all(COMBOS.map(([p, s]) => gen(p, s).catch((e) => { console.error(`[${p}-${s}] err ${e.message}`); return null; })))).filter(Boolean);
console.log(JSON.stringify({ out: OUT, files: outs }));
