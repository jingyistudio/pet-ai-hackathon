// utils/lost-window.js —— 走丢求助的「还开着吗 / 什么时候自动关」（2026-09-02）。
//
// 为什么单独一份：宠物主页(pet)和资料页(petdata)都要显示同一个状态，各写一份必然漂移
// ——两边对"过期"的判断不一样时，用户会在一页看到"已开启"、另一页看到"未开启"。
//
// ⚠️ 这里算出来的只用于【显示】。真正决定"外人还能不能看到联系方式"的是后端
//    lib/pet-contact.js 的 lostWindowExpired，两边规则必须一致；但即使这份算错了，
//    对外那道门也不会跟着开错（这里只是把状态画给主人看）。改一边记得看另一边。
function pad2(n) { return n < 10 ? '0' + n : '' + n; }

// until 为空 = 一直开着，主人自己关。解析不了的时间当作没设过期（与后端同口径：
// 走丢是救命功能，把还在找的宠物的联系方式提前撤掉，比多公开一会儿更伤人）。
function expired(until) {
  const raw = String(until || '').trim();
  if (!raw) return false;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return false;
  return t <= Date.now();
}

// 走丢求助此刻是否真的在广播 = 开着 且 没到期。
function isActive(lost) {
  return !!(lost && lost.on && !expired(lost.until));
}

// 「今天 20:30 自动关」/「明天 14:00 自动关」/「9月5日 14:00 自动关」/「一直开着，直到你关掉」。
function untilText(until) {
  const raw = String(until || '').trim();
  if (!raw) return '一直开着，直到你关掉';
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) return '';
  const hm = pad2(t.getHours()) + ':' + pad2(t.getMinutes());
  const now = new Date();
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - d0) / 86400000);
  if (days <= 0) return '今天 ' + hm + ' 自动关';
  if (days === 1) return '明天 ' + hm + ' 自动关';
  return (t.getMonth() + 1) + '月' + t.getDate() + '日 ' + hm + ' 自动关';
}

// 「开多久」chips 的唯一词表。加一档只改这里。
const DURATIONS = [
  { key: '24h', label: '24 小时', hours: 24 },
  { key: '72h', label: '72 小时', hours: 72 },
  { key: 'always', label: '一直开着', hours: 0 },
];

// 「还剩 18 小时」/「还剩 2 天」/「不到 1 小时」——编辑一条开着的走丢求助时，「照旧」那颗 chip 上写的（排 bug 3-3）。
function remainText(until) {
  const t = Date.parse(String(until || '').trim());
  if (!Number.isFinite(t)) return '';
  const h = Math.ceil((t - Date.now()) / 3600000);
  if (h <= 1) return '不到 1 小时';
  if (h < 48) return h + ' 小时';
  return Math.floor(h / 24) + ' 天';
}

// 时长 key → 到期时刻（ISO）。'always' / 认不出的 key = 空串 = 不自动关。
function untilFromDuration(key) {
  const hit = DURATIONS.filter(function (x) { return x.key === key; })[0];
  if (!hit || !hit.hours) return '';
  return new Date(Date.now() + hit.hours * 3600000).toISOString();
}

// ── 到点自动关了之后（2026-09-19 · USER-2）──────────────────────────────────
//   后台照旧到点就不再对外给电话（规矩不动），但库里 on 还是 true、不会自己清掉。
const ASK_DAYS = 7;
function recentlyExpired(lost, days) {
  if (!lost || !lost.on) return false;
  const raw = String(lost.until || '').trim();
  if (!raw) return false;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return false;
  const now = Date.now();
  return t <= now && now - t <= (days || ASK_DAYS) * 86400000;
}

// 什么时候关的：「今天 14:00」/「昨天 14:00」/「9月5日 14:00」。认不出 → 空串。
function whenText(until) {
  const t = new Date(String(until || '').trim());
  if (Number.isNaN(t.getTime())) return '';
  const hm = pad2(t.getHours()) + ':' + pad2(t.getMinutes());
  const now = new Date();
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((d0 - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
  if (days <= 0) return '今天 ' + hm;
  if (days === 1) return '昨天 ' + hm;
  return (t.getMonth() + 1) + '月' + t.getDate() + '日 ' + hm;
}
// 「走丢求助 昨天 14:00 已经自动关了」——宠物主页红条的位置和资料页「TA 的牌子」共用这一句。
function expiredLine(until) {
  const w = whenText(until);
  return '走丢求助 ' + (w ? w + ' ' : '') + '已经自动关了';
}

// 存走丢 / 扫牌拨号没成功时说什么（pet-records.saveLost 的 kind × 这次在做什么）。
//   🔴 只有服务器明确没收（rejected）才能说「电话还没公开出去 / 还公开着」；
//      超时断网（unsure）请求可能已经存上了，只能说不确定，不给隐私上的假保证。
//   action：open 从没开到开 / edit 开着改联系方式 / close 开着关掉 / closeExpired 已自动关后点「回来了」
//           reopen 再开 72 小时 / offEdit 没开着只改了资料 / tagOn / tagOff 扫牌拨号开关
//   retry：接在句尾的「再点一次保存」「再拨一次开关」这类。
function failText(kind, action, retry) {
  const again = retry || '再试一次';
  if (kind === 'unsure') return '网络不稳，不确定存上没有，稍后回来看一眼';
  // 请求根本没发出去：只说「这次没存上」，不说电话公没公开（这一刻服务器上是开是关，手机并不知道）
  if (kind === 'offline') return '刚才没连上，这次没存上，' + again;
  if (kind === 'secfail') return '检查服务刚才没连上，' + again;
  if (kind === 'blocked' && (action === 'open' || action === 'edit' || action === 'offEdit')) return '电话、微信或留言没通过检测，换个写法再保存';
  // 关掉 / 扫牌拨号开关 / 再开：请求里带着之前留的电话、微信、留言（线上后台每次都要检查），是它们没过——
  //   toast 最多两行，控制在 28 字内。
  if (kind === 'blocked') {
    if (action === 'close') return '还没关上：留的联系方式没过检测，去「TA 走丢了」改一下';
    return '留的联系方式没过检测，去「TA 走丢了」改一下';
  }
  if (action === 'open' || action === 'reopen') return '这次没开成，电话还没公开出去，' + again;
  if (action === 'edit') return '这次没改成，朋友那边还是原来的联系方式，' + again;
  if (action === 'close') return '这次还没关上，电话还公开着，' + again;
  if (action === 'tagOn') return '这次没打开，' + again;
  if (action === 'tagOff') return '这次还没关上，拿着牌的人还能打给你，' + again;
  return '这次没存上，' + again;
}

module.exports = {
  expired: expired, isActive: isActive, untilText: untilText, remainText: remainText, DURATIONS: DURATIONS, untilFromDuration: untilFromDuration,
  recentlyExpired: recentlyExpired, whenText: whenText, expiredLine: expiredLine, failText: failText, ASK_DAYS: ASK_DAYS,
};
