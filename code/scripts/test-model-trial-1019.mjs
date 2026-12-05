/**
 *
 * 跑法：node scripts/test-model-trial-1019.mjs   （不连库、不花钱：火山请求全部被本测试拦下来假回）
 *
 *   M  lib/genai/model-choice.js：视频只认白名单（11-16 起只剩 2.0-mini / 2.0-fast）、出图认 doubao-seedream-*、尺寸档位 / 宽x高、
 *      默认尺寸跟着模型走（5.5 → 1536²）；不是管理员带了也不认；管理员带错 → bad
 *   I1 出图：管理员带 5.0 pro + 1.5K → 两发都是它（第一发 5xx 同参数再试），绝不掉到兜底模型；回包带 trial / size
 *   I2 出图：管理员带的模型回 4xx → 不重试、也不换兜底模型（出来的一定是要试的那个，失败就直说）
 *   I3 出图：没带 → 主力 5.5 @1536 一发就成（2026-11-16 换代后线上用户的默认路）
 *   I4 出图：火山回欠费 → 只发 1 次（不重试、不换兜底模型）、原因码 account_overdue、欠费灯 image +1
 *   T  小助手：火山回欠费 → 第一个模型就收手（不再换下一个）、返回 null、欠费灯 text +1
 *   A  欠费灯：最近 1 小时才算亮；只有个数和时间，没有回包原文；普通 403 / 限流不点灯
 *   W1 后台派呼吸 / 做成动作：带了 model 才往加工厂传 model，没带的回包一个字不多
 *   W2 加工厂做成动作：opts.model → 出片参数 --model <它> --fallback-model ''（不兜底）；没带照旧
 *   W3 每段每次出片失败：tries 里带 status（报错里认出的 HTTP 码）+ err（前 200 字）+ 实际用的 model
 *   W4 真起加工厂：/healthz 报 model / fallbackModel / skillModel 和来源（env / default），默认 2.0-mini；不报别的环境变量
 *   S  源码：/idle 收 model 走白名单、试模型不兜底；三个接口都只认管理员；gen-fullchain 报错带状态码；/healthz 挂 arrears
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const imp = (rel) => import(pathToFileURL(ROOT + rel).href);

const PRO = 'doubao-seedream-5-0-pro-260628';
const FLASH = 'doubao-seedream-5-0-flash-260915';
const S55 = 'doubao-seedream-5-5-261028';
const MINI = 'doubao-seedance-2-0-mini-260615';
const FAST = 'doubao-seedance-2-0-fast-260128';
// 2026-11-16：1.0-pro / 1.0-pro-fast 11-24 关停，已从试模型白名单删掉（试模型不兜底，留着只会试出一单硬失败）。
const PF = 'doubao-seedance-1-0-pro-fast-251015';
const P10 = 'doubao-seedance-1-0-pro-250528';

section('M 选模型（lib/genai/model-choice.js）');
{
  const mc = await imp('/lib/genai/model-choice.js');
  check('M 视频默认 = 2.0-mini；白名单只剩 2.0-mini 和 2.0-fast，没有 1.0-pro / 1.0-pro-fast（11-24 关停）', mc.SEEDANCE_DEFAULT === MINI && mc.VIDEO_TRIAL_MODELS.length === 2 && mc.VIDEO_TRIAL_MODELS.includes(MINI) && mc.VIDEO_TRIAL_MODELS.includes(FAST) && !mc.VIDEO_TRIAL_MODELS.some((m) => /seedance-1-0/.test(m)), JSON.stringify(mc.VIDEO_TRIAL_MODELS));
  check('M 视频只认白名单：1.0-pro / 1.0-pro-fast / 2.0 标准版 / 任意字符串 / 注入一律不认', mc.pickVideoModel(FAST) === FAST && mc.pickVideoModel(PF) === '' && mc.pickVideoModel(P10) === '' && mc.pickVideoModel('doubao-seedance-2-0-260128') === '' && mc.pickVideoModel('x; rm -rf') === '' && mc.pickVideoModel('') === '');
  check('M 出图认 doubao-seedream-* 一族（5.5 / 5.0 pro / flash / 4.5），别的不认', mc.pickImageModel(S55) === S55 && mc.pickImageModel(PRO) === PRO && mc.pickImageModel(FLASH) === FLASH && mc.pickImageModel('doubao-seedream-4-5-251128') !== '' && mc.pickImageModel('doubao-seedance-2-0-mini-260615') === '' && mc.pickImageModel('doubao-seedream-5-0-pro"') === '' && mc.pickImageModel('gpt-image-1') === '');
  check('M 尺寸：档位 1K / 1.5K / 2K / 4K、宽x高在 [921600, 16777216] 像素内；太小 / 太大 / 乱写不认', mc.pickImageSize('1.5K') === '1.5K' && mc.pickImageSize('2048x2048') === '2048x2048' && mc.pickImageSize('1536x1536') === '1536x1536' && mc.pickImageSize('512x512') === '' && mc.pickImageSize('9999x9999') === '' && mc.pickImageSize('2K;') === '');
  check('M 默认尺寸跟着模型走：5.5 → 1536²，flash / 5.0 pro → 2048²，4.0 → 1024²', mc.defaultImageSize(S55) === '1536x1536' && mc.defaultImageSize(FLASH) === '2048x2048' && mc.defaultImageSize(PRO) === '2048x2048' && mc.defaultImageSize('doubao-seedream-4-0-250828') === '1024x1024' && mc.defaultImageSize('') === '2048x2048');
  check('M 管理员只带 5.5 → 尺寸默认 1536²（¥0.18 那档）', mc.adminImageChoice({ model: S55 }, true).size === '1536x1536');
  const a = mc.adminImageChoice({ model: PRO, size: '1.5K' }, false);
  check('M 🔴 不是管理员：带了 model / size 也当没带', a.model === '' && a.size === '' && a.bad === '');
  const b = mc.adminImageChoice({ model: PRO }, true);
  check('M 管理员只带 model → 尺寸取默认 2048²', b.model === PRO && b.size === '2048x2048' && !b.bad);
  check('M 管理员带错模型 / 尺寸 → bad（接口回 400 直说，不默默用默认模型）', mc.adminImageChoice({ model: 'nope' }, true).bad === 'model' && mc.adminImageChoice({ model: PRO, size: '7K' }, true).bad === 'size');
  check('M 管理员没带 → 什么都不换', mc.adminImageChoice({ imageUrl: 'x' }, true).model === '' && mc.adminVideoChoice({}, true).model === '');
  check('M 视频：管理员带白名单里的 → 认；带别的（含已关停的 1.0-pro-fast）→ bad；不是管理员 → 不认', mc.adminVideoChoice({ model: FAST }, true).model === FAST && mc.adminVideoChoice({ model: 'x' }, true).bad === 'model' && mc.adminVideoChoice({ model: PF }, true).bad === 'model' && mc.adminVideoChoice({ model: FAST }, false).model === '');
}

// ── 出图 / 小助手：把火山请求拦下来假回 ───────────────────────
process.env.ARK_API_KEY = 'test-no-call';
delete process.env.GEN_VISION_IDENTITY;
const realFetch = globalThis.fetch;
let calls = [];
let script = []; // 每次请求依次取一个回包 { status, body }
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!/volces\.com/.test(u)) return realFetch(url, opts);
  let body = {}; try { body = JSON.parse(opts.body || '{}'); } catch (e) { /* 非 JSON */ }
  calls.push({ url: u, body });
  const next = script.length ? script.shift() : { status: 200, body: { data: [{ url: 'https://ark.example/x.png' }], usage: { total_tokens: 1 } } };
  return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'Content-Type': 'application/json' } });
};
const arrears = await imp('/lib/ark-arrears.js');
const prov = await imp('/lib/genai/provider.js');
const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const imgCalls = () => calls.filter((c) => /images\/generations/.test(c.url));

