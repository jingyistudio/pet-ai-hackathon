#!/usr/bin/env node
// 一只宠物的「会的本领」真动作切片，一条命令出齐 —— 以它【自己现有的待机】为准。
//
//   「原来的那个呼吸形态的感觉更好看……你可以帮我重新基于原来那个呼吸态的首帧的样子出一下其他三个动作吗？
//    确保它们看起来是一个完整的数字宠物的样子，而不是 4 个视频切片……后面我想要其他宠物也可以这样的批量生成技能，
//    都不会出问题，目前左右无法完整展示是不是也可以帮我修复一下」
//   09-27 那套是「另做一段待机当基准」，结果主人手机上跑的还是自己那段待机，切过去就跳；转圈侧身左右被切。
//   这个脚本把那一轮学到的全部固定下来：
//     · 出片输入＝用户待机的首帧（poster，和待机像素级同源），不是另找一张图；
//     · 输入左右加透明边成 4:3，给转身留地方（make-chroma-input 按输入尺寸压蓝底，ratio adaptive 跟着走）；
//     · 口令用通用版 prompts/skill-*-v1.md（{{KIND}} 换成小狗/小猫；身份一律「和输入图一模一样」，不写死毛色）；
//     · 出完**不走** gen-fullchain 的⑤规格化和⑥倒放（那两步按每段自己缩放、会把几段缩得不一样大），
//       直接拿抠好去边的 _defr.mov 交给 _skillset.py align：对齐待机首帧 / 放宽画布 / 贴边检查 / 去闪 / 接缝锚定 / 倒放。
//
// 用法：
//   node tools/pet-video-pipeline/gen-skill-set.mjs \
//     --idle-webp <待机 webp 的 URL 或本地路径> [--poster <首帧 png>] --kind 小狗 \
//     [--skills shake,highfive,spin] [--model doubao-seedance-2-0-mini-260615] [--res 720p] --out <目录>
//   --dry     不调模型、不花钱：用仓里 test-blue.mp4 走一遍后半段（验证管线）
//   --reuse   某段已经有 _defr.mov 就不重出（只重跑对齐，调参数时用）
//   --only spin   只出这一段（重出某一段时用；对齐仍会把已有的几段一起做）
//   --eye-box "x0,y0,x1,y1;x0,y0,x1,y1"  两只眼睛在待机首帧里的位置（眨眼检查用；不给就用身高 10%~26% 那一条带，眼睛靠下的宠物要给）
//   --seed 7      换种子重出（同口令同种子出来还是那一版；比如某段在同一处眨了眼，就换一个）
//   --fallback-model <id>  主模型下线 / 限流时 gen-fullchain 自动换的在售模型（worker 用户路径传，和 /idle 同一对）
//   出完会在 --out 下写 _gen.json：每段 { code, tokens, model }——worker 据此记花费、判哪段出片就没出来。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SEEDANCE_DEFAULT } from '../../lib/genai/model-choice.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const flag = (n) => process.argv.includes('--' + n);
const OUT = path.resolve(arg('out', path.join(here, '_skillset_out')));
const KIND = arg('kind', '小狗');
const MODEL = arg('model', SEEDANCE_DEFAULT); // 默认值统一在 lib/genai/model-choice.js（2.0-mini）
const RES = arg('res', '720p');
const DRY = flag('dry'), REUSE = flag('reuse');
const ONLY = arg('only', '');
// null＝没传（gen-fullchain 用它自己的默认兜底）；''＝明确不要兜底（管理员试模型那一单，出来的一定是那个模型）
const FALLBACK = arg('fallback-model', null);
const SPIN_DUR = Math.max(3, Math.min(10, Number(arg('spin-dur', '10')) || 10));
const SKILLS = {
  shake:    { prompt: 'skill-shake-v1',    dur: 5,  mode: 'bm',   label: '握手' },
  // 猫的击掌单独一版（2026-10-08：v1 在猫身上和握手几乎一样，都像招财猫举一只爪）→ v2 两只爪一起往前推
  highfive: { prompt: 'skill-highfive-v1', catPrompt: 'skill-highfive-cat-v2', dur: 5,  mode: 'bm',   label: '击掌' },
  // 转圈 v2 + 首尾帧（2026-10-19 晚 · 722 转圈脸变了）：口令改慢、头高度不变、背对镜头的时间尽量短；同一张输入图当首帧和尾帧（gen-fullchain --last-frame-same）。v1 留着可回退
  spin:     { prompt: 'skill-spin-v2',     dur: SPIN_DUR, mode: 'loop', label: '转圈', lastFrameSame: true },   // 有方向，不能倒放
  liedown:  { prompt: 'skill-liedown-v1',  dur: 5,  mode: 'bm:track', label: '趴下' },   // 头会往下挪：眨眼检查的眼睛框跟着头走
};
const want = arg('skills', 'shake,highfive,spin').split(',').map((s) => s.trim()).filter((s) => SKILLS[s]);
fs.mkdirSync(OUT, { recursive: true });
const log = (m) => console.error('[skill-set] ' + m);

