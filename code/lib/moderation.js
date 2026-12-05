//   时序：发布即公开展示 → 微信异步检测在后台跑 → 回调若判定违规(fail/risky)才事后隐藏。
//   · moderatePublicImage：把一张将公开的图记进 media_assets(status='pending'，仅作"还没等到回调"的
//     记账标记，不影响展示) + 触发 mediaCheckAsync + 存 trace_id。
//   · fireImageModeration：对已入库的 media_assets 行触发检测并回填 sec_trace_id（best-effort）。
//   · isPublicImageApproved：公开展示前的放行判断——只有明确命中 fail/risky 才隐藏，其余一律展示。
//   回调路由 api/wechat/sec-callback.js 据 sec_trace_id 把 moderation_status 落库。
import { sql } from './db.js';
import { mediaCheckAsync } from './wechat-sec.js';

/**
 * 对一条已存在的 media_assets 行触发微信图片异步检测，并回填 sec_trace_id 供回调据以落库。
 * best-effort：任何失败都吞掉——该图已经在展示了（先放后审），只是这次没能成功排上检测队列；
 *   'pending' 只是"还没等到回调"的记账状态，不影响是否展示。不阻塞发布响应。
 */
export async function fireImageModeration(assetId, blobUrl, openid, req) {
  if (!assetId || !blobUrl) return;
  try {
    const r = await mediaCheckAsync(blobUrl, { openid, mediaType: 2, req });
    if (r && r.ok && r.traceId) {
      await sql`UPDATE media_assets SET sec_trace_id = ${r.traceId} WHERE id = ${assetId}`;
    }
    // 触发失败(无 traceId) → 行保持 'pending'，管理后台知道这条还没真正过一遍检测，但公开展示不受影响。
  } catch (e) {
    console.warn('[moderation] fireImageModeration 失败(记账保持待审，图仍正常展示):', e && e.message);
  }
}

/**
 * 登记一张「将公开展示」的图片送审：插入 media_assets('pending'，仅记账用) + 触发异步检测 + 存 trace_id。
 * 给那些直接把 URL 写进 pets.image_url、本身不写 media_assets 的入口用（api/pets 创建/重新生成形象）。
 * 图已经在展示了（先放后审）；INSERT 只是为了让检测/回调/管理后台有行可挂，不构成"隐藏"。
 */
export async function moderatePublicImage({ petId, ownerId, blobUrl, assetType = 'generated_image', openid, req }) {
  if (!petId || !blobUrl) return;
  try {
    const { rows } = await sql`
      INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
      VALUES (${petId}, ${ownerId || null}::uuid, ${assetType}, ${blobUrl}, true, 'pending')
      RETURNING id
    `;
    // 触发检测不 await（容器内后台跑，不拖慢发布响应）。
    fireImageModeration(rows[0] && rows[0].id, blobUrl, openid, req);
  } catch (e) {
    console.warn('[moderation] moderatePublicImage 失败(不阻塞发布，图仍正常展示):', e && e.message);
  }
}

/**
 * 「上传即检」入口（2026-08-04 提审整改 · 微信审核 3.2「图片上传未在任意发布场景生效」）。
 *
 * 与 fireImageModeration 的区别 = **等触发结果、把 trace_id 写回同一行、并把行 id 交给前端**：
 *   fire-and-forget 版拿不到 traceId，前端就无从得知这张图检没检、结没结果，也就做不到微信要求的
 *   「当场提示用户所发布内容含违规信息」。这里 await 一次触发（一个 HTTP 往返，~200ms），
 *   前端凭返回的 checkId 轮询 GET /api/media/check 拿判定。
 *
 * moderation_status 三种起点：
 *   · 'pending' = 触发成功、等微信回调（前端要等）；
 *   · 'skip'    = 未配令牌 / 触发失败 → 这张图不会有回调来，前端别干等，直接放行
 *                 （不用 'fail'：'fail' 会被 isPublicImageApproved 判成隐藏，图就传上去却看不见了）。
 *
 * @param {string} p.blobUrl  落库/展示用的地址（公开图=公网 url；私域图=COS key）
 * @param {string} p.checkUrl 给微信抓取的【公网可达】地址（私域图传后端代理短时 URL）；缺省用 blobUrl
 * @returns {{ checkId:string, status:string }}
 */
export async function registerAndCheck({ petId, ownerId, assetType, blobUrl, checkUrl, isPublic = false, openid, req }) {
  const { rows } = await sql`
    INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
    VALUES (${petId || null}, ${ownerId || null}::uuid, ${assetType}, ${blobUrl}, ${!!isPublic}, 'pending')
    RETURNING id
  `;
  const checkId = rows[0] && rows[0].id;
  let status = 'pending';
  let reason = '';
  try {
    // 🔑 req 一定要传下去：云调用令牌是【随这次请求】注入 header 的，不传就只剩容器令牌文件一条路，
    //   文件不在就静默跳过检测（2026-08-04 实测线上正是这个状态，见 wechat-sec.js 抬头）。
    const r = await mediaCheckAsync(checkUrl || blobUrl, { openid, mediaType: 2, req });
    if (r && r.ok && r.traceId) {
      await sql`UPDATE media_assets SET sec_trace_id = ${r.traceId} WHERE id = ${checkId}`;
    } else {
      status = 'skip';
      reason = (r && r.reason) || 'unknown';
      console.warn('[moderation] 图片检测未能触发，本张按放行处理:', reason);
    }
  } catch (e) {
    status = 'skip';
    reason = 'exception';
    console.warn('[moderation] 图片检测触发异常，本张按放行处理:', e && e.message);
  }
  if (status === 'skip') {
    await sql`UPDATE media_assets SET moderation_status = 'skip' WHERE id = ${checkId}`;
  }
  return { checkId, status, reason };
}

