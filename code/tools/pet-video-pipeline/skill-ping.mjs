//
//   所以加工厂把一单的结局写进桶之后，POST 一下后台 /api/skill/ping?job=<单号>：只带单号，后台不信这一下带来的任何东西，
//   自己去读桶 / 问加工厂，再走带守卫的结账（api/skill/ping.js）。
// 规矩：发一次、不重试，失败只记一行日志——每天 20:00 那条提醒任务里的 sweep、用户打开小程序的 /api/me 都还会结账，丢一下不要紧。
// 只有线上（存储走 COS 云托管）才默认敲线上后台；本机 / 测试（本地存储）一律不发，免得测试打到线上。
//   SKILL_PING=0 关掉；SKILL_PING_BASE 换地址（不用配，默认就是后台那个公开域名——lib/pet-clips.js 等几处同一个默认值）。
const DEFAULT_BASE = 'https://your-service.example.com';

export function pingBase({ env = process.env, provider = '' } = {}) {
  if (/^(0|false|off|no)$/i.test(String(env.SKILL_PING || '').trim())) return '';
  const b = String(env.SKILL_PING_BASE || '').trim();
  if (b) return b.replace(/\/$/, '');
  return String(provider || env.STORAGE_PROVIDER || '').trim().toLowerCase() === 'cos-cloudrun' ? DEFAULT_BASE : '';
}

export async function pingBackend(jobId, { fetchFn = fetch, env = process.env, provider = '', log = (l) => console.log(l), timeoutMs = 8000 } = {}) {
  const base = pingBase({ env, provider });
  if (!base) return { sent: false, reason: 'off' };
  if (!jobId) return { sent: false, reason: 'no_job' };
  try {
    const r = await fetchFn(`${base}/api/skill/ping?job=${encodeURIComponent(jobId)}`, { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
    if (r.status !== 204) log(`[skill] ping job=${jobId} status=${r.status}`);
    return { sent: true, status: r.status };
  } catch (e) {
    log(`[skill] ping-failed job=${jobId} err=${String((e && e.message) || e).slice(0, 80)}`);
    return { sent: false, reason: 'error' };
  }
}

export default { pingBase, pingBackend };
