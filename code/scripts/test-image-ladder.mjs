// 出图阶梯行为测试（零调用成本 · 不碰真火山）
// 用法: node scripts/test-image-ladder.mjs   然后   MODE=budget node scripts/test-image-ladder.mjs
//       （npm run test:image 会两个模式都跑）
//
// 为什么要有这个测试（2026-08-30）：
//   出图主路径失败时会走兜底。兜底【曾经用的是文件里另一份旧口令】，产蓝底、且不含异宠护栏——
//   主路径一超时，用户就静默拿到一张已知更差的画，界面上没有任何痕迹，线上也没有任何计数。
//   这类 bug 的特点是【平时看不见】：主路径好好的时候，谁也不会发现兜底那条路是坏的。
//   所以必须用假火山把"主路径失败"这件事造出来，把阶梯的每一条规则钉死。
//
// 钉死的五条：
//   ① 瞬时故障(503/超时) 才重试同参数    ② 单发挂住会被超时掐掉，不拖死整单
//   ③ 4xx 不做无意义的同参数重试，直接换模型
//   ④ 总预算用完就不再开新的一发（宁可失败，也不要在前端已经放弃之后才画完 = 白扣钱和额度）
//   ⑤ 内容审核类一次都不重试
//   外加最要紧的一条：三发【必须是同一份口令 image-cn-v1】（用 promptLen 相等来钉）
//   ② 超时(挂住不回) 会被单次超时掐掉，再走下一发
//   ③ 4xx 不做同参数重试，直接换模型
//   ④ 预算(IMG_DEADLINE)用完就不再开新的一发
//   ⑤ 内容审核类立刻收手，一次都不重试
import http from 'node:http';
const ROOT = process.cwd();

let script = [];      // 每发请求怎么回：{status, delayMs, body}
let seen = [];        // 记录每发收到的 model / size
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    seen.push({ model: body.model, size: body.size, promptLen: (body.prompt || '').length });
    const step = script[seen.length - 1] || { status: 500 };
    const send = () => {
      res.writeHead(step.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(step.body || (step.status === 200
        ? { data: [{ url: 'http://example.invalid/ok.png' }], usage: { total_tokens: 1 } }
        : { error: { message: step.msg || 'boom', code: step.code || '' } })));
    };
    if (step.delayMs) setTimeout(send, step.delayMs); else send();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

process.env.ARK_API_KEY = 'test-key';
process.env.ARK_BASE_URL = `http://127.0.0.1:${port}`;
process.env.ARK_IMG_TIMEOUT_MS = '1500';    // 单发超时
// 总预算：预算模式下故意调小，好让第 3 发因为"没预算了"被跳过
process.env.ARK_IMG_DEADLINE_MS = process.env.MODE === 'budget' ? '2600' : '5000';
process.env.ARK_IMG_MIN_ATTEMPT_MS = '1000';
const { generateImage, imageGenStats } = await import(ROOT + '/lib/genai/provider.js');

const PIXEL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';