section('I 出图（管理员这一单换模型）');
{
  arrears._resetArrears();
  calls = []; script = [{ status: 500, body: { error: { code: 'InternalServiceError', message: 'oops' } } }];
  const r = await prov.generateImage({ imageRef: IMG, model: PRO, size: '1.5K' });
  const ic = imgCalls();
  check('I1 两发都是 5.0 pro @1.5K（第一发 5xx 同参数再试），没有掉到兜底模型', ic.length === 2 && ic.every((c) => c.body.model === PRO && c.body.size === '1.5K'), JSON.stringify(ic.map((c) => [c.body.model, c.body.size])));
  check('I1 回包：ok、model=5.0 pro、trial、size=1.5K、rung=retry', r.ok && r.model === PRO && r.trial === true && r.size === '1.5K' && r.rung === 'retry', JSON.stringify({ ok: r.ok, model: r.model, trial: r.trial, size: r.size, rung: r.rung }));
  check('I1 口令和照片照旧（同一份 image-cn-v1、只传一张图、带水印）', ic[0].body.prompt && ic[0].body.prompt.length > 200 && Array.isArray(ic[0].body.image) && ic[0].body.image.length === 1 && ic[0].body.watermark === true);

  calls = []; script = [{ status: 400, body: { error: { code: 'InvalidParameter', message: 'size not supported' } } }];
  const r2 = await prov.generateImage({ imageRef: IMG, model: FLASH, size: '4K' });
  check('I2 管理员带的模型回 4xx → 只发 1 次、不换兜底模型、失败直说（model 还是要试的那个）', imgCalls().length === 1 && imgCalls()[0].body.model === FLASH && !r2.ok && r2.model === FLASH && r2.code === 'upstream_4xx', JSON.stringify({ n: imgCalls().length, model: r2.model, code: r2.code }));

  calls = []; script = [];
  const r3 = await prov.generateImage({ imageRef: IMG });
  check('I3 没带：主力 5.5 @1536 一发就成、不带 trial（2026-11-16 换代后线上用户的默认路）', imgCalls().length === 1 && imgCalls()[0].body.model === S55 && imgCalls()[0].body.size === '1536x1536' && r3.ok && r3.model === S55 && !r3.trial, JSON.stringify(imgCalls().map((c) => [c.body.model, c.body.size])));

  const tm = prov.imageGenStats().ms;
  check('I3 /healthz img.ms 只记线上用户的路：上面两单管理员试模型（一发等 120 秒）不混进来，I3 这一单记了', tm && tm.first.n === 1 && tm.ark.n === 1, JSON.stringify(tm));

  calls = []; script = [{ status: 403, body: { error: { code: 'AccountOverdueError', message: 'The request failed because your account has an overdue balance.' } } }];
  const r4 = await prov.generateImage({ imageRef: IMG });
  check('I4 火山欠费：只发 1 次（不重试、不换兜底模型）、原因码 account_overdue', imgCalls().length === 1 && !r4.ok && r4.code === 'account_overdue', JSON.stringify({ n: imgCalls().length, code: r4.code }));
  const s = arrears.arrearsStats();
  check('I4 欠费灯亮：lit、最近 1 小时 1 次、来源 image', s.lit && s.lastHour === 1 && s.by.image === 1, JSON.stringify(s));
}

