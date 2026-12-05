// 预热 petvideo worker（会动名片加工厂）。与 lib/image-rembg.js 的 warmupRembgService 同一思路：
//   worker 也是「缩容到 0」省钱的独立服务，冷启动几十秒；而 api/genai/video.js 派活只等得起
//   十几秒（前端 callContainer 60s 封顶，扣掉鉴权/额度还要给旧链路兜底留时间）——睡着时第一单
//   几乎必失败，用户看到的就是「生成视频总失败、重试才成功」。
//   所以在「更早的必经请求」里先叫醒它：出图那一刻（做完形象的人下一步大概率就是「让 TA 动起来」）
//   和点「生成会动版」那一刻。90s 节流；fire-and-forget，绝不拖慢调用方响应。
let _lastWarmAt = 0;
export function warmupPetvideoWorker() {
  const base = (process.env.PETVIDEO_WORKER_URL || '').trim();
  if (!base) return;
  const now = Date.now();
  if (now - _lastWarmAt < 90000) return;
  _lastWarmAt = now;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 55000);
  // GET /healthz 即探活（idle-worker.mjs 恒秒回，不碰重活）：请求本身就是叫醒信号，响应内容无所谓。
  fetch(base.replace(/\/$/, '') + '/healthz', { signal: ac.signal })
    .then((r) => console.log('[petvideo] 预热 ping 返回', r.status))
    .catch((e) => console.warn('[petvideo] 预热 ping 未响应(冷启动中/服务未部署):', e && e.message))
    .finally(() => clearTimeout(t));
}
