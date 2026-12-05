import { ensureReady } from './init.js';
import { requireAuth } from './auth.js';
import {
  createOrder,
  getOrderById,
  getOrderForUser,
  getOrderForUserByOrderNo,
  listOrdersByUser,
  listOrdersAdmin,
  markOrderShipped,
  markOrderCanceled,
  markOrderDelivered,
  hideOrderForUser,
  getSuccessfulPaymentForOrder,
  countOrdersAdminTodo,
  hasPaymentAttempt,
  recordShippingWx,
  requestAftersale,
  withdrawAftersale,
  approveAftersale,
  rejectAftersale,
  canMarkTestOrder,
  markTestOrder,
  setOrderReceiver,
  recordLogistics,
  approveReturn,
  submitReturnShipment,
  confirmReturnReceived,
} from './orders.js';
import { consentStatus, recordAddressConsent } from './consent.js';
import { getOpenidForUser } from './users.js';
import { uploadShippingInfo, reportSpecialOrder, followWaybill, queryFollowTrace, getShippingOrderState } from './wx-shipping.js';
import { isAdminRequest } from './admin-auth.js';
import { openBalance, archiveOrderAdmin, payBlockOf } from './orders.js';
import { initiateBalancePayment, confirmBalanceByQuery, retireBalancePrepay, parseBalanceOutTradeNo } from './payments.js';
import {
  initiatePayment,
  confirmDevPayment,
  confirmWechatByQuery,
  handleAlipayWebhook,
  isPaymentDevMode,
  initiateRefund,
  handleDecodedWechatNotify,
  syncRefundFromWechat,
  syncRefundingInList,
  closePendingWechatPayment,
  syncPendingPayFromWechat,
  syncPendingPayInList,
} from './payments.js';
import { decodeWechatNotify } from './wxpay-h5.js';
import { noteNotify, noteNotifySerial, noteShip } from './pay-stats.js';
import { json, readJson } from './http.js';

async function authUserId(req) {
  const auth = await requireAuth(req);
  return auth.userId;
}

export async function handleOrderCreate(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const order = await createOrder(userId, body);
  return json(res, 201, {
    ok: true,
    order,
    amountLabel: order.productSnapshot?.priceLabel || (order.amountTotalCents / 100).toFixed(2),
    devMode: isPaymentDevMode(),
  });
}

export async function handleOrderPay(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  const channel = (body.channel || '').trim();
  if (!orderId || !channel) return json(res, 400, { error: 'orderId and channel required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status !== 'pending_pay') return json(res, 409, { error: 'Order is not pending payment' });
  // 停售 / 改过价的老待付款单不再收钱（排 bug 6-1，见 lib/orders.js payBlockOf）
  const block = payBlockOf(order);
  if (block) return json(res, 409, { error: block.error, code: block.code });

  const result = await initiatePayment(order, channel, req);
  return json(res, 200, result);
}

export async function handleOrderConfirmDev(req, res) {
  await ensureReady();
  if (!isPaymentDevMode()) return json(res, 403, { error: 'Dev confirm disabled in production payment mode' });

  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  const channel = (body.channel || 'wechat').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status !== 'pending_pay') return json(res, 409, { error: 'Order is not pending payment' });

  const paid = await confirmDevPayment(order, channel);
  return json(res, 200, { ok: true, order: paid });
}

export async function handleOrderConfirm(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status === 'paid') return json(res, 200, { ok: true, order });
  if (order.status !== 'pending_pay') return json(res, 409, { error: 'Order is not pending payment' });

  // 查微信单：成功才标记已付（金额断言在 markOrderPaid 内）。未成功 → pending，前端可稍后重试。
  const paid = await confirmWechatByQuery(order);
  if (!paid) return json(res, 200, { ok: false, pending: true, order });
  return json(res, 200, { ok: true, order: paid });
}

// T-ORD 用户主动取消未支付订单（不想买了）；只能取消 pending_pay，已支付的单要走「申请取消」。
//   不关的话取消后 2 小时内还能付进一张已取消的单，钱到了却没有单可对。
export async function handleOrderCancel(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status === 'canceled') return json(res, 200, { ok: true, order });
  if (order.status !== 'pending_pay') {
    return json(res, 409, { error: '这笔订单已经付过款，不能直接取消。可以在订单里申请取消，商家确认后原路退回。' });
  }
  if (await hasPaymentAttempt(orderId)) {
    const { paidOrder } = await closePendingWechatPayment(order);
    if (paidOrder) {
      return json(res, 409, { error: '这笔订单刚刚付过款了，不能直接取消。可以在订单里申请取消，商家确认后原路退回。', order: paidOrder });
    }
  }

  const canceled = await markOrderCanceled(orderId);
  return json(res, 200, { ok: true, order: canceled });
}

