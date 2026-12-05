// lib/ai-stats.js — 豆包文本模型（小助手 / 照护卡小助手 / 和 TA 聊聊 / 近况 / 小传 / 提醒招呼）到底通没通的内存计数，
//   给 /healthz 的 ai 块（2026-09-22 · 「AI 开小差了，稍后再试～」）。
//
//   查下来是 doubao-1.5-pro-32k 在方舟里已经是 Retiring（下线中），平台把它的每分钟次数压到几乎为 0，
//   这块只回答：用的是哪个模型、叫了几次、成了几次、换备用模型几次、失败分哪几类、最近一次失败是什么类、多慢。
//     calls    发起次数（一次对话 = 1，不管中间换了几个模型）
//     ok       拿到回答的次数
//     fallback 主模型不行、换备用模型才拿到的次数（这个数一涨 = 主模型要换了）
//     failKinds 每一发失败的分类（一次对话里换模型，每一发都数）：
//       rate=429 被限流（下线中的模型就是这样）  model=404 模型没开通 / 不存在  auth=401/403 密钥或欠费
//       bad=400 参数不认  server=5xx  timeout=超过时间预算被掐  net=网络不通  empty=回了但内容是空的
//     byTag    按用处分：assistant / boarding / voice / summary / bio / reminder 各自 calls / ok
//     ms       成功那次从发起到拿到回答的耗时分布（毫秒）
// ⚠️ 只有计数和分类，没有任何人、任何宠物、任何聊天内容、任何报错原文——/healthz 是公网能看的。
// ⚠️ 本文件不 import 任何东西（同 video-stats.js / cron-stats.js）：/healthz 要同步返回、绝不碰 DB。
// ⚠️ 内存计数：容器重启清零、多个实例各数各的，只回答「这个容器起来以后」的事。

const KINDS = ['rate', 'model', 'auth', 'bad', 'server', 'timeout', 'net', 'empty'];
const MS_KEEP = 200; // 只留最近 200 次的耗时算分位数

function fresh() {
  return {
    calls: 0, ok: 0, fallback: 0,
    failKinds: Object.fromEntries(KINDS.map((k) => [k, 0])),
    lastFailAt: null, lastFailKind: '', lastFailModel: '',
    lastOkModel: '',
    byTag: {},
  };
}
let s = fresh();
let msList = [];
let chain = [];

// ark-text.js 启动时登记一次「这个容器实际在用的模型顺序」，/healthz 直接能看出环境变量有没有把旧模型塞回来。
export function noteAiChain(models) { chain = Array.isArray(models) ? models.slice(0, 4) : []; }

function tagOf(tag) {
  const k = String(tag || 'other').slice(0, 20);
  if (!s.byTag[k]) s.byTag[k] = { calls: 0, ok: 0 };
  return s.byTag[k];
}

// 一次对话开始（不管后面换几个模型，只数 1 次）
export function noteAiCall(tag) { s.calls += 1; tagOf(tag).calls += 1; }

// 某一发失败（kind 见上面 KINDS）
export function noteAiFail(kind, model) {
  const k = KINDS.indexOf(kind) >= 0 ? kind : 'net';
  s.failKinds[k] += 1;
  s.lastFailAt = new Date().toISOString();
  s.lastFailKind = k;
  s.lastFailModel = String(model || '').slice(0, 60);
}

// 拿到回答：usedFallback=不是第一个模型答的
export function noteAiOk(tag, model, ms, usedFallback) {
  s.ok += 1;
  tagOf(tag).ok += 1;
  if (usedFallback) s.fallback += 1;
  s.lastOkModel = String(model || '').slice(0, 60);
  if (Number.isFinite(ms)) {
    msList.push(Math.round(ms));
    if (msList.length > MS_KEEP) msList = msList.slice(-MS_KEEP);
  }
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

export function aiTextStats() {
  const sorted = msList.slice().sort((a, b) => a - b);
  return Object.assign({}, s, {
    chain: chain.slice(),
    failKinds: Object.assign({}, s.failKinds),
    byTag: JSON.parse(JSON.stringify(s.byTag)),
    ms: { n: sorted.length, p50: pct(sorted, 0.5), p90: pct(sorted, 0.9), max: sorted.length ? sorted[sorted.length - 1] : null },
  });
}

// 只给本地测试用：清零
export function _resetAiStats() { s = fresh(); msList = []; }
