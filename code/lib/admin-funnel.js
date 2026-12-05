//
// 回答 7 个数：用户总数（按注册周）/ 建了宠物的人 / 绑牌的只数和人数 / 被非主人扫过的只数和次数 /
//   注册满 7 天后还回来过的人 / 加入家人的人 / 已付款订单（笔数、金额、发货状态）——外加一张「看着像内部号」的名单。
//
// 🔒 只读：调用方（api/admin/funnel.js）用 lib/db.js withReadOnly 包一层 BEGIN READ ONLY，这里只写 SELECT。
// 🔒 只聚合：不回 openid、手机号、名字、地址。唯一的例外是「看着像内部号」那张名单——只给管理员，
//   每行只有账号编号（库里的 uuid，不是 openid）、注册日期、宠物数、宠物名（每个最多 8 个字、最多 5 个）、为什么像。
//
//   · 内部号＝lib/internal-accounts.js 那一份名单（2026-11-17 起四个统计接口共用）：ADMIN_OPENIDS 的账号 ＋ 环境变量
//   · 「复制出来的官方宠物」＝ pets.provision 里有 lookFrom 或 sample（管理员复制形象工具写的），不算用户建的宠物。
//   · 扫牌分两段：v120（2026-10-13 16:57 北京时间）之前只有手机上传的 tag_scan 埋点（可能漏、可能重复），
//     之后是服务器记的 tag_scan_server（一人一天一次）。两段分开报，不加在一起。
//   · 「7 天后还回来过」＝ events 里这个人在注册满 7 天之后还有任何一条带 user_id 的记录（库里没有「最后活跃时间」这一列，
//     events 只记有埋点的动作，所以这是能拿到的最接近的口径，偏保守）。
//   · 订单只数 paid_at 不为空的；管理员标过「测试单」的（shipping_info.special.type='test'）单列。

import { EXTRA_INTERNAL_USER_IDS, internalAccounts, filterIdsFor } from './internal-accounts.js';
export { EXTRA_INTERNAL_USER_IDS };

// v120 上线那一刻（2026-10-13 16:57:34 北京时间）：之前的扫牌只有手机埋点，之后服务器自己记。
export const V120_AT = '2026-10-13T08:57:34Z';

const NOT_COPY = "COALESCE(p.provision->>'lookFrom', '') = '' AND COALESCE(p.provision->>'sample', '') = ''";

