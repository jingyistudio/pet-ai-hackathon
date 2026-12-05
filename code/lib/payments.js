import {
  createWechatH5Payment,
  createWechatJsapiPayment,
  queryWechatOrder,
  isWechatPayConfigured,
  verifyWechatNotify,
  refundWechatOrder,
  queryWechatRefund,
  closeWechatOrder,
  decodeWechatNotify,
} from './wxpay-h5.js';
import { getWxOpenid } from './auth.js';
import {
  createAlipayWapPayment,
  isAlipayConfigured,
  verifyAlipayNotify,
} from './alipay-wap.js';
import {
  markOrderPaid,
  insertPendingPayment,
  markOrderRefunding,
  markBalancePaid,
  updateBalanceIf,
  getOrderById,
  applyRefundLegResults,
  legsOfRefund,
  listRefundingOrders,
  lastPaymentAttemptAt,
  listPayPendingToSync,
} from './orders.js';
import { noteRefundSync, notePaySync } from './pay-stats.js';
// 支付按市场分流：【中国】微信(JSAPI/WAP)/支付宝 ｜【海外】Stripe(伙伴实现, stub)
import { createStripeCheckout, isStripeConfigured } from './payments-stripe.js';
import { providerFor } from './market.js';

export function isPaymentDevMode() {
  if (process.env.PAYMENT_DEV_MODE === 'true') return true;   // 显式开（仅开发/演示）
  if (process.env.PAYMENT_DEV_MODE === 'false') return false; // 显式关（生产务必设这个）
  // 未显式设置：生产环境一律关闭——杜绝"漏配商户号→confirm-dev 可零元确认"。
  // 仅非生产（开发/体验）才按"支付未配置即 dev"放行模拟支付。
  const isProd = process.env.NODE_ENV === 'production'
    || process.env.VERCEL_ENV === 'production'
    || !!process.env.TENCENTCLOUD_RUNENV
    || !!process.env.WX_CLOUD_ENV;
  if (isProd) return false;
  return !isWechatPayConfigured() && !isAlipayConfigured() && !isStripeConfigured();
}

export async function initiatePayment(order, channel, req) {
  // 缺省支付通道按市场解析（china→wechat / overseas→stripe）；显式传入的 channel 优先
  if (!channel) channel = providerFor('payment');
  if (!['wechat', 'alipay', 'stripe'].includes(channel)) {
    const err = new Error('Invalid payment channel');
    err.status = 400;
    throw err;
  }

  await insertPendingPayment(order.id, channel, order.amountTotalCents);

  if (channel === 'wechat' && isWechatPayConfigured()) {
    // 小程序（云托管注入 x-wx-openid）→ JSAPI；无 openid（H5/网页）→ 兼容旧 H5 跳转
    const openid = getWxOpenid(req);
    if (openid) {
      const result = await createWechatJsapiPayment(order, openid, req);
      return { mode: 'jsapi', channel: 'wechat', ...result };
    }
    const result = await createWechatH5Payment(order, req);
    return { mode: 'redirect', channel: 'wechat', ...result };
  }

  if (channel === 'alipay' && isAlipayConfigured()) {
    const result = await createAlipayWapPayment(order, req);
    return { mode: 'redirect', channel: 'alipay', ...result };
  }

  if (channel === 'stripe') {
    // 【仅海外】未实现则抛 501（不落到 dev 兜底，避免海外路径被误判为已配置）
    const result = await createStripeCheckout(order, req);
    return { mode: 'redirect', channel: 'stripe', ...result };
  }

  return {
    mode: 'dev',
    channel,
    orderId: order.id,
    orderNo: order.orderNo,
    amountCents: order.amountTotalCents,
    message: 'Payment providers not configured — use dev confirm',
  };
}

// ── 尾款支付（2026-08-19 预约金模式）──────────────────────────────────────
// 同一张订单的第二笔钱。微信 out_trade_no 必须唯一 → 尾款用 `<订单号>B`。
// 之所以只加一个字母而不是另起单号：出问题时人眼一看就知道这笔属于哪张单（客服对账、微信后台查都靠它）。
// 🔴 后缀必须是 `-B` 而不是 `B`：订单号 = MM + 8位日期 + 6位随机 base36 **大写**（见 generateOrderNo），
//    随机段里本来就可能出现字母 B —— 用裸 B 当后缀，大约每 36 张单就有 1 张的单号天然以 B 结尾，
//    会被回调误判成「某单的尾款」→ 找不到对应订单 → 这笔预约金回调被丢掉，**用户付了钱订单还挂在未支付**。
//    横杠不在 generateOrderNo 的字符集里，结构上不可能撞；微信 out_trade_no 允许横杠、长度也够（18 < 32）。
const BALANCE_SUFFIX = '-B';
// 第一张尾款付款单的商户单号（也是 09-19 之前所有尾款用的那一个）。
export function balanceOutTradeNo(order) {
  return `${order.orderNo}${BALANCE_SUFFIX}`;
}
// 反解：从商户单号认出「这是某张单的尾款」。回调与查单都靠它分流。
// 2026-09-19（shop-5）：改价后会换成 `-B2`、`-B3`…（见 nextBalanceOutTradeNo），一并认；
//   订单号字符集里没有横杠，结构上仍然不会撞（见上面那段）。
export function parseBalanceOutTradeNo(outTradeNo) {
  const m = /^(.+)-B(\d*)$/.exec(String(outTradeNo || ''));
  return m ? m[1] : null;
}
// 这笔尾款现在用哪个商户单号下单 / 查单。老单（09-19 之前开的）没记 → 就是 `-B`。
export function currentBalanceOutTradeNo(order) {
  const bal = (order && order.balance) || {};
  return bal.outTradeNo || balanceOutTradeNo(order);
}
// 换下一个商户单号：`-B` → `-B2` → `-B3`…
export function nextBalanceOutTradeNo(order, cur) {
  const m = /-B(\d*)$/.exec(String(cur || currentBalanceOutTradeNo(order)));
  const n = m && m[1] ? parseInt(m[1], 10) : 1;
  return `${order.orderNo}${BALANCE_SUFFIX}${n + 1}`;
}