// T-ORD 用户确认收货：shipped→delivered。只能确认自己的单，且必须已是「已发货」状态。
// 2026-10-18：小程序里改用微信官方「确认收货组件」（wx.openBusinessView weappOrderConfirm）——用户在微信里点了确认，微信才会提前结算。
//   组件回到小程序后前端带 via:'wx' 来这里；**官方要求收到 success 后必须在后台再核一遍，不能信前端**：这里用 get_order 查微信那边
//   的订单状态，≥3（确认收货 / 交易完成 / 资金待结算）才改我们的库；微信还没收到 → 409；微信没答复（接口没放行等）→ 503，让用户稍后再点。
//   不带 via 的老入口保留（老版本小程序还在用）：只改我们自己的库。
export async function handleOrderConfirmReceipt(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status === 'delivered') return json(res, 200, { ok: true, order });
  if (order.status !== 'shipped') {
    return json(res, 409, { error: '订单还没到「已发货」状态，暂不能确认收货' });
  }

  let by = 'user';
  if (body.via === 'wx') {
    const payment = await getSuccessfulPaymentForOrder(order.id);
    const tx = payment && payment.provider_trade_no;
    if (!tx) return json(res, 409, { error: '找不到这笔订单的支付记录，请联系客服' });
    const r = await getShippingOrderState({ transactionId: tx, req });
    if (!r.ok) {
      console.warn('[order] confirm-receipt: 向微信核对订单状态没成：', r.reason || '', r.errcode, r.errmsg);
      return json(res, 503, { error: '微信那边暂时没回话，稍后再点一次「确认收货」' });
    }
    if (!(r.orderState >= 3 && r.orderState !== 5)) {
      return json(res, 409, { error: '微信那边还没收到你的确认，再点一次「确认收货」试试' });
    }
    by = 'wx';
  }

  const delivered = await markOrderDelivered(orderId, { by });
  return json(res, 200, { ok: true, order: delivered });
}

// T-ORD 用户「删除订单」＝仅本人列表隐藏，绝不真删记录（admin/对账仍看得到）；
// 只放行终态(delivered/refunded/canceled)或「已付款的纯虚拟商品」(paid+virtual，
// 这类单永远停在 paid、不会再流转，视同终态，否则永远删不掉)。
export async function handleOrderHide(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const result = await hideOrderForUser(orderId, userId);
  if (result === null) return json(res, 404, { error: 'Order not found' });
  if (result === false) return json(res, 409, { error: '这笔订单还在进行中，暂不能删除' });
  return json(res, 200, { ok: true });
}

// 用户看自己的订单时，「退款中」的单顺手问一遍微信（每单 1 分钟内只问一次）——
//   回调验签一直不过时，付完款当场那 3 次查单没查到的单就靠这里改成已付（前端不用改，拿到的就是改好的）。
export async function handleOrderList(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  let orders = await listOrdersByUser(userId);
  orders = await syncRefundingInList(orders, { max: 5 });
  try {
    orders = await syncPendingPayInList(orders, { max: 3, onBalancePaid: (o) => ensureBalanceShipped(o, req) });
  } catch (e) { /* 问不通就先给看库里的 */ }
  return json(res, 200, { orders });
}

export async function handleOrderGet(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const orderId = (req.query?.id || req.query?.orderId || '').toString().trim();
  const orderNo = (req.query?.no || '').toString().trim();
  if (!orderId && !orderNo) return json(res, 400, { error: 'id or no required' });

  // 2026-09-19（M-OLDPATH）：微信「我 → 订单」、发货通知里点尾款那一笔「查看详情」，带来的是尾款的商户单号
  //   （`<订单号>-B` / `-B2`），按订单号精确查必然查不到、页面显示「没找到这笔订单」→ 先剥掉尾款后缀。仍只查本人的单。
  let order = orderId
    ? await getOrderForUser(orderId, userId)
    : await getOrderForUserByOrderNo(parseBalanceOutTradeNo(orderNo) || orderNo, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status === 'refunding') {
    try { order = (await syncRefundFromWechat(order)) || order; } catch (e) { /* 问不通就先给看库里的 */ }
  }
  // 待付款 / 尾款待付、48 小时内点过付款 → 问一次微信付了没有（2026-10-15 · 同上）
  if (order.status === 'pending_pay' || (order.balance && order.balance.status === 'pending')) {
    try {
      order = (await syncPendingPayFromWechat(order, { onBalancePaid: (o) => ensureBalanceShipped(o, req) })) || order;
    } catch (e) { /* 问不通就先给看库里的 */ }
  }
  return json(res, 200, { order });
}

