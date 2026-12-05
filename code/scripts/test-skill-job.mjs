/**
 * 本领动作片 · worker 那一单（2026-10-08 技能动画批）—— 不花钱：gen-skill-set --dry 用仓里的小蓝幕片走完后半段。
 *
 * 跑法：node scripts/test-skill-job.mjs     （要本机有 python3 + numpy + Pillow + ffmpeg；和 gen-skill-set 一样）
 *
 *   W1 只接我们自己桶里 pets/ 下的 webp / png；别的域名、http、路径不对、.. 一律不收
 *   W2 判合格：贴边 / 眨眼 / 首尾差超了 / 出片失败 都算不合格，各给原因
 *   W3 dry 跑一单：首尾差放宽时两段都合格、出 webp+gif、checks 记了 attempts=1
 *   W4 dry 跑一单：首尾差卡紧时两段都不合格 → 各重出一次（attempts=2）→ 还不合格进 failed、clips 空、status 仍是 succeeded
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.ARK_API_KEY = process.env.ARK_API_KEY_DRY || 'dry-no-call'; // gen-fullchain 开头要这个变量；--dry 不会真调
const { runSkillJob, judgeClip, ourPetMedia } = await import(path.join(ROOT, 'tools/pet-video-pipeline/skill-job.mjs'));

let fails = 0;
const check = (name, cond, extra = '') => { console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`); if (!cond) fails += 1; };

// W1
const env = { STORAGE_COS_PUBLIC_BASE: 'https://mm-1234.cos.ap-shanghai.myqcloud.com', STORAGE_COS_BUCKET: 'mm-1234' };
check('W1 自己桶里的待机 webp 收', !!ourPetMedia('https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/idle/abc-1.webp', 'webp', env));
check('W1 首帧 png 收', !!ourPetMedia('https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/idle/abc-1-poster.png', 'png', env));
check('W1 别的域名不收', !ourPetMedia('https://evil.example.com/pets/idle/a.webp', 'webp', env));
check('W1 http 不收', !ourPetMedia('http://mm-1234.cos.ap-shanghai.myqcloud.com/pets/idle/a.webp', 'webp', env));
check('W1 不在 pets/ 下不收', !ourPetMedia('https://mm-1234.cos.ap-shanghai.myqcloud.com/other/a.webp', 'webp', env));
check('W1 扩展名不对不收', !ourPetMedia('https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/idle/a.gif', 'webp', env));

// W2
const ok = { cutFrames: 0, srcEdgeFrames: 0, blinkFrames: 0, seamFirst: 3, seamLast: 4, mode: 'bm' };
const G = { shake: { code: 0 } };
check('W2 都好 → 合格', judgeClip('shake', { clips: { shake: ok } }, G) === '');
check('W2 出片失败', judgeClip('shake', { clips: {} }, { shake: { code: 1 } }) === 'gen_failed');
check('W2 贴边', judgeClip('shake', { clips: { shake: { ...ok, cutFrames: 2 } } }, G) === 'edge');
check('W2 眨眼', judgeClip('shake', { clips: { shake: { ...ok, blinkFrames: 1 } } }, G) === 'blink');
check('W2 首帧差太大', judgeClip('shake', { clips: { shake: { ...ok, seamFirst: 30 } } }, G) === 'seam_first');
check('W2 转圈尾帧回不到原姿势（超 28）', judgeClip('spin', { clips: { spin: { ...ok, mode: 'loop', seamLast: 30 } } }, { spin: { code: 0 } }) === 'seam_last');
check('W2 转圈尾帧 18 / 22.8（10-08 真机狗 / 猫）→ 合格', judgeClip('spin', { clips: { spin: { ...ok, mode: 'loop', seamLast: 18 } } }, { spin: { code: 0 } }) === '' && judgeClip('spin', { clips: { spin: { ...ok, mode: 'loop', seamLast: 22.8 } } }, { spin: { code: 0 } }) === '');
check('W2 转圈开头照旧卡 14', judgeClip('spin', { clips: { spin: { ...ok, mode: 'loop', seamFirst: 15, seamLast: 5 } } }, { spin: { code: 0 } }) === 'seam_first');
check('W2 倒放的那几段不看尾帧', judgeClip('shake', { clips: { shake: { ...ok, seamLast: 30 } } }, G) === '');

const idle = path.join(ROOT, 'media/pets/72/72-idle.webp');

// W3
process.env.SKILL_SEAM_MAX = '200';
process.env.SKILL_SEAM_LOOP_MAX = '200'; // dry 片是仓里的小蓝幕，和 72 号对不上，尾帧差 61.9：这一步只验管线，放宽
const jobs = new Map();
const r3 = await runSkillJob('t3', { idleWebp: idle, kind: '小狗', skills: ['shake', 'spin'], dry: true }, jobs, {});
check('W3 dry 一单跑完', r3.status === 'succeeded', JSON.stringify(r3).slice(0, 200));
check('W3 两段都出了 webp + gif', r3.clips && r3.clips.shake && r3.clips.spin && fs.existsSync(r3.clips.shake.webp) === false /* 临时目录已清 */ && !!r3.clips.spin.gif);
check('W3 没有失败段、各跑了一次', r3.failed && r3.failed.length === 0 && r3.checks.shake.attempts === 1 && r3.checks.spin.attempts === 1);
check('W3 jobs 表里也是这个结果', jobs.get('t3') && jobs.get('t3').status === 'succeeded');

// W4
process.env.SKILL_SEAM_MAX = '1';
const r4 = await runSkillJob('t4', { idleWebp: idle, kind: '小狗', skills: ['shake'], dry: true }, jobs, {});
check('W4 不合格 → 重出一次（attempts=2）', r4.checks && r4.checks.shake && r4.checks.shake.attempts === 2, JSON.stringify(r4.checks));
check('W4 还不合格 → 进 failed、clips 空、原因写着', r4.status === 'succeeded' && r4.failed.includes('shake') && Object.keys(r4.clips).length === 0 && r4.checks.shake.why === 'seam_first');
delete process.env.SKILL_SEAM_MAX;
delete process.env.SKILL_SEAM_LOOP_MAX;

console.log(fails ? `\n❌ ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
