// 微信小程序「发货信息录入」(order-shipping) —— 交易类小程序合规必需：
// 支付成功后须回传发货信息，否则微信封禁正式环境 JSAPI 支付（jsapi has been banned）；
// 发货信息管理下，资金要「录了发货 + 用户确认收货」才结算——不录＝钱一直冻着、微信每天发服务通知催。
// 注意：这是【小程序服务端接口】，鉴权用小程序 access_token，与微信支付 V3 商户签名（私钥/序列号/APIv3）无关，别复用 V3 那套。
//
//   （lib/wx-cloudcall.js：请求头这条没传 req、令牌文件没有、AppSecret 没配）→ 每次都「跳过发货录入」只写一行 console，
//   后台页面照样弹「已标记发货」，微信那边却从来没收到过，于是一直催。和 08-04 内容安全、08-09 订阅消息
//   **同一个坑同一个形态**（见 lib/wechat-sec.js 抬头）。
//   现在顺序照抄 lib/wx-subscribe.js：① 开放接口服务（容器内 http 直连 api.weixin.qq.com、不带令牌，平台注入鉴权）
//   → ②③ 令牌。结果**原样带回调用方**（ok / errcode / errmsg / source），由订单落库、后台卡片显示——失败绝不再只写日志。
//   ⚠️ 开放接口服务也要在云托管控制台「云调用 → 微信令牌权限配置」里放行对应路径，本文件用到两条：
//      /wxa/sec/order/upload_shipping_info、/wxa/sec/order/opspecialorder。没放行时微信回 48001 之类，
//      会原样显示在后台卡片上（「微信没收到：接口还没放行」），而不是像以前一样没人知道。
// 数字名片/无需邮寄：logistics_type=3（虚拟商品·无需物流）；实物（名片牌/钥匙扣等）：logistics_type=1，须带真实快递单号。
import { wxApiToken } from './wx-cloudcall.js';
import { fetchWithTimeout } from './fetch-timeout.js';

// 开放接口服务不要令牌 → 永远「可以试」；真正能不能用看微信的答复。
// ⚠️ 别再用「拿不拿得到令牌」判断有没有能力——那样会把唯一能走通的那条路判死（08-04 内容安全就栽在这）。
export function isShippingConfigured() {
  return true;
}

// 常见快递公司 → 微信发货信息录入要求的 express_company 编码（微信侧维护，非全量，按需补）。
// ⚠️ 未在表里的公司名原样透传（微信会校验，查不到编码则这次登记失败——失败原因会显示在后台卡片上，
//    不影响订单已在我们这边标记发货）。
const EXPRESS_COMPANY_CODES = {
  顺丰: 'SF', 顺丰速运: 'SF', 顺丰快递: 'SF',
  中通: 'ZTO', 中通快递: 'ZTO',
  圆通: 'YTO', 圆通速递: 'YTO',
  申通: 'STO', 申通快递: 'STO',
  韵达: 'YD', 韵达快递: 'YD',
  邮政: 'EMS', 中国邮政: 'EMS', EMS: 'EMS',
  京东: 'JD', 京东物流: 'JD',
  极兔: 'JTSD', 极兔速递: 'JTSD',
  德邦: 'DBL', 德邦快递: 'DBL',
};
function resolveExpressCompany(carrier) {
  const c = (carrier || '').trim();
  return EXPRESS_COMPANY_CODES[c] || c;
}

// 顺丰要带联系电话（2026-09-19 · shop-7）：微信规定物流公司是顺丰时，shipping_list 每一项必须带 contact
//   （寄件人 consignor_contact / 收件人 receiver_contact 二选一，**掩码**格式，最后 4 位不能打码）。
//   原来从不传——后台输入框的示例就是「顺丰」，第一单顺丰寄出去微信就不收，「重新告诉微信」也一样失败。
//   我们只传**商家自己的寄件电话**：收件人电话在客服微信里、不进库（库在境外，见 lib/orders.js 那段护栏）。
// 怎么配：云托管 → 服务设置 → 环境变量，加 SHIP_CONSIGNOR_CONTACT＝寄件用的手机号（写完整号码也行，这里会自动打码）。
function maskContact(raw) {
  const s = String(raw || '').replace(/\s+/g, '');
  if (!s) return '';
  if (s.indexOf('*') >= 0) return s;                    // 已经是掩码格式，原样用
  if (s.length <= 4) return '';                         // 太短，不像电话，当没配
  if (s.length <= 7) return '****' + s.slice(-4);
  return s.slice(0, 3) + '****' + s.slice(-4);          // 13812345678 → 138****5678
}

// 「这条路没走通」的错误码（令牌无效 / 缺令牌 / 接口没放行 / 系统繁忙）→ 换下一条路；其余都算微信给了确定答复。
const PATH_FAILED = [-1, 40001, 40014, 41001, 42001, 48001];
// 已经录过了（重复点、重新告诉微信）→ 当成功：微信那边这单本来就是已发货。
const ALREADY_DONE = [10060002];

