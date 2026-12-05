// 透明会动名片 · 加工 worker（微信云托管独立服务）。
// 为什么独立：跑 gen-fullchain 需 python+ffmpeg+长任务(Seedance i2v ~分钟级)，API 容器(纯 node)跑不了。
// 做什么：图(用户形象图) → 蓝幕Seedance → 抠蓝/去边/规格化/boomerang → 透明 idle.webp + idle.gif → 传 COS → 回 URL。
// 接口：
//   GET  /healthz                  → {status:'ok'}（云托管探活，不碰重活）
//   POST /idle   {imageUrl}        → {jobId}（立即返回，后台异步跑）
//   GET  /idle?jobId=xxx           → {status:running|succeeded|failed, idleWebp?, idleGif?, error?}
//   POST /regif {src}              → {jobId}  把一段已有的待机清楚版 webp 重压成高清安卓版 gif（不花出片钱，2026-09-30）
//   GET  /regif?jobId=xxx          → {status, gif?, error?}
//   POST /skill {idleWebp, poster?, kind, skills[]} → {jobId}  本领动作片（2026-10-08 技能动画批，见 skill-job.mjs）
//   GET  /skill?jobId=xxx          → {status, clips?:{shake:{webp,gif}}, failed?:[...], checks?, tokens?, error?}
// 环境变量：ARK_API_KEY(Seedance,必填)、SEEDANCE_MODEL(默认 2.0-mini)、存储 STORAGE_*(同 API 容器)、PORT(默认80)。
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import storage from '../../lib/storage/provider.js';
import { regifSource } from './regif-src.mjs';
import { runSkillJob, ourPetMedia, SKILL_KEYS } from './skill-job.mjs';
import { pingBackend } from './skill-ping.mjs';
import { createJobStore, memSnapshot } from './job-state.mjs';
import { randomBytes } from 'node:crypto';
import { SEEDANCE_DEFAULT, pickVideoModel } from '../../lib/genai/model-choice.js';
import { ourPetImage } from '../../lib/pet-image-src.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GEN = path.join(HERE, 'gen-fullchain.mjs');
const REGIF = path.join(HERE, 'regif.py');
const TEST_BLUE = path.join(HERE, 'test-blue.mp4'); // 打包的小蓝幕视频：/idle-test 用它跑后期处理验证管线(零 Seedance)
const PORT = Number(process.env.PORT) || 80;
// 🔴 改这一行【不足以】换线上模型：云托管这个服务上设了环境变量 SEEDANCE_MODEL，它会盖掉这里的默认值。
//    换模型必须【两步都做】：① 改这行(给本地/没配变量的环境用) ② 去云托管 worker 服务设置里改 SEEDANCE_MODEL。
//    只改代码 = 线上照旧跑老模型，且没有任何报错提示（历史上踩过）。
//   每条呼吸都要先白撞它一下、再靠下面的兜底换成 2.0-mini。10-19 /healthz 看到线上 model 仍是 1.5-pro——
//   要么云托管设了 SEEDANCE_MODEL=1.5-pro、要么没设走了这里的老默认；/healthz 的 modelFrom 会说是哪一种（env / default）。
const MODEL = process.env.SEEDANCE_MODEL || SEEDANCE_DEFAULT;
// ⚠️ 但 1.5-pro 已是 Retiring(下线中)——「下线中」这段火山会先把它的调用次数压到几乎为 0(2026-09-22 复查
//   /models 仍是 Retiring)，真关停之前反而先被限流卡死 → 留一条自动退路：
//   gen-fullchain 建任务时若报「模型不存在/无权限」(404) 或「被限流」(429) 或服务端抖动(5xx)，
//   自动改用这个在售模型重试一次，用户端无感（判断收在 lib/seedance-fallback.js，2026-09-22 前只认 404）。
//   (2.0-mini 已于 2026-08-12 实拍验证：画质/时长/token 与 1.5-pro 无差)
const FALLBACK_MODEL = process.env.SEEDANCE_FALLBACK_MODEL || SEEDANCE_DEFAULT; // 和主模型一样时 gen-fullchain 不兜底
// 做成动作用哪个模型：默认 gen-skill-set 自己的默认（同 SEEDANCE_DEFAULT），要换单独设 SEEDANCE_MODEL_SKILL（skill-job.mjs）。
const SKILL_MODEL = process.env.SEEDANCE_MODEL_SKILL || SEEDANCE_DEFAULT;
const JOB_TIMEOUT_MS = 15 * 60 * 1000; // 单只生成上限 15 分钟
// 代码版本标记：每次改 worker/管线就 bump。重建后 curl /healthz 看 version=这个值 → 确认线上确实是最新代码
//   (杜绝"重建了但跑的还是旧代码"的盲区:之前 argb 修复推了但构建没生效,白测好几轮)。
const VERSION = 'trial-wl-2026-11-16';
// 旧注释： // const VERSION = 'chroma-2026-11-07b'; // 2026-11-07 晚：幕布默认退回蓝幕（绿幕上线后第一只测试猫中间几帧被画成户外风景，抠不掉）；挑色只在 --screen auto / CHROMA_SCREEN=auto 时用。上一版 chroma-2026-11-07
// 旧注释： // const VERSION = 'skill-2026-10-19c'; // 2026-10-19 晚：转圈改首尾帧（同一张输入图当首帧和尾帧，gen-fullchain --last-frame-same）+ 转圈口令 v2（慢、头高度不变、背对镜头那一下尽量短）；视觉判断从只看中间一帧改成看多帧（转圈看 7 成 / 8.5 成 / 最后一帧，正放倒放的看 3 成 / 5 成，任何一帧不过就算没过）。上一版 skill-2026-10-19b
// 旧注释： // const VERSION = 'skill-2026-10-19b'; // 2026-10-19 下午：做完一单回调后台 /api/skill/ping（skill-ping.mjs）；转圈单独 16:9 + 顶上多留空的输入；贴边记哪一边几帧 + 碰边那一帧缩略图进桶 pets/skill/_rejects/；每段每次出片 tries；出片花了钱就先记账（_seedance.json）；报错留关键行；视觉判断 403 / 429 / 5xx 再问一次、判不了带状态码和回包前 200 字；火山欠费（AccountOverdue / 欠费）这一单不再重出、剩下的段判 account_overdue、结局带 alert；/idle 只认我们桶里的宠物形象图（lib/pet-image-src.js）；默认视频模型 1.5-pro → 2.0-mini、/healthz 报模型名和来源、管理员这一单换模型（/idle、/skill 收 model，白名单 lib/genai/model-choice.js）、每段每次出片失败带状态码 + 报错前 200 字（同一批没部署过，号不另加）。上一版 skill-2026-10-19
// 旧注释： // const VERSION = 'skill-2026-10-19'; // 2026-10-19：「做成动作」对齐那一步不再 import cv2（镜像里没有 OpenCV，上线以来每段都 no_output）→ numpy 等价写法；no_output 不再换种子重出；出片子进程退出码 + stderr 尾巴进结局 diag（桶文件 + [skill] 日志）。上一版 skill-2026-10-18b
// 旧注释： // const VERSION = 'skill-2026-10-18b'; // 2026-10-18 晚：技能单状态落桶（pets/skill/_jobs/<单号>.json：单号 / 状态 / 步骤 / 时间戳 / 成品地址）+ 心跳 + 问进度落到另一台时读桶（扩容 / 重启不再 404）+ 每步日志带容器内存 / 哪台 / 哪次开机 + /idle-diag 默认关闭。上一版 skill-2026-10-18：技能单整单上限（SKILL_JOB_MAX_MS，默认 60 分钟，到点标 failed、杀子进程、队列不被一单堵死）+ 有活在跑时定时敲自己一下 /healthz（不让平台把「忙着」当「没人用」缩容掐掉）+ /healthz 带 busy / keepAlive 方便从外面验证。上一版 skill-2026-10-08
// 旧注释： // const VERSION = 'skill-2026-10-08'; // 2026-10-08：加 /skill（本领动作片：480p、转圈 5s、三道检查 + 首尾差 + 视觉看一眼、不合格换种子重出一次）。上一版 regif-2026-09-30
// 旧注释： // const VERSION = 'regif-2026-09-30'; // 2026-09-30 晚：加 /regif（老宠物安卓版待机批量换高清，不花出片钱）。上一版 gif-hq-2026-09-30（安卓版待机 256→400 宽 + gifsicle）
// 旧注释： // 2026-09-22：兜底判断补 429/5xx（原来只认 404，被限流时永远轮不到兜底，见 lib/seedance-fallback.js）。上一版 model-fallback-2026-09-13

