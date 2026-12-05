// 去背景测试：把 Seedream 蓝底 idle 图 → 透明 PNG（国产路径：image-matte.js 的 HSV 蓝幕抠图，纯 JS+sharp，无海外 API）
// 用法: node scripts/eval/matte-test.mjs <输入.png> <输出透明.png>
import fs from 'node:fs';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
// 蓝底图用 chroma(HSV蓝幕)最稳，跳过需要 python/onnx 的 rembg
process.env.IMAGE_MATTE_ENGINE = process.env.IMAGE_MATTE_ENGINE || 'chroma';

const inP = process.argv[2], outP = process.argv[3];
if (!inP || !outP) { console.error('用法: node matte-test.mjs <in.png> <out.png>'); process.exit(1); }

const { matteCharacterImage } = await import('../../lib/image-matte.js');
const t0 = Date.now();
const { buffer, matte } = await matteCharacterImage(fs.readFileSync(inP));
fs.writeFileSync(outP, buffer);
console.log(`✅ 去背景完成: 方法=${matte}  耗时=${((Date.now() - t0) / 1000).toFixed(1)}s  → ${outP} (${(buffer.length / 1024).toFixed(0)}KB)`);
