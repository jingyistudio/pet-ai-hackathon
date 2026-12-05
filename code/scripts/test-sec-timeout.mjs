/**
 *
 * 跑法：node scripts/test-sec-timeout.mjs   （吃真的 lib/wechat-sec.js；fetch 换成替身，绝不出网）
 *
 *   ① 微信那头卡住不回 → 到预算就放弃，回「审核不可用」（pass=false、failClosed、reason=sec_timeout），不会一直挂着
 *   ② 不传预算默认最多等 5 秒左右；超时次数、最近一次结果都记下来（给 /healthz 的 sec）
 *   ③ 老行为不变：正常放行、判违规拦下、网络报错（不是卡住）照旧按「没配好」走 skipped，不算超时
 */
import { pathToFileURL } from 'node:url';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
let failures = 0;
const check = (n, c, e = '') => { console.log(`${c ? '✅' : '❌'} ${n}${e ? '  ' + e : ''}`); if (!c) failures++; };

// 本地别走 AppSecret 那条路（不出网）
for (const k of Object.keys(process.env)) if (/APPSECRET|APP_SECRET|WX_SECRET|WECHAT_SECRET/i.test(k)) delete process.env[k];

let mode = 'hang';
globalThis.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
  const sig = opts.signal;
  const abort = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); };
  if (sig) { if (sig.aborted) return abort(); sig.addEventListener('abort', abort); }
  if (mode === 'hang') return;   // 永远不回
  if (mode === 'neterr') return reject(new Error('ECONNRESET'));
  const body = mode === 'risky'
    ? { errcode: 0, result: { suggest: 'risky', label: 20001 } }
    : { errcode: 0, result: { suggest: 'pass', label: 100 } };
  resolve({ json: async () => body });
});
const sec = await import(pathToFileURL(ROOT + '/lib/wechat-sec.js').href);

console.log('\n── ① 卡住不回 ──');
let t0 = Date.now();
let r = await sec.checkText('怕什么怎么哄', { budgetMs: 400 });
let ms = Date.now() - t0;
check('到预算就放弃（不再一直挂着）', ms < 1500, `${ms}ms`);
check('回的是「审核不可用」：不放行、原因 sec_timeout', r.pass === false && r.failClosed === true && r.reason === 'sec_timeout', JSON.stringify(r));

console.log('\n── ② 默认预算 + 记数 ──');
t0 = Date.now();
r = await sec.checkText('怕什么怎么哄');
ms = Date.now() - t0;
check('不传预算：最多等 5 秒左右', ms >= 4500 && ms < 6500 && r.reason === 'sec_timeout', `${ms}ms`);
check('超时次数记下来了（两次）', sec.secTimeoutCount() === 2, `timeouts=${sec.secTimeoutCount()}`);
check('最近一次结果记成 sec_timeout', sec.lastSecCheck().reason === 'sec_timeout');

console.log('\n── ③ 老行为不变 ──');
mode = 'pass';
r = await sec.checkText('怕什么怎么哄');
check('正常放行', r.pass === true && !r.failClosed, JSON.stringify(r));
mode = 'risky';
r = await sec.checkText('不好的话');
check('判违规拦下（不是审核不可用）', r.pass === false && !r.failClosed, JSON.stringify(r));
mode = 'neterr';
r = await sec.checkText('怕什么怎么哄');
check('网络报错照旧按「没配好」走 skipped', r.skipped === true && r.reason === 'sec_unconfigured', JSON.stringify(r));
check('  不算进超时次数', sec.secTimeoutCount() === 2, `timeouts=${sec.secTimeoutCount()}`);

console.log(`\n${failures ? '❌ ' + failures + ' 项没过' : '✅ 全部通过'}`);
process.exit(failures ? 1 : 0);
