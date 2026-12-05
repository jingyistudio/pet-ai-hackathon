/**
 * 火山右下角「AI 生成」可见水印：只数、不改（lib/genai/volc-mark.js · 2026-11-16）
 *
 * 跑法：node scripts/test-volc-mark-1116.mjs   （不连库、不花钱、不碰网络：图全是本测试用 sharp 现画的）
 *
 *   V1 宠物在中间、离右下角远 → 不算压到
 *   V2 尾巴伸进右下角水印那块 → 算压到；比例按图大小走（1024² / 1536² 都认）
 *   V3 只有一层浅浅的半透明残影（抠图留下的水印影子）→ 不算
 *   V4 没有透明通道的图（抠图没成、白底原图）→ 判断不了、不计数、不报错
 *   V5 坏数据 → 不抛错，errors +1；统计只有个数和时间
 *   V6 🔴 只数不改：noteVolcMark 前后图一个字节都不变；persist.js 在裁边之前调它、照样存原来那张
 *   V7 /healthz img.mark 接上了；provider.js 请求照旧 watermark:true（不许为了好看关掉）
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const vm = await import(pathToFileURL(ROOT + '/lib/genai/volc-mark.js').href);

// 透明底 + 若干不透明 / 半透明的形状（SVG 画，sharp 转 PNG）
async function canvas(size, shapes) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${shapes.join('')}</svg>`;
  return sharp(Buffer.from(svg)).ensureAlpha().png().toBuffer();
}
const body = (s) => `<circle cx="${s * 0.5}" cy="${s * 0.45}" r="${s * 0.3}" fill="rgb(120,110,100)"/>`; // 宠物身子：在中间
const tail = (s) => `<ellipse cx="${s * 0.86}" cy="${s * 0.92}" rx="${s * 0.1}" ry="${s * 0.035}" fill="rgb(90,90,90)"/>`; // 尾巴伸进右下角
const ghost = (s) => `<rect x="${s * 0.81}" y="${s * 0.905}" width="${s * 0.15}" height="${s * 0.055}" rx="${s * 0.01}" fill="rgb(240,240,240)" fill-opacity="0.15"/>`;

vm._resetVolcMark();
{
  const a = await vm.volcMarkOverlap(await canvas(1536, [body(1536)]));
  check('V1 宠物在中间 → 不算压到', a && a.overlap === false && a.ratio === 0, JSON.stringify(a));
}
{
  const b = await vm.volcMarkOverlap(await canvas(1536, [body(1536), tail(1536)]));
  const c = await vm.volcMarkOverlap(await canvas(1024, [body(1024), tail(1024)]));
  check('V2 尾巴伸进右下角 → 算压到（1536² 和 1024² 一样认，位置按比例）', b && b.overlap && c && c.overlap && Math.abs(b.ratio - c.ratio) < 0.05, JSON.stringify({ b, c }));
}
{
  const d = await vm.volcMarkOverlap(await canvas(1536, [body(1536), ghost(1536)]));
  check('V3 只有半透明水印残影（alpha≈38）→ 不算', d && d.overlap === false, JSON.stringify(d));
}
{
  const jpg = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
  const e = await vm.volcMarkOverlap(jpg);
  const before = vm.volcMarkStats().checked;
  const n = await vm.noteVolcMark(jpg);
  check('V4 白底 JPEG（没抠成）→ 判断不了：null、不计数', e === null && n === null && vm.volcMarkStats().checked === before);
}
{
  vm._resetVolcMark();
  const r = await vm.noteVolcMark(Buffer.from('not an image'));
  const s = vm.volcMarkStats();
  check('V5 坏数据 → 不抛错、返回 null、errors +1', r === null && s.errors === 1 && s.checked === 0, JSON.stringify(s));
  await vm.noteVolcMark(await canvas(1536, [body(1536)]));
  await vm.noteVolcMark(await canvas(1536, [body(1536), tail(1536)]));
  const s2 = vm.volcMarkStats();
  check('V5 统计：查了 2 张、压到 1 张、有时间；只有个数和时间这四个字段', s2.checked === 2 && s2.overlap === 1 && /^\d{4}-\d\d-\d\dT/.test(s2.lastAt) && Object.keys(s2).sort().join() === 'checked,errors,lastAt,overlap', JSON.stringify(s2));
}
{
  const img = await canvas(1536, [body(1536), tail(1536)]);
  const copy = Buffer.from(img);
  await vm.noteVolcMark(img);
  check('V6 🔴 只数不改：数完图一个字节都没变', Buffer.compare(img, copy) === 0);
  const ps = readFileSync(ROOT + '/lib/genai/persist.js', 'utf8');
  const iNote = ps.indexOf('await noteVolcMark(pick)');
  const iTrim = ps.indexOf('buf = await m.tightSquareCharacter(pick)');
  check('V6 persist.js：裁边之前数（宠物还在原图位置上），裁边照旧拿 pick（数的结果不改图）', iNote > 0 && iTrim > iNote && /import \{ noteVolcMark \} from '\.\/volc-mark\.js'/.test(ps));
  check('V6 persist.js：抠图那一步记耗时（/healthz img.ms.matte，看冷启动慢在哪）', /noteImgTiming\('matte', Date\.now\(\) - tMatte\)/.test(ps) && ps.indexOf('const tMatte = Date.now()') < ps.indexOf('m.matteCharacterImage(buf)'));
}
{
  const t = await import(pathToFileURL(ROOT + '/lib/genai/img-timing.js').href);
  t.noteImgTiming('matte', 1200); t.noteImgTiming('matte', 64000); t.noteImgTiming('matte', -5); t.noteImgTiming('bogus', 9); t.noteImgTiming('matte', NaN);
  const s = t.imgTimingStats();
  check('V8 img.ms：只收 ark / first / matte、负数 / NaN / 乱写的种类不记；p50 / p90 / max', s.matte.n === 2 && s.matte.max === 64000 && !('bogus' in s) && s.ark.n === 0 && s.ark.max === null, JSON.stringify(s));
  for (let i = 0; i < 60; i += 1) t.noteImgTiming('ark', i);
  check('V8 只留最近 50 次（不会越攒越多）', t.imgTimingStats().ark.n === 50 && t.imgTimingStats().ark.max === 59);
}
{
  const pv = readFileSync(ROOT + '/lib/genai/provider.js', 'utf8');
  check('V7 /healthz img.mark 接上了（imageGenStats 带 volcMarkStats）', /mark: volcMarkStats\(\)/.test(pv) && /import \{ volcMarkStats \} from '\.\/volc-mark\.js'/.test(pv));
  const wm = pv.match(/response_format: 'url', watermark: (\w+)/g) || [];
  check('V7 出图 / 周边图请求照旧 watermark:true（我们自己的标不是处处都在，火山那块不许关）', wm.length === 2 && wm.every((x) => /watermark: true/.test(x)), JSON.stringify(wm));
}

console.log(fails ? `\n❌ 有 ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
