//
//   只推得出「没走到调模型」，再往前一步全靠猜。每个出口都有一个数，下次一眼就知道卡在哪一步。
//   （「没计数的兜底等于没有」——PROJECT_STATUS 经验避坑。）
// 不变式：asked＝下面各出口之和（每个请求只进一个出口）。只数内存、不碰 DB、不带任何人的信息（/healthz 是公开的）。
// 局限：云托管多实例时每个实例各数各的。
const EXITS = ['ok', 'badRequest', 'rateLimited', 'expired', 'notOpen', 'noModel',
  'secInBlocked', 'secInUnavailable', 'limit', 'modelFail', 'secOutBlocked', 'secOutUnavailable', 'error'];

let s = fresh();
function fresh() {
  const o = { asked: 0, lastExit: '', lastAt: null };
  EXITS.forEach((k) => { o[k] = 0; });
  return o;
}

export function noteCareAi(exit) {
  const k = EXITS.includes(exit) ? exit : 'error';
  s.asked += 1;
  s[k] += 1;
  s.lastExit = k;
  s.lastAt = Date.now();
}

export function careAiStats() { return Object.assign({}, s); }
export function _resetCareAiStats() { s = fresh(); }
export const CARE_AI_EXITS = EXITS;
