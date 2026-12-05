/**
 *
 * 跑法：node scripts/test-skill-spin-v2-1019.mjs   （不花钱：加工厂出片那一步换成假的；火山请求全部拦下）
 *
 *   F  gen-fullchain --last-frame-same：真跑到「建任务」那一下（假火山），content＝文字 + 同一张图 role first_frame + role last_frame；不带参数照旧一张图
 *   K  gen-skill-set：只有转圈带 --last-frame-same、用 skill-spin-v2；--no-last-frame 能关掉；v1 口令还在
 *   P  skill-spin-v2.md：写了首尾帧 / 慢 / 头高度不变 / 背对尽量短 / 最后一帧就是输入图那一刻；负面那串照旧
 *   V  visionFramesFor / mergeVision：转圈看 0.7 / 0.85 / 1，正放倒放的看 0.3 / 0.5；任何一帧不过就算没过；判不了的帧不算
 *   J  runSkillJob 真跑（假出片 + 假视觉）：转圈问三帧、握手问两帧；第二帧不是同一只 → 不再问第三帧、why=not_same；全判不了 → unchecked 放行
 *   M  每段片子的时长 ms（1.4.1 切回呼吸按它算）：report seconds → 结局 clips[k].ms → 桶记录白名单 → 合并存库 → /api/me 读出；不像话的值不带；老片子没有 ms 照旧
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIPE = ROOT + '/tools/pet-video-pipeline';
let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };
const section = (t) => console.log('\n── ' + t);

section('F gen-fullchain 首尾帧');
{
  // 假火山：只收建任务那一下，记下 content，回一个错让 gen-fullchain 自己停（不往下下载、不花钱）
  const got = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { try { got.push(JSON.parse(b || '{}')); } catch (e) { got.push({}); } res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: { code: 'InvalidParameter', message: 'stop here (test)' } })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-'));
  const img = path.join(ROOT, 'miniprogram/assets/pet-cat-mini.png');
  const run = (extra) => new Promise((resolve) => {
    const cp = spawn('node', [PIPE + '/gen-fullchain.mjs', '--image', img, '--model', 'doubao-seedance-2-0-mini-260615', '--fallback-model', '', '--out', out, ...extra],
      { env: Object.assign({}, process.env, { ARK_API_KEY: 'test-no-call', ARK_BASE_URL: base }), stdio: 'ignore' });
    cp.on('close', (code) => resolve(code));
  });
  await run(['--last-frame-same']);
  await run([]);
  srv.close();
  const a = got[0] || {}; const b = got[1] || {};
  const ca = a.content || []; const cb = b.content || [];
  check('F 带 --last-frame-same：文字 + 两张图，role 分别是 first_frame / last_frame，且是同一张', ca.length === 3 && ca[1].role === 'first_frame' && ca[2].role === 'last_frame' && ca[1].image_url.url === ca[2].image_url.url && /^data:image\/jpeg;base64,/.test(ca[1].image_url.url), JSON.stringify(ca.map((x) => x.type + ':' + (x.role || ''))));
  check('F 不带：照旧文字 + 一张图、没有 role（线上呼吸那条不变）', cb.length === 2 && !cb[1].role, JSON.stringify(cb.map((x) => x.type + ':' + (x.role || ''))));
  check('F 首尾帧也照旧关声音（generate_audio:false）', a.generate_audio === false);
}

section('K gen-skill-set');
{
  const gs = fs.readFileSync(PIPE + '/gen-skill-set.mjs', 'utf8');
  check("K 转圈用 skill-spin-v2 + lastFrameSame；别的三样不带", /spin:\s+\{ prompt: 'skill-spin-v2',[^\n]*lastFrameSame: true/.test(gs) && !/shake:[^\n]*lastFrameSame/.test(gs) && !/highfive:[^\n]*lastFrameSame/.test(gs) && !/liedown:[^\n]*lastFrameSame/.test(gs));
  check('K 出片参数：lastFrameSame 才加 --last-frame-same，--no-last-frame 能关', /if \(SKILLS\[k\]\.lastFrameSame && !process\.argv\.includes\('--no-last-frame'\)\) a\.push\('--last-frame-same'\)/.test(gs));
  check('K v1 口令留着（回退用）', fs.existsSync(PIPE + '/prompts/skill-spin-v1.md'));
}

section('P 转圈口令 v2');
{
  const t = fs.readFileSync(PIPE + '/prompts/skill-spin-v2.md', 'utf8');
  const body = (t.match(/```text\s*([\s\S]*?)```/) || [])[1] || '';
  check('P 有 text 段、带 {{KIND}}', body.length > 800 && body.includes('{{KIND}}'));
  check('P 慢、头高度不变、不甩头、背对镜头那一下尽量短', /慢慢地、平稳地/.test(body) && /头的高度始终不变/.test(body) && /不甩头/.test(body) && /背对镜头的那一下[^。]*时间尽量短/.test(body));
  check('P 最后一帧就是输入图那一刻（同一张脸、同一个坐姿）', /最后一帧就是输入图里那一刻/.test(body) && /同一张脸/.test(body));
  check('P v1 那串负面照旧（不许笑 / 不许张嘴 / 不许超出画面 / 不许第二只）', /不要拟人的笑容/.test(body) && /不要张嘴、露牙或吐舌头/.test(body) && /不要让身体任何部位超出画面边缘/.test(body) && /不要出现第二只动物/.test(body));
  check('P 抬头写清为什么改、没改成转半圈', /脸都变了/.test(t) && /没改成「转半圈再转回来」/.test(t));
}

section('V 多帧判断（纯函数）');
const { visionFramesFor, mergeVision, runSkillJob } = await import(pathToFileURL(PIPE + '/skill-job.mjs').href);
{
  check('V 转圈（loop）看 0.7 / 0.85 / 1；正放倒放的看 0.3 / 0.5', visionFramesFor('loop').join() === '0.7,0.85,1' && visionFramesFor('bm').join() === '0.3,0.5' && visionFramesFor('bm:track').join() === '0.3,0.5' && visionFramesFor(undefined).join() === '0.3,0.5');
  const ok = (at) => ({ at, ok: true, same: true, deformed: false, reason: 'ok' });
  const m1 = mergeVision([ok(0.7), ok(0.85), ok(1)]);
  check('V 三帧都过 → same、frames 三条', m1.same === true && m1.deformed === false && m1.frames.length === 3 && !m1.unchecked);
  const m2 = mergeVision([ok(0.7), { at: 0.85, ok: true, same: false, deformed: false, reason: '脸不一样' }]);
  check('V 有一帧不是同一只 → same=false、at 记那一帧', m2.same === false && m2.at === 0.85 && m2.reason === '脸不一样');
  const m3 = mergeVision([{ at: 0.3, ok: true, same: true, deformed: true, reason: '多一条腿' }]);
  check('V 有一帧畸形 → deformed=true', m3.deformed === true && m3.same === true);
  const m4 = mergeVision([{ at: 0.3, ok: false, reason: 'http_403', status: 403, detail: 'x' }, { at: 0.5, ok: false, reason: 'timeout' }]);
  check('V 全判不了 → unchecked（带最后那一帧的原因）、frames 两条', m4.unchecked === 'timeout' && m4.frames.length === 2 && m4.frames[0].status === 403);
  const m5 = mergeVision([ok(0.3), { at: 0.5, ok: false, reason: 'timeout' }]);
  check('V 有过的、有判不了的 → 算过、记 unjudgedFrames', m5.same === true && m5.unjudgedFrames === 1 && !m5.unchecked);
}

section('J runSkillJob 真跑（假出片 + 假视觉）');
{
  const fake = (spinMode) => async (args) => {
    const out = args[args.indexOf('--out') + 1];
    fs.mkdirSync(path.join(out, 'final'), { recursive: true });
    fs.writeFileSync(path.join(out, '_gen.json'), JSON.stringify({ shake: { code: 0, tokens: 49761 }, spin: { code: 0, tokens: 50638 } }));
    const c = (mode) => ({ mode, seconds: mode === 'loop' ? 5.08 : 9.99, seamFirst: 5, seamLast: 5, blinkFrames: 0, cutFrames: 0, srcEdgeFrames: 0, srcEdge: { left: 0, right: 0, top: 0 }, cutSide: { left: 0, right: 0, top: 0 } });
    fs.writeFileSync(path.join(out, 'final', 'report.json'), JSON.stringify({ clips: { shake: c('bm'), spin: c(spinMode) } }));
    for (const k of ['shake', 'spin']) { fs.writeFileSync(path.join(out, 'final', k + '.webp'), 'w'); fs.writeFileSync(path.join(out, 'final', k + '.gif'), 'g'); }
    return { code: 0, err: '' };
  };
  // 假视觉：按调用顺序回结果，记下问了几次
  const mk = (answers) => { let i = 0; const f = async () => answers[Math.min(i++, answers.length - 1)]; f.calls = () => i; return f; };
  const same = { ok: true, same: true, deformed: false, reason: 'ok' };
  let v = mk([same, same, same, same, same]);
  let r = await runSkillJob('skill-v2test-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake', 'spin'] }, new Map(), { runSet: fake('loop'), check: v });
  check('J 都过：握手问 2 帧 + 转圈问 3 帧＝5 次；两段都交', v.calls() === 5 && Object.keys(r.clips).sort().join() === 'shake,spin' && r.checks.spin.vision.frames.length === 3 && r.checks.shake.vision.frames.length === 2, JSON.stringify({ calls: v.calls(), clips: Object.keys(r.clips || {}) }));
  check('J 转圈问的是 0.7 / 0.85 / 1（后三分之一 + 最后一帧），握手是 0.3 / 0.5', r.checks.spin.vision.frames.map((x) => x.at).join() === '0.7,0.85,1' && r.checks.shake.vision.frames.map((x) => x.at).join() === '0.3,0.5');
  v = mk([same, same, same, { ok: true, same: false, deformed: false, reason: '转回来脸变了' }, same, same, same, same]);
  r = await runSkillJob('skill-v2test-2', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake', 'spin'] }, new Map(), { runSet: fake('loop'), check: v });
  check('J 转圈第 2 帧（0.85）不是同一只 → 不问第 3 帧、why=not_same、换种子重出了一次', r.checks.spin.attempts === 2 && r.checks.spin.tries[0].why === 'not_same' && r.checks.spin.tries.length === 2, JSON.stringify(r.checks.spin.tries));
  v = mk([{ ok: false, reason: 'timeout' }]);
  r = await runSkillJob('skill-v2test-3', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['spin'] }, new Map(), { runSet: fake('loop'), check: v });
  check('J 全判不了 → unchecked 放行（同以前的口径）、三帧都问过', r.failed.length === 0 && r.checks.spin.vision.unchecked === 'timeout' && v.calls() === 3, JSON.stringify(r.checks.spin.vision));
}

section('M 每段片子的时长 ms');
{
  const fake = async (args) => {
    const out = args[args.indexOf('--out') + 1];
    fs.mkdirSync(path.join(out, 'final'), { recursive: true });
    fs.writeFileSync(path.join(out, '_gen.json'), JSON.stringify({ shake: { code: 0, tokens: 49761 } }));
    fs.writeFileSync(path.join(out, 'final', 'report.json'), JSON.stringify({ clips: { shake: { mode: 'bm', seconds: 9.99, seamFirst: 5, seamLast: 5, blinkFrames: 0, cutFrames: 0, srcEdgeFrames: 0 } } }));
    fs.writeFileSync(path.join(out, 'final', 'shake.webp'), 'w'); fs.writeFileSync(path.join(out, 'final', 'shake.gif'), 'g');
    return { code: 0, err: '' };
  };
  const r = await runSkillJob('skill-mstest-1', { idleWebp: 'https://x/pets/idle/a.webp', kind: '小狗', skills: ['shake'] }, new Map(), { runSet: fake, check: async () => ({ ok: true, same: true, deformed: false, reason: 'ok' }) });
  check('M 结局 clips.shake.ms＝9990（report 的 seconds × 1000）', r.clips && r.clips.shake && r.clips.shake.ms === 9990, JSON.stringify(r.clips && r.clips.shake));
  const { makeRecord } = await import(pathToFileURL(PIPE + '/job-state.mjs').href);
  const U = 'https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/skill/a';
  const rec = makeRecord('skill-mstest-1', { status: 'succeeded', kind: 'skill', clips: { shake: { webp: U + '.webp', gif: U + '.gif', ms: 9990 }, spin: { webp: U + '2.webp', gif: U + '2.gif', ms: 50 } }, failed: [], checks: {} }, { createdAt: 'c', now: Date.now() });
  check('M 桶记录白名单：ms 带上；不像话的（50ms）不带', rec.clips.shake.ms === 9990 && !('ms' in rec.clips.spin), JSON.stringify(rec.clips));
  const anim = await import(pathToFileURL(ROOT + '/lib/skill-anim.js').href);
  const merged = anim.mergeClips({ v: 2, clips: { 击掌: { webp: U + '3.webp', gif: U + '3.gif' } } }, { 握手: { webp: U + '.webp', gif: U + '.gif', ms: 9990 } });
  check('M 合并存库：新的一段带 ms，老的那段照旧没有', merged.clips['握手'].ms === 9990 && !('ms' in merged.clips['击掌']));
  const { skillClipsForRow } = await import(pathToFileURL(ROOT + '/lib/pet-clips.js').href);
  const out = skillClipsForRow({ id: 'p', skill_clips: merged });
  check('M /api/me 读出：握手 ms=9990、击掌没有（前端按 10 秒）', out['握手'].ms === 9990 && !('ms' in out['击掌']), JSON.stringify(out));
}

console.log(fails ? `\n❌ 有 ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
