/**
 * Turn generated character PNG/JPEG into RGBA with transparent background.
 * Primary: AI shape matte (rembg/BiRefNet via lib/image-rembg.js).
 * Secondary: HSV hue-based edge flood-fill (robust to AI gradient/shadow variations).
 */

import sharp from 'sharp';
import { rembgCharacterImage, refineAlphaEdges } from './image-rembg.js';

// #0047BB blue — image-v3 chroma plate (matches video pipeline; green eyes safe vs green screen)
const CHROMA_BLUE = { r: 0, g: 71, b: 187 };
// #FF00FF magenta — legacy fallback detection only
const CHROMA_MAGENTA = { r: 255, g: 0, b: 255 };

function colorDist(r, g, b, key) {
  const dr = r - key.r;
  const dg = g - key.g;
  const db = b - key.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Convert RGB [0-255] to HSV {h: 0-360, s: 0-1, v: 0-1}. */
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-6) {
    if (max === r) h = (((g - b) / delta) % 6 + 6) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
  }
  return { h, s: max < 1e-6 ? 0 : delta / max, v: max };
}

/** Angular distance between two hues in [0, 180]. */
function hueDist(h1, h2) {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

function sampleCornerBg(data, width, height, channels) {
  const samples = [];
  const pts = [
    [2, 2],
    [width - 3, 2],
    [2, height - 3],
    [width - 3, height - 3],
    [Math.floor(width / 2), 2],
    [Math.floor(width / 2), height - 3],
    [2, Math.floor(height / 2)],
    [width - 3, Math.floor(height / 2)],
  ];
  for (const [x, y] of pts) {
    const i = (y * width + x) * channels;
    samples.push([data[i], data[i + 1], data[i + 2]]);
  }
  const r = Math.round(samples.reduce((s, p) => s + p[0], 0) / samples.length);
  const g = Math.round(samples.reduce((s, p) => s + p[1], 0) / samples.length);
  const b = Math.round(samples.reduce((s, p) => s + p[2], 0) / samples.length);
  return { r, g, b };
}

export function edgeTransparencyRatio(data, width, height, channels) {
  let transparent = 0;
  let total = 0;
  const step = Math.max(1, Math.floor(Math.min(width, height) / 24));
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const onEdge = x < step || y < step || x >= width - step || y >= height - step;
      if (!onEdge) continue;
      const a = data[(y * width + x) * channels + 3];
      total += 1;
      if (a < 16) transparent += 1;
    }
  }
  return total ? transparent / total : 0;
}

/**
 * HSV hue-based flood fill from image edges.
 * Much more robust than RGB distance — handles AI gradient/shadow variations
 * because a lighter or darker shade of the same chromakey hue is still detected.
 *
 * @param {object} bgHsv   - {h, s, v} of sampled background color
 * @param {number} hueRange  - hue tolerance in degrees (e.g. 38)
 * @param {number} minSat    - minimum saturation to qualify as background (avoid white/gray)
 */
function floodFillHsv(data, width, height, channels, bgHsv, hueRange, minSat) {
  const visited = new Uint8Array(width * height);
  const qx = new Int32Array(width * height);
  const qy = new Int32Array(width * height);
  let qHead = 0;
  let qTail = 0;

  function inBg(i) {
    const { h, s } = rgbToHsv(data[i], data[i + 1], data[i + 2]);
    return s >= minSat && hueDist(h, bgHsv.h) < hueRange;
  }

  function tryPush(x, y) {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const pi = y * width + x;
    if (visited[pi]) return;
    if (!inBg(pi * channels)) return;
    visited[pi] = 1;
    qx[qTail] = x;
    qy[qTail] = y;
    qTail++;
  }

  for (let x = 0; x < width; x++) {
    tryPush(x, 0);
    tryPush(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    tryPush(0, y);
    tryPush(width - 1, y);
  }

  while (qHead < qTail) {
    const x = qx[qHead];
    const y = qy[qHead];
    qHead++;
    data[(y * width + x) * channels + 3] = 0;
    tryPush(x - 1, y);
    tryPush(x + 1, y);
    tryPush(x, y - 1);
    tryPush(x, y + 1);
  }
}

/**
 * Feather chroma-key boundary pixels that sit adjacent to removed (alpha=0) areas.
 * Uses HSV hue distance so it handles AI gradient backgrounds at the subject edge.
 */
function featherBgEdge(data, width, height, channels, bgHsv, hueRange, blend) {
  const alphaIdx = channels - 1;
  const copy = Buffer.from(data);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const pi = y * width + x;
      const i = pi * channels;
      if (copy[i + alphaIdx] < 16) continue;
      let minNeighborA = 255;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const ni = ((y + dy) * width + (x + dx)) * channels + alphaIdx;
          if (copy[ni] < minNeighborA) minNeighborA = copy[ni];
        }
      }
      if (minNeighborA > 16) continue;
      const { h, s } = rgbToHsv(copy[i], copy[i + 1], copy[i + 2]);
      if (s < 0.05) continue; // pure white/gray pixels — keep opaque
      const hd = hueDist(h, bgHsv.h);
      if (hd < hueRange + blend) {
        const alpha = Math.round(255 * (hd - hueRange) / Math.max(1, blend));
        data[i + alphaIdx] = Math.min(data[i + alphaIdx], Math.max(minNeighborA, alpha));
      }
    }
  }
}