// 尾款只在「已付预约金 / 已发货 / 已收货」的单上能付（2026-09-19 · shop-1）。
const BALANCE_PAYABLE = ['paid', 'shipped', 'delivered'];
function conflict(msg, extra) {
  const err = new Error(msg);
  err.status = 409;
  if (extra) Object.assign(err, extra);
  return err;
}

// 把这笔尾款在微信那边「可能还开着的旧付款单」收掉，给一个能用的商户单号（2026-09-19 · shop-5）。
// 为什么：同一个商户单号，微信只认第一次下单时的金额；客服改过价、或这张单在微信那边被关掉过（退款时关的），
//   再拿它下单一定被拒——原来直接抛 502，用户每次都只看到「支付未完成」，永远付不进去，客服也看不到原因。
//   更糟的是改价时用户的付款弹窗还开着：按旧价付成功，回调金额对不上被丢掉，钱到了库里没记。
// 返回：{ paidOrder } 旧单其实已经付了（已照实记账，调用方别再让人付 / 别再改价）
//      { outTradeNo, retired? } 可以用的商户单号；retired＝被收掉的旧单（记进 balance.retired 留底）
// 关不掉 / 问不通微信 → 抛 409：宁可这次付不了、改不了，也不留一张还能付的旧单（那样会重复收钱）。
export async function retireBalancePrepay(order) {
  const old = currentBalanceOutTradeNo(order);
  const recordPaid = async (d) => {
    if (d.mchid && d.mchid !== process.env.WECHAT_MCH_ID) throw conflict('这笔尾款的付款单对不上，联系技术同学看一下');
    return markBalancePaid(order.id, { tradeNo: d.transaction_id, amountCents: d.amount?.total, outTradeNo: old });
  };
  let data;
  try {
    data = await queryWechatOrder(old);
  } catch (e) {
    // 微信那边根本没有这张单（从没点过付款）→ 旧单号照用，不用换。
    if (e && (e.code === 'ORDER_NOT_EXIST' || e.httpStatus === 404)) return { outTradeNo: old };
    throw conflict('暂时没问到微信，稍等一下再试');
  }
  const st = String((data && data.trade_state) || '');
  if (st === 'SUCCESS') return { paidOrder: await recordPaid(data) };
  if (st !== 'CLOSED' && st !== 'REVOKED' && st !== 'REFUND') {
    // 还开着（NOTPAY / USERPAYING / PAYERROR）→ 先关掉；关的那一刻刚好付成了 → 照实记账。
    const closed = await closeWechatOrder(old);
    if (!closed.ok && closed.code === 'ORDERPAID') {
      const again = await queryWechatOrder(old).catch(() => null);
      if (again && again.trade_state === 'SUCCESS') return { paidOrder: await recordPaid(again) };
      throw conflict('用户刚刚付了这笔尾款，稍等一下刷新看看');
    }
    if (!closed.ok && closed.code !== 'ORDERCLOSED') throw conflict('微信那边的旧付款单还没关掉，稍等一下再试');
  }
  return {
    outTradeNo: nextBalanceOutTradeNo(order, old),
    retired: { outTradeNo: old, cents: (data && data.amount && data.amount.total) != null ? data.amount.total : null, state: st, at: new Date().toISOString() },
  };
}

