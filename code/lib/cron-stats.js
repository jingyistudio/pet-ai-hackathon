// lib/cron-stats.js — 定时任务「到底有没有在跑」的内存计数，给 /healthz 看（2026-09-13）。
//
// 为什么要有这个：提醒定时任务（api/cron/send-reminders.js）的回执只回给调用它的那个定时器，
//   从来没有存下来过。钥匙没配、钥匙配错、定时器根本没设——从外面看全是同一个 403
//   （2026-09-13 实测：不带钥匙、带错钥匙，回的都是 {"error":"forbidden"}），
//   于是「提醒到底有没有在跑」这件事，项目里没有任何人知道。
//   这里只回答三件事：
//     keySet    —— 钥匙配没配（没配 = 定时任务一定一次都跑不成）
//     okAt/okN  —— 有没有人拿对钥匙来过、来了几次（定时器在正常工作）
//     badKeyAt  —— 有没有人拿着【错钥匙】来过（定时器还在用换钥匙之前的旧串，就是这个样子）
//   跑成功的每一次另外落了一条 events（event_name='cron_send_reminders'，重启不丢），运营看板读那一条。
//
// ⚠️ 本文件不 import 任何东西：/healthz 要同步返回、绝不碰 DB，它引进来的模块越少越稳。
// ⚠️ 内存计数，容器重启就清零——它只回答「这个容器起来以后」的事，长期记录看看板。
const s = { okAt: null, okN: 0, badKeyAt: null, badKeyN: 0, noKeyN: 0, last: null };

// kind: 'ok' | 'bad_key' | 'no_key'。extra 只在 ok 时带：本次各段推出去几条（只有计数，不带任何人的信息）。
export function noteCron(kind, extra) {
  const now = new Date().toISOString();
  if (kind === 'ok') { s.okAt = now; s.okN += 1; if (extra && typeof extra === 'object') s.last = extra; }
  else if (kind === 'bad_key') { s.badKeyAt = now; s.badKeyN += 1; }
  else if (kind === 'no_key') { s.noKeyN += 1; }
}

export function cronStats() {
  return {
    keySet: !!String(process.env.CRON_KEY || '').trim(),
    okAt: s.okAt, okN: s.okN,
    badKeyAt: s.badKeyAt, badKeyN: s.badKeyN,
    noKeyN: s.noKeyN,
    last: s.last,
  };
}

export default { noteCron, cronStats };