async function fetchTo(src, dst) {
  if (/^https?:\/\//.test(src)) {
    const r = await fetch(src); if (!r.ok) throw new Error('下载失败 ' + r.status + ' ' + src);
    fs.writeFileSync(dst, Buffer.from(await r.arrayBuffer()));
  } else fs.copyFileSync(src, dst);
  return dst;
}
const py = (args) => execFileSync('python3', [path.join(here, '_skillset.py'), ...args], { stdio: ['ignore', 'pipe', 'inherit'] }).toString();

// 1) 待机 + 首帧
const idleSrc = arg('idle-webp'); if (!idleSrc) throw new Error('要 --idle-webp（这只宠物现在在用的待机 webp）');
const idleWebp = await fetchTo(idleSrc, path.join(OUT, '_idle.webp'));
const posterPath = path.join(OUT, '_poster.png');
const posterSrc = arg('poster') || (/^https?:\/\//.test(idleSrc) ? idleSrc.replace(/\.webp(\?.*)?$/, '-poster.png') : '');
let havePoster = false;
if (posterSrc) { try { await fetchTo(posterSrc, posterPath); havePoster = true; } catch (e) { log('没拿到首帧图，改从待机 webp 取第一帧：' + e.message); } }
if (!havePoster) {
  execFileSync('python3', ['-c', `from PIL import Image; im=Image.open(${JSON.stringify(idleWebp)}); im.seek(0); im.convert('RGBA').save(${JSON.stringify(posterPath)})`]);
}
log('待机首帧就位：' + posterPath);
// 2) 左右加透明边成 4:3 → 出片输入
const inputPng = path.join(OUT, '_input_4x3.png');
log('输入图：' + py(['pad', '--in', posterPath, '--out', inputPng, '--ratio', arg('pad-ratio', '1.3333')]).trim());
// 2b) 转圈单独一张：更宽（16:9）+ 顶上多留空（2026-10-19）——图图（柯基、身子长）转圈两次都是 edge（出片那一步身子出了画面），
//   722 一次就过；4:3 输入顶上只有 11% 的空。宠物在输入里变小、四周有地方转；对齐时照样缩回待机身高、脚对回原处，成品不变。
//   别的三个动作照旧用上面那张（它们没这个毛病，别跟着改）。
const SPIN_PAD_RATIO = arg('spin-pad-ratio', '1.7778');
const SPIN_PAD_TOP = arg('spin-pad-top', '0.15');
let spinInputPng = inputPng;
if (want.includes('spin') && (!ONLY || ONLY === 'spin')) {
  spinInputPng = path.join(OUT, '_input_spin.png');
  log('转圈输入图：' + py(['pad', '--in', posterPath, '--out', spinInputPng, '--ratio', SPIN_PAD_RATIO, '--top', SPIN_PAD_TOP]).trim());
}
// 3) 口令：{{KIND}} 换好写进输出目录
const pdir = path.join(OUT, '_prompts'); fs.mkdirSync(pdir, { recursive: true });
for (const k of want) {
  const pf = (KIND === '小猫' && SKILLS[k].catPrompt) ? SKILLS[k].catPrompt : SKILLS[k].prompt;
  const md = fs.readFileSync(path.join(here, 'prompts', pf + '.md'), 'utf8').replaceAll('{{KIND}}', KIND);
  fs.writeFileSync(path.join(pdir, k + '.md'), md);
}
// 4) 并行出片（每段一个 gen-fullchain，关倒放；我们只要它的 _defr.mov）
const runOne = (k) => new Promise((resolve) => {
  const dir = path.join(OUT, k);
  if (ONLY && ONLY !== k) return resolve({ k, skipped: 'only' });
  if (REUSE && fs.existsSync(path.join(dir, '_defr.mov'))) return resolve({ k, skipped: 'reuse' });
  const a = [path.join(here, 'gen-fullchain.mjs'), '--image', k === 'spin' ? spinInputPng : inputPng, '--prompt-file', path.join(pdir, k + '.md'),
    '--res', RES, '--dur', String(SKILLS[k].dur), '--no-boomerang', '--out', dir];
  if (DRY) a.push('--blue-mp4', path.join(here, 'test-blue.mp4')); else { a.push('--model', MODEL); if (FALLBACK != null) a.push('--fallback-model', FALLBACK); }
  if (arg('seed')) a.push('--seed', arg('seed'));
  if (SKILLS[k].lastFrameSame && !process.argv.includes('--no-last-frame')) a.push('--last-frame-same'); // --no-last-frame：对照实验时关掉
  log(`出片 ${SKILLS[k].label}（${k}）${DRY ? '【dry，不花钱】' : MODEL + ' ' + RES + ' ' + SKILLS[k].dur + 's'}`);
  const paid = path.join(dir, '_seedance.json'); // gen-fullchain 出片一成功就写的「花了多少」（见那边 2026-10-19 注释）；先删掉上一次的，免得重出没成也算一次
  try { fs.rmSync(paid, { force: true }); } catch (e) { /* 没有就算了 */ }
  const cp = spawn('node', a, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  cp.stdout.on('data', (d) => { out += d; }); cp.stderr.on('data', (d) => { err += d; if (err.length > 1e6) err = err.slice(-5e5); });
  cp.on('close', (code) => {
    const last = out.trim().split('\n').pop() || '';
    let j = null; try { j = JSON.parse(last); } catch (e) {}
    // 出片花了钱、后面哪一步崩了：最后一行 JSON 没出来，tokens 从 _seedance.json 补（10-19 722：击掌第一次抠蓝 exit 1，少记一次）
    let p = null; if (!(j && j.tokens)) { try { p = JSON.parse(fs.readFileSync(paid, 'utf8')); } catch (e) {} }
    resolve({ k, code, tokens: (j && j.tokens) || (p && p.tokens) || 0, model: (j && j.model) || (p && p.model), err: code ? errDigest(err) : '' });
  });
});
// 子进程报错只留尾巴，会把真正那句（Traceback / ffmpeg / python 的报错）截掉——10-19 722 抠蓝那次就只剩 Node 的调用栈。
//   先挑关键行（最多 12 行），再补最后 700 字。
function errDigest(s) {
  const t = String(s || '');
  const key = t.split('\n').filter((l) => /Traceback|Error|error|失败|SIGSEGV|returncode|Killed|No such file|Errno/.test(l)).slice(0, 12).map((l) => l.slice(0, 200)).join('\n');
  return (key ? key + '\n…\n' : '') + t.slice(-700);
}
const results = await Promise.all(want.map(runOne));
// 每段出片结果落盘（worker 读它记花费 / 判哪段没出来）。--only 重出时只更新那一段，别的保留上次的。
try {
  const gp = path.join(OUT, '_gen.json');
  const prev = fs.existsSync(gp) ? JSON.parse(fs.readFileSync(gp, 'utf8')) : {};
  // err：这段出片没跑通时那几句关键报错（worker 据此认出「火山欠费」之类、不再重出；2026-10-19）
  for (const r of results) if (!r.skipped) prev[r.k] = { code: r.code, tokens: r.tokens || 0, model: r.model || (DRY ? 'dry' : MODEL), ...(r.code ? { err: String(r.err || '').slice(0, 600) } : {}) };
  fs.writeFileSync(gp, JSON.stringify(prev, null, 1));
} catch (e) { log('写 _gen.json 失败：' + e.message); }
for (const r of results) {
  if (r.skipped) log(`${r.k}：跳过（${r.skipped}）`);
  else if (r.code) { log(`🔴 ${r.k} 出片失败：\n${r.err}`); }
  else log(`${r.k}：好了 · ${r.model || 'dry'} · tokens ${r.tokens || 0}`);
}
// 5) 对齐待机 / 放宽画布 / 贴边检查 / 去闪 / 锚定 / 倒放 / 出 webp gif + 白底连播
const clips = want.filter((k) => fs.existsSync(path.join(OUT, k, '_defr.mov'))).map((k) => `${k}=${path.join(OUT, k, '_defr.mov')}:${SKILLS[k].mode}`).join(',');
if (!clips) throw new Error('一段都没出来');
const final = path.join(OUT, 'final');
// 有帧被切到时 _skillset.py 退出码 3：照样把报告打出来，再把退出码传出去（批量跑时据此挑出要重出的）
const r = spawnSync('python3', [path.join(here, '_skillset.py'), 'align', '--ref', posterPath, '--clips', clips, '--outdir', final,
  '--canvas-ratio', arg('canvas-ratio', '1.25'), '--anchor', arg('anchor', '5'), '--preview-idle', idleWebp,
  ...(arg('eye-box') ? ['--eye-box', arg('eye-box')] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
console.log(String(r.stdout || '').trim());
process.exit(r.status || 0);