let pass = 0, fail = 0;
async function t(name, setup, check) {
  script = setup; seen = [];
  const r = await generateImage({ imageRef: PIXEL });
  try { check(r, seen); console.log(`✅ ${name}`); pass++; }
  catch (e) { console.log(`❌ ${name}\n   ${e.message}\n   实际: ok=${r.ok} attempts=${r.attempts} rung=${r.rung} err=${r.error}\n   发出的请求: ${JSON.stringify(seen.map(s => s.model + '@' + s.size))}`); fail++; }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

if (process.env.MODE === 'budget') {
  // ④ 预算用完 → 不再开第 3 发（宁可失败，也不要顶穿前端 150s 轮询后才画完：
  //    那种情况后端花了钱、扣了额度，用户界面上已经判死，是最亏的一种失败）
  await t('④ 预算用完 → 跳过最后一发，不顶穿前端轮询窗口',
    [{ status: 200, delayMs: 9000 }, { status: 200, delayMs: 9000 }, { status: 200 }],
    (r, s2) => {
      assert(!r.ok, '应彻底失败(而不是拖到前端已经放弃之后才画完)');
      assert(s2.length === 2, `第 3 发必须被预算挡掉，实际发了 ${s2.length} 次`);
    });
  console.log(`
${pass} 通过 / ${fail} 失败`);
  server.close(); process.exit(fail ? 1 : 0);
}

await t('① 503 瞬时故障 → 同参数重试，第 2 发成功',
  [{ status: 503 }, { status: 200 }],
  (r, s) => {
    assert(r.ok, '应该成功');
    assert(r.attempts === 2, `应该发 2 次，实际 ${r.attempts}`);
    assert(r.rung === 'retry', `应该是 retry 那一发，实际 ${r.rung}`);
    assert(s[0].model === s[1].model && s[0].size === s[1].size, '重试必须是同参数');
    assert(s[0].promptLen === s[1].promptLen && s[0].promptLen > 2000, '两发必须是同一份 image-cn-v1 口令');
  });

await t('② 单发挂住 → 被超时掐掉，第 2 发成功',
  [{ status: 200, delayMs: 3000 }, { status: 200 }],
  (r) => { assert(r.ok && r.attempts === 2 && r.rung === 'retry', '超时后应重试成功'); });

// 2026-11-16 换代：主力 5.5 @1536、兜底 5.0 flash @2048（4.5 / 4.0 11-24 关停）。尺寸跟着模型走（model-choice.js defaultImageSize）。
const MAIN = 'doubao-seedream-5-5-261028';
const SWAP = 'doubao-seedream-5-0-flash-260915';

await t('⓪ 正常：主力 5.5 @1536 一发就成（线上用户的默认路）',
  [{ status: 200 }],
  (r, s) => {
    assert(r.ok && r.attempts === 1 && r.rung === 'primary', '应该第一发就成');
    assert(s[0].model === MAIN && s[0].size === '1536x1536', `第一发应是 5.5@1536，实际 ${s[0].model}@${s[0].size}`);
  });

await t('③ 4xx → 不做同参数重试，直接换模型(flash@2048)',
  [{ status: 404, msg: 'model not found' }, { status: 200 }],
  (r, s) => {
    assert(r.ok && r.attempts === 2 && r.rung === 'swap', '应跳到 swap');
    assert(s[0].model === MAIN && s[0].size === '1536x1536', `第一发应是 5.5@1536，实际 ${s[0].model}@${s[0].size}`);
    assert(s[1].model === SWAP && s[1].size === '2048x2048', `换模型那一发应是 flash@2048，实际 ${s[1].model}@${s[1].size}`);
    assert(s[0].model !== s[1].model, '换模型那一发必须真的换了模型');
    assert(s[1].promptLen === s[0].promptLen, '换模型也必须用同一份口令(不许换口令)');
  });

await t('⑤ 内容审核 → 一次都不重试，立刻收手',
  [{ status: 400, msg: 'OutputImageSensitiveContentDetected', code: 'SensitiveContentDetected' }, { status: 200 }],
  (r, s) => { assert(!r.ok, '应失败'); assert(s.length === 1, `只该发 1 次，实际 ${s.length} 次`); });

// ⑥ /healthz img 块：报现在用的主力 / 兜底模型名 + 来源（env / default）+ 尺寸，口径同加工厂；环境变量里别的一概不报
{
  const st = imageGenStats();
  const m = st.model || {};
  try {
    assert(m.main === MAIN && m.mainFrom === 'default' && m.mainSize === '1536x1536', `model.main 字段不对：${JSON.stringify(m)}`);
    assert(m.swap === SWAP && m.swapFrom === 'default' && m.swapSize === '2048x2048', `model.swap 字段不对：${JSON.stringify(m)}`);
    assert(Object.keys(m).sort().join() === 'main,mainFrom,mainSize,swap,swapFrom,swapSize', `model 只该有这六个：${Object.keys(m).join()}`);
    assert(st.mark && Object.keys(st.mark).sort().join() === 'checked,errors,lastAt,overlap', `mark 只该有个数和时间：${JSON.stringify(st.mark)}`);
    assert(typeof st.primary === 'number' && typeof st.swap === 'number' && st.swap >= 1 && typeof st.failed === 'number', `原来的计数还在（swap 仍是次数，不被模型名盖掉）：${st.swap}`);
    assert(!/test-key|127\.0\.0\.1/.test(JSON.stringify(st)), '钥匙 / 地址这类环境变量绝不能出现在 img 块里');
    // img.ms：每一段多久（11-16 · 冷的第一张 93–98 秒到底慢在哪）。上面 ⓪①②③⑤ 共 5 单、真发出 8 发（含 ② 那一发超时被掐断）
    const ms = st.ms || {};
    assert(Object.keys(ms).sort().join() === 'ark,first,matte', `img.ms 只该有 ark / first / matte：${JSON.stringify(ms)}`);
    assert(ms.ark.n === 8 && ms.first.n === 5 && ms.matte.n === 0, `ark 应记 8 发、first 记 5 单、matte 这里没跑：${JSON.stringify(ms)}`);
    assert(ms.ark.max >= 1400 && ms.first.max >= 1400, `② 那一发挂满 1.5 秒被掐断，max 应该看得出来：${JSON.stringify(ms)}`);
    assert(Object.keys(ms.ark).sort().join() === 'max,n,p50,p90', 'ark 只有 n / p50 / p90 / max');
    console.log('✅ ⑥ /healthz img.model：main=5.5@1536 / swap=flash@2048、来源 default；img.swap 仍是次数；mark 只有个数；img.ms 记每发 / 每单第一发；不漏别的环境变量'); pass++;
  } catch (e) { console.log(`❌ ⑥ /healthz img 字段\n   ${e.message}`); fail++; }
}

// ⑦ 🔁 主力 / 兜底对调只改一处：云托管设两个新环境变量（或改 provider.js 两行默认值）→ 阶梯和尺寸自己跟着走
{
  process.env.ARK_MODEL_IMG_MAIN = SWAP;
  process.env.ARK_MODEL_IMG_SWAP = MAIN;
  process.env.ARK_MODEL_SEEDREAM_45 = 'doubao-seedream-4-5-251128'; // 旧变量名残留在云托管里 → 不该再起作用
  const flipped = await import(ROOT + '/lib/genai/provider.js?flip=1'); // 带参数＝重新读一遍环境变量的新实例
  script = [{ status: 404, msg: 'model not found' }, { status: 200 }]; seen = [];
  const r = await flipped.generateImage({ imageRef: PIXEL });
  const st = flipped.imageGenStats().model || {};
  try {
    assert(r.ok && r.rung === 'swap', `应该换模型成功，实际 ok=${r.ok} rung=${r.rung}`);
    assert(seen[0].model === SWAP && seen[0].size === '2048x2048', `对调后第一发应是 flash@2048，实际 ${seen[0].model}@${seen[0].size}`);
    assert(seen[1].model === MAIN && seen[1].size === '1536x1536', `对调后兜底应是 5.5@1536，实际 ${seen[1].model}@${seen[1].size}`);
    assert(st.main === SWAP && st.mainFrom === 'env' && st.swap === MAIN && st.swapFrom === 'env', `healthz 应报来源 env：${JSON.stringify({ m: st.main, mf: st.mainFrom, s: st.swap, sf: st.swapFrom })}`);
    assert(!seen.some((x) => /seedream-4-/.test(x.model)), '旧变量 ARK_MODEL_SEEDREAM_45 不该再起作用');
    console.log('✅ ⑦ 对调：设 ARK_MODEL_IMG_MAIN / _SWAP → flash@2048 主、5.5@1536 兜底，healthz 来源 env；旧变量名不起作用'); pass++;
  } catch (e) { console.log(`❌ ⑦ 对调\n   ${e.message}\n   发出的请求: ${JSON.stringify(seen.map((x) => x.model + '@' + x.size))}`); fail++; }
  delete process.env.ARK_MODEL_IMG_MAIN; delete process.env.ARK_MODEL_IMG_SWAP; delete process.env.ARK_MODEL_SEEDREAM_45;
}

console.log(`\n统计: ${JSON.stringify(imageGenStats())}`);
console.log(`\n${pass} 通过 / ${fail} 失败`);
server.close();
process.exit(fail ? 1 : 0);
