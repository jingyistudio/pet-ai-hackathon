// 给 fetch 加超时（AbortController）。
// 容器到火山(ark.cn-beijing.volces.com)/腾讯 COS 若出网不通或对方不响应，无超时的 fetch 会一直挂起、
// 既不返回也不报错——前端只能干等到自己 25s 超时，而运行日志里什么都看不到（正是本次真机现象）。
// 加超时后：失败快，且会抛 AbortError → 调用方可在日志里写明「超时」，定位卡在哪。
export async function fetchWithTimeout(url, opts = {}, ms = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function isAbort(e) {
  return !!e && (e.name === 'AbortError' || e.code === 'ABORT_ERR');
}

export default { fetchWithTimeout, isAbort };
