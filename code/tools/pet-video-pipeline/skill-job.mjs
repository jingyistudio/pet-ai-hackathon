//   单独一个文件：idle-worker.mjs 一 import 就起服务，测不了；这里把「跑一单」做成函数，scripts/test-skill-job.mjs 用 --dry 直接测。
//
// 一单＝这只宠物的 1～3 个本领一起出（同一次 gen-skill-set：同一个待机首帧当锚、一起对齐，几段大小站位一致）。
//   ① _skillset.py 三道：贴边（cutFrames / srcEdgeFrames）、眨眼（blinkFrames，修补后还剩的）、对齐待机首帧；
//   ② 首尾帧和待机首帧的差：开头 seamFirst 超 SKILL_SEAM_MAX(14) / 转圈这种不倒放的尾帧 seamLast 超 SKILL_SEAM_LOOP_MAX(28) → 不合格；
//   ③ 抽中间一帧和待机首帧丢视觉模型问「是不是同一只、有没有畸形」（lib/skill-clip-check.js）；判不了＝放行但标 visionUnchecked；
//   不合格的那一段换种子自动重出一次；第二次还不合格 → 这一段算失败（主后台退这一段的额度、说「这个动作这次没做好」）。
// 一段都没合格也回 succeeded（clips 空、failed 全列上）——「做完了、结果是都不行」，不是加工厂坏了；主后台按 failed 退额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkSameAnimal, isArkOverdue } from '../../lib/skill-clip-check.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLSET = path.join(HERE, 'gen-skill-set.mjs');
export const SKILL_KEYS = ['shake', 'highfive', 'spin', 'liedown'];
const SEAM_MAX = () => Number(process.env.SKILL_SEAM_MAX || 14);
// 不倒放的段（转圈）尾帧单独放宽：_skillset.py 会做接缝锚定，最后几帧往待机首帧过渡。
const SEAM_LOOP_MAX = () => Number(process.env.SKILL_SEAM_LOOP_MAX || 28);
const SPIN_DUR = () => Number(process.env.SKILL_SPIN_DUR || 5);
const RES = () => String(process.env.SKILL_RES || '480p');         // 和呼吸一致
const SET_TIMEOUT_MS = 25 * 60 * 1000;
//   （idle-worker.mjs skillQueue），一单里任何一步（出片 25 分钟 × 最多 1+几次重出、视觉判断、上传 COS）只要挂住不返回，
//   这一单永远是 running、后面的单全排着 queued——后台只会一直看到「还在做」。现在：整单不管卡在哪一步，到点就标 failed
//   （error=job_timeout）、杀掉在跑的子进程、不再往 jobs 里写（晚到的结果不会盖掉 failed），队列照常往下走。
//   默认 60 分钟（单段 480p 通常几分钟；最坏 1 次出片 + 要重出的几段各一次，被每段 25 分钟的上限框住）；SKILL_JOB_MAX_MS 可改。
//   主后台那头另有 3 小时兜底（lib/skill-anim.js JOB_MAX_MS）：这里先失败、主后台一问就退，不用等那 3 小时。
const JOB_MAX_MS = () => Math.max(1000, Number(process.env.SKILL_JOB_MAX_MS || 60 * 60 * 1000));