/** 查一行的审核态（前端轮询用）。只返回状态字符串，查不到 → 'skip'（别让前端干等一行不存在的记录）。 */
export async function getModerationStatus(checkId, ownerId) {
  if (!checkId) return 'skip';
  try {
    const { rows } = await sql`
      SELECT moderation_status FROM media_assets
      WHERE id = ${checkId}::uuid AND (${ownerId || null}::uuid IS NULL OR owner_id = ${ownerId || null}::uuid)
      LIMIT 1
    `;
    if (!rows.length) return 'skip';
    return rows[0].moderation_status || 'pending';
  } catch (e) {
    console.warn('[moderation] getModerationStatus 异常:', e && e.message);
    return 'skip';
  }
}

/**
 * 检测有结论后，清掉「只为送审而存的原图」（asset_type='source_photo'）。
 * 建名片的正面照本来根本不落库，是这次整改为了让微信能抓到才临时存一份 —— 判定一出就删掉，
 * 不平白多留一份用户原图。**命中违规的不删**：《社区公约》第五条承诺处置记录留存不少于 6 个月。
 */
export async function cleanupSourcePhoto(checkId, ownerId) {
  if (!checkId) return;
  try {
    const { rows } = await sql`
      SELECT blob_url, moderation_status FROM media_assets
      WHERE id = ${checkId}::uuid AND owner_id = ${ownerId || null}::uuid AND asset_type = 'source_photo'
      LIMIT 1
    `;
    const row = rows[0];
    if (!row || !row.blob_url) return;
    if (row.moderation_status !== 'pass' && row.moderation_status !== 'skip') return; // 违规/待定的留着
    const { del } = await import('./storage/provider.js');
    await del(row.blob_url);
    await sql`UPDATE media_assets SET blob_url = '' WHERE id = ${checkId}::uuid`;
  } catch (e) {
    console.warn('[moderation] 送审原图清理失败(无害，仅多留一份私有对象):', e && e.message);
  }
}

/** 删掉一条登记行（违规图当场拒收后清账，别在管理后台留一行没主的记录）。 */
export async function dropModerationRow(checkId) {
  if (!checkId) return;
  try { await sql`DELETE FROM media_assets WHERE id = ${checkId}::uuid`; } catch (e) { /* 清账失败无害 */ }
}

/**
 * 公开展示放行判断。返回 true=可公开展示该图，false=隐藏(应回退默认头像)。
 *   fail-closed）：不想让用户体验成"发了却看不到、要等十几分钟"——大平台（小红书/抖音）也是这个做法，
 *   先展示、后台审核，真命中违规才收回，不是完全不审，只是不卡显示。
 * 规则（现在所有图片类型统一）：
 *   · 无自定义图(空) → true（展示默认头像，默认头像本就已批准）。
 *   · 该图在 media_assets 无跟踪行 → true（官方/内置/历史图，视为已批准）。
 *   · 有跟踪行：moderation_status 明确命中 'fail'(检测失败/系统异常) 或 'risky'(微信判违规) → false(事后隐藏)；
 *     其余状态（NULL/pending/pass）一律 true——发出去就能看到，不用等审核结果。
 *   · 查询异常 → false（fail-closed，宁可暂不展示——这一条不受本次调整影响，异常仍按最保守处理）。
 * @param {string} petId
 * @param {string} rawImageUrl 宠物 image_url 的【原始值】(未经 resolveStoredMediaUrl)，与 media_assets.blob_url 同形。
 */
export async function isPublicImageApproved(petId, rawImageUrl) {
  if (!rawImageUrl) return true;
  try {
    const { rows } = await sql`
      SELECT moderation_status FROM media_assets
      WHERE pet_id = ${petId} AND blob_url = ${rawImageUrl}
      ORDER BY created_at DESC LIMIT 1
    `;
    if (!rows.length) return true; // 未跟踪(官方/内置/历史) → 已批准
    const st = rows[0].moderation_status;
    // 'review' 一并隐藏（2026-08-06 提审前体检）：那是微信明确回「建议人工复核」的图——
    //   此前与 pending 混在"先放行"里，等于平台把微信点名要人看的图直接公开且无人过问。
    //   pending(还没等到回调)维持先放后审不动。
    return st !== 'fail' && st !== 'risky' && st !== 'review';
  } catch (e) {
    console.warn('[moderation] isPublicImageApproved 异常 → fail-closed 隐藏:', e && e.message);
    return false;
  }
}

export default {
  fireImageModeration, moderatePublicImage, isPublicImageApproved,
  registerAndCheck, getModerationStatus, dropModerationRow, cleanupSourcePhoto,
};