// 微信支付 / 退款回调（同一个地址，按内容区分）。
//   8/19 三笔退款就这样在我们这边永远「退款中」，外面一点迹象都没有。现在：
//   · 认不出来（没配钥匙 / 签名不对 / 解不开）→ 回 401，微信会按它的节奏重发；原因计数进 /healthz 的 pay.notify；
//   · 认出来了但这边没有对应的单、或不是我们关心的事件 → 照样回 200（别让微信白重发）；
//   · 处理时库出错 → 抛到外层回 500，微信也会重发。
export async function handleWechatWebhookReq(req, res) {
  await ensureReady();
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  noteNotify('hit');
  const dec = decodeWechatNotify(req, rawBody);
  noteNotifySerial(dec.serialKind, dec.idMatch); // 回调头的序列号是哪种、和配的公钥 ID 对不对得上（2026-10-15）
  if (!dec.ok) {
    noteNotify(dec.reason);
    console.warn('[pay-notify] 回调没认出来：', dec.reason);
    return json(res, 401, { code: 'FAIL', message: 'verify failed' });
  }
  noteNotify('verified');
  const r = await handleDecodedWechatNotify(dec);
  // 🔴 2026-11-16 夜（换上海收款第一笔试付）：handleDecodedWechatNotify 付款成功回的是 kind:'pay'，而 noteNotify 只认 'paid'，
  //   原来原样传 'pay' 进去 → 每笔成功的付款回调都被记成 bad.pay、paid 永远 0，健康检查看着像「回调倒在付款这一步」。
  //   付款其实早已记账（订单已是 paid）——这里只是计数的名字对不上。
  noteNotify(r.kind === 'pay' ? 'paid' : (r.kind === 'refund' ? 'refund' : 'other'));
  // 先发货后付尾款的单：付完尾款补告诉微信发货（shop-4，见 ensureBalanceShipped）。
  //   不等它：回调要尽快回 200，否则微信当没送达又重发；补登失败会记在订单上、后台卡片看得到。
  if (r.kind === 'pay' && r.order) {
    ensureBalanceShipped(r.order, req).catch((e) => console.warn('[order] 付完尾款补登发货出错：', e && e.message));
  }
  return json(res, 200, { code: 'SUCCESS', message: 'ok' });
}

//   谁都能绕过「商家判断」直接退掉已经开始做的定制品。现在一律改成「提交申请」，钱退不退由商家在后台同意 / 拒绝。
export async function handleOrderRefund(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status === 'refunding') return json(res, 200, { ok: true, order, message: '退款处理中' });
  if (order.status === 'refunded') return json(res, 200, { ok: true, order, message: '该订单已退款' });

  const kind = order.status === 'paid' ? 'cancel' : 'refund';
  const updated = await requestAftersale(orderId, userId, { kind, reason: kind === 'cancel' ? '其他' : '其他问题' });
  return json(res, 200, { ok: true, order: updated, message: '已发给商家，确认后原路退回' });
}

export async function handleAftersaleApply(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await requestAftersale(orderId, userId, { kind: body.kind, reason: body.reason, note: body.note });
  if (!order) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order });
}

export async function handleAftersaleWithdraw(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await withdrawAftersale(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order });
}

//   订单回到原状态、出现在「待处理」里，补好钱后点「重新退款」即可。
export async function handleAftersaleApprove(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  // 七天无理由退货（2026-10-18）：同意的是「退货」不是「退款」——要写寄回地址，货寄回来、商家确认收到之后才退钱（return-received）。
  const before = await getOrderById(orderId);
  if (before && before.aftersale && before.aftersale.kind === 'return') {
    const o = await approveReturn(orderId, body.returnTo);
    return json(res, 200, { ok: true, order: o });
  }

  const approved = await approveAftersale(orderId);
  if (!approved) return json(res, 404, { error: 'Order not found' });
  const kind = (approved.aftersale || {}).kind;
  // 退款原因会出现在微信给用户的退款消息里 → 写中性、好懂的一句。
  const order = await initiateRefund(approved, kind === 'cancel' ? '订单取消退款' : '售后退款');
  return json(res, 200, { ok: true, order });
}

// 买家填寄回的快递单号（无理由退货第三步）。
export async function handleReturnShip(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const order = await submitReturnShipment(orderId, userId, { carrier: body.carrier, trackingNo: body.trackingNo });
  if (!order) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order });
}

// 商家确认收到寄回的货 → 退款（无理由退货第四步）。钱在这一步才放。微信拒了（余额不足等）→ 订单回到原状态、进「待处理」，补好后点「重新退款」。
export async function handleReturnReceived(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const approved = await confirmReturnReceived(orderId);
  if (!approved) return json(res, 404, { error: 'Order not found' });
  const order = await initiateRefund(approved, '无理由退货退款');
  return json(res, 200, { ok: true, order });
}

export async function handleAftersaleReject(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await rejectAftersale(orderId, body.reason);
  if (!order) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order });
}

// 后台「刷新退款进度」：马上问一次微信，不等限频（2026-09-14）。
export async function handleRefundSync(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  const after = await syncRefundFromWechat(order, { minIntervalMs: 0 });
  return json(res, 200, { ok: true, order: after || order });
}

// ── 尾款三件套（2026-08-19 预约金模式）─────────────────────────────────────
// 客服确认款式后生成尾款单 → 用户在小程序里付掉 → 客服真寄出后录快递单号。

