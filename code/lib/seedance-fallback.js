// lib/seedance-fallback.js — Seedance 建任务时「主模型不行就切兜底模型」的唯一判断（2026-09-22）。
//   之前这段判断在 lib/genai/provider.js 和 tools/pet-video-pipeline/gen-fullchain.mjs 里各写了一份
//   （靠注释「与 xxx 同一套判断」人肉保持一致，容易改一处忘另一处）——这次收成一份，两处都从这里 import。
//   worker 镜像会整个 COPY lib/（见 Dockerfile.petvideo），gen-fullchain.mjs 在容器里也 import 得到。
//
//   但火山对「下线中」的模型，在真关停前会先把它的每分钟调用次数压到几乎为 0——文本模型
//   `doubao-1.5-pro-32k-250115` 就是这样第一发直接 429 RateLimitExceeded.EndpointRPMExceeded（见 lib/ark-text.js 抬头）。
//   视频主模型 `doubao-seedance-1-5-pro-251215` 2026-09-22 复查在 `GET /models` 里同样是 Retiring，
//   同一个坑正等着它。原判断只认 404，一旦被限流会一直拿主模型硬撞，兜底模型永远轮不到，直到整单超时/用户看到失败。
//
// 判断抄 lib/ark-text.js 的 kindOf() 分类：429(被限流) / 5xx(服务端抖动) 和 404(模型没了/未开通) 都值得
//   换模型再试一次；别的 4xx（参数错、内容审核不合规、鉴权失败）换模型也一样会被拒——重试只会白花第二次钱，
//   不进这个判断，原样失败。
//
// 🔴 2026-09-27 再次踩到，这次是真关停：`doubao-seedance-1-5-pro-251215` 从这天起建任务直接
//   【HTTP 400 · code=InvalidEndpoint.ClosedEndpoint】「The request targeted an endpoint that is
//   currently closed or temporarily unavailable」。400 不在 404/429/5xx 里，错误文案也不含
//   NotFound/does not exist/not have access —— 所以兜底【一次都没被触发】，会动名片在线上是硬失败。
//   09-22 那次修的是「下线中先被限流(429)」这条路；火山这次走的是另一条：**直接把端点关掉，用 400 报**。
//   教训：判断不能只枚举状态码，必须把「错误码里带 Endpoint」这一类也算进来——凡是火山在说
//   「这个端点/模型不行」，换个模型就是对的动作；而参数错、内容不合规同样是 400，换模型没用，
//   所以只认错误码里的 Endpoint 关键字，不放宽成「所有 400」。

/**
 * @param {{status?: number, code?: string, msg?: string}} a 建任务那一发的结果
 * @returns {boolean} 值不值得换兜底模型再试一次
 */
export function shouldFallbackModel(a) {
  if (!a) return false;
  if (a.status === 404) return true;                 // 模型下线/未开通
  if (a.status === 429) return true;                  // 被限流（"下线中"会先经历这一段）
  if (Number(a.status) >= 500) return true;           // 服务端抖动
  // 按【错误码/文案】认「这个端点/模型不行」这一类——状态码可能是 400（2026-09-27 实测的
  //   InvalidEndpoint.ClosedEndpoint 就是 400），所以这一条必须独立于状态码判断。
  //   ⚠️ 只匹配 Endpoint 关键字，不放宽成「所有 400」：参数错、内容审核不合规也是 400，换模型一样被拒。
  return /Endpoint|NotFound|does not exist|not have access|currently closed/i.test(`${a.code || ''} ${a.msg || ''}`);
}

/** 只给日志用的一句话，说清「为什么换」。 */
export function fallbackReason(a) {
  if (a && a.status === 429) return '被限流';
  if (a && Number(a.status) >= 500) return '服务端抖动';
  if (a && /ClosedEndpoint|currently closed/i.test(`${a.code || ''} ${a.msg || ''}`)) return '端点已关停';
  return '已不可用';
}