/**
 * Resolve the detected corner color to an HSV descriptor plus a label tag.
 * Returns `chromaKey: true` for saturated pipeline colors (magenta, blue)
 * vs. natural/neutral backgrounds (beige, gray) where `chromaKey: false`.
 */
function detectBgHsv(corner) {
  const blueDist = colorDist(corner.r, corner.g, corner.b, CHROMA_BLUE);
  const magentaDist = colorDist(corner.r, corner.g, corner.b, CHROMA_MAGENTA);

  if (blueDist < 60) {
    return { hsv: rgbToHsv(CHROMA_BLUE.r, CHROMA_BLUE.g, CHROMA_BLUE.b), tag: 'flood_chroma_blue', chromaKey: true };
  }
  if (magentaDist < 60) {
    return { hsv: rgbToHsv(CHROMA_MAGENTA.r, CHROMA_MAGENTA.g, CHROMA_MAGENTA.b), tag: 'flood_chroma_magenta', chromaKey: true };
  }
  return { hsv: rgbToHsv(corner.r, corner.g, corner.b), tag: 'flood_corner_hsv', chromaKey: false };
}

/**
 * @param {Buffer} input
 * @returns {Promise<{ buffer: Buffer, matte: string }>}
 */
export async function matteCharacterImage(input) {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  if (edgeTransparencyRatio(data, width, height, channels) > 0.55) {
    const buffer = await sharp(data, { raw: { width, height, channels } }).png().toBuffer();
    return { buffer, matte: 'already_transparent' };
  }

  const engine = (process.env.IMAGE_MATTE_ENGINE || 'auto').toLowerCase();
  if (engine !== 'chroma') {
    try {
      const rembg = await rembgCharacterImage(input);
      if (rembg?.buffer) {
        const rembgCheck = await sharp(rembg.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const edgeRatio = edgeTransparencyRatio(
          rembgCheck.data, rembgCheck.info.width, rembgCheck.info.height, rembgCheck.info.channels,
        );
        if (edgeRatio >= 0.35) {
          return { buffer: rembg.buffer, matte: rembg.matte || 'rembg' };
        }
        console.warn('rembg matte incomplete (edge transparency', edgeRatio.toFixed(2), '), chroma cleanup');
        const chroma = await chromaMatteBuffer(input);
        // ⚠️ 这里多带一个 alt = 【纯 AI 抠图结果】(未经色键清理)。
        //   为什么：下游 persist.js / rematte.js 只接受 AI 结果，看到 tag 里有 chroma 就整个拒绝、
        //   降级成【白底原图】——于是「AI 其实抠出来了，只是边缘透明度没到 35%」这一类，
        //   用户拿到的是一块白方块。而一张边缘不够干净的 AI 抠图，远好过一块白方块。
        //   （0.35 只是个启发式阈值：宠物在照片里占满画幅时，边缘本来就没多少透明区，会被误判。）
        //   下游拒绝主结果时改用 alt，只有连 alt 都没有才落白底。
        return {
          buffer: chroma.buffer,
          matte: `${rembg.matte || 'rembg'}+chroma_cleanup:${chroma.tag}`,
          alt: rembg.buffer,
          altMatte: rembg.matte || 'rembg',
        };
      }
    } catch (e) {
      if (engine === 'python' || engine === 'rembg' || engine === 'removebg' || engine === 'birefnet' || engine === 'fal') throw e;
      console.warn('rembg matte failed, falling back to HSV chroma:', e.message);
    }
  }

  const chroma = await chromaMatteBuffer(input);
  return { buffer: chroma.buffer, matte: chroma.tag };
}

async function chromaMatteBuffer(input) {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const corner = sampleCornerBg(data, width, height, channels);
  const { hsv: bgHsv, tag, chromaKey } = detectBgHsv(corner);
  let matteTag = tag;

  const hueRange = Number(process.env.IMAGE_MATTE_HUE_RANGE || (chromaKey ? 42 : 34));
  const minSat = Number(process.env.IMAGE_MATTE_MIN_SAT || (chromaKey ? 0.16 : 0.04));
  const blend = Number(process.env.IMAGE_MATTE_BLEND || 14);

  floodFillHsv(data, width, height, channels, bgHsv, hueRange, minSat);
  featherBgEdge(data, width, height, channels, bgHsv, hueRange, blend);

  let buffer = await sharp(data, { raw: { width, height, channels } }).png().toBuffer();
  buffer = await refineAlphaEdges(buffer);

  const { data: outData, info: outInfo } = await sharp(buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (edgeTransparencyRatio(outData, outInfo.width, outInfo.height, outInfo.channels) < 0.35) {
    const retryRaw = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const rd = Buffer.from(retryRaw.data);
    floodFillHsv(rd, width, height, channels, bgHsv, hueRange + 24, Math.max(0.02, minSat - 0.08));
    featherBgEdge(rd, width, height, channels, bgHsv, hueRange + 24, blend + 10);
    buffer = await sharp(rd, { raw: { width, height, channels } }).png().toBuffer();
    buffer = await refineAlphaEdges(buffer);
    matteTag = `${tag}_retry`;
    return { buffer, tag: matteTag };
  }

  return { buffer, tag: matteTag };
}

/** Trim empty margins and fit subject into a tight 1:1 square (mobile card friendly). */
export async function tightSquareCharacter(input) {
  const meta = await sharp(input).metadata();
  const w = meta.width || 1;
  const h = meta.height || 1;
  const side = Math.round(Math.max(w, h) * 1.1);
  return sharp(input)
    .ensureAlpha()
    .trim({ threshold: 10 })
    .resize(side, side, {
      fit: 'contain',
      position: 'centre',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
}

/** True when image still has an opaque studio/chroma plate (needs matte pass). */
export async function imageBufferNeedsMatte(buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  if (edgeTransparencyRatio(data, width, height, channels) > 0.45) return false;

  let transparent = 0;
  const total = width * height;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = data[(y * width + x) * channels + 3];
      if (a < 16) transparent += 1;
    }
  }
  if (transparent / total > 0.12) return false;

  const corner = sampleCornerBg(data, width, height, channels);
  const { h, s } = rgbToHsv(corner.r, corner.g, corner.b);
  const blueDist = colorDist(corner.r, corner.g, corner.b, CHROMA_BLUE);
  const magentaDist = colorDist(corner.r, corner.g, corner.b, CHROMA_MAGENTA);
  const beigeDist = colorDist(corner.r, corner.g, corner.b, { r: 245, g: 235, b: 220 });
  if (blueDist < 90 || magentaDist < 120 || beigeDist < 42) return true;
  // AI blue or purple gradient plates (not caught by corner RGB distance alone).
  if (s > 0.15 && (hueDist(h, 220) < 50 || hueDist(h, 300) < 55)) return true;
  // Mostly opaque custom avatar — still on a plate.
  return transparent / total < 0.03;
}

export async function matteDataUrl(dataUrl) {
  const match = dataUrl.match(/^data:[^;]+;base64,(.+)$/);
  if (!match) return { dataUrl, matte: 'skip' };
  const input = Buffer.from(match[2], 'base64');
  const { buffer, matte } = await matteCharacterImage(input);
  const squared = await tightSquareCharacter(buffer);
  return {
    dataUrl: `data:image/png;base64,${squared.toString('base64')}`,
    matte: `${matte}+square`,
  };
}
