// lib/callback-stats.js — 「新功能先问你」留电话这条线的内存计数，给 /healthz 的 callback 字段看（2026-10-20 · 1.4.2 B）。
//
// 为什么要有：上线以后「有没有人留、留不进去卡在哪」得一眼看得出，不然又是「上线了没人知道坏没坏」。
//   asked     —— 来留号的次数
//   ok        —— 存好的次数
//   deleted   —— 用户自己删掉的次数
//   noConsent —— 没勾同意就来留号（前端拦过，正常是 0）
//   fail      —— 号码格式不对 / 被限频，分开数；lastFailErr 只记是哪一种，不记号码
//   （10-22 起用户自己填号，不再找微信换号：没有「微信拒了 / 没放行」这两类）
// ⚠️ 本文件不 import 任何东西：/healthz 同步返回、绝不碰 DB（同 lib/cron-stats.js）。容器重启清零。

const s = {
  asked: 0, ok: 0, deleted: 0, noConsent: 0,
  fail: { format: 0, limit: 0 },
  lastOkAt: null, lastFailAt: null, lastFailErr: '',
};

export function noteCallback(kind, detail) {
  const now = new Date().toISOString();
  if (kind === 'asked') s.asked += 1;
  else if (kind === 'ok') { s.ok += 1; s.lastOkAt = now; }
  else if (kind === 'deleted') s.deleted += 1;
  else if (kind === 'noConsent') s.noConsent += 1;
  else if (kind in s.fail) {
    s.fail[kind] += 1;
    s.lastFailAt = now;
    s.lastFailErr = String(detail == null ? kind : detail).slice(0, 60);
  }
}

export function callbackStats() {
  return JSON.parse(JSON.stringify(s));
}

export default { noteCallback, callbackStats };
