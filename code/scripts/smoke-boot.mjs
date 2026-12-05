// 推部署分支前的一键自检：不连任何数据库，在本机把后台起一次再关掉，查三件现有测试都查不到的事——
//   ① 路由表 STATIC_ROUTES 里每个接口文件都能加载（server.js 是来一个请求才加载对应文件的，
//      某个文件 import 的名字对不上，后台照样起得来，只是那个接口上线后一调就 500——比如出图）
//   ② server.js 自己能起来（它的 import 对不上＝上线后容器起不来、整站挂）
//   ③ /healthz 带出该有的几块（默认 gate surface img cron；参数可追加，如 pay petCheck）
// 用法：node scripts/smoke-boot.mjs [要求 /healthz 必须有的块…]     例：node scripts/smoke-boot.mjs pay petCheck
// 只说明「能起来、接口文件都能加载」；逻辑对不对看各自的 scripts/test-*.mjs。
// 2026-09-14 v98 推前加：所有 scripts/test-*.mjs 都不会真的启动 server.js；
//   test-orders.mjs 要先有个在跑的后台，没有就报 fetch failed——那不是代码坏了。
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import net from 'node:net';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
// 绝不连真库、不带管理钥匙
for (const k of ['DATABASE_URL', 'POSTGRES_URL', 'ADMIN_KEY']) delete process.env[k];
process.env.SOURCE_GATE = 'off';

const port = await new Promise((res) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});
process.env.PORT = String(port);

let fail = 0;
const ok = (m) => console.log('  ✓ ' + m);
const bad = (m) => { fail++; console.log('  ✗ ' + m); };

// ① 路由表里的接口文件逐个加载（只执行顶层 import，不调用处理函数）
const src = readFileSync(join(ROOT, 'server.js'), 'utf8');
const files = [...new Set([...src.matchAll(/'\/[^'\s]+'\s*:\s*'((?:api|lib)\/[^'\s]+\.js)'/g)].map((m) => m[1]))];
console.log(`接口文件：路由表里 ${files.length} 个`);
const before = fail;
for (const f of files) {
  try { await import(pathToFileURL(join(ROOT, f)).href); }
  catch (e) { bad(`${f} 加载失败：${String((e && e.message) || e).slice(0, 180)}`); }
}
if (fail === before) ok(`${files.length} 个全部加载成功`);

// ② 起后台
console.log('启动 server.js：');
await import(pathToFileURL(join(ROOT, 'server.js')).href);
await new Promise((r) => setTimeout(r, 800));

// ③ 读 /healthz
const want = ['gate', 'surface', 'img', 'cron', 'video', ...process.argv.slice(2)];
try {
  const h = await (await fetch(`http://127.0.0.1:${port}/healthz`, { headers: { 'x-wx-source': 'smoke-boot' } })).json();
  ok(`起来了，/healthz version=${h.version}`);
  for (const k of want) (k in h ? ok : bad)(`/healthz 有 ${k}`);
} catch (e) { bad('读 /healthz 失败：' + e); }

console.log(fail ? `\n✗ ${fail} 项不对——先别推部署分支` : '\n✓ 全过');
process.exit(fail ? 1 : 0);
