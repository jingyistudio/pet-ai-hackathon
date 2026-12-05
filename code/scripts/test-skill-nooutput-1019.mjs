/**
 * 「做成动作」一段都没出来时别再白花钱、别再瞒着（2026-10-19）—— 吃真文件
 * 跑法：node scripts/test-skill-nooutput-1019.mjs
 *
 * 由来：加工厂镜像没装 cv2，对齐那一步每单都崩 → 每段 no_output → 换种子重出一次（又花一次钱）照崩 → 回 succeeded、0 段；
 *   后台照记 settled.succeeded；子进程那句报错哪儿都没留。10-19 那晚四单 24 次出片全白花，healthz 还显示「成功 3」。
 *
 *   O1 对齐崩了（出片 code=0、report.json 没有）：每段 why=no_output、attempts=1——不再换种子重出；出片子进程只跑了 1 次
 *   O2 结局里带 diag：退出码 + stderr 尾巴（能看到 ModuleNotFoundError），网址抹掉（桶是公开的）
 *   O3 桶文件（makeRecord）只抄 diag 白名单里的东西、再抹一道网址；[skill] 日志那行带 diag=code:1 …
 *   O4 质检不合格（比如接缝差）照旧换种子重出一次（attempts=2）——只有 no_output 不重出
 *   O5 后台：0 段进宠物身上记 settled.empty，不再算 succeeded；没过的每段记一条 skill_clip_failed（带 why）
 *   O6 只停做成动作的开关 SKILL_GEN_KILL：/api/me 给 left=0、pending=false（不给 null）；/api/genai/skill 直接回 disabled
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);

const { runSkillJob, diagOf } = await import(ROOT + '/tools/pet-video-pipeline/skill-job.mjs');
const { makeRecord, diagLine } = await import(ROOT + '/tools/pet-video-pipeline/job-state.mjs');

// 假出片：在 --out 下写 _gen.json（出片成功、花了钱），对齐那一步「崩了」——不写 final/report.json
const CRASH = 'Traceback (most recent call last):\n  File "/app/tools/pet-video-pipeline/_skillset.py", line 140, in cmd_align\n    import cv2\nModuleNotFoundError: No module named \'cv2\'\n下载 https://7072-prod.cos.ap-shanghai.myqcloud.com/pets/idle/abc.webp 好了';
function fakeRunSet(calls, { reportFor } = {}) {
  return async (args) => {
    calls.push(args.slice());
    const out = args[args.indexOf('--out') + 1];
    const skills = args[args.indexOf('--skills') + 1].split(',');
    fs.mkdirSync(path.join(out, 'final'), { recursive: true });
    const gp = path.join(out, '_gen.json');
    const prev = fs.existsSync(gp) ? JSON.parse(fs.readFileSync(gp, 'utf8')) : {};
    for (const k of skills) prev[k] = { code: 0, tokens: 49761, model: 'doubao-seedance-2-0-mini-260615' };
    fs.writeFileSync(gp, JSON.stringify(prev));
    if (reportFor) { fs.writeFileSync(path.join(out, 'final', 'report.json'), JSON.stringify(reportFor(skills))); return { code: 0, err: '' }; }
    return { code: 1, err: CRASH };
  };
}

section('O1 / O2 对齐崩了');
const calls = [];
const jobs = new Map();
const r1 = await runSkillJob('skill-test-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake', 'highfive', 'spin'], dry: true }, jobs, { runSet: fakeRunSet(calls) });
check('O1 结局：succeeded、0 段、三段都进 failed', r1.status === 'succeeded' && Object.keys(r1.clips || {}).length === 0 && r1.failed.length === 3, JSON.stringify(r1.failed));
check('O1 每段 why=no_output、attempts=1（不重出）', ['shake', 'highfive', 'spin'].every((k) => r1.checks[k].why === 'no_output' && r1.checks[k].attempts === 1), JSON.stringify(r1.checks));
check('O1 出片子进程只跑了 1 次（以前是 1 + 3 次重出，钱花两倍）', calls.length === 1, String(calls.length));
check('O2 diag 带退出码和报错原文', r1.diag && r1.diag.runs === 1 && r1.diag.bad[0].code === 1 && /ModuleNotFoundError: No module named 'cv2'/.test(r1.diag.bad[0].err), JSON.stringify(r1.diag));
check('O2 diag 里的网址抹掉了', r1.diag && !/https?:\/\//.test(r1.diag.bad[0].err) && /<url>/.test(r1.diag.bad[0].err));
check('O2 全跑通时 diag 是 null', diagOf([{ code: 0, err: 'x' }]) === null);

section('O3 桶文件 / 日志');
const rec = makeRecord('skill-test-1', Object.assign({}, r1, { diag: { runs: 1, bad: [{ code: 1, err: 'boom https://a.b/c.webp end', extra: 'x' }] }, workDir: '/tmp/x' }), { createdAt: 'c', startedAt: 's', now: Date.now(), bootId: 'b' });
check('O3 桶文件有 diag，网址抹掉，白名单外的字段不抄', rec.diag && rec.diag.bad[0].err === 'boom <url> end' && !('extra' in rec.diag.bad[0]) && !('workDir' in rec), JSON.stringify(rec.diag));
const recFail = makeRecord('skill-test-2', { status: 'failed', error: 'job_timeout', diag: diagOf([{ code: 137, err: 'killed' }]) }, { createdAt: 'c', now: Date.now() });
check('O3 失败的单也带 diag', recFail.diag && recFail.diag.bad[0].code === 137);
const recRun = makeRecord('skill-test-3', { status: 'running', step: 'gen', diag: { runs: 1, bad: [{ code: 1, err: 'x' }] } }, { createdAt: 'c', now: Date.now() });
check('O3 还在跑的不带 diag（只在结局里放）', !('diag' in recRun));
check('O3 日志那一截：diag=code:1 + stderr 最后一行', diagLine(r1.diag).startsWith('diag=code:1 ') && /好了/.test(diagLine(r1.diag)) && !/https?:/.test(diagLine(r1.diag)), diagLine(r1.diag));

section('O4 质检不合格照旧重出');
const calls4 = [];
const rep = (skills) => ({ clips: Object.fromEntries(skills.map((k) => [k, { seamFirst: 30, seamLast: 1, blinkFrames: 0, cutFrames: 0, mode: 'bm', srcEdgeFrames: 0 }])) });
const r4 = await runSkillJob('skill-test-4', { idleWebp: 'https://x/a.webp', kind: '小狗', skills: ['shake'], dry: true }, new Map(), { runSet: fakeRunSet(calls4, { reportFor: rep }) });
check('O4 接缝差超了 → seam_first、attempts=2、出片跑了 2 次；全跑通 diag=null', r4.checks.shake.why === 'seam_first' && r4.checks.shake.attempts === 2 && calls4.length === 2 && r4.diag === null, JSON.stringify(r4.checks));

section('O5 后台结账');
const anim = fs.readFileSync(ROOT + '/lib/skill-anim.js', 'utf8');
check('O5 0 段记 settled.empty、有段才记 succeeded', /noteSkill\('settled', \(r\.added \|\| \[\]\)\.length \? 'succeeded' : 'empty'\)/.test(anim));
check('O5 没过的每段记 skill_clip_failed（带 why / attempts / 单号）', /export async function logSkillFails\(/.test(anim) && /'skill_clip_failed'/.test(anim) && /why: \(ck && ck\.why\)/.test(anim) && /await logSkillFails\(petId, row && row\.owner_id, jobId, r\.failed, st\.checks\)/.test(anim));

section('O6 做成动作给谁用（lib/skill-gate.js：默认只给管理员 / SKILL_GEN_OPEN 放给所有人 / SKILL_GEN_KILL 谁都停）');
const gate = await import(ROOT + '/lib/skill-gate.js');
check('O6 什么都不设：管理员能用、普通用户不能', gate.skillGenOpenFor({ admin: true }, {}) === true && gate.skillGenOpenFor({ admin: false }, {}) === false);
check('O6 SKILL_GEN_OPEN=1 / true / on：普通用户也能用', ['1', 'true', ' on '].every((v) => gate.skillGenOpenFor({ admin: false }, { SKILL_GEN_OPEN: v })) && !gate.skillGenOpenFor({ admin: false }, { SKILL_GEN_OPEN: '0' }));
check('O6 SKILL_GEN_KILL=1：谁都停，管理员也停，压过 SKILL_GEN_OPEN', !gate.skillGenOpenFor({ admin: true }, { SKILL_GEN_KILL: '1' }) && !gate.skillGenOpenFor({ admin: false }, { SKILL_GEN_KILL: 'yes', SKILL_GEN_OPEN: '1' }));
const me = fs.readFileSync(ROOT + '/api/me/index.js', 'utf8');
check('O6 /api/me：用不了时 skillGen 不给 null，给 left=0 / pending=false / learning=[]；按管理员判断', /if \(skillOff && p\.skillGen\) Object\.assign\(p\.skillGen, \{ left: 0, pending: false, learning: \[\], task: '', needIdle: false \}\);/.test(me) && /const skillOff = !skillGenOpenFor\(\{ admin: isAdmin \}\);/.test(me));
check('O6 /api/me：对账结账在判断之前（在飞的单不受影响）', me.indexOf('reconcileOwnerSkills(auth.userId, clipUrlPair)') > 0 && me.indexOf('reconcileOwnerSkills(auth.userId, clipUrlPair)') < me.indexOf('const skillOff = '));
const sk = fs.readFileSync(ROOT + '/api/genai/skill.js', 'utf8');
// 10-19 管理员换模型那一批：admin 先算出来（换模型也要用），闸还是同一道
const iGate = sk.indexOf("if (!skillGenOpenFor({ admin })) {");
check('O6 /api/genai/skill：用不了直接回 disabled，在派活之前', iGate > 0 && /const admin = isQuotaAdmin\(auth\.openid\);/.test(sk) && iGate < sk.indexOf('reserveSkill(petId') && /noteSkill\('blocked', skillGenKilled\(\) \? 'skill_kill' : 'skill_hidden'\);\n\s*return json\(res, 200, \{ status: 'disabled' \}\);/.test(sk));
const task = fs.readFileSync(ROOT + '/api/genai/task.js', 'utf8');
check('O6 /api/genai/task（问进度）不看这道闸：在飞的单照常回结果', !/skillGenOpenFor|skillGenKilled|skill-gate/.test(task));
const fe = fs.readFileSync(ROOT + '/miniprogram/pages/pet/pet-page.js', 'utf8'); // 10-19 起首页逻辑在 pet-page.js（pet.js 只剩一行注册）
// 1.3.7（线上正式版 ac0849dc）/ 1.3.9 体验版 / 1.4.0 包里这两句一字不差（10-19 git grep 核过），开关就是靠它们不用发新版
check('O6 前端靠的那条还在：「做成动作」要 left>0（left=0 入口自己消失）', fe.includes('out.skillMakeOn = !!(pet.animUnlocked && sg && !sg.pending && !sg.needIdle && Number(sg.left) > 0 && todo.length && pet.idleAnim);'));
// 1.4.0（78977caa）起多一个条件：本机缓存那一遍（_fromCache）只摆不删——修「点完做成动作马上出『重新试一次』」，细节见 test-skill-stuck-cache-1019
check('O6 前端靠的那条还在：pending=false 时清掉本机「学着呢」记录（缓存那一遍不删）', fe.includes("if (sg && !sg.pending && !pet._fromCache) { try { wx.removeStorageSync('mm_skill_task_' + pet.id); } catch (e) {} return []; }"));

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
