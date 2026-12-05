// 周边页卡片「烤图」脚本 v3（2026-07-21）
// 为什么烤图：微信真机上「WXSS 渐变蒙版 <view> 叠在原生 <image> 上」不生效（浏览器柔、真机硬边）。
// 解法：把「商品图 + 背景」直接合成成一张图，真机当普通图渲染 = 渐变必现。
//
//   ★ 次级卡烤成「PNG·内侧渐隐到【透明】」而不是渐隐到某个近白色 → 卡底 CSS = 页面背景色 #FDFBFA，
//     真机透出这层 = 商品图无缝化进【真正的页面背景色】，绝不会出现「和背景不一样的突兀近白块」。
//   ① 渐变只发生在商品旁边的背景里、绝不盖商品本体 → 商品始终清晰不稀释。
//   ② 钥匙扣原图粉色影棚底 → recolorBg 换成主题淡紫（保留商品本体·非抠图）。
//   ③ 主推卡背景仍烤成一张平 jpg（丁香渐变 + 佩戴图 + 左缘融入·真机必现渐变）。
// 换商品图=改本脚本 run() 里的配置重跑。运行：node tools/bake-shop-card.mjs
import sharp from 'sharp';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'miniprogram/assets/shop');
const PAGE_BG = [0xFD, 0xFB, 0xFA]; // 周边页背景色（shop.wxss page background）——次级卡 CSS 卡底也用它
const SCALE = 2.3; // 画布相对 @390 的倍率

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function lerpStops(stops, t) {
  if (t <= stops[0].p) return stops[0].c;
  if (t >= stops[stops.length - 1].p) return stops[stops.length - 1].c;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (t >= a.p && t <= b.p) {
      const k = (t - a.p) / (b.p - a.p);
      return [0, 1, 2].map((j) => Math.round(a.c[j] + (b.c[j] - a.c[j]) * k));
    }
  }
  return stops[stops.length - 1].c;
}

// 渐变底画布（dir 'h' 水平 | 'v' 竖直）——只给主推卡用
function gradientBase(W, H, dir, stops) {
  const buf = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = dir === 'h' ? x / (W - 1) : y / (H - 1);
    const c = lerpStops(stops, t);
    const i = (y * W + x) * 3;
    buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2];
  }
  return sharp(buf, { raw: { width: W, height: H, channels: 3 } });
}

// 纯色 RGBA 底（次级卡的「商品淡紫托底」）
function solidRGBA(W, H, color) {
  const buf = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) { buf[i * 4] = color[0]; buf[i * 4 + 1] = color[1]; buf[i * 4 + 2] = color[2]; buf[i * 4 + 3] = 255; }
  return sharp(buf, { raw: { width: W, height: H, channels: 4 } });
}

// 对 RGBA 缓冲的 alpha 通道乘一个「渐隐到透明」的斜坡：start 前全不透明，end 后全透明（smoothstep 柔化）。
// dir 'h'=向右渐隐（商品在左）| 'v'=向下渐隐（商品在上）。就地修改 buf。
function alphaRamp(buf, W, H, dir, start, end) {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const t = dir === 'h' ? x / (W - 1) : y / (H - 1);
    let a = 1 - (t - start) / (end - start);
    a = Math.max(0, Math.min(1, a));
    a = a * a * (3 - 2 * a);
    const i = (y * W + x) * 4 + 3;
    buf[i] = Math.round(buf[i] * a);
  }
}

// 商品贴片：（可选先 crop 到商品 bbox）resize 到 (tw,th)，内侧边缘小羽化融进托底色。
async function productTile(src, tw, th, fit, side, featherFrac, crop) {
  let pipe = sharp(src);
  if (crop) pipe = pipe.extract(crop);
  const { data, info } = await pipe.resize(tw, th, { fit }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let f = 1;
    if (side === 'right') { const s = 1 - featherFrac; const t = (x / (W - 1) - s) / featherFrac; if (t > 0) f = 1 - Math.min(1, t); }
    else if (side === 'left') { const t = (featherFrac - x / (W - 1)) / featherFrac; if (t > 0) f = 1 - Math.min(1, t); }
    else if (side === 'bottom') { const s = 1 - featherFrac; const t = (y / (H - 1) - s) / featherFrac; if (t > 0) f = 1 - Math.min(1, t); }
    const i = (y * W + x) * ch + 3;
    data[i] = Math.round(data[i] * f);
  }
  return { input: data, raw: { width: W, height: H, channels: ch } };
}

