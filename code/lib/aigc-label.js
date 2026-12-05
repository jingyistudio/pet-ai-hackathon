// lib/aigc-label.js · 在 AI 生成图右下角烧入「AI生成」显式角标（AIGC 合规，M0 §1.5-1）。
// 与火山隐式水印(provider.js watermark:true)叠加：隐式水印是底线，本显式角标是 显著标识。
// 输入/输出均为图片 Buffer。注意：SVG 文字渲染依赖部署环境字体(librsvg/fontconfig)；
// 调用方应 try/catch，渲染失败时回退到"仅隐式水印"的原图（不阻塞落库），并记录告警。
import sharp from 'sharp';

export async function burnAigcLabel(buffer) {
  const img = sharp(buffer);
  const meta = await img.metadata();
  const w = meta.width || 1024;
  const h = meta.height || 1024;
  const fs = Math.max(18, Math.round(w * 0.032));
  const margin = Math.round(fs * 0.6);
  const boxW = Math.round(fs * 4.2);
  const boxH = Math.round(fs * 1.7);
  const x = w - boxW - margin;
  const y = h - boxH - margin;
  const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="${Math.round(boxH * 0.32)}" fill="rgba(0,0,0,0.45)"/>
    <text x="${x + boxW / 2}" y="${y + boxH / 2}" font-family="-apple-system,'PingFang SC','Microsoft YaHei',sans-serif" font-size="${fs}" font-weight="700" fill="#ffffff" text-anchor="middle" dominant-baseline="central">AI生成</text>
  </svg>`;
  return img.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).png().toBuffer();
}

export default { burnAigcLabel };
