// 视频重跑：用「生成的针毡专属形象」做图生视频输入(朝向正/风格对)，对比 Seedance 2.0 vs 2.0-fast
// 同时验证 lib/genai/provider.js 的视频适配层(任务11)
import fs from 'node:fs';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const P = await import('../../lib/genai/provider.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RUN = fs.readdirSync('generation-runs').filter((d) => d.startsWith('ark-eval-')).sort().pop();
const DIR = 'generation-runs/' + RUN;
console.log('运行目录:', DIR);

// 1) 取一张针毡专属形象的「活 URL」(重生成一张, 1024² 省钱)
execSync('mkdir -p /tmp/mm && sips -Z 1024 咪咪/正面.jpeg --out /tmp/mm/p.jpg >/dev/null 2>&1');
const ref = 'data:image/jpeg;base64,' + fs.readFileSync('/tmp/mm/p.jpg').toString('base64');
const img = await P.generateImage({ imageRef: ref });
console.log('专属形象:', img.ok ? 'ok ' + img.tokens + 'tok' : 'ERR ' + img.error);
if (!img.ok) process.exit(1);
const avatarUrl = img.url;

async function runVideo(fast, name) {
  const t0 = Date.now();
  const c = await P.createVideoTask({ imageUrl: avatarUrl, fast, resolution: '480p', duration: 5 });
  if (!c.ok) { console.log(name, 'create ERR', c.error); return { name, err: c.error }; }
  let r;
  for (let i = 0; i < 60; i++) {
    await sleep(5000);
    r = await P.pollVideoTask(c.taskId);
    if (r.status === 'succeeded' || r.status === 'failed' || !r.ok) break;
  }
  const ms = ((Date.now() - t0) / 1000).toFixed(0);
  if (r?.videoUrl) {
    const b = Buffer.from(await (await fetch(r.videoUrl)).arrayBuffer());
    fs.writeFileSync(`${DIR}/${name}.mp4`, b);
    console.log(name, '✅', ms + 's', r.tokens + 'tok', (b.length / 1024 / 1024).toFixed(1) + 'MB');
    return { name, ms, tokens: r.tokens, bytes: b.length };
  }
  console.log(name, '❌', r?.error || r?.status, ms + 's');
  return { name, err: r?.error || r?.status, ms };
}

const a = await runVideo(false, 'vid2_seedance20');
const b = await runVideo(true, 'vid2_seedance20fast');
fs.writeFileSync(`${DIR}/video-rerun.json`, JSON.stringify({ avatarTokens: img.tokens, a, b }, null, 2));
console.log('done');
