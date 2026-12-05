// scripts/test-petvideo-coldstart.mjs
// 钉死 api/genai/video.js 的 dispatchIdle：会动名片加工厂(moodmold-petvideo)【缩容到 0】，
// 冷启动期间云托管网关**先回 nginx 的 503 HTML**（2026-08-30 线上实测：第一发挂 30.1s 回 503，
// 紧接着第二发 0.13s 就 200）。老写法只发一发、`await wr.json()` 撞上 HTML 直接抛错 →
// 被当成「worker 不可达」→ 静默落回旧 Seedance → 产一条 .mp4，而宠物舞台只渲染 webp/gif。
//
//   那是按「前端 callContainer 能等 60s」写的——而微信官方文档写的是 callContainer 的 timeout
//   「最大值不能超过15秒，否则无效」。测试照着错的前提全绿，线上却是「网络开小差 → 再试一次 → 次数用完」：
//   前端 15s 就放弃了，后台还在等、名额早扣了、活还派出去了。
//   新合同：这一个请求里碰加工厂的时间【必须】收在 WORKER_BUDGET_MS 内；冷启动接不住就放手（null →
//   上层退名额、回 warming），由前端隔 15s 自己再敲——而不是在一个请求里硬等它醒。
//
// ⚠️ 本测试【导入真文件】跑，不手抄一份逻辑（2026-07-28 的教训：手抄的测试会陪着你一起错）。
//   线上那台机器一旦是热的就复现不出冷启动，所以这里用一个本地小服务**演冷启动**。
//
// 跑：node scripts/test-petvideo-coldstart.mjs
import { createServer } from 'node:http';

const HTML_503 = '<html>\n<head><title>503 Service Temporarily Unavailable</title></head>\n'
  + '<body>\n<center><h1>503 Service Temporarily Unavailable</h1></center>\n<hr><center>nginx/1.17.8</center>\n</body>\n</html>\n';

let scenario = () => ({ code: 200, body: JSON.stringify({ jobId: 'j1' }) });
let hits = 0;
const server = createServer((req, res) => {
  const r = scenario(++hits);
  const delay = r.delayMs || 0;
  setTimeout(() => {
    if (res.destroyed || res.writableEnded) return;   // 我们这边早就掐掉了
    res.statusCode = r.code;
    res.setHeader('Content-Type', r.code === 200 ? 'application/json' : 'text/html');
    res.end(r.body);
  }, delay);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

process.env.PETVIDEO_WORKER_URL = `http://127.0.0.1:${port}`;
const { dispatchIdle, WORKER_BUDGET_MS } = await import('../api/genai/video.js');

let failed = 0;
function check(name, cond, detail) {
  console.log(`${cond ? '✓' : '✗'} ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failed += 1;
}

// ⓪ 预算本身：必须明显小于 callContainer 的 15s 封顶（出图那条还踩过「挂 8 秒就 -606001」）
check('派活预算收在 8 秒以内', WORKER_BUDGET_MS > 0 && WORKER_BUDGET_MS <= 8000, `WORKER_BUDGET_MS=${WORKER_BUDGET_MS}`);

// ① 冷启动秒回 503 两发，第三发它站起来了 → 必须拿到 jobId，而不是把 503 当"服务挂了"
hits = 0;
scenario = (n) => (n <= 2 ? { code: 503, body: HTML_503 } : { code: 200, body: JSON.stringify({ jobId: 'cold-ok' }) });
let t0 = Date.now();
let got = await dispatchIdle('https://example.com/pet.png');
let ms = Date.now() - t0;
check('503,503,好了 → 拿到 jobId', got === 'cold-ok', `得到 ${JSON.stringify(got)}，敲了 ${hits} 发，用时 ${ms}ms`);
check('503 的 HTML 没把 JSON 解析炸成"不可达"', hits === 3, `实际敲了 ${hits} 发（应为 3）`);

// ② 一直秒回 503 → 预算内一直敲，最后放手返回 null（上层据此退回名额 + 回 warming，绝不落回旧 Seedance）
hits = 0;
scenario = () => ({ code: 503, body: HTML_503 });
t0 = Date.now();
got = await dispatchIdle('https://example.com/pet.png');
ms = Date.now() - t0;
check('一直没醒 → null（让上层退名额、说"还在醒"）', got === null, `得到 ${JSON.stringify(got)}`);
check('放手之前确实敲了好几发', hits >= 3, `实际敲了 ${hits} 发`);
check('总耗时收在预算内', ms <= WORKER_BUDGET_MS + 500, `用时 ${ms}ms（预算 ${WORKER_BUDGET_MS}ms）`);

// ③ 4xx = 我们自己传错了（imageUrl 不合法），再敲一百次也一样 → 立刻停手，别白等
hits = 0;
scenario = () => ({ code: 400, body: JSON.stringify({ error: '缺少合法 imageUrl' }) });
t0 = Date.now();
got = await dispatchIdle('不是个网址');
ms = Date.now() - t0;
check('4xx 不重试，立刻停手', got === null && hits === 1, `敲了 ${hits} 发，用时 ${ms}ms`);
check('4xx 不空等（1 秒内返回）', ms < 1000, `用时 ${ms}ms`);

// ④ 网关回 200 但内容不是我们要的（曾出现过的怪状态）→ 不能崩，也不能把垃圾当 jobId
hits = 0;
scenario = (n) => (n <= 1 ? { code: 200, body: '<html>oops</html>' } : { code: 200, body: JSON.stringify({ jobId: 'later' }) });
got = await dispatchIdle('https://example.com/pet.png');
check('200 但回的是 HTML → 不崩、继续重试到拿真 jobId', got === 'later', `得到 ${JSON.stringify(got)}`);

// ⑤ 最像线上的一种：冷启动时每一发【先挂住三十秒再回 503】（不是秒回）——
//    旧合同要求「硬等到第三发接住」；新合同要求「预算一到就放手」，把等它醒的事交还给前端的 15s 再敲。
hits = 0;
scenario = () => ({ code: 503, body: HTML_503, delayMs: 30000 });
t0 = Date.now();
got = await dispatchIdle('https://example.com/pet.png');
ms = Date.now() - t0;
check('冷启动"挂住三十秒" → 预算内放手（null），不在一个请求里硬等', got === null, `得到 ${JSON.stringify(got)}，敲了 ${hits} 发`);
check('挂住的情况总耗时也收在预算内（远小于 callContainer 15s）', ms <= WORKER_BUDGET_MS + 500, `用时 ${ms}ms`);
check('放手之前至少敲过一发（那一发本身就是叫醒信号）', hits >= 1, `敲了 ${hits} 发`);

// ⑥ 调用方给的 deadline（从请求进门算起）必须被尊重：鉴权 / 查库已经花掉的时间，不能再从加工厂那边补回来
hits = 0;
scenario = () => ({ code: 503, body: HTML_503, delayMs: 30000 });
t0 = Date.now();
got = await dispatchIdle('https://example.com/pet.png', { deadline: Date.now() + 2000 });
ms = Date.now() - t0;
check('只剩 2 秒 → 2 秒左右就放手', got === null && ms < 2600, `用时 ${ms}ms`);

server.closeAllConnections?.();
server.close();
console.log(failed ? `\n${failed} 条没通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
