//
// 场景：硬件设备登记已过审（设备类型「NFC 标签」、型号「镜面不锈钢身份牌」，model_id 走环境变量
//   WECHAT_NFC_MODEL_ID）。「NFC 标签调起小程序」能力（一机一码）审批期间先把后台备好：
//   每块牌按 model_id + sn 调微信 generatenfcscheme 换一个专用 scheme，存进小表 nfc_schemes，
//   管理接口按批次列出「牌号 → scheme」给芯片写码环节用。
//
// 接口（2026-11-23 核对微信官方文档「获取NFC的小程序scheme」）：
//   POST https://api.weixin.qq.com/wxa/generatenfcscheme?access_token=ACCESS_TOKEN
//   body: { model_id: string 必填, sn: string 一机一码时必填, jump_wxa?: { path?, query?, env_version? } }
//   🔴 jump_wxa 必须带 path：官方文档「path 为空时会跳转小程序主页」——不带的话人碰牌落到首页，
//      牌的身份（这块牌是谁的）就丢了。我们落 pages/claim/claim（和牌上二维码进门同一页，claim.js 拿
//      token＝牌号解析：没绑走领取流程、绑过当场跳访客页）。query 只允许 ASCII 一小撮字符
//      （!#$&'()*+,/:;=?@-._~% 和字母数字），牌号是 base62 加 -_，encodeURIComponent 后全部在集合内。
//      env_version 写死 release：scheme 要烧进芯片、锁定不可改写，绝不能指到体验版。
//   返回: { errcode, errmsg, openlink }   ← openlink 就是写进芯片的 scheme（不受 30 天有效期限制）
//   关键错误码：9800007 能力未过审；9800008 一机一码 sn 不能为空；9800009 一型一码 sn 需为空；
//              40165 页面路径不对；40212 query 不合法；44990 频率 >100/秒；44993 单天上限 50 万。
//   ⚠️ sn 一块牌一个。我们没有单独的序列号库存，sn 直接用牌号 tag_id 本身（天然唯一、好对账）。
//
// 做法：照 lib/tag-shop.js 的懒建小表模式——不动 lib/init.js / lib/db.js 的 ensureSchema 大 DDL，
//   不碰冷启动建表快路子的表结构指纹（指纹只算 ensureSchema + SCHEMA_BACKFILL_SQL）。表建不出来
//   歇 5 分钟再试。幂等：同一块牌已存过（nfc_schemes.tag_id 主键）直接回已存的，不再调微信。
//
// access_token：复用 lib/wx-cloudcall.js 的 wxApiToken（云调用令牌优先、免 AppSecret；
//   和 lib/nfc-link.js 的 generate_urllink 同一套尝试顺序：先试云托管「开放接口服务」免 token 路，
//   再试带 cloudbase_access_token / access_token 的路）。
// ⚠️ 本仓没有事务：写表一条 CTE，pet_tags 里没有的牌号插不进（结构上挡住错牌号）。
import { sql } from './db.js';
import { wxApiToken } from './wx-cloudcall.js';
import { fetchWithTimeout } from './fetch-timeout.js';

export const TABLE_RETRY_MS = 5 * 60 * 1000;
export const MAX_TAGS_PER_CALL = 500;   // 与 lib/tag-shop.js 同一上限
const WX_API = 'api.weixin.qq.com/wxa/generatenfcscheme';
const TIMEOUT_MS = 5000;                // 2026-09-30 约定：外部调用必设超时

/** 设备型号 model_id（硬件平台登记「镜面不锈钢身份牌」审核通过后发的）。没配 = ''。 */
export function nfcModelId() {
  return (process.env.WECHAT_NFC_MODEL_ID || '').trim();
}

