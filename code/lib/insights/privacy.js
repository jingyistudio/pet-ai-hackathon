// lib/insights/privacy.js —— 只读统计接口的两道隐私闸（2026-11-17）
//
// ① 匿名代号：people 视图里每个人只给一个稳定代号 U-XXXXXX，不给账号编号。
//    代号 = HMAC-SHA256(派生密钥, user_id) 取 base32 前 6 位。派生密钥由现有的服务器密钥（环境变量 JWT_SECRET，
//    取值统一走 lib/app-secrets.js）再 HMAC 一次「用途标签」得到——同一把密钥在不同用途里不会算出同一串。
//    · 同一个人每次查都是同一个代号，能一周一周跟着看；没有反查表，接口里也没有「代号 → 人」的入口。
//    · 严格说这是「去标识化」不是「匿名化」：服务器有密钥就能对上，所以密钥只在服务器、不进日志、不出接口。
//    · 密钥换了，代号全变（notes 里写一句）。生产上没配密钥 → people 视图回 503，绝不退回用账号编号。
// ② 输出闸：任何视图的结果出接口前整个扫一遍，扫到账号编号 / openid / 手机号 / 宠物编号 / 网址（照片地址）
//    或者不该出现的字段名，整次不给（500 + 记日志），而不是「删掉那一格继续给」。
import { createHmac } from 'node:crypto';
import { sessionSecret } from '../app-secrets.js';

const PURPOSE = 'moodmold/insights/people-code/v1';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

// 返回一个 (uid) => 'U-XXXXXX' 的函数；没配密钥（生产）返回 null，由调用方回 503。
//   ⚠️ 密钥的值只在这个闭包里用，不打印、不返回。
export function codeMaker() {
  const base = sessionSecret({ soft: true });
  if (!base) return null;
  const key = createHmac('sha256', base).update(PURPOSE).digest();
  return (uid) => 'U-' + base32(createHmac('sha256', key).update(String(uid).toLowerCase()).digest()).slice(0, 6);
}

// ── 输出闸 ──────────────────────────────────────────────────────────
const VALUE_RULES = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, '账号编号(uuid)'],
  [/(?<![A-Za-z0-9_-])o[A-Za-z0-9_-]{27}(?![A-Za-z0-9_-])/, 'openid'],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/, '手机号'],
  // 宠物编号＝pet_ + 10 位 nanoid（大小写字母、数字、_ -）。事件名 pet_interact / pet_voice_ask 全小写，不算。
  [/\bpet_(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{8,}/, '宠物编号'],
  [/(?:https?|cloud|wxfile):\/\//i, '网址(照片地址)'],
];
// 字段名黑名单：这些名字出现在结果里，多半是哪个视图把整行带出来了。
const KEY_DENY = new Set(['openid', 'unionid', 'phone', 'mobile', 'tel', 'contact', 'nickname', 'nick_name', 'display_name',
  'displayname', 'avatar', 'avatar_url', 'avatarurl', 'address', 'image_url', 'imageurl', 'photo', 'photos', 'pet_name',
  'petname', 'petid', 'pet_id', 'userid', 'user_id', 'ownerid', 'owner_id', 'uid', 'email', 'text', 'images', 'idle_webp', 'idle_gif']);

// allowUuidKey：internal-candidates 视图特意在 id 字段回账号编号（要拿去加名单），只放这一个字段名。
export function scanOutput(obj, { allowUuidKey = null } = {}) {
  const hits = [];
  const walk = (v, path, key) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, path + '[' + i + ']', key)); return; }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (KEY_DENY.has(k.toLowerCase())) hits.push(path + '.' + k + '（字段名）');
        walk(x, path + '.' + k, k);
      }
      return;
    }
    const s = String(v);
    for (const [re, what] of VALUE_RULES) {
      if (!re.test(s)) continue;
      if (what === '账号编号(uuid)' && allowUuidKey && key === allowUuidKey && /^[0-9a-f-]{36}$/i.test(s)) continue;
      hits.push(path + '（' + what + '）');
    }
  };
  walk(obj, '$', null);
  return hits;
}

// 扫到就抛 500（错误信息里只有路径和种类，不带扫到的那个值）。
export function assertCleanOutput(obj, opts) {
  const hits = scanOutput(obj, opts);
  if (hits.length) {
    console.error('[insights] 输出闸拦下：', hits.slice(0, 10).join('；'));
    const e = new Error('统计结果里混进了不该给的字段，这次不给（已记日志）');
    e.status = 500;
    e.gateHits = hits.length;
    throw e;
  }
  return obj;
}

export default { codeMaker, scanOutput, assertCleanOutput };