// ① 客服发起尾款单（管理员）。金额由客服填（可能谈了差价/加运费），后端只校验合理性；
//    默认值前端会带出快照里的尾款，客服一般不用改。
export async function handleBalanceOpen(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });

  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });

  // 没传金额 → 用订单快照里算好的尾款（总价 - 预约金）。传了就用传的。
  const snapBalance = (order.productSnapshot && order.productSnapshot.balanceCents) || 0;
  const cents = body.cents != null ? body.cents : snapBalance;

  // 2026-09-19（shop-5）：改价 / 作废后重开之前，先把微信那边可能还开着的旧付款单收掉、换新商户单号。
  //   不收的话：用户之前点过一次「去付尾款」，改价后再点就永远被微信拒（只看到「支付未完成」）；
  //   付款弹窗还开着的用户按旧价付成功，钱到了却对不上账。
  //   只在「可能点过付款」时才去问微信：记过 prepayAt，或 09-19 之前开的老尾款单（没记单号＝不知道）。
  const bal = order.balance || {};
  const amount = Math.round(Number(cents));
  // 金额本身不合法就别先去动微信那边的单：交给 openBalance 报错（同一套上限）。
  const validAmount = Number.isFinite(amount) && amount > 0 && amount <= 2000000;
  const mayHavePrepay = !!bal.prepayAt || !bal.outTradeNo;
  const repricing = bal.status === 'pending' && amount !== Math.round(Number(bal.cents));
  let moved = {};
  if (order.status === 'paid' && validAmount && mayHavePrepay && (repricing || bal.status === 'void')) {
    const r = await retireBalancePrepay(order);
    if (r.paidOrder) {
      return json(res, 409, { error: '用户刚付了这笔尾款，不能再改金额了', order: r.paidOrder });
    }
    moved = { outTradeNo: r.outTradeNo, retired: r.retired };
  }

  const updated = await openBalance(orderId, { cents, note: body.note, outTradeNo: moved.outTradeNo, retired: moved.retired });
  if (!updated) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order: updated });
}

// ② 用户支付尾款：拿 JSAPI 参数。金额一律从订单里取，**不接受前端传金额**。
export async function handleBalancePay(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });

  const result = await initiateBalancePayment(order, req);
  return json(res, 200, result);
}

// ③ 用户支付尾款后确认：server→server 查单，权威确认才标记已付（绝不信前端说"我付好了"）。
export async function handleBalanceConfirm(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  const bal = order.balance || {};
  // 🔴 2026-09-19（shop-1）：订单已经在退 / 退完了 → 不再回「尾款已付清」。
  //   付款入口已经挡了（initiateBalancePayment），但退款前一刻打开的付款单仍可能付成功：照样去微信那边查、
  //   查到了就照实记账（markBalancePaid 会把它补进退款清单、进后台「待处理」），再告诉用户这笔会退回。
  const active = ['paid', 'shipped', 'delivered'].indexOf(order.status) >= 0;
  if (!active) {
    let paid = bal.status === 'paid' ? order : null;
    if (!paid && (bal.status === 'pending' || bal.status === 'void')) {
      try { paid = await confirmBalanceByQuery(order); } catch (e) { /* 微信那边没有这笔 / 没问通：就是没付 */ }
    }
    return json(res, 409, {
      error: paid ? '这一单已经取消了，刚付的尾款会原路退回' : '这一单已经取消了，不用再付尾款',
      order: paid || order,
    });
  }
  if (bal.status === 'paid') return json(res, 200, { ok: true, order }); // 幂等

  const paid = await confirmBalanceByQuery(order);
  if (!paid) return json(res, 200, { ok: false, pending: true, order });
  // 先发货后付尾款：补告诉微信（shop-4）。不等它，用户这边马上看到「尾款已付清」。
  ensureBalanceShipped(paid, req).catch((e) => console.warn('[order] 付完尾款补登发货出错：', e && e.message));
  return json(res, 200, { ok: true, order: paid });
}

// 归档／取消归档（管理员）。内测期攒的测试单会把订单管理刷得很乱，归档只是从后台列表里收起来，
// **数据一行都不删**（交易记录要留存，见 lib/db.js archived_at 那段注释）。「已归档」页签能翻回来。
export async function handleOrderArchive(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const on = body.on !== false; // 默认归档；传 on:false 取消归档
  const order = await archiveOrderAdmin(orderId, on);
  if (!order) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order });
}