// ── 懒建小表（照 lib/tag-shop.js 的模式）────────────────────────────────
let tableReady = null;
let tableFailAt = 0;
let tableFailErr = null;
// force＝管理接口用：不管歇没歇够，当场再试（人在操作，要马上知道成没成）。
export async function ensureNfcSchemeTable({ force = false } = {}) {
  if (tableReady) return tableReady;
  if (!force && tableFailAt && Date.now() - tableFailAt < TABLE_RETRY_MS) throw tableFailErr;
  tableReady = (async () => {
    await sql.query(`
      CREATE TABLE IF NOT EXISTS nfc_schemes (
        tag_id TEXT PRIMARY KEY,
        sn TEXT NOT NULL,
        scheme TEXT NOT NULL,
        model_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await sql.query('CREATE INDEX IF NOT EXISTS idx_nfc_schemes_model ON nfc_schemes(model_id)');
    tableFailAt = 0; tableFailErr = null;
  })().catch((err) => {
    tableReady = null;
    tableFailAt = Date.now();
    tableFailErr = err;
    console.warn('[nfc-scheme] 建表失败，歇 5 分钟再试：', String((err && err.message) || err).slice(0, 200));
    throw err;
  });
  return tableReady;
}

// ── 查 ─────────────────────────────────────────────────────────────────
export async function getNfcScheme(tagId) {
  const { rows } = await sql`SELECT tag_id, sn, scheme, model_id, created_at FROM nfc_schemes WHERE tag_id = ${tagId} LIMIT 1`;
  return rows[0] || null;
}

// 按批次列「牌号 → scheme」（批次在 pet_tags.batch，nfc_schemes 不存副本——批次真话只在 pet_tags 一处）。
// 只回牌号和 scheme：给芯片写码环节用的接口不回主人 / 宠物任何信息。
export async function listNfcSchemesByBatch(batch) {
  const { rows } = await sql`
    SELECT s.tag_id, s.scheme
    FROM nfc_schemes s JOIN pet_tags t ON t.tag_id = s.tag_id
    WHERE t.batch = ${batch}
    ORDER BY t.created_at ASC, s.tag_id ASC
    LIMIT 2000
  `;
  return rows.map((r) => ({ tagId: r.tag_id, scheme: r.scheme }));
}

// ── 生成（幂等）────────────────────────────────────────────────────────
// 同一块牌重复调用不重复生成：已存直接回（cached:true）；并发下两边都调了微信，INSERT ON CONFLICT
// 挡住第二份，第二边重读第一边存的那条照样回同一个 scheme。
export async function mintNfcScheme(tagId, sn = '', req = null) {
  const id = String(tagId || '').trim();
  if (!id) return { ready: false, code: 'bad_tag_id', error: '牌号不能为空' };

  await ensureNfcSchemeTable({ force: true });
  const existing = await getNfcScheme(id);
  if (existing) {
    return { ready: true, cached: true, tagId: existing.tag_id, sn: existing.sn, scheme: existing.scheme, modelId: existing.model_id };
  }

  // 没配 model_id：明确报错、不碰微信、不写库（调用方拿 code 自己定 HTTP 状态）。
  const modelId = nfcModelId();
  if (!modelId) {
    return {
      ready: false,
      code: 'no_model_id',
      error: '环境变量 WECHAT_NFC_MODEL_ID 没配：先把硬件平台登记的设备型号 model_id（镜面不锈钢身份牌）配到云托管控制台，再生成 NFC scheme。',
    };
  }

  // 只认 pet_tags 里真有的牌（和 lib/tag-shop.js markTags 同一个原则）。先查再调微信，别把微信调用浪费在错牌号上。
  const known = await sql`SELECT 1 AS ok FROM pet_tags WHERE tag_id = ${id} LIMIT 1`;
  if (!known.rows[0]) return { ready: false, code: 'unknown_tag', error: `牌号 ${id.slice(-6)}…（尾 6 位）不在这批牌里：先在 /api/admin/tag-mint 制牌，再给它配 scheme` };

  // 一机一码：一块牌一个 sn。没单独给就用牌号本身（唯一、好对账）；空 sn 微信会回 9800008。
  const useSn = String(sn || '').trim() || id;
  // jump_wxa 带 path＝落领取页（不带＝官方回主页，牌的身份就丢了，见文件头）；query 和牌上二维码同一串。
  const body = JSON.stringify({
    jump_wxa: { path: 'pages/claim/claim', query: `token=${encodeURIComponent(id)}&from=tagqr`, env_version: 'release' },
    model_id: modelId,
    sn: useSn,
  });
  // 与 lib/nfc-link.js 同一套尝试顺序：云托管「开放接口服务」免 token 路优先，再试带令牌的路。
  const attempts = [{ url: `http://${WX_API}`, source: 'open_api_service' }];
  const auth = await wxApiToken(req);
  if (auth) attempts.push({ url: `https://${WX_API}?${auth.param}=${encodeURIComponent(auth.token)}`, source: auth.source });

  let lastError = null;
  for (const attempt of attempts) {
    try {
      const r = await fetchWithTimeout(attempt.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, TIMEOUT_MS);
      const j = await r.json().catch(() => ({}));
      if (j.openlink) {
        const inserted = await saveNfcScheme(id, useSn, j.openlink, modelId);
        if (inserted) return { ready: true, cached: false, tagId: id, sn: useSn, scheme: j.openlink, modelId };
        // 插不进：要么并发下别人刚存了（回他那条，还是幂等），要么牌号确实不存在（前面查过、极少见，如实报）。
        const race = await getNfcScheme(id);
        if (race) return { ready: true, cached: true, tagId: race.tag_id, sn: race.sn, scheme: race.scheme, modelId: race.model_id };
        return { ready: false, code: 'unknown_tag', error: '牌号没存上（pet_tags 里没有这块牌）' };
      }
      lastError = j;
    } catch (e) {
      lastError = { errmsg: String((e && e.message) || e) };
    }
  }
  return {
    ready: false,
    code: 'wx_error',
    errcode: lastError && lastError.errcode,
    error: `微信 generatenfcscheme 没成功：errcode=${lastError && lastError.errcode} errmsg=${(lastError && lastError.errmsg) || '无'}（能力没过审＝9800007；一机一码空 sn＝9800008）`,
  };
}

// 写表：tag_id 必须在 pet_tags 里（SELECT 挡错牌号）；已存过的不覆盖（幂等的最后一道闸）。
async function saveNfcScheme(tagId, sn, scheme, modelId) {
  const { rows } = await sql`
    INSERT INTO nfc_schemes (tag_id, sn, scheme, model_id)
    SELECT p.tag_id, ${sn}::text, ${scheme}::text, ${modelId}::text
    FROM pet_tags p WHERE p.tag_id = ${tagId}
    ON CONFLICT (tag_id) DO NOTHING
    RETURNING tag_id
  `;
  return rows.length > 0;
}

// ── 批量给一批牌配 scheme（管理接口的 mint 用）──────────────────────────
// 按 batch（pet_tags.batch 整批）或 tagIds[]（逐张，parseTagInput 认牌号 / 牌上的链接）。
// 返回 { minted, cached, failed: [{tagId, code, errcode, error}], missing }——failed 里每块牌都带得能看懂的原因。
export async function mintNfcSchemes({ batch = '', tagIds = [], req = null } = {}) {
  const ids = tagIds.length ? [...new Set(tagIds)] : null;
  const b = ids ? null : batch;
  const { rows } = await sql`
    SELECT tag_id FROM pet_tags
    WHERE (${ids}::text[] IS NOT NULL AND tag_id = ANY(${ids}::text[]))
       OR (${b}::text IS NOT NULL AND batch = ${b}::text)
    ORDER BY created_at ASC, tag_id ASC
    LIMIT ${MAX_TAGS_PER_CALL}
  `;
  const targets = rows.map((r) => r.tag_id);
  const missing = ids ? Math.max(0, ids.length - targets.length) : 0;

  let minted = 0, cached = 0;
  const failed = [];
  for (const tagId of targets) {
    const r = await mintNfcScheme(tagId, '', req);
    if (r.ready) { r.cached ? cached += 1 : minted += 1; }
    else failed.push({ tagId, code: r.code, errcode: r.errcode, error: r.error });
  }
  return { minted, cached, failed, missing };
}
