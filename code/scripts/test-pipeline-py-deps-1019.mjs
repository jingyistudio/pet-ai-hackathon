/**
 * 加工厂里跑的 python，只能 import 镜像里装了的库（2026-10-19）—— 吃真文件
 * 跑法：node scripts/test-pipeline-py-deps-1019.mjs
 *
 *   线上「做成动作」每一单都在出片（已经花钱）之后崩在这一句，四单 24 段全回 no_output，测试全在 Mac 上跑所以一直是绿的。
 *   这条测试不看本机装了什么，只对「镜像装了什么」：
 *
 *   P1 tools/pet-video-pipeline 下所有 .py（含 pipeline/）+ .mjs 里塞给 python3 的那几段代码：import 的第三方库，必须在 Dockerfile.petvideo 里装了
 *   P2 Dockerfile.petvideo 认得出来的库（apt / pip 包名 → import 名）至少有 numpy / PIL / scipy / imageio_ffmpeg —— 防这条测试自己读错文件变成空转
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const DIR = ROOT + '/tools/pet-video-pipeline';
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };

// 包名 → import 名（apt 的 python3-xxx / pip 的包名）。新装一个库就在这里补一行。
const PKG_TO_MOD = {
  'python3-numpy': 'numpy', 'python3-scipy': 'scipy', 'python3-pil': 'PIL', 'python3-opencv': 'cv2',
  'imageio-ffmpeg': 'imageio_ffmpeg', 'opencv-python-headless': 'cv2', 'opencv-python': 'cv2', 'pillow': 'PIL', 'numpy': 'numpy', 'scipy': 'scipy',
};
const docker = readFileSync(ROOT + '/Dockerfile.petvideo', 'utf8').replace(/#.*$/gm, '');
const installed = new Set();
for (const [pkg, mod] of Object.entries(PKG_TO_MOD)) {
  if (new RegExp('(^|[\\s=])' + pkg.replace(/[-.]/g, '\\$&') + '($|[\\s=<>~@])', 'mi').test(docker)) installed.add(mod);
}
console.log('── 镜像里装了：' + [...installed].sort().join(' / '));
check('P2 读出来的至少有 numpy / PIL / scipy / imageio_ffmpeg', ['numpy', 'PIL', 'scipy', 'imageio_ffmpeg'].every((m) => installed.has(m)));

const STD_FALLBACK = ('__future__ abc argparse array ast base64 binascii bisect builtins bz2 calendar codecs collections colorsys concurrent contextlib copy csv ctypes '
  + 'dataclasses datetime decimal difflib email enum errno fnmatch fractions functools gc getopt glob gzip hashlib heapq hmac html http importlib inspect io '
  + 'itertools json locale logging lzma math mimetypes multiprocessing numbers operator os pathlib pickle platform pprint queue random re select shlex shutil '
  + 'signal socket ssl stat statistics string struct subprocess sys tarfile tempfile textwrap threading time traceback types typing unicodedata urllib uuid '
  + 'warnings wave weakref xml zipfile zlib').split(' ');
const std = spawnSync('python3', ['-c', 'import sys,json;print(json.dumps(sorted(getattr(sys, "stdlib_module_names", []))))'], { encoding: 'utf8' });
let stdList = [];
try { stdList = JSON.parse(std.stdout || '[]'); } catch (e) { stdList = []; }
const STD = new Set(stdList.length ? stdList : STD_FALLBACK);
check('P2 有 python 标准库清单', STD.has('os') && STD.has('json') && STD.has('subprocess'), stdList.length ? '' : '（python 老于 3.10，用了兜底清单）');

function walk(d, out = []) {
  for (const f of readdirSync(d)) {
    const p = d + '/' + f;
    if (f === 'node_modules' || f.startsWith('_skillset_out') || f.startsWith('_fullchain_out')) continue;
    if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(DIR);
const found = []; // [文件, 库名]
for (const p of files.filter((f) => f.endsWith('.py'))) {
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const s = line.replace(/#.*$/, '');
    let m = /^\s*import\s+([A-Za-z_][\w.]*(?:\s+as\s+\w+)?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+as\s+\w+)?)*)/.exec(s);
    if (m) m[1].split(',').forEach((x) => found.push([p, x.trim().split(/\s+/)[0].split('.')[0]]));
    m = /^\s*from\s+([A-Za-z_][\w]*)[\w.]*\s+import\b/.exec(s);
    if (m) found.push([p, m[1]]);
  }
}
// .mjs 里塞给 python3 -c 的代码：import 前面是引号 / 反引号 / 字面 \n / 同一行里的分号。
//   JS 自己的 import 在行首（前面是真换行），不会被认成这个；先把行首的 JS import / export 整行去掉再找，双保险。
for (const p of files.filter((f) => f.endsWith('.mjs'))) {
  const src = readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(import|export)\b/.test(l)).join('\n');
  const re = /(?:[`"']|\\n|;[ \t]*)(?:import\s+([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*)|from\s+([A-Za-z_]\w*)[\w.]*\s+import\b)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) m[1].split(',').forEach((x) => found.push([p, x.trim()]));
    if (m[2]) found.push([p, m[2]]);
  }
}
const local = new Set(files.filter((f) => f.endsWith('.py')).map((f) => f.split('/').pop().replace(/\.py$/, '')));
const bad = found.filter(([, mod]) => !STD.has(mod) && !installed.has(mod) && !local.has(mod) && mod !== '__future__');
const uniq = [...new Set(bad.map(([p, mod]) => mod + '  ← ' + p.replace(ROOT + '/', '')))];
console.log(`── 扫了 ${files.filter((f) => f.endsWith('.py')).length} 个 .py + ${files.filter((f) => f.endsWith('.mjs')).length} 个 .mjs，第三方 import ${[...new Set(found.map(([, m]) => m).filter((m) => !STD.has(m) && !local.has(m)))].sort().join(' / ')}`);
check('P1 加工厂里的 python 只 import 镜像装了的库', uniq.length === 0, uniq.join(' | '));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