section('T 小助手碰上欠费');
{
  arrears._resetArrears();
  const { arkChat } = await imp('/lib/ark-text.js');
  calls = []; script = [{ status: 403, body: { error: { code: 'AccountOverdueError', message: 'overdue balance' } } }, { status: 200, body: { choices: [{ message: { content: 'hi' } }] } }];
  const r = await arkChat({ messages: [{ role: 'user', content: 'x' }], tag: 'assistant', deadlineMs: 5000 });
  const tc = calls.filter((c) => /chat\/completions/.test(c.url));
  check('T 第一个模型回欠费就收手（不再换下一个白等）、返回 null', tc.length === 1 && r === null, JSON.stringify({ n: tc.length, r }));
  check('T 欠费灯 text +1', arrears.arrearsStats().by.text === 1);
  script = [{ status: 403, body: { error: { code: 'AccessDenied', message: 'no access to model' } } }, { status: 200, body: { choices: [{ message: { content: 'hi' } }] } }];
  calls = [];
  const r2 = await arkChat({ messages: [{ role: 'user', content: 'x' }], tag: 'assistant', deadlineMs: 5000 });
  check('T 普通 403（没开通）照旧换下一个模型、不点欠费灯', calls.filter((c) => /chat\/completions/.test(c.url)).length === 2 && r2 && r2.text === 'hi' && arrears.arrearsStats().by.text === 1);
}