// 告诉微信「这单发货了」（upload_shipping_info，实物 type=1），结果原样交回、由调用方落库给后台看。
//   ① 这一步原来只写 console（而且线上一直没走通，见 lib/wx-shipping.js 抬头）→ 现在落库 shipping_info.wx，
//      后台卡片直接显示「微信已收到」或「没收到 + 原因」，不会再「页面说发了、微信一直催」；
//   ② 预约金单付过尾款＝微信那边有**两笔**交易，两笔都要登记发货，否则尾款那笔会一直被催、钱一直冻着。
// only：只登记这一笔（'main' / 'balance'）——付完尾款补登时用，别把预约金那笔再报一遍。
async function tellWechatShipped(order, { carrier, trackingNo, req, only }) {
  const at = new Date().toISOString();
  const openid = await getOpenidForUser(order.userId);
  const payment = only === 'balance' ? null : await getSuccessfulPaymentForOrder(order.id);
  const txs = [];
  if (payment && payment.provider_trade_no) txs.push({ key: 'main', tx: payment.provider_trade_no });
  const bal = order.balance || {};
  if (only !== 'main' && bal.status === 'paid' && bal.tradeNo) txs.push({ key: 'balance', tx: bal.tradeNo });
  if (!txs.length || !openid) {
    const miss = { ok: false, reason: 'missing-fields', errcode: null, errmsg: !openid ? '找不到买家的微信身份' : '找不到这单的微信支付单号' };
    noteShip(miss);
    return Object.assign({ at, legs: [] }, miss);
  }
  const itemDesc = (order.productSnapshot && order.productSnapshot.name) || 'Moodmold 商品';
  const legs = [];
  for (const t of txs) {
    const r = await uploadShippingInfo({ transactionId: t.tx, openid, itemDesc, logisticsType: 1, trackingNo, carrier, receiverContact: order.contact, req });
    noteShip(r);
    legs.push({ key: t.key, ok: !!r.ok, errcode: r.errcode != null ? r.errcode : null, errmsg: r.errmsg || r.reason || '' });
  }
  const bad = legs.find((l) => !l.ok);
  return { ok: !bad, errcode: bad ? bad.errcode : 0, errmsg: bad ? bad.errmsg : '', at, legs };
}

// 把运单绑给用户（微信「物流消息」· 2026-10-18）：微信在已揽收 / 运输中 / 已签收几个节点自动给用户发服务通知。
//   尽力而为、从不抛错：订单已经标了发货，绑不上（老单没有收货人手机号 / 接口没放行 / 超过次数）不影响履约，原因记在 shipping_info.logistics 里。
//   token 只存在库里、不回给前端；前端问物流时由 handleOrderLogistics 代查。
async function bindWaybill(order, { trackingNo, req }) {
  const at = new Date().toISOString();
  let out;
  try {
    const openid = await getOpenidForUser(order.userId);
    const payment = await getSuccessfulPaymentForOrder(order.id);
    const tx = payment && payment.provider_trade_no;
    if (!openid || !tx) {
      out = { bound: false, reason: 'missing-fields', errmsg: !openid ? '找不到买家的微信身份' : '找不到这单的微信支付单号', at };
    } else {
      const r = await followWaybill({
        openid, receiverPhone: order.contact, waybillId: trackingNo, transId: tx,
        goodsName: (order.productSnapshot && order.productSnapshot.name) || 'Moodmold 商品',
        orderPath: `pkg-shop/order-detail/order-detail?no=${encodeURIComponent(order.orderNo)}`,
        req,
      });
      out = r.ok
        ? { bound: true, token: r.waybillToken, at }
        : { bound: false, reason: r.reason || 'wx_error', errcode: r.errcode != null ? r.errcode : null, errmsg: r.errmsg || (r.reason === 'bad-phone' ? '这单没有可用的收货人手机号' : ''), at };
    }
  } catch (e) {
    out = { bound: false, reason: 'error', errmsg: String((e && e.message) || e).slice(0, 120), at };
  }
  try { await recordLogistics(order.id, out); } catch (e) { console.warn('[order] 绑运单结果没写进库：', e && e.message); }
  const { token, ...pub } = out; // 回给调用方（后台）的不带 token
  return pub;
}

// 把「这次登记的几笔」按 key 合进原来的结果（别把预约金那笔成功的结果盖掉），再按全部笔算整体 ok。
function mergeShipWx(prev, now) {
  const keys = (now.legs || []).map((l) => l.key);
  const legs = ((prev && prev.legs) || []).filter((l) => keys.indexOf(l.key) < 0).concat(now.legs || []);
  if (!legs.length) return now;
  const bad = legs.find((l) => !l.ok);
  return { ok: !bad, errcode: bad ? bad.errcode : 0, errmsg: bad ? bad.errmsg : '', at: now.at, legs };
}

