// 真实校验测试：豆包 vision 识别「是否宠物」。正样本(真猫)应 valid，负样本(UI截图)应拒。
// 用法: node scripts/eval/validate-test.mjs
import fs from 'node:fs';
import { execSync } from 'node:child_process';

// 载入 .env.local 到 process.env（必须在 import 校验器之前）
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const s = line.trim(); if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('='); if (i > 0) process.env[s.slice(0, i).trim()] = s.slice(i + 1).trim();
}

function dataUrl(src) {
  const out = '/tmp/_vtest_' + src.replace(/[^\w.]/g, '_') + '.jpg';
  execSync(`sips -Z 1024 ${JSON.stringify(src)} --out ${JSON.stringify(out)} >/dev/null 2>&1`);
  return 'data:image/jpeg;base64,' + fs.readFileSync(out).toString('base64');
}

const { validatePetPhoto } = await import('../../lib/validate-photo.js');
console.log('模型:', process.env.ARK_MODEL_VISION, '\n');

const CASES = [
  { label: '正样本·咪咪正面(真猫)', src: '咪咪/正面.jpeg', slot: 'front', species: 'cat', expect: true },
  { label: '负样本·UI截图(非宠物)', src: 'moodmold-nav-encounter-qa.png', slot: 'front', expect: false },
];

for (const c of CASES) {
  try {
    const t0 = Date.now();
    const r = await validatePetPhoto({ photo: dataUrl(c.src), slot: c.slot, species: c.species });
    const ok = r.valid === c.expect ? '✅ 符合预期' : '❌ 不符预期';
    console.log(`${c.label}: valid=${r.valid} (期望${c.expect}) ${ok}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log(`   subject=${r.subject} confidence=${r.confidence} angle=${r.angleMatch} msg=「${r.message}」\n`);
  } catch (e) {
    console.log(`${c.label}: ❌ 调用失败 — ${e.message}\n`);
  }
}
