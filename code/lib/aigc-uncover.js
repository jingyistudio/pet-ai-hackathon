// lib/aigc-uncover.js · 一次性清理：反解掉早期烧进宠物图右下角的「AI生成」黑块。
//
// 背景（bug 根因）：老图上的黑块本该写「AI生成」四字，但云托管容器(node:20-bookworm-slim)没装中文字体，
//   sharp/librsvg 渲染 SVG <text> 时无字体可用 → 静默不画字(不报错) → 只剩 <rect fill=rgba(0,0,0,0.45)> 黑框。
//   见 lib/aigc-label.js（已停用于宠物图）。
//
// 为什么可逆：黑块是 rgba(0,0,0,0.45) 半透明纯色，没有印死的白字。底下画面只是被“压暗”到 55%(=1-0.45)，并未被覆盖销毁：
//   直合成(straight alpha)下  out_a = A + base_a*(1-A)，  out_rgb = base_rgb*base_a*(1-A)/out_a
//   反解：base_a = (out_a - A)/(1-A)；  base_rgb = out_rgb * out_a / (out_a - A)。
//   · 原本不透明的像素(宠物身体)：精确复原亮度。
//   · 原本透明的角落：out_a≈A → 判为透明、清回 alpha=0。
//   仅圆角/resize 抗锯齿留下的极薄边可能有一丝残留（可用 pad 略微扩边覆盖）。
//
// 只改右下角这一小块（固定比例），其余像素零改动。输入/输出均为图片 Buffer（输出 PNG，保透明）。
import sharp from 'sharp';

const A = 0.45;          // 当年黑块的透明度（lib/aigc-label.js: rgba(0,0,0,0.45)）
const KEEP = 1 - A;      // 0.55

// 与 lib/aigc-label.js 完全同款几何。按“图宽”等比算；因 burn 后是整幅等比 resize，比例不变，故用最终图宽重算即命中。
function labelBox(w) {
  const fs = Math.max(18, Math.round(w * 0.032));
  const margin = Math.round(fs * 0.6);
  const boxW = Math.round(fs * 4.2);
  const boxH = Math.round(fs * 1.7);
  return { x: w - boxW - margin, y: null, boxW, boxH, margin };
}

// 判断右下角是否带黑块。黑块=rgba(0,0,0,0.45)半透明纯黑，铺在多为透明的角落 → 那片像素变成“半透明纯黑”签名：
//   alpha≈0.45*255≈115、rgb≈0。干净图那块要么全透明(alpha=0)、要么是宠物(高alpha彩色)，都不匹配此签名。
//   盒内出现成片“半透明纯黑”→ 判定带块。（宠物恰好填满整盒的极端情形此法测不到，批量时再用生成时间戳兜底。）
export async function looksLabeled(buffer) {
  try {
    const img = sharp(buffer).ensureAlpha();
    const meta = await img.metadata();
    const w = meta.width, h = meta.height;
    if (!w || !h) return false;
    const { boxW, boxH, margin } = labelBox(w);
    const bx = w - boxW - margin, by = h - boxH - margin;
    const { data, info } = await img
      .extract({ left: Math.max(0, bx), top: Math.max(0, by), width: Math.min(boxW, w - bx), height: Math.min(boxH, h - by) })
      .raw().toBuffer({ resolveWithObject: true });
    const ch = info.channels;
    let hit = 0, total = 0;
    for (let i = 0; i < data.length; i += ch) {
      total++;
      const a = ch === 4 ? data[i + 3] : 255;
      const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
      if (a >= 90 && a <= 140 && lum < 30) hit++;   // 半透明纯黑签名
    }
    return total > 0 && hit / total > 0.45;         // 盒内 45%+ 是半透明纯黑 → 带块
  } catch (e) { return false; }
}

// 反解黑块。opts.pad：向外多覆盖几像素以吃掉 resize/圆角软边（默认 2）。
export async function uncoverAigcBox(buffer, opts = {}) {
  const pad = opts.pad == null ? 2 : opts.pad;
  const img = sharp(buffer).ensureAlpha();
  const meta = await img.metadata();
  const w = meta.width, h = meta.height;
  if (!w || !h) throw new Error('uncoverAigcBox: 无法读取图片尺寸');
  const { boxW, boxH, margin } = labelBox(w);
  const bx = w - boxW - margin, by = h - boxH - margin;
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels; // 4（已 ensureAlpha）
  const x0 = Math.max(0, bx - pad), y0 = Math.max(0, by - pad);
  const x1 = Math.min(w, bx + boxW + pad), y1 = Math.min(h, by + boxH + pad);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const i = (yy * w + xx) * ch;
      const oa = data[i + 3] / 255;
      let ba = (oa - A) / KEEP;              // 复原后的底 alpha
      if (ba <= 0.02) { data[i + 3] = 0; continue; }   // 原本透明 → 清回透明
      if (ba > 1) ba = 1;
      const k = oa / (oa - A);               // rgb 复原系数（不透明底=1/0.55）
      data[i]     = Math.min(255, Math.round(data[i]     * k));
      data[i + 1] = Math.min(255, Math.round(data[i + 1] * k));
      data[i + 2] = Math.min(255, Math.round(data[i + 2] * k));
      data[i + 3] = Math.round(ba * 255);
    }
  }
  const reversed = await sharp(data, { raw: { width: w, height: h, channels: ch } }).png({ compressionLevel: 9 }).toBuffer();
  // 反解半透明黑框后，再擦掉容器渲染出来的【白色圆角边 + □□ 乱码(缺字体的 tofu)】——这些是不透明白像素、盖在原本透明的角上，
  //   反解救不回来，只能擦除（底下本就是透明空角）。见 clearResidue。
  return clearResidue(reversed, { pad });
}

// 擦掉「AI生成」标残留的白框/乱码残影（用于清理第一版只做了反解、还留着白框+tofu 的图）。
// 只在右下角盒子区动手：擦掉 ① 半透明软边(alpha<250) ② 不透明但近白的框/乱码(min 通道>205)；
//   彩色/深色宠物毛(不透明且 min 通道≤205)一律保留。经 7 张真实老图逐张目视验证：白框/乱码全清、宠物零损。
export async function clearResidue(buffer, opts = {}) {
  const pad = opts.pad == null ? 4 : opts.pad;
  const img = sharp(buffer).ensureAlpha();
  const meta = await img.metadata();
  const w = meta.width, h = meta.height;
  if (!w || !h) throw new Error('clearResidue: 无法读取图片尺寸');
  const { boxW, boxH, margin } = labelBox(w);
  const bx = w - boxW - margin, by = h - boxH - margin;
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const x0 = Math.max(0, bx - pad), y0 = Math.max(0, by - pad);
  const x1 = Math.min(w, bx + boxW + pad), y1 = Math.min(h, by + boxH + pad);
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const i = (yy * w + xx) * ch;
      const a = data[i + 3];
      if (a === 0) continue;
      const mn = Math.min(data[i], data[i + 1], data[i + 2]);
      if (a < 250 || mn > 205) data[i + 3] = 0; // 残影(软边/近白) → 清透明；不透明的彩色/深色宠物像素保留
    }
  }
  return sharp(data, { raw: { width: w, height: h, channels: ch } }).png({ compressionLevel: 9 }).toBuffer();
}

export default { uncoverAigcBox, looksLabeled, clearResidue };
