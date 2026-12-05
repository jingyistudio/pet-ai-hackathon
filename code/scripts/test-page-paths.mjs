// scripts/test-page-paths.mjs — 代码里写死的小程序页面地址，必须在 miniprogram/app.json 里真的有这一页。
//   跑：node scripts/test-page-paths.mjs    零依赖、不连库、不用部署。
//   由来（2026-09-13）：08-18 主包瘦身把 8 个页面挪进分包（5c441c5 → pkg-shop、367d66b → pkg-social），
//   只改了 miniprogram/ 里的跳转；后端 8 处还发着旧地址——AI 带路「去交给新主人 / 去做寄养卡」点了只弹
//   「这一页暂时打不开」，成长提醒 / 照护卡到期提醒被微信以 41030（页面不存在）拒发、每天重试。
//   后端把地址写错不报错、不崩，只有用户那头打不开——所以只能靠这个测试拦。
//   查三件事：
//     ① 地址（去掉开头的 / 和 ? 后面的参数）是 app.json 的 pages[]，或 subPackages[].root + '/' + pages[] 之一
//     ② 开头的 / 对不对：小程序里跳转 / 分享用的要带；订阅消息的 page 不带（官方示例 index?foo=bar）
//     ③ 防空跑：点名的几个文件各自至少扫出几条——扫不到＝写法变了（改成拼接 / 从别处引常量），
//        这个测试已经看不见它们了；别直接调低数字，先确认新写法也被扫到
//   注释里的地址不算（qrcode.js 注释里讲着历史上写错过的 'pages/tag/tag'，那是在讲故事）。
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0; const fails = [];
function t(name, fn) { try { fn(); pass++; } catch (e) { fails.push(`${name}: ${e.message}`); } }

// ── app.json 里真实存在的页面 ──────────────────────────────────
const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/app.json'), 'utf8'));
const subs = app.subPackages || app.subpackages || [];
const PAGES = new Set(app.pages || []);
for (const s of subs) for (const p of s.pages || []) PAGES.add(String(s.root).replace(/\/+$/, '') + '/' + p);

// 认得出的地址开头：主包 pages/、任何 pkg-*（分包以后改名，旧名也照样认得出来、照样报错），外加 app.json 里现有的分包根
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ROOTS = ['pages', 'pkg-[\\w-]+', ...subs.map((s) => esc(String(s.root).replace(/\/+$/, '')))].join('|');
// 紧跟在引号后面的才算（句子里顺嘴提到的不算）；至少两段（pages/x/x）
const LIT = new RegExp("(['\"`])(\\/?(?:" + ROOTS + ")(?:\\/[\\w-]+){2,})", 'g');

// 去注释但保留行号：先 // 注释（前面得是空白或标点，'https://' 不误伤），再 /* */ 块（同理，'image/*' 不误伤）
function stripJs(src) {
  return src
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1')
    .replace(/(^|[\s;{}(),])\/\*[\s\S]*?\*\//g, (m, pre) => pre + m.slice(pre.length).replace(/[^\n]/g, ''));
}
const stripWxml = (src) => src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''));