// 🔒 worker 地址是公开的：只接我们自己桶里 pets/ 下的待机 webp 和首帧 png（照 regif-src.mjs 的口径），不替人拉任意网址。
export function ourPetMedia(src, ext, env = process.env) {
  let u;
  try { u = new URL(String(src || '')); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  const base = String(env.STORAGE_COS_PUBLIC_BASE || '').trim().replace(/\/$/, '');
  const bucket = String(env.STORAGE_COS_BUCKET || '').trim();
  const ours = (base && (u.origin === new URL(base).origin)) || (bucket && u.hostname.startsWith(bucket + '.cos.'));
  if (!ours) return null;
  const key = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const re = new RegExp('^pets/[A-Za-z0-9/_-]+\\.' + ext + '$');
  if (!re.test(key) || key.includes('..')) return null;
  return u.origin + u.pathname;
}

// 这一段合不合格（只看 report / _gen 里的数，不碰网络）。返回 '' ＝合格，否则是原因。
export function judgeClip(k, report, gen) {
  const g = gen && gen[k];
  if (!g || g.code) return 'gen_failed';
  const r = report && report.clips && report.clips[k];
  if (!r) return 'no_output';
  if (r.cutFrames > 0 || r.srcEdgeFrames > 0) return 'edge';
  if (r.blinkFrames > 0) return 'blink';
  if (Number(r.seamFirst) > SEAM_MAX()) return 'seam_first';
  if (r.mode === 'loop' && Number(r.seamLast) > SEAM_LOOP_MAX()) return 'seam_last';
  return '';
}

// deadlineAt：整单到点时间（毫秒时间戳）。这一步的上限取「单步 25 分钟」和「离整单到点还剩多久」里小的那个，到点 SIGKILL。
//   tmp：这一单自己的临时目录。🔴 子进程里的 python（去边 defringe / 规格化 normalize）各自 mkdtemp 一个「拆好的整段 PNG 帧」目录，
//   而且从来不删——一段 480p 几十到上百 MB，一单 3～4 段、再加上多单，在长命的实例里 /tmp 会一路涨。云托管如果按容器临时存储 / 内存
//   给实例设上限，涨满就是「整台被平台回收、一条报错都没有」。把 TMPDIR 指到这一单的 work 目录，单子结束（含到点被杀）时跟着 work 一起删。
function runSet(args, deadlineAt, tmp) {
  return new Promise((resolve) => {
    const left = Number.isFinite(deadlineAt) ? deadlineAt - Date.now() : SET_TIMEOUT_MS;
    if (left <= 0) { resolve({ code: -2, err: 'job_deadline' }); return; }
    const env = tmp ? { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } : process.env;
    const cp = spawn('node', [SKILLSET, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    cp.stderr.on('data', (d) => { err += d; if (err.length > 1e6) err = err.slice(-5e5); });
    cp.stdout.on('data', () => {});
    const t = setTimeout(() => { try { cp.kill('SIGKILL'); } catch (_) {} }, Math.min(SET_TIMEOUT_MS, left));
    cp.on('close', (code) => { clearTimeout(t); resolve({ code, err: err.slice(-2000) }); });
    cp.on('error', () => { clearTimeout(t); resolve({ code: -1, err: 'spawn_failed' }); });
  });
}

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };

// 没跑通的出片子进程（退出码≠0）留最后两次的退出码 + stderr 尾巴，进结局 → 桶文件 / [skill] 日志 / 后台问进度都看得到。
//   网址一律抹掉：桶是公开的，宠物待机图 / 首帧的地址不放（job-state.mjs 抬头那条规矩）。全跑通＝null。
//   只留尾巴会把真正那句报错截掉（10-19 722 抠蓝崩的那次只剩 Node 调用栈）：先挑关键行（最多 12 行），再补最后 600 字。
export function scrubErr(s) {
  const t = String(s || '').replace(/https?:\/\/\S+/g, '<url>');
  const key = t.split('\n').filter((l) => /Traceback|Error|error|失败|SIGSEGV|returncode|Killed|No such file|Errno/.test(l)).slice(0, 12).map((l) => l.slice(0, 200)).join('\n').slice(0, 1200);
  const tail = t.slice(-600);
  return key && !tail.includes(key) ? key + '\n…\n' + tail : tail;
}
// 出片报错 → { status, err }：status 从报错里认（「HTTP 403」这种，gen-fullchain 建任务失败时会写），err＝前 200 字（网址抹掉、关键行在前）。
export function genErrOf(text) {
  const t = scrubErr(text).replace(/\s+/g, ' ').trim();
  const m = t.match(/\bHTTP\s*([1-5]\d\d)\b/i) || t.match(/\bstatus[=: ]+([1-5]\d\d)\b/i);
  return { ...(m ? { status: Number(m[1]) } : {}), ...(t ? { err: t.slice(0, 200) } : {}) };
}
export function diagOf(runs) {
  const bad = (runs || []).filter((r) => r && r.code !== 0);
  if (!bad.length) return null;
  return { runs: runs.length, bad: bad.slice(-2).map((r) => ({ code: r.code, err: scrubErr(r.err) })) };
}

// 发给视觉模型的图：铺白底、最长边缩到 448、存 JPEG（2026-10-08 真机试：整张 750×600 透明 PNG 发过去，4 段里 3 段 20 秒都没回）。
// which：'first' 首帧；'mid' 中间那一帧；或 0–1 的小数＝取第几成的那一帧（1＝最后一帧）。
function frameDataUrl(file, which) {
  const frac = typeof which === 'number' ? Math.max(0, Math.min(1, which)) : (which === 'mid' ? 0.5 : null);
  const seek = frac == null ? '' : `n=getattr(im,'n_frames',1); im.seek(max(0,min(n-1,int(round(${frac}*(n-1))))))\n`;
  const py = `import sys,io,base64\nfrom PIL import Image\nim=Image.open(sys.argv[1])\n${seek}im=im.convert('RGBA'); bg=Image.new('RGB',im.size,(255,255,255)); bg.paste(im,mask=im.split()[3])\nbg.thumbnail((448,448))\nb=io.BytesIO(); bg.save(b,'JPEG',quality=85); print(base64.b64encode(b.getvalue()).decode())`;
  // 🔴 同步调用（spawnSync）会把整个 worker 的事件循环卡住——心跳（job-state.mjs）、问进度的 HTTP 都停。正常 <2 秒；
  //   原来没有上限：python 一挂就永远卡。现在最多 30 秒（超时直接 SIGKILL、当「取不到这一帧」），调用方前后各补写一次心跳（见 judgeAll 里的 beat）。
  const r = spawnSync('python3', ['-c', py, file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30000, killSignal: 'SIGKILL' });
  if (r.status !== 0 || !r.stdout) return '';
  return 'data:image/jpeg;base64,' + r.stdout.trim();
}

/**
 * 跑一单。opts: { idleWebp, poster?, kind:'小狗'|'小猫', skills:[shake…], dry?, keepWork? }
 * deps（测试注入）: { storage, check }。返回最终结果对象（同时写进 jobs）。
 */
//   转圈（loop：转一圈坐回来）看后三分之一里正脸回来的那几帧 + 最后一帧；正放 + 倒放的（bm：握手 / 击掌 / 趴下，中间＝动作最到位那一下）看 3 成和 5 成。
//   任何一帧判出「不是同一只 / 畸形」就算没过（后面的不再问，省钱）；判不了的帧不算过也不算不过。
export function visionFramesFor(mode) {
  return String(mode || '') === 'loop' ? [0.7, 0.85, 1] : [0.3, 0.5];
}
// 把几帧的结果收成一个（和以前单帧的样子兼容：same / deformed / reason，或 unchecked + status / detail），再带上每一帧的明细 frames。
export function mergeVision(shots) {
  // 每一帧都留着：判了的 same / deformed；判不了的带状态码 + 回包前 200 字（lib/skill-clip-check.js 已抹网址）；问过两次的带 retried
  const frames = shots.map((v) => (v.ok
    ? { at: v.at, same: v.same, deformed: v.deformed, ...(v.retried ? { retried: v.retried } : {}) }
    : { at: v.at, unchecked: v.reason, ...(v.status ? { status: v.status } : {}), ...(v.detail ? { detail: String(v.detail).slice(0, 200) } : {}), ...(v.retried ? { retried: v.retried } : {}) }));
  const bad = shots.find((v) => v.ok && (!v.same || v.deformed));
  if (bad) return { same: !!bad.same, deformed: !!bad.deformed, reason: bad.reason, at: bad.at, frames };
  const ok = shots.filter((v) => v.ok);
  if (ok.length) return { same: true, deformed: false, reason: ok[0].reason, frames, ...(ok.length < shots.length ? { unjudgedFrames: shots.length - ok.length } : {}) };
  const last = shots[shots.length - 1] || {};
  return { unchecked: last.reason || 'none', ...(last.status ? { status: last.status } : {}), ...(last.detail ? { detail: String(last.detail).slice(0, 200) } : {}), frames };
}

export async function runSkillJob(jobId, opts, jobs, deps = {}) {
  const storage = deps.storage;
  const check = deps.check || checkSameAnimal;
  const runSetFn = deps.runSet || runSet; // 测试注入（模拟某一步挂住）
  const beat = deps.beat || (async () => {}); // 同步调用前后补写一次心跳（idle-worker 传进来：把状态 + 当前时间写进桶）
  const maxMs = Number(opts.deadlineMs) > 0 ? Number(opts.deadlineMs) : JOB_MAX_MS();
  const deadlineAt = Date.now() + maxMs;
  let work = null;
  const runs = []; // 每次出片子进程的 { code, err }（runGen 记；结局里只放没跑通的，见 diagOf）
  let finished = false; // 到点标过结局之后，里面还在跑的那一路再写 jobs 一律作废（晚到的 succeeded 不许盖掉 failed）
  const set = (v) => { if (finished) return v; if (jobs) jobs.set(jobId, v); return v; };
  const finish = (v) => { const r = set(v); finished = true; return r; };
  const alive = () => { if (finished) throw new Error('job_timeout'); }; // 每一步之间看一眼：到点了就别再往下花钱 / 占 CPU
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(finish({ status: 'failed', kind: 'skill', error: 'job_timeout' })), maxMs);
  });
  const inner = (async () => {
  try {
    set({ status: 'running', kind: 'skill', step: 'start' });
    const skills = (opts.skills || []).filter((k) => SKILL_KEYS.includes(k));
    if (!skills.length) return set({ status: 'failed', error: 'no_skills' });
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-'));
    const out = path.join(work, 'out');
    const base = ['--idle-webp', opts.idleWebp, '--kind', opts.kind || '小狗', '--res', RES(), '--spin-dur', String(SPIN_DUR()), '--out', out];
    if (opts.poster) base.push('--poster', opts.poster);
    if (opts.dry) base.push('--dry');
    else {
      // 本领口令只在 2.0-mini 上验过（72 号 / 豆丁丁），所以默认用 gen-skill-set 自己的默认值（2.0-mini），
      //   不跟 /idle 的 SEEDANCE_MODEL 走；真要换就单独设 SEEDANCE_MODEL_SKILL。
      // 管理员这一单换模型试（2026-10-19 · opts.model 已在 idle-worker 按白名单查过）：只用它、不兜底——出来的一定是这个模型。
      if (opts.model) base.push('--model', opts.model, '--fallback-model', '');
      else {
        if (process.env.SEEDANCE_MODEL_SKILL) base.push('--model', process.env.SEEDANCE_MODEL_SKILL);
        if (process.env.SEEDANCE_FALLBACK_MODEL) base.push('--fallback-model', process.env.SEEDANCE_FALLBACK_MODEL);
      }
    }
    set({ status: 'running', kind: 'skill', step: 'gen' }); // 出片（Seedance + 对齐，最重的一步：CPU / 内存都在这里吃）
    const tmpDir = path.join(work, 'tmp'); fs.mkdirSync(tmpDir, { recursive: true });
    // 每次出片子进程的退出码 + stderr 尾巴都留下（2026-10-19）：以前返回值直接丢掉——线上对齐那一步 import cv2 崩了，
    //   这句报错哪儿都没记，四单 24 段全回 no_output、出片的钱全白花，从外面一个字都看不出来。没跑通的几次放进结局的 diag（桶文件 + [skill] 日志）。
    const runGen = async (args) => {
      const r = await runSetFn(args, deadlineAt, tmpDir);
      runs.push({ code: r && r.code != null ? r.code : null, err: String((r && r.err) || '').slice(-4000) });
      return r;
    };
    await runGen([...base, '--skills', skills.join(',')]);
    alive();
    set({ status: 'running', kind: 'skill', step: 'judge' });

    const attempts = {}; const why = {}; const vision = {};
    const final = path.join(out, 'final');
    const posterPng = path.join(out, '_poster.png');
    const judgeAll = async (only) => {
      const report = readJson(path.join(final, 'report.json'));
      const gen = readJson(path.join(out, '_gen.json'));
      await beat(); // 下面 frameDataUrl 是同步调用（最长 30 秒）：前后各补写一次心跳
      const refUrl = fs.existsSync(posterPng) ? frameDataUrl(posterPng, 'first') : '';
      await beat();
      for (const k of only) {
        let w = judgeClip(k, report, gen);
        if (!w && !opts.dry) {
          // 视觉判断看几帧（visionFramesFor）：每一帧都是一次对外 HTTP，和整单到点赛跑，挂住了也不拖死整单（到点前没回来就当「判不了」）
          const shots = [];
          const mode = report && report.clips && report.clips[k] && report.clips[k].mode;
          for (const at of visionFramesFor(mode)) {
            await beat();
            const img = frameDataUrl(path.join(final, k + '.webp'), at); // 同步，最长 30 秒
            await beat();
            const v = await Promise.race([
              check({ refDataUrl: refUrl, frameDataUrl: img, kind: opts.kind || '小动物' }),
              new Promise((r) => setTimeout(() => r({ ok: false, reason: 'timeout' }), Math.max(1000, Math.min(120000, deadlineAt - Date.now())))),
            ]);
            alive();
            shots.push(Object.assign({ at }, v));
            if (v.ok && (!v.same || v.deformed)) break; // 一帧不过就够了
          }
          // 判不了：带上状态码和回包前 200 字（lib/skill-clip-check.js 已抹网址），管理员抽查表据此标「没判」（2026-10-19）
          const mv = mergeVision(shots);
          vision[k] = mv;
          if (!mv.unchecked && (!mv.same || mv.deformed)) w = mv.same ? 'deformed' : 'not_same';
        }
        why[k] = w;
      }
      return report;
    };
    skills.forEach((k) => { attempts[k] = 1; });
    // 花费按每次出片累加：_gen.json 里同一段重出会被覆盖，所以第一轮先记一次总数，重出的那段再各加一次。
    const genTok = (k) => { const g = readJson(path.join(out, '_gen.json')) || {}; return Number(g[k] && g[k].tokens) || 0; };
    // 每段每一次出片的结果（2026-10-19）：{ code, tokens, why }——以前只留最后一次，第一次为什么没过（出片崩了 / 贴边 / 眨眼…）看不到，
    //   10-19 722 击掌第一次其实是抠蓝那步崩了（gen_failed）、花了钱没记账，就是靠这个才能一眼看出来。
    const tries = {};
    //   model＝这一次实际用的模型（走了兜底就是兜底那个；管理员试模型时据此核对）。
    const noteTry = (k) => { const g = (readJson(path.join(out, '_gen.json')) || {})[k] || {}; (tries[k] = tries[k] || []).push({ code: g.code == null ? null : g.code, tokens: Number(g.tokens) || 0, why: why[k] || '', ...(g.model ? { model: String(g.model).slice(0, 64) } : {}), ...(g.code ? genErrOf(g.err) : {}) }); };
    let tokens = skills.reduce((t, k) => t + genTok(k), 0);
    let report = await judgeAll(skills);
    // 火山账户欠费（2026-10-19）：出片报错 / 视觉判断回包里认出欠费 → 这一单不再重出（重出也是一样被拒），没出片的那几段记
    //   account_overdue（后台退次数、管理员抽查表看得到是欠费不是片子不行），已经出好的照常交（钱已经花了）。
    let overdue = false;
    const markOverdue = (only) => {
      const g = readJson(path.join(out, '_gen.json')) || {};
      const hitGen = (k) => !!(g[k] && g[k].code && isArkOverdue(g[k].err));
      const hit = only.some(hitGen) || runs.some((x) => x.code && isArkOverdue(x.err)) || Object.values(vision).some((v) => v && isArkOverdue(v.detail));
      if (hit) { overdue = true; for (const k of only) if (hitGen(k) || (why[k] === 'gen_failed' && hit)) why[k] = 'account_overdue'; }
    };
    markOverdue(skills);
    skills.forEach(noteTry);
    // 不合格的换种子重出一次（只重出那一段；对齐会把已有的几段一起重做，结果不变）
    //   no_output 不重出（2026-10-19）：片子出来了、是对齐那一步没跑通（流水线自己的毛病），换种子再花一次钱也一样没有——
    //   10-19 前每单都是 3 段 × 2 次出片全白花。account_overdue（欠费）也不重出、而且一认出来后面的都不重出了。
    for (const k of skills.filter((x) => why[x] && why[x] !== 'no_output' && why[x] !== 'account_overdue')) {
      if (overdue) break;
      attempts[k] = 2;
      set({ status: 'running', kind: 'skill', step: 'regen' }); // 这一段不合格，换种子重出一次
      const seed = String(1 + Math.floor(Math.random() * 2 ** 30));
      await runGen([...base, '--skills', skills.join(','), '--only', k, '--seed', seed]);
      alive();
      tokens += genTok(k);
      report = await judgeAll([k]);
      markOverdue([k]);
      noteTry(k);
    }

    const clips = {}; const failed = []; const checks = {};
    set({ status: 'running', kind: 'skill', step: 'upload' });
    for (const k of skills) {
      const r = (report && report.clips && report.clips[k]) || {};
      checks[k] = { attempts: attempts[k], why: why[k] || '', seamFirst: r.seamFirst, seamLast: r.seamLast, blinkFrames: r.blinkFrames, cutFrames: r.cutFrames, vision: vision[k] || null,
        // 2026-10-19：贴边是哪一边、几帧（出片那一步 srcEdge / 对齐后画布 cutSide）+ 每一次出片的结果
        srcEdgeFrames: r.srcEdgeFrames, srcEdge: r.srcEdge || null, cutSide: r.cutSide || null, tries: tries[k] || [] };
      if (why[k]) {
        failed.push(k);
        // 贴边没过：碰边那一帧的缩略图传一张进桶（只有那一帧、白底 320px；文件名只有单号和本领，不带宠物 / 人），给人看到底哪儿出了画面
        if (why[k] === 'edge' && storage && r.edgeShot) {
          try {
            const shotPath = path.join(final, r.edgeShot);
            if (fs.existsSync(shotPath)) {
              const put = await Promise.race([storage.put(`pets/skill/_rejects/${jobId}-${k}.jpg`, fs.readFileSync(shotPath), { contentType: 'image/jpeg' }),
                new Promise((_, rej) => setTimeout(() => rej(new Error('upload_timeout')), Math.max(1000, Math.min(20000, deadlineAt - Date.now()))))]);
              if (put && put.url) checks[k].edgeShot = put.url;
            }
          } catch (e) { /* 传不上不影响这一单 */ }
        }
        continue;
      }
      // 这一段多长（对齐后 report 的 seconds）：前端按它算什么时候切回呼吸（1.4.1 起；老前端不认、照旧 10 秒）
      const ms = Number(r.seconds) > 0 ? Math.round(Number(r.seconds) * 1000) : 0;
      if (!storage) { clips[k] = { webp: path.join(final, k + '.webp'), gif: path.join(final, k + '.gif'), ...(ms ? { ms } : {}) }; continue; }   // 测试：不上传
      const key = `pets/skill/${jobId}-${k}`;
      const cap = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('upload_timeout')), Math.max(1000, deadlineAt - Date.now())))]);
      const webp = (await cap(storage.put(`${key}.webp`, fs.readFileSync(path.join(final, k + '.webp')), { contentType: 'image/webp' }))).url;
      const gif = (await cap(storage.put(`${key}.gif`, fs.readFileSync(path.join(final, k + '.gif')), { contentType: 'image/gif' }))).url;
      try { const raw = path.join(out, k, '_blue.mp4'); if (fs.existsSync(raw)) await cap(storage.put(`${key}-raw.mp4`, fs.readFileSync(raw), { contentType: 'video/mp4' })); } catch (e) { /* 只是留证据 */ }
      alive();
      clips[k] = { webp, gif, ...(ms ? { ms } : {}) };
    }
    return finish({ status: 'succeeded', kind: 'skill', clips, failed, checks, tokens, diag: diagOf(runs), ...(overdue ? { alert: 'account_overdue' } : {}), workDir: opts.keepWork ? work : undefined });
  } catch (e) {
    return finish({ status: 'failed', kind: 'skill', error: String((e && e.message) || e).slice(0, 500), diag: diagOf(runs) });
  } finally {
    if (work && !opts.keepWork) { try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) {} }
  }
  })();
  // 谁先到谁说了算：整单正常跑完 / 抛错 → inner；整单到点 → timeout。timeout 先到时 inner 里还在跑的那一路已被 finished 拦住、不再写 jobs。
  try { return await Promise.race([inner, timeout]); } finally { clearTimeout(timer); inner.catch(() => {}); }
}

export default { runSkillJob, judgeClip, ourPetMedia, SKILL_KEYS };
