// 测试：image-cn-v1 软糯发光质感 + 暖米色底(对标参考图 #F3E3CF)，不再用蓝底。
// 不修改锁定口令 image-cn-v1.md：本脚本只把【背景段】从纯蓝换成暖米色，其余原样保留。
// 出两版：① 米色底原图(对标参考图) ② rembg 抠透明+居中 → 贴紫底/贴参考米色 检查。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `idle-cn-beige-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src) => { const o = path.join(RUN, '_in_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg'); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

// 读锁定口令的 ```text 块，仅替换【背景段】为暖米色（与参考图一致），注入咪咪身份
const md = fs.readFileSync('lib/prompts/image-cn-v1.md', 'utf8');
let block = md.split('```text')[1].split('```')[0].trim();
block = block.replace(
  /背景：.*?便于抠图。/s,
  '背景：干净、单一、柔和的暖奶油米色(warm cream beige，约 #F3E3CF)，可带极轻微的中心柔光、四周稍暗，无杂色、无纹理、无场景、无道具、无地面投影；宠物自身的暖色柔光自然融入米色背景（与参考图相同的底色与氛围）。'
);
const PROMPT = block.replace('{{IDENTITY}}', '橘白短毛猫、橘色虎斑、白胸白肚、四只白袜、绿色眼睛、粉色鼻子、成年猫体态');

const ID = dataUrl('咪咪/正面.jpeg'), STYLE = dataUrl('参考/style_ref.png');
console.log('用 image-cn-v1 软糯发光 + 暖米色底 生成中…');
const t0 = Date.now();
const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
const j = await r.json();
const url = j?.data?.[0]?.url;
if (!url) { console.error('❌ 失败:', j?.error?.message || r.status, JSON.stringify(j).slice(0, 300)); process.exit(1); }
const raw = path.join(RUN, 'idle_cn_beige_raw.png');
fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
console.log(`✅ 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s tokens ${j?.usage?.total_tokens}`);

// rembg AI 抠形 + 重新居中（米色底无法蓝幕抠图）
const trans = path.join(RUN, 'idle_cn_beige_透明_居中.png');
console.log('rembg 抠图中…');
console.log(execSync(`python3 scripts/eval/rembg_recenter.py ${JSON.stringify(raw)} ${JSON.stringify(trans)}`).toString().trim());

// 合成检查：贴 App 紫底(合柔雾紫) + 贴参考米色底(对比参考图)
const sharp = (await import('sharp')).default;
const S = 1024;
await sharp({ create: { width: S, height: S, channels: 4, background: { r: 230, g: 222, b: 247, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, '_check_合柔雾紫.png'));
await sharp({ create: { width: S, height: S, channels: 4, background: { r: 243, g: 227, b: 207, alpha: 1 } } }).composite([{ input: trans }]).png().toFile(path.join(RUN, '_check_合参考米色.png'));
console.log('✅ 完成。目录:', RUN);
