// scripts/test-events-allowlist.mjs — 前端埋的每一个事件名，后端白名单里都得有。
//   跑：node scripts/test-events-allowlist.mjs
//
// 为什么要有这个：api/events/index.js 对没登记的事件名是**静默丢弃**（返回 200 + stored:false），
// 前端看不出任何异常、后台也不会报错——只是那条数据永远不存在。
// 2026-08-13 一次性查出 20 个这样的事件（含刚做的 assistant_goto），全都白埋了。
// 所以这条必须是自动检查：前端新增 track() 忘了登记 → 这里当场红。
import fs from 'node:fs';
import path from 'node:path';
import { isAllowedEvent } from '../api/events/index.js';

const ROOT = new URL('..', import.meta.url).pathname;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'miniprogram_npm') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const used = new Map(); // 事件名 → 第一次出现的文件
for (const f of walk(path.join(ROOT, 'miniprogram'))) {
  const src = fs.readFileSync(f, 'utf8');
  // 末尾的 [,)] 是关键：只收**完整的**字面量。拼出来的（track('bench_' + type + '_step')）
  // 后面跟的是 +，会被这里排除掉——它们由 ALLOWED_PATTERNS 按形状放行，枚举不了也不该在这查。
  for (const m of src.matchAll(/\btrack\(\s*'([a-z0-9_]+)'\s*[,)]/g)) {
    if (!used.has(m[1])) used.set(m[1], path.relative(ROOT, f));
  }
}

const missing = [...used.entries()].filter(([n]) => !isAllowedEvent(n)).sort();

console.log(`前端在埋的事件：${used.size} 个`);
if (missing.length) {
  console.error(`\n✗ ${missing.length} 个没在 api/events/index.js 登记，后端会静默丢掉：`);
  for (const [n, f] of missing) console.error(`   ${n}   ← ${f}`);
  console.error('\n把它们加进 ALLOWED_EVENTS 就好（拼出来的事件名走 ALLOWED_PATTERNS）。');
  process.exit(1);
}
console.log('✓ 全部已登记，没有白埋的数据');
