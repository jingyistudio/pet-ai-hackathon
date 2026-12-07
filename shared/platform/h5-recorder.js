import { UnsupportedError } from './index.js';

const SAMPLE_RATE = 16000;
export const MAX_RECORD_MS = 20000;

/** @param {AudioBuffer} pcm */
function wavBase64(pcm) {
  const length = Math.min(pcm.length, SAMPLE_RATE * MAX_RECORD_MS / 1000);
  if (length < SAMPLE_RATE / 5) throw Object.assign(new Error('录音太短'), { code: 'no_speech' });
  const bytes = new Uint8Array(44 + 2 * length);
  const v = new DataView(bytes.buffer);
  const ascii = (at, value) => bytes.set(new TextEncoder().encode(value), at);
  ascii(0, 'RIFF');
  v.setUint32(4, bytes.length - 8, true);
  ascii(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, 'data');
  v.setUint32(40, length * 2, true);
  const channels = Array.from({ length: pcm.numberOfChannels }, (_, i) => pcm.getChannelData(i));
  for (let i = 0; i < length; i++) {
    let total = 0;
    for (const channel of channels) total += channel[i];
    const value = Math.max(-1, Math.min(1, total / channels.length));
    v.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

/** 浏览器只在显式按下后申请麦克风。取消早于权限结果时，刚取得的音轨也必须释放。 */
export function createH5Recorder() {
  let current = null;
  const closeTracks = (stream) => stream?.getTracks().forEach((track) => track.stop());
  const cancel = () => {
    const take = current;
    current = null;
    if (!take) return;
    if (take.recorder?.state === 'recording') take.recorder.stop();
    closeTracks(take.stream);
  };
  return {
    async start() {
      if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder || !globalThis.OfflineAudioContext) {
        throw new UnsupportedError('recorder.start');
      }
      cancel();
      const take = { stream: null, recorder: null, chunks: [] };
      current = take;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
        if (current !== take) {
          closeTracks(stream);
          throw new DOMException('录音已取消', 'AbortError');
        }
        take.stream = stream;
        const recorder = new MediaRecorder(stream);
        take.recorder = recorder;
        recorder.ondataavailable = (event) => { if (event.data.size) take.chunks.push(event.data); };
        recorder.start();
      } catch (err) {
        if (current === take) cancel();
        throw err;
      }
    },
    async stop() {
      const take = current;
      if (!take || take.recorder?.state !== 'recording') {
        cancel();
        throw Object.assign(new Error('没有有效录音'), { code: 'no_speech' });
      }
      current = null;
      const { recorder, stream, chunks } = take;
      const finished = new Promise((resolve, reject) => {
        recorder.onstop = resolve;
        recorder.onerror = reject;
      });
      try {
        recorder.stop();
      } finally {
        closeTracks(stream);
      }
      await finished;
      const blob = new Blob(chunks, { type: recorder.mimeType });
      if (!blob.size) throw Object.assign(new Error('录音为空'), { code: 'no_speech' });
      const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE);
      const pcm = await decoder.decodeAudioData(await blob.arrayBuffer());
      return { format: /** @type {const} */ ('wav'), base64: wavBase64(pcm) };
    },
    cancel,
  };
}