section('A 欠费灯');
{
  arrears._resetArrears();
  const now = Date.now();
  arrears.noteArrears('skill', now - 2 * 3600 * 1000);
  check('A 两小时前的不算亮', !arrears.arrearsStats(now).lit && arrears.arrearsStats(now).lastHour === 0 && arrears.arrearsStats(now).total === 1);
  arrears.noteArrears('idle', now - 10 * 60 * 1000);
  const s = arrears.arrearsStats(now);
  check('A 十分钟前的算：lit、lastHour=1、lastAt 是时间、by 分来源', s.lit && s.lastHour === 1 && s.total === 2 && typeof s.lastAt === 'string' && s.by.skill === 1 && s.by.idle === 1);
  check('A 只有个数和时间：没有回包原文这种字段', Object.keys(s).sort().join() === 'by,lastAt,lastHour,lit,total');
  check('A 普通 403 / 限流 / 内容拦截不点灯；欠费的几种写法都点', !arrears.noteArkError('x', 403, 'AccessDenied') && !arrears.noteArkError('x', 429, 'RateLimitExceeded') && !arrears.noteArkError('x', 400, 'OutputImageSensitiveContentDetected')
    && arrears.noteArkError('x', 403, 'AccountOverdueError') && arrears.noteArkError('x', '', '账户已欠费'));
  check('A 来源名乱写 → 记成 other', (arrears.noteArrears('<script>'), arrears.arrearsStats().by.other === 1));
}
globalThis.fetch = realFetch;

section('W1 后台派活：带了 model 才传');
{
  const got = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ url: req.url, body: JSON.parse(b || '{}') }); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jobId: 'j-' + got.length })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.PETVIDEO_WORKER_URL = 'http://127.0.0.1:' + srv.address().port;
  const { dispatchIdle } = await imp('/api/genai/video.js');
  const { dispatchSkill } = await imp('/api/genai/skill.js');
  const j1 = await dispatchIdle('https://x/a.png', { deadline: Date.now() + 3000, model: FAST });
  const j2 = await dispatchIdle('https://x/a.png', { deadline: Date.now() + 3000 });
  const j3 = await dispatchSkill({ idleWebp: 'https://x/a.webp', kind: '小狗', skills: ['shake'], model: FAST }, Date.now() + 3000);
  check('W1 呼吸：带 model → 传 model；没带 → 回包只有 imageUrl', j1 && j2 && got[0].body.model === FAST && Object.keys(got[1].body).join() === 'imageUrl', JSON.stringify(got.slice(0, 2).map((g) => g.body)));
  check('W1 做成动作：payload 里的 model 原样传过去', j3 && j3.jobId && got[2].url === '/skill' && got[2].body.model === FAST);
  srv.close();
}

