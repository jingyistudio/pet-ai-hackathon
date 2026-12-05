#!/usr/bin/env node
// 图生视频 全链路（参数化）：形象图 → 压蓝底 → Seedance(model) → 抠蓝 → 去边 → 规格化 → boomerang 绝对无缝 → VAP 左RGB右alpha。
// 用法: node gen-fullchain.mjs --image <png> --model <seedance-id> [--res 480p] [--dur 5] [--out <dir>] [--no-boomerang]
// 末行输出 JSON: {webp, gif, vap, mov, webm, poster, tokens, model, res, dur}（供后端/对比台解析）。
//   webp = 透明动画(iOS 端) / gif = 透明动画(安卓端，webp 在安卓不动) —— app 端按平台选(petMedia.pickAnim)；
//   vap = 旧 xr-frame 格式，已弃用保留兼容。
//   ✅ 适合【对称动作】：待机呼吸、抬爪握手、击掌——倒放和正放长得一样，看不出来。
//   🔴 **不适合【有方向的动作】**：转圈、扑跳、走路——倒放＝"转过去又倒着转回来"，一眼假。
//      这类动作传 `--no-boomerang`，并且口令里必须自己写「转满一整圈回到起点、最后一帧与第一帧完全相同」，
//      出来之后**逐像素真比首尾两帧**（别拿 boomerang 那条"首尾必然相同"当通过依据——那只是算术结果）。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// worker 镜像整个 COPY lib/（见 Dockerfile.petvideo），这条 import 在容器里也在；本机 CLI 跑也一样能读到。
import { shouldFallbackModel, fallbackReason } from '../../lib/seedance-fallback.js';
import { SEEDANCE_DEFAULT } from '../../lib/genai/model-choice.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const loadEnv = (p) => { const o = {}; if (!fs.existsSync(p)) return o; for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const s = l.split('#')[0].trim(); if (!s) continue; const i = s.indexOf('='); if (i < 0) continue; o[s.slice(0, i).trim()] = s.slice(i + 1).trim(); } return o; };