// 返回 { ok, errcode, errmsg, source, reason }，**从不抛错**——发货登记是「告诉微信」，不是订单履约的前提。
async function callOrderApi(pathname, bodyObj, req) {
  const body = JSON.stringify(bodyObj);
  const attempts = [{ url: `http://api.weixin.qq.com${pathname}`, source: 'open_api_service' }];
  const auth = await wxApiToken(req);
  if (auth) attempts.push({ url: `https://api.weixin.qq.com${pathname}?${auth.param}=${encodeURIComponent(auth.token)}`, source: auth.source });
  let last = null;
  for (const a of attempts) {
    try {
      const r = await fetchWithTimeout(a.url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      }, 12000);
      const j = await r.json().catch(() => ({}));
      if (j.errcode === 0 || ALREADY_DONE.indexOf(j.errcode) >= 0) {
        return { ok: true, errcode: j.errcode, source: a.source, data: j }; // data：微信的原始应答（取运单状态 / 订单状态要读里面的字段）
      }
      if (typeof j.errcode === 'number' && PATH_FAILED.indexOf(j.errcode) < 0) {
        console.warn(`[shipping] ${pathname} 被微信拒了：`, j.errcode, j.errmsg, '经', a.source);
        return { ok: false, reason: 'wx_error', errcode: j.errcode, errmsg: String(j.errmsg || '').slice(0, 120), source: a.source };
      }
      last = { errcode: j.errcode, errmsg: j.errmsg };
      console.warn(`[shipping] 经 ${a.source} 没拿到确定答复：`, j.errcode, j.errmsg);
    } catch (e) {
      last = { errmsg: String((e && e.message) || e) };
      console.warn(`[shipping] 经 ${a.source} 调用异常：`, last.errmsg);
    }
  }
  return {
    ok: false,
    reason: 'no_channel',
    errcode: last && typeof last.errcode === 'number' ? last.errcode : null,
    errmsg: last && last.errmsg ? String(last.errmsg).slice(0, 120) : '',
  };
}

// 录入发货信息。logisticsType: 3=虚拟商品·无需物流（默认，付款后自动录）；1=实物真实快递（须带 trackingNo + carrier）。
// 🔴 实物只能在**真寄出、有真单号**之后录——付款瞬间按「无需物流」录实物＝虚假发货，违规且不可逆。
export async function uploadShippingInfo({ transactionId, openid, itemDesc, logisticsType, trackingNo, carrier, receiverContact, req }) {
  if (!transactionId || !openid) {
    console.warn('[shipping] 缺 transactionId/openid，跳过发货录入', { transactionId: !!transactionId, openid: !!openid });
    return { ok: false, reason: 'missing-fields' };
  }
  const type = logisticsType === 1 ? 1 : 3;
  const shipItem = { item_desc: String(itemDesc || 'Moodmold 商品').slice(0, 120) };
  if (type === 1) {
    if (!trackingNo) return { ok: false, reason: 'missing-tracking-no' };
    shipItem.tracking_no = trackingNo;
    shipItem.express_company = resolveExpressCompany(carrier);
    if (shipItem.express_company === 'SF') {
      // 2026-10-18：寄件人电话（环境变量）优先；没配就用收件人的掩码手机号——小程序里选了收货地址之后订单上就有，
      //   不再依赖那个环境变量。微信二选一（consignor_contact / receiver_contact），都是掩码格式、最后 4 位不能打码。
      const consignor = maskContact(process.env.SHIP_CONSIGNOR_CONTACT);
      const receiver = maskContact(receiverContact);
      // 两个都没有就不去撞微信：直接带一句人话回去，后台卡片显示它（比一个错误码好懂）。
      if (!consignor && !receiver) return { ok: false, reason: 'sf-contact-missing', errcode: null, errmsg: '顺丰单要带电话：这单没有收货人手机号，也还没配寄件电话（要在云托管里加上寄件电话、重新部署）' };
      shipItem.contact = consignor ? { consignor_contact: consignor } : { receiver_contact: receiver };
    }
  }
  const body = {
    order_key: { order_number_type: 2, transaction_id: transactionId }, // 2=微信支付单号
    logistics_type: type,
    delivery_mode: 1,  // 1=统一发货
    shipping_list: [shipItem],
    upload_time: new Date().toISOString(), // RFC3339（UTC Z 形式，微信接受）
    payer: { openid },
  };
  const out = await callOrderApi('/wxa/sec/order/upload_shipping_info', body, req);
  if (out.ok) console.warn('[shipping] ✅ 发货录入成功 type=', type, '经', out.source);
  return out;
}