// 任务状态内存表。⚠️ 以前这里写着「云托管单实例足够」——2026-10-18 实测不成立（一单派出约 9 分钟后接手它的实例没了、日志里多出一次新开机）。
//   呼吸（/idle）、重压高清（/regif）仍只放内存（有人盯着、丢了可重试）；【本领单】另落一份到桶里（job-state.mjs），问进度落到别的实例 / 实例没了都认得。
const jobs = new Map();
let seq = 0;
const BOOT_ID = randomBytes(3).toString('hex'); // 这一次开机的短标识：日志 / 桶里记录 / /healthz 都带它，一眼看出是不是同一次开机
const store = createJobStore({ storage, bootId: BOOT_ID, log: (l) => console.log(l) });
// runSkillJob 只会 jobs.set(id, v)：包一层，每次状态变化顺手落桶（结局那次多试几次）
const skillJobs = { get: (id) => jobs.get(id), set: (id, v) => { jobs.set(id, v); store.track(id, v); } };

//   这个服务缩容到 0，而出片是「HTTP 先回 jobId、活在后台跑」——Seedance 那段是等对面出片、几乎不占 CPU，一单要几分钟到十几分钟；
//   呼吸那条有人盯着（前端每几秒问一次进度＝一直有请求进来），技能那条主人点完「开始做」多半就离开了：期间没有任何请求，
//   平台若按「一阵子没请求就缩容」，实例连同内存里的任务表（和还在跑的活）一起没了——后台再问回 404「无此任务」，或联系不上。
//   做法：只要有一单在跑 / 在排队，就每 40 秒从内部敲一下自己的 /healthz（走对外域名，才算进来的请求）；全部做完立刻停。
//   没有任何常驻费用：只在有活的那些分钟里多几个几乎不花钱的探活请求（实例本来就得活着把活做完）。
//   对外域名取自第一个派活请求的 Host（也可用环境变量 PETVIDEO_SELF_URL 指定）；取不到就不敲，/healthz 里 keepAlive.base 会是 false。
const busy = new Set();
const ka = { base: '', pings: 0, fails: 0, lastAt: null, lastStatus: null };
let kaTimer = null;
function kaPing() {
  if (!ka.base) return;
  fetch(ka.base + '/healthz', { signal: AbortSignal.timeout(10000) })
    .then((r) => { ka.pings += 1; ka.lastAt = new Date().toISOString(); ka.lastStatus = r.status; if (ka.pings === 1 || ka.pings % 10 === 0 || r.status !== 200) console.log(`[keepalive] ok pings=${ka.pings} fails=${ka.fails} status=${r.status} boot=${BOOT_ID}`); })
    .catch((e) => { ka.fails += 1; ka.lastAt = new Date().toISOString(); ka.lastStatus = String((e && e.name) || 'err'); console.log(`[keepalive] FAIL pings=${ka.pings} fails=${ka.fails} err=${ka.lastStatus} boot=${BOOT_ID}`); });
}
function beginBusy(jobId, req) {
  busy.add(jobId);
  if (!ka.base) {
    const env = String(process.env.PETVIDEO_SELF_URL || '').trim().replace(/\/$/, '');
    const host = String((req && req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '').split(',')[0].trim();
    if (env) ka.base = env;
    else if (host && !/^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host)) ka.base = 'https://' + host.replace(/:\d+$/, '');
  }
  if (!kaTimer && ka.base) { kaTimer = setInterval(kaPing, 40000); kaPing(); }
}
function endBusy(jobId) {
  busy.delete(jobId);
  if (!busy.size && kaTimer) { clearInterval(kaTimer); kaTimer = null; }
}