function scanText(rel, raw) {
  const src = rel.endsWith('.wxml') ? stripWxml(raw) : stripJs(raw);
  const out = [];
  for (const m of src.matchAll(LIT)) {
    const lit = m[2];
    if (src[m.index + m[0].length] === '.') continue;       // 后面跟扩展名＝文件（图片 / 脚本），不是页面
    if (/\/(components|assets)\//.test(lit)) continue;      // 组件 / 素材目录
    out.push({ file: rel, line: src.slice(0, m.index).split('\n').length, lit, page: lit.replace(/^\//, ''), slash: lit.startsWith('/') });
  }
  return out;
}
const scan = (rel) => scanText(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'));

function walk(rel, exts) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [rel];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'miniprogram_npm' || e.name.startsWith('.')) return [];
    const r = path.posix.join(rel, e.name);
    return e.isDirectory() ? walk(r, exts) : (exts.some((x) => e.name.endsWith(x)) ? [r] : []);
  });
}

const backend = ['lib', 'api', 'server.js'].flatMap((d) => walk(d, ['.js', '.mjs', '.cjs'])).flatMap(scan);
const mp = walk('miniprogram', ['.js', '.wxml']).flatMap(scan);
const where = (x) => `${x.file}:${x.line}  ${x.lit}`;

// ── 1) 地址都得真有这一页 ──────────────────────────────────────
t('① app.json 读得出页面表（主包 + 分包）', () => {
  assert.ok(PAGES.size >= 40, `只读出 ${PAGES.size} 个页面，app.json 结构变了？`);
  assert.ok(subs.length >= 1, '没读到分包——字段名是 subPackages（大写 P）');
});
t('② 后端下发的页面地址，app.json 里都有这一页', () => {
  const bad = backend.filter((x) => !PAGES.has(x.page));
  assert.equal(bad.length, 0, '这些地址指向不存在的页面（用户点开＝「页面不存在」；订阅消息会被微信以 41030 拒发）：\n      ' + bad.map(where).join('\n      '));
});
t('③ 小程序里写死的页面地址，app.json 里也都有', () => {
  const bad = mp.filter((x) => !PAGES.has(x.page));
  assert.equal(bad.length, 0, '这些跳转指向不存在的页面：\n      ' + bad.map(where).join('\n      '));
});

// ── 2) AI 带路白名单：直接问模块本身（运行时拼出来的地址也验得到）────────
const { GOTO, resolveGoto } = await import('../lib/assistant-goto.js');
t('④ AI 带路：每个目的地都是真页面、带开头的 /（wx.navigateTo 不带 / 会从当前页目录往下找，分包页跳别的包必错）', () => {
  for (const [id, g] of Object.entries(GOTO)) {
    assert.ok(g.page.startsWith('/'), `${id}: ${g.page} 缺开头的 /`);
    assert.ok(PAGES.has(g.page.slice(1)), `${id}: ${g.page} 在 app.json 里没有这一页`);
    const r = resolveGoto(id, 'pet_1');
    assert.ok(r && PAGES.has(r.url.split('?')[0].slice(1)), `${id}: resolveGoto 拼出来的 ${r && r.url} 不是真页面`);
  }
});

// ── 3) 开头的 / ────────────────────────────────────────────────
const NO_SLASH = ['lib/reminder-push.js', 'lib/wx-subscribe.js', 'api/cron/send-reminders.js', 'api/pet/reminders.js', 'lib/calendar-moments.js']; // 订阅消息 page
const WITH_SLASH = ['lib/assistant-goto.js', 'api/pet/transfer.js'];                                                  // 小程序里跳转 / 留底
t('⑤ 订阅消息的 page 不带开头的 /', () => {
  const bad = backend.filter((x) => NO_SLASH.includes(x.file) && x.slash);
  assert.equal(bad.length, 0, '\n      ' + bad.map(where).join('\n      '));
});
t('⑥ 小程序里跳转 / 留底用的地址带开头的 /', () => {
  const bad = backend.filter((x) => WITH_SLASH.includes(x.file) && !x.slash);
  assert.equal(bad.length, 0, '\n      ' + bad.map(where).join('\n      '));
});

// ── 4) 防空跑 + 扫描器本身 ─────────────────────────────────────
const MUST_FIND = {
  'lib/assistant-goto.js': 10,       // AI 带路白名单，一个目的地一条
  'lib/reminder-push.js': 4,         // 成长 / 到期 / 照护卡 / 一周没来，点通知落哪页
  'api/cron/send-reminders.js': 4,   // 同上四段，落库时写的 page
  'api/pet/reminders.js': 1,         // 站内提醒落库
  'lib/calendar-moments.js': 2,      // 节气 / 节假日 / 生日：宠物主页 + 做照护卡那页（要出门的节日）
  'api/pet/transfer.js': 1,          // 交宠邀请留底路径
};
t('⑦ 点名的文件都真被扫到了（扫出 0 条＝测试在空跑）', () => {
  for (const [f, n] of Object.entries(MUST_FIND)) {
    const got = backend.filter((x) => x.file === f).length;
    assert.ok(got >= n, `${f} 只扫到 ${got} 条，至少该有 ${n} 条——写法变了？先确认新写法也被扫到，再调这个数`);
  }
  assert.ok(mp.length >= 100, `小程序只扫到 ${mp.length} 条地址，目录结构变了？`);
});
t('⑧ 注释里的地址不算、网址和素材不算、模板字符串照样算', () => {
  const src = [
    "const a = 'pages/x/x'; // 曾写成 'pages/old/old'",
    "/* 'pages/gone/gone' */ const u = 'https://h/pages/no/no'; const i = '/pkg-y/assets/pic.png';",
    'const b = `pkg-y/z/z?id=${1}`;',
  ].join('\n');
  assert.deepEqual(scanText('x.js', src).map((x) => `${x.line}:${x.page}`), ['1:pages/x/x', '3:pkg-y/z/z']);
  assert.deepEqual(scanText('x.wxml', '<!-- <navigator url="/pages/old/old"/> -->\n<navigator url="/pages/x/x?id={{id}}"/>').map((x) => `${x.line}:${x.page}`), ['2:pages/x/x']);
});

console.log(`\n扫了后端 ${backend.length} 条、小程序 ${mp.length} 条页面地址（app.json 共 ${PAGES.size} 页）`);
console.log(`通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) { for (const f of fails) console.error('  ✗ ' + f); process.exit(1); }
console.log('页面地址：后端和小程序里写死的，全部指向真实存在的页面');
