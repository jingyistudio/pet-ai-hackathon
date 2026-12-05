/**
 * utils/order-status.js · 后端订单(api.getOrders/getOrder 返回的 order 对象) → 页面展示形态。
 *   「微信有没有收到发货」、测试单；「退款中 / 已退款 / 在申请」归到单独的「退款/售后」筛选。
 */
const { imgForSku } = require('./products');
const store = require('./store');

const STATUS_MAP = {
  pending_pay: { label: '待支付', type: 'pending' },
  paid: { label: '已支付', type: 'paid' },
  shipped: { label: '已发货', type: 'shipped' },
  delivered: { label: '已送达', type: 'delivered' },
  refunding: { label: '退款中', type: 'refunding' },
  refunded: { label: '已退款', type: 'refunded' },
  canceled: { label: '已取消', type: 'canceled' },
};

// 申请原因：与后端 lib/orders.js AFTERSALE_REASONS 逐字相同（后端只认清单里的字，改一处必须两处一起改）。
const AFTERSALE_REASONS = {
  cancel: ['不想要了', '拍错了', '等太久了', '想换款式', '其他'],
  refund: ['有破损', '印错了', '发错货', '其他问题'],
  return: ['不想要了', '拍错了', '不喜欢', '其他'],
};
// 无理由退货的天数（与后端 lib/orders.js RETURN_WINDOW_DAYS 一致；从确认收货那天起算，后端会再核一次）
const RETURN_WINDOW_DAYS = 7;
// 买家寄回用的快递公司（后端只要求非空、≤20 字）
const RETURN_CARRIERS = ['顺丰速运', '中通快递', '圆通速递', '申通快递', '韵达快递', '京东快递', '邮政 EMS', '其他'];

