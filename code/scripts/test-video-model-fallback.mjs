// 会动名片：主视频模型「被限流/下线/服务端抖动」时切兜底模型（零调用成本 · 假火山，不碰真 Seedance）
//
//   `createVideoTask`（lib/genai/provider.js）和 gen-fullchain.mjs（云托管 worker `moodmold-petvideo` 里
//   真正在跑的那条链路）原来的兜底判断【只认 404】。但火山对「下线中」的模型，在真关停前会先把调用次数
//   压到几乎为 0——文本模型 `doubao-1.5-pro-32k-250115` 就是这样第一发直接 429（见 lib/ark-text.js）；
//   视频主模型 `doubao-seedance-1-5-pro-251215` 2026-09-22 复查同样是 Retiring，同一个坑正等着它。
//   只认 404 的判断一旦被限流，会一直拿主模型硬撞到整单超时，兜底模型永远轮不到。
//
// 🔴 2026-09-27 又踩一次，这次是真关停（这个测试当时【没拦住】，因为它只钉了 404/429/5xx）：
//   `doubao-seedance-1-5-pro-251215` 从这天起建任务直接 HTTP 400 · `InvalidEndpoint.ClosedEndpoint`。
//   400 不在原来枚举的状态码里、文案也不含 NotFound/does not exist/not have access → 兜底一次都没触发，
//   线上会动名片是硬失败（当天 /healthz video: asked=5 dispatched=1 succeeded=0 failed=0）。
//   本次补了 ⑭⑮⑯ 三条把这条路钉死，并把主模型换成在售的 2.0-mini（见 provider.js createVideoTask）。
//   ⚠️ 留给下次：**火山下线一个模型有两种表现**——先限流(429)，或者直接关端点(400 ClosedEndpoint)。
//   判断不能只枚举状态码，得认「错误码里带 Endpoint」。新增测试时两种都要有。
//
// 判断已收进 lib/seedance-fallback.js，provider.js 和 gen-fullchain.mjs 共用同一份——这里直接测
// `createVideoTask`（不需要 ffmpeg/python，建任务这一步只是发一个 HTTP 请求、拿到 taskId 就返回，
// 不等视频真的做完）。gen-fullchain.mjs 是不导出函数的整段脚本（跑在独立 worker 容器里，还要接一整条
// ffmpeg/python 后期管线），两处的判断只是从同一个 lib/seedance-fallback.js import 来的同一个函数，
// 这里钉死这个函数本身 + provider.js 怎么用它，gen-fullchain.mjs 用的是一模一样的调用方式（见该文件 ②）。
//
// 跑：node scripts/test-video-model-fallback.mjs
import http from 'node:http';
import { shouldFallbackModel, fallbackReason } from '../lib/seedance-fallback.js';

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log(`✅ ${msg}`); } else { fail++; console.log(`❌ ${msg}`); } };

// ── ① 纯函数单测：shouldFallbackModel 的五种输入 ──────────────────────────────
assert(shouldFallbackModel({ status: 404, code: 'InvalidEndpointOrModel.NotFound', msg: 'does not exist or you do not have access' }) === true,
  '① 404 模型没了 → 该换');
assert(shouldFallbackModel({ status: 429, code: 'RateLimitExceeded.EndpointRPMExceeded', msg: 'exceeded' }) === true,
  '② 429 被限流 → 该换（这条是这次修复的重点，2026-09-22 之前是 false）');
assert(shouldFallbackModel({ status: 500, code: '', msg: 'InternalServiceError' }) === true,
  '③ 5xx 服务端抖动 → 该换');
assert(shouldFallbackModel({ status: 503, code: '', msg: '' }) === true,
  '③b 503 也算 5xx → 该换');
assert(shouldFallbackModel({ status: 400, code: 'SensitiveContentDetected', msg: 'OutputImageSensitiveContentDetected' }) === false,
  '④ 400 内容审核 → 不该换（重试只会白花钱，且换模型大概率一样被拒）');
assert(shouldFallbackModel({ status: 401, code: '', msg: 'invalid api key' }) === false,
  '⑤ 401 鉴权失败 → 不该换（换模型一样过不了鉴权）');