// 批量换高清的一只（2026-09-30）：下载清楚版 webp → regif.py 重压 → 存回同目录 -hq.gif。一次只跑一只（regifQueue）。
let regifQueue = Promise.resolve();
// 本领片一次只跑一单（对齐那一步吃 CPU，多单并行会把 /idle 也拖慢）。排队等的单状态是 queued。
let skillQueue = Promise.resolve();
async function runRegif(jobId, src) {
  let work = null;
  try {
    jobs.set(jobId, { status: 'running' });
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'regif-'));
    const r = await fetch(src.url, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('下载清楚版失败 HTTP ' + r.status);
    const inPath = path.join(work, 'in.webp');
    const outPath = path.join(work, 'out.gif');
    fs.writeFileSync(inPath, Buffer.from(await r.arrayBuffer()));
    await new Promise((resolve, reject) => {
      const cp = spawn('python3', [REGIF, inPath, outPath], { env: process.env });
      let err = '';
      cp.stderr.on('data', (d) => { err += d; });
      const t = setTimeout(() => { cp.kill('SIGKILL'); reject(new Error('重压超时')); }, 4 * 60 * 1000);
      cp.on('close', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error('regif.py 退出码 ' + code + ' ' + err.slice(-300))); });
    });
    const gif = (await storage.put(src.outKey, fs.readFileSync(outPath), { contentType: 'image/gif' })).url;
    jobs.set(jobId, { status: 'succeeded', gif, kb: Math.round(fs.statSync(outPath).size / 1024) });
  } catch (e) {
    jobs.set(jobId, { status: 'failed', error: String((e && e.message) || e) });
  } finally {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  }
}

