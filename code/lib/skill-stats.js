//
// 为什么要有这个：图图 / 722 的「做成动作」卡在「学着呢」一天多，排查时先盯了 /healthz 的 video 块——全 0，还当成「点击被闸挡回」。
//   那个块只数「让 TA 动起来」（呼吸，/api/genai/video）；「做成动作」（/api/genai/skill）从头到尾没有任何计数，
//   所以 /healthz 对它是瞎的：点了没点、卡在哪一关、有没有清陈旧单，从外面一个字都看不出来。
//   这里只回答这几件（全是个数，不含宠物 id / 单号 / 用户信息）：
//     asked        进到「找加工厂干活」之前的请求数（过了登录 + 归属）
//     blocked.*    被哪一关挡回：locked（没绑牌）/ disabled（总闸）/ skill_hidden（10-19 起默认只给管理员、普通用户藏着，见 lib/skill-gate.js）/ skill_kill（SKILL_GEN_KILL 谁都停）/ not_supported（物种）/ need_idle（没呼吸）/ limit / nothing
//     dispatched   真派出去了几单；resumed＝上次回包丢了又点、接着等的
//     warming.*    回「在准备」的原因：noworker（没配加工厂）/ reserved（上一单占位还没过期）/ unreachable（上一单问不通）/
//                  slot（同一刻被别的请求占了位）/ dispatch（6 秒内没派出去：加工厂在醒或出错）
//     commitFail   派出去了但「把占位换成真单号」没写上（加工厂在白跑；已重试 3 次仍失败才算）
//     reaped.*     /api/me 清掉的陈旧单：reservation（占位超 2 分钟）/ expired（真单超 3 小时）
//     settled.*    结账结局：succeeded（至少一段进了宠物身上）/ empty（加工厂跑完了、一段都没过——为什么没过看 events 里的
//                  skill_clip_failed 和桶里那单的 checks / diag）/ failed / lost（加工厂不认这一单：重启 / 缩容丢了）
//                  ⚠️ 2026-10-19 之前 empty 也记在 succeeded 里：healthz 显示「成功 3」，其实四单 0 段（加工厂镜像没装 cv2）
//   判读：asked 在涨而 dispatched 不涨 → 看 warming.* / blocked.*；reaped.* 在涨 → 有单在卡、被自愈清了；
//         settled.lost 在涨 → 加工厂在把单丢掉（缩容 / 重启），去看加工厂 /healthz 的 uptimeSec / busy / keepAlive。
//
// ⚠️ 本文件不 import 任何东西：/healthz 要同步返回、绝不碰 DB（同 lib/pay-stats.js）。内存计数，容器重启清零。
const s = {
  asked: 0, dispatched: 0, resumed: 0, commitFail: 0,
  blocked: {}, warming: {}, reaped: {}, settled: {},
  // 加工厂做完回调（2026-10-19 · api/skill/ping.js）：settled 结了 / running 还在跑 / unknown 不是在飞的单 / bad 单号格式不对 / limited 限频 / error
  ping: {},
  // 一单碰上的「不是片子的问题」（2026-10-19）：account_overdue＝火山账户欠费（加工厂认出来、不再重出、退次数）。lastAlertAt 看最近一次。
  alert: {}, lastAlertAt: null,
  lastAskedAt: null, lastDispatchedAt: null, lastReapedAt: null,
  // 定时结账（2026-10-19 · lib/skill-anim.js sweepPendingSkills）：跑了几次、最近一次什么时候、那一次扫了几单 / 结了几单（只有个数）
  sweeps: 0, lastSweepAt: null, lastSweep: null,
};

// group：'blocked' | 'warming' | 'reaped' | 'settled'；key 是原因词（限长、限个数，防被撑爆）
export function noteSkill(kind, key) {
  const now = new Date().toISOString();
  if (kind === 'asked') { s.asked += 1; s.lastAskedAt = now; return; }
  if (kind === 'dispatched') { s.dispatched += 1; s.lastDispatchedAt = now; return; }
  if (kind === 'resumed') { s.resumed += 1; return; }
  if (kind === 'commitFail') { s.commitFail += 1; return; }
  if (kind === 'sweep') {
    const o = key || {};
    s.sweeps += 1; s.lastSweepAt = now;
    s.lastSweep = { scanned: +o.scanned || 0, settled: +o.settled || 0, reaped: +o.reaped || 0, running: +o.running || 0, unknown: +o.unknown || 0 };
    return;
  }
  if (kind === 'alert') s.lastAlertAt = now;
  if (kind === 'blocked' || kind === 'warming' || kind === 'reaped' || kind === 'settled' || kind === 'ping' || kind === 'alert') {
    const g = s[kind]; const k = String(key || 'other').slice(0, 24);
    if (Object.keys(g).length < 16 || g[k]) g[k] = (g[k] || 0) + 1;
    if (kind === 'reaped') s.lastReapedAt = now;
  }
}

export function skillStats() {
  return {
    asked: s.asked, dispatched: s.dispatched, resumed: s.resumed, commitFail: s.commitFail,
    blocked: Object.assign({}, s.blocked), warming: Object.assign({}, s.warming),
    reaped: Object.assign({}, s.reaped), settled: Object.assign({}, s.settled), ping: Object.assign({}, s.ping),
    alert: Object.assign({}, s.alert), lastAlertAt: s.lastAlertAt,
    lastAskedAt: s.lastAskedAt, lastDispatchedAt: s.lastDispatchedAt, lastReapedAt: s.lastReapedAt,
    sweeps: s.sweeps, lastSweepAt: s.lastSweepAt, lastSweep: s.lastSweep ? Object.assign({}, s.lastSweep) : null,
  };
}

export default { noteSkill, skillStats };
