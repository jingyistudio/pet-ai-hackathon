// 验证可部署的 genai 适配层（lib/genai/provider.js）：加载 .env.local → 真实出图
import fs from 'node:fs';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const { generateImage, isConfigured } = await import('../../lib/genai/provider.js');
console.log('isConfigured:', isConfigured());
execSync('mkdir -p /tmp/mm && sips -Z 1024 咪咪/正面.jpeg --out /tmp/mm/p.jpg >/dev/null 2>&1');
const dataUrl = 'data:image/jpeg;base64,' + fs.readFileSync('/tmp/mm/p.jpg').toString('base64');
const r = await generateImage({ imageRef: dataUrl });
console.log('result:', JSON.stringify({ ok: r.ok, model: r.model, tokens: r.tokens, ms: r.ms, hasUrl: !!r.url, err: r.error }));
if (r.url) {
  const b = Buffer.from(await (await fetch(r.url)).arrayBuffer());
  fs.writeFileSync('/tmp/mm/provider-out.png', b);
  console.log('saved /tmp/mm/provider-out.png', (b.length / 1024).toFixed(0) + 'KB');
}
