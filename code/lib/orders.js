import { sql } from './db.js';
import { hasAddressConsent, consentRequiredError, RETAIN_DAYS, ADDRESS_CONSENT } from './consent.js';
import { assertPayableProduct, getProduct } from './products.js';

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

export function generateOrderNo() {
  const d = new Date();
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `MM${date}${rand}`;
}

// 已退款 / 在退款 / 已取消的单上还挂着「待付」的尾款单 ＝ 09-19 之前退款时没作废的老数据（2026-09-19 · shop-1）。
//   对外一律按「已作废」给，**不改库**：已发布的 1.2.2 前端只看尾款自己的状态，看到 pending 就出「去付尾款」。
//   钱的路径不读这里：markBalancePaid / openBalance 读的是库里原样的行，作废前一刻付进来的钱照样记账。
function shownBalance(r) {
  const b = r.balance || {};
  if (b.status === 'pending' && ['refunding', 'refunded', 'canceled'].indexOf(r.status) >= 0) {
    return Object.assign({}, b, { status: 'void' });
  }
  return b;
}

function rowToOrder(r) {
  if (!r) return null;
  // 微信物流消息的 waybill_token（shipping_info.logistics.token）只给后端自己用：从对外的 shippingInfo 里拿掉，
  //   放在**不可枚举**的 order.waybillToken 上——代码里照常读，JSON 序列化（回给小程序 / 后台）时不会带出去。
  const si = Object.assign({}, r.shipping_info || {});
  let waybillToken = '';
  if (si.logistics && si.logistics.token) {
    waybillToken = String(si.logistics.token);
    si.logistics = Object.assign({}, si.logistics);
    delete si.logistics.token;
  }
  const order = {
    id: r.id,
    orderNo: r.order_no,
    userId: r.user_id,
    petId: r.pet_id,
    status: r.status,
    payType: r.pay_type,
    amountTotalCents: r.amount_total_cents,
    amountPaidCents: r.amount_paid_cents,
    currency: r.currency,
    productSku: r.product_sku,
    productSnapshot: r.product_snapshot,
    shipping: r.shipping,
    shippingInfo: si,
    refund: r.refund || {},
    aftersale: r.aftersale || {}, // 售后申请：用户申请取消/退款 → 商家同意或拒绝（见 lib/db.js 该列注释）
    balance: shownBalance(r),   // 尾款阶段（见 lib/db.js 该列注释）
    archivedAt: r.archived_at || null, // 后台归档时间（只影响后台列表可见性，不影响用户端）
    contact: r.contact,
    note: r.note,
    paidAt: r.paid_at,
    createdAt: r.created_at,
  };
  Object.defineProperty(order, 'waybillToken', { value: waybillToken, enumerable: false });
  return order;
}

function transitionError(msg) {
  const err = new Error(msg);
  err.status = 409;
  throw err;
}

// 退款条款（制作启动前可全额退）——存 order.note，结算页展示（M0 §1.5-4）
const REFUND_TERMS = '退款政策：预约金在开始制作前可申请全额退款；已开始制作后不退。';
// 数据落点：真机内测数据须全落境内（云托管+境内库）。切境内前(DATA_RESIDENCY!=='cn')
// 一律禁写真实地址/联系方式，绝不让真实中国 PII 进 Neon/Vercel（M0 §1.5-2）。
function dataResidencyCN() {
  return process.env.DATA_RESIDENCY === 'cn';
}
// （原来这里有个 PII_HOLD 占位串，境内库就绪前把姓名 / 电话 / 地址顶替掉；2026-10-18 起收货信息走「单独同意」后不再写占位串。
//   前端 utils/order-status.js 里仍认得它——线上留着的老单里可能还有，别删那边。）

function yuanLabel(cents) {
  return '¥' + String(Math.round(cents || 0) / 100).replace(/\.0+$/, '');
}

// 兼容旧单件（body.skuId）与新多件（body.items=[{skuId,qty,options}]）；金额一律后端从 products.js 算。
function resolveLineItems(body) {
  if (Array.isArray(body.items) && body.items.length) {
    return body.items.map((it) => {
      const product = assertPayableProduct(it.skuId); // leadOnly/无效 → 400 fail-closed
      const qty = Math.max(1, Math.min(99, parseInt(it.qty, 10) || 1));
      return { product, qty, options: it.options || {} };
    });
  }
  const product = assertPayableProduct(body.skuId);
  return [{ product, qty: 1, options: body.options || {} }];
}

// 待付款单付钱前再核一遍（2026-10-13 · 排 bug 6-1）：下单时核过在售，可待付款单从不过期——
//   10-04「商店大砍特砍」停售的手办 / 帽子 / 钥匙扣、老价 ¥49.9 的身份牌，那时候下的待付款单至今还能点「去付款」。
//   单里每一件：现在停售了（找不到 / leadOnly）→ 不收；单价和现在对不上 → 不收（让他按现价重下，别多收）。
//   老单没有 items 明细（只有首件 skuId，priceCents 是实收额、可能是预约金）→ 只核在售、不比价。回 null＝可以付。
export function payBlockOf(order) {
  const snap = (order && order.productSnapshot) || {};
  const items = Array.isArray(snap.items) && snap.items.length ? snap.items : [{ skuId: snap.skuId }];
  for (const it of items) {
    const p = getProduct(it && it.skuId);
    if (!p || p.leadOnly) return { code: 'discontinued', error: '这件已经停售了，这笔不用再付，取消就好' };
    if (typeof it.priceCents === 'number' && it.priceCents !== p.priceCents) {
      return { code: 'price_changed', error: '这件的价钱调整过了，取消这笔、按现在的价钱重新下一单就好' };
    }
  }
  return null;
}

// 收货信息校验（2026-10-18 · 小程序内收地址）：姓名 / 手机 / 地址三样缺一不可，长度有上限（chooseAddress 给的是省市区 + 详细地址）。
//   只做「收得下、看得懂」的校验，不替用户改写内容。控制字符一律去掉（后台一键复制、打快递单时别带进奇怪的字符）。
export function cleanReceiver({ name, contact, address } = {}) {
  const strip = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const n = strip(name);
  const c = strip(contact);
  const a = strip(address);
  const bad = (msg) => { const e = new Error(msg); e.status = 400; e.exposeCode = true; e.code = 'bad_receiver'; return e; };
  if (!n || n.length > 40) throw bad('收货人姓名要填一下（不超过 40 个字）');
  const digits = c.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 20 || c.length > 30 || /[^0-9+\-*()\s]/.test(c)) throw bad('手机号看起来不太对，重新选一下地址');
  if (a.length < 4 || a.length > 200) throw bad('收货地址要填完整（不超过 200 个字）');
  return { name: n, contact: c, address: a };
}

