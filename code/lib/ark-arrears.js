//
//   可 /healthz 上什么都看不出来——欠费时出图 / 出视频 / 小助手 / 照片识别全都一起失败，各自只在日志里留一行。
//   这里把「最近 1 小时火山回过欠费那一类错误」收成一盏灯，挂在 /healthz 的 arrears 上，一条 curl 就看得到。
//
// 认不认得欠费：isArkOverdue（lib/skill-clip-check.js，加工厂那边也用同一个）——按错误码和文案两头认。
//
// 哪些地方会点亮它（source）：
//   image  出图（lib/genai/provider.js requestSeedream / 周边图）
//   vision 出图前认身份 / 照片是不是宠物（provider.js prepareCnV1、lib/validate-photo.js）
//   video  后台自己建的视频任务（provider.js createVideoTask / pollVideoTask，只在没配加工厂时走）
//   text   小助手 / 近况 / 小传 / 提醒招呼（lib/ark-text.js）
//   skill  做成动作那一单的结局带 alert:account_overdue（lib/skill-anim.js settleFromStatus）
//   idle   呼吸那一单在加工厂失败、报错里认出欠费（lib/petvideo-jobs.js）
import { isArkOverdue } from './skill-clip-check.js';

export { isArkOverdue };

const WINDOW_MS = 60 * 60 * 1000; // 灯亮多久：最近 1 小时
const KEEP = 200;                 // 时间戳最多留这么多条（只为算「最近 1 小时几次」）
const hits = [];                  // 每次认出欠费的时刻（毫秒）
const by = {};                    // 按来源累计（开机以来）
let total = 0;
let lastAt = 0;

/** 直接记一次（调用方已经确定是欠费）。 */
export function noteArrears(source, now = Date.now()) {
  const s = /^[a-z]{1,12}$/.test(String(source || '')) ? String(source) : 'other';
  total += 1;
  by[s] = (by[s] || 0) + 1;
  lastAt = now;
  hits.push(now);
  if (hits.length > KEEP) hits.splice(0, hits.length - KEEP);
}

/**
 * 看一眼这次火山的报错是不是欠费，是就记一次。返回 true＝是欠费（调用方据此别再重试 / 换模型——欠费换谁都一样被拒）。
 * status 只是一起拼进去认（欠费多半是 403），不单凭状态码判：403 也可能是没开通 / 没权限。
 */
export function noteArkError(source, status, text) {
  const hit = isArkOverdue(`${status || ''} ${text || ''}`);
  if (hit) noteArrears(source);
  return hit;
}

/** /healthz 的 arrears 块：lit＝最近 1 小时有过；lastHour＝最近 1 小时几次；by＝开机以来按来源几次。 */
export function arrearsStats(now = Date.now()) {
  const lastHour = hits.filter((t) => now - t <= WINDOW_MS).length;
  return {
    lit: lastHour > 0,
    lastHour,
    total,
    lastAt: lastAt ? new Date(lastAt).toISOString() : null,
    by: { ...by },
  };
}

/** 只给测试用：清零。 */
export function _resetArrears() {
  hits.length = 0; total = 0; lastAt = 0;
  for (const k of Object.keys(by)) delete by[k];
}