section('W2 / W3 加工厂做成动作：换模型 + 每次出片的报错');
{
  const { runSkillJob, genErrOf } = await imp('/tools/pet-video-pipeline/skill-job.mjs');
  const seen = [];
  const fake = (gen) => async (args) => {
    seen.push(args);
    const out = args[args.indexOf('--out') + 1];
    fs.mkdirSync(path.join(out, 'final'), { recursive: true });
    fs.writeFileSync(path.join(out, '_gen.json'), JSON.stringify(gen));
    return { code: 1, err: 'x' };
  };
  const ERR = 'Error: seedance: HTTP 429 RateLimitExceeded.EndpointRPMExceeded too many requests https://ark.cn-beijing.volces.com/x?id=1';
  delete process.env.SEEDANCE_MODEL_SKILL; delete process.env.SEEDANCE_FALLBACK_MODEL;
  const r = await runSkillJob('skill-trial-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake'], model: FAST }, new Map(), { runSet: fake({ shake: { code: 1, tokens: 0, err: ERR, model: FAST } }), check: async () => ({ ok: false, reason: 'skip' }) });
  const a = seen[0];
  const iM = a.indexOf('--model'); const iF = a.indexOf('--fallback-model');
  check('W2 opts.model → --model 2.0-fast + --fallback-model ""（不兜底，出来的一定是它）', iM >= 0 && a[iM + 1] === FAST && iF >= 0 && a[iF + 1] === '', JSON.stringify(a.slice(iM, iM + 4)));
  const t = r.checks && r.checks.shake && r.checks.shake.tries;
  check('W3 tries 带 status=429、err 前 200 字（网址抹掉）、model', Array.isArray(t) && t.length >= 1 && t[0].status === 429 && t[0].err.length <= 200 && /RateLimitExceeded/.test(t[0].err) && !/volces\.com/.test(t[0].err) && t[0].model === FAST, JSON.stringify(t && t[0]));
  seen.length = 0;
  await runSkillJob('skill-trial-2', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake'] }, new Map(), { runSet: fake({ shake: { code: 1, tokens: 0, err: 'boom' } }), check: async () => ({ ok: false, reason: 'skip' }) });
  check('W2 没带 model（环境变量也没设）→ 不传 --model / --fallback-model（照旧用 gen-skill-set 的默认 2.0-mini）', seen[0] && seen[0].indexOf('--model') < 0 && seen[0].indexOf('--fallback-model') < 0);
  check('W3 genErrOf：认 HTTP 码 / status=；没码就只给 err；空报错什么都不给', genErrOf('seedance: HTTP 403 AccountOverdueError').status === 403 && genErrOf('x status=502 y').status === 502 && !('status' in genErrOf('Traceback boom')) && Object.keys(genErrOf('')).length === 0);
}

section('W4 真起加工厂看 /healthz');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wkmodel-'));
  const mkEnv = (port, extra = {}) => {
    const e = Object.assign({}, process.env, { PORT: String(port), ARK_API_KEY: 'dry-no-call', STORAGE_PROVIDER: 'local', STORAGE_LOCAL_DIR: dir, NODE_NO_WARNINGS: '1', SECRET_THING: 'should-not-leak' }, extra);
    for (const k of ['SEEDANCE_MODEL', 'SEEDANCE_FALLBACK_MODEL', 'SEEDANCE_MODEL_SKILL']) if (!(k in extra)) delete e[k];
    return e;
  };
  const get = async (port) => { try { const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(3000) }); return await r.json(); } catch (e) { return null; } };
  const up = async (port) => { for (let i = 0; i < 60; i++) { const h = await get(port); if (h) return h; await sleep(150); } return null; };
  const p1 = 23000 + Math.floor(Math.random() * 5000); const p2 = p1 + 1;
  const A = spawn('node', [ROOT + '/tools/pet-video-pipeline/idle-worker.mjs'], { env: mkEnv(p1), stdio: 'ignore' });
  const B = spawn('node', [ROOT + '/tools/pet-video-pipeline/idle-worker.mjs'], { env: mkEnv(p2, { SEEDANCE_MODEL: 'doubao-seedance-1-5-pro-251215', SEEDANCE_MODEL_SKILL: FAST }), stdio: 'ignore' });
  try {
    const hA = await up(p1); const hB = await up(p2);
    check('W4 没设环境变量：model = fallbackModel = skillModel = 2.0-mini，来源都是 default', !!hA && hA.model === MINI && hA.fallbackModel === MINI && hA.skillModel === MINI && hA.modelFrom === 'default' && hA.fallbackFrom === 'default' && hA.skillModelFrom === 'default', hA && JSON.stringify({ m: hA.model, f: hA.fallbackModel, s: hA.skillModel, mf: hA.modelFrom }));
    check('W4 设了 SEEDANCE_MODEL / SEEDANCE_MODEL_SKILL：报出来的就是它们、来源 env（一眼看出线上被环境变量盖成 1.5-pro）', !!hB && hB.model === 'doubao-seedance-1-5-pro-251215' && hB.modelFrom === 'env' && hB.skillModel === FAST && hB.skillModelFrom === 'env' && hB.fallbackFrom === 'default');
    check('W4 别的环境变量一个字不报（钥匙 / 存储 / 随便一个）', !!hA && !/dry-no-call|should-not-leak|wkmodel-/.test(JSON.stringify(hA)));
  } finally { A.kill(); B.kill(); }
}