assert(shouldFallbackModel(null) === false, '⑥ 空输入不炸、按不换处理');
assert(shouldFallbackModel({ status: 400, code: 'InvalidEndpoint.ClosedEndpoint', msg: 'The request targeted an endpoint that is currently closed or temporarily unavailable.' }) === true,
  '⑭ 400 端点被关停 → 该换（2026-09-27 真凶：1.5-pro 被关掉了，原判断在这里返回 false，兜底一次都没触发）');
assert(shouldFallbackModel({ status: 400, code: 'InvalidParameter', msg: 'The parameter `content` specified in the request is not valid' }) === false,
  '⑮ 400 参数错 → 还是不该换（只认错误码里的 Endpoint，没放宽成「所有 400」）');
assert(fallbackReason({ status: 400, code: 'InvalidEndpoint.ClosedEndpoint', msg: '' }) === '端点已关停',
  '⑯ 日志会说「端点已关停」，不再含糊说「已不可用」');
assert(fallbackReason({ status: 429 }) === '被限流' && fallbackReason({ status: 500 }) === '服务端抖动' && fallbackReason({ status: 404 }) === '已不可用',
  '⑦ 日志措辞按状态码分对了（被限流/服务端抖动/已不可用）');

// ── ② 端到端：真的跑 createVideoTask，假火山按脚本回应 ────────────────────────
let script = [];   // 每发请求怎么回：{status, body}
let seen = [];     // 记录每发收到的 model
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    seen.push(body.model);
    const step = script[seen.length - 1] || { status: 500, body: { error: { message: 'unscripted call' } } };
    res.writeHead(step.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(step.body));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

process.env.ARK_API_KEY = 'test-key';
process.env.ARK_BASE_URL = `http://127.0.0.1:${port}`;
// ⚠️ 2026-09-27 起主模型是 2.0-mini（1.5-pro 已被火山关停，见抬头）；
//   2026-11-16 再换成 2.0-fast（MODEL.vid20f）：1.0-pro 在第十批下线名单里，11-24 14:00 关停。
//   这两个常量要和 provider.js createVideoTask 里选的那两个 MODEL.* 对得上，否则测的是别的东西。
//   ⚠️ 这里【故意不设】环境变量，测的就是代码默认值——上一版设了 ARK_MODEL_SEEDANCE_10_PRO 再断言它，默认值写错也测不出来。
const PRIMARY = 'doubao-seedance-2-0-mini-260615';
const FALLBACK = 'doubao-seedance-2-0-fast-260128';
delete process.env.ARK_MODEL_SEEDANCE_20_MINI;
delete process.env.ARK_MODEL_SEEDANCE_20_FAST;
const { createVideoTask } = await import('../lib/genai/provider.js');

// ⑲ 源码：兜底不再指向将关停的 1.0-pro，provider.js 里也不再有 1.0-pro / 1.0-pro-fast 的定义
{
  const src = (await import('node:fs')).readFileSync(new URL('../lib/genai/provider.js', import.meta.url), 'utf8');
  assert(/const fallback = MODEL\.vid20f;/.test(src) && !/seedance-1-0-pro/.test(src) && !/MODEL\.vid10p/.test(src),
    '⑲ provider.js：视频兜底 = MODEL.vid20f（2.0-fast），没有 1.0-pro / 1.0-pro-fast 的残留（11-24 关停）');
}

async function t(name, setup, check) {
  script = setup; seen = [];
  const r = await createVideoTask({ imageUrl: 'https://example.invalid/pet.png' });
  try { check(r, seen); console.log(`✅ ${name}`); pass++; }
  catch (e) { console.log(`❌ ${name}\n   ${e.message}\n   实际: ${JSON.stringify(r)} 发出的模型: ${JSON.stringify(seen)}`); fail++; }
}