function yuan(cents) {
  return String(Math.round(cents || 0) / 100).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

// 北京时间的「YYYY-MM-DD」（2026-09-19 · shop-9）。
// 后端给的时间是 UTC 的「…Z」串，原来直接截前 10 位＝UTC 日期：北京时间早上 8 点前下的单、提的售后，
//   列表和详情都显示成前一天，跟客服对日期时对不上。现在加 8 小时再取 UTC 年月日——和手机设在哪个时区无关，
//   列表「M月D日」与详情「下单时间」仍同源、永远是同一天。
// 只处理带时区的串（Z / +08:00）；不带时区的（iOS 也解析不了「YYYY-MM-DD HH:mm:ss」）或解析失败 → 退回原来截前 10 位。
function cnDate(iso) {
  if (!iso) return '';
  const s = String(iso);
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return s.slice(0, 10);
  const t = new Date(s).getTime();
  if (isNaN(t)) return s.slice(0, 10);
  const d = new Date(t + 8 * 3600 * 1000);
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}

// 列表卡顶部用的短日期「M月D日」：比长订单号短得多，放顶部不挤、不裁、不错位。
// 与详情页「下单时间」同样走 cnDate（北京时间），保证两页永远是同一天。异常串兜底原样返回。
function shortDate(iso) {
  if (!iso) return '';
  const s = cnDate(iso);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  return parseInt(m[2], 10) + '月' + parseInt(m[3], 10) + '日';
}

// 「M月D日 HH:mm」（本机时区）：后台「几点核对过退款」用。
function timeLabel(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return '';
  const p = (n) => (n < 10 ? '0' + n : '' + n);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

// 收货信息展示（订单详情「收货信息」卡）：
// ① 境内库就绪前(后端 DATA_RESIDENCY!=='cn')shipping/contact 存的是占位串——检测到就按「没有」处理，
//    绝不把占位串亮给用户；② 买家侧手机号中间四位打码（138****5678），原始 contact 仍留给 admin 页。
const PII_HOLD = '[内测·境内库就绪前不入库]';
function piiText(v) {
  const s = String(v == null ? '' : v).trim();
  return (!s || s.indexOf(PII_HOLD) !== -1) ? '' : s;
}
function maskPhone(s) {
  return String(s || '').replace(/(\d{3})\d{4}(\d{4})/g, '$1****$2');
}

// 微信退款没退成 / 异常 → 给商家的一句人话（只在后台显示；买家侧不看这些）。
function refundProblemText(leg, fallbackCode, fallbackMsg) {
  const st = (leg && leg.status) || '';
  const code = (leg && leg.code) || fallbackCode || '';
  const msg = (leg && leg.error) || fallbackMsg || '';
  if (st === 'ABNORMAL') return '钱没退进对方账户（比如对方银行卡注销了），要去微信支付商户平台「交易中心」手动处理这一笔。';
  if (st === 'CLOSED') return '微信把这笔退款关掉了，点「重新退款」会换个单号重发。';
  if (st === 'UNKNOWN') return '发退款时网络断了一下，不确定微信收到没有。系统会自己去问，也可以点「刷新退款进度」。';
  switch (code) {
    case 'NOT_ENOUGH': return '商户号里可退的钱不够。去微信支付商户平台充一点钱，再点「重新退款」。';
    case 'USER_ACCOUNT_ABNORMAL': return '对方的微信支付账户异常（比如注销了），原路退不回去，要在商户平台手动处理。';
    case 'FREQUENCY_LIMITED': return '点得太快了，过一分钟再点「重新退款」。';
    case 'RESOURCE_NOT_EXISTS': return '上次的退款申请没送到微信，钱没有动，可以直接「重新退款」。';
    case 'SIGN_ERROR': return '退款用的支付密钥对不上，要技术同学检查支付配置。';
    // 2026-09-19（shop-1）：退款之后用户又付进来一笔尾款（退款前一刻打开的付款单），后端照实记了、没自动退。
    case 'LATE_BALANCE': return '退款之后对方又付了一笔尾款' + (leg && typeof leg.amountCents === 'number' ? ' ¥' + yuan(leg.amountCents) : '') + '，这笔还没退。点「重新退款」原路退回。';
    default: return msg ? ('微信说：' + msg) : '这次没退成，可以再点「重新退款」。';
  }
}

// 「告诉微信发货」没成功 → 一句人话（后台用）。
function shipProblemText(wx) {
  const code = wx && wx.errcode;
  const msg = (wx && wx.errmsg) || '';
  if (code === 48001 || code === 41001 || code === 40001) return '发货接口还没放行，要在云托管「云调用 → 微信令牌权限」里加上发货那一条。';
  if (code === 10060001) return '微信那边查不到这笔付款。';
  if (code == null) return msg || '没连上微信，点「重新告诉微信」再试一次。';
  return '微信说：' + (msg || '没收下') + '（' + code + '）';
}

// 正常履约流(有横向步骤条)：待支付→已支付→已发货→已送达；退款/取消不在此列。
const NORMAL_FLOW = { pending_pay: 1, paid: 1, shipped: 1, delivered: 1 };

// 发货进度步骤条（订单详情页 · 横向 4 节点：下单 → 付款 → 发货 → 完成）。
//   只在正常流显示；退款/取消态返回空数组、页面只显状态 + 说明
//   （退款流分支塞进横向条会挤，改由状态 hero + 退款进度提示承载，见详情页）。
//   每个节点 state ∈ 'done'(已过) | 'active'(当前·高亮) | 'todo'(未到·灰)。
function buildSteps(status, isDeposit, balanceDone) {
  if (!NORMAL_FLOW[status]) return [];
  return [
    { label: '下单', state: 'done' }, // 订单已存在 → 下单必然完成
    { label: isDeposit ? '付预约金' : '付款', state: status === 'pending_pay' ? 'active' : 'done' },
    {
      // 预约金单付完款的下一步是【跟客服确认款式】，不是发货——把这一节标成"发货"会让用户
      // 以为东西已经在寄了，然后干等。全款单不受影响，仍是"发货"。
      // 预约金单：付清尾款之后这一节就算走完了（接下来才是发货）
      label: isDeposit ? '确认款式' : '发货',
      state: (status === 'shipped' || status === 'delivered' || balanceDone) ? 'done' : (status === 'paid' ? 'active' : 'todo'),
    },
    {
      label: '完成',
      state: status === 'delivered' ? 'done' : (status === 'shipped' ? 'active' : 'todo'),
    },
  ];
}

// order = api.getOrders()/getOrder() 返回的后端订单对象（camelCase：orderNo/productSnapshot/shippingInfo/refund…）。
// 不该用管理员自己本机缓存的宠物 mockup 图；我的订单/详情两页不传，保持原「读本机当前宠物」行为）。
function mapOrder(order, petIdOverride) {
  if (!order) return null;
  const snap = order.productSnapshot || {};
  const st = STATUS_MAP[order.status] || { label: order.status || '', type: 'pending' };
  let petId = petIdOverride;
  if (petId === undefined) {
    petId = '';
    try { petId = ((store.getMyPet && store.getMyPet()) || {}).id || ''; } catch (e) {}
  }
  const img = imgForSku(order.productSku, petId) || snap.cardUrl || '';
  const shipInfo = order.shippingInfo || {};
  const refund = order.refund || {};
  // 收货信息（订单详情「收货信息」卡）：后端 shipping={name,address} + contact(电话)；占位串→空。
  const shipTo = order.shipping || {};
  const receiverName = piiText(shipTo.name);
  const receiverAddress = piiText(shipTo.address);
  const receiverPhone = maskPhone(piiText(order.contact));
  const virtual = !!snap.virtual;
  // 虚拟商品付款即时到账、我方状态机不会再往 shipped/delivered 走（无实物可寄），永远停在 paid——
  // 视同终态，否则这类单永远不满足「终态才能删」的条件、删不掉。
  const isVirtualPaid = order.status === 'paid' && virtual;
  const isTerminal = order.status === 'delivered' || order.status === 'refunded' || order.status === 'canceled';

  // 🧾 预约金单：后端快照里带了 payType/totalCents/depositCents/balanceCents（见 lib/orders.js）。
  //    没有这些字段的是历史全款单，isDeposit=false，下面一切展示与从前一致。
  const isDeposit = snap.payType === 'deposit';
  // 尾款阶段（后端 orders.balance）：客服确认款式后生成尾款单，用户在小程序里付掉。
  const bal = order.balance || {};
  // 🔴 2026-09-19（shop-1）：只有「已付预约金 / 已发货 / 已收货」的单才算待付尾款。原来只看尾款自己的状态——
  //   订单已经退款了，列表还写「待付尾款」、详情底部主按钮还是「去付尾款」，一点就真扣钱、系统里退不掉。
  //   线上 v98 后端退款时不会把尾款单作废（新后端会作废成 void），所以这里必须自己看订单状态。
  const balanceActive = order.status === 'paid' || order.status === 'shipped' || order.status === 'delivered';
  const balanceDue = bal.status === 'pending' && balanceActive; // 待付尾款
  const balanceDone = bal.status === 'paid';             // 尾款已付清
  const balanceDueYuan = typeof bal.cents === 'number' ? yuan(bal.cents) : '';
  const depositYuan = typeof snap.depositCents === 'number' ? yuan(snap.depositCents) : '';
  const balanceYuan = typeof snap.balanceCents === 'number' ? yuan(snap.balanceCents) : '';
  const totalYuan = typeof snap.totalCents === 'number' ? yuan(snap.totalCents) : '';

  // ── 售后申请（后端 orders.aftersale）──
  const as = order.aftersale || {};
  const asStatus = as.status || '';
  const asPending = asStatus === 'pending';
  // 无理由退货（2026-10-18）：商家同意后进 returning——先等买家寄回（wait_ship），买家填了单号后等商家收到（shipped），收到了才退款。
  const asReturning = asStatus === 'returning';
  const asActive = asPending || asReturning;           // 有一件售后正在处理：不能再申请别的、不能改地址、不能删
  const asIsReturn = as.kind === 'return';
  const returnStage = asReturning ? (as.returnStage || 'wait_ship') : '';
  const returnTo = asReturning ? piiText(as.returnTo) : '';
  const returnShip = (asReturning && as.returnShip) || null;
  const returnShipText = returnShip ? [returnShip.carrier, returnShip.trackingNo].filter(Boolean).join(' ') : '';
  const asKindLabel = as.kind === 'refund' ? '退款' : (asIsReturn ? '无理由退货' : '取消订单');
  // ── 退款（后端 orders.refund；09-14 起按笔记 legs）──
  const legs = Array.isArray(refund.legs) ? refund.legs : [];
  const badLeg = legs.find((l) => ['FAILED', 'CLOSED', 'ABNORMAL', 'UNKNOWN'].indexOf(l.status) >= 0) || null;
  const doneLeg = legs.find((l) => l.status === 'SUCCESS' && l.receivedAccount) || null;
  const refundYuan = typeof refund.amountCents === 'number' ? yuan(refund.amountCents) : yuan(order.amountPaidCents || order.amountTotalCents);
  // 全款实物单（防丢牌等）：下单时在结算页选收货地址（2026-10-18 起，微信地址簿 + 单独同意）。
  //   还没有收货信息的（老单：2026-10-18 之前付的，当时是加客服发地址；或者地址被到期清除了）→ needAddress，
  //   订单详情给“选择收货地址”入口，别让人干等、寄不出，微信按超时未发货催。
  const needAddress = !isDeposit && !virtual && order.status === 'paid' && !asActive
    && !(receiverName || receiverAddress || receiverPhone);

  // 无理由退货窗口：只给已确认收货、实物、非预约金（定制）的单；超过 7 天就不出这个选项（后端会再核一次）
  const winBase = Date.parse(shipInfo.deliveredAt || shipInfo.shippedAt || order.paidAt || order.createdAt || '');
  const returnLeftDays = isFinite(winBase) ? Math.ceil((winBase + RETURN_WINDOW_DAYS * 86400000 - Date.now()) / 86400000) : 0;
  const canApplyReturn = order.status === 'delivered' && !virtual && !isDeposit && !asActive && returnLeftDays > 0;

  let shipText = '—';
  if (snap.virtual) shipText = '已交付 · 即时生效';
  else if (order.status === 'shipped' || order.status === 'delivered') {
    shipText = [shipInfo.carrier, shipInfo.trackingNo].filter(Boolean).join(' ') || '已发货';
  } else if (order.status === 'paid') {
    if (balanceDue) shipText = '待付尾款';
    else if (balanceDone) shipText = '待发货';
    else if (needAddress) shipText = '收到地址后发出'; // 买家页和后台卡片共用这一格，两边读都成立
    else shipText = isDeposit ? '待客服确认款式' : '待发货';
  }
  else if (order.status === 'pending_pay') shipText = isDeposit ? '待支付预约金' : '待支付';

  let statusSub = '';
  if (order.status === 'pending_pay') statusSub = isDeposit ? '预约金还没付' : '还没完成支付';
  // 预约金单最容易被误读成"付完就等收货"——这句必须点明"下一步是加客服"，否则用户会干等。
  else if (asPending) statusSub = asKindLabel + '的申请已经发给商家了';
  else if (asReturning) statusSub = returnStage === 'shipped' ? '已寄回，商家收到后就退款给你' : '商家同意退货了，请把牌寄回去';
  else if (order.status === 'paid') {
    if (balanceDue) statusSub = '款式已确认，付清尾款我们就开工';
    else if (balanceDone) statusSub = '已付清，我们正在为你制作';
    else if (needAddress) statusSub = '还差一步：选好收货地址，我们就安排发出';
    else if (isDeposit) statusSub = '点右上角联系客服确认款式，我们就开始做';
    else statusSub = (receiverName || receiverAddress || receiverPhone) ? '地址已记下，我们会尽快为你发出' : '商家会尽快为你处理';
  }
  else if (order.status === 'shipped') statusSub = '已发货，注意查收';
  else if (order.status === 'delivered') statusSub = '已完成';
  else if (order.status === 'refunding') statusSub = '商家已同意，钱正原路退回';
  else if (order.status === 'refunded') statusSub = '¥' + refundYuan + ' 已原路退回';

  // 买家侧「售后」那张小卡：在等 / 被拒 / 已同意（已同意且还没退完时才出，退完了 hero 已经说清楚）。
  let asCard = null;
  if (asPending) {
    asCard = { tone: 'wait', title: '已发给商家', sub: '原因：' + (as.reason || '其他') + ' · ' + shortDate(as.at) + '。商家处理后，结果会显示在这里。' };
  } else if (asReturning) {
    asCard = returnStage === 'shipped'
      ? { tone: 'wait', title: '已寄回，等商家收到', sub: '寄回单号：' + (returnShipText || '—') + '。商家确认收到后，钱会原路退回。' }
      : { tone: 'wait', title: '商家同意退货了', sub: '请把牌寄到下面这个地址，寄出后在这里填快递单号。寄回运费由你承担；商家收到后退款。' };
  } else if (asStatus === 'rejected') {
    asCard = { tone: 'no', title: '商家没有同意' + (as.kind === 'refund' ? '退款' : (asIsReturn ? '退货' : '取消')), sub: '商家说：' + (as.rejectReason || '—') };
  } else if (asStatus === 'approved' && order.status !== 'refunding' && order.status !== 'refunded') {
    asCard = { tone: 'wait', title: '商家已同意', sub: '正在安排退款，稍后会原路退回。' };
  }

  // 后台看的：申请那一行 / 退款那一行 / 微信发货那一行 / 测试单那一行。
  let asAdminText = '';
  if (asPending) asAdminText = '用户申请' + asKindLabel + '：' + (as.reason || '其他') + (as.note ? '（' + as.note + '）' : '') + ' · ' + shortDate(as.at) + (as.rounds > 1 ? ' · 第 ' + as.rounds + ' 次' : '');
  else if (asReturning) asAdminText = returnStage === 'shipped'
    ? '买家已寄回：' + (returnShipText || '—') + ' · 货到了、看过没问题，就点「确认收到并退款」'
    : '已同意退货 · 等买家寄回' + (returnTo ? '（寄到：' + returnTo + '）' : '');
  else if (asStatus === 'rejected') asAdminText = '已拒绝' + asKindLabel + '：' + (as.rejectReason || '');
  else if (asStatus === 'approved') asAdminText = '已同意' + asKindLabel;

  const rs = refund.status || '';
  let refundAdminText = '';
  if (rs === 'failed') refundAdminText = '退款没退成。' + refundProblemText(badLeg, refund.errorCode, refund.error);
  else if (rs === 'partial') refundAdminText = '只退成了一部分。' + refundProblemText(badLeg, refund.errorCode, refund.error);
  else if (rs === 'abnormal') refundAdminText = refundProblemText(badLeg || { status: 'ABNORMAL' });
  else if (order.status === 'refunding') {
    refundAdminText = (badLeg && badLeg.status === 'UNKNOWN') ? refundProblemText(badLeg) : ('微信处理中' + (refund.checkedAt ? ' · ' + timeLabel(refund.checkedAt) + ' 核对过' : ''));
  }
  else if (order.status === 'refunded') refundAdminText = '已退回 ¥' + refundYuan + (doneLeg ? ' · 退到' + doneLeg.receivedAccount : '');
  const refundWarn = rs === 'failed' || rs === 'partial' || rs === 'abnormal' || !!(badLeg && badLeg.status === 'UNKNOWN');

  let balanceAdminText = '';
  if (bal.status === 'void') balanceAdminText = '已作废（退款时关掉了）';
  else if (bal.flag === 'duplicate') {
    const ex = (Array.isArray(bal.extra) && bal.extra.length) ? bal.extra[bal.extra.length - 1] : {};
    balanceAdminText = '多收了一笔尾款 ¥' + yuan(ex.cents) + '，要去微信支付商户平台「交易中心」退掉这一笔';
  } else if (bal.flag === 'amount_mismatch') {
    balanceAdminText = '实收 ¥' + yuan(bal.paidCents) + '，和定的 ¥' + yuan(bal.cents) + ' 对不上（多半是改价前的付款单），差额跟对方在微信里对一下';
  }

  //   ⚠️ 微信的物流消息只给状态码、没有「几点签收」，所以快递那一格写「上次查到：已签收（几点查的）」，不写成签收时刻。
  const lgInfo = shipInfo.logistics || {};
  const byText = { user: '用户点的', wx: '微信确认收货组件', auto: '满 10 天系统自动确认' };
  const tl = [];
  if (shipInfo.shippedAt) tl.push('发货 ' + timeLabel(shipInfo.shippedAt));
  if (shipInfo.deliveredAt) {
    tl.push('确认收货 ' + timeLabel(shipInfo.deliveredAt) + (byText[shipInfo.deliveredBy] ? '（' + byText[shipInfo.deliveredBy] + '）' : ''));
    if (!virtual && !isDeposit) {
      const dl = new Date(Date.parse(shipInfo.deliveredAt) + RETURN_WINDOW_DAYS * 86400000).toISOString();
      tl.push('无理由退货可到 ' + shortDate(dl));
    }
  }
  if (lgInfo.lastText) tl.push('快递上次查到：' + lgInfo.lastText + (lgInfo.lastAt ? '（' + timeLabel(lgInfo.lastAt) + ' 查询）' : ''));
  const timelineText = tl.join(' · ');

  const wx = shipInfo.wx || null;
  const wxLegs = (wx && Array.isArray(wx.legs)) ? wx.legs : [];
  // 先发货后付尾款（shop-4）：预约金那笔登记过了、尾款那笔还没登记成功——整体不能算「微信都收到了」。
  const balanceShipMissing = !!wx && wx.ok && balanceDone && wxLegs.length > 0 && !wxLegs.some((l) => l.key === 'balance' && l.ok);
  const wxShipOk = !!(wx && wx.ok) && !balanceShipMissing;
  const shippedWithNo = (order.status === 'shipped' || order.status === 'delivered') && !!shipInfo.trackingNo;
  const wxShipText = !wx ? (shippedWithNo ? '没有「告诉微信发货」的记录（09-14 之前发的货），点「重新告诉微信」补上' : '')
    : (balanceShipMissing ? '微信还没收到尾款那一笔的发货信息，点「重新告诉微信」补上'
      : (wx.ok ? '微信已收到发货信息' : '微信还没收到：' + shipProblemText(wx)));
  const special = shipInfo.special || null;
  const isTestOrder = !!(special && special.type === 'test');
  const testText = !isTestOrder ? '' : (special.wx && special.wx.ok ? '测试单 · 已告诉微信这单不用发货' : '测试单 · 微信那边没报备上（' + shipProblemText(special.wx || {}) + '）可去微信后台「发货信息管理 → 特殊发货报备」手动报');

  // 筛选分组（我的订单页）：在申请 / 退款中 / 已退款 → 退款/售后；其余按履约阶段。
  let filterGroup = 'done';
  if (asActive || order.status === 'refunding' || order.status === 'refunded') filterGroup = 'aftersale';
  else if (order.status === 'pending_pay') filterGroup = 'pending';
  else if (order.status === 'paid' || order.status === 'shipped') filterGroup = 'receiving';

  return {
    id: order.id,
    no: order.orderNo,
    petId: order.petId || '',
    isNfc: /^nfc-/.test(order.productSku || '') || (Array.isArray(snap.items) && snap.items.some((it) => /^nfc-/.test(it.skuId || ''))),
    product: snap.name || '订单',
    img: img,
    amount: yuan(order.amountTotalCents), // ＝这一单实际扣的钱（预约金单＝预约金）
    amountCents: order.amountTotalCents || 0,
    // 实收合计（预约金 + 已付的尾款）＝同意退款时会原路退回的总额（后台「同意并退款」弹窗里写这个数）
    paidYuan: yuan(order.amountPaidCents || order.amountTotalCents),
    isDeposit: isDeposit,
    depositYuan: depositYuan,   // 已付的预约金
    balanceYuan: balanceYuan,   // 尾款（客服在微信里收）
    totalYuan: totalYuan,       // 商品总价
    // 预约金单永远走客服（确认款式/收尾款都在微信里），所以详情页的主行动就是联系客服。
    depositNote: isDeposit ? '预约金在开始制作前可全额退，在这页申请取消即可' : '',
    balanceDue: balanceDue,               // 有一笔待支付的尾款 → 列表/详情出「去付尾款」（订单已退款 / 在退款时恒为 false）
    balanceDone: balanceDone,             // 尾款已付清
    balanceActive: balanceActive,         // 订单还在正常进行（详情页「尾款（客服确认后再付）」那一行只在这时出）
    balanceVoid: bal.status === 'void',   // 退款时作废的尾款单（后台卡片用）
    balanceAdminText: balanceAdminText,   // 后台卡片：尾款作废 / 实收对不上 / 收了两次
    balanceWarn: !!bal.flag,
    balanceDueYuan: balanceDueYuan,       // 待付的尾款金额（元）
    balanceNote: bal.note || '',          // 客服备注（比如"老客优惠"）
    // 后台「生成尾款单」表单的默认金额（分）＝快照里算好的 总价−预约金。客服可改。
    balanceCentsDefault: (typeof snap.balanceCents === 'number' ? snap.balanceCents : 0),
    date: cnDate(order.createdAt),         // 北京时间（shop-9）
    dateShort: shortDate(order.createdAt), // 列表卡顶部短日期「M月D日」
    status: st.label,
    statusType: st.type,
    statusSub: statusSub,
    filterGroup: filterGroup,
    virtual: virtual,
    needAddress: needAddress,             // 全款实物单等你把收货地址发给客服（shop-2）
    shipText: shipText,
    carrier: shipInfo.carrier || '',
    trackingNo: shipInfo.trackingNo || '',
    refundStatus: rs,
    refundReason: refund.reason || '',
    refundYuan: refundYuan,
    refundAccount: doneLeg ? doneLeg.receivedAccount : '',
    // 发货进度步骤条(横向4节点) + 是否可去支付 + 发货时间（订单详情页用；admin 页忽略这些多余字段无影响）。
    steps: buildSteps(order.status, isDeposit, balanceDone),
    showTimeline: !!NORMAL_FLOW[order.status] && !asActive, // 在申请时步骤条让位给「售后」小卡，别两套进度打架
    canPay: order.status === 'pending_pay',
    shippedAt: cnDate(shipInfo.shippedAt),
    // T-ORD：取消(仅未支付) / 确认收货(仅已发货) / 删除(终态或已付虚拟商品)——按钮层面的可见性，
    // 后端各 handler 会再校验一次状态。
    canCancel: order.status === 'pending_pay',
    canConfirmReceipt: order.status === 'shipped',
    // 发货前可以改收货地址（2026-10-18）：已付款、还没发货、不是数字商品、没有在等处理的售后申请
    canEditAddress: order.status === 'paid' && !virtual && !asActive,
    canDelete: (isTerminal || isVirtualPaid) && !asActive,
    canAftersale: order.status === 'paid' || order.status === 'shipped' || order.status === 'delivered',
    // 售后申请（2026-09-14）：定制品退不退由商家判，用户这边只能「申请」。数字商品不退（后端也会挡）。
    canApplyCancel: order.status === 'paid' && !virtual && !asActive,
    canApplyRefund: (order.status === 'shipped' || order.status === 'delivered') && !virtual && !asActive,
    canApplyReturn: canApplyReturn,        // 已收货 7 天内、没用过的牌：可以无理由退货（买家出寄回运费）
    returnLeftDays: canApplyReturn ? returnLeftDays : 0,
    applyReasons: AFTERSALE_REASONS[order.status === 'paid' ? 'cancel' : 'refund'],
    // 申请半屏：已收货且在 7 天内 → 先选「无理由退货 / 质量问题退款」两种，再选原因；其余只有一种，直接选原因
    applyKinds: canApplyReturn
      ? [{ kind: 'return', title: '无理由退货', sub: '还剩 ' + returnLeftDays + ' 天 · 没用过、没损坏的牌，寄回后退款' },
         { kind: 'refund', title: '有质量问题', sub: '破损、印错、发错货，商家核实后退款或补发' }]
      : [],
    reasonsByKind: AFTERSALE_REASONS,
    applyLabel: asStatus === 'rejected' ? '再申请一次'
      : (order.status === 'paid' ? '申请取消' : (canApplyReturn ? '申请退货退款' : '申请退款')),
    applyAgain: asStatus === 'rejected',   // 被拒过：按钮叫「再申请一次」
    // 能撤回：还在等商家，或商家同意了退货但买家还没寄（寄出以后要撤请联系客服，后端也这么判）
    canWithdraw: asPending || (asReturning && returnStage === 'wait_ship'),
    asStatus: asStatus,
    asPending: asPending,
    asReturning: asReturning,
    asActive: asActive,
    asIsReturn: asIsReturn,
    returnStage: returnStage,
    returnTo: returnTo,                    // 商家写的寄回地址（买家页有「复制」；后台那一行也显示）
    returnShipText: returnShipText,
    canSubmitReturnShip: asReturning && returnStage === 'wait_ship',   // 买家：去填寄回单号
    returnCarriers: RETURN_CARRIERS,
    asKindLabel: asKindLabel,
    asCard: asCard,
    // 后台（订单管理）用
    asAdminText: asAdminText,
    timelineText: timelineText,
    canCheckLogistics: (order.status === 'shipped' || order.status === 'delivered' || order.status === 'refunding' || order.status === 'refunded') && !!shipInfo.trackingNo,
    canApprove: asPending,
    canReturnReceived: asReturning && returnStage === 'shipped',   // 后台：货到了，确认收到并退款
    refundAdminText: refundAdminText,
    refundWarn: refundWarn,
    canRetryRefund: rs === 'failed' || rs === 'partial' || !!(badLeg && badLeg.status === 'UNKNOWN'),
    canSyncRefund: order.status === 'refunding',
    wxShipOk: wxShipOk,
    wxShipText: wxShipText,
    // 2026-09-19（shop-4）：预约金那笔登记成功、尾款那笔还没登记（先发货后付尾款）也要能「重新告诉微信」；
    //   从来没登记过的老单（09-14 之前发的货，那时这一步其实没走通）同样给这个按钮。
    canShipResync: shippedWithNo && (!wx || !wx.ok || balanceShipMissing),
    isTestOrder: isTestOrder,
    testText: testText,
    canMarkTest: order.status === 'paid' && (order.amountTotalCents || 0) <= 100 && !balanceDone && !isTestOrder,
    // 收货信息卡（订单详情页）：三个值都已滤掉占位串；虚拟商品无需物流、或没有任何真实收货数据 → 整卡不显示。
    receiverName: receiverName,
    receiverPhone: receiverPhone,
    receiverAddress: receiverAddress,
    hasShipping: !virtual && !!(receiverName || receiverAddress || receiverPhone),
    // admin 页要看买家联系方式(原样不打码)；买家侧详情页用上面打码后的 receiverPhone。
    // ⚠️ 但必须过 piiText：老订单里存的是内部占位串「[内测·境内库就绪前不入库]」，那不是联系方式，
    //    过滤掉之后 wx:if="{{item.contact}}" 会把整行藏起来，正是我们要的。
    contact: piiText(order.contact || ''),
    lineItems: (Array.isArray(snap.items) && snap.items.length > 1)
      ? snap.items.map((it) => ({ name: it.name || '', qty: it.qty || 1, amount: yuan((it.priceCents || 0) * (it.qty || 1)) }))
      : [],
  };
}

module.exports = { mapOrder, AFTERSALE_REASONS, RETURN_CARRIERS, RETURN_WINDOW_DAYS };
