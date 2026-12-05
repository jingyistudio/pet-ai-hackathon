// api/cron/expire-deposits.js — 定时任务：把「付了预约金却迟迟没接洽」的单子全额退回并关单。
//   路由 /api/cron/expire-deposits，由云托管【定时触发器】按天 GET（URL 带 ?key=<CRON_KEY>）。
//   2026-09-14 起每次还会顺手把「退款中」的单问一遍微信、把状态改对（不动钱，见 handler 里那段）。
//
// 【为什么必须有这个】微信盯「付了款多久发货」。预约金单的货是在客服收完尾款之后才寄的，如果用户
//   付完预约金就没影了，这单会永远挂在「已付款待发货」——这类单攒多了会被判长期不发货，**限制小程序
//   的收款能力**。所以超期未接洽的单必须主动退钱关单，让微信侧看到闭环。
//
// 【安全默认：只报告、不动钱】DEPOSIT_AUTO_REFUND !== 'true' 时本任务只列出"该退的单"，一分钱都不退。
//     ① 云托管环境变量 DEPOSIT_AUTO_REFUND=true
//     ② 想改天数：DEPOSIT_EXPIRE_DAYS（默认 7）
//
// 【只碰这一种单】status='paid' + 快照 payType='deposit' + 没有任何发货信息 + 没开过尾款单 + 没在申请取消 + paid_at 超期。
//   已发货/已退款/退款中/已取消 一律不碰；单次处理条数有上限，防意外风暴。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { getOrderById, hasPaymentAttempt, markOrderCanceled } from '../../lib/orders.js';
import { initiateRefund, syncStuckRefunds, closePendingWechatPayment, syncStuckPayments } from '../../lib/payments.js';
import { ensureBalanceShipped } from '../../lib/order-handlers.js';
import { json, error } from '../../lib/http.js';

const MAX_PER_RUN = 20; // 单次最多处理多少单（护栏；剩下的下次接着处理）
const STALE_PENDING_HOURS = 24;