export async function createOrder(userId, body) {
  const lineItems = resolveLineItems(body);
  const orderNo = generateOrderNo();
  const rawContact = (body.contact || '').trim();
  const hasAddrInput = !!((body.name || '').trim() || (body.address || '').trim());
  // 🧾 判据是「这一单在小程序里收没收收货信息」，**不是**「是不是预约金单」。
  //    2026-08-19 踩过：名片牌改成标准品全款（没有 depositCents）后，掉进了下面这条"全款单必须填
  //    联系方式"的老规则，而结算页根本不收联系方式 → 名片牌一下单就 400。
  //    现在所有在小程序里下的单都走客服要地址（线上库在境外，不写真实 PII），所以：
  //      既没联系方式也没地址 = 走客服流程 → 合法，不要求 contact；
  //      只要填了姓名/地址（将来恢复站内直邮时），才要求联系方式配套。
  if (!rawContact && hasAddrInput) {
    const err = new Error('contact required');
    err.status = 400;
    throw err;
  }

  // 押金类（deposit=预约金，语义=部分付款）不与全额件混单——混算金额易错，要求单独下单。
  if (lineItems.length > 1 && lineItems.some((li) => li.product.payType === 'deposit')) {
    const err = new Error('预约金商品请单独下单：每件的预约金和尾款都要单独跟客服对，混在一单里算不清');
    err.status = 400;
    throw err;
  }

  // 金额服务端权威：忽略任何客户端传入的金额（M0 §1.5-3）。
  // 🧾 预约金模式（2026-08-18）：有 depositCents 的商品，用户这一笔**只扣预约金**，尾款由客服在微信里收。
  //    没有 depositCents 的（历史全款商品）仍按 priceCents 收，行为不变。
  const chargeOf = (prod) => (typeof prod.depositCents === 'number' ? prod.depositCents : prod.priceCents);
  const amountCents = lineItems.reduce((s, li) => s + chargeOf(li.product) * li.qty, 0);
  // 总价与尾款只用于展示（订单页写「总价 ¥399 · 已付预约金 ¥99 · 尾款 ¥300 由客服确认」），不参与收款。
  const totalCents = lineItems.reduce((s, li) => s + li.product.priceCents * li.qty, 0);
  const balanceCents = Math.max(0, totalCents - amountCents);
  const totalQty = lineItems.reduce((s, li) => s + li.qty, 0);
  const first = lineItems[0].product;
  const isSingle = lineItems.length === 1;
  const payType = isSingle ? first.payType : 'full';
  // 全部虚拟才可付款后自动按「无需物流」录发货；含实物 → false，须真寄后录真单号（防虚假发货）。
  const allVirtual = lineItems.every((li) => !!li.product.virtual);

  const itemsSnap = lineItems.map((li) => ({
    skuId: li.product.id,
    name: li.product.name,
    priceCents: li.product.priceCents,
    depositCents: typeof li.product.depositCents === 'number' ? li.product.depositCents : null,
    priceLabel: li.product.priceLabel,
    virtual: !!li.product.virtual,
    qty: li.qty,
    options: li.options || {},
  }));

  const snapshot = {
    skuId: first.id, // 兼容旧字段：单件=该件、多件=首件（列表/详情取图兜底用）
    name: isSingle ? first.name : `${first.name} 等 ${totalQty} 件`,
    priceCents: amountCents,        // ＝这一单实际收的钱（预约金单＝预约金）
    priceLabel: yuanLabel(amountCents),
    // 展示用三件套：订单页要能说清「总价多少、已付多少、还差多少」，否则用户看到 ¥99 会以为手办只要 99。
    totalCents,                     // 商品总价
    depositCents: payType === 'deposit' ? amountCents : null, // 已付的预约金
    balanceCents,                   // 尾款（由客服在微信里收）
    payType,
    virtual: allVirtual,
    items: itemsSnap, // 多件明细（单件时也存，统一结构）
    options: body.options || {}, // 整单级备注（如刻字），兼容旧单件
    cardUrl: body.cardUrl || null,
    petName: body.petName || null,
  };

  // 切境内前禁写真实 PII（M0 §1.5-2）
  const inCN = dataResidencyCN();

  // 🔴 收货信息进库的闸（2026-10-18 改）。以前这里是「DATA_RESIDENCY!=='cn' 就 503」：线上库在境外，真实姓名 / 电话 / 地址写进去＝个人信息出境。
  //    现在改成：写收货信息之前，这个人必须对「当前这一版」说明单独点过同意（lib/consent.js；个保法第 39 条），没点过回 428 让前端弹窗。
  //    ⚠️ 不要为了放行去把 DATA_RESIDENCY 设成 cn——境内库没迁，那是谎报，不是合规（08-27 更正注释同此意）。
  //    不写收货信息的单（预约金老单、意向登记）完全不受影响。
  const recvIn = { name: body.name, contact: rawContact, address: body.address };
  const willWritePII = !!(rawContact || (body.name || '').trim() || (body.address || '').trim());
  let receiver = null;
  if (willWritePII) {
    receiver = cleanReceiver(recvIn);
    if (!inCN && !(await hasAddressConsent(userId))) throw consentRequiredError();
  }

  // 没收收货信息的单（预约金老单、意向登记）→ 落成干净的空值：展示层的 hasShipping 判定为 false，整张收货卡不渲染。
  // contact 列是 NOT NULL，所以用空串而不是 null。
  const contact = receiver ? receiver.contact : '';
  const shipping = receiver
    ? Object.assign({ name: receiver.name, address: receiver.address }, inCN ? {} : { consent: { kind: ADDRESS_CONSENT.kind, version: ADDRESS_CONSENT.version } })
    : { name: '', address: '' };
  // 非境内：note 只留静态退款条款，剥离用户自由文本(body.note 可能含手机号/地址等 PII)（M0 §1.5-2）
  const note = inCN
    ? [REFUND_TERMS, (body.note || '').trim()].filter(Boolean).join(' ')
    : REFUND_TERMS;

  // 单上挂的宠物必须是下单人自己的（排 bug 顺带 · 2026-10-13）：以前 body.petId 原样落库——
  //   拿别人家宠物的 id 下一张不付款的单，对方交接就卡住（lib/pet-transfer.js：有没结的单不许交接）。
  //   不是自己的就不挂（身份牌单本来也不需要选宠物），单照常下，不报错。
  let petId = null;
  if (body.petId) {
    const { rows: own } = await sql`SELECT 1 FROM pets WHERE id = ${String(body.petId)} AND owner_id = ${userId}::uuid LIMIT 1`;
    if (own.length) petId = String(body.petId);
  }
  const { rows } = await sql`
    INSERT INTO orders (
      order_no, user_id, pet_id, status, pay_type,
      amount_total_cents, amount_paid_cents, currency,
      product_sku, product_snapshot, shipping, contact, note
    ) VALUES (
      ${orderNo},
      ${userId},
      ${petId},
      'pending_pay',
      ${payType},
      ${amountCents},
      0,
      'CNY',
      ${first.id},
      ${JSON.stringify(snapshot)}::jsonb,
      ${JSON.stringify(shipping)}::jsonb,
      ${contact},
      ${note}
    )
    RETURNING *
  `;

  return rowToOrder(rows[0]);
}

export async function getOrderById(orderId) {
  const { rows } = await sql`
    SELECT * FROM orders WHERE id = ${orderId}::uuid LIMIT 1
  `;
  return rowToOrder(rows[0]);
}

export async function getOrderForUser(orderId, userId) {
  const { rows } = await sql`
    SELECT * FROM orders
    WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid
    LIMIT 1
  `;
  return rowToOrder(rows[0]);
}

// 按订单号查（本人）：订单详情页深链带的是 orderNo（微信账单深链参数 order_num 同形），
// 不必让前端先拉列表再本地过滤。
export async function getOrderForUserByOrderNo(orderNo, userId) {
  const { rows } = await sql`
    SELECT * FROM orders
    WHERE order_no = ${orderNo} AND user_id = ${userId}::uuid
    LIMIT 1
  `;
  return rowToOrder(rows[0]);
}

// T-ORD：用户自己的订单列表排除「已删除(隐藏)」的（真实记录仍在，只是这里不返回）。
export async function listOrdersByUser(userId) {
  const { rows } = await sql`
    SELECT * FROM orders
    WHERE user_id = ${userId}::uuid AND (hidden_by_user IS NOT TRUE)
    ORDER BY created_at DESC
    LIMIT 50
  `;
  return rows.map(rowToOrder);
}

// before=上一页最后一条 created_at（ISO 字符串），用于翻页；不传则第一页。
export async function listOrdersAdmin({ status, before, limit } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
  let rows;
  //   或者退款没退成、只退成一半、微信说退款异常。后台默认先看这一页。条件与 countOrdersAdminTodo 同一份。
  // 2026-09-19（shop-5）：再加一种——尾款实收和定的数对不上 / 同一笔尾款收了两次（balance.flag，见 markBalancePaid）。
  if (status === 'todo') {
    ({ rows } = before
      ? await sql`SELECT * FROM orders WHERE archived_at IS NULL AND created_at < ${before}
                    AND (COALESCE(aftersale->>'status', '') = 'pending' OR (COALESCE(aftersale->>'status', '') = 'returning' AND COALESCE(aftersale->>'returnStage', '') = 'shipped') OR COALESCE(refund->>'status', '') IN ('failed', 'partial', 'abnormal')
                         OR COALESCE(balance->>'flag', '') <> '')
                  ORDER BY created_at DESC LIMIT ${lim}`
      : await sql`SELECT * FROM orders WHERE archived_at IS NULL
                    AND (COALESCE(aftersale->>'status', '') = 'pending' OR (COALESCE(aftersale->>'status', '') = 'returning' AND COALESCE(aftersale->>'returnStage', '') = 'shipped') OR COALESCE(refund->>'status', '') IN ('failed', 'partial', 'abnormal')
                         OR COALESCE(balance->>'flag', '') <> '')
                  ORDER BY created_at DESC LIMIT ${lim}`);
    return rows.map(rowToOrder);
  }
  // status='archived' 是个伪状态：不是订单状态机里的值，而是「只看已归档的」。
  // 其余所有查询都排除已归档，否则归档等于没做。
  if (status === 'archived') {
    ({ rows } = before
      ? await sql`SELECT * FROM orders WHERE archived_at IS NOT NULL AND created_at < ${before} ORDER BY created_at DESC LIMIT ${lim}`
      : await sql`SELECT * FROM orders WHERE archived_at IS NOT NULL ORDER BY created_at DESC LIMIT ${lim}`);
    return rows.map(rowToOrder);
  }
  if (status && before) {
    ({ rows } = await sql`
      SELECT * FROM orders WHERE status = ${status} AND created_at < ${before} AND archived_at IS NULL
      ORDER BY created_at DESC LIMIT ${lim}
    `);
  } else if (status) {
    ({ rows } = await sql`
      SELECT * FROM orders WHERE status = ${status} AND archived_at IS NULL
      ORDER BY created_at DESC LIMIT ${lim}
    `);
  } else if (before) {
    ({ rows } = await sql`
      SELECT * FROM orders WHERE created_at < ${before} AND archived_at IS NULL
      ORDER BY created_at DESC LIMIT ${lim}
    `);
  } else {
    ({ rows } = await sql`
      SELECT * FROM orders WHERE archived_at IS NULL ORDER BY created_at DESC LIMIT ${lim}
    `);
  }
  return rows.map(rowToOrder);
}