// 把影棚底色换成主题淡紫（保留商品本体·非抠图）：钥匙扣原图是粉色底，在淡紫主题里显突兀。
async function recolorBg(src, target) {
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  const out = Buffer.from(data);
  const tl = target[0] * 0.3 + target[1] * 0.5 + target[2] * 0.2;
  for (let i = 0; i < W * H; i++) {
    const r = data[i * ch], g = data[i * ch + 1], b = data[i * ch + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const isWhiteEdge = mn > 232, isWarmProduct = r - b > 26, isNeutralClasp = mx - mn < 14 && mx < 210 && mx > 90;
    const pinkish = (r > 150 && b > 150) && Math.abs(r - b) < 34 && g <= Math.max(r, b) + 2 && !isWarmProduct;
    if (pinkish && !isWhiteEdge && !isNeutralClasp) {
      const lum = (r * 0.3 + g * 0.5 + b * 0.2) / tl;
      out[i * ch] = Math.min(255, Math.round(target[0] * lum));
      out[i * ch + 1] = Math.min(255, Math.round(target[1] * lum));
      out[i * ch + 2] = Math.min(255, Math.round(target[2] * lum));
    }
  }
  return sharp(out, { raw: { width: W, height: H, channels: ch } }).png().toBuffer();
}

// 通用：纯色托底 + 商品贴片 → alpha 渐隐到透明 → 存 PNG。
//    平渐变必须用全 RGBA(不 palette)才无 banding。实测 ~100KB/张(主体是商品照片·平渐变本身压得很小)；比画质更重要。
//    （手办卡是「有纹理的场景图」渐变·纹理盖住台阶 → 它单独用 palette+dither 省包体·见手办块。）
async function bakeAlphaCard({ W, H, well, tile, left, top, dir, rampStart, rampEnd, out }) {
  const { data } = await solidRGBA(W, H, well).composite([{ ...tile, left, top }]).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  alphaRamp(data, W, H, dir, rampStart, rampEnd);
  await sharp(data, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 9 }).toFile(out);
}

async function run() {
  // ── 钥匙扣：横向大卡（204×146 @390）。挂饰(竖裁·换淡紫底)在左·撑满卡高·清晰；右侧淡紫托底渐隐到【透明】(化进页面背景)，文字浮右。
  {
    const W = Math.round(204 * SCALE), H = Math.round(118 * SCALE);
    const well = hex('#e8e0f2');
    const crop = { left: 123, top: 35, width: 208, height: 429 };
    const tw = Math.round(H * 208 / 429);
    const recolored = await recolorBg(path.join(ROOT, 'media/shop-source-v4/sku-custom-pet-keychain-v2.png'), hex('#e8e0f2'));
    const tile = await productTile(recolored, tw, H, 'fill', 'right', 0.12, crop);
    await bakeAlphaCard({ W, H, well, tile, left: 0, top: 0, dir: 'h', rampStart: 0.38, rampEnd: 0.62, out: path.join(OUT, 'sku-key-baked.png') });
    console.log('✓ sku-key-baked.png', W + 'x' + H);
  }

  // ── 帽子：竖向小卡（140×146 @390）。帽子铺上方·清晰；下方 periwinkle 托底渐隐到【透明】，文字浮下清爽。
  {
    const W = Math.round(140 * SCALE), H = Math.round(118 * SCALE);
    const well = hex('#d4cbee');
    const capH = Math.round(H * 0.62);
    const crop = { left: 0, top: 210, width: 1254, height: 800 };
    const tile = await productTile(path.join(ROOT, 'assets/sku-cap-mimi.png'), W, capH, 'cover', 'bottom', 0.12, crop);
    await bakeAlphaCard({ W, H, well, tile, left: 0, top: 0, dir: 'v', rampStart: 0.5, rampEnd: 0.76, out: path.join(OUT, 'sku-cap-baked.png') });
    console.log('✓ sku-cap-baked.png', W + 'x' + H);
  }

  // ── 手办：下方整行横卡（354×94 @390）。直接用 3:1 宽版场景图（手办已在图左~10-37%·右侧淡紫留白），
  //    右侧渐隐到【透明】= 化进页面背景（和钥匙扣/帽子/参考图一致·不再是硬边淡紫块）；文字浮右。不叠第二张·不裁方。
  {
    const W = Math.round(354 * SCALE), H = Math.round(72 * SCALE);
    const { data } = await sharp(path.join(ROOT, 'media/shop-source-v4/sku-figurine-mimi-wide-v1.png'))
      .resize(W, H, { fit: 'cover' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    alphaRamp(data, W, H, 'h', 0.42, 0.8); // 手办右侧的淡紫留白渐隐到透明 → 化进页面背景
    // palette 量化压包体（宽版场景=大片平滑淡紫渐变+一只手办·256 色足够·主包 2MB 限）
    await sharp(data, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 9, palette: true, quality: 92, dither: 1 }).toFile(path.join(OUT, 'sku-figurine-baked.png'));
    console.log('✓ sku-figurine-baked.png (宽版场景+渐隐)', W + 'x' + H);
  }

  // ── 主推卡背景：丁香横向渐变 + 猫咪佩戴图铺右侧 + 左缘羽化融进渐变，烤成一张平 jpg（真机必现渐变）。
  {
    const W = Math.round(354 * SCALE), H = Math.round(190 * SCALE);
    const base = gradientBase(W, H, 'h', [{ p: 0, c: hex('#FDFBFE') }, { p: 0.5, c: hex('#F5EFFA') }, { p: 1, c: hex('#ECE2F5') }]);
    const tw = Math.round(W * 0.54), th = H;
    const tile = await productTile(path.join(ROOT, 'miniprogram/assets/shop/sku-lavender-silicone-tag-worn-v1.jpg'), tw, th, 'cover', 'left', 0.34);
    await base.composite([{ ...tile, left: W - tw, top: 0 }]).jpeg({ quality: 92, mozjpeg: true }).toFile(path.join(OUT, 'sku-hero-bg-baked.jpg'));
    console.log('✓ sku-hero-bg-baked.jpg', W + 'x' + H);
  }
}

run().catch((e) => { console.error(e); process.exit(1); });
