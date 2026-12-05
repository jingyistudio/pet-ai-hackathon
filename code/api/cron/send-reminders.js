// api/cron/send-reminders.js — 定时任务：给「到成长阶段、还没推过」的宠物主人发微信提醒（一次性订阅）。
//   由云托管【定时触发器】按天调用（URL 带 ?key= 校验，key=env CRON_KEY）。路由 /api/cron/send-reminders。
//
//   流程：扫有生日的宠物 → 引擎算待推成长里程碑 → 没落库的先生成招呼落库 → 未推的按 owner 的 openid 推送
//     （2026-09-14 起：已在小程序里看过的不推；一只一次最多推最新那条，更老的标 superseded）。
//   一次性订阅现实：用户没授权额度 → 43101 → 标 no_sub 本次跳过、不再重试（在小程序里打开仍能看到提醒）；
//
//     ① 云调用「微信令牌配置」放行 /cgi-bin/message/subscribe/send；
//     ② 云托管配「定时触发器」按天 GET 本路由（URL 带 ?key=<CRON_KEY>）；
//     ③ 环境变量设 CRON_KEY（随机串）。任一没配 → 本任务安全空跑/拒绝，不会误发。
import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { rowToPet } from '../../lib/pets.js';
import { pendingReminders, dueReminders, pushWorthySpecies, lapseTip } from '../../lib/reminders.js';
import { reminderOpenerSafe } from '../../lib/reminder-copy.js';
import { pushGrowthReminder, pushBoardingExpiring, pushDueReminder, pushLapseReminder, pushRoutineReminder, pushMomentReminder } from '../../lib/reminder-push.js';
import { pickRoutine } from '../../lib/routine-care.js';
import { momentCandidates, buildMoment } from '../../lib/calendar-moments.js';
import { noteCron } from '../../lib/cron-stats.js';
import { familyFeature } from '../../lib/pet-members.js';
import { familyDueRecipients, familyPushedKeys, markFamilyPushed } from '../../lib/family-reminders.js';
import { json, error } from '../../lib/http.js';

const MAX_PETS = 800;   // 单次扫描宠物上限（护栏，超出下次接着扫）
const MAX_PUSH = 200;   // 单次推送上限（护栏，防意外风暴）
const DUE_NO_SUB_GRACE_DAYS = 3; // 到期提醒没票（43101）：到期日之后再等几天才放弃（之前每晚都再试 · 排 bug 1-4）
const MOMENTS_PER_WEEK = 2;

