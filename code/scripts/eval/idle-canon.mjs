import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}
const KEY = process.env.ARK_API_KEY, BASE = process.env.ARK_BASE_URL, MODEL = process.env.ARK_MODEL_SEEDREAM_45;
const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const RUN = path.join('generation-runs', `idle-canon-${TS}`);
fs.mkdirSync(RUN, { recursive: true });
const dataUrl = (src) => { const o = path.join(RUN, '_in_' + path.basename(src).replace(/\.[^.]+$/, '') + '.jpg'); execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(o)} >/dev/null 2>&1`); return 'data:image/jpeg;base64,' + fs.readFileSync(o).toString('base64'); };

// ── App.tsx 逐字英文原版（284-390）+ 咪咪身份补充 ──
const PROMPT = `The uploaded image named front_photo is the real pet identity reference.

Generate one single standalone cartoon pet IP character based on front_photo.

Main goal:
Create a cute, soft, clean, stylized pet mascot image that clearly looks like the same pet from front_photo, while making it more cartoon-like, more unified, and more suitable as a commercial pet IP character.

Identity preservation is the highest priority.
Accurately preserve the pet's key features from front_photo, including: species and breed impression, fur color distribution, unique markings, facial proportions, eye shape and eye color, nose color, ear shape, body silhouette, tail shape, paw colors, overall personality and expression.

Style direction:
Use a soft 3D cartoon plush toy style with subtle wool-felt / plush-fiber texture.
The overall look should feel warm, gentle, clean, healing, and softly stylized.
The pet should feel like an official mascot cutout: cute, polished, and recognizable, but not overly exaggerated.

Color and lighting direction:
Use soft warm pastel tones, slightly softened natural fur colors, low-to-medium saturation, low contrast.
Creamy, airy, gentle feeling with soft diffuse studio lighting, smooth tonal transitions, matte soft finish rather than glossy plastic. Highlights subtle and soft, not sharp or reflective. Light, soft, calm, warm, refined mood.

Important style constraints:
more cartoon-like not photorealistic; more mascot-like not realistic pet portrait; soft and cute but not too baby-like; slightly rounded and appealing; soft fluffy fur but simplified; delicate natural nose and mouth; expressive and friendly; recognizable as the same pet; not painted illustration; not semi-realistic portrait; not flat 2D illustration; not too toy-like; not too deformed; not too anthropomorphic; not high contrast; not overly saturated; not dramatic lighting; not harsh shadows; not glossy plastic; not sharp specular highlights.

Composition:
square 1:1 canvas; single pet only; full body visible; pet centered; seated pose; front-facing or slightly three-quarter view; do not crop ears/paws/tail/body; keep even empty space on all four sides; pet occupies about 70-80% of the image; balanced product-style composition; high resolution; crisp clean sharp subject edges.

Background:
light warm beige solid background (pale beige / warm ivory / soft cream); pure solid only; no gradient, no texture, no scene, no props, no decorative elements, no furniture, no accessories, no text, no watermark.

Shadow:
no cast shadow, no floor shadow, no ground shadow, no visible shadow under the pet, no contact shadow; the pet should appear as a clean isolated cutout on a flat solid background.

Preserve likeness first, stylize second. Do not redesign the pet. Do not generate a realistic pet portrait. Make it clearly more cartoon-like than realistic. Keep the pet recognizable and avoid excessive chibi exaggeration.

This pet (front_photo) is an orange-and-white tabby cat: orange tabby stripes, white chest and belly, four white paws/socks, green eyes, pink nose, adult body.
The second image style_reference_photo is a STYLE sample sheet only — learn its plush 3D texture / rounded mascot language / soft lighting / palette; do NOT copy any animal's identity or the multi-pet layout.`;

const ID = dataUrl('咪咪/正面.jpeg'), STYLE = dataUrl('参考/style_ref.png');
console.log('生成中(逐字英文原版口令, beige 背景, 双图)…');
const t0 = Date.now();
const r = await fetch(`${BASE}/images/generations`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, prompt: PROMPT, image: [ID, STYLE], size: '2048x2048', response_format: 'url', watermark: false }) });
const j = await r.json();
const url = j?.data?.[0]?.url;
if (!url) { console.error('❌ 失败:', j?.error?.message || r.status); process.exit(1); }
const raw = path.join(RUN, 'idle_canon_beige.png');
fs.writeFileSync(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
console.log(`✅ 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s tokens ${j?.usage?.total_tokens} → ${RUN}`);
