import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { json, readJson } from '../lib/http.js';
import { httpError } from '../lib/errors.js';
import { parseRecording } from '../lib/asr/pcm.js';

const worker = fileURLToPath(new URL('../lib/asr/transcribe.py', import.meta.url));
const workspacePython = fileURLToPath(new URL(
  '../../../.catalog-work/asr/' + (process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
  import.meta.url,
));
let active = false;

function transcribe(pcm, signal) {
  const python = process.env.ASR_PYTHON || (existsSync(workspacePython) ? workspacePython : 'python');
  return new Promise((resolve, reject) => {
    const child = spawn(python, [worker], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal,
      env: { ...process.env, HF_HUB_OFFLINE: '1' },
    });
    const deadline = setTimeout(() => child.kill(), 38_000);
    deadline.unref();
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (output.length > 16_384) child.kill();
      else output += chunk;
    });
    child.stdin.on('error', () => { /* close/error below reports worker launch and exit failures */ });
    child.on('error', err => {
      clearTimeout(deadline);
      reject(err.code === 'ENOENT' ? 'not_configured' : 'upstream_failed');
    });
    child.on('close', code => {
      clearTimeout(deadline);
      if (code === 3) return reject('not_configured');
      if (code === 4) return reject('no_speech');
      if (code !== 0) return reject('upstream_failed');
      try {
        const { text } = JSON.parse(output);
        if (typeof text !== 'string' || !text.trim()) return reject('no_speech');
        resolve(text.trim());
      } catch { reject('upstream_failed'); }
    });
    child.stdin.end(pcm);
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') throw httpError(405, 'method_not_allowed', '只支持 POST');
  const { pcm, duration_ms } = parseRecording(await readJson(req));
  res.setHeader('Cache-Control', 'no-store');
  if (active) return json(res, 503, { code: 'asr_busy', error: '另一段录音正在转写，请稍后重试。' });
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  active = true;
  try {
    const text = await transcribe(pcm, controller.signal);
    return json(res, 200, { text, duration_ms, provider: 'local_faster_whisper' });
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err === 'not_configured') return json(res, 503, { code: 'not_configured', error: '本机语音模型或运行环境未配置。' });
    if (err === 'no_speech') return json(res, 422, { code: 'no_speech', error: '没有识别到语音。' });
    return json(res, 502, { code: 'upstream_failed', error: '语音识别未完成，请稍后重试。' });
  } finally {
    active = false;
    res.off('close', abort);
  }
}