await t('⑧ 主模型 429 被限流 → 自动切兜底模型，建任务成功（这次修复要钉的那一条）',
  [
    { status: 429, body: { error: { code: 'RateLimitExceeded.EndpointRPMExceeded', message: 'exceeded' } } },
    { status: 200, body: { id: 'task-fallback-1' } },
  ],
  (r, s) => {
    if (!r.ok) throw new Error('应该成功');
    if (r.model !== FALLBACK) throw new Error(`应该用兜底模型 ${FALLBACK}，实际 ${r.model}`);
    if (r.taskId !== 'task-fallback-1') throw new Error('taskId 应该来自兜底那一发');
    if (s.length !== 2 || s[0] !== PRIMARY || s[1] !== FALLBACK) throw new Error('应该先打主模型再打兜底模型');
  });

await t('⑨ 主模型 404 模型没了 → 自动切兜底模型（回归：09-22 之前就该过）',
  [
    { status: 404, body: { error: { code: 'InvalidEndpointOrModel.NotFound', message: 'does not exist or you do not have access to it.' } } },
    { status: 200, body: { id: 'task-fallback-2' } },
  ],
  (r) => { if (!r.ok || r.model !== FALLBACK) throw new Error('应该切兜底成功'); });

await t('⑩ 主模型 500 服务端抖动 → 自动切兜底模型',
  [
    { status: 500, body: { error: { message: 'InternalServiceError' } } },
    { status: 200, body: { id: 'task-fallback-3' } },
  ],
  (r) => { if (!r.ok || r.model !== FALLBACK) throw new Error('应该切兜底成功'); });

await t('⑪ 主模型直接成功 → 一发都不切，别浪费兜底那次调用',
  [{ status: 200, body: { id: 'task-primary-1' } }],
  (r, s) => {
    if (!r.ok || r.model !== PRIMARY) throw new Error('应该用主模型');
    if (s.length !== 1) throw new Error(`不该打第二发，实际打了 ${s.length} 发`);
  });

await t('⑫ 内容审核类 4xx → 不切模型，原样失败（换模型大概率一样被拒，别白花钱）',
  [{ status: 400, body: { error: { code: 'SensitiveContentDetected', message: 'OutputImageSensitiveContentDetected' } } }],
  (r, s) => {
    if (r.ok) throw new Error('应该失败');
    if (r.model !== PRIMARY) throw new Error('失败时回报的 model 应该是主模型（没真的切过去）');
    if (s.length !== 1) throw new Error(`不该打第二发，实际打了 ${s.length} 发`);
  });

await t('⑰ 主模型 400 端点被关停 → 自动切兜底（2026-09-27 线上就是这一发没切、用户一条都出不来）',
  [
    { status: 400, body: { error: { code: 'InvalidEndpoint.ClosedEndpoint', message: 'The request targeted an endpoint that is currently closed or temporarily unavailable.' } } },
    { status: 200, body: { id: 'task-fallback-closed' } },
  ],
  (r, s) => {
    if (!r.ok) throw new Error('应该成功');
    if (r.model !== FALLBACK) throw new Error(`应该用兜底模型 ${FALLBACK}，实际 ${r.model}`);
    if (s.length !== 2 || s[0] !== PRIMARY || s[1] !== FALLBACK) throw new Error('应该先打主模型再打兜底模型');
  });

await t('⑱ 主模型 400 参数错 → 不切，原样失败（别因为放宽了 400 而白花第二次钱）',
  [{ status: 400, body: { error: { code: 'InvalidParameter', message: 'The parameter `content` specified in the request is not valid' } } }],
  (r, s) => {
    if (r.ok) throw new Error('应该失败');
    if (s.length !== 1) throw new Error(`不该打第二发，实际打了 ${s.length} 发`);
  });

await t('⑬ 两个模型都被限流 → 老实报失败，不会死循环/打第三发',
  [
    { status: 429, body: { error: { code: 'RateLimitExceeded.EndpointRPMExceeded', message: 'exceeded' } } },
    { status: 429, body: { error: { code: 'RateLimitExceeded.EndpointRPMExceeded', message: 'exceeded' } } },
  ],
  (r, s) => {
    if (r.ok) throw new Error('两个模型都不行应该失败');
    if (s.length !== 2) throw new Error(`应该恰好打 2 发（主+兜底各一次），实际 ${s.length} 发`);
  });

server.close();
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