// 后台归档／取消归档。**只改一个时间戳，不动订单任何其它字段，更不删行。**
export async function archiveOrderAdmin(orderId, on = true) {
  const { rows } = await sql`
    UPDATE orders SET archived_at = ${on ? new Date().toISOString() : null}
    WHERE id = ${orderId}::uuid RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : null;
}

export async function markOrderPaid(orderId, { channel, providerTradeNo, amountCents }) {
  const { rows: pending } = await sql`
    SELECT amount_total_cents FROM orders WHERE id = ${orderId}::uuid LIMIT 1
  `;
  const orderTotal = pending[0]?.amount_total_cents;
  if (orderTotal == null) return null;
  // 金额断言：回调金额必须 == 订单金额，防伪造/少付回调把订单标记已付（M0 §1.5-5）
  if (amountCents != null && Math.round(amountCents) !== orderTotal) {
    const err = new Error(`paid amount mismatch: callback=${amountCents} order=${orderTotal}`);
    err.status = 400;
    throw err;
  }
  const paid = orderTotal;
  const { rows } = await sql`
    UPDATE orders SET
      status = 'paid',
      amount_paid_cents = ${paid},
      paid_at = now()
    WHERE id = ${orderId}::uuid AND status = 'pending_pay'
    RETURNING *
  `;
  if (!rows.length) return null;

  await sql`
    INSERT INTO payments (order_id, provider, provider_trade_no, amount_cents, status)
    VALUES (${orderId}::uuid, ${channel}, ${providerTradeNo || null}, ${paid}, 'success')
  `;

  return rowToOrder(rows[0]);
}

export async function insertPendingPayment(orderId, channel, amountCents) {
  const { rows } = await sql`
    INSERT INTO payments (order_id, provider, amount_cents, status)
    VALUES (${orderId}::uuid, ${channel}, ${amountCents}, 'pending')
    RETURNING id
  `;
  return rows[0]?.id;
}

export async function getSuccessfulPaymentForOrder(orderId) {
  const { rows } = await sql`
    SELECT * FROM payments WHERE order_id = ${orderId}::uuid AND status = 'success'
    ORDER BY created_at DESC LIMIT 1
  `;
  return rows[0] || null;
}

// 实物发货录入：paid → shipped。幂等：已 shipped 直接返回当前行（不重复流转/不覆盖已录单号）。
// ── 尾款阶段（2026-08-19 预约金模式）─────────────────────────────────────────
// 流程：用户付预约金(status=paid) → 客服确认款式后在后台「生成尾款单」(openBalance)
//      → 用户在小程序里付掉(markBalancePaid) → 客服真寄出后录快递单号(markOrderShipped)。
//
// ⚠️ 为什么尾款不新建一张订单：用户在「我的订单」里应该只看到**一笔**单的两个阶段，
//    新建第二张会让人以为被重复收费。但微信侧 out_trade_no 必须唯一，所以尾款走
//    `<订单号>B` 这个独立商户单号（见 lib/payments.js balanceOutTradeNo）。

// 客服发起尾款单。cents 由调用方（管理员接口）给，因为客服可能跟用户谈了差价/加运费；
// 但**必须是正整数**且不超过一个合理上限，避免手滑多打一个 0 收到天价。
// 2026-09-19（shop-5）：outTradeNo / retired 由调用方（handleBalanceOpen）在微信那边把旧付款单收掉之后给——
//   改价前用户点过「去付尾款」，微信那边就有一张按旧金额开的付款单；同一个商户单号换金额再下单微信一定拒，
//   所以改价要换一个新单号（`-B2`、`-B3`…，见 lib/payments.js），旧的记进 retired 留底。
export async function openBalance(orderId, { cents, note, outTradeNo, retired } = {}) {
  const amount = Math.round(Number(cents));
  if (!Number.isFinite(amount) || amount <= 0) {
    const err = new Error('尾款金额必须是大于 0 的整数（单位：分）');
    err.status = 400;
    throw err;
  }
  if (amount > 2000000) { // ¥20000 上限：纯防手滑，我们最贵的商品也就 ¥399
    const err = new Error('尾款金额超出上限，请确认是否多打了 0');
    err.status = 400;
    throw err;
  }
  const { rows } = await sql`SELECT * FROM orders WHERE id = ${orderId}::uuid LIMIT 1`;
  if (!rows.length) return null;
  const order = rows[0];
  // 只有「已付预约金」的单才能发起尾款：未付款的还没确认意向，已发货/已退款的没有意义。
  if (order.status !== 'paid') {
    transitionError('只有已付预约金的订单才能生成尾款单（当前：' + order.status + '）');
  }
  const cur = order.balance || {};
  if (cur.status === 'paid') {
    transitionError('这一单的尾款已经付过了');
  }
  // 幂等：已经开过但还没付 → 允许改金额（客服谈了新价），不报错。
  // 沿用的单号 / 留底（2026-09-19 · shop-5）：没换单号时，「点过付款」的记号也要留着（下次改价还得先收旧单）。
  const sameNo = !outTradeNo || outTradeNo === cur.outTradeNo;
  const retiredList = (Array.isArray(cur.retired) ? cur.retired : []).concat(retired ? [retired] : []).slice(-10);
  const balance = {
    cents: amount,
    status: 'pending',
    note: String(note || '').slice(0, 200),
    openedAt: new Date().toISOString(),
    // 第一次开的记上单号（默认 `<订单号>-B`，与 lib/payments.js balanceOutTradeNo 同形）：有单号没 prepayAt ＝ 确定没点过付款；
    //   09-19 之前开的老尾款单没有这个字段 ＝ 不知道点没点过，改价 / 退款时要先去微信那边问一下——
    //   所以老单只改备注时别顺手补上单号，否则就把「不知道」写成了「确定没点过」。
    outTradeNo: outTradeNo || cur.outTradeNo || (cur.status ? undefined : `${order.order_no}-B`),
    prepayAt: sameNo && (cur.status === 'pending' || cur.status === 'void') ? (cur.prepayAt || undefined) : undefined,
    retired: retiredList.length ? retiredList : undefined,
  };
  // 🔴 只在「读到的尾款没变」时写（2026-09-19）：原来无条件覆盖——用户恰好在客服改价的那一刻付完，
  //   这里会把刚记上的「已付」盖回「待付」，钱到了记录却没了。
  const { rows: out } = await sql`
    UPDATE orders SET balance = ${JSON.stringify(balance)}::jsonb
    WHERE id = ${orderId}::uuid AND status = 'paid'
      AND COALESCE(balance, '{}'::jsonb) = ${JSON.stringify(cur)}::jsonb
    RETURNING *
  `;
  if (!out.length) transitionError('这一单的尾款刚刚有了变化，刷新一下再试');
  return rowToOrder(out[0]);
}

// 尾款字段的条件更新：读到的 balance 原样没变才写，并发下被别人抢先改了就返回 null（调用方重读再判断）。
export async function updateBalanceIf(orderId, cur, next) {
  const { rows } = await sql`
    UPDATE orders SET balance = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND COALESCE(balance, '{}'::jsonb) = ${JSON.stringify(cur || {})}::jsonb
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : null;
}