section('S 源码');
{
  const w = readFileSync(ROOT + '/tools/pet-video-pipeline/idle-worker.mjs', 'utf8');
  check('S /idle 收 model 只走白名单（pickVideoModel），试模型不兜底', /trialModel = pickVideoModel\(b\.model\)/.test(w) && /'--model', trialModel \|\| MODEL, '--fallback-model', trialModel \? '' : FALLBACK_MODEL/.test(w));
  check('S /skill 收 model 只走白名单', /const trialModel = pickVideoModel\(b\.model\)/.test(w) && /\.\.\.\(trialModel \? \{ model: trialModel \} : \{\}\)/.test(w));
  check('S 默认模型从 model-choice 拿（不再写死 1.5-pro）', /const MODEL = process\.env\.SEEDANCE_MODEL \|\| SEEDANCE_DEFAULT;/.test(w) && !/SEEDANCE_MODEL \|\| 'doubao-seedance-1-5-pro/.test(w));
  for (const [f, re] of [['api/genai/image.js', /adminImageChoice\(body, isQuotaAdmin\(auth\.openid\)\)/], ['api/genai/video.js', /adminVideoChoice\(body, isQuotaAdmin\(auth\.openid\)\)/], ['api/genai/skill.js', /adminVideoChoice\(body, admin\)/]]) {
    check(`S ${f} 只认管理员（isQuotaAdmin）`, re.test(readFileSync(ROOT + '/' + f, 'utf8')));
  }
  const gf = readFileSync(ROOT + '/tools/pet-video-pipeline/gen-fullchain.mjs', 'utf8');
  check('S gen-fullchain 建任务失败的报错带 HTTP 状态码和错误码', /seedance: HTTP \$\{cj\.status\} \$\{cj\.code \|\| ''\}/.test(gf));
  const gs = readFileSync(ROOT + '/tools/pet-video-pipeline/gen-skill-set.mjs', 'utf8');
  check("S gen-skill-set：--fallback-model '' 也会往下传（null 才是没传）", /arg\('fallback-model', null\)/.test(gs) && /if \(FALLBACK != null\) a\.push\('--fallback-model', FALLBACK\)/.test(gs));
  const sv = readFileSync(ROOT + '/server.js', 'utf8');
  check('S /healthz 挂 arrears', /arrears: arrearsStats\(\)/.test(sv));
  const pj = readFileSync(ROOT + '/lib/petvideo-jobs.js', 'utf8'); const sa = readFileSync(ROOT + '/lib/skill-anim.js', 'utf8'); const vp = readFileSync(ROOT + '/lib/validate-photo.js', 'utf8');
  check('S 呼吸失败 / 做成动作 alert / 照片识别 都接上欠费灯', /noteArkError\('idle'/.test(pj) && /noteArrears\('skill'\)/.test(sa) && /noteArkError\('vision'/.test(vp));
  const pv = readFileSync(ROOT + '/lib/genai/provider.js', 'utf8');
  check('S provider 价格注释是现价 ¥0.023 / 千（不再写 0.0092 是现价）', /¥0\.023 \/ 千 tokens/.test(pv) && !/代价：无声单价 ¥0\.0092/.test(pv));
}

console.log(fails ? `\n❌ 有 ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