//   type=1 预售延期：必须带 delay_to（付款后 15～330 天内的时间戳）。order_id 填微信支付单号或商户单号都行。
export async function reportSpecialOrder({ orderId, type = 2, delayTo, req }) {
  if (!orderId) return { ok: false, reason: 'missing-fields' };
  const body = { order_id: String(orderId), type: type === 1 ? 1 : 2 };
  if (body.type === 1) {
    if (!delayTo) return { ok: false, reason: 'missing-delay-to' };
    body.delay_to = Math.floor(delayTo);
  }
  return callOrderApi('/wxa/sec/order/opspecialorder', body, req);
}


// ── 物流消息（微信官方、免费）· 2026-10-18 ─────────────────────────────────────────────
// 发货时把运单绑给用户：微信在「已揽收 / 运输中 / 已签收」几个节点自动给用户发服务通知，点开回小程序订单详情。
// 条件（官方）：小程序已上线 + 开通微信支付且近 90 天交易笔数>0。每个用户每天最多 50 次。
// 返回 { ok, waybillToken, ... }，**从不抛错**——绑运单是锦上添花，订单已经发货了，绑不上不影响履约。
// receiver_phone 要**完整手机号**（微信用来在部分场景校验）；不是 11 位手机号（座机之类）就不绑，回 reason:'bad-phone'。
const GOODS_IMG = 'pet-tag-final-01-hero-v2.jpg'; // /media/shop/ 下现成的身份牌主图（微信要求带商品图）
function publicBase() {
  return (process.env.CONTAINER_PUBLIC_BASE || 'https://your-service.example.com').replace(/\/$/, '');
}
export async function followWaybill({ openid, receiverPhone, waybillId, transId, goodsName, orderPath, req }) {
  const phone = String(receiverPhone || '').replace(/\D/g, '');
  if (!openid || !waybillId || !transId) return { ok: false, reason: 'missing-fields' };
  if (!/^1\d{10}$/.test(phone)) return { ok: false, reason: 'bad-phone' };
  const body = {
    openid,
    receiver_phone: phone,
    waybill_id: String(waybillId),
    trans_id: String(transId),
    goods_info: { detail_list: [{ goods_name: String(goodsName || 'Moodmold 商品').slice(0, 40), goods_img_url: `${publicBase()}/media/shop/${GOODS_IMG}` }] },
  };
  if (orderPath) body.order_detail_path = String(orderPath).slice(0, 200);
  const out = await callOrderApi('/cgi-bin/express/delivery/open_msg/follow_waybill', body, req);
  if (out.ok) {
    const token = out.data && out.data.waybill_token;
    if (!token) return { ok: false, reason: 'no-token', errcode: out.errcode, source: out.source };
    return { ok: true, waybillToken: String(token), source: out.source };
  }
  return out;
}

// 运单状态（官方只给状态码，没有逐站轨迹）：0 不存在或未揽收 / 1 已揽收 / 2 运输中 / 3 派送中 / 4 已签收 / 5 异常 / 6 代签收
export const WAYBILL_STATES = {
  0: { key: 'none', text: '快递还没揽收' },
  1: { key: 'collected', text: '快递已揽收' },
  2: { key: 'transit', text: '运输中' },
  3: { key: 'delivering', text: '正在派送' },
  4: { key: 'signed', text: '已签收' },
  5: { key: 'exception', text: '快递出了点状况' },
  6: { key: 'signed', text: '已代为签收' },
};
export async function queryFollowTrace({ waybillToken, openid, req }) {
  if (!waybillToken) return { ok: false, reason: 'missing-fields' };
  const body = { waybill_token: String(waybillToken) };
  if (openid) body.openid = openid;
  const out = await callOrderApi('/cgi-bin/express/delivery/open_msg/query_follow_trace', body, req);
  if (!out.ok) return out;
  const info = (out.data && out.data.waybill_info) || {};
  const st = Number(info.status);
  const meta = WAYBILL_STATES[st] || { key: 'unknown', text: '' };
  const di = (out.data && out.data.delivery_info) || {};
  return { ok: true, status: Number.isFinite(st) ? st : null, state: meta.key, text: meta.text, deliveryName: di.delivery_name || '', source: out.source };
}

// 查订单发货状态（官方要求：确认收货组件回调 success 之后，必须在后台再核一遍，不信前端）。
// order_state：1 待发货 / 2 已发货 / 3 确认收货 / 4 交易完成 / 5 已退款 / 6 资金待结算
export async function getShippingOrderState({ transactionId, req }) {
  if (!transactionId) return { ok: false, reason: 'missing-fields' };
  const out = await callOrderApi('/wxa/sec/order/get_order', { transaction_id: String(transactionId) }, req);
  if (!out.ok) return out;
  const st = Number(out.data && out.data.order && out.data.order.order_state);
  return { ok: true, orderState: Number.isFinite(st) ? st : null, source: out.source };
}