// 先发货、后付尾款（2026-09-19 · shop-4）：后台允许「尾款没付清先发货」，发货那一刻微信那边只有预约金一笔，
//   只登记了它；尾款在微信是另一笔独立交易，付完之后原来从没人告诉微信它发货了——卡片却显示「微信已收到」，
//   「重新告诉微信」也不出现，微信天天催、这笔钱一直冻着（8/19 ¥40 那种）。
// 付完尾款的两个出口（查单确认 / 支付回调）之后调它：已发货、有单号、尾款那笔还没登记成功 → 补登这一笔。
//   重复登记微信回 10060002，当成功处理，所以重复调用安全。从来没登记过发货（09-14 之前发的货）→ 两笔一起登记。
// 2026-10-15：导出给定时任务用（付款核对查到尾款已付 → 同样补登发货）。
export async function ensureBalanceShipped(order, req) {
  if (!order || (order.status !== 'shipped' && order.status !== 'delivered')) return order;
  const info = order.shippingInfo || {};
  const bal = order.balance || {};
  if (!info.trackingNo || bal.status !== 'paid' || !bal.tradeNo) return order;
  const prev = info.wx || null;
  if (prev && (prev.legs || []).some((l) => l.key === 'balance' && l.ok)) return order;
  const hasMain = !!(prev && (prev.legs || []).some((l) => l.key === 'main'));
  const now = await tellWechatShipped(order, { carrier: info.carrier, trackingNo: info.trackingNo, req, only: hasMain ? 'balance' : undefined });
  // 这一笔压根没发出去（找不到买家身份之类）也要落成一笔失败，否则合并后只剩预约金那笔「成功」，卡片又会说微信都收到了。
  if (hasMain && !(now.legs || []).length) now.legs = [{ key: 'balance', ok: false, errcode: now.errcode != null ? now.errcode : null, errmsg: now.errmsg || now.reason || '' }];
  return (await recordShippingWx(order.id, hasMain ? mergeShipWx(prev, now) : now)) || order;
}

// 小程序隐藏管理页 / api/orders/admin.js 的 op=ship 都复用本函数。
export async function handleOrderShip(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });

  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  const carrier = (body.carrier || '').trim();
  const trackingNo = (body.trackingNo || '').trim();
  if (!orderId || !carrier || !trackingNo) {
    return json(res, 400, { error: 'orderId, carrier, trackingNo required' });
  }

  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });

  const shipped = await markOrderShipped(orderId, { carrier, trackingNo });
  // 已经发过货的单（幂等）：以当初记下的快递公司 / 单号为准，别拿这次输入的去登记。
  const info = (shipped && shipped.shippingInfo) || {};
  let wx;
  try {
    wx = await tellWechatShipped(shipped || order, { carrier: info.carrier || carrier, trackingNo: info.trackingNo || trackingNo, req });
  } catch (e) {
    wx = { ok: false, errcode: null, errmsg: String((e && e.message) || e).slice(0, 120), at: new Date().toISOString(), legs: [] };
    console.warn('[order] ship: 告诉微信发货时出错（订单已标记发货）：', wx.errmsg);
  }
  const saved = await recordShippingWx(orderId, wx);
  const logistics = await bindWaybill(saved || shipped || order, { trackingNo: info.trackingNo || trackingNo, req });
  return json(res, 200, { ok: true, order: saved || shipped, wx, logistics });
}

// 后台「重新告诉微信」：已发货的单，用记下的快递公司 / 单号再登记一次（比如刚在云托管里放行了发货接口）。
export async function handleShipResync(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status !== 'shipped' && order.status !== 'delivered') return json(res, 409, { error: '这单还没发货' });
  const info = order.shippingInfo || {};
  if (!info.trackingNo) return json(res, 409, { error: '这单没有记下快递单号' });

  const wx = await tellWechatShipped(order, { carrier: info.carrier, trackingNo: info.trackingNo, req });
  const saved = await recordShippingWx(orderId, wx);
  // 运单还没绑给用户的（刚放行物流消息的路径 / 当初没有手机号）也趁这次补一下；已经绑上的不重复绑。
  const bound = !!(info.logistics && info.logistics.bound && order.waybillToken);
  const logistics = bound ? { bound: true } : await bindWaybill(saved || order, { trackingNo: info.trackingNo, req });
  return json(res, 200, { ok: true, order: saved || order, wx, logistics });
}

//   先向微信报备「测试订单」（报备后不再要求发货、不再催；**钱不会自动退**），再在我们这边归档 + 从买家列表收起。
//   报备没成功也照样收起——原因写在卡片上，可以去微信后台「发货信息管理 → 特殊发货报备」手动报。
export async function handleMarkTest(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (!canMarkTestOrder(order)) return json(res, 409, { error: '只有 ¥1 以内、已付款还没发货的单才能标成测试单' });

  const payment = await getSuccessfulPaymentForOrder(order.id);
  const tx = payment && payment.provider_trade_no && !/^dev_/.test(payment.provider_trade_no) ? payment.provider_trade_no : '';
  const r = await reportSpecialOrder({ orderId: tx || order.orderNo, type: 2, req });
  noteShip(r);
  const wx = { ok: !!r.ok, errcode: r.errcode != null ? r.errcode : null, errmsg: r.errmsg || r.reason || '', at: new Date().toISOString() };
  const saved = await markTestOrder(order.id, wx);
  if (!saved) return json(res, 409, { error: '这笔订单刚刚有了变化，刷新一下再试' });
  return json(res, 200, { ok: true, order: saved, wx });
}

