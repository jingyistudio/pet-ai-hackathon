/**
 *
 * 跑法：node scripts/test-order-view.mjs
 *
 * 吃真文件：用 vm 沙盒跑小程序那份 CJS（根 package.json 是 ESM，直接 require 拿到的是空对象——
 *   见 PROJECT_STATUS「Node 当 ESM 读不到小程序 CJS 导出」），只把它 require 的 ./products、./store 换成替身。
 * 验：我的订单 / 订单详情该出哪个按钮、写哪句话；订单管理该出哪句人话、哪个按钮；
 *     申请原因清单与后端 lib/orders.js 逐字相同（后端只认清单里的字）。
 */
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const code = readFileSync(ROOT + '/miniprogram/utils/order-status.js', 'utf8');
const mod = { exports: {} };
const stubs = { './products': { imgForSku: () => '' }, './store': { getMyPet: () => null } };
vm.runInNewContext(code, {
  module: mod, exports: mod.exports, console,
  require: (p) => { if (stubs[p]) return stubs[p]; throw new Error('order-status.js 多 require 了 ' + p); },
});
const { mapOrder, AFTERSALE_REASONS } = mod.exports;

let fails = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? '  ' + extra : ''}`);
  if (!cond) fails++;
};

const base = (o) => Object.assign({
  id: 'o1', orderNo: 'MM20260914ABCDEF', status: 'paid', amountTotalCents: 990, amountPaidCents: 990,
  productSku: 'keychain', createdAt: '2026-09-14T02:00:00.000Z',
  productSnapshot: { name: '宠物肖像钥匙扣', payType: 'deposit', totalCents: 2990, depositCents: 990, balanceCents: 2000, virtual: false },
  shipping: {}, contact: '', shippingInfo: {}, refund: {}, balance: {}, aftersale: {},
}, o);

// 原因清单：前后端逐字相同
const { AFTERSALE_REASONS: BACK } = await import(pathToFileURL(ROOT + '/lib/orders.js').href);
check('申请原因清单与后端逐字相同', JSON.stringify(AFTERSALE_REASONS) === JSON.stringify(BACK));

let v = mapOrder(base());
check('已付未发货：能申请取消、不能申请退款', v.canApplyCancel && !v.canApplyRefund);
check('  …原因给的是「取消」那一组', JSON.stringify(v.applyReasons) === JSON.stringify(AFTERSALE_REASONS.cancel));
check('  …归在「待收货」', v.filterGroup === 'receiving');
check('  …没有售后小卡', v.asCard === null);

v = mapOrder(base({ aftersale: { status: 'pending', kind: 'cancel', reason: '不想要了', at: '2026-09-14T03:00:00.000Z', rounds: 1 } }));
check('在申请取消：顶部写「已经发给商家了」', /已经发给商家/.test(v.statusSub));
check('  …售后小卡：已发给商家、写着原因', v.asCard && v.asCard.title === '已发给商家' && /不想要了/.test(v.asCard.sub));
check('  …能撤回、不能再申请、步骤条让位', v.canWithdraw && !v.canApplyCancel && !v.showTimeline);
check('  …归在「售后」', v.filterGroup === 'aftersale');
check('  …后台：待你同意 / 不同意，写着原因', v.canApprove && /用户申请取消订单：不想要了/.test(v.asAdminText));

v = mapOrder(base({ aftersale: { status: 'rejected', kind: 'cancel', reason: '不想要了', rejectReason: '已经开始制作了', rounds: 1 } }));
check('被拒：小卡写「商家没有同意取消」和商家的理由', v.asCard && v.asCard.tone === 'no' && v.asCard.title === '商家没有同意取消' && /已经开始制作了/.test(v.asCard.sub));
check('  …可以「再申请一次」', v.canApplyCancel && v.applyAgain);

v = mapOrder(base({ status: 'shipped', shippingInfo: { carrier: '顺丰', trackingNo: 'SF1' } }));
check('已发货：能申请退款、原因给「退款」那一组', v.canApplyRefund && !v.canApplyCancel && JSON.stringify(v.applyReasons) === JSON.stringify(AFTERSALE_REASONS.refund));

v = mapOrder(base({ status: 'refunding', refund: { status: 'refunding', amountCents: 990, outRefundNo: 'RF1', at: '2026-08-19T08:00:00.000Z' } }));
check('老的「退款中」（没有 legs）：顶部写「商家已同意，钱正原路退回」', v.statusSub === '商家已同意，钱正原路退回');
check('  …归在「售后」、不再算「已完成」', v.filterGroup === 'aftersale');
check('  …后台：微信处理中 + 可以刷新进度', /^微信处理中/.test(v.refundAdminText) && v.canSyncRefund && !v.refundWarn);

v = mapOrder(base({ status: 'refunded', amountPaidCents: 2990, refund: { status: 'refunded', amountCents: 2990, legs: [
  { key: 'main', status: 'SUCCESS', receivedAccount: '支付用户零钱' }, { key: 'balance', status: 'SUCCESS' }] } }));
check('已退款：顶部写退回的总额', v.statusSub === '¥29.9 已原路退回');
check('  …写明退到哪', v.refundAccount === '支付用户零钱');
check('  …可以删、归在「售后」', v.canDelete && v.filterGroup === 'aftersale');
check('  …后台：已退回 ¥29.9 · 退到支付用户零钱', v.refundAdminText === '已退回 ¥29.9 · 退到支付用户零钱');

v = mapOrder(base({ amountTotalCents: 10, amountPaidCents: 10, productSnapshot: { name: 'NFC 手机贴版', payType: 'full', virtual: false },
  refund: { status: 'failed', errorCode: 'NOT_ENOUGH', error: '基本账户余额不足，请充值后重新发起',
    legs: [{ key: 'main', status: 'FAILED', code: 'NOT_ENOUGH', error: '基本账户余额不足，请充值后重新发起' }] } }));
check('退款没退成（余额不足）：后台写人话 + 重新退款', /商户号里可退的钱不够/.test(v.refundAdminText) && v.refundWarn && v.canRetryRefund);
check('  …¥0.1 已付未发货：可以标成测试单', v.canMarkTest);
check('  …买家那边照常（不把失败亮给买家）', v.asCard === null && v.statusType === 'paid');

v = mapOrder(base({ status: 'refunding', refund: { status: 'partial', legs: [
  { key: 'main', status: 'SUCCESS' }, { key: 'balance', status: 'CLOSED' }] } }));
check('只退成一部分（一笔被微信关掉）：写清 + 重新退款', /只退成了一部分/.test(v.refundAdminText) && /换个单号重发/.test(v.refundAdminText) && v.canRetryRefund);

v = mapOrder(base({ status: 'refunding', refund: { status: 'abnormal', legs: [{ key: 'main', status: 'ABNORMAL' }] } }));
check('退款异常：告诉她去商户平台手动处理，不给「重新退款」', /交易中心/.test(v.refundAdminText) && !v.canRetryRefund);

v = mapOrder(base({ status: 'shipped', shippingInfo: { carrier: '顺丰', trackingNo: 'SF9', wx: { ok: false, errcode: 48001, errmsg: 'api unauthorized' } } }));
check('微信没收到发货（接口没放行）：说人话 + 能重新告诉微信', /接口还没放行/.test(v.wxShipText) && !v.wxShipOk && v.canShipResync);
v = mapOrder(base({ status: 'shipped', shippingInfo: { carrier: '顺丰', trackingNo: 'SF9', wx: { ok: true } } }));
check('微信收到了：写「微信已收到发货信息」、不出重发按钮', v.wxShipText === '微信已收到发货信息' && !v.canShipResync);

v = mapOrder(base({ amountTotalCents: 10, amountPaidCents: 10, shippingInfo: { special: { type: 'test', wx: { ok: true } } } }));
check('已标测试单：写明、不再出按钮', v.isTestOrder && /已告诉微信这单不用发货/.test(v.testText) && !v.canMarkTest);
v = mapOrder(base({ amountTotalCents: 2900, amountPaidCents: 2900 }));
check('¥29 的单：没有「这是测试单」', !v.canMarkTest);

v = mapOrder(base({ productSnapshot: { name: '会动主页', payType: 'full', virtual: true } }));
check('数字商品：不给申请取消（一经交付不退）', !v.canApplyCancel && !v.canApplyRefund);

v = mapOrder(base({ status: 'paid', amountPaidCents: 2990, balance: { status: 'paid', cents: 2000 } }));
check('付过尾款：同意退款时提示的总额＝预约金 + 尾款', v.paidYuan === '29.9');

v = mapOrder(base({ status: 'pending_pay', amountPaidCents: 0 }));
check('待付款：归在「待付款」、不给申请（直接取消）', v.filterGroup === 'pending' && v.canCancel && !v.canApplyCancel);

// ── 2026-09-19 ──
console.log('\n09-19：已退款不催尾款 / 先发货后付尾款 / 全款单等地址 / 北京时间');
const pendingBal = { cents: 13910, status: 'pending', openedAt: '2026-09-14T03:00:00.000Z' };
v = mapOrder(base({ balance: pendingBal }));
check('shop-1 已付预约金 + 尾款单：待付尾款', v.balanceDue && v.balanceDueYuan === '139.1' && v.shipText === '待付尾款');
v = mapOrder(base({ status: 'shipped', shippingInfo: { carrier: '中通', trackingNo: 'ZT1' }, balance: pendingBal }));
check('  …已发货、尾款没付：照样能付尾款', v.balanceDue);
v = mapOrder(base({ status: 'refunded', balance: pendingBal, refund: { status: 'refunded', amountCents: 2990, legs: [{ key: 'main', status: 'SUCCESS' }] } }));
check('  …已退款（线上 v98 后端不会作废尾款单）：不再是待付尾款、不出「客服确认后再付」', !v.balanceDue && !v.balanceActive && v.statusSub === '¥29.9 已原路退回');
v = mapOrder(base({ status: 'refunding', balance: pendingBal, refund: { status: 'refunding', amountCents: 2990 } }));
check('  …退款中：也不是待付尾款', !v.balanceDue);
v = mapOrder(base({ status: 'refunded', balance: Object.assign({}, pendingBal, { status: 'void' }), refund: { status: 'refunded' } }));
check('  …新后端作废的尾款单：后台写「已作废」', v.balanceVoid && /已作废/.test(v.balanceAdminText) && !v.balanceWarn);
v = mapOrder(base({ status: 'refunding', amountPaidCents: 16900, balance: { cents: 13910, status: 'paid', paidCents: 13910 },
  refund: { status: 'partial', amountCents: 16900, errorCode: 'LATE_BALANCE', legs: [
    { key: 'main', status: 'SUCCESS' }, { key: 'balance', status: 'FAILED', code: 'LATE_BALANCE', amountCents: 13910 }] } }));
check('  …退款后又付进来的尾款：后台写清、给「重新退款」', /又付了一笔尾款 ¥139\.1/.test(v.refundAdminText) && v.canRetryRefund && v.refundWarn, v.refundAdminText);
check('  …买家看到「钱正原路退回」、总额是两笔', v.statusSub === '商家已同意，钱正原路退回' && v.refundYuan === '169');
v = mapOrder(base({ balance: { cents: 12000, status: 'paid', paidCents: 13910, flag: 'amount_mismatch' } }));
check('shop-5 实收和定的对不上：后台醒目写出来', v.balanceWarn && /实收 ¥139\.1.*¥120/.test(v.balanceAdminText), v.balanceAdminText);
v = mapOrder(base({ balance: { cents: 12000, status: 'paid', flag: 'duplicate', extra: [{ tradeNo: 'T2', cents: 12000 }] } }));
check('  …收了两次：告诉她去商户平台退掉', v.balanceWarn && /多收了一笔尾款 ¥120/.test(v.balanceAdminText));

const shippedDeposit = (wx, bal) => base({ status: 'shipped', shippingInfo: { carrier: '中通', trackingNo: 'ZT1', wx }, balance: bal });
v = mapOrder(shippedDeposit({ ok: true, legs: [{ key: 'main', ok: true }] }, { cents: 13910, status: 'paid', tradeNo: 'TXB' }));
check('shop-4 先发货后付尾款、尾款那笔没登记：不算微信都收到了、给「重新告诉微信」', !v.wxShipOk && v.canShipResync && /尾款那一笔/.test(v.wxShipText), v.wxShipText);
v = mapOrder(shippedDeposit({ ok: true, legs: [{ key: 'main', ok: true }, { key: 'balance', ok: true }] }, { cents: 13910, status: 'paid', tradeNo: 'TXB' }));
check('  …两笔都登记了：微信已收到、不出按钮', v.wxShipOk && !v.canShipResync && v.wxShipText === '微信已收到发货信息');
v = mapOrder(shippedDeposit({ ok: true, legs: [{ key: 'main', ok: true }] }, pendingBal));
check('  …尾款还没付：只有一笔是对的、不出按钮', v.wxShipOk && !v.canShipResync);
v = mapOrder(base({ status: 'shipped', shippingInfo: { carrier: '中通', trackingNo: 'ZT1' } }));
check('  …09-14 之前发的货（没有登记记录）：给「重新告诉微信」并说明', v.canShipResync && /09-14 之前/.test(v.wxShipText));

const fullTag = (o) => base(Object.assign({ amountTotalCents: 2900, amountPaidCents: 2900, productSku: 'nfc-silicone',
  productSnapshot: { name: '宠物防丢牌', payType: 'full', virtual: false } }, o));
v = mapOrder(fullTag());
check('shop-2 全款实物单、没地址（2026-10-18 起：选收货地址，不再让加客服微信）：顶部写选好收货地址、物流写收到地址后发出', v.needAddress && /选好收货地址/.test(v.statusSub) && !/微信/.test(v.statusSub) && v.shipText === '收到地址后发出', v.statusSub);
check('  …没有 emoji', !/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(v.statusSub + v.shipText));
check('  …预约金单不受影响', !mapOrder(base()).needAddress && mapOrder(base()).statusSub === '点右上角联系客服确认款式，我们就开始做');
check('  …有真实收货信息的不提醒', !mapOrder(fullTag({ shipping: { name: '张三', address: '上海' }, contact: '13800000000' })).needAddress);
check('  …数字商品不提醒', !mapOrder(fullTag({ productSnapshot: { name: '会动主页', payType: 'full', virtual: true } })).needAddress);
check('  …在申请取消时不提醒（顶部让位给申请）', !mapOrder(fullTag({ aftersale: { status: 'pending', kind: 'cancel', reason: '其他' } })).needAddress);
check('  …发了货就不提醒', !mapOrder(fullTag({ status: 'shipped', shippingInfo: { carrier: '中通', trackingNo: 'Z' } })).needAddress);

v = mapOrder(base({ createdAt: '2026-09-18T23:30:00.000Z' }));
check('shop-9 北京时间早上 7:30 下的单：列表和详情都是 9 月 19 日', v.date === '2026-09-19' && v.dateShort === '9月19日', `${v.date} ${v.dateShort}`);
v = mapOrder(base({ createdAt: '2026-09-19T15:59:00.000Z' }));
check('  …北京时间 23:59：还是当天', v.date === '2026-09-19' && v.dateShort === '9月19日');
v = mapOrder(base({ createdAt: '2026-09-19T01:00:00+08:00' }));
check('  …带 +08:00 的串也对', v.date === '2026-09-19');
v = mapOrder(base({ createdAt: '2026-09-18 23:30:00' }));
check('  …不带时区的串：退回原来截前 10 位（不猜）', v.date === '2026-09-18');
v = mapOrder(base({ createdAt: 'garbage' }));
check('  …解析不了：不崩、原样兜底', v.date === 'garbage' && v.dateShort === 'garbage');
v = mapOrder(base({ status: 'shipped', shippingInfo: { carrier: '中通', trackingNo: 'Z', shippedAt: '2026-09-18T20:00:00.000Z' } }));
check('  …发货日期同样按北京时间', v.shippedAt === '2026-09-19');
v = mapOrder(base({ aftersale: { status: 'pending', kind: 'cancel', reason: '其他', at: '2026-09-18T17:00:00.000Z' } }));
check('  …售后小卡的日期也是', /9月19日/.test(v.asCard.sub) && /9月19日/.test(v.asAdminText));

console.log(fails ? `\n❌ ${fails} 项没过` : '\n✅ 全部通过');
process.exit(fails ? 1 : 0);
