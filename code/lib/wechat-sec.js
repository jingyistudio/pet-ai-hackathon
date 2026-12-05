// lib/wechat-sec.js — 微信内容安全检测（§3 UGC 决策：用户文本/公开图必须过审）。
//   文本：security.msgSecCheck v2（同步，返回 pass/risky）→ 用户名/宣言/persona 落库前查。
//   图片：security.mediaCheckAsync（异步，结果走回调 api/wechat/sec-callback.js）→ 公开图/生成图触发检查。
//
// 🔴 调用方式三条路，**顺序照抄本仓已经在正常跑的** api/pet/qrcode.js / lib/nfc-link.js（别再自创）：
//   ① 【开放接口服务】容器内用 **http**(不是 https) 直连 api.weixin.qq.com、**不带任何 token** —— 平台拦截
//      外呼请求自动注入鉴权。这条不需要令牌，也是 COS 取密钥(lib/storage/providers/cos-cloudrun.js
//      `http://api.weixin.qq.com/_/cos/getauth`)一直在用、确定可用的那条。
//   ② 请求头 `x-wx-cloudbase-access-token`（小程序 callContainer 经微信链路随本次请求注入，不可缓存）；
//   ③ 令牌文件 /.tencentcloudbase/wx/cloudbase_access_token，或 AppSecret 回退（本地/非云托管）。
//   ②③ 由 wxApiToken(req) 统一给出。
//
// ⚠️ 2026-08-04 血泪：本文件此前**只有 ③**，且调用时连 req 都没传 → 线上三条路一条都不通、
//   `wxApiToken()` 恒为 null → 检测**静默跳过**(pass:true, skipped)、外面完全看不出来。
//   微信审核判「内容安全 API 未在任意发布场景生效」正是这个——代码写了，但从来没真调起来过。
//   同期 qrcode/nfc-link 好好的，就因为它们走了 ①。改这个文件前先看懂这段。
//
// 行为（fail-closed · 软启动放量前置）：
//   · 三条路都不通 → 跳过（pass=true, skipped）；宁可放行也不能让全站发不出内容，
//     但这属于**必须立刻修的故障**，不是正常状态（reason='sec_unconfigured' 会带回给调用方）。
//   · 文本：判定 risky 或【接口/网络异常】→ 一律拦截(pass=false)，宁可误拦不可漏放；
//   · 图片：mediaCheckAsync 异步，结果走回调（api/wechat/sec-callback.js）。

import { wxApiToken, hasWxApiAuth } from './wx-cloudcall.js';
import { fetchWithTimeout, isAbort } from './fetch-timeout.js';

// 🔴 2026-09-30：每次审核最多等多久（几条路加起来）。以前 fetch 没有超时——微信那头卡住，整个请求就一直挂着，
//   超过小程序通道 15 秒上限后手机上只显示「网络不太顺」、后面的模型一次都没调（照护卡「问问 TA」09-30 15:20 那次
//   checkWithin 既有的口径一致；调用方可以传更短的 opts.budgetMs（照护卡 / 家人版小助手一轮要审两次）。
const SEC_BUDGET_MS = 5000;
let _secTimeouts = 0;
export function secTimeoutCount() { return _secTimeouts; }

// 「有没有检测能力」不能再用"拿不拿得到 token"判定：①开放接口服务压根不需要令牌，
//   用 token 判会把唯一真正可用的那条路判死。真正的可用性只有实际调一次才知道，所以这里恒真
//   ——它只表示「本文件愿意去检」，**不能拿来对外报"审核已就绪"**（那样就是焊死的绿灯，
//   2026-08-04 被驳的形态：接口静默 skip 了几个月，后台一直显示正常）。
//   要判「真的跑通了没有」只能用下面的 lastSecCheck() 探针。
export function isConfigured() { return true; }
export { hasWxApiAuth }; // 仍导出给别处判「有没有令牌」用（本文件不再据此决定检不检）

