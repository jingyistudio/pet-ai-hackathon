// scripts/test-eye-fill-temporal-1109.mjs — 补洞第二遍「看前后帧」+ 原片存桶 + 管理员试模型等 120 秒 + 1.4.2 六个埋点登记（2026-11-09）
//   跑：node scripts/test-eye-fill-temporal-1109.mjs（要 python3 + numpy + scipy + pillow，和加工厂镜像一样）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isAllowedEvent } from '../api/events/index.js';

const ROOT = new URL('..', import.meta.url).pathname;
const PIPE = path.join(ROOT, 'tools/pet-video-pipeline');
let fail = 0;
const check = (name, ok, extra = '') => { console.log((ok ? '✓ ' : '✗ ') + name + (ok ? '' : '  ' + extra)); if (!ok) fail += 1; };

// A–E：直接 import 真文件里的 temporal_fill_mask，用造出来的透明度序列验它补哪些、不补哪些
const py = `
import importlib.util, json, numpy as np
spec = importlib.util.spec_from_file_location('feh', ${JSON.stringify(path.join(PIPE, 'pipeline/fill-eye-holes.py'))})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
H, W, N = 120, 100, 40
def body():
    a = np.zeros((H, W), bool); a[10:110, 20:80] = True   # 身子
    a[40:52, 23:29] = False                                # 胳膊和身子之间的空隙：在上半身、一直透明（被身子围住）
    return a
frames = []
for i in range(N):
    a = body()
    if 10 <= i < 18: a[30:36, 30:38] = False               # 眼睛：只有这 8 帧被抠空（眨眼前后）
    if i in (5, 25): a[40:52, 23:29] = True                # 尾巴偶尔扫过那块空隙：只有 2 帧那里是身子
    if 20 <= i < 24: a[95:100, 30:36] = False              # 下半身一个小洞，4 帧：在外框上面 55% 以外
    frames.append(a)
out = {}
f, n = m.temporal_fill_mask(frames, 13)
out['eye'] = bool(f[30:36, 30:38].all()); out['eyeOnly'] = int(f.sum()) == 48; out['n13'] = n
f, n = m.temporal_fill_mask(frames, 30)
out['legGap'] = bool(f[40:52, 23:29].any())
f, n = m.temporal_fill_mask(frames, 21)
out['low'] = bool(f[95:100, 30:36].any())
short = frames[10:14]
f, n = m.temporal_fill_mask(short, 1)
out['short'] = int(n)
print(json.dumps(out))
`;
const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
let o = {};
try { o = JSON.parse(r.stdout.trim().split('\n').pop()); } catch (e) { console.log(r.stderr.slice(-800)); }
check('A 眼睛只在少数帧被抠空 → 这一帧补回（只补那一块）', o.eye === true && o.eyeOnly === true && o.n13 === 1, JSON.stringify(o));
check('B 上半身一块空隙一直透明、尾巴只扫过两帧 → 不补', o.legGap === false, JSON.stringify(o));
check('C 洞在身子外框上面 55% 以外 → 不补', o.low === false, JSON.stringify(o));
check('D 片子太短（可比的帧不到 6 帧）→ 不补', o.short === 0, JSON.stringify(o));

const feh = fs.readFileSync(path.join(PIPE, 'pipeline/fill-eye-holes.py'), 'utf8');
check('E 第二遍颜色照样取抠图前的原视频（不借别的帧）', /k\[grow, :3\] = np\.clip\(o\[grow\]/.test(feh.split('第二遍：看前后帧')[1] || ''));
check('F 末行统计带 holesFilledTemporal / pxFilledTemporal', /holesFilledTemporal/.test(feh) && /pxFilledTemporal/.test(feh));
check('G 还能当命令行跑（main 守在 __name__ 下，import 不会跑）', /if __name__ == '__main__':\n    main\(\)/.test(feh));

const worker = fs.readFileSync(path.join(PIPE, 'idle-worker.mjs'), 'utf8');
check('H 呼吸原片存桶 pets/raw/<单号>-<时间>.mp4，失败不拦出片', /storage\.put\(`pets\/raw\/\$\{jobId\}-\$\{stamp\}\.mp4`/.test(worker) && /原片存桶失败（不影响出片）/.test(worker));
check('I 加工厂版本号换了（重建后 /healthz 核它）', /const VERSION = 'trial-wl-2026-11-16'/.test(worker));
const skill = fs.readFileSync(path.join(PIPE, 'skill-job.mjs'), 'utf8');
check('J 本领每段原片存桶 <key>-raw.mp4，传不上不影响这一段', /storage\.put\(`\$\{key\}-raw\.mp4`/.test(skill) && /catch \(e\) \{ \/\* 只是留证据 \*\/ \}/.test(skill));

const prov = fs.readFileSync(path.join(ROOT, 'lib/genai/provider.js'), 'utf8');
check('K 管理员试模型：一发等 120 秒，总预算只多 10 秒（等满超时就不再发第二发）；线上阶梯 60 / 115 秒不变',
  /TRIAL_IMG_TIMEOUT = Number\(process\.env\.ARK_IMG_TRIAL_TIMEOUT_MS \|\| 120000\)/.test(prov)
  && /const deadline = trial \? TRIAL_IMG_TIMEOUT \+ 10000 : IMG_DEADLINE;/.test(prov)
  && /timeoutMs: Math\.min\(perTry, left\)/.test(prov)
  && Number((prov.match(/IMG_MIN_ATTEMPT_MS \|\| (\d+)/) || [])[1]) > 10000
  && /IMG_TIMEOUT = Number\(process\.env\.ARK_IMG_TIMEOUT_MS \|\| 60000\)/.test(prov) && /IMG_DEADLINE = Number\(process\.env\.ARK_IMG_DEADLINE_MS \|\| 115000\)/.test(prov));

const six = ['official_home_open', 'wx_profile_set', 'origin_post_visibility', 'persona_create_tap', 'quiz_confirm_show', 'quiz_confirm'];
check('L 1.4.2 新埋的 6 个事件都登记了', six.every(isAllowedEvent), six.filter((n) => !isAllowedEvent(n)).join(','));

console.log(fail ? `\n✗ ${fail} 条没过` : '\n✓ 全部通过');
process.exit(fail ? 1 : 0);