// 尾款支付成功（查单/回调确认后调用）。outTradeNo＝这笔钱付在哪个商户单号上（`<订单号>-B` / `-B2`…），退款要退到它。
// 🧾 2026-09-19 重写（shop-1 / shop-5）：钱只要是微信验过签 / 查单查到的，就**一律照实记账**，再看要不要打进后台「待处理」——
//   原来有三种情况会把到账的钱丢掉（回调抛错、微信一直重发、库里没记，只能去商户平台手动对）：
//   ① 订单已经退款了，用户又付了尾款（退款前一刻打开的付款单）→ 照记，并在退款清单里补一笔「还没退」的尾款，
//      订单回到「退款中 · 只退成一部分」，后台点「重新退款」就能退掉。**不自动退**：回调会重发，自动退有循环退款的风险。
//   ② 实收金额和现在定的尾款对不上（客服改价前开的旧付款单被付了）→ 照记实收，flag='amount_mismatch' 进「待处理」。
//      原来这里的金额断言防的是「付 ¥1 冒充付清」；可这些商户单号只有我们自己的后端会下单，金额也只可能是我们某一刻定的数，
//      对不上说明是旧价，丢掉它比记下来危险得多。
//   ③ 已经付清了，又来一笔**不同交易号**的尾款 → 不能当重复回调吞掉：记进 extra、flag='duplicate'，要去商户平台退掉多收的。
//   （②③ 按现在的流程走不到：换单号之前旧单一定先在微信那边关掉。是给上线前开出去的老付款单兜底。）
// 并发：回调和查单可能同时到、退款也可能同时在改 → 按「读到的原样」做条件更新，没抢到就重读再来（最多 4 次）。
export async function markBalancePaid(orderId, { tradeNo, amountCents, outTradeNo } = {}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { rows } = await sql`SELECT * FROM orders WHERE id = ${orderId}::uuid LIMIT 1`;
    if (!rows.length) return null;
    const order = rows[0];
    const cur = order.balance || {};
    const now = new Date().toISOString();
    const got = amountCents != null ? Math.round(amountCents) : Math.round(Number(cur.cents) || 0);

    if (cur.status === 'paid') {
      // 幂等：同一笔交易的重复回调 / 查单直接返回，不重复流转。
      const extra = Array.isArray(cur.extra) ? cur.extra : [];
      if (!tradeNo || !cur.tradeNo || tradeNo === cur.tradeNo || extra.some((x) => x.tradeNo === tradeNo)) return rowToOrder(order);
      console.error('[balance] 同一张单的尾款又收到一笔不同交易号的钱，记进待处理 orderNo=', order.order_no, 'cents=', got);
      const dup = Object.assign({}, cur, {
        flag: 'duplicate',
        extra: extra.concat([{ tradeNo, outTradeNo: outTradeNo || '', cents: got, at: now }]),
      });
      const saved = await updateBalanceIf(orderId, cur, dup);
      if (saved) return saved;
      continue;
    }
    // void＝退款时作废的尾款单（见 markOrderRefunding）；作废前一刻打开的付款单仍可能付进来，照样要记。
    if (cur.status !== 'pending' && cur.status !== 'void') {
      transitionError('这一单还没有生成尾款单');
    }
    const mismatch = got !== Math.round(Number(cur.cents) || 0);
    if (mismatch) console.warn('[balance] 尾款实收和定的数对不上，照实记账并进待处理 orderNo=', order.order_no, 'paid=', got, 'expected=', cur.cents);
    const paidNo = outTradeNo || cur.outTradeNo || `${order.order_no}-B`;
    const balance = Object.assign({}, cur, {
      status: 'paid',
      paidAt: now,
      tradeNo: tradeNo || '',
      paidCents: got,
      paidOutTradeNo: paidNo,
    }, mismatch ? { flag: 'amount_mismatch' } : {});

    const late = order.status === 'refunding' || order.status === 'refunded';
    let out;
    if (!late) {
      // amount_paid_cents 累加上尾款，这样订单的「实收合计」是对的（对账、退款都看它）。
      ({ rows: out } = await sql`
        UPDATE orders SET
          balance = ${JSON.stringify(balance)}::jsonb,
          amount_paid_cents = amount_paid_cents + ${got}
        WHERE id = ${orderId}::uuid AND status = ${order.status}
          AND COALESCE(balance, '{}'::jsonb) = ${JSON.stringify(cur)}::jsonb
        RETURNING *
      `);
    } else {
      // ① 退款之后才到的尾款：退款清单补一笔 FAILED（code=LATE_BALANCE）的尾款——
      //   记成 FAILED 而不是 PENDING：不会被「主动核对」拿去问微信（微信那边根本还没有这笔退款），
      //   整单算「只退成一部分」进「待处理」，后台「重新退款」会把它当成可重发的一笔发出去。
      const refund = order.refund || {};
      const legs = legsOfRefund(refund, order.order_no, order.amount_total_cents);
      const yuanTxt = String(got / 100).replace(/\.0+$/, '');
      legs.push({
        key: legs.some((l) => l.key === 'balance') ? 'balance2' : 'balance',
        outTradeNo: paidNo,
        outRefundNo: `RF${order.order_no}B${Date.now().toString(36).toUpperCase()}`,
        amountCents: got,
        totalCents: got,
        status: 'FAILED',
        refundId: null,
        error: `退款之后又收到一笔尾款 ¥${yuanTxt}，这笔还没退`,
        code: 'LATE_BALANCE',
        at: now,
      });
      const nextRefund = Object.assign({}, refund, {
        status: summarizeRefundLegs(legs),
        legs,
        amountCents: (Number(refund.amountCents) || 0) + got,
        error: `退款之后又收到一笔尾款 ¥${yuanTxt}，这笔还没退`,
        errorCode: 'LATE_BALANCE',
        outRefundNo: refund.outRefundNo || legs[0].outRefundNo,
        updatedAt: now,
      });
      console.warn('[balance] 订单已在退款 / 已退款，又收到尾款：照记，进待处理等管理员点「重新退款」orderNo=', order.order_no, 'cents=', got);
      ({ rows: out } = await sql`
        UPDATE orders SET
          balance = ${JSON.stringify(balance)}::jsonb,
          amount_paid_cents = amount_paid_cents + ${got},
          status = 'refunding',
          refund = ${JSON.stringify(nextRefund)}::jsonb
        WHERE id = ${orderId}::uuid AND status = ${order.status}
          AND COALESCE(balance, '{}'::jsonb) = ${JSON.stringify(cur)}::jsonb
          AND COALESCE(refund, '{}'::jsonb) = ${JSON.stringify(refund)}::jsonb
        RETURNING *
      `);
    }
    if (out.length) return rowToOrder(out[0]);
    // 没抢到（另一个回调 / 退款刚改过这单）→ 重读再判断；另一个回调已经记上的话，下一轮会走上面的幂等返回。
  }
  // 4 次都没抢到（极少见）：不能把没记上的单当结果交回去——回调会照常回 200、微信就不再重发，这笔钱就漏记了。
  //   抛错 → 回调回 500、微信过一会儿重发；查单确认那边用户会看到「确认中」、再查一次（2026-09-19 复核补）。
  const err = new Error('尾款记账这一下没写进去，稍后会再试');
  err.status = 503;
  throw err;
}

export async function markOrderShipped(orderId, { carrier, trackingNo }) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (order.status === 'shipped' || order.status === 'delivered') return order; // 幂等
  if (order.status !== 'paid') transitionError(`Order status '${order.status}' cannot transition to shipped`);

  const shippingInfo = { carrier: carrier || '', trackingNo: trackingNo || '', shippedAt: new Date().toISOString() };
  const { rows } = await sql`
    UPDATE orders SET status = 'shipped', shipping_info = ${JSON.stringify(shippingInfo)}::jsonb
    WHERE id = ${orderId}::uuid AND status = 'paid'
    RETURNING *
  `;
  return rowToOrder(rows[0]) || order;
}

// pending_pay → canceled（用户不想买了，主动取消未支付订单；一旦已支付走退款流程，不能再走这条）。幂等。
export async function markOrderCanceled(orderId) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (order.status === 'canceled') return order; // 幂等
  if (order.status !== 'pending_pay') transitionError(`Order status '${order.status}' cannot be canceled directly（已支付请走退款）`);

  const { rows } = await sql`
    UPDATE orders SET status = 'canceled'
    WHERE id = ${orderId}::uuid AND status = 'pending_pay'
    RETURNING *
  `;
  return rowToOrder(rows[0]) || order;
}

// shipped → delivered。by：谁让它变的——'user'（老的我们自己的确认按钮）/ 'wx'（微信官方确认收货组件，后台 get_order 核过）/ 'auto'（发货满 AUTO_RECEIVE_DAYS 天自动）。
//   deliveredAt 记进 shipping_info（不加列）：到期清除收货信息的定时任务按它算「订单到终态多久了」。
export async function markOrderDelivered(orderId, { by = 'user' } = {}) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (order.status === 'delivered') return order; // 幂等
  if (order.status !== 'shipped') transitionError(`Order status '${order.status}' cannot transition to delivered`);

  const patch = JSON.stringify({ deliveredAt: new Date().toISOString(), deliveredBy: by });
  const { rows } = await sql`
    UPDATE orders SET status = 'delivered', shipping_info = COALESCE(shipping_info, '{}'::jsonb) || ${patch}::jsonb
    WHERE id = ${orderId}::uuid AND status = 'shipped'
    RETURNING *
  `;
  return rowToOrder(rows[0]) || order;
}