// trialModel（2026-10-19）：管理员这一单换模型试（后台认过管理员、这里再按白名单查一遍）；带了就只用它、不兜底——出来的一定是这个模型。
async function runJob(jobId, imageUrl, testMode = false, trialModel = '') {
  let work = null; // 在 try 内建临时目录:若 mkdtempSync 同步抛错(tmp 不可写/磁盘满),走 catch 标 failed,
                   //   不再变 unhandledRejection 让进程退出、丢光内存任务表("无此任务"根因之一)。
  try {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-'));
    // 1) 输入图：正常=下载用户形象图；【测试模式】=用打包的小蓝幕视频跑后期处理(不下载图、不调 Seedance、零成本)
    let imgPath = TEST_BLUE;
    if (!testMode) {
      imgPath = path.join(work, 'input.png');
      const r = await fetch(imageUrl);
      if (!r.ok) throw new Error('下载形象图失败 HTTP ' + r.status);
      fs.writeFileSync(imgPath, Buffer.from(await r.arrayBuffer()));
    }

    // 2) 跑全链（产 out/idle.webp + out/idle.gif；ARK_API_KEY 从 process.env 读，已在 gen-fullchain 兼容）。
    let genOut = '';
    const out = path.join(work, 'out');
    // ⚠️ 必须【异步 spawn】跑 gen-fullchain(~分钟级)：之前用 execFileSync【同步阻塞】node 事件循环，
    //   导致 worker 这几分钟内无法响应云托管健康检查 → 被判不健康 → 中途重启 → 任务丢失("无此任务")、
    //   同时状态轮询全返回空。spawn 不阻塞事件循环 → HTTP 服务持续可响应 → 不被重启。
    //   失败时捕获 stderr 末尾回传真实报错（不再只给笼统 "Command failed"）。
    await new Promise((resolve, reject) => {
      const genArgs = testMode
        ? [GEN, '--image', imgPath, '--blue-mp4', TEST_BLUE, '--out', out]   // 测试:跳过 Seedance,复用打包蓝幕视频
        : [GEN, '--image', imgPath, '--model', trialModel || MODEL, '--fallback-model', trialModel ? '' : FALLBACK_MODEL, '--out', out];
      // 子进程里 python 的去边 / 规格化各自 mkdtemp 一堆 PNG 帧目录且从不删：TMPDIR 指到这一单的 work，单子结束跟着 work 一起删（技能那条同理，见 skill-job.mjs runSet）
      const cp = spawn('node', genArgs, { env: { ...process.env, TMPDIR: work, TMP: work, TEMP: work } });
      let stderr = '', stdout = '';
      cp.stdout.on('data', (d) => { stdout += d; if (stdout.length > 2e6) stdout = stdout.slice(-1e6); });
      cp.stderr.on('data', (d) => { stderr += d; if (stderr.length > 2e6) stderr = stderr.slice(-1e6); });
      const timer = setTimeout(() => { try { cp.kill('SIGKILL'); } catch (_) {} reject(new Error('gen-fullchain 超时 ' + JOB_TIMEOUT_MS + 'ms')); }, JOB_TIMEOUT_MS);
      cp.on('error', (err) => { clearTimeout(timer); reject(err); });
      cp.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) { genOut = stdout; return resolve(); }
        const tail = (stderr + '\n' + stdout).trim().slice(-4000);
        console.error('[idle-worker] gen-fullchain 失败(exit ' + code + ')，真实报错末尾:\n' + tail);
        reject(new Error(tail || ('gen-fullchain exit ' + code)));
      });
    });

    // 3) 上传 COS，拿公网 URL
    const stamp = Date.now();
    const base = `pets/idle/${jobId}-${stamp}`;
    const webp = (await storage.put(`${base}.webp`, fs.readFileSync(path.join(out, 'idle.webp')), { contentType: 'image/webp' })).url;
    const gif = (await storage.put(`${base}.gif`, fs.readFileSync(path.join(out, 'idle.gif')), { contentType: 'image/gif' })).url;
    // 首帧静态图(poster)：前端进房先秒显它当占位、视频加载好再淡入盖上——与视频【像素级同源同构图】,完全重合不跳。
    let poster = '';
    try { poster = (await storage.put(`${base}-poster.png`, fs.readFileSync(path.join(out, 'idle-poster.png')), { contentType: 'image/png' })).url; } catch (e) {}
    if (!testMode) {
      try { await storage.put(`pets/raw/${jobId}-${stamp}.mp4`, fs.readFileSync(path.join(out, '_blue.mp4')), { contentType: 'video/mp4' }); } catch (e) { console.warn('[idle-worker] 原片存桶失败（不影响出片）:', e && e.message); }
    }

    // 实际用的模型 + 花了多少（gen-fullchain 最后一行 JSON；走了兜底这里会是兜底那个）：试模型时据此核对
    let used = {};
    try { const j = JSON.parse(String(genOut).trim().split('\n').pop()); used = { model: j.model, tokens: j.tokens }; } catch (_) {}
    jobs.set(jobId, { status: 'succeeded', idleWebp: webp, idleGif: gif, idlePoster: poster, ...(used.model ? { model: String(used.model).slice(0, 64) } : {}), ...(Number(used.tokens) > 0 ? { tokens: Number(used.tokens) } : {}) });
  } catch (e) {
    console.error('[idle-worker] job', jobId, 'failed:', e && e.message || e);
    jobs.set(jobId, { status: 'failed', error: String((e && e.message) || e) });
  } finally {
    if (work) { try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {} }
  }
}

