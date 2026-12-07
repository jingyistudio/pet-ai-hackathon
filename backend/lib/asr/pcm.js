import { httpError } from '../errors.js';

const MAX_SAMPLES = 16_000 * 20;
const invalid = () => httpError(400, 'invalid_audio', '需要 16 kHz 单声道 PCM16 WAV 录音');
const tooLong = () => httpError(413, 'body_too_large', '录音最多 20 秒');

export function parseRecording(body) {
  if (body?.format !== 'wav' || body.sample_rate !== 16_000 || typeof body.audio_base64 !== 'string') throw invalid();
  const input = body.audio_base64;
  const bytes = Buffer.from(input, 'base64');
  if (bytes.length < 44 || bytes.toString('base64') !== input ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE' ||
      bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid();

  let hasFormat = false;
  let pcm;
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw invalid();
    const size = bytes.readUInt32LE(offset + 4);
    const kind = bytes.toString('ascii', offset, offset + 4);
    const start = offset + 8;
    const end = start + size;
    offset = end + (size % 2);
    if (offset > bytes.length) throw invalid();
    if (kind === 'fmt ') {
      if (hasFormat || size < 16 || bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 2) !== 1 ||
          bytes.readUInt32LE(start + 4) !== 16_000 || bytes.readUInt32LE(start + 8) !== 32_000 ||
          bytes.readUInt16LE(start + 12) !== 2 || bytes.readUInt16LE(start + 14) !== 16) throw invalid();
      hasFormat = true;
    }
    if (kind === 'data') {
      if (!hasFormat || pcm || !size || size % 2) throw invalid();
      if (size > MAX_SAMPLES * 2) throw tooLong();
      pcm = bytes.subarray(start, end);
    }
  }
  if (!hasFormat || !pcm) throw invalid();
  return { pcm, duration_ms: Math.round(pcm.length / 32) };
}