// 环境变量来源：优先 .env.local 文件(本地 CLI)，回退 process.env(云托管 worker 容器注入)。
const fileEnv = loadEnv(path.join(repoRoot, '.env.local'));
const env = (k) => (fileEnv[k] != null ? fileEnv[k] : process.env[k]);
const KEY = env('ARK_API_KEY'), BASE = env('ARK_BASE_URL') || 'https://ark.cn-beijing.volces.com/api/v3';
if (!KEY) throw new Error('缺 ARK_API_KEY');
const IMG = arg('image', path.join(repoRoot, '参考/golden/images/02-mimi角色金标准·透明精细毛绒.png'));
// 测试模式 --blue-mp4 <path>：跳过①压蓝底 ②Seedance，直接复用已有蓝幕视频跑后期处理(零 Seedance 成本验证管线)。
const BLUE_MP4 = arg('blue-mp4');
const MODEL = arg('model'); if (!MODEL && !BLUE_MP4) throw new Error('需 --model <seedance-id>');
// 兜底模型：主模型被火山下线/限流时自动改用它，用户端不至于当场坏（2026-08-12 加；09-22 补限流）。
//   但 1.5-pro 已是 Retiring(下线中)——「下线中」这段火山会先把它的调用次数压到几乎为 0(第一发就 429)，
//   真关停前反而先被限流卡死，所以自动退路不能只认「模型没了」(404)，判断见 lib/seedance-fallback.js。
//   传 --fallback-model '' 可关掉。
const FALLBACK = arg('fallback-model', SEEDANCE_DEFAULT); // 2.0-mini（lib/genai/model-choice.js）；和 --model 一样时不兜底
const RES = arg('res', '480p'), DUR = arg('dur', '5');
// 有方向的动作（转圈等）必须关掉倒放，见抬头第 7 行。默认仍是开着，不影响线上 worker 的行为。
const NO_BOOMERANG = process.argv.includes('--no-boomerang');
// --last-frame-same（2026-10-19 · 转圈）：同一张输入图同时当首帧（role first_frame）和尾帧（role last_frame）。
//   为什么：转圈转过去看不见脸以后，模型转回来会重新「编」一张脸（722 那段嘴更咧、眼睛形状变了）；给了尾帧＝逼它最后回到原来那张脸、原来的坐姿。
//   火山文档（创建视频生成任务 1520757）：Seedance 2.0 系列（含 mini）支持首尾帧；首尾帧和多参考图（reference_image）「不可混用」，所以只用首尾帧。
//   花费：官方计价是按输出的分辨率 × 时长算 token（480p 16:9 5 秒官方例子 ¥1.16），文档没写输入图另算——按此推断首尾帧不多收钱。
const LAST_FRAME_SAME = process.argv.includes('--last-frame-same');
//   宠物身上跟幕布同色的地方（蓝眼睛、形象图左边那条紫色轮廓光）会一起被抠透明。auto＝按形象图挑抠得最少的那个
//   （pipeline/pick-chroma.py：先比眼睛 / 毛色所在的身子里面，再比轮廓边；只在蓝 / 绿里挑，despill 只认这两种）。
//   抠背景那一步（key-chroma.py）本来就是取视频四角的颜色当色键，不用跟着改。
//   🔴 默认仍是蓝幕（2026-11-07 v135 上线后测试猫没过，当天退回）：绿幕喂给 Seedance 1.0-pro-fast，中间几帧它把绿底当草地、
//   整片画成户外风景（树、草地、田野），口令里「背景保持不变、不更换」也挡不住，抠图找不到绿色→风景整片留下。蓝底跑了几个月没出过这事。
//   auto 留着备用：显式 --screen auto 或云托管 CHROMA_SCREEN=auto 才走；蓝眼睛的宠物另想办法（抠完补回被身子围住的小洞），见 PROJECT_STATUS 避坑。
const SCREEN = arg('screen', env('CHROMA_SCREEN') || 'blue');
const SCREEN_HEX = { blue: '#0047BB', green: '#00B140' };
let screenPick = null; // 末行 JSON 带上：这一段用的什么幕布、为什么
const OUT = arg('out', path.join(here, '_fullchain_out'));
const SCENE = arg('scene', path.join(repoRoot, 'assets/home-bg-layer-v4.png'));
fs.mkdirSync(OUT, { recursive: true });
const FF = execSync('python3 -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"').toString().trim();
const PY = (s) => execSync(s, { stdio: 'inherit' });
const log = (m) => console.error('[fullchain] ' + m);

// 口令文件可选（默认 idle 待机）。互动切片传 --prompt-file video-nuzzle-v3 / video-bounce-v3 / video-tilt-v3，
// 它们的 ```text``` 段是通用中文动作描述，Seedance 直接可用，且都写明"末帧=首帧、无缝接回待机"。
const PROMPTFILE = arg('prompt-file', 'video-idle-seedance-v1');
// 也收一个绝对路径的 .md（2026-09-29 · gen-skill-set.mjs 按宠物把 {{KIND}} 换好后写到临时目录再传进来）
const md = fs.readFileSync(path.isAbsolute(PROMPTFILE) && PROMPTFILE.endsWith('.md') ? PROMPTFILE : path.join(here, 'prompts/' + PROMPTFILE + '.md'), 'utf8');
const idle = md.match(/```text\s*([\s\S]*?)```/)[1].trim();
// 种子默认 42（线上 worker 行为不变）；重出同一段时换一个（同口令同种子＝出来还是那一版，比如又在同一个位置眨眼）
//   ⚠️ 2026-10-19 核官方 API 文档：seed 只列了 Seedance 1.0 pro / 1.0 pro fast 支持，2.0-mini 不在里面——在 2.0-mini 上多半被忽略，
//   每次出片本来就是随机的，「换种子重出」照样会出不一样的片，只是「同种子出来还是那一版」这条在 2.0-mini 上不成立。
const SEED = arg('seed', '42');
const TEXT = `${idle} --resolution ${RES} --duration ${DUR} --ratio adaptive --seed ${SEED}`;