const json = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };

const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/' || u.pathname === '/healthz') {
    return json(res, 200, {
      status: 'ok', service: 'petvideo-worker', version: VERSION, model: MODEL, fallbackModel: FALLBACK_MODEL,
      modelFrom: process.env.SEEDANCE_MODEL ? 'env' : 'default',
      fallbackFrom: process.env.SEEDANCE_FALLBACK_MODEL ? 'env' : 'default',
      skillModel: SKILL_MODEL, skillModelFrom: process.env.SEEDANCE_MODEL_SKILL ? 'env' : 'default',
      busy: busy.size, // 正在跑 / 排队的单数；0＝闲着。只有数，没有任务号
      boot: BOOT_ID, // 这一次开机的标识（和日志 / 桶里记录里的 boot 对得上）
      mem: memSnapshot(), // 进程 / 容器内存（含容器上限和峰值）：判 OOM 就看 cgPeakMB 有没有顶到 cgLimitMB
      state: store.stats(), // 任务状态落桶：写了几次、失败几次、最近一次失败原因、问进度时从桶里答了几次
      keepAlive: { base: !!ka.base, pings: ka.pings, fails: ka.fails, lastAt: ka.lastAt, lastStatus: ka.lastStatus },
      uptimeSec: Math.round(process.uptime()), // 实例活了多久：比「上一单的时间」小＝中间被重启 / 缩容过（任务表是内存的，会丢）
    });
  }

  if (u.pathname === '/idle' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    let imageUrl = ''; let trialModel = '';
    try { const b = JSON.parse(body || '{}'); imageUrl = b.imageUrl || ''; trialModel = pickVideoModel(b.model); } catch (_) {}
    // 🔒 只认我们自己桶里的宠物形象图（2026-10-19 · lib/pet-image-src.js）：这个接口在公网上，以前随便给个图片网址就出一段片、花我们的钱。
    const src = ourPetImage(imageUrl);
    if (!src) return json(res, 400, { error: '只接受我们自己云存储里的宠物形象图' });
    imageUrl = src;
    const jobId = `${Date.now().toString(36)}-${++seq}`;
    jobs.set(jobId, { status: 'running' });
    beginBusy(jobId, req);
    runJob(jobId, imageUrl, false, trialModel).catch((e) => jobs.set(jobId, { status: 'failed', error: String((e && e.message) || e) })).finally(() => endBusy(jobId)); // 不 await(立即返回)；兜底 catch 防未捕获 rejection 退进程
    return json(res, 200, { jobId });
  }

  //   主后台 lib/regif-idle.js 一只一只派过来；这里一次只跑一只（排队），别和真正在出片的任务抢 CPU。
  //   只认我们自己桶里 pets/ 下的 .webp（tools/pet-video-pipeline/regif-src.mjs）；存成同名 -hq.gif。
  if (u.pathname === '/regif' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    let src = '';
    try { src = (JSON.parse(body || '{}').src) || ''; } catch (_) {}
    const ok = regifSource(src);
    if (!ok) return json(res, 400, { error: '只接受我们自己云存储里 pets/ 下的 .webp' });
    const jobId = `regif-${Date.now().toString(36)}-${++seq}`;
    jobs.set(jobId, { status: 'queued' });
    regifQueue = regifQueue.then(() => runRegif(jobId, ok)).catch(() => {});
    return json(res, 200, { jobId });
  }
  // ── 本领动作片（2026-10-08 技能动画批）──
  //   只接我们自己桶里 pets/ 下的待机 webp + 首帧 png（ourPetMedia），本领只认 SKILL_KEYS 那几个，kind 只认小狗 / 小猫。
  if (u.pathname === '/skill' && req.method === 'POST') {
    let body = '';
    for await (const c of req) body += c;
    let b = {};
    try { b = JSON.parse(body || '{}'); } catch (_) {}
    const idleWebp = ourPetMedia(b.idleWebp, 'webp');
    const poster = b.poster ? ourPetMedia(b.poster, 'png') : '';
    const kind = b.kind === '小猫' ? '小猫' : (b.kind === '小狗' ? '小狗' : '');
    const skills = Array.isArray(b.skills) ? b.skills.filter((k) => SKILL_KEYS.includes(k)).slice(0, 4) : [];
    const trialModel = pickVideoModel(b.model); // 管理员这一单换模型试（白名单外的一律当没带）
    if (!idleWebp || (b.poster && !poster) || !kind || !skills.length) return json(res, 400, { error: '只接受我们自己云存储里的待机 webp、小狗 / 小猫、认得的本领' });
    const jobId = `skill-${Date.now().toString(36)}-${++seq}`;
    jobs.set(jobId, { status: 'queued', kind: 'skill' });
    beginBusy(jobId, req);
    await store.begin(jobId); // 先落一份「queued」+ 开始心跳（最多等 2.5 秒，写不上也不拦着派活）：问进度落到别的实例也认得这一单
    // runSkillJob 自带整单上限（skill-job.mjs JOB_MAX_MS）：一单卡住不会堵死后面的；finally 里一定收「忙」和心跳。
    //   beat：同步调用（取一帧给视觉模型）前后补写一次心跳，别指望 setInterval（主线程被卡住它就不走，见 job-state.mjs 抬头）。
    skillQueue = skillQueue
      .then(() => runSkillJob(jobId, { idleWebp, poster, kind, skills, ...(trialModel ? { model: trialModel } : {}) }, skillJobs, { storage, beat: () => store.beat(jobId) }))
      .catch(() => {})
      // 结局写进桶（store.end 等写完）之后敲一下后台：后台自己去读桶、当场结账（skill-ping.mjs；只发一次、失败只记日志）
      .finally(() => {
        store.end(jobId).catch(() => {})
          .then(() => pingBackend(jobId, { provider: typeof storage.activeProvider === 'function' ? storage.activeProvider() : '' }))
          .catch(() => {});
        endBusy(jobId);
      });
    return json(res, 200, { jobId });
  }
  if (u.pathname === '/skill' && req.method === 'GET') {
    const id = u.searchParams.get('jobId') || '';
    const j = jobs.get(id);
    if (j) return json(res, 200, j);
    // 这一台内存里没有这一单：平台扩容出了第二台（问进度的请求被分到了新那台）/ 这一台是重启后的新实例 → 读桶里那份。
    //   心跳新＝「还在做」；有结局＝直接回结局（不管是哪台做的）；心跳停了超过 5 分钟＝failed/worker_died（后台一问就退次数）；
    //   桶里也没有＝真的「无此任务」(404)；读桶失败＝503（后台当「联系不上」，不动、不退）。
    const r = await store.lookup(id);
    if (r.code === 200) return json(res, 200, r.body);
    if (r.code === 503) return json(res, 503, { status: 'unknown', error: '状态存储暂时读不到' });
    return json(res, 404, { status: 'failed', error: '无此任务(可能重启丢失，请重试)' });
  }

  if (u.pathname === '/regif' && req.method === 'GET') {
    const j = jobs.get(u.searchParams.get('jobId') || '');
    if (!j) return json(res, 404, { status: 'failed', error: '无此任务(可能重启丢失，请重试)' });
    return json(res, 200, j);
  }

  // 测试端点：用打包的小蓝幕视频跑【后期处理全链路】(抠蓝→去边→规格化→webp/gif→COS)，
  //   跳过 Seedance、零成本。验证 worker 异步修复 + Debian ffmpeg 处理能否跑通。状态同样查 GET /idle?jobId=。
  if (u.pathname === '/idle-test') {
    const jobId = `test-${Date.now().toString(36)}-${++seq}`;
    jobs.set(jobId, { status: 'running' });
    runJob(jobId, '', true).catch((e) => jobs.set(jobId, { status: 'failed', error: String((e && e.message) || e) }));
    return json(res, 200, { jobId, test: true });
  }

  if (u.pathname === '/idle' && req.method === 'GET') {
    const j = jobs.get(u.searchParams.get('jobId') || '');
    if (!j) return json(res, 404, { status: 'failed', error: '无此任务(可能重启丢失，请重试)' });
    return json(res, 200, j);
  }

  // 诊断端点：qtrle 在 5.1 上 SIGSEGV(-11)。一次性把「滤镜组合 × 编码器」全矩阵跑一遍(用打包蓝幕,零成本),
  //   定位是 qtrle 编码器崩 还是某个滤镜崩,以及换哪个编码器(PNG序列/VP9-webm/ffv1/prores)不崩。同步跑(~20s)。
  // 🔴 2026-10-18：/idle-diag 是公开、无需登录的诊断接口，同步跑 9 个 ffmpeg 变体（每个上限 60 秒）——任何人打一下，事件循环就卡 20 秒到好几分钟，
  //   既饿死技能单的心跳、也让 CPU 突然拉高。早年调 qtrle 崩溃留下的，现在用不上了：默认关闭，要用时在这个服务设环境变量 WORKER_DIAG=1。
  if (u.pathname === '/idle-diag' && process.env.WORKER_DIAG === '1') {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-'));
    const FF = '/usr/bin/ffmpeg'; // worker 上 imageio 解析到的就是系统 ffmpeg(5.1)
    const IN = TEST_BLUE;
    const CK = 'chromakey=0x0043B8:0.14:0.04';
    const FULL = CK + ',despill=type=blue,format=rgba,drawbox=x=iw*0.7:y=ih*0.85:w=iw*0.3:h=ih*0.15:color=black@0:t=fill:replace=1';
    const o = (n) => path.join(work, n);
    const variants = [
      ['1.全滤镜→qtrle/argb(现状,预期崩)', ['-y', '-i', IN, '-vf', FULL, '-c:v', 'qtrle', '-pix_fmt', 'argb', o('o1.mov')]],
      ['2.全滤镜→PNG序列(隔离:滤镜vs编码器)', ['-y', '-i', IN, '-vf', FULL, o('f%03d.png')]],
      ['3.只chromakey→qtrle/argb(隔离qtrle单独)', ['-y', '-i', IN, '-vf', CK, '-c:v', 'qtrle', '-pix_fmt', 'argb', o('o3.mov')]],
      ['4.全滤镜不含drawbox→qtrle/argb(隔离drawbox)', ['-y', '-i', IN, '-vf', CK + ',despill=type=blue,format=rgba', '-c:v', 'qtrle', '-pix_fmt', 'argb', o('o4.mov')]],
      ['5.全滤镜→qtrle无argb(rgba自动)', ['-y', '-i', IN, '-vf', FULL, '-c:v', 'qtrle', o('o5.mov')]],
      ['6.全滤镜→qtrle/argb+threads1', ['-y', '-threads', '1', '-filter_threads', '1', '-i', IN, '-vf', FULL, '-c:v', 'qtrle', '-pix_fmt', 'argb', o('o6.mov')]],
      ['7.全滤镜→VP9 webm yuva420p(替代母版)', ['-y', '-i', IN, '-vf', FULL, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '30', o('o7.webm')]],
      ['8.全滤镜→ffv1/rgba mov(替代母版)', ['-y', '-i', IN, '-vf', FULL, '-c:v', 'ffv1', '-pix_fmt', 'rgba', o('o8.mov')]],
      ['9.全滤镜→prores4444/yuva444(替代母版)', ['-y', '-i', IN, '-vf', FULL, '-c:v', 'prores_ks', '-pix_fmt', 'yuva444p10le', '-profile:v', '4444', o('o9.mov')]],
    ];
    const results = [];
    for (const [name, args] of variants) {
      try {
        const r = spawnSync(FF, args, { encoding: 'utf8', timeout: 60000 });
        const ok = r.status === 0;
        results.push({ name, rc: r.status, signal: r.signal || null, ok, tail: ok ? '' : String(r.stderr || '').slice(-160).replace(/\s+/g, ' ') });
      } catch (e) { results.push({ name, rc: 'throw', tail: String((e && e.message) || e).slice(-160) }); }
    }
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {}
    return json(res, 200, { ffmpeg: '/usr/bin/ffmpeg', diag: results });
  }

  json(res, 404, { error: 'Not Found' });
});

server.listen(PORT, () => {
  console.log('[idle-worker] listening on 0.0.0.0:' + PORT);
  // 开机一行：这一台是哪次开机、什么版本、容器内存上限多大（以后看日志就知道 OOM 的线在哪）
  const m = memSnapshot();
  console.log(`[idle-worker] boot=${BOOT_ID} version=${VERSION} host=${os.hostname()} node=${process.version} cpus=${os.cpus().length} totalMemMB=${Math.round(os.totalmem() / 1048576)} cgLimitMB=${m.cgLimitMB == null ? '-' : m.cgLimitMB}`);
});
