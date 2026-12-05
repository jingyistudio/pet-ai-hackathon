/**
 * Composite transparent character PNG onto a solid chroma plate for image-to-video APIs.
 * Mirrors tools/pet-video-pipeline/pipeline/make-chroma-input.py
 */

import sharp from 'sharp';

export const CHROMA_BLUE = { r: 0, g: 71, b: 187 }; // #0047BB

function parseDataUrl(dataUrl) {
  const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mime: match[1], buffer: Buffer.from(match[2], 'base64') };
}

/** @param {Buffer|string} input - PNG buffer or data URL */
export async function compositeCharacterOnChromaPlate(input, color = CHROMA_BLUE) {
  let buffer = input;
  if (typeof input === 'string') {
    const parsed = parseDataUrl(input);
    if (!parsed) {
      const err = new Error('Invalid image data URL for chroma composite');
      err.status = 400;
      throw err;
    }
    buffer = parsed.buffer;
  }

  const pet = await sharp(buffer).ensureAlpha().png().toBuffer();
  const meta = await sharp(pet).metadata();
  const w = meta.width || 1;
  const h = meta.height || 1;

  const plate = await sharp({
    create: {
      width: w,
      height: h,
      channels: 3,
      background: color,
    },
  })
    .composite([{ input: pet, blend: 'over' }])
    .jpeg({ quality: 92 })
    .toBuffer();

  return `data:image/jpeg;base64,${plate.toString('base64')}`;
}