//   真实结果改过来；另带回「待处理」有几条（页签上的数字）。
export async function handleOrderAdminList(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const status = (req.query?.status || '').toString().trim();
  const before = (req.query?.before || '').toString().trim();
  let orders = await listOrdersAdmin({ status: status || undefined, before: before || undefined });
  orders = await syncRefundingInList(orders, { max: 10, minIntervalMs: 30000 });
  let todoCount = 0;
  try { todoCount = await countOrdersAdminTodo(); } catch (e) { /* 数字拿不到不影响列表 */ }
  return json(res, 200, { orders, todoCount });
}

// 商家主动退款（后台「发起退款」/「重新退款」）：不限本人的单；已付 / 已发货 / 已收货都能退
//   （客服判断后的善意退款、收货后的质量问题）；自助入口已经没有了，用户只能申请。
// 有待处理的申请 → 顺手标成已同意。已在退款中但有笔没退成（部分退成 / 被拒 / 网络断过）→ 只重发那几笔。
export async function handleOrderAdminRefund(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });

  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });

  if (order.status === 'refunded') return json(res, 200, { ok: true, order, message: '该订单已退款' });
  if (['paid', 'shipped', 'delivered', 'refunding'].indexOf(order.status) < 0) {
    return json(res, 409, { error: '当前订单状态不支持退款' });
  }
  if ((order.aftersale || {}).status === 'pending') await approveAftersale(orderId);

  const reason = (body.reason || '').trim() || '商家退款';
  const result = await initiateRefund(order, reason);
  return json(res, 200, { ok: true, order: result });
}

export async function handleAlipayWebhookReq(req, res) {
  await ensureReady();
  const body = req.body && typeof req.body === 'object' ? req.body : await readJson(req);
  const order = await handleAlipayWebhook(body);
  if (!order) return res.status(200).send('failure');
  return res.status(200).send('success');
}

// 收货地址的「单独同意」（2026-10-18）：POST {accept:false} 只问状态（当前版本的文案 + 同意过没有）；POST {accept:true, version} 记下同意。
//   文案由服务端下发、前端照着渲染（lib/consent.js），前端拿着旧版本号来点同意 → 409，让它重新拉最新文案。
export async function handleConsent(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  if (body.accept === true) return json(res, 200, { ok: true, consent: await recordAddressConsent(userId, body.version) });
  return json(res, 200, { ok: true, consent: await consentStatus(userId) });
}

// 给已有的订单补 / 改收货地址（2026-10-18）：付过款还没给地址的老单、下单时没选的、发货前想改。需要先有单独同意的记录。
export async function handleOrderSetAddress(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const order = await setOrderReceiver(orderId, userId, { name: body.name, contact: body.contact, address: body.address });
  if (!order) return json(res, 404, { error: 'Order not found' });
  return json(res, 200, { ok: true, order });
}

// 官方「确认收货组件」要的交易单号（2026-10-18）：wx.openBusinessView weappOrderConfirm 的 extraData 要 transaction_id（微信支付单号），
//   前端没有它——订单 JSON 里本来就不放支付流水号。这里只给本人、已发货的单；组件回来后仍由 confirm-receipt(via:'wx') 在后台核一遍。
export async function handleConfirmInfo(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  if (order.status !== 'shipped') return json(res, 409, { error: order.status === 'delivered' ? '这笔订单已经确认收货了' : '订单还没到「已发货」状态' });
  const payment = await getSuccessfulPaymentForOrder(order.id);
  if (!payment || !payment.provider_trade_no) return json(res, 409, { error: '找不到这笔订单的支付记录，请联系客服' });
  return json(res, 200, { ok: true, transactionId: String(payment.provider_trade_no) });
}

