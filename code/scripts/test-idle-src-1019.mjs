/**
 *
 * 跑法：node scripts/test-idle-src-1019.mjs   （不连库、不花钱：真起加工厂，但喂的图都下载不到 / 被拒，走不到出片那一步）
 *
 *   U  lib/pet-image-src.js ourPetImage：认 genai/img/ · pets/ · provision/ 下的 png / jpg / webp；
 *      别的域名、http、私密目录、..、视频、火山 24 小时临时网址、老官方样品图一律不认；网址后面的参数去掉
 *   W  真起加工厂：/idle 给别人家的图 → 400、不建单；给我们桶里的 → 照常回 jobId
 *   B  后台 dispatchIdle：加工厂 4xx → opts.rejected=true、只敲 1 次；handler 当场退名额回 source_not_supported（源码）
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

const { ourPetImage } = await import(pathToFileURL(ROOT + '/lib/pet-image-src.js').href);
const PROD = 'https://7072-prod-example-0000000000.cos.ap-shanghai.myqcloud.com';
const ENV_BASE = { STORAGE_COS_PUBLIC_BASE: PROD };
const ENV_BUCKET = { STORAGE_COS_BUCKET: '7072-prod-example-0000000000' };

section('U 认哪些、不认哪些');
{
  const ok = (u, env = ENV_BASE) => ourPetImage(u, env);
  check('U 出图落桶的 genai/img/…png 认（绝大多数宠物）', ok(PROD + '/genai/img/1786678133157-lpyp1k-a.png') === PROD + '/genai/img/1786678133157-lpyp1k-a.png');
  check('U 主人自己传的 pets/<id>/…png 认', !!ok(PROD + '/pets/pet__r9o1tdxRm/generated_image-1786681791354-a.png'));
  check('U 商家录入台 provision/<id>/…jpg / webp 认', !!ok(PROD + '/provision/pet_x1/own-1786-abc.jpg') && !!ok(PROD + '/provision/pet_x1/1786-abc.webp'));
  check('U 只配了桶名（STORAGE_COS_BUCKET）也认', !!ok(PROD + '/genai/img/a-1.png', ENV_BUCKET));
  check('U 网址后面的参数去掉', ok(PROD + '/genai/img/a-1.png?x=1&sign=2') === PROD + '/genai/img/a-1.png');
  check('U 别人家的域名不认（随便给个图片网址出片＝这次要堵的洞）', ok('https://example.com/genai/img/a.png') === null && ok('https://evil.cos.ap-shanghai.myqcloud.com/genai/img/a.png') === null);
  check('U http 不认', ok(PROD.replace('https:', 'http:') + '/genai/img/a.png') === null);
  check('U 私密目录不认（pets/_moderation/private/…）', ok(PROD + '/pets/_moderation/private/u-1.jpg') === null);
  check('U .. / 编码过的 .. 不认', ok(PROD + '/pets/../secret.png') === null && ok(PROD + '/pets/%2e%2e/x.png') === null);
  check('U 不是图（mp4 / gif / 没后缀）不认', ok(PROD + '/genai/video/a.mp4') === null && ok(PROD + '/pets/idle/a.gif') === null && ok(PROD + '/genai/img/a') === null);
  check('U 别的目录不认（genai/video、genai/src、genai/mockup）', ok(PROD + '/genai/src/a.png') === null && ok(PROD + '/genai/mockup/u/p.png') === null);
  check('U 火山 24 小时临时网址 / 老官方样品图不认', ok('https://ark-content-generation-v2-cn-beijing.tos-cn-beijing.volces.com/doubao-seedream-4-5/x.png') === null && ok('https://blob.example.com/pets/mimi/avatar.png') === null);
  check('U 环境里没配桶 → 一律不认（宁可不出也不放开）', ok(PROD + '/genai/img/a.png', {}) === null);
  check('U 乱写不认', ok('') === null && ok('not a url') === null && ok(null) === null);
}

section('R 线上真宠物（4 只）');
{
  const REAL = {
    图图: PROD + '/pets/pet__r9o1tdxRm/generated_image-1786681791354-a.png',
    豆豆: PROD + '/genai/img/1786678133157-lpyp1k-a.png',
    毛肚: PROD + '/genai/img/1785158804982-c55bny-a.png',
    722: PROD + '/genai/img/1786676103663-gjonpo-a.png',
  };
  const bad = Object.entries(REAL).filter(([, u]) => !ourPetImage(u, ENV_BASE) || !ourPetImage(u, ENV_BUCKET)).map(([n]) => n);
  check('R 4 只全部认（两种配法都认）', bad.length === 0, bad.join('、'));
}

section('W 真起加工厂');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wkidle-'));
  const port = 24000 + Math.floor(Math.random() * 5000);
  const env = Object.assign({}, process.env, { PORT: String(port), ARK_API_KEY: 'dry-no-call', STORAGE_PROVIDER: 'local', STORAGE_LOCAL_DIR: dir, STORAGE_COS_PUBLIC_BASE: 'https://mm-1234.cos.ap-shanghai.myqcloud.com', STORAGE_COS_BUCKET: 'mm-1234', NODE_NO_WARNINGS: '1' });
  const W = spawn('node', [ROOT + '/tools/pet-video-pipeline/idle-worker.mjs'], { env, stdio: 'ignore' });
  const post = async (imageUrl) => { try { const r = await fetch(`http://127.0.0.1:${port}/idle`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imageUrl }), signal: AbortSignal.timeout(4000) }); let b = null; try { b = await r.json(); } catch (e) { /* 非 JSON */ } return { code: r.status, body: b }; } catch (e) { return null; } };
  try {
    let up = false; for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })).ok; } catch (e) { await sleep(150); } }
    check('W 加工厂起来了', up);
    const a = await post('https://example.com/cat.png');
    check('W 别人家的图 → 400、不给单号', !!a && a.code === 400 && !(a.body && a.body.jobId), JSON.stringify(a));
    const b = await post('https://mm-1234.cos.ap-shanghai.myqcloud.com/pets/_moderation/private/u-1.jpg');
    check('W 私密目录 → 400', !!b && b.code === 400);
    const c = await post('https://mm-1234.cos.ap-shanghai.myqcloud.com/genai/img/1786-abc-a.png');
    check('W 我们桶里的形象图 → 照常回 jobId（后面下载不到会自己失败，不花钱）', !!c && c.code === 200 && !!(c.body && c.body.jobId), JSON.stringify(c));
  } finally { W.kill(); }
}

