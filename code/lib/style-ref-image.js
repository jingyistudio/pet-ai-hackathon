import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STYLE_REF_PATH = join(__dirname, '..', 'assets', 'style_ref.png');
const STYLE_BOARD_SIZE = 1024;

let cachedDataUrl = null;
let loadPromise = null;

function styleRefDisabled() {
  return process.env.IMAGE_STYLE_REF_DISABLE === 'true' || process.env.IMAGE_STYLE_REF_DISABLE === '1';
}

/**
 * Fit the full six-pet style_ref panorama into a square board.
 * Preserves all six reference characters; prompt forbids copying layout/aspect.
 */
export async function buildSquareStyleReference() {
  if (!existsSync(STYLE_REF_PATH)) {
    console.warn('style_ref.png missing:', STYLE_REF_PATH);
    return null;
  }
  const buf = readFileSync(STYLE_REF_PATH);
  const out = await sharp(buf)
    .resize(STYLE_BOARD_SIZE, STYLE_BOARD_SIZE, {
      fit: 'contain',
      background: { r: 245, g: 240, b: 232, alpha: 255 },
    })
    .png()
    .toBuffer();

  return `data:image/png;base64,${out.toString('base64')}`;
}

/** Moodmold 六宠风格参考 → square data URL (cached). */
export async function loadStyleReferenceDataUrl() {
  if (styleRefDisabled()) return null;
  if (cachedDataUrl) return cachedDataUrl;
  if (!loadPromise) loadPromise = buildSquareStyleReference();
  cachedDataUrl = await loadPromise;
  return cachedDataUrl;
}

/** @deprecated use loadStyleReferenceDataUrl */
export function getStyleReferenceDataUrl() {
  return cachedDataUrl;
}

export function clearStyleReferenceCache() {
  cachedDataUrl = null;
  loadPromise = null;
}
