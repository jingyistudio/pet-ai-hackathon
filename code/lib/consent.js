// 「单独同意」：存收货地址之前，让用户单独点一次同意（2026-10-18 · 小程序内完整购物流程）。
//
// 为什么要有：线上数据库在境外（Neon，美国），真实姓名 / 手机号 / 收货地址写进去＝个人信息向境外提供，
//   ① 隐私政策写实话（存境外）② 这里——下单存地址之前单独同意一次，同意记录能查到谁、什么时候、哪一版文案。
//   ⚠️ 不要为了「放行」去把 DATA_RESIDENCY 设成 cn：那是谎报，不是合规。
//
// 文案怎么管：弹窗的字**以这里为准**（服务端下发，前端照着渲染），按版本号固定。改任何一个字 → 必须换 version，
//   用户会重新同意一次；同意记录里存了当时弹窗全文的 sha256，可以复现「当时用户看到的是哪段话」。
//   保存期限 RETAIN_DAYS 同时被定时任务（api/cron/send-reminders.js 的订单清理）读：文案和清理用同一个数，改的时候不会各改各的。
//
// ⚠️ 这是隐私话，保持严肃清楚，不软化（COPY_VOICE_PLAYBOOK：医疗 / 隐私范围 / 不可逆动作三处不许软化）。
//
// 2026-10-20 加第二样：路人告诉主人「在哪里看到 TA」的位置（lib/pet-sighting.js）——同样存在境外，发之前同样单独同意一次
//   函数按 kind 走（consentStatusFor / hasConsentFor / recordConsentFor / consentRequiredErrorFor），收货地址那几个老名字照旧能用。
//
// 2026-10-20 加第三样（1.4.2）：「新功能先问你」——用户自愿留一个手机号（自己填写；10-22 起不用微信一键授权，那个按次收费），我们做新功能之前打给 TA 聊几分钟
//   没有到期自动删：留着就是为了以后打；用户随时一键删，注销一起删。
import crypto from 'node:crypto';
import { sql } from './db.js';
import { getOpenidForUser } from './users.js';

export const KIND_ADDRESS = 'shipping_address';
export const RETAIN_DAYS = 90; // 订单到终态（已收货 / 已退款 / 已取消）之后，姓名 / 电话 / 地址再保留多少天

export const ADDRESS_CONSENT = Object.freeze({
  kind: KIND_ADDRESS,
  version: 'addr-2026-10-18-v1',
  title: '收货地址怎么用',
  paras: Object.freeze([
    '你的收货人姓名、手机号和收货地址，只用来把东西寄给你。',
    `这些信息会存放在我们位于美国的服务器上（境外）。订单完成、退款或取消后保留 ${RETAIN_DAYS} 天，用来处理售后，到期自动清除。`,
    '寄出时，姓名、手机号和地址会交给快递公司送货，不会用于其他用途。',
    '想提前删除，在订单详情里联系客服告诉我们就行。',
  ]),
  agree: '同意，选择地址',
  decline: '不同意',
  link: '查看完整说明',
  declineTip: '没有收货地址就寄不出去，这一单先不下了。想好了随时回来，再选就行。',
});

export const KIND_SIGHTING = 'sighting_location';
// 路人告诉主人的位置保存多少天：lib/pet-sighting.js 的 RETAIN_DAYS 就是它（定时任务按它删），文案和清理用同一个数。
export const SIGHTING_RETAIN_DAYS = 30;

export const SIGHTING_CONSENT = Object.freeze({
  kind: KIND_SIGHTING,
  version: 'loc-2026-10-20-v1',
  title: '这个位置怎么用',
  paras: Object.freeze([
    '你在地图上选的位置，只会发给这只宠物的主人，帮主人找到 TA。主人只看到位置和时间，看不到你是谁。',
    `这个位置会存放在我们位于美国的服务器上（境外），${SIGHTING_RETAIN_DAYS} 天后自动删除。`,
    '不会用于其他用途，也不会给主人以外的任何人看。',
  ]),
  agree: '同意，在地图上选',
  decline: '不同意',
  link: '查看完整说明',
  declineTip: '不发位置也没关系，谢谢你留意 TA。',
  requiredMessage: '先看一下这个位置怎么用，同意后才能发给主人～',
});

export const KIND_CALLBACK = 'callback_phone';