// 待付款超过 24 小时：列名单；PENDING_AUTO_CANCEL=true 且不是 ?dry=1 时，问过微信再关单（见 handler 里那段说明）。
export async function expireStalePending(forceDry) {
  const armed = String(process.env.PENDING_AUTO_CANCEL || '').toLowerCase() === 'true' && !forceDry;
  const { rows } = await sql`
    SELECT id, order_no, amount_total_cents, created_at, product_snapshot->>'name' AS product_name
      FROM orders
     WHERE status = 'pending_pay'
       AND created_at < now() - (${STALE_PENDING_HOURS}::int * INTERVAL '1 hour')
     ORDER BY created_at ASC
     LIMIT ${MAX_PER_RUN}
  `;
  const due = rows.map((r) => ({ orderId: r.id, orderNo: r.order_no, product: r.product_name || '', amountCents: r.amount_total_cents, createdAt: r.created_at }));
  const out = { mode: armed ? 'armed' : 'dry-run', hours: STALE_PENDING_HOURS, due, canceled: [], paid: [], failed: [] };
  if (!armed) return out;
  for (const d of due) {
    try {
      const order = await getOrderById(d.orderId);
      if (!order || order.status !== 'pending_pay') continue;
      if (await hasPaymentAttempt(d.orderId)) {
        const { paidOrder } = await closePendingWechatPayment(order);
        if (paidOrder) { out.paid.push(d); continue; } // 其实付过了：已按已付记上，不取消
      }
      await markOrderCanceled(d.orderId);
      out.canceled.push(d);
    } catch (e) {
      out.failed.push({ ...d, reason: (e && e.message) || 'cancel failed' });
    }
  }
  return out;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  // 门禁：CRON_KEY 必须配置且匹配（没配 = 拒绝，绝不裸奔）。与 api/cron/send-reminders.js 同款。
  const KEY = (process.env.CRON_KEY || '').trim();
  const got = String((req.query && (req.query.key || req.query.k)) || '').trim();
  if (!KEY || got !== KEY) return json(res, 403, { error: 'forbidden' }, req);

  const days = Math.max(1, parseInt(process.env.DEPOSIT_EXPIRE_DAYS || '7', 10) || 7);
  const armed = String(process.env.DEPOSIT_AUTO_REFUND || '').toLowerCase() === 'true';
  const forceDry = String((req.query && req.query.dry) || '') === '1';
  const dryRun = !armed || forceDry;

  try {
    await ensureReady();

    //   这单就永远停在「退款中」（8/19 三笔预约金就是这样）。这一步**不动钱**，只读微信的结果把状态改对，
    //   所以只报告模式下也照跑。出错不影响下面的超期名单。
    let synced = { checked: 0, fixed: 0, errors: 0 };
    try { synced = await syncStuckRefunds(); } catch (e) { console.warn('[expire-deposits] 退款核对没跑通：', e && e.message); }
    let paySync = { checked: 0, fixed: 0, errors: 0 };
    try { paySync = await syncStuckPayments({ onBalancePaid: (o) => ensureBalanceShipped(o, req) }); } catch (e) { console.warn('[expire-deposits] 付款核对没跑通：', e && e.message); }

    // 超期未接洽的预约金单：已付款、是预约金单、没录过任何发货信息、付款时间超过 N 天。
    // shipping_info 为空对象或没有 trackingNo ＝ 还没发过货。
    //   ① 已经开过尾款单（balance 不为空）＝客服已接洽、款式已确认，只是还在做 / 等用户付尾款——原来照样会被当成
    //      「没接洽」自动退掉，而且只退预约金那一笔（尾款是另一笔微信交易），用户付了尾款却拿到一张「已退款」。
    const { rows } = await sql`
      SELECT id, order_no, amount_total_cents, paid_at,
             product_snapshot->>'name' AS product_name
        FROM orders
       WHERE status = 'paid'
         AND product_snapshot->>'payType' = 'deposit'
         AND paid_at IS NOT NULL
         AND paid_at < now() - ((${days})::int * INTERVAL '1 day')
         AND COALESCE(shipping_info->>'trackingNo', '') = ''
         AND COALESCE(balance->>'status', '') = ''
         AND COALESCE(aftersale->>'status', '') <> 'pending'
       ORDER BY paid_at ASC
       LIMIT ${MAX_PER_RUN}
    `;

    const due = rows.map((r) => ({
      orderId: r.id,
      orderNo: r.order_no,
      product: r.product_name || '',
      amountCents: r.amount_total_cents,
      paidAt: r.paid_at,
    }));

    // 🧾 待付款超过 24 小时的单（2026-10-13 · 排 bug 6-1）：待付款单从不过期，停售的老单至今还能付。
    //   同一套安全默认：PENDING_AUTO_CANCEL !== 'true'（或 ?dry=1）只列名单；开了才动——
    //   先问微信付没付（closePendingWechatPayment：付了就按已付记上、不取消；没付就把微信那边的付款单关掉），再关单。
    //   和用户自己点「取消」走的是同一套（lib/order-handlers.js handleOrderCancel）。
    let stale = { mode: 'dry-run', due: [], canceled: [], paid: [], failed: [] };
    try { stale = await expireStalePending(forceDry); } catch (e) { console.warn('[expire-deposits] 待付款清理没跑通：', e && e.message); }

    if (dryRun) {
      console.warn('[expire-deposits] 只报告模式（DEPOSIT_AUTO_REFUND 未开或 ?dry=1）：该退', due.length, '单');
      return json(res, 200, { ok: true, mode: 'dry-run', days, due, synced, paySync, stale }, req);
    }

    const refunded = [];
    const failed = [];
    for (const d of due) {
      try {
        const order = await getOrderById(d.orderId);
        if (!order) { failed.push({ ...d, reason: 'order not found' }); continue; }
        await initiateRefund(order, `预约金超过 ${days} 天未确认款式，自动全额退回`);
        refunded.push(d);
        console.warn('[expire-deposits] ✅ 已发起退款', d.orderNo, d.amountCents);
      } catch (e) {
        // 单笔失败不影响其它单；微信明确拒绝时订单回到原状态，下次再试（同一 out_refund_no 对微信幂等）。
        failed.push({ ...d, reason: (e && e.message) || 'refund failed' });
        console.warn('[expire-deposits] ❌ 退款失败', d.orderNo, e && e.message);
      }
    }
    return json(res, 200, { ok: true, mode: 'armed', days, refunded, failed, synced, paySync, stale }, req);
  } catch (e) {
    return error(res, e);
  }
}