// ── 「最近一次检测到底跑没跑通」探针（进程内内存，不落库、不额外发请求）──────────────────
// 存在的意义：checkText 三条路都不通时是 fail-open（pass:true, skipped, reason:'sec_unconfigured'），
//   而 11 个调用点没一个读 reason —— 故障和正常在返回值上长得一模一样。探针把这个状态留下来，
//   后台(api/posts/admin.js secReady)据此报警，别再让洞躺几个月没人发现。
// ⚠️ 局限一：只活在【当前进程内存】里。云托管多实例时每个实例各看各的，后台刷新可能落到
//   另一个实例上、看到 unknown。后台只给一个人看，这个不准确是可接受的代价。
// ⚠️ 局限二：从没跑过检测 → state='unknown'，**绝不能当成 'ok'**。宁可让后台亮告警，
//   也不能再出现假绿灯。别为了让它早点变绿，在后台 GET 里同步跑一次 checkText 探活
//   ——那会把后台拖慢、还白烧内容安全配额。
let lastProbe = null; // { at, state:'ok'|'down', reason?, errcode?, source? }
function noteProbe(p) { lastProbe = Object.assign({ at: Date.now() }, p); }

/** @returns {{state:'unknown'|'ok'|'down', at:number|null, reason?:string, errcode?:number, source?:string}} */
export function lastSecCheck() {
  if (!lastProbe) return { state: 'unknown', at: null, reason: 'never_ran' };
  return Object.assign({}, lastProbe);
}

/**
 * 按 ①②③ 顺序调一个微信 OpenAPI，返回第一个【拿到确定答复】的结果。
 * definitive(j) = 这次调用算不算"微信给了答案"（而不是"这条路没走通"）——只有确定答复才停，
 *   否则换下一条路。不这样区分的话，开放接口服务没放行(errcode 48001)会被当成检测结论用掉。
 * @returns {{ j:object, source:string }|{ failed:true, j:object }}
 */
async function callWxApi(pathname, payload, req, definitive, budgetMs = SEC_BUDGET_MS) {
  const body = JSON.stringify(payload);
  const deadline = Date.now() + Math.max(500, Number(budgetMs) || SEC_BUDGET_MS);
  const attempts = [{ url: `http://api.weixin.qq.com${pathname}`, source: 'open_api_service' }];
  const auth = await wxApiToken(req);
  if (auth) attempts.push({ url: `https://api.weixin.qq.com${pathname}?${auth.param}=${encodeURIComponent(auth.token)}`, source: auth.source });

  let last = null;
  let timedOut = false;
  for (const a of attempts) {
    const left = deadline - Date.now();
    if (left < 300) { timedOut = true; break; }   // 预算用完了，后面的路不走了
    try {
      const r = await fetchWithTimeout(a.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, left);
      const j = await r.json().catch(() => ({}));
      if (definitive(j)) return { j, source: a.source };
      last = j;
      console.warn(`[wechat-sec] ${pathname} 经 ${a.source} 没拿到确定答复:`, j.errcode, j.errmsg);
    } catch (e) {
      if (isAbort(e)) timedOut = true;
      last = { errmsg: isAbort(e) ? 'timeout' : String((e && e.message) || e) };
      console.warn(`[wechat-sec] ${pathname} 经 ${a.source} ${isAbort(e) ? '超时' : '调用异常'}:`, last.errmsg);
    }
  }
  // 超时只在「一条确定答复都没拿到」时才算数；拿到确定答复的早在上面 return 了
  return { failed: true, j: last || {}, timedOut };
}

/**
 * 文本内容安全（同步）。返回 { pass:boolean, skipped?:boolean, label?, reason? }。
 * @param {string} content 待检文本
 * @param {object} opts { openid?:用户openid(v2必需,缺省用占位), scene?:1资料/2评论/3论坛/4日志 }
 */
