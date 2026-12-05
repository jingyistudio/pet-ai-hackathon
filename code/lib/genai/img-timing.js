// lib/genai/img-timing.js — 出图每一段花了多久（2026-11-16）：挂 /healthz img.ms，只有毫秒数，没有别的。
//
// 为什么要有：11-16 比图里「空闲一阵后的第一张」从发出到拿到透明图要 93–98 秒，其它 18–29 秒，
//   但整段里混着三样：出图前「是不是宠物」识别（已有 /healthz petCheck.ms）、火山出图（用户那条路一发最多 60 秒）、
//   抠图（matte 服务缩容到 0，冷启动要几十秒）。看不出慢在哪一段，就没法决定该不该放宽 60 秒、该叫醒谁。
//   口径和 lib/pet-photo-gate.js 的 petCheck.ms 一样：最近 50 次的 p50 / p90 / max。
//   ark   = 每一发火山请求（成功失败都记，超时的记到被掐断那一刻）
//   first = 每单第一发（主力那一发）——「冷的第一张会不会撞 60 秒」直接看它的 max
//   matte = persist.js 里抠图那一步（含 matte 服务冷启动的等待 / 重试）
const MAX = 50;
const buckets = { ark: [], first: [], matte: [] };

export function noteImgTiming(kind, ms) {
  const b = buckets[kind];
  if (!b || !Number.isFinite(ms) || ms < 0) return;
  b.push(Math.round(ms));
  if (b.length > MAX) b.shift();
}

function summary(list) {
  if (!list.length) return { n: 0, p50: null, p90: null, max: null };
  const a = list.slice().sort((x, y) => x - y);
  const at = (q) => a[Math.min(a.length - 1, Math.floor(q * a.length))];
  return { n: a.length, p50: at(0.5), p90: at(0.9), max: a[a.length - 1] };
}

export function imgTimingStats() {
  return { ark: summary(buckets.ark), first: summary(buckets.first), matte: summary(buckets.matte) };
}