// 确保提醒表存在（与 api/pet/reminders 同结构，幂等；两处都可能先跑到）。
async function ensureTable() {
  await sql`CREATE TABLE IF NOT EXISTS pet_reminders (
    id BIGSERIAL PRIMARY KEY,
    pet_id TEXT NOT NULL, owner_id UUID NOT NULL, dedupe_key TEXT NOT NULL,
    kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    topics JSONB DEFAULT '[]'::jsonb, page TEXT,
    created_at TIMESTAMPTZ DEFAULT now(), read_at TIMESTAMPTZ,
    pushed_at TIMESTAMPTZ, push_channel TEXT,
    UNIQUE (pet_id, dedupe_key)
  )`;
  await sql`ALTER TABLE pet_reminders ADD COLUMN IF NOT EXISTS topics JSONB DEFAULT '[]'::jsonb`;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }, req);
  // 门禁：CRON_KEY 必须配置且匹配（没配 = 拒绝，绝不裸奔）。
  const KEY = (process.env.CRON_KEY || '').trim();
  const got = String((req.query && (req.query.key || req.query.k)) || '').trim();
  if (!KEY || got !== KEY) {
    // 记一笔再拒（2026-09-13）：从外面看「没配钥匙 / 钥匙配错 / 根本没人来」全是同一个 403，
    //   没人分得清提醒到底有没有在跑。/healthz 的 cron 块会把这两种分开数（lib/cron-stats.js）。
    noteCron(got ? 'bad_key' : 'no_key');
    return json(res, 403, { error: 'forbidden' }, req);
  }

  try {
    await ensureReady();
    await ensureTable();

    //   支付回调一直验签失败时，这是付完当场没查到的单唯一会被改对的地方（另一个出口是用户自己打开订单）。
    //   不动钱，只按微信的结果改状态；出错不影响下面的提醒。回执：返回值 paySync + /healthz 的 pay.paySync。
    //   挂在这里是因为这是唯一真在跑的定时器（官网那台服务器 crontab 每天 20:00，见 PROJECT_STATUS「云托管没有控制台定时任务」）。
    let paySync = null;
    try {
      const { syncStuckPayments } = await import('../../lib/payments.js');
      const { ensureBalanceShipped } = await import('../../lib/order-handlers.js');
      paySync = await syncStuckPayments({ onBalancePaid: (o) => ensureBalanceShipped(o, req) });
    } catch (e) { console.warn('[send-reminders] 付款核对没跑通：', e && e.message); }

    //   不用等主人自己打开小程序。专门的 /api/cron/settle-skills 配上更勤的定时之前，至少每天这一次兜底。出错不影响下面的提醒。
    let skillSweep = null;
    try {
      const { sweepPendingSkills } = await import('../../lib/skill-anim.js');
      skillSweep = await sweepPendingSkills();
    } catch (e) { console.warn('[send-reminders] 做成动作结账没跑通：', e && e.message); }
    // 🚚 订单收尾（2026-10-18 · 小程序内完整购物流程），同样挂在这条唯一真在跑的定时器上：
    //   ① 发货满 10 天自动转「已收货」——与微信同一天（快递物流用户不点确认收货＝发货第 10 天系统自动确认并结算）；
    //   ② 订单到终态（已收货 / 已退款 / 已取消）满 90 天，清掉姓名 / 电话 / 地址——兑现同意弹窗和隐私说明里写的「到期自动清除」。
    //      订单、金额、交易号照旧保留（会计凭证要按法律期限留）。天数在 lib/consent.js 的 RETAIN_DAYS 和 lib/orders.js 的 AUTO_RECEIVE_DAYS，
    //      文案和清理用同一个数。出错只记日志，不影响下面的提醒。回执：返回值 orderSweep + 回执里的 orderAutoDelivered / orderPurged。
    let orderSweep = null;
    try {
      const { autoDeliverShipped, purgeOrderReceivers } = await import('../../lib/orders.js');
      orderSweep = { autoDelivered: await autoDeliverShipped(), purged: await purgeOrderReceivers() };
    } catch (e) { console.warn('[send-reminders] 订单收尾没跑通：', e && e.message); }
    let sightingsPurged = null;
    try {
      const { purgeOldSightings } = await import('../../lib/pet-sighting.js');
      sightingsPurged = await purgeOldSightings();
    } catch (e) { console.warn('[send-reminders] 到期位置没删成：', e && e.message); }

    // 只扫「填了生日」的宠物（能精确算里程碑）+ 关联 openid。没生日的靠用户进小程序时的站内提醒兜底。
    const { rows: pets } = await sql`
      SELECT p.*, ui.provider_uid AS openid
      FROM pets p
      LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
      WHERE p.profile->>'birthday' IS NOT NULL
        -- 必须排除还没有主人的宠物（商家预置的交接宠物一定填了出生日期）：
        -- 否则每天都会为它们各调一次豆包生成文案，而随后写库因 owner_id NOT NULL 失败被吞掉，
        -- sentKeys 永远为空 → 同样的调用每天重复、永远不停。T-HANDOFF。
        AND p.owner_id IS NOT NULL
        -- 🔴 2026-08-13：跳过【商家待售持有】的宠物（provision.forMerchant）。
        --   犬舍会先把做好的宠物持有在自己账号上（直播间要举起来），名下可能同时有几十只没卖的。
        --   而这里的上限只有「一只宠物一天一条」，**没有「一个人一天最多几条」**——
        --   40 只未售 = 每天最多 40 条微信通知砸到商家手机上，他会直接把订阅关掉，
        --   连带真正该收到的到期提醒一起没了。转给买家时这个标记会被摘掉（lib/pet-transfer.js）。
        AND COALESCE((p.provision->>'forMerchant')::boolean, false) = false
      ORDER BY p.created_at ASC
      LIMIT ${MAX_PETS}
    `;

    const today = new Date().toISOString().slice(0, 10);

    //   在这之前，"一天最多一条"这条护栏只管到【一只宠物】：养三只、三只各有一件到期的事，
    //   同一个晚上就是三条通知砸在同一部手机上；再加上照护卡和成长里程碑，最多能到五条。
    //   多养几只的人恰恰是最重度的用户，先被推烦的也是他们——而一次性订阅的票是他一张一张给的，
    //   烧完了，真正要紧的那条（疫苗、狂犬过期）反而发不出去。
    //   规矩：**一个人一晚一条**，按「照护卡 → 到期 → 成长 → 一周没来」的轻重顺序，谁先谁得。
    //   被让掉的那几条**不标 pushed_at**，明晚照样排队（去重键保证不会重复发），站内列表里今天就看得到。
    const pushedOwners = new Set();
    const ownerBusy = (id) => pushedOwners.has(String(id || ''));

    // ── 寄养卡快到期（2026-08-09 新增）────────────────────────────────
    //   与下面成长提醒完全独立的一段：那一段只扫「填了生日」的宠物，而寄养卡跟生日无关。
    //   🔴 为什么值得推一条：卡在有效期内，对任何拿到链接的人都开着、且带主人的电话和微信。
    //      主人把宠物接回来之后几乎不会想起来去收卡——默认 7 天，后面那几天是纯裸奔期。
    //      所以这条提醒的目的不是催他续期，恰恰相反：提醒他「已经接回来了就先收掉」。
    //   去重键带到期日（boarding:YYYY-MM-DD）：同一张卡只提醒一次；主人换了新卡（新的 expires_at）
    //   才会再提醒一次。落库那一条同时就是站内提醒——推送发不出去（没授权/云调用没放行）时，
    //   主人下次进小程序照样看得到。
    //   ⚠️ 整段包在 try 里：boarding_tokens 表是懒建的，查询失败绝不能拖垮成长提醒主链路。
    let boardScanned = 0;
    let boardPushed = 0;
    let boardCapped = 0;   // 让给同一个人今晚已经发出去的那条（见上面 pushedOwners）
    try {
      const { rows: cards } = await sql`
        SELECT t.pet_id, t.expires_at, p.name AS pet_name, p.owner_id, ui.provider_uid AS openid
        FROM boarding_tokens t
        JOIN pets p ON t.pet_id = p.id
        LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
        WHERE t.status = 'active'
          AND t.expires_at > now()
          AND t.expires_at <= now() + interval '36 hours'
          AND p.owner_id IS NOT NULL
        LIMIT 200
      `;
      for (const c of cards) {
        if (boardPushed >= MAX_PUSH) break;
        boardScanned += 1;
        const daysLeft = Math.max(1, Math.ceil((new Date(c.expires_at) - Date.now()) / 86400000));
        const key = 'boarding:' + String(c.expires_at).slice(0, 10);
        const body = '我这边的照护卡还有 ' + daysLeft + ' 天到期。要是你已经把我接回来了，就先把它收掉吧——收了以后，那张卡谁也打不开了。';
        // 落点带上是哪一只（2026-09-19 M-DEEPLINK · social-3）：养两只以上的人，不带的话点开是「当前在看的那只」的卡，
        //   想收的那张反而找不到、还可能收错。只加参数不改路径（不会 41030）；认不得这个参数的老版本照旧打开当前那只。
        const page = 'pkg-shop/boarding/boarding?petId=' + encodeURIComponent(c.pet_id);
        try {
          await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
            VALUES (${c.pet_id}, ${c.owner_id}::uuid, ${key}, 'boarding', '照护卡快到期了', ${body}, '[]'::jsonb, ${page})
            ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
        } catch (e) { /* 唯一冲突＝这张卡已经记过，忽略 */ }
        const { rows: un } = await sql`
          SELECT id FROM pet_reminders
          WHERE pet_id = ${c.pet_id} AND dedupe_key = ${key} AND pushed_at IS NULL LIMIT 1`;
        if (!un[0]) continue;              // 已经推过
        if (!c.openid) continue;           // 没 openid → 不标记，站内提醒仍在
        if (ownerBusy(c.owner_id)) { boardCapped += 1; continue; } // 同一个人今晚已经收到一条
        const r = await pushBoardingExpiring(c.openid, { name: c.pet_name, id: c.pet_id }, daysLeft, req);
        if (r && r.ok) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'wechat' WHERE id = ${un[0].id}`;
          boardPushed += 1;
          pushedOwners.add(String(c.owner_id));
        } else if (r && r.errcode === 43101) {
          // 用户没授权订阅/额度用完 → 标记不再重试（站内提醒仍在）
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'no_sub' WHERE id = ${un[0].id}`;
        }
        // 其它错误（云调用没放行等）不标记，下次自动重试
      }
    } catch (e) { /* 表没建/查询失败 → 跳过这一段，不影响成长提醒 */ }
    //   独立一段：这一段扫的是「记过 health 的宠物」，跟有没有生日无关（上面成长那段只扫有生日的）。
    //   口径全在 lib/reminders.dueReminders 里（同名取最新 / 3 天内 + 过期 60 天内 / dedupeKey 带日期），
    //   这里只负责落库 + 推送 + 标记，跟上面寄养卡那段一模一样的三步，别在这儿再写第二套判断。
    //   ⚠️ 整段包 try：它是新加的一段，出任何意外都不能拖垮已经在跑的成长/寄养提醒。
    let dueScanned = 0, duePushed = 0, dueCapped = 0;
    // 家人那一份（2026-09-30 · 家人一起养 2e · 规矩在 lib/family-reminders.js 文件头）。每个出口一个数，
    //   不变式：famScanned（被看过的家人人次）= famPushed + famOff + famNoOpenid + famCapped + famDone + famLocal + famNoSub + famRejected + famNoChannel。
    let famScanned = 0, famPushed = 0, famOff = 0, famNoOpenid = 0, famCapped = 0, famDone = 0,
      famLocal = 0, famNoSub = 0, famRejected = 0, famNoChannel = 0;
    // 一只宠物的到期清单 → 发给这只的家人（每人一条：挑第一件还没发给他的）。
    //   和主人那一份互不影响：主人推过了家人照样推，家人推过了主人照样推。
    const pushFamilyDue = async (pet, ownerId, items) => {
      if (!familyFeature()) return;
      let fam = [];
      try { fam = await familyDueRecipients(pet.id); } catch (e) { return; }   // 表还没建 → 这一段当没有家人
      for (const f of fam) {
        if (duePushed + famPushed >= MAX_PUSH) break;
        famScanned += 1;
        if (!f.due_on) { famOff += 1; continue; }                 // 他自己关了
        if (!f.openid) { famNoOpenid += 1; continue; }
        if (ownerBusy(f.user_id)) { famCapped += 1; continue; }   // 他今晚已经收到一条（可能是他自己家那只的）
        const done = await familyPushedKeys(pet.id, f.user_id);
        const fit = items.find((x) => !done.has(x.dedupeKey));
        if (!fit) { famDone += 1; continue; }
        // 站内那条和主人共用同一行（owner_id 记主人，家人在自己手机上看是 2d 的事）
        const page = `pages/petdata/petdata?view=hdue&petId=${encodeURIComponent(pet.id)}`;
        try {
          await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
            VALUES (${pet.id}, ${ownerId}::uuid, ${fit.dedupeKey}, 'due', ${fit.title}, ${fit.body}, '[]'::jsonb, ${page})
            ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
        } catch (e) { /* 已经有了 */ }
        const { rows: rr } = await sql`SELECT id FROM pet_reminders WHERE pet_id = ${pet.id} AND dedupe_key = ${fit.dedupeKey} LIMIT 1`;
        if (!rr[0]) { famNoChannel += 1; continue; }
        if (!pushWorthySpecies(pet.species)) { famLocal += 1; continue; }   // 异宠只走站内（同主人那份的口径）
        // 🔁 排 bug 5-13（2026-10-13）：家人点开要落 TA 的家人版首页——以前落主人那页（资料页「要按时做的」），
        //   家人进去看到的是自己那只或一页空白。站内那条（上面 INSERT 的 page）是和主人共用的那一行，照旧给主人那页。
        const r = await pushDueReminder(f.openid, { name: pet.name, id: pet.id }, fit, req, { page: `pages/pet/pet?role=family&petId=${encodeURIComponent(pet.id)}` });
        if (r && r.ok) {
          await markFamilyPushed(rr[0].id, f.user_id, 'wechat');
          famPushed += 1;
          pushedOwners.add(String(f.user_id));
        } else if (r && r.errcode === 43101) {
          famNoSub += 1;        // 没票：不记，他哪天点了「允许」下一晚还能收到
        } else if (r && r.errcode) {
          famRejected += 1;     // 微信答复了但拒了 → 不记、明天重试
        } else {
          famNoChannel += 1;    // 哪条路都没走通 → 不记、明天重试
        }
      }
    };
    // 北京时间的"今天"：容器没设 TZ、跑在 UTC，而用户填的日期是北京日期。触发器只要配在
    //   北京 08:00 之前（= 前一天的 UTC 16:00 之后），容器眼里还是昨天，"还有几天"整体差一天。
    //   在这里换算好再传进引擎，**触发时间配在几点都不会错**（见 lib/reminders.dueReminders 抬头）。
    const cnToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    try {
      const { rows: hpets } = await sql`
        SELECT p.*, ui.provider_uid AS openid
        FROM pets p
        LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
        WHERE p.owner_id IS NOT NULL
          AND COALESCE((p.provision->>'forMerchant')::boolean, false) = false   -- 同上：商家待售的不推
          AND p.profile -> 'health' IS NOT NULL
        ORDER BY p.updated_at DESC
        LIMIT ${MAX_PETS}
      `;
      for (const row of hpets) {
        if (duePushed >= MAX_PUSH) break;
        const pet = rowToPet(row);
        let items = [];
        try { items = dueReminders(pet, cnToday) || []; } catch (e) { items = []; }
        if (!items.length) continue;
        dueScanned += 1;
        try { await pushFamilyDue(pet, row.owner_id, items); }
        catch (e) { console.warn('[cron] 家人到期提醒那一段出错，跳过这只：', e && e.message); }
        // 一只宠物一天最多推一条（取最紧、还没推过的那件）：疫苗驱虫护理可能同一周挤好几件，
        //   连推三条微信通知的下场是被关掉通知——剩下的在小程序里都看得到。
        // 🔴 2026-09-19 M-DUE-PUSH（petdata-6 / social-4）：以前死盯 items[0]——它推过了（或 43101 标了 no_sub）
        //   就整只跳过，后面那几件既不落库也不推。items 按天数升序、过期最久的排第一，而过期还能提醒 60 天：
        //   狂犬推过一次、主人没回来点掉，这期间三天后到期的驱虫就一直收不到，要等狂犬掉出窗口才轮得到。
        //   现在：一次查出这只「已经有结论」（pushed_at 不为空＝真发出去 / 没票）的到期去重键，挑第一件不在里面的。
        //   只落库选中的这一件——别把 items 一次全写进去，站内会一下子冒出好几条。
        //   「一只一晚最多一条」、ownerBusy、异宠只走站内、43101 标 no_sub，下面照旧。
        const { rows: doneRows } = await sql`
          SELECT dedupe_key FROM pet_reminders
          WHERE pet_id = ${pet.id} AND dedupe_key LIKE 'due:%' AND pushed_at IS NOT NULL`;
        const doneKeys = new Set(doneRows.map((d) => d.dedupe_key));
        const it = items.find((x) => !doneKeys.has(x.dedupeKey));
        if (!it) continue;               // 窗口里的每一件都推过了
        const page = `pages/petdata/petdata?view=hdue&petId=${encodeURIComponent(pet.id)}`;
        try {
          await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
            VALUES (${pet.id}, ${row.owner_id}::uuid, ${it.dedupeKey}, 'due', ${it.title}, ${it.body}, '[]'::jsonb, ${page})
            ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
        } catch (e) { /* 唯一冲突＝这次到期已经记过，忽略 */ }
        const { rows: un } = await sql`
          SELECT id FROM pet_reminders
          WHERE pet_id = ${pet.id} AND dedupe_key = ${it.dedupeKey} AND pushed_at IS NULL LIMIT 1`;
        if (!un[0]) continue;            // 已经推过这次到期（上面刚查过，只有并发时才走得到）
        if (!row.openid) continue;       // 没 openid → 不标记，站内提醒仍在
        // 异宠默认只走站内（见 lib/reminders.pushWorthySpecies）：站内那条上面已经写进
        //   pet_reminders 了，这里只是不花那张微信票。**不标 pushed_at**——哪天口径放开，
        //   这些还能被推出去；标了就永远发不出了。
        if (!pushWorthySpecies(pet.species)) continue;
        if (ownerBusy(row.owner_id)) { dueCapped += 1; continue; } // 同一个人今晚已经收到一条（多半是另一只宠物的）
        const r = await pushDueReminder(row.openid, { name: pet.name, id: pet.id }, it, req);
        if (r && r.ok) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'wechat' WHERE id = ${un[0].id}`;
          duePushed += 1;
          pushedOwners.add(String(row.owner_id));
        } else if (r && r.errcode === 43101 && Number(it.days) < -DUE_NO_SUB_GRACE_DAYS) {
          // 用户没授权订阅/额度用完、而且已经过了到期日 3 天 → 标记不再重试（站内提醒仍在，下次他来 App 会看到）
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'no_sub' WHERE id = ${un[0].id}`;
        }
        // 🔁 排 bug 1-4 后半（2026-10-13）：43101 在到期日 + 3 天之内不标——以前一碰 43101 就永远不再推这一件，
        //   主人第二天来小程序攒了票，这次疫苗也再收不到了。现在每晚都再试（没票只是这晚发不出去，不花钱），过了宽限才放弃。
        // 其它错误（开放接口没开通/云调用没放行）不标记，下次自动重试
      }
    } catch (e) { /* 查询/表异常 → 跳过这一段，不影响成长与寄养提醒 */ }

    let scanned = 0, materialized = 0, pushed = 0, noSub = 0, retryLater = 0, noOpenid = 0;
    // 2026-09-14 回执拆格：retryLater 拆成「微信答复了但拒了」（growthRejected，如 41030 页面不存在、47003 字段不对）
    //   和「哪条路都没走通」（growthNoChannel：开放接口没开 / 网络）。09-13 那晚 retryLater:5 要是早拆开，一眼就知道是地址的事。
    //   superseded＝同一只更老的、没推过的成长提醒被标成「不再推」的条数（见下面的护栏）。
    let growthRejected = 0, growthNoChannel = 0, superseded = 0, growthCapped = 0;

    for (const row of pets) {
      if (pushed >= MAX_PUSH) break;
      scanned += 1;
      const pet = rowToPet(row);
      const openid = row.openid || '';

      // 已生成过的去重键
      const { rows: exist } = await sql`SELECT dedupe_key FROM pet_reminders WHERE pet_id = ${pet.id}`;
      const sent = new Set(exist.map((r) => r.dedupe_key));
      const pending = pendingReminders(pet, { today, sentKeys: sent }); // v1 只成长
      // 新到期的：生成招呼落库（pushed 状态留空，下面统一推）
      for (const r of pending) {
        const body = await reminderOpenerSafe(pet, r, { openid });
        const topics = JSON.stringify(Array.isArray(r.topics) ? r.topics : []);
        const page = `pkg-social/assistant/assistant?petId=${encodeURIComponent(pet.id)}&reminder=1`;
        try {
          await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
            VALUES (${pet.id}, ${pet.ownerId}::uuid, ${r.dedupeKey}, ${r.type}, ${r.title}, ${body}, ${topics}::jsonb, ${page})
            ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
          materialized += 1;
        } catch (e) { /* 唯一冲突忽略 */ }
      }

      // 该宠物「还没推过、也没在小程序里看过」的成长提醒 → 只推最新那一条（2026-09-14 · v97 前护栏）
      //   以前是：所有 pushed_at 为空的按时间正序一条条推。v97 修好旧页面地址后，第一个 20:00 会把积压的一次推完——
      //   可其中不少用户打开对话页时已经在小程序里看过了（api/pet/reminders 当场生成、一展示就标已读），
      //   推出去＝重复，还可能是几周前的月龄。
      //   现在：① 已读的不推 ② 一只宠物一次最多推一条、挑最新的（和上面「到期」那段一只一天最多一条同一口径）
      //   ③ 同一只更老的那几条标 superseded、不再重试——别标 wechat / no_sub：看板按这两个值数「真发出去 / 没票」。
      //   已读、没推过的不动（pushed_at 留空；这条查询不会再挑中它们，站内列表照常显示）。
      const { rows: unpushed } = await sql`
        SELECT id, dedupe_key, title FROM pet_reminders
        WHERE pet_id = ${pet.id} AND kind = 'growth' AND pushed_at IS NULL AND read_at IS NULL
        ORDER BY created_at DESC, id DESC`;
      if (!unpushed.length) continue;
      if (!openid) { noOpenid += 1; continue; } // 没 openid（老用户/未登录）→ 跳过，不标记
      // 同一个人今晚已经收到一条（照护卡或到期，都比"你长大了"要紧）→ 让给它，明晚再排
      //   ⚠️ 连 superseded 那一步一起跳过：那是"确定不再推"的标记，在没轮到它的晚上不该动。
      if (ownerBusy(pet.ownerId)) { growthCapped += 1; continue; }
      const [rem, ...older] = unpushed;
      for (const o of older) {
        await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'superseded' WHERE id = ${o.id}`;
        superseded += 1;
      }
      // milestone 从 dedupe_key 反推给短提示用（'growth:dog-6m' → 无需精确，pushGrowthReminder 会兜底）
      const milestone = _milestoneLabelFromKey(rem.dedupe_key);
      const r = await pushGrowthReminder(openid, pet, { milestone }, req);
      if (r && r.ok) {
        await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'wechat' WHERE id = ${rem.id}`;
        pushed += 1;
        pushedOwners.add(String(pet.ownerId));
      } else if (r && r.errcode === 43101) {
        // 用户没订阅/额度用完：标记 no_sub 不再重试（站内提醒仍在）
        await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'no_sub' WHERE id = ${rem.id}`;
        noSub += 1;
      } else {
        // 其余不标记、下次重试；但分开数：微信答复了却拒了（有 errcode，如 41030）/ 哪条路都没走通（没有 errcode）
        retryLater += 1;
        if (r && r.errcode) growthRejected += 1; else growthNoChannel += 1;
      }
    }

    // ── 一周没来（2026-09-13 · 本轮第 02 项「让主动提醒真的发出去」）───────────────────
    //   上面三段都要这只宠物身上「有件事到了」：生日到了里程碑 / 寄养卡要到期 / 疫苗驱虫到期。
    //   可大多数人既没填生日、也没记过疫苗——对他们那三段永远是空的，一条提醒都收不到。
    //   这一段只看一件事：主人最后一次来是 7～60 天前 → 挑一件具体的养护小事提醒一次。
    //   「最后一次来」= events 表里这个人最后一条记录的时间（app_open 每次打开都记，线上走微信注入的身份，带得上 user_id）。
    //   🔴 五条护栏（放松任何一条都会变成骚扰）：
    //     ① 一个人一次「没来」只提醒一次：去重键 = 'lapse:<最后一次来的北京日期>'，按【主人】去重不按宠物——
    //        养三只也只收一条；他回来一次、再没来，才是新的一次。
    //     ② 三天内已经收到过任何一条微信提醒的人跳过（别跟上面三段叠着推），也不写站内那条，过几天再看。
    //     ③ 超过 60 天没来的不打扰（多半已经不用了，推了只会被关通知）——它根本进不了下面这个查询。
    //     ④ 商家待售持有的宠物不算（同上几段）。
    //     ⑤ 内容是一件具体的养护小事（lib/reminders.lapseTip），不写「好久不见 / 你好久没来」。
    //   ⚠️ 放在最后、整段包 try：新加的一段，出任何意外都不能拖垮前面三段，也不抢它们的名额。
    let lapseScanned = 0, lapsePushed = 0;
    // 每个出口一个数（2026-09-14）：以前只数 scanned / pushed，09-13 那晚 lapseScanned:55 · lapse:0 读不出是没票、被拒、没 openid，还是早就提醒过。
    //   不变式：lapseScanned = lapsePushed + lapseDone + lapseRecent + lapseNoOpenid + lapseNoSub + lapseRejected + lapseNoChannel（test-reminders-lapse 锁着）。
    let lapseDone = 0, lapseRecent = 0, lapseNoOpenid = 0, lapseNoSub = 0, lapseRejected = 0, lapseNoChannel = 0;
    try {
      const { rows: lapsed } = await sql`
        WITH last AS (
          SELECT user_id, max(created_at) AS seen
          FROM events
          WHERE user_id IS NOT NULL AND created_at >= now() - interval '60 days'
          GROUP BY user_id
        )
        SELECT DISTINCT ON (p.owner_id)
               p.id, p.name, p.species, p.owner_id, ui.provider_uid AS openid, l.seen
        FROM pets p
        JOIN last l ON l.user_id = p.owner_id
        LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
        WHERE p.owner_id IS NOT NULL
          AND l.seen < now() - interval '7 days'
          AND COALESCE((p.provision->>'forMerchant')::boolean, false) = false
        ORDER BY p.owner_id, p.updated_at DESC
        LIMIT ${MAX_PETS}
      `;
      for (const row of lapsed) {
        if (lapsePushed >= MAX_PUSH) break;
        lapseScanned += 1;
        // 北京日期（容器跑在 UTC，同上面到期那段的说明）
        const seenCn = new Date(new Date(row.seen).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const key = 'lapse:' + seenCn;
        // ① 这一次「没来」已经有结论（真发出去了 wechat / 没票 no_sub；不管当时挑的是哪一只）→ 跳过
        //   🔴 2026-09-19 social-5：以前只看「有没有这一行」——可这一行是推送【之前】就先插进去的，
        //     被拒 / 没走通 / 没 openid 那几个出口都不标记（注释写着「明天重试」），第二晚却在这里被当成「已经提醒过」，
        //     一辈子不再试（09-14 那个没走通的人，09-15 通道放行后没被重推），看板上的「已提醒过」也跟着虚高。
        const { rows: done } = await sql`
          SELECT 1 FROM pet_reminders
          WHERE owner_id = ${row.owner_id}::uuid AND dedupe_key = ${key} AND pushed_at IS NOT NULL LIMIT 1`;
        if (done[0]) { lapseDone += 1; continue; }
        // ② 三天内收到过任何一条微信提醒 → 这次先不打扰
        //   今晚刚发出去的那条也算（上面三段已经落了 pushed_at，这条查询本来就查得到）；
        //   pushedOwners 这层是再兜一次底，顺便让这个出口的数一目了然（都归到 lapseRecent）。
        if (ownerBusy(row.owner_id)) { lapseRecent += 1; continue; }
        const { rows: recent } = await sql`
          SELECT 1 FROM pet_reminders
          WHERE owner_id = ${row.owner_id}::uuid AND push_channel = 'wechat' AND pushed_at > now() - interval '3 days'
          LIMIT 1`;
        if (recent[0]) { lapseRecent += 1; continue; }
        // 待推的那一行：按【主人 + 去重键】找前几晚已经落过库、还没推出去的，找到就复用它（2026-09-19 social-5）。
        //   🔴 别按 pet_id 找：上面 DISTINCT ON 按 updated_at 挑宠物，第二晚可能换了一只——按 pet_id 找不到就会再插一行，
        //     站内同时冒出两条「有件小事想提醒你」。复用时说的也是那一行里的那只（名字、那句小事、落点都和站内那条一致）。
        //   JOIN pets 且主人没变：那只已经不在这个人名下了，就不再拿它说事，改用今晚挑到的这只落一行新的。
        const pendingRow = () => sql`
          SELECT r.id, r.pet_id, p.name, p.species FROM pet_reminders r
          JOIN pets p ON p.id = r.pet_id AND p.owner_id = r.owner_id
          WHERE r.owner_id = ${row.owner_id}::uuid AND r.dedupe_key = ${key} AND r.pushed_at IS NULL
          ORDER BY r.id ASC LIMIT 1`;
        let { rows: un } = await pendingRow();
        if (!un[0]) {
          const body = lapseTip(row.species, String(row.id) + key) + '。有空来看看我吧。';
          const page = `pages/pet/pet?petId=${encodeURIComponent(row.id)}`;
          try {
            await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
              VALUES (${row.id}, ${row.owner_id}::uuid, ${key}, 'lapse', '有件小事想提醒你', ${body}, '[]'::jsonb, ${page})
              ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
          } catch (e) { /* 唯一冲突＝这次已经记过，忽略 */ }
          ({ rows: un } = await pendingRow());
        }
        if (!un[0]) { lapseDone += 1; continue; }           // 已经推过（只有并发时才走得到这里）
        const target = un[0];
        // 种子和落库那一刻一样（那只的 id + 去重键）→ 挑到的还是站内那条里的同一句
        const tip = lapseTip(target.species, String(target.pet_id) + key);
        if (!row.openid) { lapseNoOpenid += 1; continue; }  // 没 openid → 不标记，站内提醒仍在；哪天有了明晚就补上
        const r = await pushLapseReminder(row.openid, { name: target.name, id: target.pet_id }, tip, req);
        if (r && r.ok) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'wechat' WHERE id = ${un[0].id}`;
          lapsePushed += 1;
          pushedOwners.add(String(row.owner_id));
        } else if (r && r.errcode === 43101) {
          // 没票（用户没授权 / 额度用完）→ 标记不再重试，站内那条他下次来能看到
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'no_sub' WHERE id = ${un[0].id}`;
          lapseNoSub += 1;
        } else if (r && r.errcode) {
          // 微信答复了、但不是「没票」（如 41030 页面不存在）→ 不标记、明天重试。
          //   2026-09-19 起真的会每晚再试（见上面 ①）：这一格每晚照数，数一直不掉＝拒的原因没修好，去日志看 errcode。
          //   不会无限试下去：这个人一直不来，过了 60 天就不在上面那条查询里了。
          lapseRejected += 1;
        } else {
          lapseNoChannel += 1;  // 哪条路都没走通（开放接口没开通 / 云调用没放行 / 网络）→ 不标记、明天重试
        }
      }
    } catch (e) { console.warn('[cron] 「一周没来」那一段出错，跳过：', e && e.message); }

    //   哪天算「值得开口的日子」、对哪只说什么，全在 lib/calendar-moments.js（纯逻辑，句子写死、不调 AI）；
    //   这里只管发不发。🔴 六条护栏（少一条就会变成骚扰）：
    //     ② 三天内收到过任何一条微信提醒的跳过（同「一周没来」「默认养护日程」）。
    //     ③ 今晚已经收到一条的让掉（ownerBusy）——照护卡、到期、成长、一周没来都排在它前面。
    //     ④ **只发最近 30 天来过的人**——人不来了，一个月内自己就停了。
    //     ⑤ 只有猫狗花微信的票（pushWorthySpecies）。
    //     ⑥ 商家待售的、没被领走的（provisioned）、被管理员藏起来的，一律不说。
    //   为什么排在「默认养护日程」前面：这一段是有时间窗的（立冬那几天、国庆前那几天），错过就没了；
    //   梳毛、洗碗晚两三天说没关系。放在后面的话，日程那条一占今晚 + 三天规矩，节气那条多半就错过了窗口。
    //   一次「日子」按【主人】去重（'moment:<哪个日子>:<那一天>'）：养三只也只收一条，他没收到的那晚明晚还能补。
    //   生日排最前；接下来 3 天里有宝贝要过生日的，这几天先不说别的（今天发了，三天规矩会把生日挤到窗口外）。
    //   ⚠️ 整段包 try：新加的一段，出任何意外都不能拖垮前后几段。
    let momentScanned = 0, momentPushed = 0;
    // 每个出口一个数（同上几段的规矩）。不变式：momentScanned = 各出口之和（test-reminders-moment 锁着）。
    let momentNone = 0, momentHeld = 0, momentDone = 0, momentRecent = 0, momentCapped = 0,
      momentNoOpenid = 0, momentNoSub = 0, momentRejected = 0, momentNoChannel = 0;
    try {
      const { rows: mrows } = await sql`
        WITH last AS (
          SELECT user_id, max(created_at) AS seen
          FROM events
          WHERE user_id IS NOT NULL AND created_at >= now() - interval '30 days'
          GROUP BY user_id
        )
        SELECT p.*, ui.provider_uid AS openid
        FROM pets p
        JOIN last l ON l.user_id = p.owner_id
        LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
        WHERE p.owner_id IS NOT NULL
          AND p.hidden_at IS NULL
          AND COALESCE(p.status, 'ready') <> 'provisioned'
          AND COALESCE((p.provision->>'forMerchant')::boolean, false) = false
        ORDER BY p.owner_id, p.updated_at DESC
        LIMIT ${MAX_PETS}
      `;
      // 按主人分组：同一个人的宠物排在一起、最近更新的在前（节日那条说给排在最前、说得上话的那只）
      const owners = new Map();
      for (const row of mrows) {
        const k = String(row.owner_id);
        if (!owners.has(k)) owners.set(k, { ownerId: row.owner_id, openid: row.openid || '', pets: [] });
        const o = owners.get(k);
        if (!o.openid && row.openid) o.openid = row.openid;
        if (!o.pets.some((x) => x.id === row.id)) o.pets.push(rowToPet(row));   // 一个人绑了两个 openid 时同一只会出现两行
      }
      for (const o of owners.values()) {
        if (momentPushed >= MAX_PUSH) break;
        const pets = o.pets.filter((p) => pushWorthySpecies(p.species));
        if (!pets.length) continue;                        // 只养异宠的不进这一段（⑤）
        momentScanned += 1;
        const { list, hold } = momentCandidates(pets, cnToday);
        if (!list.length) { momentNone += 1; continue; }   // 今天不是什么日子 → 不硬找话说（绝大多数晚上都走这里，不碰库）
        if (hold && list[0].occ.kind !== 'birthday') { momentHeld += 1; continue; }   // 这周有宝贝要过生日，名额留给它
        if (ownerBusy(o.ownerId)) { momentCapped += 1; continue; }                     // ③
        // ① 一周最多两条 + ② 三天内收过任何一条 → 合成一次查询（② 顺带让两条节日提醒之间至少隔三天）
        const { rows: recent } = await sql`
          SELECT
            count(*) FILTER (WHERE kind = 'moment' AND pushed_at > now() - interval '7 days')::int AS week_moments,
            count(*) FILTER (WHERE push_channel = 'wechat' AND pushed_at > now() - interval '3 days')::int AS recent_wechat
          FROM pet_reminders
          WHERE owner_id = ${o.ownerId}::uuid`;
        const rc = recent[0] || {};
        if (Number(rc.recent_wechat) > 0 || Number(rc.week_moments) >= MOMENTS_PER_WEEK) { momentRecent += 1; continue; }
        // 这个人已经有结论的「日子」（真发出去 wechat / 没票 no_sub）：同一个日子不说第二遍，换哪只都一样
        const { rows: doneRows } = await sql`
          SELECT dedupe_key FROM pet_reminders
          WHERE owner_id = ${o.ownerId}::uuid AND kind = 'moment' AND pushed_at IS NOT NULL`;
        const done = new Set(doneRows.map((d) => d.dedupe_key));
        const pick = list.find((c) => !done.has(c.item.dedupeKey));
        if (!pick) { momentDone += 1; continue; }
        let item = pick.item;
        // 待推那一行：前几晚已经落过、还没推出去的（推失败了）→ 复用它，站内不攒两条一样的（同「一周没来」那段）
        const pendingRow = () => sql`
          SELECT r.id, r.pet_id FROM pet_reminders r
          JOIN pets p ON p.id = r.pet_id AND p.owner_id = r.owner_id
          WHERE r.owner_id = ${o.ownerId}::uuid AND r.dedupe_key = ${item.dedupeKey} AND r.pushed_at IS NULL
          ORDER BY r.id ASC LIMIT 1`;
        let { rows: un } = await pendingRow();
        if (!un[0]) {
          try {
            await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
              VALUES (${pick.pet.id}, ${o.ownerId}::uuid, ${item.dedupeKey}, 'moment', ${item.title}, ${item.body}, '[]'::jsonb, ${item.page})
              ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
          } catch (e) { /* 唯一冲突＝这只这个日子已经记过，忽略 */ }
          ({ rows: un } = await pendingRow());
        }
        if (!un[0]) { momentDone += 1; continue; }         // 已经推过（只有并发时才走得到这里）
        // 复用的那一行说的是另一只（前一晚排在最前的那只）→ 推送也说那只，和站内那条对得上
        if (String(un[0].pet_id) !== String(pick.pet.id)) {
          const other = pets.find((p) => String(p.id) === String(un[0].pet_id));
          const again = other ? buildMoment(other, pick.occ, cnToday) : null;
          if (again) item = again;
        }
        if (!o.openid) { momentNoOpenid += 1; continue; } // 没 openid → 不标记，站内那条仍在
        const r = await pushMomentReminder(o.openid, { name: item.petName, id: item.petId }, item, req);
        if (r && r.ok) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'wechat' WHERE id = ${un[0].id}`;
          momentPushed += 1;
          pushedOwners.add(String(o.ownerId));
        } else if (r && r.errcode === 43101) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'no_sub' WHERE id = ${un[0].id}`;
          momentNoSub += 1;
        } else if (r && r.errcode) {
          momentRejected += 1;    // 微信答复了但拒了（如 41030 页面不存在）→ 不标记、明天重试（窗口还没过就还会试）
        } else {
          momentNoChannel += 1;   // 哪条路都没走通 → 不标记、明天重试
        }
      }
    } catch (e) { console.warn('[cron] 「节气 / 节假日 / 生日」那一段出错，跳过：', e && e.message); }

    //   前面四段都要「这只宠物身上有件事到了」：填过生日 / 记过疫苗驱虫 / 发过照护卡 / 很久没来。
    //   大多数人前三样都没有，第四样一辈子只发一次——所以他们其实一条提醒都收不到。
    //   这一段不需要任何前置条件：按物种给一份默认周期（梳毛 7 天、洗碗 7 天、剪指甲 30 天…，
    //   名字和周期逐条对齐小程序 field-chips 的 REMINDER_ITEMS），拖得最久的那件今晚说一声。
    //   🔴 五条护栏（少一条就会变成骚扰）：
    //     ① **一个人一周最多一条**（查这个人最近 7 天有没有推过 kind='routine'）。
    //     ② 排在所有要紧事后面：放在最末一段 + 走 ownerBusy，今晚已经收到任何一条的直接让掉。
    //     ③ 三天内收到过任何一条微信提醒的跳过（同「一周没来」那段的规矩）。
    //     ④ **只发最近 30 天来过的人**——这一条同时是自动关阀：人不来了，一个月内自己就停了。
    //     ⑤ 主人自己记过同名的那件事 → 以他的记录为准，我们这条让位（pickRoutine 里判的），
    //        等他那笔记录到期时由上面「到期」那段接手，同一件事不会两头念。
    //   ⚠️ 整段包 try：新加的一段，出任何意外都不能拖垮上面四段。
    //   ⚠️ 落点是【这只宠物的主页】，不是对话页——对话页的 maybeShowReminder 现在只显示 kind='growth'，
    //      落过去会开一页什么都不提的对话。等 1.2.4 那一版让它认 'routine' 了，再把落点改到对话页，
    //      顺手接上「做完了，记一笔」（首页「接下来」那格已有一点就办完 + 自动排下次 + 顺手攒票）。
    let routineScanned = 0, routinePushed = 0;
    // 每个出口一个数（同上两段的规矩）。不变式：routineScanned = 各出口之和（test-reminders-lapse ⑪ 锁着）。
    let routineNone = 0, routineRecent = 0, routineCapped = 0, routineNoOpenid = 0,
      routineNoSub = 0, routineRejected = 0, routineNoChannel = 0;
    try {
      const { rows: active } = await sql`
        WITH last AS (
          SELECT user_id, max(created_at) AS seen
          FROM events
          WHERE user_id IS NOT NULL AND created_at >= now() - interval '30 days'
          GROUP BY user_id
        )
        SELECT DISTINCT ON (p.owner_id)
               p.*, ui.provider_uid AS openid
        FROM pets p
        JOIN last l ON l.user_id = p.owner_id
        LEFT JOIN user_identities ui ON ui.user_id = p.owner_id AND ui.provider = 'wx-openid'
        WHERE p.owner_id IS NOT NULL
          AND COALESCE((p.provision->>'forMerchant')::boolean, false) = false
        ORDER BY p.owner_id, p.updated_at DESC
        LIMIT ${MAX_PETS}
      `;
      for (const row of active) {
        if (routinePushed >= MAX_PUSH) break;
        const pet = rowToPet(row);
        if (!pushWorthySpecies(pet.species)) continue;   // 异宠不进这一段（同上面到期那段的口径）
        routineScanned += 1;
        if (ownerBusy(row.owner_id)) { routineCapped += 1; continue; }            // ② 今晚已经收到一条
        // ① 一周最多一条 + ③ 三天内收过任何一条 → 合成一次查询
        const { rows: recent } = await sql`
          SELECT 1 FROM pet_reminders
          WHERE owner_id = ${row.owner_id}::uuid
            AND ((kind = 'routine' AND pushed_at > now() - interval '7 days')
              OR (push_channel = 'wechat' AND pushed_at > now() - interval '3 days'))
          LIMIT 1`;
        if (recent[0]) { routineRecent += 1; continue; }
        // 这只宠物【已经推出去（有结论）】的去重键：既用来算「上次推这条是哪天」，也用来判断「帮我记一笔」发过没。
        //   🔴 2026-09-19 social-5：以前用的是所有落过库的键——落库在推送之前，推失败（被拒 / 没走通 / 没 openid）
        //     那一行也算进去了：周期小事推失败一次就被当成「上次说过了」，白白顺延整整一个周期；
        //     「帮我记一笔」只要落过库就一辈子不再发。现在只认 pushed_at 不为空的（wechat / no_sub 都算有结论），
        //     「上次是哪天」按真推出去那天（pushed_at 的北京日期）算——下面会复用前几晚没推出去的那一行，它键里的日期可能更早。
        const { rows: keys } = await sql`
          SELECT dedupe_key, pushed_at FROM pet_reminders WHERE pet_id = ${pet.id} AND pushed_at IS NOT NULL`;
        const sentKeys = new Set(keys.map((k) => k.dedupe_key));
        const lastSent = {};
        for (const k of keys) {
          const m = /^routine:([a-z-]+):\d{4}-\d{2}-\d{2}$/.exec(String(k.dedupe_key));
          const t = m ? new Date(k.pushed_at).getTime() : NaN;
          if (!Number.isFinite(t)) continue;
          const d = new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 10);
          if (!lastSent[m[1]] || d > lastSent[m[1]]) lastSent[m[1]] = d;
        }
        // 起算日＝建档日（北京日期）。在此之前的事我们不追，新建的宠物也不会一上来就被念。
        const sinceYmd = new Date(new Date(row.created_at).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const item = pickRoutine(pet, cnToday, { sinceYmd, lastSent, sentKeys });
        if (!item) { routineNone += 1; continue; }        // 一件都没拖到 → 今晚不硬找话说
        // 待推那一行：同一件事前几晚已经落过一行、还没推出去（推失败了）→ 复用它（2026-09-19 social-5）。
        //   去重键带日期，推失败的那几晚要是每晚都新插一行，站内会攒出好几条一模一样的「梳毛」。
        //   前缀＝去掉末尾日期的那段（'routine:groom:'）；「帮我记一笔」的键不带日期，前缀就是它自己。
        const itemPrefix = String(item.dedupeKey).replace(/\d{4}-\d{2}-\d{2}$/, '');
        const pendingRow = () => sql`
          SELECT id FROM pet_reminders
          WHERE pet_id = ${pet.id} AND kind = 'routine' AND pushed_at IS NULL
            AND left(dedupe_key, ${itemPrefix.length}) = ${itemPrefix}
          ORDER BY id DESC LIMIT 1`;
        let { rows: un } = await pendingRow();
        if (!un[0]) {
          try {
            await sql`INSERT INTO pet_reminders (pet_id, owner_id, dedupe_key, kind, title, body, topics, page)
              VALUES (${pet.id}, ${row.owner_id}::uuid, ${item.dedupeKey}, 'routine', ${item.title}, ${item.body},
                      ${JSON.stringify(item.topics || [])}::jsonb, ${item.page})
              ON CONFLICT (pet_id, dedupe_key) DO NOTHING`;
          } catch (e) { /* 唯一冲突＝今天已经记过，忽略 */ }
          ({ rows: un } = await pendingRow());
        }
        if (!un[0]) { routineNone += 1; continue; }       // 已经推过（并发时才走得到）
        if (!row.openid) { routineNoOpenid += 1; continue; }
        const r = await pushRoutineReminder(row.openid, { name: pet.name, id: pet.id }, item, req);
        if (r && r.ok) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'wechat' WHERE id = ${un[0].id}`;
          routinePushed += 1;
          pushedOwners.add(String(row.owner_id));
        } else if (r && r.errcode === 43101) {
          await sql`UPDATE pet_reminders SET pushed_at = now(), push_channel = 'no_sub' WHERE id = ${un[0].id}`;
          routineNoSub += 1;
        } else if (r && r.errcode) {
          routineRejected += 1;   // 微信答复了但拒了（如 41030 页面不存在）→ 不标记、明天重试
        } else {
          routineNoChannel += 1;  // 哪条路都没走通 → 不标记、明天重试
        }
      }
    } catch (e) { console.warn('[cron] 「默认养护日程」那一段出错，跳过：', e && e.message); }

    // ── 回执落库（2026-09-13）──────────────────────────────────────────────
    //   以前这份回执只回给调用它的定时器，从来没存下来 → 「提醒到底有没有在跑」项目里没人知道。
    //   现在每跑成功一次落一条 events（只有计数，不带任何人的信息），运营看板读最近一条 + 近7日几次；
    //   user_id / anonymous_id 都留空、source='cron'：它不会混进「用户在点什么」和新用户漏斗（那两处都按人算）。
    const sent = pushed + boardPushed + duePushed + lapsePushed + routinePushed + momentPushed + famPushed;
    const receipt = {
      sent, growth: pushed, board: boardPushed, due: duePushed, lapse: lapsePushed, noSub, retryLater, scanned, lapseScanned,
      // 2026-09-14：成长 / 一周没来两段的每个出口各一个数（只有计数，不带任何人的信息——/healthz 是公开的）
      superseded, growthRejected, growthNoChannel, growthNoOpenid: noOpenid,
      lapseDone, lapseRecent, lapseNoOpenid, lapseNoSub, lapseRejected, lapseNoChannel,
      // 2026-09-16「一个人一晚最多一条」让掉了几条（明晚照样排队）。三段各一个数：
      //   都是 0＝今晚没人同时踩到两件事；某个数一直很大＝那个人养的宠物多，该看看是不是要放宽。
      boardCapped, dueCapped, growthCapped,
      // 2026-09-16 默认养护日程：routine=真发出去几条；其余是每个出口（不变式＝scanned 等于各出口之和）
      routine: routinePushed, routineScanned, routineNone, routineRecent, routineCapped,
      routineNoOpenid, routineNoSub, routineRejected, routineNoChannel,
      // 2026-09-22 节气 / 节假日 / 生日：moment=真发出去几条；其余是每个出口（不变式＝scanned 等于各出口之和）
      moment: momentPushed, momentScanned, momentNone, momentHeld, momentDone, momentRecent, momentCapped,
      momentNoOpenid, momentNoSub, momentRejected, momentNoChannel,
      // 2026-09-30 家人一起养 2e：到期提醒发给家人（famScanned＝被看过的家人人次，不变式＝各出口之和）
      family: famPushed, famScanned, famOff, famNoOpenid, famCapped, famDone, famLocal, famNoSub, famRejected, famNoChannel,
      // 2026-10-18 订单收尾：自动确认收货几张 / 清掉收货信息几张（null＝这一段没跑通，看日志）
      orderAutoDelivered: orderSweep ? orderSweep.autoDelivered : null, orderPurged: orderSweep ? orderSweep.purged : null,
    };
    try {
      await sql`INSERT INTO events (event_name, source, payload) VALUES ('cron_send_reminders', 'cron', ${JSON.stringify(receipt)}::jsonb)`;
    } catch (e) { /* 回执没写上不影响已经推出去的提醒 */ }
    noteCron('ok', receipt);

    return json(res, 200, {
      ok: true, scanned, materialized, pushed, noSub, retryLater, noOpenid, capped: pets.length >= MAX_PETS,
      orderSweep, // 订单收尾（2026-10-18）：{ autoDelivered, purged }；null＝没跑通（看日志 [send-reminders] 订单收尾）
      paySync, // 付款核对（2026-10-15）：{ checked, fixed, errors }；null＝没跑通（看日志 [send-reminders] 付款核对）
      skillSweep, // 做成动作结账（2026-10-19）：{ scanned, settled, reaped, running, unknown }；null＝没跑通
      sightingsPurged, // 到期删掉的路人位置条数（2026-10-19）；null＝没跑通
      // 寄养卡到期那一段的数（2026-08-09）：这是唯一能看出「定时器有没有真跑、推没推出去」的回执，
      //   分开计数才不会和成长提醒混在一起看不出谁在动。
      boardScanned, boardPushed,
      // 到期提醒那一段的数（2026-08-09）：dueScanned=有到期项的宠物数、duePushed=真发出去几条。
      //   排查「怎么没收到通知」时先看这两个：都是 0＝没人到期或定时器没跑；scanned>0 && pushed=0
      //   ＝发不出去（多半是订阅额度或开放接口没开通），去日志看 [wx-subscribe] 那几行的 errcode。
      dueScanned, duePushed,
      // 一周没来那一段（2026-09-13）：lapseScanned=判定为一周没来、被看过的人数；lapsePushed=真发出去几条。
      lapseScanned, lapsePushed,
      // 2026-09-14：两段的每个出口（同回执）
      superseded, growthRejected, growthNoChannel,
      lapseDone, lapseRecent, lapseNoOpenid, lapseNoSub, lapseRejected, lapseNoChannel,
      // 2026-09-16：「一个人一晚最多一条」让掉的条数（同回执）
      boardCapped, dueCapped, growthCapped,
      // 2026-09-16：默认养护日程那一段（同回执）
      routineScanned, routinePushed, routineNone, routineRecent, routineCapped,
      routineNoOpenid, routineNoSub, routineRejected, routineNoChannel,
      // 2026-09-22：节气 / 节假日 / 生日那一段（同回执）
      momentScanned, momentPushed, momentNone, momentHeld, momentDone, momentRecent, momentCapped,
      momentNoOpenid, momentNoSub, momentRejected, momentNoChannel,
      // 2026-09-30：到期提醒发给家人那一段（同回执）
      famScanned, famPushed, famOff, famNoOpenid, famCapped, famDone, famLocal, famNoSub, famRejected, famNoChannel,
      sent, // 本次各段加起来真发出去几条
    }, req);
  } catch (e) {
    return error(res, e);
  }
}

// 'growth:dog-6m' → '6 月龄' / '1 岁' / '7 岁'（给推送短提示；解析不出返回空，pushGrowthReminder 有兜底）。
function _milestoneLabelFromKey(key) {
  const m = /(\d+)(m|y)$/.exec(String(key || ''));
  if (!m) return '';
  return m[2] === 'y' ? `${m[1]} 岁` : `${m[1]} 月龄`;
}