export async function initiateBalancePayment(order, req) {
  const bal = order.balance || {};
  // 🔴 2026-09-19（shop-1）：订单已经在退 / 退完了，尾款就不能再付。原来只看尾款自己的状态，
  //   已退款的单上「去付尾款」还能真付进去，那笔钱系统里退不掉。已发布的 1.2.2 前端改不了按钮，只能在这里挡。
  if (BALANCE_PAYABLE.indexOf(order.status) < 0) throw conflict('这一单已经取消了，不用再付尾款');
  if (bal.status !== 'pending') {
    const err = new Error('这一单没有待支付的尾款');
    err.status = 409;
    throw err;
  }
  if (!isWechatPayConfigured()) {
    const err = new Error('WeChat Pay not configured');
    err.status = 503;
    throw err;
  }
  const openid = getWxOpenid(req);
  if (!openid) {
    const err = new Error('尾款只支持在小程序内支付');
    err.status = 400;
    throw err;
  }
  const name = (order.productSnapshot && order.productSnapshot.name) || 'Moodmold';
  const pay = (outTradeNo) => createWechatJsapiPayment(order, openid, req, {
    outTradeNo,
    amountCents: bal.cents,          // 🔒 金额取自订单里客服定好的数，绝不接受前端传值
    description: `${name} 尾款`,      // 账单上要写明是尾款，否则用户看到第二笔扣款会以为重复收费
  });
  // 先记下「用这个单号下过单」（shop-5）：之后客服改价，才知道微信那边可能有一张旧价的付款单要先收掉。
  //   条件更新顺带挡住并发：页面上看到的尾款和库里的已经不一样（刚改过价 / 刚付掉）→ 让用户刷新，不按旧数下单。
  let no = currentBalanceOutTradeNo(order);
  let noted = await updateBalanceIf(order.id, bal, Object.assign({}, bal, { outTradeNo: no, prepayAt: new Date().toISOString() }));
  if (!noted) {
    // 没写上：可能只是同一时刻另一个请求刚记过 prepayAt（金额、单号都没变）→ 照常下单；真变了才让用户刷新。
    const again = await getOrderById(order.id);
    const b2 = (again && again.balance) || {};
    if (!again || BALANCE_PAYABLE.indexOf(again.status) < 0 || b2.status !== 'pending'
      || Math.round(Number(b2.cents)) !== Math.round(Number(bal.cents)) || currentBalanceOutTradeNo(again) !== no || !b2.prepayAt) {
      throw conflict('这笔尾款刚刚有了变化，刷新一下再付');
    }
    noted = again;
  }
  try {
    return { mode: 'jsapi', channel: 'wechat', ...(await pay(no)) };
  } catch (e) {
    // 被拒多半是这个单号在微信那边已经「用过了」（按别的金额下过单 / 被关掉过）→ 收掉旧单、换新单号再下一次，只重试一次。
    let r = null;
    try { r = await retireBalancePrepay(noted); } catch (x) { throw e; }
    if (r.paidOrder) throw conflict('这笔尾款已经付过了', { order: r.paidOrder });
    if (!r.outTradeNo || r.outTradeNo === no) throw e;
    const cur = noted.balance || {};
    const retiredList = (Array.isArray(cur.retired) ? cur.retired : []).concat([r.retired]).slice(-10);
    no = r.outTradeNo;
    noted = await updateBalanceIf(order.id, cur, Object.assign({}, cur, { outTradeNo: no, prepayAt: new Date().toISOString(), retired: retiredList }));
    if (!noted) throw conflict('这笔尾款刚刚有了变化，刷新一下再付');
    console.warn('[balance] 尾款换了新的商户单号再下单 orderNo=', order.orderNo, '→', no);
    return { mode: 'jsapi', channel: 'wechat', ...(await pay(no)) };
  }
}

// 前端 wx.requestPayment 成功后调用：server→server 查单，权威确认后才标记尾款已付。
export async function confirmBalanceByQuery(order) {
  const no = currentBalanceOutTradeNo(order);
  const data = await queryWechatOrder(no);
  if (!data || data.trade_state !== 'SUCCESS') return null;
  if (data.mchid && data.mchid !== process.env.WECHAT_MCH_ID) return null;
  if (data.amount && data.amount.currency && data.amount.currency !== 'CNY') return null;
  // 实收金额和定的对不上时照实记账 + 进待处理（见 markBalancePaid 抬头）
  return markBalancePaid(order.id, { tradeNo: data.transaction_id, amountCents: data.amount?.total, outTradeNo: no });
}

// 退款之前，把「还开着的尾款付款单」在微信那边尽力关掉（2026-09-19 · shop-1）。
//   关掉之后用户就付不进来了（尾款单本身由 markOrderRefunding 同一条语句作废）。
//   关的那一刻刚好付成了（ORDERPAID）→ 按正常流程记成已付，这样这笔尾款会一起列进要退的笔里。
//   其余失败只记日志、不挡退款：作废之后再付进来的钱，markBalancePaid 照样记账并补进退款清单。
async function closeOpenBalanceBeforeRefund(order) {
  const bal = (order && order.balance) || {};
  if (bal.status !== 'pending') return order;
  // 新开的尾款单只有点过「去付尾款」才会记 prepayAt；老单（09-19 之前开的）不知道点没点过，一律试着关。
  if (bal.outTradeNo && !bal.prepayAt) return order;
  const no = currentBalanceOutTradeNo(order);
  try {
    const closed = await closeWechatOrder(no);
    if (closed.ok) return order;
    if (closed.code === 'ORDERPAID') {
      const paid = await confirmBalanceByQuery(order).catch(() => null);
      return paid || order;
    }
    console.warn('[refund] 退款前关尾款付款单没关上（不挡退款）orderNo=', order.orderNo, closed.code || closed.message);
  } catch (e) {
    console.warn('[refund] 退款前关尾款付款单出错（不挡退款）orderNo=', order.orderNo, e && e.message);
  }
  return order;
}

