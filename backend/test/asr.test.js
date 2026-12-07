import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../app.js';
import { parseRecording } from '../lib/asr/pcm.js';

function recording(samples) {
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

const payload = wav => ({ format: 'wav', sample_rate: 16_000, audio_base64: wav.toString('base64') });

test('ASR 以 WAV 实际采样数校验 20 秒边界和格式', () => {
  assert.equal(parseRecording(payload(recording(320_000))).duration_ms, 20_000);
  assert.throws(() => parseRecording(payload(recording(320_001))), { code: 'body_too_large', status: 413 });
  assert.throws(() => parseRecording(payload(recording(0))), { code: 'invalid_audio' });
  const stereo = recording(1000);
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => parseRecording(payload(stereo)), { code: 'invalid_audio' });
  const wrongRate = recording(1000);
  wrongRate.writeUInt32LE(44_100, 24);
  assert.throws(() => parseRecording(payload(wrongRate)), { code: 'invalid_audio' });
  const truncated = recording(1000).subarray(0, 100);
  assert.throws(() => parseRecording(payload(truncated)), { code: 'invalid_audio' });
  assert.throws(() => parseRecording({ ...payload(recording(10)), audio_base64: 'not wav' }), { code: 'invalid_audio' });
});

test('ASR 环境缺失时 HTTP 明示 503，用户不会得到样例文字', async () => {
  const original = process.env.ASR_PYTHON;
  process.env.ASR_PYTHON = 'missing-asr-interpreter-for-tests';
  const app = await startServer({ port: 0 });
  try {
    const response = await fetch(app.url + '/api/asr', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload(recording(1600))),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'not_configured');
    assert.equal(response.headers.get('cache-control'), 'no-store');
  } finally {
    await app.close();
    if (original === undefined) delete process.env.ASR_PYTHON;
    else process.env.ASR_PYTHON = original;
  }
});