// 发货满多少天自动算「已收货」：与微信同一天——微信对快递物流的规则是「用户不点确认收货＝发货后第 10 天系统自动确认并结算」
// （《商家自营类小程序运营规范》1.5.1）。我们自己的状态跟着走，用户订单详情里也写这一句。
export const AUTO_RECEIVE_DAYS = 10;

// 物流消息的绑定结果 / 运单状态缓存（2026-10-18）：写进 shipping_info.logistics，**只传变化的字段**（SQL 里和原来的合并，别把 token 弄丢）。
//   里面有微信给的 waybill_token——只存在库里、不回给前端：rowToOrder 把它挪到不可枚举的 order.waybillToken 上，
//   handleOrderLogistics 代查，后台卡片拿到的是去掉 token 的摘要。
export async function recordLogistics(orderId, patch) {
  const p = JSON.stringify(patch || {});
  const { rows } = await sql`
    UPDATE orders SET shipping_info = COALESCE(shipping_info, '{}'::jsonb)
      || jsonb_build_object('logistics', COALESCE(shipping_info->'logistics', '{}'::jsonb) || ${p}::jsonb)
    WHERE id = ${orderId}::uuid
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : null;
}

// 给定时任务用：把「已发货、满 N 天、没有在等处理的售后申请」的单转成已收货。每次最多处理 limit 张，返回处理了几张。
export async function autoDeliverShipped({ days = AUTO_RECEIVE_DAYS, limit = 100 } = {}) {
  const d = Math.max(1, Math.floor(Number(days) || AUTO_RECEIVE_DAYS));
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const patch = JSON.stringify({ deliveredAt: new Date().toISOString(), deliveredBy: 'auto' });
  const { rows } = await sql`
    UPDATE orders SET status = 'delivered', shipping_info = COALESCE(shipping_info, '{}'::jsonb) || ${patch}::jsonb
    WHERE id IN (
      SELECT id FROM orders
      WHERE status = 'shipped'
        AND NULLIF(shipping_info->>'shippedAt', '') IS NOT NULL
        AND (shipping_info->>'shippedAt')::timestamptz <= now() - (${d}::int * INTERVAL '1 day')
        AND COALESCE(aftersale->>'status', '') NOT IN ('pending', 'returning')
      ORDER BY (shipping_info->>'shippedAt')::timestamptz ASC
      LIMIT ${lim}
    ) AND status = 'shipped'
    RETURNING id
  `;
  return rows.length;
}

// 到期清除收货信息（2026-10-18）：隐私说明里写了「订单完成、退款或取消后保留 RETAIN_DAYS 天，到期自动清除」，这里就是兑现那句话的地方。
//   「订单到终态」的时间：已收货＝shipping_info.deliveredAt（老单没有就用发货时间）；已退款＝refund.refundedAt；已取消＝下单时间。
//   只清姓名 / 电话 / 地址（shipping 换成带 purgedAt 的空壳、contact 置空串）；订单、金额、交易号照旧——会计凭证类要按法律期限保存。
//   不碰：退款中、还有在等处理的售后申请、已经是空的。每次最多处理 limit 张，返回清了几张。
export async function purgeOrderReceivers({ days = RETAIN_DAYS, limit = 200 } = {}) {
  const d = Math.max(1, Math.floor(Number(days) || RETAIN_DAYS));
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const marker = JSON.stringify({ name: '', address: '', purgedAt: new Date().toISOString() });
  const { rows } = await sql`
    UPDATE orders SET shipping = ${marker}::jsonb, contact = ''
    WHERE id IN (
      SELECT id FROM orders
      WHERE status IN ('delivered', 'refunded', 'canceled')
        AND COALESCE(aftersale->>'status', '') NOT IN ('pending', 'returning')
        AND (contact <> '' OR COALESCE(shipping->>'name', '') <> '' OR COALESCE(shipping->>'address', '') <> '')
        AND (
          CASE status
            WHEN 'delivered' THEN COALESCE(NULLIF(shipping_info->>'deliveredAt', '')::timestamptz, NULLIF(shipping_info->>'shippedAt', '')::timestamptz, paid_at, created_at)
            WHEN 'refunded'  THEN COALESCE(NULLIF(refund->>'refundedAt', '')::timestamptz, paid_at, created_at)
            ELSE created_at
          END
        ) <= now() - (${d}::int * INTERVAL '1 day')
      LIMIT ${lim}
    )
    RETURNING id
  `;
  return rows.length;
}

// 给已经有的订单补 / 改收货地址（2026-10-18）：付过款还没给地址的老单、下单时没选的、发货前想改地址。
//   只允许「待付款 / 已付款、还没发货」的本人单；同样要先有单独同意的记录（库在境外）。
export async function setOrderReceiver(orderId, userId, input) {
  const order = await getOrderForUser(orderId, userId);
  if (!order) return null;
  if (order.status !== 'pending_pay' && order.status !== 'paid') {
    const err = new Error(order.status === 'shipped' || order.status === 'delivered' ? '已经发货了，地址改不了啦，需要的话联系客服' : '这笔订单现在改不了收货地址');
    err.status = 409;
    throw err;
  }
  if (order.productSnapshot && order.productSnapshot.virtual) {
    const err = new Error('数字商品不需要收货地址');
    err.status = 409;
    throw err;
  }
  const receiver = cleanReceiver(input);
  const inCN = dataResidencyCN();
  if (!inCN && !(await hasAddressConsent(userId))) throw consentRequiredError();
  const shipping = Object.assign({ name: receiver.name, address: receiver.address }, inCN ? {} : { consent: { kind: ADDRESS_CONSENT.kind, version: ADDRESS_CONSENT.version } });
  const { rows } = await sql`
    UPDATE orders SET shipping = ${JSON.stringify(shipping)}::jsonb, contact = ${receiver.contact}
    WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid AND status IN ('pending_pay', 'paid')
    RETURNING *
  `;
  if (!rows.length) {
    const err = new Error('这笔订单刚刚有了变化，刷新看看');
    err.status = 409;
    throw err;
  }
  return rowToOrder(rows[0]);
}

// 一张单可能对应**两笔**微信交易：付款 / 预约金（商户单号＝订单号）＋ 尾款（`<订单号>-B`，见 lib/payments.js）。
//   原来退款只认订单号那一笔，付过尾款的单会少退尾款、却把整单标成「已退款」。现在 refund 里记一张「笔」的清单：
//   legs = [{ key:'main'|'balance', outTradeNo, outRefundNo, amountCents, totalCents, status, refundId, error, code, at }]
//   每笔的状态：PENDING 还没发 / PROCESSING 微信处理中 / SUCCESS 退好了 / ABNORMAL 微信说退款异常（要去商户平台手动处理）/
//              CLOSED 微信关掉了 / FAILED 微信明确拒绝（没建退款单，可以重发）/ UNKNOWN 网络断了、不确定微信收没收到。
// 整单（refund.status）：全部 SUCCESS → refunded；一笔都没被微信受理 → failed（订单回到退款前的状态，可重新发起）；
//   有笔 ABNORMAL → abnormal；有退成的也有被拒的 → partial；其余 → refunding。后三种订单都还停在 refunding。
// 老单（09-14 之前发起的）refund 里没有 legs、只有 outRefundNo → 当成只有一笔 main 读（legsOfRefund）。
const LEG_ACCEPTED = ['SUCCESS', 'PROCESSING', 'ABNORMAL', 'UNKNOWN'];

export function legsOfRefund(refund, orderNo, amountTotalCents) {
  const r = refund || {};
  if (Array.isArray(r.legs) && r.legs.length) return r.legs.map((l) => Object.assign({}, l));
  if (!r.outRefundNo) return [];
  const legacy = r.status === 'refunded' ? 'SUCCESS' : (r.status === 'failed' ? 'FAILED' : 'PROCESSING');
  return [{
    key: 'main',
    outTradeNo: orderNo,
    outRefundNo: r.outRefundNo,
    amountCents: typeof r.amountCents === 'number' ? r.amountCents : amountTotalCents,
    totalCents: amountTotalCents,
    status: legacy,
    refundId: r.refundId || null,
    error: r.error || '',
    code: r.errorCode || '',
  }];
}

export function summarizeRefundLegs(legs) {
  if (!legs || !legs.length) return 'failed';
  if (legs.every((l) => l.status === 'SUCCESS')) return 'refunded';
  if (legs.some((l) => l.status === 'ABNORMAL')) return 'abnormal';
  if (legs.some((l) => l.status === 'PENDING')) return 'refunding'; // 还有笔没发出去：别急着判失败
  if (!legs.some((l) => LEG_ACCEPTED.indexOf(l.status) >= 0)) return 'failed';
  if (legs.some((l) => l.status === 'FAILED' || l.status === 'CLOSED')) return 'partial';
  return 'refunding';
}

// 已付 / 已发货 / 已收货 → refunding。「制作 / 发货启动前才能退」这类业务口径在各 handler 收紧，这里只管状态机。
// 幂等：已 refunding 直接返回当前行——调用方从 refund.legs 里接着发还没被微信受理的那几笔（复用同一 outRefundNo，
//   防重复调用微信退款接口生成两个退款单）。
export async function markOrderRefunding(orderId, { amountCents, reason, outRefundNo, legs } = {}) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (order.status === 'refunding') return order;
  if (order.status === 'refunded') transitionError('Order already refunded');
  // delivered 也放行（2026-09-14）：收货后发现质量问题，商家同意了也要能退。
  if (['paid', 'shipped', 'delivered'].indexOf(order.status) < 0) {
    transitionError(`Order status '${order.status}' cannot transition to refunding`);
  }

  const planned = (Array.isArray(legs) && legs.length) ? legs : [{
    key: 'main', outTradeNo: order.orderNo, outRefundNo,
    amountCents: amountCents != null ? amountCents : order.amountTotalCents,
    totalCents: order.amountTotalCents,
  }];
  const cleanLegs = planned.map((l) => ({
    key: l.key || 'main',
    outTradeNo: l.outTradeNo || order.orderNo,
    outRefundNo: l.outRefundNo,
    amountCents: Math.round(l.amountCents),
    totalCents: Math.round(l.totalCents != null ? l.totalCents : l.amountCents),
    status: l.status === 'SUCCESS' ? 'SUCCESS' : 'PENDING',
    refundId: l.refundId || null,
    error: '',
    code: '',
  }));
  const refund = {
    status: 'refunding',
    fromStatus: order.status,
    amountCents: cleanLegs.reduce((s, l) => s + l.amountCents, 0),
    reason: reason || '',
    outRefundNo: cleanLegs[0].outRefundNo, // 兼容只认一笔的旧读法
    legs: cleanLegs,
    at: new Date().toISOString(),
  };
  // 🔴 2026-09-19（shop-1）：同一条语句把「还没付的尾款单」作废（status → void）。
  //   原来退款只退已付的笔、尾款单原样留着 pending：订单显示「已退款」，底部主按钮却还是「去付尾款」，
  //   一点就真扣钱，而那笔钱系统里退不掉（只能去商户平台手动退），微信还会按「收了钱没发货」天天催。
  //   微信那边那张付款单由调用方（lib/payments.js initiateRefund）在这之前尽力关掉；作废前一刻付进来的钱，
  //   markBalancePaid 照样记账并补进退款清单。
  const voidPatch = JSON.stringify({ status: 'void', voidedAt: new Date().toISOString() });
  // 🔴 2026-09-19 复核补：退款清单是调用方在这之前按「当时的尾款」排好的。排好之后、写进去之前，尾款刚好被付掉
  //   （关单没关上、用户在那一瞬间付成）→ 清单里没有尾款那一笔，这笔钱就永远退不到。
  //   所以清单里没有尾款那一笔时，要求库里的尾款此刻也不是「已付」；对不上就不写，调用方报「刚刚有了变化」，再点一次按新清单退。
  const hasBalanceLeg = cleanLegs.some((l) => l.key === 'balance');
  const { rows } = await sql`
    UPDATE orders SET status = 'refunding', refund = ${JSON.stringify(refund)}::jsonb,
      balance = CASE WHEN COALESCE(balance->>'status', '') = 'pending'
                     THEN COALESCE(balance, '{}'::jsonb) || ${voidPatch}::jsonb
                     ELSE balance END
    WHERE id = ${orderId}::uuid AND status = ${order.status}
      AND (${hasBalanceLeg}::boolean OR COALESCE(balance->>'status', '') <> 'paid')
    RETURNING *
  `;
  // 没抢到（同时有人在改这单）→ 读最新的交回去，由调用方看状态决定；**绝不**把旧的 paid 行当成已进入退款交回去。
  return rows.length ? rowToOrder(rows[0]) : getOrderById(orderId);
}

// 把微信给的「某一笔退款现在怎样了」写回订单，再按全部笔重算整单（见上面那段规则）。
// results: [{ outRefundNo, outTradeNo?, status, refundId?, error?, code?, successTime?, receivedAccount? }]
// opts.checked：这是一次「主动去问微信」，即使哪笔都没变也记下 checkedAt（后台显示「刚核对过」，也用来限频）。
// 并发：回调和主动核对可能同时到 → 按「读到的 refund 原样」做条件更新，没抢到就重读再来（最多 4 次）。
export async function applyRefundLegResults(orderId, results, opts = {}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { rows } = await sql`SELECT * FROM orders WHERE id = ${orderId}::uuid LIMIT 1`;
    if (!rows.length) return null;
    const row = rows[0];
    // 已经退完 / 已回退：迟到的结果不再改（钱的真相以微信为准，下次核对会对齐）。
    if (row.status !== 'refunding') return rowToOrder(row);
    const cur = row.refund || {};
    const legs = legsOfRefund(cur, row.order_no, row.amount_total_cents);
    if (!legs.length) return rowToOrder(row);
    const now = new Date().toISOString();

    let changed = false;
    for (const r of (results || [])) {
      if (!r || !r.status) continue;
      const leg = (r.outRefundNo && legs.find((l) => l.outRefundNo === r.outRefundNo))
        || (!r.outRefundNo && r.outTradeNo && legs.find((l) => l.outTradeNo === r.outTradeNo));
      if (!leg || leg.status === 'SUCCESS') continue; // 退好了的笔不会再变
      const good = r.status === 'SUCCESS' || r.status === 'PROCESSING';
      leg.status = r.status;
      leg.at = now;
      // 微信关掉（CLOSED）的退款单号不能再用，重发前换一个新号（只在「标成正在发」时带）。
      if (r.newOutRefundNo) leg.outRefundNo = r.newOutRefundNo;
      if (r.refundId) leg.refundId = r.refundId;
      if (r.successTime) leg.successTime = r.successTime;
      if (r.receivedAccount) leg.receivedAccount = String(r.receivedAccount).slice(0, 40);
      if (r.via) leg.via = String(r.via).slice(0, 30); // already_refunded＝微信说早就全额退回了（不是这次退的）
      leg.error = good ? '' : String(r.error || '').slice(0, 200);
      leg.code = good ? '' : String(r.code || '').slice(0, 40);
      changed = true;
    }
    if (!changed && !opts.checked) return rowToOrder(row);

    const summary = summarizeRefundLegs(legs);
    const bad = legs.find((l) => ['FAILED', 'CLOSED', 'ABNORMAL', 'UNKNOWN'].indexOf(l.status) >= 0 && (l.error || l.code));
    const next = Object.assign({}, cur, {
      status: summary,
      legs,
      error: bad ? bad.error : '',
      errorCode: bad ? bad.code : '',
      outRefundNo: cur.outRefundNo || legs[0].outRefundNo,
      updatedAt: now,
    });
    if (opts.checked) next.checkedAt = now;
    if (summary === 'refunded') {
      next.refundedAt = now;
      next.refundId = (legs[0] && legs[0].refundId) || cur.refundId || null;
    }
    const nextStatus = summary === 'refunded' ? 'refunded' : (summary === 'failed' ? (cur.fromStatus || 'paid') : 'refunding');
    const { rows: out } = await sql`
      UPDATE orders SET status = ${nextStatus}, refund = ${JSON.stringify(next)}::jsonb
      WHERE id = ${orderId}::uuid AND status = 'refunding'
        AND COALESCE(refund, '{}'::jsonb) = ${JSON.stringify(cur)}::jsonb
      RETURNING *
    `;
    if (out.length) return rowToOrder(out[0]);
  }
  return getOrderById(orderId);
}

// refunding → refunded（兼容旧调用：不指定哪一笔 ＝ 所有还没退好的笔都算退好了）。幂等。
export async function markOrderRefunded(orderId, { refundId, outRefundNo } = {}) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (order.status === 'refunded') return order; // 幂等
  if (order.status !== 'refunding') transitionError(`Order status '${order.status}' cannot transition to refunded`);
  const legs = legsOfRefund(order.refund, order.orderNo, order.amountTotalCents);
  const targets = outRefundNo ? legs.filter((l) => l.outRefundNo === outRefundNo) : legs;
  return applyRefundLegResults(orderId, targets.map((l) => ({ outRefundNo: l.outRefundNo, status: 'SUCCESS', refundId: refundId || l.refundId })));
}

// 微信明确拒绝（兼容旧调用：所有还没退好的笔都记成失败）→ 一笔都没退成就回到退款前的状态，允许重新发起。
export async function markOrderRefundFailed(orderId, errMsg) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  if (order.status !== 'refunding') return order; // 已经不在 refunding 态，别乱回退
  const legs = legsOfRefund(order.refund, order.orderNo, order.amountTotalCents);
  return applyRefundLegResults(orderId, legs.filter((l) => l.status !== 'SUCCESS')
    .map((l) => ({ outRefundNo: l.outRefundNo, status: 'FAILED', error: errMsg })));
}

// 「退款中」停了一会儿还没结果的单（给定时任务 / 后台主动去问微信用）。按发起退款的时间算，不按下单时间。
export async function listRefundingOrders({ olderThanSec = 300, limit = 30 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const secs = Math.max(0, Math.floor(Number(olderThanSec) || 0));
  const { rows } = await sql`
    SELECT * FROM orders
    WHERE status = 'refunding'
      AND COALESCE((refund->>'at')::timestamptz, created_at) < now() - (${secs}::int * INTERVAL '1 second')
    ORDER BY created_at ASC
    LIMIT ${lim}
  `;
  return rows.map(rowToOrder);
}

// 后台「待处理」有几条（页签上的数字）。条件与 listOrdersAdmin 的 status='todo' 同一份。
export async function countOrdersAdminTodo() {
  const { rows } = await sql`
    SELECT count(*)::int AS n FROM orders
    WHERE archived_at IS NULL
      AND (COALESCE(aftersale->>'status', '') = 'pending' OR (COALESCE(aftersale->>'status', '') = 'returning' AND COALESCE(aftersale->>'returnStage', '') = 'shipped') OR COALESCE(refund->>'status', '') IN ('failed', 'partial', 'abnormal')
           OR COALESCE(balance->>'flag', '') <> '')
  `;
  return rows.length ? (Number(rows[0].n) || 0) : 0;
}

// 用户有没有点过「去支付」（有就说明微信那边可能有一张预支付单，取消时要顺手关掉）。
export async function hasPaymentAttempt(orderId) {
  const { rows } = await sql`SELECT 1 FROM payments WHERE order_id = ${orderId}::uuid LIMIT 1`;
  return rows.length > 0;
}

// 最近一次点「去支付」的时间（毫秒；payments 里这单最新一行，没有＝0）。
//   不靠回调的兜底只问 48 小时内点过付款的单（lib/payments.js syncPendingPayFromWechat · 2026-10-15）。
export async function lastPaymentAttemptAt(orderId) {
  const { rows } = await sql`SELECT max(created_at) AS at FROM payments WHERE order_id = ${orderId}::uuid`;
  const at = rows[0] && rows[0].at;
  return at ? new Date(at).getTime() : 0;
}

//   加上点过「去付尾款」（balance.prepayAt）却还没记上尾款的单。只读名单，改不改状态由调用方问过微信再定。
//   prepayAt 先用正则认一下是不是时间再转（库里万一有坏值，整条查询不能因此报错）。
export async function listPayPendingToSync({ hours = 48, limit = 30 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const h = Math.min(Math.max(Math.floor(Number(hours) || 48), 1), 24 * 30);
  const { rows } = await sql`
    SELECT o.* FROM orders o
     WHERE (o.status = 'pending_pay'
            AND EXISTS (SELECT 1 FROM payments p
                         WHERE p.order_id = o.id
                           AND p.created_at > now() - (${h}::int * INTERVAL '1 hour')))
        OR (COALESCE(o.balance->>'status', '') = 'pending'
            AND (CASE WHEN COALESCE(o.balance->>'prepayAt', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                      THEN (o.balance->>'prepayAt')::timestamptz END) > now() - (${h}::int * INTERVAL '1 hour'))
     ORDER BY o.created_at DESC
     LIMIT ${lim}
  `;
  return rows.map(rowToOrder);
}

// 记下「告诉微信发货」的结果（2026-09-14）：{ ok, errcode, errmsg, at, legs:[{ key, ok, errcode, errmsg }] }。
//   原来这一步只写 console，页面恒显示「已标记发货」——微信没收到也没人知道，于是一直催。
export async function recordShippingWx(orderId, wx) {
  const { rows } = await sql`
    UPDATE orders SET shipping_info = COALESCE(shipping_info, '{}'::jsonb) || ${JSON.stringify({ wx })}::jsonb
    WHERE id = ${orderId}::uuid
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : null;
}

// 内测时自己付的 ¥0.1 单：点一下＝后台归档 + 从买家自己的「我的订单」里收起 + 记下向微信报备「测试订单」的结果
//   （报备后微信不再催发货；**钱不会自动退**，想退另外点退款）。**数据一行不删**。
// 护栏：只限 ¥1 以内、已付未发货、没付过尾款的单——在售商品最低 ¥29，真客人的单点不中。
export const TEST_ORDER_MAX_CENTS = 100;
export function canMarkTestOrder(order) {
  return !!order && order.status === 'paid'
    && Number(order.amountTotalCents) <= TEST_ORDER_MAX_CENTS
    && ((order.balance || {}).status !== 'paid');
}
export async function markTestOrder(orderId, wx) {
  const special = { type: 'test', at: new Date().toISOString(), wx: wx || null };
  const { rows } = await sql`
    UPDATE orders SET
      archived_at = COALESCE(archived_at, now()),
      hidden_by_user = true,
      shipping_info = COALESCE(shipping_info, '{}'::jsonb) || ${JSON.stringify({ special })}::jsonb
    WHERE id = ${orderId}::uuid AND status = 'paid' AND amount_total_cents <= ${TEST_ORDER_MAX_CENTS}
      AND COALESCE(balance->>'status', '') <> 'paid'
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : null;
}

// 成熟商城的做法：用户只能「申请」，钱退不退由商家判——定制品有没有开始做、是不是质量问题，都得人看
//   （07-07 定的「定制品非质量问题不退」没变，变的是用户终于有地方提、商家终于有地方答）。
//   cancel ＝ 还没发货（已付款），申请取消；refund ＝ 已发货 / 已收货，申请退款。
//   质量问题我们承担＝走 refund）。流程：用户申请(pending) → 商家同意并填寄回地址(returning/wait_ship) → 用户填快递单号(returning/shipped)
//   → 商家收到后点「确认收到并退款」(approved＋真退款)。**钱要等商家确认收到寄回的货之后才放**。
export const AFTERSALE_REASONS = {
  cancel: ['不想要了', '拍错了', '等太久了', '想换款式', '其他'],
  refund: ['有破损', '印错了', '发错货', '其他问题'],
  return: ['不想要了', '拍错了', '不喜欢', '其他'],
};
const AFTERSALE_FROM = { cancel: ['paid'], refund: ['shipped', 'delivered'], return: ['delivered'] };
export const RETURN_WINDOW_DAYS = 7; // 从「确认收货」（shipping_info.deliveredAt）起算；自动确认收货的从自动确认那天起算（对买家宽松一点）
const isActiveAftersale = (as) => !!as && (as.status === 'pending' || as.status === 'returning');
const AFTERSALE_MAX_ROUNDS = 3; // 被拒后最多再申请两次；再多就该直接聊了（联系客服）

function aftersaleError(msg, status = 409) {
  const err = new Error(msg);
  err.status = status;
  throw err;
}

export async function requestAftersale(orderId, userId, { kind, reason, note } = {}) {
  const order = await getOrderForUser(orderId, userId);
  if (!order) return null;
  const k = AFTERSALE_FROM[kind] ? kind : null;
  if (!k) aftersaleError('申请类型不对', 400);
  const cur = order.aftersale || {};
  if (isActiveAftersale(cur)) return order; // 幂等：已经在处理中（等商家 / 退货进行中）
  if (order.status === 'refunding' || order.status === 'refunded') aftersaleError('这笔订单已经在退款了');
  if (AFTERSALE_FROM[k].indexOf(order.status) < 0) {
    aftersaleError(k === 'cancel' ? '已经发货了，收到后可以申请退款' : (k === 'return' ? '收到货、点了「确认收货」之后才能申请无理由退货' : '还没发货，可以直接申请取消'));
  }
  if (order.productSnapshot && order.productSnapshot.virtual) aftersaleError('数字商品一经交付不支持退款');
  if (k === 'return') {
    if (order.productSnapshot && order.productSnapshot.payType === 'deposit') aftersaleError('这件是按你的形象专门制作的，没法无理由退货；有质量问题可以申请退款', 409);
    const info = order.shippingInfo || {};
    const base = Date.parse(info.deliveredAt || info.shippedAt || order.paidAt || order.createdAt);
    if (Number.isFinite(base) && Date.now() - base > RETURN_WINDOW_DAYS * 86400 * 1000) {
      aftersaleError(`收货已经超过 ${RETURN_WINDOW_DAYS} 天了，没法申请无理由退货。有质量问题的话，可以申请退款或联系客服`, 409);
    }
  }
  const why = String(reason || '').trim();
  if (AFTERSALE_REASONS[k].indexOf(why) < 0) aftersaleError('选一个原因再发给商家', 400);
  const rounds = (Number(cur.rounds) || 0) + 1;
  if (cur.status === 'rejected' && rounds > AFTERSALE_MAX_ROUNDS) aftersaleError('已经申请过几次了，直接联系客服聊聊吧');

  const next = {
    status: 'pending',
    kind: k,
    reason: why,
    note: dataResidencyCN() ? String(note || '').trim().slice(0, 100) : '',
    at: new Date().toISOString(),
    rounds,
    lastRejectReason: cur.status === 'rejected' ? (cur.rejectReason || '') : (cur.lastRejectReason || ''),
  };
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid AND status = ${order.status}
      AND COALESCE(aftersale->>'status', '') NOT IN ('pending', 'returning')
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderForUser(orderId, userId);
}

export async function withdrawAftersale(orderId, userId) {
  const order = await getOrderForUser(orderId, userId);
  if (!order) return null;
  const cur = order.aftersale || {};
  // 能撤回：还在等商家，或者商家同意了退货但买家还没寄（寄出去以后撤回会让货和钱对不上，要撤请联系客服）
  const canWithdraw = cur.status === 'pending' || (cur.status === 'returning' && cur.returnStage === 'wait_ship');
  if (!canWithdraw) return order; // 幂等：已经不在等了（商家处理过 / 已撤回 / 货已寄出）
  const next = Object.assign({}, cur, { status: 'withdrawn', decidedAt: new Date().toISOString() });
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid
      AND (aftersale->>'status' = 'pending' OR (aftersale->>'status' = 'returning' AND COALESCE(aftersale->>'returnStage', '') = 'wait_ship'))
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderForUser(orderId, userId);
}

// 商家同意：只把申请标成已同意，退钱由调用方接着走 initiateRefund（lib/payments.js）。幂等。
//   七天无理由退货（kind='return'）不走这里——它要先同意退货、等货寄回来确认收到再退钱，见 approveReturn / confirmReturnReceived。
export async function approveAftersale(orderId) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  const cur = order.aftersale || {};
  if (cur.status === 'approved') return order;
  if (cur.status !== 'pending') aftersaleError('这条申请已经处理过了');
  if (cur.kind === 'return') aftersaleError('无理由退货要先同意退货、等货寄回来确认收到之后再退款', 409);
  const next = Object.assign({}, cur, { status: 'approved', decidedAt: new Date().toISOString() });
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND aftersale->>'status' = 'pending'
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderById(orderId);
}

// 商家同意退货（无理由退货第二步）：必须写寄回地址（用户看得到）。status 变 returning，等买家寄回。幂等。
export async function approveReturn(orderId, returnTo) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  const cur = order.aftersale || {};
  if (cur.status === 'returning') return order;
  if (cur.status !== 'pending' || cur.kind !== 'return') aftersaleError('这条申请已经处理过了，或者不是无理由退货', 409);
  const to = String(returnTo || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!to || to.length > 200) aftersaleError('要写一下退货寄到哪里（收件人 电话 地址，不超过 200 字）', 400);
  const next = Object.assign({}, cur, { status: 'returning', returnStage: 'wait_ship', returnTo: to, approvedAt: new Date().toISOString() });
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND aftersale->>'status' = 'pending' AND aftersale->>'kind' = 'return'
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderById(orderId);
}

// 买家填寄回的快递单号（第三步）：只在商家同意退货之后、还没填过的时候。幂等（填过了就原样返回）。
export async function submitReturnShipment(orderId, userId, { carrier, trackingNo } = {}) {
  const order = await getOrderForUser(orderId, userId);
  if (!order) return null;
  const cur = order.aftersale || {};
  if (cur.status === 'returning' && cur.returnStage === 'shipped') return order;
  if (cur.status !== 'returning' || cur.returnStage !== 'wait_ship') aftersaleError('商家还没同意退货，或者已经处理过了', 409);
  const c = String(carrier || '').replace(/\s+/g, ' ').trim();
  const t = String(trackingNo || '').replace(/\s+/g, '').trim();
  if (!c || c.length > 20) aftersaleError('选一下寄回用的快递公司', 400);
  if (!/^[A-Za-z0-9\-]{5,40}$/.test(t)) aftersaleError('快递单号看起来不太对（5–40 位字母或数字），再核对一下', 400);
  const next = Object.assign({}, cur, { returnStage: 'shipped', returnShip: { carrier: c, trackingNo: t, at: new Date().toISOString() } });
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid
      AND aftersale->>'status' = 'returning' AND COALESCE(aftersale->>'returnStage', '') = 'wait_ship'
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderForUser(orderId, userId);
}

// 商家确认收到寄回的货（第四步）：标成已同意，退钱由调用方接着走 initiateRefund。只有买家已填寄回单号的才行。幂等。
export async function confirmReturnReceived(orderId) {
  const order = await getOrderById(orderId);
  if (!order) return null;
  const cur = order.aftersale || {};
  if (cur.status === 'approved') return order;
  if (cur.status !== 'returning') aftersaleError('这条申请不在退货中', 409);
  if (cur.returnStage !== 'shipped') aftersaleError('买家还没填寄回的快递单号，货还没寄出来', 409);
  const now = new Date().toISOString();
  const next = Object.assign({}, cur, { status: 'approved', decidedAt: now, returnReceivedAt: now });
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND aftersale->>'status' = 'returning' AND aftersale->>'returnStage' = 'shipped'
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderById(orderId);
}

// 商家拒绝：必须写一句理由——用户看得到。只看到「被拒」没有原因，比不让申请更伤人。
//   退货进行中也能拒（比如收到的货用过 / 损坏了）：理由写清楚，货怎么退回买家线下沟通。
export async function rejectAftersale(orderId, rejectReason) {
  const why = String(rejectReason || '').trim().slice(0, 60);
  if (!why) aftersaleError('写一句理由，用户会看到', 400);
  const order = await getOrderById(orderId);
  if (!order) return null;
  const cur = order.aftersale || {};
  if (!isActiveAftersale(cur)) aftersaleError('这条申请已经处理过了');
  const next = Object.assign({}, cur, { status: 'rejected', rejectReason: why, decidedAt: new Date().toISOString() });
  const { rows } = await sql`
    UPDATE orders SET aftersale = ${JSON.stringify(next)}::jsonb
    WHERE id = ${orderId}::uuid AND aftersale->>'status' IN ('pending', 'returning')
    RETURNING *
  `;
  return rows.length ? rowToOrder(rows[0]) : getOrderById(orderId);
}

// T-ORD「删除订单」＝仅在用户自己的列表里隐藏（hidden_by_user=true），绝不真删记录
//（保留给 admin 对账/纠纷追溯，交易记录不可轻易销毁）。只允许对「已经没有后续动作」的单操作：
//   已完成 / 已退款 / 已取消 三个终态；另外「已付款的纯虚拟商品」视同终态——
//   虚拟商品付款即时到账，我方状态机不会再往 shipped/delivered 走（无实物可寄），
//   永远停在 paid 会导致这类单永远删不掉，故这里放行 paid+virtual 这一种例外。
// 返回 false 表示不满足删除条件（由调用方决定报什么错误文案），不存在/非本人返回 null。
export async function hideOrderForUser(orderId, userId) {
  const order = await getOrderForUser(orderId, userId);
  if (!order) return null;
  const isVirtualPaid = order.status === 'paid' && !!(order.productSnapshot && order.productSnapshot.virtual);
  const terminal = order.status === 'delivered' || order.status === 'refunded' || order.status === 'canceled';
  if (!terminal && !isVirtualPaid) return false;
  if (isActiveAftersale(order.aftersale)) return false; // 售后 / 退货进行中不能删（商家那边还要处理）

  const { rows } = await sql`
    UPDATE orders SET hidden_by_user = true
    WHERE id = ${orderId}::uuid AND user_id = ${userId}::uuid
    RETURNING *
  `;
  return rowToOrder(rows[0]) || order;
}
