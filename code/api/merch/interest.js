// POST /api/merch/interest  { productId, sku? }
//   v1 商店「意向登记」：用户点「我想要这个」记一条心愿(user/openid + 商品 + 规格 + 时间)，供运营看转化。
//   🔒 不发生交易、不收地址/联系方式 → 最轻采集；本次提审走「意向登记」、不接微信支付（v2 再上预约金）。
// GET  /api/merch/interest          → 当前用户自己的心愿列表 { items }
// GET  /api/merch/interest?stats=1  → 各商品意向计数 { counts:[{product_id,n}], total }（运营看板，仅聚合数、无个人信息）
import { ensureReady } from '../../lib/init.js';
import { optionalAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    await ensureReady();
    const user = await optionalAuth(req);

    if (req.method === 'POST') {
      const body = await readJson(req);
      const productId = String((body && body.productId) || '').trim();
      if (!productId) return json(res, 400, { error: 'productId required' });
      const sku = String((body && body.sku) || '').slice(0, 200);
      await sql`
        INSERT INTO merch_interest (user_id, openid, product_id, sku)
        VALUES (${user && user.userId ? user.userId : null}::uuid, ${(user && user.openid) || null}, ${productId}, ${sku})
      `;
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET') {
      // 运营看板：各商品意向计数（只返回聚合数，不含个人信息）
      const stats = String((req.query && req.query.stats) || '');
      if (stats === '1' || stats === 'true') {
        const { rows } = await sql`SELECT product_id, count(*)::int AS n FROM merch_interest GROUP BY product_id ORDER BY n DESC`;
        const total = rows.reduce((s, r) => s + (r.n || 0), 0);
        return json(res, 200, { counts: rows, total });
      }
      // 默认：当前用户自己的心愿列表（无登录态优雅降级为空）
      if (!user || !user.userId) return json(res, 200, { items: [] });
      const { rows } = await sql`
        SELECT product_id, sku, created_at FROM merch_interest
        WHERE user_id = ${user.userId}::uuid ORDER BY created_at DESC LIMIT 100
      `;
      return json(res, 200, { items: rows });
    }

    return json(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    return error(res, e);
  }
}