// ⚠️ 隐私话保持严肃清楚，不软化：用来做什么、存在哪、怎么删，三件说全。改任何一个字 → 换 version。
export const CALLBACK_CONSENT = Object.freeze({
  kind: KIND_CALLBACK,
  version: 'cb-2026-10-20-v1',
  title: '留电话做什么用',
  paras: Object.freeze([
    '你留下的手机号，只用来在我们做新功能之前打给你，听听你的想法。不发营销短信，不推销，也不会给任何别人。',
    '这个号码会存放在我们位于美国的服务器上（境外）。',
    '你随时可以在「新功能先问你」这一页删掉它，也可以联系客服删除；注销账号时会一起删除。',
  ]),
  agree: '同意',
  decline: '不同意',
  link: '查看完整说明',
  declineTip: '',
  requiredMessage: '先勾一下同意，才能留电话～',
});

const BY_KIND = Object.freeze({ [KIND_ADDRESS]: ADDRESS_CONSENT, [KIND_SIGHTING]: SIGHTING_CONSENT, [KIND_CALLBACK]: CALLBACK_CONSENT });
// 回访电话没有到期删（null）：留着就是为了以后打，用户自己删 / 注销时删。
const RETAIN_BY_KIND = Object.freeze({ [KIND_ADDRESS]: RETAIN_DAYS, [KIND_SIGHTING]: SIGHTING_RETAIN_DAYS, [KIND_CALLBACK]: null });
function consentOf(kind) {
  const c = BY_KIND[kind];
  if (!c) throw new Error('unknown consent kind: ' + kind);
  return c;
}

// 弹窗全文（标题 + 每段，换行连接）——sha256 的输入；改任何一个字哈希就变。
export function consentText(c = ADDRESS_CONSENT) {
  return [c.title].concat(c.paras).join('\n');
}
export function consentHash(c = ADDRESS_CONSENT) {
  return crypto.createHash('sha256').update(consentText(c), 'utf8').digest('hex');
}

// 前端要的：当前版本的文案 + 这个人同意过没有。
export async function consentStatusFor(kind, userId) {
  const c = consentOf(kind);
  return {
    kind: c.kind,
    version: c.version,
    accepted: await hasConsentFor(kind, userId),
    text: {
      title: c.title,
      paras: c.paras.slice(),
      agree: c.agree,
      decline: c.decline,
      link: c.link,
      declineTip: c.declineTip,
    },
    retainDays: RETAIN_BY_KIND[kind],
  };
}

// 这个人对「当前这一版」同意过吗（旧版本的同意不算：文案改了就要重新点）。
export async function hasConsentFor(kind, userId) {
  const c = consentOf(kind);
  if (!userId) return false;
  const { rows } = await sql`
    SELECT 1 FROM user_consents
    WHERE user_id = ${userId}::uuid AND kind = ${c.kind} AND version = ${c.version}
    LIMIT 1
  `;
  return rows.length > 0;
}

// 记下同意。version 必须是当前这一版（前端拿着旧文案来点同意 → 409，让它重新拉最新文案再弹）。幂等。
export async function recordConsentFor(kind, userId, version) {
  const c = consentOf(kind);
  if (String(version || '') !== c.version) {
    const err = new Error('说明有更新，请重新看一下再同意');
    err.status = 409;
    err.code = 'consent_version_changed';
    err.exposeCode = true;
    throw err;
  }
  let openid = null;
  try { openid = (await getOpenidForUser(userId)) || null; } catch (e) { /* 取不到微信标识不影响记同意，user_id 本身就是“谁” */ }
  await sql`
    INSERT INTO user_consents (user_id, kind, version, text_sha256, openid)
    VALUES (${userId}::uuid, ${c.kind}, ${c.version}, ${consentHash(c)}, ${openid})
    ON CONFLICT (user_id, kind, version) DO NOTHING
  `;
  return consentStatusFor(kind, userId);
}

// 没同意过当前这一版就 428，前端据此弹窗。
export function consentRequiredErrorFor(kind) {
  const c = consentOf(kind);
  const err = new Error('consent_required');
  err.status = 428;
  err.code = 'consent_required';
  err.exposeCode = true;
  err.userMessage = c.requiredMessage || '先看一下收货地址的使用说明，同意后才能选地址～';
  err.consent = { kind: c.kind, version: c.version };
  return err;
}

// 收货地址（2026-10-18 起的老名字，lib/orders.js / order-handlers.js 在用）
export function consentStatus(userId) { return consentStatusFor(KIND_ADDRESS, userId); }
export function hasAddressConsent(userId) { return hasConsentFor(KIND_ADDRESS, userId); }
export function recordAddressConsent(userId, version) { return recordConsentFor(KIND_ADDRESS, userId, version); }
export function consentRequiredError() { return consentRequiredErrorFor(KIND_ADDRESS); }