// 1) 压蓝底 + 缩 1024 jpeg → base64  /  2) Seedance i2v → _blue.mp4
//   测试模式(--blue-mp4)：跳过①② 直接复用已有蓝幕视频，零 Seedance 成本验证后期处理管线。
const blueMp4 = path.join(OUT, '_blue.mp4');
let tok = 0;
let usedModel = MODEL; // 实际用的模型（走兜底会被改写）；声明在 if/else 外，末行 JSON 要读它
if (BLUE_MP4) {
  log('①② 跳过（测试模式：复用已有蓝幕视频，不调 Seedance、不花钱）');
  fs.copyFileSync(BLUE_MP4, blueMp4);
} else {
  if (SCREEN === 'auto') {
    try {
      const out = execSync(`python3 ${JSON.stringify(path.join(here, 'pipeline/pick-chroma.py'))} ${JSON.stringify(IMG)}`).toString().trim().split('\n').pop();
      screenPick = JSON.parse(out);
    } catch (e) {
      // 挑色那一步出错不该拦住出片：退回线上一直在用的蓝幕，日志留一句
      log('⚠️ 挑幕布颜色失败，退回蓝幕：' + ((e && e.message) || e).toString().slice(0, 200));
      screenPick = { screen: 'blue', hex: SCREEN_HEX.blue, note: 'pick_failed' };
    }
  } else {
    screenPick = { screen: SCREEN, hex: SCREEN_HEX[SCREEN] || SCREEN, note: 'forced' };
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(String(screenPick.hex || ''))) screenPick = { screen: 'blue', hex: SCREEN_HEX.blue, note: 'bad_screen:' + SCREEN };
  log(`① 压幕布输入：${screenPick.screen} ${screenPick.hex}` + (screenPick.hit ? `（会被抠掉的像素 蓝 ${screenPick.hit.blue} / 绿 ${screenPick.hit.green}，身子里面 蓝 ${screenPick.inner.blue} / 绿 ${screenPick.inner.green}）` : (screenPick.note ? `（${screenPick.note}）` : '')));
  const blueIn = path.join(OUT, '_in_blue.png'); // 文件名沿用（下游只认路径），颜色可能是绿幕
  PY(`python3 ${JSON.stringify(path.join(here, 'pipeline/make-chroma-input.py'))} ${JSON.stringify(IMG)} ${JSON.stringify(blueIn)} "${screenPick.hex}"`);
  const blueJpg = path.join(OUT, '_in_blue_1024.jpg');
  execSync(`"${FF}" -y -i ${JSON.stringify(blueIn)} -vf scale=1024:-1 ${JSON.stringify(blueJpg)}`, { stdio: 'inherit' });
  const imgUrl = 'data:image/jpeg;base64,' + fs.readFileSync(blueJpg).toString('base64');

  log(`② Seedance ${MODEL} ${RES}/${DUR}s${LAST_FRAME_SAME ? '（首尾帧同一张）' : ''}`);
  const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  // 三处 fetch 都加 per-request 超时(AbortSignal):防某次连接黑洞(火山慢/TCP 挂死)让子进程无限阻塞、
  //   只能等 worker 15min 父杀,用户白等一场。
  // generate_audio:false 只认顶层字段（写进 TEXT 末尾的 --generate_audio false 会静默失效，仍出带音轨的片）。
  //   我们全链路只取画面（后续抠图转透明 webp/gif），有声档单价是无声的 2 倍 → 一律关掉。见 provider.js 同处注释。
  const createTask = async (model) => {
    const content = LAST_FRAME_SAME
      ? [{ type: 'text', text: TEXT }, { type: 'image_url', image_url: { url: imgUrl }, role: 'first_frame' }, { type: 'image_url', image_url: { url: imgUrl }, role: 'last_frame' }]
      : [{ type: 'text', text: TEXT }, { type: 'image_url', image_url: { url: imgUrl } }];
    const r = await fetch(`${BASE}/contents/generations/tasks`, { method: 'POST', headers: H, body: JSON.stringify({ model, generate_audio: false, content }), signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    return { id: j?.id, status: r.status, code: j?.error?.code || '', msg: j?.error?.message || '' };
  };
  // 【模型没了 / 被限流 / 服务端抖动】才兜底，别的错一律不重试——判断收在 lib/seedance-fallback.js
  //   （2026-09-22 前只认「模型没了」404；「下线中」的模型会先被限流，那时永远轮不到兜底，见该文件抬头）。
  //   图不合规/参数错 都【不能】走兜底 —— 那些换个模型同样失败，只会白花第二次钱。与 provider.js 共用同一份判断。
  let cj = await createTask(MODEL);
  if (!cj.id && shouldFallbackModel(cj) && FALLBACK && FALLBACK !== MODEL) {
    log(`⚠️ 主模型 ${MODEL} ${fallbackReason(cj)}(${cj.status} ${cj.code}) → 自动改用兜底 ${FALLBACK} 重试一次`);
    usedModel = FALLBACK;
    cj = await createTask(FALLBACK);
  }
  // 状态码和错误码一起写进报错（2026-10-19）：worker 据此在每段的出片记录里标 status（欠费 / 限流 / 内容拦截分得清）
  if (!cj.id) throw new Error(`seedance: HTTP ${cj.status} ${cj.code || ''} ${cj.msg || ''}`.replace(/\s+/g, ' ').trim());
  if (usedModel !== MODEL) log(`✅ 兜底模型 ${usedModel} 建任务成功（主模型 ${MODEL} 出问题了，去火山 GET /models 查状态）`);
  let vurl;
  // 120×5s=10min 轮询预算 < worker 15min 父杀,给下载留足余量(防慢任务下载途中被 SIGKILL,表现成偶发超时)。
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    let pj;
    try { pj = await (await fetch(`${BASE}/contents/generations/tasks/${cj.id}`, { headers: H, signal: AbortSignal.timeout(30000) })).json(); }
    catch (e) { log('轮询第' + i + '次失败,继续:' + (e?.message || e)); continue; } // 单次网络抖动不整个失败
    if (pj.status === 'succeeded') { vurl = pj.content?.video_url; tok = pj.usage?.total_tokens; break; }
    if (pj.status === 'failed') throw new Error(`seedance failed: ${pj?.error?.code || ''} ${pj?.error?.message || ''}`.replace(/\s+/g, ' ').trim());
  }
  if (!vurl) throw new Error('seedance 轮询超时');
  fs.writeFileSync(blueMp4, Buffer.from(await (await fetch(vurl, { signal: AbortSignal.timeout(60000) })).arrayBuffer()));
  // 出片的钱这一刻就花掉了：先把花了多少落一份（2026-10-19）。以前只在最后一行 JSON 里报 tokens，后面抠蓝 / 去边哪一步崩了，
  //   这次的钱就没人记（10-19 722 那单：击掌第一次出片成功、抠蓝那步 exit 1，记账少了一次）。gen-skill-set 读它兜底。
  try { fs.writeFileSync(path.join(OUT, '_seedance.json'), JSON.stringify({ tokens: tok || 0, model: usedModel })); } catch (e) { /* 记不上不影响出片 */ }
}

// 3) 抠蓝 → 4) 去边 → 5) 规格化
//   ⚠️ key-chroma 用 --keep-corner 跳过它内部的 drawbox 清角:Debian ffmpeg5.1 的 drawbox(color@0:t=fill:replace=1)
//     会 SIGSEGV 崩(2026-06-26 矩阵诊断坐实,#4「全滤镜去掉drawbox」通过)。
//   ⚠️ 不清右下角:Seedance 生成的视频右下角【没有水印】(清角是早期给可灵留的),清了反而吃掉宠物尾巴/身体
//     (2026-06-26 真机发现猫尾被抠)。故 defringe 不传 br、key-chroma 也 --keep-corner → 全程不清角。
log('③ 抠蓝');
PY(`python3 ${JSON.stringify(path.join(here, 'pipeline/key-chroma.py'))} ${JSON.stringify(blueMp4)} ${JSON.stringify(path.join(OUT, '_keyed.mov'))} --keep-corner`);
//   颜色用抠之前的原色。腿缝 / 胳膊和身子之间的空隙是幕布色（有影子只会更暗）→ 不补。判断见 pipeline/fill-eye-holes.py。
//   云托管 CHROMA_FILL=0 可关；这一步出错不拦出片，退回没补的那份。
let keyedMov = path.join(OUT, '_keyed.mov');
let fillStats = null;
if (env('CHROMA_FILL') !== '0') {
  try {
    const filled = path.join(OUT, '_keyed_fill.mov');
    const out = execSync(`python3 ${JSON.stringify(path.join(here, 'pipeline/fill-eye-holes.py'))} ${JSON.stringify(keyedMov)} ${JSON.stringify(blueMp4)} ${JSON.stringify(filled)}`).toString().trim().split('\n').pop();
    fillStats = JSON.parse(out);
    keyedMov = filled;
    log(`③b 补眼珠：补了 ${fillStats.holesFilled} 个洞 / ${fillStats.pxFilled} 像素（${fillStats.frames} 帧；幕布色空隙没补 ${fillStats.holesSkippedScreen}、太大没补 ${fillStats.holesSkippedBig}）${fillStats.note ? '（' + fillStats.note + '）' : ''}`);
  } catch (e) {
    log('⚠️ 补眼珠那一步失败，用没补的那份接着做：' + ((e && e.message) || e).toString().slice(0, 200));
  }
}
log('④ 去边 defringe');
PY(`python3 ${JSON.stringify(path.join(here, 'pipeline/defringe-alpha-video.py'))} ${JSON.stringify(keyedMov)} ${JSON.stringify(path.join(OUT, '_defr'))} 24 2`);
log('⑤ 规格化');
PY(`python3 ${JSON.stringify(path.join(here, 'pipeline/normalize-alpha-video.py'))} ${JSON.stringify(path.join(OUT, '_defr.mov'))} ${JSON.stringify(path.join(OUT, 'idle'))} 600 0.84 0.90 0.06`); // 主体高占比 0.76→0.84:真机反馈视频里的猫偏小,调大一点

// 6) boomerang 绝对无缝循环（正放+倒放，末帧=首帧 → 0% 接缝）——透明 idle.mov / idle.webm 原地处理
if (NO_BOOMERANG) log('⑥ 跳过 boomerang（--no-boomerang：有方向的动作，倒放会变成"倒着转回来"）— 首尾能不能接上，全靠口令自己转满一圈');
else log('⑥ boomerang 绝对无缝（正放+倒放）');
const boomerang = (file, codecArgs) => {
  if (NO_BOOMERANG) return;
  const ext = path.extname(file);
  const tmp = file.slice(0, -ext.length) + '_bm' + ext;
  execSync(`"${FF}" -y -i ${JSON.stringify(file)} -filter_complex "[0:v]reverse[r];[0:v][r]concat=n=2:v=1[v]" -map "[v]" ${codecArgs} ${JSON.stringify(tmp)}`, { stdio: 'inherit' });
  fs.renameSync(tmp, file);
};
const movPath = path.join(OUT, 'idle.mov');
boomerang(movPath, '-c:v qtrle -pix_fmt argb');                                                    // 透明 iOS/微信WebView(QTRLE alpha)；qtrle 透明只认 argb,显式指定(旧版 ffmpeg5.1 不自动转 rgba)
boomerang(path.join(OUT, 'idle.webm'), '-c:v libvpx-vp9 -pix_fmt yuva420p -auto-alt-ref 0 -b:v 0 -crf 30');           // 透明 Chromium/H5（VP9 alpha）

// 7) 输出 xr-frame 透明视频格式：左半=RGB(直通原色) + 右半=alpha遮罩 的普通 H.264 MP4（小程序 xr-frame video-tsbs 材质用，可硬解）
//    ⚠️ 边缘正确性(2026-06-18 审查+3/3对抗验证确认)：左半必须存【直通原色 C】，不能 overlay 到黑底(那会得 C×a 预乘)。
//    着色器是直通(vec4(C,a)) + xr-frame 默认 SRC_ALPHA 混合 → 需源即直通，否则边缘二次乘 alpha 变 C×a² → 毛发边发黑暗光晕。
//    做法：rgba→yuv420p 直接丢 alpha 通道 = 左半逐字保留【直通原色 C】(含去边补色，bilinear 采样不发黑)；不 overlay 黑底(否则又得 C×a)。
log('⑦ VAP 左RGB(直通)右alpha（旧 xr-frame 用，已弃用，保留兼容）');
const vapMp4 = path.join(OUT, 'idle-vap.mp4');
execSync(`"${FF}" -y -i ${JSON.stringify(movPath)} -filter_complex "[0:v]fps=24,format=rgba,split[a1][a2];[a1]format=yuv420p[L];[a2]alphaextract,format=yuv420p[R];[L][R]hstack=inputs=2,format=yuv420p[v]" -map "[v]" -c:v libx264 -pix_fmt yuv420p -profile:v baseline -movflags +faststart -map_metadata -1 ${JSON.stringify(vapMp4)}`, { stdio: 'inherit' });

// ⑧ 透明动画 WebP —— 【app 端主显示格式】。小程序/H5 用 <image webp="{{true}}" src=https://…> 直接显示：
//    8位软 alpha(毛发边柔和)、iOS14+ 原生支持动画 webp、无需 WebGL/视频/点击解锁。取代脆弱的 xr-frame 方案。
//    与 mov/webm 同源(透明 idle.mov)。fps12 / 600px(母版同尺寸,retina 屏更清晰) / q70 / 约 0.4MB，云端 HTTPS 加载并缓存。
//    ⚠️ 360px 在 3x retina 上被放大 3× → 边缘糊/像马赛克(真机发现);提到 600px(=normalize 母版原尺寸,不再下采样)+ q70 减压缩块。
log('⑧ 透明动画 WebP（app 端主显示格式 · iOS）');
const webpOut = path.join(OUT, 'idle.webp');
execSync(`"${FF}" -y -i ${JSON.stringify(movPath)} -vf "fps=12,scale=600:-1:flags=lanczos,format=rgba" -c:v libwebp_anim -loop 0 -lossless 0 -q:v 70 -compression_level 6 -an ${JSON.stringify(webpOut)}`, { stdio: 'inherit' });

// ⑨ 透明动画 GIF —— 【安卓端】用。⚠️ 动画 webp 在安卓微信只显示第一帧(不动)，故安卓回退 GIF(1位硬透明,两端都能动)。
//    前端按平台选：iOS→webp / 安卓→gif（见 miniprogram/utils/petMedia.js pickAnim）。
//       改成 400 宽 + gifsicle 轻度有损（约 2MB，和原来 1.7MB 差不多大）；worker 镜像没装 gifsicle 时退回老的 256 宽（不带有损会到 3MB+）。
log('⑨ 透明动画 GIF（安卓端 <image> 兜底）');
const gifOut = path.join(OUT, 'idle.gif');
const GIFSICLE = ['/usr/bin/gifsicle', '/usr/local/bin/gifsicle', path.join(repoRoot, 'node_modules/gifsicle/vendor/gifsicle')].find((p) => fs.existsSync(p));
const gifPx = GIFSICLE ? 400 : 256;
execSync(`"${FF}" -y -i ${JSON.stringify(movPath)} -vf "fps=8,scale=${gifPx}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=reserve_transparent=1:stats_mode=diff[p];[s1][p]paletteuse=alpha_threshold=128:dither=bayer:bayer_scale=4" -loop 0 ${JSON.stringify(gifOut)}`, { stdio: 'inherit' });
if (GIFSICLE) { execSync(`"${GIFSICLE}" -O3 --lossy=30 ${JSON.stringify(gifOut)} -o ${JSON.stringify(gifOut + '.t')}`, { stdio: 'inherit' }); fs.renameSync(gifOut + '.t', gifOut); }

// 末行 JSON 给后端解析。webp(iOS)+gif(安卓) = app 端透明动画双格式（worker 须存二者，轮询结果回 idleWebp + idleGif）。
//   model = 这一条【实际】用的模型（走了兜底就是兜底那个），别回填成请求时想用的那个。
console.log(JSON.stringify({ webp: webpOut, gif: gifOut, vap: vapMp4, mov: movPath, webm: path.join(OUT, 'idle.webm'), poster: path.join(OUT, 'idle-poster.png'), tokens: tok, model: usedModel, res: RES, dur: DUR, screen: screenPick ? screenPick.screen : 'test', fill: fillStats ? { holes: fillStats.holesFilled, px: fillStats.pxFilled } : null }));