export async function confirmDevPayment(order, channel) {
  const tradeNo = `dev_${channel}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return markOrderPaid(order.id, {
    channel,
    providerTradeNo: tradeNo,
    amountCents: order.amountTotalCents,
  });
}

// 前端 wx.requestPayment 成功后调用：server→server 查单，权威确认后再标记已付。
// 安全：trade_state 来自微信官方 API（我方商户鉴权发起、官方域名 TLS 响应），不可被客户端伪造；
// markOrderPaid 内仍做金额断言（回调金额必须==订单金额）。
export async function confirmWechatByQuery(order) {
  const data = await queryWechatOrder(order.orderNo);
  if (!data || data.trade_state !== 'SUCCESS') return null;
  // 硬化：商户号 / 币种必须匹配本商户本币（防极端跨商户/跨币错配）
  if (data.mchid && data.mchid !== process.env.WECHAT_MCH_ID) return null;
  if (data.amount && data.amount.currency && data.amount.currency !== 'CNY') return null;
  return finalizeFromProvider(order.orderNo, 'wechat', data.transaction_id, data.amount?.total, data.payer?.openid);
}

export async function handleWechatWebhook(req, rawBody) {
  const payload = verifyWechatNotify(req, rawBody);
  if (!payload?.out_trade_no) return null;
  return finalizeFromProvider(payload.out_trade_no, 'wechat', payload.transaction_id, payload.amount?.total, payload.payer?.openid);
}

export async function handleAlipayWebhook(params) {
  if (!verifyAlipayNotify(params)) return null;
  const tradeStatus = params.trade_status;
  if (tradeStatus !== 'TRADE_SUCCESS' && tradeStatus !== 'TRADE_FINISHED') return null;
  const totalYuan = parseFloat(params.total_amount || '0');
  return finalizeFromProvider(params.out_trade_no, 'alipay', params.trade_no, Math.round(totalYuan * 100));
}

async function finalizeFromProvider(orderNo, channel, providerTradeNo, amountCents, payerOpenid) {
  // M0 §1.5-5 fail-closed：provider 回调缺金额视同校验失败，拒绝标记已付（断言只能拦不等、拦不住缺失）
  if (amountCents == null) return null;
  const { sql } = await import('./db.js');

  // 🧾 尾款回调（2026-08-19）：尾款用的是 `<订单号>B` 这个独立商户单号，按订单号是查不到的。
  //    先认出来单独处理，否则这笔钱到了、系统却当作「查无此单」丢掉——用户付了款订单还挂在待付尾款。
  const balanceOf = parseBalanceOutTradeNo(orderNo);
  if (balanceOf) {
    const { rows: br } = await sql`SELECT * FROM orders WHERE order_no = ${balanceOf} LIMIT 1`;
    if (br.length) {
      // 重复回调 markBalancePaid 自己幂等返回，不会重复累加已收金额；金额对不上 / 订单已退款也照实记账（见它的抬头）。
      return markBalancePaid(br[0].id, { tradeNo: providerTradeNo, amountCents, outTradeNo: orderNo });
    }
    // 反解不到 → 不要在这里 return null 把这笔钱丢掉，继续走下面的普通流程再试一次。
    console.warn('[pay] 商户单号带尾款后缀但找不到对应订单，回落普通流程：', orderNo);
  }

  const { rows } = await sql`
    SELECT * FROM orders WHERE order_no = ${orderNo} AND status = 'pending_pay' LIMIT 1
  `;
  if (!rows.length) return null;
  const paid = await markOrderPaid(rows[0].id, { channel, providerTradeNo, amountCents });

  // 微信发货信息录入（交易类小程序合规）。
  // ⚠️ 红线：只有【纯虚拟/数字商品(snap.virtual===true)】才在付款后自动按 logistics_type=3(无需物流)录入；
  // 【实物商品(NFC/帽/手办)绝不在此自动录入】——实物必须等真寄出、填真快递单号(type=1)，
  // 在付款瞬间按"无需物流"自动录=虚假发货违规且不可逆。实物发货由商家真寄后手动/单独流程录入。
  const snap = rows[0].product_snapshot || {};
  if (paid && channel === 'wechat' && payerOpenid && snap.virtual === true) {
    try {
      const { uploadShippingInfo } = await import('./wx-shipping.js');
      await uploadShippingInfo({ transactionId: providerTradeNo, openid: payerOpenid, itemDesc: snap.name || 'Moodmold 数字商品' });
    } catch (e) {
      console.warn('[shipping] 虚拟商品发货录入异常（不影响已付）：', e && e.message);
    }
  } else if (paid && channel === 'wechat') {
    console.warn('[shipping] 实物订单，发货由商家真寄出后录 type=1 真快递单号（不自动登记，防虚假发货）orderNo=', orderNo);
  }
  return paid;
}

// 金额一律从订单权威金额取，绝不接受调用方传入的金额；走微信 V3 真退款 API，绝不本地标个「已退」假退。
// 一张单要退哪几笔：付款 / 预约金那一笔（商户单号＝订单号）＋ 付过尾款的话再加尾款那一笔（`<订单号>-B`）。
//   原来只退第一笔：付过尾款的单会少退尾款，却把整单标成「已退款」。
// 已经发起过的笔沿用原来的 out_refund_no（对微信幂等，重试不会退两次）；只有微信关掉（CLOSED）的笔才换新号。
function genOutRefundNo(order, key) {
  return `RF${order.orderNo}${key === 'balance' ? 'B' : ''}${Date.now().toString(36).toUpperCase()}`;
}

export function planRefundLegs(order) {
  const existing = legsOfRefund(order.refund, order.orderNo, order.amountTotalCents);
  const legs = [{ key: 'main', outTradeNo: order.orderNo, amountCents: order.amountTotalCents, totalCents: order.amountTotalCents }];
  const bal = order.balance || {};
  // 退到钱实际付进来的那一笔（2026-09-19 · shop-5：改过价会是 `-B2` 之类；实收以 paidCents 为准）。
  const paidCents = Number(bal.paidCents != null ? bal.paidCents : bal.cents);
  if (bal.status === 'paid' && paidCents > 0) {
    const c = Math.round(paidCents);
    legs.push({ key: 'balance', outTradeNo: bal.paidOutTradeNo || currentBalanceOutTradeNo(order), amountCents: c, totalCents: c });
  }
  return legs.map((l) => {
    const ex = existing.find((e) => e.key === l.key);
    const reuse = !!(ex && ex.outRefundNo && ex.status !== 'CLOSED');
    return Object.assign(l, {
      outRefundNo: reuse ? ex.outRefundNo : genOutRefundNo(order, l.key),
      status: ex && ex.status === 'SUCCESS' ? 'SUCCESS' : 'PENDING',
      refundId: (ex && ex.refundId) || null,
    });
  });
}

const WX_REFUND_STATUS = ['SUCCESS', 'PROCESSING', 'ABNORMAL', 'CLOSED'];
function legResultFromWechat(outRefundNo, data) {
  const st = String((data && data.status) || '').toUpperCase();
  return {
    outRefundNo,
    status: WX_REFUND_STATUS.indexOf(st) >= 0 ? st : 'PROCESSING',
    refundId: (data && data.refund_id) || null,
    successTime: (data && data.success_time) || null,
    receivedAccount: (data && data.user_received_account) || null,
  };
}
// 可以（重新）发给微信的笔：还没发 / 微信明确拒绝 / 网络断了不确定（同一退款单号重发对微信幂等）/ 微信关掉了（换新号）
const SENDABLE = ['PENDING', 'FAILED', 'UNKNOWN', 'CLOSED'];

// 微信回「订单已全额退款」（2026-09-15 · 07-05 那笔 ¥0.1 测试单实测）＝这笔交易的钱早就全部退回了——
//   多半是以前哪次退成了、我们没记上（老代码网络一断就当失败、把单子打回「已支付」，后来再点又换了新退款单号去申请）。
//   原来把它当普通拒绝记 FAILED：订单回到「已支付 · 上次退款失败」，再点还是这句，永远卡着，微信还当它待发货。
// 先问这笔退款单号本身（可能正是它退成的，能拿到真实退款单号和到账时间），再问交易状态是不是「转入退款」；
function saysFullyRefunded(e) {
  return /全额退款/.test(String((e && e.message) || ''));
}
async function confirmAlreadyRefunded(l) {
  try {
    const d = await queryWechatRefund(l.outRefundNo);
    if (d && String(d.status || '').toUpperCase() === 'SUCCESS') return legResultFromWechat(l.outRefundNo, d);
  } catch (e) { /* 没问通：再看交易状态 */ }
  try {
    const t = await queryWechatOrder(l.outTradeNo);
    if (t && t.trade_state === 'REFUND') return { outRefundNo: l.outRefundNo, status: 'SUCCESS', via: 'already_refunded' };
  } catch (e) { /* 没问通：照旧记失败 */ }
  console.warn('[refund] 微信说已全额退款，但没核对上，先照旧记失败 outTradeNo=', l.outTradeNo);
  return null;
}

export async function initiateRefund(order, reason) {
  if (!order) { const err = new Error('Order not found'); err.status = 404; throw err; }
  if (order.status === 'refunded') return order;
  // 没配商户号时别先把订单改成「退款中」再发现退不了——那样会永远卡住。
  if (!isWechatPayConfigured()) { const err = new Error('微信支付还没配好，暂时退不了款'); err.status = 503; throw err; }

  let cur = order;
  if (cur.status !== 'refunding') {
    // 还开着的尾款付款单先在微信那边关掉（shop-1）；关的那一刻刚好付成了，这笔尾款就一起列进要退的笔里。
    const fresh = await closeOpenBalanceBeforeRefund(order);
    cur = await markOrderRefunding(order.id, { reason, legs: planRefundLegs(fresh) });
    if (!cur) { const err = new Error('Order not found'); err.status = 404; throw err; }
    if (cur.status !== 'refunding') { const err = new Error('这笔订单刚刚有了变化，刷新一下再试'); err.status = 409; throw err; }
  } else {
    // 接着发（部分退成 / 被拒 / 网络断过）：先把要重发的笔标成「正在发」，免得主动核对在半路把它判成失败；
    //   微信关掉的笔顺便换一个新退款单号。
    const again = legsOfRefund(cur.refund, cur.orderNo, cur.amountTotalCents).filter((l) => SENDABLE.indexOf(l.status) >= 0);
    if (again.length) {
      cur = (await applyRefundLegResults(cur.id, again.map((l) => ({
        outRefundNo: l.outRefundNo,
        status: 'PENDING',
        newOutRefundNo: l.status === 'CLOSED' ? genOutRefundNo(cur, l.key) : undefined,
      })))) || cur;
    }
  }

  const sendable = legsOfRefund(cur.refund, cur.orderNo, cur.amountTotalCents).filter((l) => l.status === 'PENDING');
  const results = [];
  let lastErr = null;
  for (const l of sendable) {
    try {
      const data = await refundWechatOrder(cur, {
        amountCents: l.amountCents,
        totalCents: l.totalCents,
        outTradeNo: l.outTradeNo,
        outRefundNo: l.outRefundNo,
        reason,
      });
      results.push(legResultFromWechat(l.outRefundNo, data));
    } catch (e) {
      const rejected = !!(e && e.wechatRejected);
      // 「订单已全额退款」不是失败：核对上了就记成退好了（见上面 confirmAlreadyRefunded）。
      const done = rejected && saysFullyRefunded(e) ? await confirmAlreadyRefunded(l) : null;
      if (done) { results.push(done); continue; }
      lastErr = e;
      // 只有微信【明确拒绝】(4xx，确定没建退款单) 才记 FAILED（可安全重发）；网络 / 5xx 记 UNKNOWN——
      //   不确定微信收没收到，绝不回退成「可付」（防「钱已退却标回 paid」的对账漏洞），交给回调 / 主动核对收尾。
      results.push({ outRefundNo: l.outRefundNo, status: rejected ? 'FAILED' : 'UNKNOWN', error: (e && e.message) || '', code: (e && e.code) || '' });
      if (!rejected) console.warn('[refund] 微信退款申请结果不确定（网络/5xx），这一笔先记「不确定」、等回调或主动核对 orderNo=', cur.orderNo, e && e.message);
    }
  }
  const after = results.length ? await applyRefundLegResults(cur.id, results) : cur;
  //   （后台弹窗里就是这句，比如「余额不足」），失败原因也已记在 refund.error / errorCode 里。
  if (lastErr && after && after.status !== 'refunding' && after.status !== 'refunded') throw lastErr;
  return after || cur;
}

// 为什么：退款原来只靠回调改状态，回调丢一次这单就永远「退款中」（8/19 三笔预约金）。官方建议提交后每分钟查一次。
// 触发点：后台打开订单管理、用户看自己的订单、每天的定时任务、后台「刷新退款进度」。
// 限频：同一单 minIntervalMs 内只问一次（记在 refund.checkedAt）；刚发出去不到 2 分钟的笔不问——
//   免得在「申请还在路上」时问到「没有这笔」、把它误判成失败（下面 NOT_EXISTS 那条）。
const FRESH_MS = 120000;
export async function syncRefundFromWechat(order, { minIntervalMs = 60000 } = {}) {
  if (!order || order.status !== 'refunding' || !isWechatPayConfigured()) return order;
  const refund = order.refund || {};
  const last = Date.parse(refund.checkedAt || '') || 0;
  if (minIntervalMs > 0 && Date.now() - last < minIntervalMs) return order;
  const startedAt = (l) => Date.parse(l.at || refund.at || '') || 0;
  const legs = legsOfRefund(refund, order.orderNo, order.amountTotalCents)
    .filter((l) => l.outRefundNo && ['SUCCESS', 'FAILED', 'CLOSED'].indexOf(l.status) < 0)
    .filter((l) => Date.now() - startedAt(l) >= FRESH_MS);
  if (!legs.length) return order;

  noteRefundSync('run');
  const results = [];
  for (const l of legs) {
    try {
      const d = await queryWechatRefund(l.outRefundNo);
      noteRefundSync('checked');
      if (d.status === 'NOT_EXISTS') {
        // 微信那边根本没有这笔退款＝申请当时没送到（网络断了），钱没动 → 当成「可以重新发起」。
        results.push({ outRefundNo: l.outRefundNo, status: 'FAILED', error: '退款申请当时没送到微信，钱没有动，可以重新发起', code: 'RESOURCE_NOT_EXISTS' });
      } else {
        results.push(legResultFromWechat(l.outRefundNo, d));
      }
    } catch (e) {
      noteRefundSync('error');
      console.warn('[refund-sync] 没问通 orderNo=', order.orderNo, e && (e.code || e.message));
    }
  }
  const after = await applyRefundLegResults(order.id, results, { checked: true });
  if (after && after.status !== 'refunding') noteRefundSync('fixed');
  return after || order;
}

// 列表里的「退款中」顺手问一遍（并发，最多 max 单；每单仍受限频）。失败不影响列表本身。
export async function syncRefundingInList(orders, { max = 10, minIntervalMs = 60000 } = {}) {
  if (!Array.isArray(orders) || !orders.length || !isWechatPayConfigured()) return orders;
  const idx = [];
  orders.forEach((o, i) => { if (o && o.status === 'refunding' && idx.length < max) idx.push(i); });
  if (!idx.length) return orders;
  const res = await Promise.all(idx.map((i) => syncRefundFromWechat(orders[i], { minIntervalMs }).catch(() => orders[i])));
  const copy = orders.slice();
  idx.forEach((i, k) => { copy[i] = res[k] || orders[i]; });
  return copy;
}

// 定时任务用：把停在「退款中」超过 3 分钟的单都问一遍（不动钱，只读微信的结果把状态改对）。
export async function syncStuckRefunds({ limit = 30 } = {}) {
  const out = { checked: 0, fixed: 0, errors: 0 };
  if (!isWechatPayConfigured()) return out;
  const list = await listRefundingOrders({ olderThanSec: 180, limit });
  for (const o of list) {
    try {
      const after = await syncRefundFromWechat(o, { minIntervalMs: 0 });
      out.checked += 1;
      if (after && after.status !== 'refunding') out.fixed += 1;
    } catch (e) {
      out.errors += 1;
    }
  }
  return out;
}

// 为什么：付完款前端只查 3 次（约 3 秒），没查到就弹「到账后会自动更新为已支付」——那句靠的是微信回调，
//   而回调 10-14 起一直验签失败（/healthz pay.notify.bad）。回调坏了 / 丢了：钱在商户号里，单子却永远「待付款」，
//   也不会去登记发货。退款那边 09-14 已经有同一套（syncRefundFromWechat），这里补上付款这边。
// 触发点：用户打开「我的订单」/ 订单详情（lib/order-handlers.js）、每天的定时任务（api/cron/send-reminders.js、expire-deposits.js）。
// 只读微信的结果把状态改对，不动钱；只问「点过付款」的：整单＝payments 里有一行、且最近一次在 48 小时内；
//   尾款＝balance.prepayAt 在 48 小时内。同一单 minIntervalMs 内只问一次（内存记，容器重启清零也无妨）。
// onBalancePaid：尾款被问成「已付」之后调它（补告诉微信发货，见 order-handlers ensureBalanceShipped），不等它。
const PAY_SYNC_WINDOW_MS = 48 * 3600 * 1000;
const paySyncAskedAt = new Map();
function wechatSaysNoSuchOrder(e) { return !!(e && (e.code === 'ORDER_NOT_EXIST' || e.httpStatus === 404)); }

export async function syncPendingPayFromWechat(order, opts = {}) {
  return (await syncPendingPayOne(order, opts)).order;
}

// 同上，多带回「问了没有 / 有没有没问通」给定时任务的回执用：{ order, asked, errors }
async function syncPendingPayOne(order, { minIntervalMs = 60000, onBalancePaid } = {}) {
  const none = { order, asked: false, errors: 0 };
  if (!order || !order.id || !isWechatPayConfigured()) return none;
  const now = Date.now();
  if (minIntervalMs > 0 && now - (paySyncAskedAt.get(order.id) || 0) < minIntervalMs) return none;

  const bal = order.balance || {};
  const prepayAt = Date.parse(bal.prepayAt || '') || 0;
  const askBalance = bal.status === 'pending' && prepayAt > 0 && now - prepayAt < PAY_SYNC_WINDOW_MS;
  let askMain = false;
  if (order.status === 'pending_pay') {
    const at = await lastPaymentAttemptAt(order.id);
    askMain = at > 0 && now - at < PAY_SYNC_WINDOW_MS;
  }
  if (!askMain && !askBalance) return none;
  if (paySyncAskedAt.size > 5000) paySyncAskedAt.clear(); // 防内存只涨不落
  paySyncAskedAt.set(order.id, now); // 先记再问：列表和详情同时打开也只问一次

  let cur = order;
  let errors = 0;
  if (askMain) {
    notePaySync('run');
    try {
      const paid = await confirmWechatByQuery(cur);
      notePaySync('checked');
      if (paid) { notePaySync('fixed'); cur = paid; console.warn('[pay-sync] 回调没到、主动查到已付 orderNo=', order.orderNo); }
    } catch (e) {
      if (wechatSaysNoSuchOrder(e)) notePaySync('checked'); // 微信那边没有这单＝没真走到付款那一步，正常
      else { errors += 1; notePaySync('error'); console.warn('[pay-sync] 没问通 orderNo=', order.orderNo, e && (e.code || e.message)); }
    }
  }
  const b2 = (cur && cur.balance) || {};
  if (askBalance && b2.status === 'pending') {
    notePaySync('run');
    try {
      const paid = await confirmBalanceByQuery(cur);
      notePaySync('checked');
      if (paid) {
        notePaySync('fixed');
        cur = paid;
        console.warn('[pay-sync] 回调没到、主动查到尾款已付 orderNo=', order.orderNo);
        if (typeof onBalancePaid === 'function') {
          Promise.resolve().then(() => onBalancePaid(paid)).catch((e) => console.warn('[pay-sync] 尾款补登发货出错：', e && e.message));
        }
      }
    } catch (e) {
      if (wechatSaysNoSuchOrder(e)) notePaySync('checked');
      else { errors += 1; notePaySync('error'); console.warn('[pay-sync] 尾款没问通 orderNo=', order.orderNo, e && (e.code || e.message)); }
    }
  }
  return { order: cur || order, asked: true, errors };
}

// 列表里「待付款」/「尾款待付」的单顺手问一遍（并发，最多 max 单；每单仍受限频和 48 小时窗口）。失败不影响列表本身。
//   30 天前建的待付款单不去碰（早就不是「刚付完」的事了，留给定时清理）。
export async function syncPendingPayInList(orders, { max = 3, minIntervalMs = 60000, onBalancePaid } = {}) {
  if (!Array.isArray(orders) || !orders.length || !isWechatPayConfigured()) return orders;
  const now = Date.now();
  const idx = [];
  orders.forEach((o, i) => {
    if (!o || idx.length >= max) return;
    const bal = o.balance || {};
    const created = o.createdAt ? new Date(o.createdAt).getTime() : 0;
    const fresh = created > 0 && now - created < 30 * 86400000;
    if ((o.status === 'pending_pay' && fresh) || (bal.status === 'pending' && bal.prepayAt)) idx.push(i);
  });
  if (!idx.length) return orders;
  const res = await Promise.all(idx.map((i) => syncPendingPayFromWechat(orders[i], { minIntervalMs, onBalancePaid }).catch(() => orders[i])));
  const copy = orders.slice();
  idx.forEach((i, k) => { copy[i] = res[k] || orders[i]; });
  return copy;
}

// 定时任务用：近 48 小时点过付款却还没记上的单都问一遍（不动钱）。
//   回执：checked＝问到了结果的单数（含「微信说没这单 / 还没付」）、fixed＝改对了几单、errors＝几单没问通。
export async function syncStuckPayments({ limit = 30, onBalancePaid } = {}) {
  const out = { checked: 0, fixed: 0, errors: 0 };
  if (!isWechatPayConfigured()) return out;
  const list = await listPayPendingToSync({ hours: 48, limit });
  for (const o of list) {
    try {
      const before = o.status + '|' + ((o.balance && o.balance.status) || '');
      const r = await syncPendingPayOne(o, { minIntervalMs: 0, onBalancePaid });
      if (!r.asked) continue;
      if (r.errors) { out.errors += 1; continue; }
      out.checked += 1;
      const after = r.order;
      if (after && (after.status + '|' + ((after.balance && after.balance.status) || '')) !== before) out.fixed += 1;
    } catch (e) {
      out.errors += 1;
    }
  }
  return out;
}

// 微信回调（支付成功 / 退款结果共用一个地址），dec 来自 decodeWechatNotify（已验签解密）。
// 返回 { kind:'pay'|'refund'|'other', order }。处理不了的事件也算「收到了」——调用方回 200，别让微信白重发。
export async function handleDecodedWechatNotify(dec) {
  const obj = (dec && dec.obj) || {};
  if (obj.mchid && obj.mchid !== process.env.WECHAT_MCH_ID) return { kind: 'other', order: null };

  if (obj.trade_state !== undefined) {
    if (obj.trade_state !== 'SUCCESS' || !obj.out_trade_no) return { kind: 'other', order: null };
    if (obj.amount && obj.amount.currency && obj.amount.currency !== 'CNY') return { kind: 'other', order: null };
    const order = await finalizeFromProvider(obj.out_trade_no, 'wechat', obj.transaction_id, obj.amount?.total, obj.payer?.openid);
    return { kind: 'pay', order };
  }

  if (obj.refund_status !== undefined && obj.out_trade_no) {
    // 尾款那一笔的商户单号是 `<订单号>-B`，按订单号查不到 → 先反解。
    const orderNo = parseBalanceOutTradeNo(obj.out_trade_no) || obj.out_trade_no;
    const { sql } = await import('./db.js');
    const { rows } = await sql`SELECT id FROM orders WHERE order_no = ${orderNo} LIMIT 1`;
    if (!rows.length) return { kind: 'refund', order: null };
    const st = String(obj.refund_status || '').toUpperCase(); // SUCCESS / CLOSED / ABNORMAL
    const order = await applyRefundLegResults(rows[0].id, [{
      outRefundNo: obj.out_refund_no,
      outTradeNo: obj.out_trade_no,
      status: WX_REFUND_STATUS.indexOf(st) >= 0 ? st : 'PROCESSING',
      refundId: obj.refund_id || null,
      successTime: obj.success_time || null,
      receivedAccount: obj.user_received_account || null,
    }]);
    return { kind: 'refund', order };
  }
  return { kind: 'other', order: null };
}

// 退款回调（兼容旧调用方；新的走 handleDecodedWechatNotify）。
export async function handleWechatRefundWebhook(req, rawBody) {
  const dec = decodeWechatNotify(req, rawBody);
  if (!dec.ok || !dec.obj || dec.obj.refund_status === undefined) return null;
  const r = await handleDecodedWechatNotify(dec);
  return r.order;
}

//   不关的话，取消后 2 小时内那张预支付单还能付——钱会落到一张「已取消」的单上，谁都对不上账。
// 返回 { paidOrder }：微信说已经付了 → 已按正常流程记成已付，调用方别再取消（该走申请取消）。
export async function closePendingWechatPayment(order) {
  if (!order || !isWechatPayConfigured()) return {};
  try {
    const paid = await confirmWechatByQuery(order);
    if (paid) return { paidOrder: paid };
  } catch (e) {
    // 微信那边查不到这单（用户没真的走到付款那一步）→ 正常，接着关单、取消。
  }
  const closed = await closeWechatOrder(order.orderNo);
  if (!closed.ok && closed.code === 'ORDERPAID') {
    // 查单和关单之间刚好付了：再确认一次
    try {
      const paid = await confirmWechatByQuery(order);
      if (paid) return { paidOrder: paid };
    } catch (e) { /* 下面照常返回 */ }
  }
  return { closed };
}
