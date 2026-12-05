// lib/internal-accounts.js —— 「内部号」只有这一份名单（2026-11-17 · 只读统计接口第一期）
//
// 为什么单独一份：以前 /api/admin/funnel 排了管理员号、/api/admin/stats 和 /api/admin/species-stats 一个都没排，
//   同一个「近 7 天」三处口径各不一样，永远对不上。现在四处（insights / funnel / stats / species-stats）都调这里。
//
//   ① 环境变量 ADMIN_OPENIDS 里的微信号 → 库里 user_identities 对应的账号
//
// 三种看法（每个统计接口都收 ?internal=）：
//   exclude（默认）＝排掉内部号 · include＝全部人都算（老接口以前的口径）· only＝只看内部号（insights 才有）
//
// 🔒 这里只读：一句 SELECT（按 openid 找账号），不写库。
// 🔒 名单里的 uuid 只在服务器内存里用来过滤；除了 insights 的 internal-candidates 视图，任何接口都不回 uuid，更不回 openid。

//   （原来放在 lib/admin-funnel.js，2026-11-17 挪到这里；admin-funnel.js 仍按原名转出，老引用不坏。）
export const EXTRA_INTERNAL_USER_IDS = [];

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const INTERNAL_MODES = ['exclude', 'include', 'only'];

const splitEnv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

export function adminOpenidsFromEnv() {
  return splitEnv(process.env.ADMIN_OPENIDS);
}

// INTERNAL_USER_IDS 里写错的（不像 uuid 的）直接丢掉，并报个数——别让一个手滑把整个查询弄挂。
export function envInternalUserIds() {
  const raw = splitEnv(process.env.INTERNAL_USER_IDS);
  const ok = raw.filter((x) => UUID_RE.test(x)).map((x) => x.toLowerCase());
  return { ids: ok, invalid: raw.length - ok.length };
}

// ?internal= 的值 → exclude | include | only。不认识的值抛 400（别悄悄当成 exclude，让人以为看的是另一套数）。
//   allowOnly=false：老接口只给 exclude / include 两套。
export function parseInternalMode(v, { allowOnly = true } = {}) {
  if (v === undefined || v === null || v === '') return 'exclude';
  const s = String(Array.isArray(v) ? v[0] : v).trim().toLowerCase();
  const allowed = allowOnly ? INTERNAL_MODES : ['exclude', 'include'];
  if (!allowed.includes(s)) {
    const err = new Error(`internal 只能是 ${allowed.join(' / ')}（默认 exclude＝排掉内部号）`);
    err.status = 400;
    throw err;
  }
  return s;
}

// q(text, params) → Promise<{ rows }>。adminOpenids 不传就读环境变量。
// 返回 { ids, accounts, sources: { adminOpenids, env, code }, invalidEnv }：
//   ids＝去重后的账号 uuid（小写）；sources 是各来源各贡献了几个（有重叠，所以加起来可能 > accounts）。
export async function internalAccounts(q, { adminOpenids } = {}) {
  const openids = (adminOpenids || adminOpenidsFromEnv()).map((s) => String(s).trim()).filter(Boolean);
  let adminIds = [];
  if (openids.length) {
    const { rows } = await q(
      "SELECT DISTINCT user_id::text AS id FROM user_identities WHERE provider = 'wx-openid' AND provider_uid = ANY($1::text[])",
      [openids],
    );
    adminIds = rows.map((r) => String(r.id).toLowerCase());
  }
  const env = envInternalUserIds();
  const code = EXTRA_INTERNAL_USER_IDS.filter((x) => UUID_RE.test(String(x))).map((x) => String(x).toLowerCase());
  const ids = Array.from(new Set(adminIds.concat(env.ids, code)));
  return {
    ids,
    adminIds,
    accounts: ids.length,
    sources: { adminOpenids: adminIds.length, env: env.ids.length, code: code.length },
    invalidEnv: env.invalid,
  };
}

// 按看法给出「SQL 里拿去过滤的那份名单」：exclude / only 用真名单，include 用空名单。
//   老接口的写法是 `col <> ALL($X::uuid[])`——空名单时恒为真＝谁都不排，所以 include 直接给空数组就行。
export function filterIdsFor(mode, ids) {
  return mode === 'include' ? [] : ids;
}

// 每个返回体都带的那一块：现在按哪种看法、名单里有几个号、各来自哪。
export function internalMeta(mode, acc) {
  return {
    mode,
    accounts: acc.accounts,
    sources: acc.sources,
    ...(acc.invalidEnv ? { invalidEnvEntries: acc.invalidEnv } : {}),
  };
}

export default {
  EXTRA_INTERNAL_USER_IDS, UUID_RE, INTERNAL_MODES,
  adminOpenidsFromEnv, envInternalUserIds, parseInternalMode, internalAccounts, filterIdsFor, internalMeta,
};