// 订单详情里的「物流」一行（2026-10-18）：快递公司 + 单号 + 微信「物流消息」给的运单状态（已揽收 / 运输中 / 已签收…，官方只给状态码、没有逐站轨迹）。
//   只能看自己的单；运单没绑上（老单没有手机号 / 接口没放行）就只回快递公司和单号。状态缓存 5 分钟，不让用户反复点把微信的次数用光。
const LOGISTICS_CACHE_MS = 5 * 60 * 1000;
export async function handleOrderLogistics(req, res) {
  await ensureReady();
  const userId = await authUserId(req);
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const order = await getOrderForUser(orderId, userId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  const info = order.shippingInfo || {};
  if (order.status !== 'shipped' && order.status !== 'delivered') return json(res, 409, { error: '还没发货' });
  const out = { ok: true, carrier: info.carrier || '', trackingNo: info.trackingNo || '', bound: false, state: '', text: '' };
  const lg = info.logistics || {};
  const token = order.waybillToken; // 不可枚举：JSON 里没有它，只有后端代码读得到
  if (!(lg.bound && token)) return json(res, 200, out);
  out.bound = true;
  const fresh = lg.lastAt && Date.now() - Date.parse(lg.lastAt) < LOGISTICS_CACHE_MS;
  if (fresh && lg.lastState) { out.state = lg.lastState; out.text = lg.lastText || ''; return json(res, 200, out); }
  try {
    const openid = await getOpenidForUser(order.userId);
    const r = await queryFollowTrace({ waybillToken: token, openid, req });
    if (r.ok && r.state && r.state !== 'unknown') {
      out.state = r.state; out.text = r.text || '';
      try { await recordLogistics(order.id, { lastState: r.state, lastText: r.text || '', lastAt: new Date().toISOString() }); } catch (e) { /* 缓存没写上不影响这次回答 */ }
    } else if (lg.lastState) {
      out.state = lg.lastState; out.text = lg.lastText || ''; // 微信这次没答上，给上一次的
    }
  } catch (e) { console.warn('[order] logistics: 查运单状态出错：', e && e.message); }
  return json(res, 200, out);
}

// 后台「查一下物流」（2026-10-19）：和用户那条同一个来源（微信物流消息），但不走 5 分钟缓存、不要求本人——
//   运单没绑上的老单（没有 token）：查不了，如实说，不假装查过。
export async function handleLogisticsAdmin(req, res) {
  await ensureReady();
  if (!isAdminRequest(req)) return json(res, 403, { error: '无权限' });
  const body = await readJson(req);
  const orderId = (body.orderId || '').trim();
  if (!orderId) return json(res, 400, { error: 'orderId required' });
  const order = await getOrderById(orderId);
  if (!order) return json(res, 404, { error: 'Order not found' });
  const info = order.shippingInfo || {};
  if (!info.trackingNo) return json(res, 409, { error: '这一单还没填快递单号' });
  const lg = info.logistics || {};
  const token = order.waybillToken; // 不可枚举：JSON 里没有它，只有后端代码读得到
  const out = { ok: true, bound: !!(lg.bound && token), state: '', text: '', answered: false };
  if (!out.bound) return json(res, 200, Object.assign(out, { message: '这一单没绑上物流消息（老单或当时没绑成），查不了；可以直接用快递单号去快递官网查' }));
  try {
    const openid = await getOpenidForUser(order.userId);
    const r = await queryFollowTrace({ waybillToken: token, openid, req });
    if (r.ok && r.state && r.state !== 'unknown') {
      out.state = r.state; out.text = r.text || ''; out.answered = true;
      await recordLogistics(order.id, { lastState: r.state, lastText: r.text || '', lastAt: new Date().toISOString() });
    } else {
      out.state = lg.lastState || ''; out.text = lg.lastText || '';
      out.message = '微信这次没答上，稍后再试' + (out.text ? '（先给你上一次查到的：' + out.text + '）' : '');
    }
  } catch (e) {
    console.warn('[order] logistics-admin: 查运单状态出错：', e && e.message);
    out.message = '微信这次没答上，稍后再试';
  }
  out.order = await getOrderById(orderId);
  return json(res, 200, out);
}

export const ORDER_ACTIONS = {
  create: handleOrderCreate,
  pay: handleOrderPay,
  confirm: handleOrderConfirm,
  'confirm-dev': handleOrderConfirmDev,
  refund: handleOrderRefund,                      // 老入口：已改成「提交申请」，不再直接退钱
  ship: handleOrderShip,
  archive: handleOrderArchive,                    // 后台归档（只隐藏、不删数据）
  'balance-open': handleBalanceOpen,              // 客服生成尾款单
  'balance-pay': handleBalancePay,                // 用户付尾款（拿 JSAPI 参数）
  'balance-confirm': handleBalanceConfirm,        // 用户付完后查单确认
  cancel: handleOrderCancel,
  'confirm-receipt': handleOrderConfirmReceipt,   // 带 via:'wx' ＝微信官方确认收货组件回来，后台再 get_order 核一遍
  consent: handleConsent,                         // 收货地址的单独同意：问状态 / 记同意
  address: handleOrderSetAddress,                 // 给已有订单补 / 改收货地址（先要有同意记录）
  logistics: handleOrderLogistics,                // 订单详情的物流一行（运单状态）
  'logistics-admin': handleLogisticsAdmin,        // 管理员：马上问一次微信，查这一单快递到哪一步（不走缓存）
  'confirm-info': handleConfirmInfo,              // 官方确认收货组件要的微信支付单号（只给本人、已发货的单）
  delete: handleOrderHide,
  'aftersale-apply': handleAftersaleApply,        // 用户申请取消 / 退款
  'aftersale-withdraw': handleAftersaleWithdraw,  // 用户撤回申请
  'aftersale-approve': handleAftersaleApprove,    // 管理员：同意并退款
  'aftersale-reject': handleAftersaleReject,      // 管理员：不同意（必须写理由）
  'return-ship': handleReturnShip,                // 用户：无理由退货，填寄回的快递单号
  'return-received': handleReturnReceived,        // 管理员：确认收到寄回的货 → 退款
  'refund-sync': handleRefundSync,                // 管理员：马上问一次微信退款进度
  'ship-resync': handleShipResync,                // 管理员：已发货的单重新告诉微信
  'mark-test': handleMarkTest,                    // 管理员：这是测试单（报备微信 + 收起）
  'webhook-wechat': handleWechatWebhookReq,
  'webhook-alipay': handleAlipayWebhookReq,
};
