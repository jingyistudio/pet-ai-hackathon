/**
 * 转圈单独一张 16:9 + 顶上多留空的输入；贴边记哪一边几帧 + 碰边那一帧缩略图；出片花了钱就先记账（2026-10-19）—— 吃真文件
 * 跑法：node scripts/test-skill-spin-input-1019.mjs   （要 python3 + numpy / PIL + imageio_ffmpeg，和加工厂镜像一样；不花钱、不调模型）
 *
 * 由来：图图（柯基）转圈两次都是 edge（出片那一步身子出了画面）、722 一次就过；4:3 输入顶上只有 11% 的空。
 *   改：转圈单独一张更宽 + 顶上多留空的输入；对齐时照样缩回待机身高、脚对回原处——成品大小、站位不能变（这份测试证这一条）。
 *
 *   I1 pad 默认（不带 --top）和以前一模一样：600×600 → 800×600（握手 / 击掌 / 趴下不受影响）
 *   I2 转圈那张：--ratio 1.7778 --top 0.15 → 1227×690，宠物贴底、顶上多出 90px
 *   I3 拿两张输入各做一段「模型原样还回来」的假片（RGBA mov），走真的 _skillset.py align：成品画布一样大、身体左右 / 最高点一样（±2px）
 *   I4 假片里宠物贴着左边 → 报告里 srcEdge 是「左」、上 / 右是 0，final 里留一张 spin-edge.jpg（最长边 ≤320）；再对一段不贴边的 → 那张旧图删掉
 *   I5 加工厂：贴边没过的那段把缩略图传进桶 pets/skill/_rejects/<单号>-<本领>.jpg、checks 带 srcEdge / edgeShot / 每次出片 tries；
 *      出片花了钱但后面崩了（code≠0、tokens 有）也记进总账
 *   I6 gen-skill-set：只有转圈用那张新输入；gen-fullchain 出片一成功就写 _seedance.json（在抠蓝之前），崩了也能补记账
 */