// q(text, params) → Promise<{ rows }>（只读事务里那条连接）。adminOpenids：ADMIN_OPENIDS 拆好的数组。
// mode：'exclude'（默认，排掉内部号）| 'include'（谁都不排）。
export async function funnelStats(q, adminOpenids, { mode = 'exclude' } = {}) {
  const acc = await internalAccounts(q, { adminOpenids: adminOpenids || [] });
  const internal = filterIdsFor(mode, acc.ids);
  const X = [internal];

  // 只有用到 $1（内部号名单）的句子才带参数——没用到还硬带，库会拒（bind message supplies 1 parameters…）
  const P = (text) => (/\$1\b/.test(text) ? X : []);
  const one = async (text) => ((await q(text, P(text))).rows[0]) || {};
  const all = async (text) => (await q(text, P(text))).rows;

  const usersTotal = await one('SELECT count(*)::int AS n FROM users WHERE id <> ALL($1::uuid[])');
  const byWeek = await all(`
    SELECT to_char(date_trunc('week', created_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM-DD') AS week, count(*)::int AS n
    FROM users WHERE id <> ALL($1::uuid[]) GROUP BY 1 ORDER BY 1`);
  const withPet = await one(`
    SELECT count(DISTINCT p.owner_id)::int AS users, count(*)::int AS pets
    FROM pets p WHERE p.owner_id IS NOT NULL AND p.owner_id <> ALL($1::uuid[]) AND ${NOT_COPY}`);
  const tags = await one(`
    SELECT count(DISTINCT t.pet_id)::int AS pets, count(DISTINCT p.owner_id)::int AS users
    FROM pet_tags t JOIN pets p ON p.id = t.pet_id
    WHERE t.status = 'bound' AND p.owner_id IS NOT NULL AND p.owner_id <> ALL($1::uuid[]) AND ${NOT_COPY}`);
  const scanServer = await one(`
    SELECT count(DISTINCT e.pet_id)::int AS pets, count(*)::int AS scans
    FROM events e JOIN pets p ON p.id = e.pet_id
    WHERE e.event_name = 'tag_scan_server' AND p.owner_id <> ALL($1::uuid[])
      AND (e.user_id IS NULL OR e.user_id <> ALL($1::uuid[]))`);
  const scanClient = await one(`
    SELECT count(DISTINCT p.id)::int AS pets, count(*)::int AS scans
    FROM events e JOIN pets p ON p.id = COALESCE(NULLIF(e.pet_id, ''), NULLIF(e.payload->>'petId', ''))
    WHERE e.event_name = 'tag_scan' AND e.created_at < '${V120_AT}'::timestamptz
      AND (e.user_id IS NULL OR e.user_id IS DISTINCT FROM p.owner_id)
      AND p.owner_id <> ALL($1::uuid[])
      AND (e.user_id IS NULL OR e.user_id <> ALL($1::uuid[]))`);
  const back7 = await one(`
    SELECT count(*)::int AS eligible,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM events e WHERE e.user_id = u.id AND e.created_at >= u.created_at + interval '7 days'
           ))::int AS came_back
    FROM users u WHERE u.id <> ALL($1::uuid[]) AND u.created_at <= now() - interval '7 days'`);
  const family = await one(`
    SELECT count(DISTINCT m.user_id) FILTER (WHERE m.status = 'active')::int AS active, count(DISTINCT m.user_id)::int AS ever
    FROM pet_members m WHERE m.user_id <> ALL($1::uuid[])`);
  const isTest = "COALESCE(o.shipping_info->'special'->>'type', '') = 'test'";
  const ordersAll = await one(`
    SELECT count(*)::int AS n, COALESCE(sum(o.amount_paid_cents), 0)::int AS cents FROM orders o WHERE o.paid_at IS NOT NULL`);
  const ordersReal = await all(`
    SELECT o.status, count(*)::int AS n, COALESCE(sum(o.amount_paid_cents), 0)::int AS cents
    FROM orders o WHERE o.paid_at IS NOT NULL AND o.user_id <> ALL($1::uuid[]) AND NOT (${isTest})
    GROUP BY o.status ORDER BY o.status`);
  const ordersTest = await one(`SELECT count(*)::int AS n, COALESCE(sum(o.amount_paid_cents), 0)::int AS cents FROM orders o WHERE o.paid_at IS NOT NULL AND ${isTest}`);
  const ordersInternal = await one(`
    SELECT count(*)::int AS n, COALESCE(sum(o.amount_paid_cents), 0)::int AS cents
    FROM orders o WHERE o.paid_at IS NOT NULL AND o.user_id = ANY($1::uuid[]) AND NOT (${isTest})`);
  // 「看着像内部号」永远拿全名单去排（include 时内部号自己也不该出现在嫌疑名单里）
  const suspectRows = (await q(`
    SELECT u.id::text AS id, to_char(u.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS reg,
      (SELECT count(*) FROM pets p WHERE p.owner_id = u.id)::int AS pets,
      (SELECT array_agg(left(x.name, 8)) FROM (SELECT name FROM pets WHERE owner_id = u.id ORDER BY created_at LIMIT 5) x) AS names,
      EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id AND ${isTest}) AS test_order,
      EXISTS (SELECT 1 FROM pets p WHERE p.owner_id = u.id AND NOT (${NOT_COPY})) AS official_copy,
      EXISTS (SELECT 1 FROM pets p WHERE p.owner_id = u.id AND p.name ~* '(测试|test|demo|示例|样例)') AS test_name
    FROM users u WHERE u.id <> ALL($1::uuid[])
    ORDER BY u.created_at`, [acc.ids])).rows;
  const suspects = suspectRows
    .map((r) => {
      const why = [];
      if (r.pets >= 4) why.push('宠物 ' + r.pets + ' 只');
      if (r.test_order) why.push('有测试单');
      if (r.official_copy) why.push('有复制的官方宠物');
      if (r.test_name) why.push('宠物名像测试');
      return why.length ? { id: r.id, reg: r.reg, pets: r.pets, names: r.names || [], why } : null;
    })
    .filter(Boolean)
    .slice(0, 30);

  // 衣服 · 我想要（2026-10-14）：「给 TA 穿上同款」点「我想要」的人数——跟服装品牌谈的时候拿得出来的数。
  //   记在现成的意向登记表 merch_interest（productId＝cloth_g1…cloth_g4；商店那块没挑哪件＝cloth_all），
  //   不在 events 里数：前端那条 clothing_want 埋点要等白名单上线才进库，这张表从第一次点就有。
  //   按人去重（同一人点多次 / 换手机只算一个），内部号排掉；没登录的按 openid 认。
  const CLOTH = "left(m.product_id, 6) = 'cloth_' AND (m.user_id IS NULL OR m.user_id <> ALL($1::uuid[]))";
  const clothUsers = await one(`SELECT count(DISTINCT COALESCE(m.user_id::text, m.openid))::int AS n FROM merch_interest m WHERE ${CLOTH}`);
  const clothBy = await all(`
    SELECT substr(m.product_id, 7) AS id, count(DISTINCT COALESCE(m.user_id::text, m.openid))::int AS n
    FROM merch_interest m WHERE ${CLOTH} GROUP BY 1 ORDER BY 1`);

  const sumN = (rows) => rows.reduce((s, r) => s + (r.n || 0), 0);
  const sumC = (rows) => rows.reduce((s, r) => s + (r.cents || 0), 0);
  return {
    // total＝这次实际排掉几个（include 时 0）；listed＝名单里一共几个；envInternal＝来自 INTERNAL_USER_IDS 的
    excluded: { mode, adminAccounts: acc.sources.adminOpenids, envInternal: acc.sources.env, extraInternal: acc.sources.code, total: internal.length, listed: acc.accounts },
    users: { total: usersTotal.n || 0, byWeek: byWeek.map((r) => ({ week: r.week, n: r.n })) },
    withPet: { users: withPet.users || 0, pets: withPet.pets || 0 },
    tags: { pets: tags.pets || 0, users: tags.users || 0 },
    scans: {
      server: { pets: scanServer.pets || 0, scans: scanServer.scans || 0, since: V120_AT },
      clientBeforeV120: { pets: scanClient.pets || 0, scans: scanClient.scans || 0 },
    },
    back7: { eligible: back7.eligible || 0, cameBack: back7.came_back || 0 },
    family: { active: family.active || 0, ever: family.ever || 0 },
    orders: {
      paidAll: { n: ordersAll.n || 0, cents: ordersAll.cents || 0 },
      real: { n: sumN(ordersReal), cents: sumC(ordersReal), byStatus: ordersReal.map((r) => ({ status: r.status, n: r.n, cents: r.cents })) },
      test: { n: ordersTest.n || 0, cents: ordersTest.cents || 0 },
      internal: { n: ordersInternal.n || 0, cents: ordersInternal.cents || 0 },
    },
    clothingWant: { users: clothUsers.n || 0, byItem: clothBy.map((r) => ({ id: r.id, n: r.n })) },
    suspects,
  };
}
