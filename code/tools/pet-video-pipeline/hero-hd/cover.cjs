// 首页高清版 · 第三步：无损首帧 → 包里的封面 PNG8（300×455、256 色、带抖动）
// 用法：node cover.cjs <pet-X-hd-first.png> <miniprogram/assets/pet-X-hd-cover.png>
//   🔴 只能用 sharp（内置 libimagequant，和 pngquant 同一个库）。PIL 的 quantize 对带透明的图不做抖动
//      （FLOYDSTEINBERG 参数被忽略）→ 一块块色斑，就是旧封面那种「像素感」。
//   🔴 别为省体积降到 128 色：libimagequant 会顺手把颜色压灰、抖动噪点满脸都是（2026-10-11 试过）。
//   尺寸：每 CSS 像素 1.25 个 ≈ 45KB 一张。1.5 倍 ≈ 60KB 更清楚，但主包放不下（见 home.js 抬头）。
//   sharp 在主目录 node_modules 里；worktree 里跑：NODE_PATH=<主目录>/node_modules node cover.cjs …
const sharp = require('sharp');
const [src, dst, width = '300'] = process.argv.slice(2);
sharp(src).resize({ width: Number(width), kernel: 'lanczos3' })
  .png({ palette: true, quality: 80, colors: 256, dither: 1.0, effort: 10, compressionLevel: 9 })
  .toFile(dst)
  .then((i) => console.log(dst, Math.round(i.size / 1024) + 'KB', i.width + 'x' + i.height));