export async function checkText(content, opts = {}) {
  const text = (content || '').toString().trim();
  if (!text) return { pass: true, skipped: true };
  // 确定答复 = errcode 0（有 result）或 87014（v1 风格的"命中违规"）。其余都算"这条路没走通"，换下一条。
  const out = await callWxApi('/wxa/msg_sec_check', {
    version: 2,
    scene: opts.scene || 1,
    openid: opts.openid || undefined,
    content: text.slice(0, 2500), // 接口上限 2500 字
  }, opts.req, (j) => j.errcode === 0 || j.errcode === 87014, opts.budgetMs);

  if (out.failed) {
    const code = out.j && out.j.errcode;
    // 等不到微信的答复：按「审核服务不可用」拦下（failClosed），不按「没配置」放行——
    //   没配置是一直不通、要立刻修的故障；超时是一时卡住，宁可这一下不收，也不放没审过的字出去。
    if (out.timedOut && code === undefined) {
      _secTimeouts += 1;
      noteProbe({ state: 'down', reason: 'sec_timeout' });
      return { pass: false, failClosed: true, reason: 'sec_timeout' };
    }
    // 没有任何一条路能调通（没开通/没放行/网络）→ 放行但把原因带出去。
    //   这里【不能】fail-closed 拦截：那等于所有人都发不出任何东西，比漏检严重得多。
    //   但这是故障，不是常态——调用方应把 reason 暴露出来，别让它再次静默几个月。
    if (code === undefined || code === 40001 || code === 41001 || code === 48001 || code === 61007) {
      noteProbe({ state: 'down', reason: 'sec_unconfigured', errcode: code });
      return { pass: true, skipped: true, reason: 'sec_unconfigured', errcode: code };
    }
    noteProbe({ state: 'down', reason: 'sec_error', errcode: code });
    return { pass: false, failClosed: true, reason: 'sec_error', errcode: code };
  }
  const j = out.j;
  // 走到这里 = 微信给了确定答复（放行 / 判违规都算"检测确实在跑"）→ 探针记 ok。
  noteProbe({ state: 'ok', source: out.source });
  if (j.errcode === 87014) return { pass: false, reason: 'risky', source: out.source };
  const suggest = j.result && j.result.suggest;
  return { pass: suggest !== 'risky', label: j.result && j.result.label, reason: suggest, source: out.source };
}

/** 批量查多段文本，任一 risky 即整体不过。空段跳过。 */
export async function checkTexts(list, opts = {}) {
  for (const t of list || []) {
    const r = await checkText(t, opts);
    if (!r.pass) return r;
  }
  return { pass: true };
}

/**
 * 图片内容安全（异步触发）。返回 { ok, traceId?, skipped?, failClosed? }。
 * 触发成功返回 traceId → 调用方存入 media_assets.sec_trace_id；微信把检测结果异步推到
 * 消息推送服务器 → 回调路由 api/wechat/sec-callback.js 据 trace_id 落库 moderation_status，
 * 仅 pass 的图才公开展示（默认 'pending' 隐藏 = fail-closed）。
 */
export async function mediaCheckAsync(mediaUrl, opts = {}) {
  if (!mediaUrl) return { ok: false, skipped: true, reason: 'no_url' };
  const out = await callWxApi('/wxa/media_check_async', {
    media_url: mediaUrl,
    media_type: opts.mediaType || 2, // 2=图片 1=音频
    version: 2,
    scene: opts.scene || 1,
    openid: opts.openid || undefined,
  }, opts.req, (j) => j.errcode === 0);

  if (out.failed) {
    // reason 带上 errcode（不含任何令牌，可安全回给调用方）：没有容器日志权限时，这是唯一能判断
    //   「没开通/没放行 / 令牌无效 / 微信取不到这张图」的线索。别再退回只打日志——2026-08-04 就是
    //   因为失败只写日志、返回值看不出来，这个洞躺了几个月没人发现。
    const code = out.j && out.j.errcode;
    return { ok: false, failClosed: true, reason: 'errcode_' + (code === undefined ? 'none' : code), errmsg: out.j && out.j.errmsg };
  }
  return { ok: true, traceId: out.j.trace_id, source: out.source };
}

export default { isConfigured, lastSecCheck, checkText, checkTexts, mediaCheckAsync };