section('B 后台：加工厂不收 → 当场退名额、说实话');
{
  let hits = 0;
  const srv = createServer((req, res) => { hits += 1; req.resume(); req.on('end', () => { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: '只接受我们自己云存储里的宠物形象图' })); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.PETVIDEO_WORKER_URL = 'http://127.0.0.1:' + srv.address().port;
  const { dispatchIdle } = await import(pathToFileURL(ROOT + '/api/genai/video.js').href);
  const o = { deadline: Date.now() + 3000 };
  const got = await dispatchIdle('https://example.com/cat.png', o);
  check('B 4xx → 返回 null、opts.rejected=true、只敲 1 次', got === null && o.rejected === true && hits === 1, JSON.stringify({ got, rejected: o.rejected, hits }));
  srv.close();
  const v = readFileSync(ROOT + '/api/genai/video.js', 'utf8');
  const iRel = v.indexOf('const back = await releaseSlot(petId, slot.token, !unlimited);');
  const iRej = v.indexOf("if (dOpts.rejected) {");
  check('B handler：先退名额（releaseSlot）再回 source_not_supported，不走「在醒」', iRel > 0 && iRej > iRel && /status: 'source_not_supported'/.test(v.slice(iRej, iRej + 400)) && v.indexOf("noteVideo('warming');", iRej) > iRej);
  const w = readFileSync(ROOT + '/tools/pet-video-pipeline/idle-worker.mjs', 'utf8');
  const iChk = w.indexOf('const src = ourPetImage(imageUrl);');
  check('S 加工厂 /idle：先查图、再建单（jobs.set 在后面）', iChk > 0 && w.indexOf("jobs.set(jobId, { status: 'running' });", iChk) > iChk);
}

console.log(fails ? `\n❌ 有 ${fails} 条没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