import { readFileSync, writeFileSync, mkdtempSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = ROOT + '/tools/pet-video-pipeline';
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const py = (args) => spawnSync('python3', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const work = mkdtempSync(path.join(os.tmpdir(), 'spin-input-'));

// 用官方豆丁丁握手片第 0 帧当「待机首帧」（真宠物图、透明底）
const HELP = String.raw`
import sys, json
from PIL import Image
import numpy as np
cmd = sys.argv[1]
if cmd == 'poster':
    im = Image.open(sys.argv[2]); im.seek(0); im.convert('RGBA').save(sys.argv[3])
elif cmd == 'bbox':
    a = np.array(Image.open(sys.argv[2]).convert('RGBA'))[..., 3]
    ys, xs = np.where(a > 60)
    print(json.dumps({'size': [a.shape[1], a.shape[0]], 'bbox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]}))
elif cmd == 'shift':
    # 把输入图里的宠物整体挪到贴着左边（模拟模型把身子画出了画面）
    im = Image.open(sys.argv[2]).convert('RGBA'); a = np.array(im)
    xs = np.where(a[..., 3] > 60)[1]; dx = int(xs.min()) + 6
    b = np.zeros_like(a); b[:, :a.shape[1] - dx] = a[:, dx:]
    Image.fromarray(b, 'RGBA').save(sys.argv[3])
elif cmd == 'jpgsize':
    im = Image.open(sys.argv[2]); print(json.dumps({'fmt': im.format, 'size': list(im.size)}))
`;
const helper = path.join(work, 'h.py'); writeFileSync(helper, HELP);
const poster = path.join(work, 'poster.png');
py([helper, 'poster', ROOT + '/media/pets/ddd/ddd-shake.webp', poster]);
const ffmpeg = (py(['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']).stdout || '').trim();
// 模型出的片高固定 480（宽按输入比例）：输入加了空，宠物在片里就变小——假片也照这样缩到 480 高，才是真实情况
const movFrom = (png, mov) => spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-loop', '1', '-framerate', '24', '-i', png, '-t', '1', '-vf', 'scale=-2:480', '-c:v', 'qtrle', '-pix_fmt', 'argb', mov], { encoding: 'utf8' }).status === 0;
const bbox = (png) => JSON.parse(py([helper, 'bbox', png]).stdout || '{}');

section('I1 / I2 输入图');
const in43 = path.join(work, 'in43.png'); const inSpin = path.join(work, 'inspin.png');
const r1 = JSON.parse(py([TOOLS + '/_skillset.py', 'pad', '--in', poster, '--out', in43, '--ratio', '1.3333']).stdout.trim() || '{}');
const pb = bbox(poster);
check('I1 默认 pad 和以前一样：高不变、宽 = 高 × 4/3、顶上不加', r1.out && r1.out[1] === pb.size[1] && r1.out[0] === Math.max(pb.size[0], Math.round(pb.size[1] * 1.3333)) && r1.top === 0, JSON.stringify(r1));
const r2 = JSON.parse(py([TOOLS + '/_skillset.py', 'pad', '--in', poster, '--out', inSpin, '--ratio', '1.7778', '--top', '0.15']).stdout.trim() || '{}');
const H2 = pb.size[1] + Math.round(pb.size[1] * 0.15);
const sb = bbox(inSpin);
check('I2 转圈那张：16:9、顶上多 15%、宠物贴底（脚离底边不变）', r2.out && r2.out[1] === H2 && r2.out[0] === Math.round(H2 * 1.7778) && r2.top === H2 - pb.size[1]
  && sb.bbox[1] === pb.bbox[1] + r2.top && (sb.size[1] - sb.bbox[3]) === (pb.size[1] - pb.bbox[3]), JSON.stringify({ r2, poster: pb.bbox, spin: sb.bbox }));
const headroom43 = pb.bbox[1] / pb.size[1], headroomSpin = sb.bbox[1] / sb.size[1];
check('I2 头顶的空从 ' + Math.round(headroom43 * 100) + '% 变成 ' + Math.round(headroomSpin * 100) + '%；身宽占比变小（左右更有地方转）',
  headroomSpin > headroom43 + 0.08 && (sb.bbox[2] - sb.bbox[0]) / sb.size[0] < (bbox(in43).bbox[2] - bbox(in43).bbox[0]) / bbox(in43).size[0]);

section('I3 成品大小 / 站位不变（真的 _skillset.py align）');
const align = (mov, outdir) => {
  const r = py([TOOLS + '/_skillset.py', 'align', '--ref', poster, '--clips', `spin=${mov}:loop`, '--outdir', outdir]);
  return { code: r.status, report: existsSync(path.join(outdir, 'report.json')) ? JSON.parse(readFileSync(path.join(outdir, 'report.json'), 'utf8')) : null, err: (r.stderr || '').slice(-400) };
};
const movA = path.join(work, 'a.mov'); const movB = path.join(work, 'b.mov');
check('I3 做出两段假片（4:3 输入原样 / 转圈输入原样）', movFrom(in43, movA) && movFrom(inSpin, movB));
const outA = path.join(work, 'outA'); const outB = path.join(work, 'outB');
const A = align(movA, outA); const B = align(movB, outB);
const ca = A.report && A.report.clips && A.report.clips.spin; const cb = B.report && B.report.clips && B.report.clips.spin;
check('I3 两段都对齐成功', !!ca && !!cb, A.err + ' | ' + B.err);
if (ca && cb) {
  check('I3 成品画布一样大', JSON.stringify(A.report.canvas) === JSON.stringify(B.report.canvas), JSON.stringify([A.report.canvas, B.report.canvas]));
  check('I3 身体左右范围、最高点一样（±2px）', Math.abs(ca.bodyX[0] - cb.bodyX[0]) <= 2 && Math.abs(ca.bodyX[1] - cb.bodyX[1]) <= 2 && Math.abs(ca.topY - cb.topY) <= 2, JSON.stringify({ a: [ca.bodyX, ca.topY], b: [cb.bodyX, cb.topY] }));
  check('I3 转圈输入里宠物更小 → 对齐时放大得更多（scale 更大），成品还是同一个大小', cb.scale > ca.scale, `${ca.scale} → ${cb.scale}`);
  check('I3 两段都不贴边、不留缩略图', ca.srcEdgeFrames === 0 && cb.srcEdgeFrames === 0 && !ca.edgeShot && !cb.edgeShot);
}

section('I4 贴边：哪一边、几帧、缩略图');
const inLeft = path.join(work, 'inleft.png'); py([helper, 'shift', inSpin, inLeft]);
const movC = path.join(work, 'c.mov'); movFrom(inLeft, movC);
const outC = path.join(work, 'outC');
const C = align(movC, outC);
const cc = C.report && C.report.clips && C.report.clips.spin;
check('I4 宠物贴着左边 → srcEdge 左 > 0、右 / 上 = 0；退出码 3（有帧被切到）', !!cc && cc.srcEdge && cc.srcEdge.left > 0 && cc.srcEdge.right === 0 && cc.srcEdge.top === 0 && cc.srcEdgeFrames === cc.srcEdge.left && C.code === 3, JSON.stringify(cc && cc.srcEdge) + ' code=' + C.code);
const shot = path.join(outC, 'spin-edge.jpg');
const js = existsSync(shot) ? JSON.parse(py([helper, 'jpgsize', shot]).stdout || '{}') : null;
check('I4 留了一张碰边那一帧的缩略图：JPEG、最长边 ≤ 320', !!cc && cc.edgeShot === 'spin-edge.jpg' && js && js.fmt === 'JPEG' && Math.max(...js.size) <= 320, JSON.stringify(js));
const C2 = align(movB, outC);
check('I4 同一个目录再对一段不贴边的（像重出过了）→ 旧缩略图删掉、报告里没有 edgeShot', C2.report && !C2.report.clips.spin.edgeShot && !existsSync(shot));

section('I5 加工厂：缩略图进桶、checks、记账');
{
  const { runSkillJob } = await import(pathToFileURL(TOOLS + '/skill-job.mjs').href);
  let n = 0;
  const fakeRunSet = async (args) => {
    n += 1;
    const out = args[args.indexOf('--out') + 1];
    const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';
    mkdirSync(path.join(out, 'final'), { recursive: true });
    const gp = path.join(out, '_gen.json');
    const g = existsSync(gp) ? JSON.parse(readFileSync(gp, 'utf8')) : {};
    // 第一轮：握手好；转圈贴边；击掌出片花了钱但抠蓝崩了（code 1，tokens 由 _seedance.json 补上）
    if (!only) { g.shake = { code: 0, tokens: 49761 }; g.spin = { code: 0, tokens: 66000 }; g.highfive = { code: 1, tokens: 49761 }; }
    else g[only] = only === 'highfive' ? { code: 0, tokens: 49761 } : { code: 0, tokens: 66000 };
    writeFileSync(gp, JSON.stringify(g));
    const clip = (edge) => ({ mode: 'loop', seamFirst: 5, seamLast: 9, blinkFrames: 0, cutFrames: 0, srcEdgeFrames: edge ? 7 : 0, srcEdge: { left: 0, right: 0, top: edge ? 7 : 0 }, cutSide: { left: 0, right: 0, top: 0 }, ...(edge ? { edgeShot: 'spin-edge.jpg' } : {}) });
    const rep = { clips: { shake: clip(false), spin: clip(true), highfive: clip(false) } };
    writeFileSync(path.join(out, 'final', 'report.json'), JSON.stringify(rep));
    writeFileSync(path.join(out, 'final', 'spin-edge.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    for (const k of ['shake', 'highfive']) { writeFileSync(path.join(out, 'final', k + '.webp'), 'w'); writeFileSync(path.join(out, 'final', k + '.gif'), 'g'); }
    return { code: 3, err: 'align exit 3' };
  };
  const puts = [];
  const storage = { put: async (key) => { puts.push(key); return { url: 'https://mm-1234.cos.ap-shanghai.myqcloud.com/' + key }; } };
  const r = await runSkillJob('skill-spintest-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake', 'highfive', 'spin'], dry: true }, new Map(), { runSet: fakeRunSet, storage });
  const sp = r.checks && r.checks.spin;
  check('I5 转圈贴边没过：checks 带 srcEdge（上 7 帧）', r.failed && r.failed.includes('spin') && sp && sp.why === 'edge' && sp.srcEdge && sp.srcEdge.top === 7 && sp.srcEdgeFrames === 7, JSON.stringify(sp));
  check('I5 缩略图传进桶 pets/skill/_rejects/<单号>-spin.jpg，checks 里是它的地址', puts.includes('pets/skill/_rejects/skill-spintest-1-spin.jpg') && /_rejects\/skill-spintest-1-spin\.jpg$/.test(sp.edgeShot || ''), JSON.stringify(puts));
  check('I5 每次出片 tries：转圈两次都是 edge；击掌第一次 gen_failed（code 1、tokens 照记）、第二次过', sp.tries.length === 2 && sp.tries.every((t) => t.why === 'edge')
    && r.checks.highfive.tries.length === 2 && r.checks.highfive.tries[0].code === 1 && r.checks.highfive.tries[0].why === 'gen_failed' && r.checks.highfive.tries[0].tokens === 49761 && r.checks.highfive.tries[1].why === '', JSON.stringify(r.checks.highfive.tries));
  check('I5 总账 = 5 次出片（第一轮 3 次含崩了的那次 + 击掌、转圈各重出 1 次）', r.tokens === 49761 + 66000 + 49761 + 49761 + 66000, String(r.tokens));
  check('I5 握手 / 击掌做成了', Object.keys(r.clips || {}).sort().join() === 'highfive,shake');
}

section('I6 gen-skill-set / gen-fullchain');
const gs = readFileSync(TOOLS + '/gen-skill-set.mjs', 'utf8');
check('I6 只有转圈用新输入（spinInputPng），别的照旧 inputPng', /'--image', k === 'spin' \? spinInputPng : inputPng/.test(gs) && /SPIN_PAD_RATIO = arg\('spin-pad-ratio', '1\.7778'\)/.test(gs) && /SPIN_PAD_TOP = arg\('spin-pad-top', '0\.15'\)/.test(gs));
check('I6 出片前先删上一次的 _seedance.json；崩了从它补 tokens；报错留关键行', /fs\.rmSync\(paid, \{ force: true \}\)/.test(gs) && /\(j && j\.tokens\) \|\| \(p && p\.tokens\) \|\| 0/.test(gs) && /err: code \? errDigest\(err\) : ''/.test(gs));
const gf = readFileSync(TOOLS + '/gen-fullchain.mjs', 'utf8');
check('I6 gen-fullchain 下载完出片就写 _seedance.json（在「③ 抠蓝」之前）', gf.indexOf("'_seedance.json'") > 0 && gf.indexOf("'_seedance.json'") < gf.indexOf("log('③ 抠蓝')"));

rmSync(work, { recursive: true, force: true });
console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
