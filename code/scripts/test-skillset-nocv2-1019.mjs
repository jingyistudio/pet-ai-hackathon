/**
 * 「做成动作」对齐那一步不再依赖 OpenCV（2026-10-19）—— 吃真文件 tools/pet-video-pipeline/_skillset.py
 * 跑法：node scripts/test-skillset-nocv2-1019.mjs
 *
 * 由来：加工厂镜像没装 OpenCV，_skillset.py 原来在对齐第一步 import cv2 → 线上每段都 no_output（出片的钱已经花了），
 *   「做成动作」上线以来一段都没做成过。改成 numpy 的 gray_u8 / match_max。
 *
 *   N1 _skillset.py 里一个 cv2 都不 import（假装没装 cv2 也能 import 这个文件）
 *      ——用真片（豆丁丁官方四段的每一帧，眼睛框和搜索半径照 cmd_align 的取法）+ 随机图 + 平坦图（分母为 0 那几种边角）
 *      没装 cv2 的机器只跑 N1 / N3，N2 记「跳过」不算过也不算挂
 *   N3 自洽：从图里抠一块当模板，必须在原位置找到、相关系数 1
 */
import { spawnSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const TOOLS = ROOT + '/tools/pet-video-pipeline';
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };

const PY = String.raw`
import sys, json, glob, importlib, builtins
sys.path.insert(0, sys.argv[1])
media = sys.argv[2]
mode = sys.argv[3]
out = {}
if mode == 'nocv2':
    real_import = builtins.__import__
    def no_cv2(name, *a, **k):
        if name == 'cv2' or name.startswith('cv2.'): raise ModuleNotFoundError("No module named 'cv2'")
        return real_import(name, *a, **k)
    builtins.__import__ = no_cv2
    import _skillset
    out['imported'] = True
    print(json.dumps(out)); sys.exit(0)
import numpy as np
from PIL import Image
import _skillset as S
try:
    import cv2
except Exception:
    cv2 = None
out['cv2'] = cv2.__version__ if cv2 else ''
def frames(p):
    im = Image.open(p); fs = []
    try:
        i = 0
        while True:
            im.seek(i); fs.append(np.array(im.convert('RGBA'), dtype=np.float32)); i += 1
    except EOFError:
        pass
    return fs
gray_bad = 0; gray_n = 0; mt_n = 0; mt_val = 0.0; mt_pos_bad = 0; selfc_bad = 0
rng = np.random.default_rng(7)
def cmp_match(win, t):
    global mt_n, mt_val, mt_pos_bad
    mv, ml = S.match_max(win, t)
    if cv2 is not None:
        r = cv2.matchTemplate(win, t, cv2.TM_CCOEFF_NORMED); _, cv, _, cl = cv2.minMaxLoc(r)
        mt_n += 1
        mt_val = max(mt_val, abs(cv - mv))
        if tuple(cl) != tuple(ml):
            # 并列最大（差在 1e-6 内）不算错：比一下 cv2 在两处的值
            if abs(r[ml[1], ml[0]] - cv) > 1e-5: mt_pos_bad += 1
for p in sorted(glob.glob(media + '/*.webp')):
    fs = frames(p)
    fs = fs[:1] + fs[1::6]   # 每段取约六分之一的帧：全量要 4 分多钟，比对结论一样（10-19 全量跑过一次：模板匹配最大差 7.4e-7、位置全一致）
    ref = fs[0]
    boxes = [S.eye_box(ref)]
    g0 = S.gray_u8(ref)
    if cv2 is not None:
        c0 = cv2.cvtColor(np.ascontiguousarray(ref[..., :3]).astype(np.uint8), cv2.COLOR_RGB2GRAY)
        gray_n += 1; gray_bad += int((c0 != g0).sum())
    TPL = [g0[b[1]:b[3], b[0]:b[2]] for b in boxes]
    SR = 40
    for f in fs:
        g = S.gray_u8(f)
        if cv2 is not None:
            c = cv2.cvtColor(np.ascontiguousarray(f[..., :3]).astype(np.uint8), cv2.COLOR_RGB2GRAY)
            gray_n += 1; gray_bad += int((c != g).sum())
        for k, t in enumerate(TPL):
            b = boxes[k]; h, w = t.shape; x, y = b[0], b[1]
            x0, y0 = max(0, x - SR), max(0, y - SR)
            win = g[y0:y + h + SR, x0:x + w + SR]
            if win.shape[0] >= h and win.shape[1] >= w: cmp_match(win, t)
# 随机图 + 平坦图（分母为 0 / 模板平坦）
for _ in range(60):
    win = rng.integers(0, 256, size=(rng.integers(20, 70), rng.integers(20, 70)), dtype=np.uint8)
    th, tw = int(rng.integers(3, 15)), int(rng.integers(3, 15))
    ty, tx = int(rng.integers(0, win.shape[0] - th)), int(rng.integers(0, win.shape[1] - tw))
    t = win[ty:ty + th, tx:tx + tw].copy()
    cmp_match(win, t)
    mv, ml = S.match_max(win, t)
    if not (abs(mv - 1) < 1e-9 and ml == (tx, ty)): selfc_bad += 1
flat_win = np.full((30, 30), 128, np.uint8); flat_win[10:14, 10:14] = rng.integers(0, 256, size=(4, 4), dtype=np.uint8)
cmp_match(flat_win, rng.integers(0, 256, size=(6, 6), dtype=np.uint8))
cmp_match(rng.integers(0, 256, size=(30, 30), dtype=np.uint8), np.full((6, 6), 77, np.uint8))
cmp_match(np.full((30, 30), 9, np.uint8), rng.integers(0, 256, size=(6, 6), dtype=np.uint8))
out.update(gray_n=gray_n, gray_bad=gray_bad, mt_n=mt_n, mt_val=mt_val, mt_pos_bad=mt_pos_bad, selfc_bad=selfc_bad)
print(json.dumps(out))
`;

function run(mode) {
  const r = spawnSync('python3', ['-c', PY, TOOLS, ROOT + '/media/pets/ddd', mode], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const last = String(r.stdout || '').trim().split('\n').pop();
  try { return JSON.parse(last); } catch (e) { return { err: (r.stderr || '').slice(-800) }; }
}

console.log('── N1 不装 cv2 也能用');
const n1 = run('nocv2');
check('N1 _skillset.py 在「没有 cv2」的环境里能 import（镜像里就是这样）', n1.imported === true, n1.err || '');

console.log('\n── N2 / N3 和 OpenCV 逐项比');
const r = run('cmp');
if (r.err) check('N2 跑起来', false, r.err);
else {
  if (r.cv2) {
    check(`N2 灰度逐像素一样（cv2 ${r.cv2}，${r.gray_n} 帧真片）`, r.gray_n > 40 && r.gray_bad === 0, `不同像素 ${r.gray_bad}`);
    check(`N2 模板匹配最大值差 < 1e-4（${r.mt_n} 次：真片眼睛框 + 随机 + 平坦）`, r.mt_n > 100 && r.mt_val < 1e-4, `最大差 ${r.mt_val}`);
    check('N2 模板匹配找到的位置一样（并列最大除外）', r.mt_pos_bad === 0, `不一样 ${r.mt_pos_bad} 次`);
  } else {
    console.log('⏭  N2 这台机器没装 cv2，跳过逐项比对（开发机上有）');
  }
  check('N3 抠一块当模板：原位置、相关系数 1（60 次随机）', r.selfc_bad === 0, `不对 ${r.selfc_bad} 次`);
}

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
