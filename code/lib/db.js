import { sql as vercelSql } from '@vercel/postgres';
import { PRESET_SEED } from './pet-clips.js'; // 只用来做 pets.skill_clips 的存量迁移（pet-clips.js 不 import 任何东西，无循环）
import { STATS_INDEXES, STATS_INDEX_LOCK_TIMEOUT, STATS_INDEX_STATEMENT_TIMEOUT } from './stats-indexes.js'; // 统计用的四个索引（同样不 import 任何东西）
import { readOnlyLanes } from './read-lanes.js';
import { createHash } from 'node:crypto';
import { noteSchemaBoot } from './schema-boot-stats.js'; // 冷启动走的哪条路 → /healthz 的 schema（不 import 任何东西） // 统计用：几条只读连接同时跑（同样不 import 任何东西）

// Neon 集成注入的是 DATABASE_URL，而 @vercel/postgres 默认读 POSTGRES_URL。
// 强制把连接串指向 DATABASE_URL（Neon，明确无歧义），覆盖任何 Supabase 残留的 POSTGRES_URL。
if (process.env.DATABASE_URL) {
  process.env.POSTGRES_URL = process.env.DATABASE_URL;
}

// ── 驱动分流（境内 Postgres 支持）────────────────────────────────────────────
// 默认（DB_DRIVER 未设）：@vercel/postgres（底层 @neondatabase/serverless，走 Neon ws/http 代理）——
//   Vercel 海外线 + 云托管首轮冒烟（仍连现有 Neon）都用它，行为零变化。
// DB_DRIVER=pg：node-postgres(Pool) 直连标准 TCP 的【境内 Postgres】(腾讯云 TencentDB/RDS)，
//   因为 Neon serverless 驱动连不上普通 PG。pg 懒加载（仅 DB_DRIVER=pg 且首次查询时 import），
//   导出的 sql 保持 @vercel/postgres 同形（标签模板 + sql.query），故 ensureSchema 与所有调用方零改动。
const DB_DRIVER = (process.env.DB_DRIVER || '').toLowerCase();

let _pgPoolPromise = null;
function pgPool() {
  if (_pgPoolPromise) return _pgPoolPromise;
  _pgPoolPromise = import('pg').then(({ default: pg }) => {
    const connStr = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    const needSsl = /sslmode=require/i.test(connStr || '') || process.env.PG_SSL === '1';
    return new pg.Pool({
      connectionString: connStr,
      max: Number(process.env.PG_POOL_MAX || 5),
      ssl: needSsl ? { rejectUnauthorized: false } : undefined, // 内测放行云证书；上线换 CA 校验
    });
  });
  return _pgPoolPromise;
}
async function pgQuery(text, values) {
  const pool = await pgPool();
  return pool.query(text, values); // 返回 {rows, rowCount, ...}，与 @vercel/postgres 同形
}
// 标签模板 shim：sql`SELECT .. ${a} .. ${b}` → 参数化 $1,$2 → pgQuery
function pgSql(strings, ...values) {
  let text = '';
  strings.forEach((s, i) => { text += s; if (i < values.length) text += '$' + (i + 1); });
  return pgQuery(text, values);
}
pgSql.query = (text, params) => pgQuery(text, params);

const sql = DB_DRIVER === 'pg' ? pgSql : vercelSql;

let schemaReady = false;

async function exec(statement) {
  await sql.query(statement);
}

// 每次启动都要跑的存量补记（幂等，只动还没记的）。老路子在 ensureSchema 原来的位置照跑那几句原文（一字没改，老测试按原文找）；
//   快路子（表结构指纹对上）跑这里这一份——两份必须一字不差（scripts/test-schema-fastpath-1117.mjs 守门）。
//   以后要加「每次启动都要跑」的数据补记：ensureSchema 里写 await exec('UPDATE …') 的同时，这里也加同一句；别直接写 await sql`UPDATE …`，否则快路子会漏。
//   ① 现在绑着的牌，牌没送过、宠物也没领过 → 记成「这块牌送给了这只」；② 宠物那头补记是哪块牌送的；③ 改之前就领过的一律记 3 段。
//   三句有先后（② 读 ① 写的、③ 读 ② 写的），按顺序跑。
export const SCHEMA_BACKFILL_SQL = [
  `UPDATE pet_tags g SET gift_pet_id = g.pet_id
    WHERE g.status = 'bound' AND g.pet_id IS NOT NULL AND g.gift_pet_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM pets p WHERE p.id = g.pet_id AND p.gift_tag_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM pet_tags g2 WHERE g2.gift_pet_id = g.pet_id)`,
  `UPDATE pets p SET gift_tag_id = g.tag_id FROM pet_tags g
    WHERE g.gift_pet_id = p.id AND p.gift_tag_id IS NULL`,
  'UPDATE pets SET skill_free_n = 3 WHERE gift_tag_id IS NOT NULL AND skill_free_n IS NULL',
];

export async function ensureSchema() {
  if (schemaReady) return;
  //   现在先花一趟来回读「表结构指纹」（这段代码的指纹 + 库里真实的表 / 列 / 索引 / 约束的指纹，记在 users 表的注释上）：
  //   对得上＝库已经是这段代码要的样子 → 只跑每次都要跑的存量补记，建表 / 加列 / 索引整段跳过；
  //   对不上 / 读不到 / 出任何错 → 照老路子一句一句全跑（宁慢不错），全跑成功了才在后台更新指纹。见下面 schemaFastPath。
  if (await schemaFastPath()) return;
  const schemaT0 = Date.now();

  await exec(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      display_name TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS user_identities (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      provider_uid TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE(provider, provider_uid)
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS pets (
      id TEXT PRIMARY KEY,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      species TEXT,
      age TEXT,
      breed TEXT,
      color TEXT,
      mood TEXT,
      mood_emoji TEXT,
      persona_type TEXT,
      persona_name TEXT,
      persona_emoji TEXT,
      persona_tagline TEXT,
      persona_match TEXT,
      persona_stars INT DEFAULT 5,
      tags JSONB DEFAULT '[]',
      declaration TEXT,
      profile JSONB DEFAULT '{}',
      image_url TEXT,
      videos JSONB DEFAULT '{}',
      video_fallback JSONB DEFAULT '{}',
      status TEXT DEFAULT 'ready',
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS media_assets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      asset_type TEXT NOT NULL,
      blob_url TEXT NOT NULL,
      is_public BOOLEAN DEFAULT false,
      -- 内容安全审核态（2026-07-29 起「先放后审」，lib/moderation.js）：NULL=历史豁免/未跟踪；
      -- pending=还没等到回调，但已经在公开展示；pass=通过；fail/risky=命中违规，事后隐藏。回调据 sec_trace_id 落库。
      moderation_status TEXT DEFAULT 'pending',
      sec_trace_id TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS nfc_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      token TEXT UNIQUE NOT NULL,
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      status TEXT DEFAULT 'active',
      token_type TEXT DEFAULT 'pet_tag',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS card_collections (
      viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      source TEXT DEFAULT 'share',
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (viewer_id, pet_id)
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_follows (
      follower_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      source TEXT DEFAULT 'visitor',
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (follower_id, pet_id)
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL,
      source TEXT,
      product TEXT,
      contact TEXT,
      name TEXT,
      address TEXT,
      note TEXT,
      payload JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      event_name TEXT NOT NULL,
      pet_id TEXT,
      user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      anonymous_id TEXT,
      source TEXT,
      payload JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_events_name ON events(event_name)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pets_owner ON pets(owner_id)');
  // 主人为宠物选的「空间场景」(home/park/street/playground)；访客名片背景按此渲染。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS scene TEXT');
  // 日记 AI 成长小记（⑤）：豆包据最近日记生成的「近况」落库为该宠物近况（照护卡展示）。复用现有库，零新增存储。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS ai_recap TEXT');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS ai_recap_at TIMESTAMPTZ');
  // 透明会动名片：worker 产出的 idle 透明动画(COS 稳定 URL)存回宠物，下次进房直接显示会动的。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS idle_webp TEXT');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS idle_gif TEXT');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS idle_poster TEXT'); // 会动版首帧静态图(占位用,与视频同源同构图,进房秒显不空白不跳)
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS video_gen_count INTEGER DEFAULT 0'); // 会动版生成次数硬上限(成本闸门,默认上限2/只)
  // 本领动作切片搬进库（2026-10-04 · 「会动按绑定解锁」的前提）：一只一份，形状 { dir, skills: { 本领名: 文件名 } }，
  //   读法见 lib/pet-clips.js skillClipsForRow（库里的优先，没有回落代码里的 PRESET）。以后加切片＝写这一列、不用部署代码。
  //   给不给下发由 lib/pet-unlock.js 按「绑没绑金属牌 + 物种」决定，和这一列无关。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS skill_clips JSONB');
  // 本领动作片的额度和在飞单（2026-10-08 技能动画批 · lib/skill-anim.js）：和呼吸的 video_gen_count / pending_video_job 分开记。
  //   skill_gen_count＝这只已经用掉几段（绑了牌免费 3 段，和码档位无关）；pending_skill_*＝在飞的那一单（同时只一单）。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS skill_gen_count INTEGER DEFAULT 0');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS pending_skill_job TEXT');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS pending_skill_at TIMESTAMPTZ');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS pending_skill_n INTEGER DEFAULT 0');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS pending_skill_list JSONB');
  //   存量迁移：PRESET 里那两只（72 号、豆丁丁）写进去——只写还空着的，重复跑不覆盖、以后在库里改过的也不会被打回来。
  //   失败不拦启动（读的时候还会回落 PRESET，行为不变）。
  await backfillPresetClips(); // 每次启动都跑（快路子也跑），函数在 ensureSchema 下面
  // 会动版「兜底落库」：发起生成时记下云端 worker 的 jobId(+时间)；用户重开 App 拉 /api/me 时，后端反查 worker、
  //   把已完成但前端没接住的结果补存回宠物（点了生成→关 App→重开 也不丢）。落库后清空。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS pending_video_job TEXT');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS pending_video_at TIMESTAMPTZ');
  // 换了形象时作废掉的那一单会动版 jobId（2026-09-19 · M-LOOK-VIDEO）：那一单拿旧形象派的活，前端还在轮询它时
  //   /api/genai/task 据此回「失败」，免得旧样子的会动版被存回新形象上。规矩见 lib/petvideo-jobs.js。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS stale_video_job TEXT');
  //   这个列就是「这只已经自愈过」的记号。规矩见 lib/petvideo-jobs.js selfHealStranded。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS video_selfheal_count INTEGER DEFAULT 0');
  // 编辑名片「招牌动作」(signature move)：TA 最有代表性的小动作(如「歪头杀」)，名片/照护卡可展示。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS signature_move TEXT');
  // P0-4「灵魂小传」(bio)：一句有画面感的小故事；可手填、也可点「让 AI 帮 TA 写一句」生成(api/pet/bio)。名片/小屋/访客展示。幂等加列，自动迁移。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS bio TEXT');
  // 主页「装修」bento 块布局(PET_HOME_EDITOR)：主人拖拽排的块顺序/尺寸/类型，[{id,type,size,postId?}]。
  //   公开面(quote/photo/persona/mood/tags 都取自已有字段实时渲染，这里只存「怎么摆」，不存内容快照)。幂等加列，自动迁移。
  await exec("ALTER TABLE pets ADD COLUMN IF NOT EXISTS home_layout JSONB DEFAULT '[]'");
  // P2「更完整的宠物基本信息」：性别/生日/体重/绝育/疫苗/过敏用药/饮食厕所/紧急联系等结构化资料。
  // 保持私域：仅 /api/me 和主人 PATCH 返回；公开名片接口不暴露 profile。
  await exec("ALTER TABLE pets ADD COLUMN IF NOT EXISTS profile JSONB DEFAULT '{}'");
  // Permanent handoff uses this monotonically increasing marker to make the new
  // owner visible to asynchronous jobs and later transfer checks.
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS ownership_version INTEGER NOT NULL DEFAULT 1');
  //   藏起来＝外人打开主页当它不存在、广场和附近都不出现；主人自己照常看得到，什么都不删，随时能恢复。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS hidden_reason TEXT');
  // 按内测码分级「重新生成」额度（后端权威闸门，见 lib/quota.js / BETA_CODE_QUOTA_SPEC.md）：
  //   beta_code=该用户兑换时用的码(大写)，决定档位；image_gen_count=累计已重画形象次数(用户级闸门，不挂宠物)。
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS beta_code TEXT');
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS image_gen_count INTEGER DEFAULT 0');
  // free 档「前 3 只宠物各自第一次生成免费」的独立计数，与上面 image_gen_count（改样子共享池）分开算
  // （lib/quota.js FREE_PET_CREATE_LIMIT，2026-07-29）。
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS free_pet_creates_used INTEGER DEFAULT 0');
  await exec('CREATE INDEX IF NOT EXISTS idx_collections_viewer ON card_collections(viewer_id)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_follows_pet ON pet_follows(pet_id, created_at DESC)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_follows_follower ON pet_follows(follower_id, created_at DESC)');
  await exec('CREATE INDEX IF NOT EXISTS idx_nfc_token ON nfc_tokens(token)');
  // NFC 实体卡写入的是稳定的微信 URL Link；缓存生成结果，避免每次复制都换链接。
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS url_link TEXT');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS url_link_generated_at TIMESTAMPTZ');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS url_link_env_version TEXT');

  // §3 UGC 图片内容安全 fail-closed：media_assets 审核态 + 微信异步检测 trace_id（幂等迁移）。
  // 既有行保持 NULL（历史豁免，不因上线被隐藏）；新插入默认 'pending'（先隐藏，回调 pass 才公开展示）。
  await exec('ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS moderation_status TEXT');
  await exec("ALTER TABLE media_assets ALTER COLUMN moderation_status SET DEFAULT 'pending'");
  await exec('ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS sec_trace_id TEXT');
  await exec('CREATE INDEX IF NOT EXISTS idx_media_trace ON media_assets(sec_trace_id)');
  await exec('CREATE INDEX IF NOT EXISTS idx_media_pet_blob ON media_assets(pet_id, blob_url)');

  await exec('ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS secret_hash TEXT');
  await exec('ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT false');
  await exec('ALTER TABLE user_identities ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT \'{}\'');
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT');
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT');
  await exec(`
    CREATE TABLE IF NOT EXISTS auth_codes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INT DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_auth_codes_email ON auth_codes(email)');

  await exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_no TEXT UNIQUE NOT NULL,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'pending_pay',
      pay_type TEXT NOT NULL DEFAULT 'deposit',
      amount_total_cents INT NOT NULL,
      amount_paid_cents INT NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'CNY',
      product_sku TEXT NOT NULL,
      product_snapshot JSONB DEFAULT '{}',
      shipping JSONB DEFAULT '{}',
      contact TEXT NOT NULL,
      note TEXT,
      paid_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      provider_trade_no TEXT,
      amount_cents INT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      raw_payload JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC)');
  await exec('CREATE INDEX IF NOT EXISTS idx_orders_no ON orders(order_no)');
  await exec('CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id)');

  // （枚举校验在 lib/orders.js 做，不加 DB CHECK，别破坏现有 pending_pay|paid 数据）。
  // shipping_info={carrier,trackingNo,shippedAt}；refund={status,amountCents,reason,outRefundNo,refundId,at}。懒加列，不动现有行。
  await exec("ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_info JSONB DEFAULT '{}'");
  await exec("ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund JSONB DEFAULT '{}'");
  // T-ORD 订单「删除」＝用户自己列表里隐藏，不真删记录（保留给 admin/对账/纠纷追溯）；懒加列，不动现有行。
  await exec('ALTER TABLE orders ADD COLUMN IF NOT EXISTS hidden_by_user BOOLEAN DEFAULT false');
  // 尾款阶段（2026-08-19 预约金模式）：{cents, status:'pending'|'paid', openedAt, paidAt, tradeNo, note}
  // 客服确认款式后在后台「生成尾款单」→ status='pending'；用户在小程序里付掉 → 'paid'。
  // 空对象 = 这单还没进到尾款阶段（或是历史全款单）。
  await exec("ALTER TABLE orders ADD COLUMN IF NOT EXISTS balance JSONB DEFAULT '{}'");
  // 后台归档（2026-08-19）：内测期攒下一堆 ¥0.1 测试单/已取消单，把订单管理刷得很乱。
  // ⚠️ **只隐藏、绝不真删**——订单是交易记录，隐私政策里写了"会计凭证类信息通常不少于五年"，
  //    真删既违背我们自己的承诺，出了对账纠纷也没得查。归档后仍能在「已归档」页签翻出来。
  await exec('ALTER TABLE orders ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ');
  // {status:'pending'|'approved'|'rejected'|'withdrawn', kind:'cancel'|'refund', reason, note, at, decidedAt, rejectReason, rounds}
  // 和 refund 列分开：refund 只记「钱怎么退、退到哪一步」，这里只记「谁申请的、商家怎么判的」。懒加列，不动现有行。
  // ⚠️ note（用户自己打的字）只在 DATA_RESIDENCY=cn 时才存——线上库在境外，自由文本里可能有手机号/地址（同 orders.note 的规矩）。
  await exec("ALTER TABLE orders ADD COLUMN IF NOT EXISTS aftersale JSONB DEFAULT '{}'");
  // 用户的「单独同意」记录（2026-10-18 · 小程序内收货地址）：线上库在境外，存真实姓名 / 电话 / 地址之前必须让用户单独点一次同意。
  // 谁（user_id + openid）、什么时候、哪一版文案（version + 弹窗全文的 sha256）——文案原文按版本号固定在 lib/consent.js，可复现当时用户看到的是哪段话。
  // 同一个人同一类同一版只记一条（再点同意不重复写）；文案改版本号就变、会再弹一次。懒建表，不动现有表。
  await exec(`
    CREATE TABLE IF NOT EXISTS user_consents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      version TEXT NOT NULL,
      text_sha256 TEXT NOT NULL,
      openid TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE UNIQUE INDEX IF NOT EXISTS uniq_user_consents ON user_consents(user_id, kind, version)');
  // M0 §1.5-5 幂等：同一渠道交易号只入账一次，防重复回调把订单双标记/重复入账
  await exec('CREATE UNIQUE INDEX IF NOT EXISTS uniq_payments_trade_no ON payments(provider_trade_no) WHERE provider_trade_no IS NOT NULL');

  // 宠物日记/成长记录（日记一期）：默认私域、仅主人可读写（API 按 owner_id 强制）。
  // 🔒 去数值化红线：纯记录，绝不存任何分数/连续天数/亲密度/进度。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      log_date DATE NOT NULL,
      type TEXT NOT NULL,
      text TEXT,
      photos JSONB DEFAULT '[]',
      source TEXT DEFAULT 'manual',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_logs_pet ON pet_logs(pet_id, log_date DESC, created_at DESC)');

  // pet_posts.private_reason：这条帖为什么是私密的 —— 'user'=用户自己按了「设为私密」、
  //   'downgrade'=广场没开放时系统自动降级、NULL=公开帖或历史行。
  //   为什么必须有这一列：名片页对私密帖是放行的（见 lib/social.isPostVisible forCard），
  //   光看 visibility='private' 分不出"系统压着的"和"用户亲手藏的"，两者一视同仁就会把
  //   用户以为只有自己能看的内容继续摆给访客看（2026-08-07 修）。
  // ⚠️ 用 `ALTER TABLE IF EXISTS`：pet_posts 是 lib/social.js ensureSocialSchema 懒建的，
  //   全新库跑到这里时它还不存在，不加 IF EXISTS 会直接把整个 ensureSchema 炸掉。
  //   全新库那一路由 social.js 建表时自带该列兜住，两边都不缺。
  await exec('ALTER TABLE IF EXISTS pet_posts ADD COLUMN IF NOT EXISTS private_reason TEXT');
  // 「TA 回的一句」（2026-10-11 · lib/pet-reply.js）：同上，IF EXISTS 防全新库炸；social.js 建表那边也补同样三条。
  await exec('ALTER TABLE IF EXISTS pet_posts ADD COLUMN IF NOT EXISTS pet_reply TEXT');
  await exec('ALTER TABLE IF EXISTS pet_posts ADD COLUMN IF NOT EXISTS pet_reply_at TIMESTAMPTZ');
  await exec('ALTER TABLE IF EXISTS pet_posts ADD COLUMN IF NOT EXISTS pet_reply_meta JSONB');
  await exec("ALTER TABLE IF EXISTS pet_posts ADD COLUMN IF NOT EXISTS also_pet_ids TEXT[] DEFAULT '{}'"); // 一条日常属于几只（首页 F，lib/social.js 同一条）
  await exec('ALTER TABLE IF EXISTS pet_posts ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ'); // 作者改过文字的时间（2026-10-22 · 1.4.2 ②，lib/social.js editPostText；同一条）

  // v1 商店「意向登记」：用户点「我想要这个」的心愿（user/openid + 商品 + 规格 + 时间）。
  // 🔒 无交易、不收地址/联系方式 → 最轻采集；本次提审走意向登记、不接微信支付。
  await exec(`
    CREATE TABLE IF NOT EXISTS merch_interest (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      openid TEXT,
      product_id TEXT NOT NULL,
      sku TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_merch_interest_product ON merch_interest(product_id, created_at DESC)');
  await exec('CREATE INDEX IF NOT EXISTS idx_merch_interest_user ON merch_interest(user_id, created_at DESC)');

  // 寄养交接卡「限时链接/二维码」token（冷启动 §C）：主人生成一张给寄养店只读看的交接卡链接。
  //   🔒 限时(expires_at)+可撤销(status=active|revoked)——绝不做永久公开链接；店家凭 token 零门槛只读，
  //      只看到 profile.boarding（照护要点+主人联系方式），永不含私密日记/无关隐私（gate 在 api/pet/boarding.js）。
  await exec(`
    CREATE TABLE IF NOT EXISTS boarding_tokens (
      token TEXT PRIMARY KEY,
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_boarding_tokens_pet ON boarding_tokens(pet_id, status)');
  // Sensitive boarding links: legacy rows keep token temporarily and are migrated lazily
  // when read; all newly issued rows store only a digest plus encrypted owner recovery copy.
  await exec('ALTER TABLE boarding_tokens ADD COLUMN IF NOT EXISTS token_hash TEXT');
  await exec('ALTER TABLE boarding_tokens ADD COLUMN IF NOT EXISTS token_ciphertext TEXT');
  await exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_boarding_tokens_hash ON boarding_tokens(token_hash) WHERE token_hash IS NOT NULL');

  // DB-backed rate limiter for bearer-link reads and anonymous AI requests.
  await exec(`
    CREATE TABLE IF NOT EXISTS safety_rate_limits (
      scope TEXT NOT NULL,
      subject_hash TEXT NOT NULL,
      bucket BIGINT NOT NULL,
      count INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (scope, subject_hash, bucket)
    )
  `);

  // 宠物第一人称 AI：声音档案和记忆卡与私密日记分表保存，默认不启用。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_voice_profiles (
      pet_id TEXT PRIMARY KEY REFERENCES pets(id) ON DELETE CASCADE,
      owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision INT NOT NULL DEFAULT 1,
      self_reference TEXT DEFAULT '',
      owner_reference TEXT DEFAULT '',
      speaking_style TEXT DEFAULT 'gentle',
      likes TEXT DEFAULT '',
      fears TEXT DEFAULT '',
      comfort TEXT DEFAULT '',
      phrases JSONB DEFAULT '[]',
      boundaries JSONB DEFAULT '[]',
      ai_enabled BOOLEAN NOT NULL DEFAULT false,
      adult_confirmed BOOLEAN NOT NULL DEFAULT false,
      consent_version TEXT DEFAULT '',
      consented_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_memories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      created_by_owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision INT NOT NULL DEFAULT 1,
      text TEXT NOT NULL,
      occurred_on DATE,
      tags JSONB DEFAULT '[]',
      ai_scope TEXT NOT NULL DEFAULT 'owner_only',
      transfer_scope TEXT NOT NULL DEFAULT 'never',
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  // source：这条记忆是谁留下的。'owner'=主人在「TA 的声音」里明确写的记忆卡（老数据默认都是它）；
  //   'chat'=聊天中 TA 自己听出来、顺手记住的事（2026-08-19 「越聊越懂」）。两者【必须分得开】：
  //   宠物第一人称那套(api/pet/voice-chat)的红线是「只依据主人明确保存的事实说话」，
  //   自动提炼的内容可靠性不同，绝不能混进去当事实用（见 lib/pet-voice.listMemories 的 source 参数）。
  await exec("ALTER TABLE pet_memories ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'owner'");
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_memories_owner ON pet_memories(pet_id, created_by_owner_id, created_at DESC)');
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_voice_usage (
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      count INT NOT NULL DEFAULT 0,
      PRIMARY KEY (pet_id, day)
    )
  `);

  // Permanent adoption / transfer is intentionally a separate, auditable state
  // machine. It must never be approximated by a direct pets.owner_id update.
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_transfers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      from_owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'invited',
      invitation_token_hash TEXT UNIQUE NOT NULL,
      invitation_token_ciphertext TEXT NOT NULL,
      recipient_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      selected_scope JSONB NOT NULL DEFAULT '{}',
      scope_snapshot JSONB NOT NULL DEFAULT '{}',
      source_ownership_version INTEGER NOT NULL DEFAULT 1,
      expires_at TIMESTAMPTZ NOT NULL,
      accepted_at TIMESTAMPTZ,
      cooling_until TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      cancellation_reason TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_transfers_pet_status ON pet_transfers(pet_id, status, created_at DESC)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_transfers_recipient ON pet_transfers(recipient_user_id, status, created_at DESC)');
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_transfer_assets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      transfer_id UUID NOT NULL REFERENCES pet_transfers(id) ON DELETE CASCADE,
      asset_type TEXT NOT NULL,
      source_id TEXT,
      included_by_owner BOOLEAN NOT NULL DEFAULT true,
      delivered_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_transfer_assets_transfer ON pet_transfer_assets(transfer_id, asset_type)');
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_transfer_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      transfer_id UUID NOT NULL REFERENCES pet_transfers(id) ON DELETE CASCADE,
      actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_transfer_audit_transfer ON pet_transfer_audit(transfer_id, created_at ASC)');

  //   主人不在这张表里（主人永远是 pets.owner_id）；这里只放「一起照顾」的家人，最多 5 个。
  //   入口两条：扫身份牌、主人发的链接——两条进来的都是一张【申请】，主人点同意才进 pet_members，
  //   不按入口分权限（via 只记来路给主人看）。加入一律免费，这几张表里不留任何和付费有关的字段。
  //   slot 1..5 + 唯一索引＝在库里卡死「最多 5 个」：两个申请同时被同意也挤不进第 6 个（见 lib/pet-members.js approveRequest）。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_members (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'co',
      label TEXT NOT NULL DEFAULT '',
      slot SMALLINT NOT NULL CHECK (slot BETWEEN 1 AND 5),
      status TEXT NOT NULL DEFAULT 'active',
      via TEXT NOT NULL DEFAULT '',
      approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
      prefs JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT now(),
      ended_at TIMESTAMPTZ,
      end_reason TEXT
    )
  `);
  await exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_pet_members_active_user ON pet_members(pet_id, user_id) WHERE status = 'active'");
  await exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_pet_members_active_slot ON pet_members(pet_id, slot) WHERE status = 'active'");
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_members_user ON pet_members(user_id, status)');
  // 主人发出去的邀请链接：照 pet_transfers 的写法，库里只存摘要 + 加密副本（主人能再看一次同一张）。
  //   一只宠物同时只有一张有效链接，可以转给好几个家里人，每个人点开都是各自一张申请。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_member_invites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      inviter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      token_ciphertext TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      revoked_at TIMESTAMPTZ
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_member_invites_pet ON pet_member_invites(pet_id, status)');
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_member_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      via TEXT NOT NULL,
      invite_id UUID REFERENCES pet_member_invites(id) ON DELETE SET NULL,
      label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      expires_at TIMESTAMPTZ NOT NULL,
      decided_at TIMESTAMPTZ,
      decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_pet_member_requests_pending ON pet_member_requests(pet_id, user_id) WHERE status = 'pending'");
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_member_requests_pet ON pet_member_requests(pet_id, status, created_at DESC)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_member_requests_user ON pet_member_requests(user_id, created_at DESC)');
  // 家人收到的提醒：每个人各记各的（去重键＝同一条到期提醒 × 这个人）。pet_reminders 是懒建的（api/pet/reminders.js），
  //   所以这里不挂外键，只记它的 id。主人那一份照旧记在 pet_reminders.pushed_at 上，不动。
  //   只记「真发出去了」：没授权（43101）不记，他哪天点了「允许」，下一晚还能收到（CARE_SHARING_PLAN §10.2）。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_reminder_pushes (
      reminder_id BIGINT NOT NULL,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL DEFAULT 'wechat',
      pushed_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (reminder_id, user_id)
    )
  `);
  // 家人版小助手的每日用量（2f）：按「这个人 × 这只宠物 × 这一天」数，和主人小助手（assistant_usage）、照护卡小助手各算各的。
  await exec(`
    CREATE TABLE IF NOT EXISTS family_assistant_usage (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      count INT NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, pet_id, day)
    )
  `);
  // 主人点「拒绝，不再接收」/「移除，不再接收」：这个人以后对这只宠物发不了申请，直到主人放开。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_member_blocks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT '',
      blocked_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE (pet_id, user_id)
    )
  `);

  // 「今天谁做了什么」家人分工打卡（2026-10-07 入场券批 F · lib/pet-checkins.js）。
  //   day＝上海时区的日历日（cstDay），零点自然换一天，不用清表。
  //   by_user＝谁点的（按天按人能数出「一只宠物几个人在记」）。🔴 不存连续天数 / 分数（lib/pet-profile.js 去数值化的规矩）。
  //   checkin_kinds：主人给这只选的打卡项（NULL＝按物种默认）。
  //     原来的 UNIQUE (pet_id, day, kind) 拿掉；防连点改在 lib/pet-checkins.js checkIn（同一个人同一件 60 秒内算一次）。
  //     新库建表就不带唯一约束；老库先补 (pet_id, day) 索引、再 DROP 掉那条约束（约束名是 Postgres 自动起的，IF EXISTS 幂等）。
  //     ⚠️ DROP CONSTRAINT 要拿表锁（v118 加列那次新实例第一枪卡过几分钟）→ 部署挑没人用的时段。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_checkins (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      kind TEXT NOT NULL,
      by_user UUID REFERENCES users(id) ON DELETE SET NULL,
      at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_checkins_user_day ON pet_checkins(by_user, day)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_checkins_pet_day ON pet_checkins(pet_id, day)');
  await exec('ALTER TABLE pet_checkins DROP CONSTRAINT IF EXISTS pet_checkins_pet_id_day_kind_key');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS checkin_kinds JSONB');
  // 陌生人能看多少（2026-10-07 入场券批 E · lib/social.js strangerViewOf）：card / pinned / all；NULL＝按 SOCIAL_SLIM 给默认。
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS stranger_view TEXT');

  // 阶段3「地图·附近」：用户【粗略位置】——只存 geohash 前缀(≤5 位≈5km 网格)，绝不落精确经纬度(隐私红线①)。
  //   location_geohash：客户端把 wx.getLocation 坐标粗化成 geohash5 后上报，服务端再截断到 5 位兜底；同网格/相邻网格=「附近」。
  //   location_label：可选的城市文案(如「上海」)，来自用户手选城市或降级选择，仅用于「同城」展示，不含精确点。
  //   nearby_enabled：附近功能开关(可关红线②)；关掉=不参与附近匹配(查询按此过滤)、并清空 geohash。
  // 幂等加列，自动迁移；与其他执行端的 users 迁移互不影响(纯 ADD COLUMN IF NOT EXISTS)。
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS location_geohash TEXT');
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS location_label TEXT');
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ');
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS nearby_enabled BOOLEAN DEFAULT true');
  await exec('CREATE INDEX IF NOT EXISTS idx_users_geohash ON users(location_geohash)');

  // 邀请制(冷启动 §A)：每用户一份邀请名额(默认5，用完不能再建立新邀请关系——反刷+防无限裂变，
  //   🔒 红线=邀请人绝不因邀请获得生成次数/积分/任何奖励，这里只是「能不能再邀」的次数上限，与生成额度(quota.js)无关)。
  await exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_quota INTEGER DEFAULT 5');
  // inviter→invitee 关系：UNIQUE(invitee_id)——一个新用户只算「被第一个邀请他的人邀请过」一次，防重复刷。
  await exec(`
    CREATE TABLE IF NOT EXISTS invites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      inviter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invitee_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT now(),
      UNIQUE(invitee_id)
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_invites_inviter ON invites(inviter_id, created_at DESC)');
  // 排 bug 2-6（2026-10-13）：朋友点开邀请卡只记「请过」，等他建好第一只宠物才扣邀请人的名额、才算「带进来一位」（lib/invite-settle.js）。
  //   counted 默认 true：加列那一刻库里已有的邀请都是「点开就扣过名额」的老规矩，照旧算数；新点开的写 false。
  await exec('ALTER TABLE invites ADD COLUMN IF NOT EXISTS counted BOOLEAN DEFAULT true');
  await exec('ALTER TABLE invites ADD COLUMN IF NOT EXISTS counted_at TIMESTAMPTZ');

  // 防丢牌·扫码认领(T-TAG)：让实体牌「出厂空白、扫码认领」。
  //   · 空白 token：pet_id 可空(还没绑宠物)、token_type='blank'；扫码绑到用户宠物后变 'pet_tag'。
  //   · claim_pin_hash/claim_attempts：商家预置宠物(二期)防抢注 + 防爆破用；一期「自己绑」不需要。
  //   · claimed_at/claimed_by：认领留痕。provisioned_by/provision_batch：B 端归因(留格，以后算分成不迁移)。
  // 幂等：DROP NOT NULL 可重复执行(已可空则无副作用)；ADD COLUMN IF NOT EXISTS 幂等；不动任何现有行/现有卡。
  await exec('ALTER TABLE nfc_tokens ALTER COLUMN pet_id DROP NOT NULL');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS claim_pin_hash TEXT');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS claim_attempts INT DEFAULT 0');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS claimed_by UUID');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS provisioned_by TEXT');
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS provision_batch TEXT');
  await exec('CREATE INDEX IF NOT EXISTS idx_nfc_tokens_type_status ON nfc_tokens(token_type, status)');

  // 商家交宠·数字身份领取卡(T-HANDOFF 二期)：商家预置一只【还没有主人】的宠物，
  //   主人扫卡 + 输入卡上 6 位码把 TA 领走。全部幂等，不动任何现有行/现有卡。
  //   · pets.provision = 录入元数据(商家/批次/原始照片/出图状态/内部确认)。
  //     ⚠️ lib/pets.js rowToPet 是【显式逐列映射】，刻意【不映射】这一列 →
  //        它在结构上就漏不到任何面向用户的接口，比"记得过滤"可靠。只有 admin 端点直接 SQL 读写。
  await exec("ALTER TABLE pets ADD COLUMN IF NOT EXISTS provision JSONB DEFAULT '{}'");
  await exec("CREATE INDEX IF NOT EXISTS idx_pets_provisioned ON pets(status) WHERE status = 'provisioned'");
  await exec("CREATE INDEX IF NOT EXISTS idx_pets_provision_batch ON pets((provision->>'batch')) WHERE status = 'provisioned'");
  //   · claim_locked_until = 连错口令后的冷却到期时刻；'infinity' = 硬锁，须内部同事解锁。
  await exec('ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS claim_locked_until TIMESTAMPTZ');
  //   · 一只宠物同一时刻最多一张【未认领】的领取卡 —— 数据库层根绝重复出卡/两个口令并存。
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_nfc_tokens_one_open_card
    ON nfc_tokens(pet_id) WHERE token_type = 'claim_card' AND claimed_at IS NULL AND status = 'active'`);

  // 刻意用【两张独立的表】，不塞进 nfc_tokens：
  //   · nfc_tokens 承载的是「主人自己买的 NFC 分享名片卡」，改它的语义会波及已有用户；
  //   · 规格要求「领取卡与金属牌的权限彻底分开」——分表后越权在结构上不可能发生，
  //     不依赖任何一处 if 判断写对。
  //
  // 领取卡：所有卡印同一个通用二维码，卡上各印一个一次性领取码（MM-XXXX-XX）。
  //   code_lookup = HMAC(归一后的码, 服务器密钥) —— 【可检索】：通用码下系统只能靠主人
  //     输入的码定位是哪张卡，而加盐哈希每行盐不同、无法反查，所以必须有确定性指纹。
  //     带服务器密钥 → 即使拖库也算不出原码。
  //   code_hash   = 加盐 SHA-256，最终校验用。
  await exec(`
    CREATE TABLE IF NOT EXISTS claim_codes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      code_lookup TEXT UNIQUE NOT NULL,
      code_hash TEXT NOT NULL,
      pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'active',
      attempts INT NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ,
      claimed_at TIMESTAMPTZ,
      claimed_by UUID REFERENCES users(id) ON DELETE SET NULL,
      batch TEXT,
      issued_by TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  // 一只宠物同时只能有一张【有效】领取卡；作废后可补发。
  await exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_claim_codes_one_active
    ON claim_codes(pet_id) WHERE status = 'active'`);
  await exec('CREATE INDEX IF NOT EXISTS idx_claim_codes_batch ON claim_codes(batch)');

  // 金属身份牌：每个牌一个 tag_id + 独立公开二维码，可提前量产、不预先对应宠物。
  //   status: unbound(未绑定/解绑后) | bound(已绑定) | lost(已挂失，终态不可逆)
  //   last_owner_id: 解绑后保留 —— 牌在主人手上才需要解绑，所以只有原主人能再绑，
  //     即使牌被人捡到也无法被他人占用。
  await exec(`
    CREATE TABLE IF NOT EXISTS pet_tags (
      tag_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'unbound',
      pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      last_owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      bound_at TIMESTAMPTZ,
      unbound_at TIMESTAMPTZ,
      lost_at TIMESTAMPTZ,
      batch TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_tags_status ON pet_tags(status)');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_tags_pet ON pet_tags(pet_id)');
  //   以前按宠物记——一块牌解绑再绑，每只都能领一份。现在：牌记 gift_pet_id（送给了哪只）、宠物记 gift_tag_id（是哪块牌送的），
  //   两边都没领过才送（lib/pet-tag.js claimTagGift）；牌丢了换新牌绑回同一只，不再送。
  //   entry_used_at：这块牌拿来建过档（入场券开着时一块牌只能建一次档，lib/entry-ticket.js tagUsableForEntry）。
  await exec('ALTER TABLE pet_tags ADD COLUMN IF NOT EXISTS gift_pet_id TEXT');
  await exec('ALTER TABLE pet_tags ADD COLUMN IF NOT EXISTS entry_used_at TIMESTAMPTZ');
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS gift_tag_id TEXT');
  //   存量补记（幂等、每次启动跑一遍也只动还没记的）：现在绑着的牌，牌没送过、宠物也没领过 → 记成「这块牌送给了这只」。
  //   上线那一刻已经绑着牌的人照旧有那份；之后再解绑换只的才不再送。
  //   （这两句和下面 skill_free_n 那句，快路子照跑的是 ensureSchema 上面 SCHEMA_BACKFILL_SQL 里的同一份；两边必须一字不差，有守门测试）
  await exec(`UPDATE pet_tags g SET gift_pet_id = g.pet_id
    WHERE g.status = 'bound' AND g.pet_id IS NOT NULL AND g.gift_pet_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM pets p WHERE p.id = g.pet_id AND p.gift_tag_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM pet_tags g2 WHERE g2.gift_pet_id = g.pet_id)`);
  await exec(`UPDATE pets p SET gift_tag_id = g.tag_id FROM pet_tags g
    WHERE g.gift_pet_id = p.id AND p.gift_tag_id IS NULL`);
  //   新领的由 lib/pet-tag.js claimTagGift 当场写 2；改之前就领过的（skill_free_n 还空着）一律记 3——已经答应的不收回。
  //   放在上面那段存量补记之后：第一次上线时补记出来的也是老规矩 3。（以后万一 claimTagGift 没写上、靠这里补记的，也落成 3，宁可多给。）
  await exec('ALTER TABLE pets ADD COLUMN IF NOT EXISTS skill_free_n INT');
  await exec('UPDATE pets SET skill_free_n = 3 WHERE gift_tag_id IS NOT NULL AND skill_free_n IS NULL');
  await exec('CREATE INDEX IF NOT EXISTS idx_pet_tags_batch ON pet_tags(batch)');

  // 宠物形象出图「每一次发起」落库（2026-09-07 · 漏斗 generating→candidate 掉 21% 却查不出原因）。
  //   此前 /healthz 的 img 计数是进程内存（重启归零、多实例各算各的），/api/admin/stats 只算 generation_result
  //   ok=true 的分子——没有发起数分母、没有失败原因；失败只剩一句没人守的 console 警告。
  //   每次发起（含额度拦下）写一行：成功/失败 · 哪一发出的图(rung) · 发了几次 · 耗时 · 失败原因码（写入见 lib/genai/image-log.js）。
  //   写库失败不许阻断出图；user_id 刻意不挂外键——日志行绝不能因为主表变动而写不进或被连带删。
  //   ⚠️ 只从 v95 起有数据，之前的出图不在这张表里。
  await exec(`
    CREATE TABLE IF NOT EXISTS genai_image_log (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      task_id TEXT,
      user_id UUID,
      pet_id TEXT,
      mode TEXT,
      reroll_reason TEXT,
      ok BOOLEAN NOT NULL DEFAULT false,
      rung TEXT,
      attempts INT NOT NULL DEFAULT 0,
      ms INT,
      model TEXT,
      error_code TEXT,
      error_msg TEXT,
      mock BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await exec('CREATE INDEX IF NOT EXISTS idx_genai_image_log_created ON genai_image_log(created_at DESC)');

  schemaReady = true;
  // 统计用的四个索引（2026-11-17 · lib/stats-indexes.js）：故意【不 await】——放在后台建，不挡这次冷启动的第一批请求；
  //   自带锁等待 3 秒 / 语句 30 秒两道上限，失败只打日志不抛（没有索引查询照样对，只是慢；下次冷启动再试）。
  statsIndexesRun = ensureStatsIndexes().catch(() => {});
  schemaFullDone(schemaT0); // 老路子全跑成功：后台更新表结构指纹（不挡启动）
}

// ── 表结构指纹（2026-11-17 · 冷启动提速）────────────────────────────────────
//   指纹＝「这段代码的指纹」:「库里真实样子的指纹」，记在 users 表的注释上（不加表）：'mm-schema v1 <指纹> <指纹> …'，最多留 3 个。
//   · 代码指纹＝ensureSchema 整段源码 + SCHEMA_BACKFILL_SQL 的 sha256 前 16 位：建表句子改一个字就变，不用人记得改版本号。
//   · 库的指纹＝public 下所有列（表.列:类型:能否为空:默认值）、所有索引（名字:定义）、所有约束（表.名字:定义）的摘要：
//     有人手动删了一列 / 懒建表（pet_posts 等）后来建出来了 / 统计索引后来建好了，都会让它变 → 走一次老路子再记新的。
//   · 留 3 个：回滚到上一版代码时，库还是那个样子，上一版的指纹还在，照样走快路子。
//   · 读指纹＝1 趟来回；写指纹只在老路子全跑成功之后，后台、单独一条连接、锁等待 3 秒 / 语句 10 秒上限，失败只打日志（下次冷启动再走一次老路子）。
//   · 要强制下次走老路子：COMMENT ON TABLE users IS NULL。
const SCHEMA_TAG = 'mm-schema v1';
const SCHEMA_KEEP = 3;
const SCHEMA_PROBE_SQL = `SELECT
  obj_description(to_regclass('public.users'), 'pg_class') AS note,
  (SELECT COALESCE(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || COALESCE(column_default, ''), ',' ORDER BY table_name, column_name), '')
     FROM information_schema.columns WHERE table_schema = 'public') AS cols,
  (SELECT COALESCE(string_agg(indexname || ':' || indexdef, ',' ORDER BY indexname), '')
     FROM pg_indexes WHERE schemaname = 'public') AS idx,
  (SELECT COALESCE(string_agg(c.conrelid::regclass::text || '.' || c.conname || ':' || pg_get_constraintdef(c.oid), ',' ORDER BY c.conrelid::regclass::text, c.conname), '')
     FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public') AS cons`;
let schemaCodeFp = null;
export function schemaCodeFingerprint() {
  if (!schemaCodeFp) {
    schemaCodeFp = createHash('sha256').update(String(ensureSchema)).update('\n' + JSON.stringify(SCHEMA_BACKFILL_SQL)).digest('hex').slice(0, 16);
  }
  return schemaCodeFp;
}
// 一趟来回：库里记的指纹 + 现在这个库的样子 → { entry: 这次该是的指纹, entries: 库里记着的那几个 }
export async function readSchemaProbe() {
  const { rows } = await sql.query(SCHEMA_PROBE_SQL);
  const r = rows[0] || {};
  const struct = createHash('sha256').update([r.cols || '', r.idx || '', r.cons || ''].join('|')).digest('hex').slice(0, 16);
  const entry = schemaCodeFingerprint() + ':' + struct;
  const note = typeof r.note === 'string' ? r.note : '';
  const entries = note.startsWith(SCHEMA_TAG + ' ')
    ? note.slice(SCHEMA_TAG.length + 1).split(/\s+/).filter((e) => /^[0-9a-f]{16}:[0-9a-f]{16}$/.test(e))
    : [];
  return { entry, entries };
}
// 快路子：指纹对上 → 跑存量补记 → 就绪。任何一步不对就回 false，ensureSchema 接着走老路子。
async function schemaFastPath() {
  const t0 = Date.now();
  let probe;
  try {
    probe = await readSchemaProbe();
  } catch (e) {
    noteSchemaBoot({ reason: 'probe_error', err: String((e && e.message) || e).slice(0, 120) });
    console.warn('[schema] 读表结构指纹出错，这次走老路子:', (e && e.message) || e);
    return false;
  }
  if (!probe.entries.includes(probe.entry)) {
    noteSchemaBoot({ reason: probe.entries.length ? 'mismatch' : 'no_note' });
    return false;
  }
  try {
    await runSchemaBackfills();
  } catch (e) {
    noteSchemaBoot({ reason: 'backfill_error', err: String((e && e.message) || e).slice(0, 120) });
    console.warn('[schema] 快路子存量补记出错，这次走老路子:', (e && e.message) || e);
    return false;
  }
  schemaReady = true;
  statsIndexesRun = ensureStatsIndexes().catch(() => {}); // 统计索引照旧后台建、自带两道上限（已有就跳过）
  noteSchemaBoot({ path: 'fast', ms: Date.now() - t0, reason: 'match', err: null });
  return true;
}
// 存量补记：三句牌 / 宠物补记有先后、按顺序；和 PRESET 那两只的补记互不相干，一起跑。
async function runSchemaBackfills() {
  const gift = (async () => { for (const s of SCHEMA_BACKFILL_SQL) await exec(s); })();
  await Promise.all([gift, backfillPresetClips()]);
}
// 存量迁移：PRESET 里那两只（72 号、豆丁丁）写进去——只写还空着的，重复跑不覆盖、以后在库里改过的也不会被打回来。
//   失败不拦启动（读的时候还会回落 PRESET，行为不变）。（原来写在 ensureSchema 中间，2026-11-17 挪出来给快路子共用，句子一字没改）
async function backfillPresetClips() {
  try {
    for (const [petId, cfg] of Object.entries(PRESET_SEED)) {
      const stored = JSON.stringify({ dir: cfg.dir, skills: cfg.skills });
      await sql`UPDATE pets SET skill_clips = ${stored}::jsonb WHERE id = ${petId} AND skill_clips IS NULL`;
    }
  } catch (e) { console.warn('[schema] skill_clips 存量迁移失败（读时回落 PRESET，不影响）:', (e && e.message) || e); }
}
let schemaMarkRun = null;
export function schemaMarkPromise() { return schemaMarkRun; }
function schemaFullDone(t0) {
  noteSchemaBoot({ path: 'full', ms: Date.now() - t0, marked: false });
  // 等统计索引那一趟落定（它也会改库的样子）再读一次、写指纹；后台跑，不挡启动
  schemaMarkRun = Promise.resolve(statsIndexesRun)
    .then(() => markSchemaFingerprint())
    .then(() => { noteSchemaBoot({ marked: true }); })
    .catch((e) => {
      noteSchemaBoot({ marked: false, err: String((e && e.message) || e).slice(0, 120) });
      console.warn('[schema] 写表结构指纹没成（不影响使用，下次冷启动再走一次老路子）:', (e && e.message) || e);
    });
}
export async function markSchemaFingerprint() {
  const probe = await readSchemaProbe();
  const mine = schemaCodeFingerprint();
  const entries = [probe.entry, ...probe.entries.filter((e) => e !== probe.entry && !e.startsWith(mine + ':'))].slice(0, SCHEMA_KEEP);
  const note = SCHEMA_TAG + ' ' + entries.join(' ');
  if (!/^[a-z0-9 :.-]+$/.test(note)) throw new Error('指纹格式不对');
  let client;
  if (DB_DRIVER === 'pg') client = await (await pgPool()).connect();
  else client = await (await import('@vercel/postgres')).db.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query(`COMMENT ON TABLE users IS '${note}'`);
    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 连接已经断了 */ }
    throw e;
  } finally {
    try { client.release(); } catch (e3) { /* 已经还回去了 */ }
  }
  return { note };
}

// 统计索引那一趟的 promise（测试 / 排查时可以 await 它；运行时没人等它）。
let statsIndexesRun = null;
export function statsIndexesPromise() { return statsIndexesRun; }

// 单独拿一条连接建统计索引：会话级 SET 只落在这条连接上，用完 RESET 再还回去，不会漏到连接池里别人的查询上。
//   普通 CREATE INDEX（不是 CONCURRENTLY）建的时候挡 events 的写（INSERT），不挡读；按现在的量（估几万行）每个 1 秒内。
export async function ensureStatsIndexes() {
  let client;
  try {
    if (DB_DRIVER === 'pg') client = await (await pgPool()).connect();
    else client = await (await import('@vercel/postgres')).db.connect();
  } catch (e) {
    console.warn('[schema] 统计索引：拿不到连接，这次先不建（下次冷启动再试）:', (e && e.message) || e);
    return { built: 0, failed: STATS_INDEXES.length };
  }
  let built = 0; let failed = 0;
  try {
    // 先查哪些已经有了：已有的直接跳过，连那一下表锁都不去拿（CREATE INDEX IF NOT EXISTS 就算已有也会先拿一下锁）。
    const names = STATS_INDEXES.map((ix) => ix.name);
    const { rows } = await client.query("SELECT relname FROM pg_class WHERE relkind = 'i' AND relname = ANY($1::text[])", [names]);
    const have = new Set(rows.map((r) => r.relname));
    const todo = STATS_INDEXES.filter((ix) => !have.has(ix.name));
    if (!todo.length) return { built: 0, failed: 0, existed: names.length };
    await client.query(`SET lock_timeout = '${STATS_INDEX_LOCK_TIMEOUT}'`);
    await client.query(`SET statement_timeout = '${STATS_INDEX_STATEMENT_TIMEOUT}'`);
    for (const ix of todo) {
      try { await client.query(ix.sql); built += 1; console.log('[schema] 统计索引建好了:', ix.name); }
      catch (e) { failed += 1; console.warn('[schema] 统计索引没建成（不影响使用，下次冷启动再试）:', ix.name, (e && e.code) || '', (e && e.message) || e); }
    }
  } catch (e) {
    console.warn('[schema] 统计索引：设超时失败，这次先不建:', (e && e.message) || e);
  } finally {
    try { await client.query('RESET lock_timeout'); await client.query('RESET statement_timeout'); } catch (e2) { /* 连接已经断了 */ }
    try { client.release(); } catch (e3) { /* 已经还回去了 */ }
  }
  return { built, failed };
}

// 只读一段（2026-10-13 · 用户漏斗 /api/admin/funnel）：拿一条专用连接，BEGIN READ ONLY …… COMMIT——
//   这一段里任何 INSERT / UPDATE / DELETE 都会被库直接拒掉（不是靠我们自觉只写 SELECT）。
//   ⚠️ 默认驱动（@vercel/postgres）的 sql`` 是一句一句各自跑的，没法 BEGIN；所以这里另拿一条连接：
//      默认驱动走 db.connect()（Neon ws 连接），DB_DRIVER=pg 走 Pool.connect()。用完一定 release。
//   fn(q)：q(text, params) → Promise<{ rows }>，只在这条连接上跑。
export async function withReadOnly(fn) {
  let client;
  if (DB_DRIVER === 'pg') client = await (await pgPool()).connect();
  else client = await (await import('@vercel/postgres')).db.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const out = await fn((text, params) => client.query(text, params || []));
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 连接已经断了 */ }
    throw e;
  } finally {
    try { client.release(); } catch (e3) { /* 已经还回去了 */ }
  }
}

// 只读、几条连接同时跑（2026-11-17 · /api/admin/insights 的 overview 提速）
//   为什么：库在境外（Neon），每一句来回约 0.3 秒；overview 原来 30 多句排成一队在一条连接上跑，光来回就 11 秒多。
//   这里同时拿最多 n 条连接，每条各自 BEGIN READ ONLY（写一样被库拒），fn(q) 里的 q 把查询派给空着的那条；
//   互相不依赖的查询用 Promise.all 一起发，就能几条连接同时跑。
//   🔒 连接数有上限：默认驱动（连接池默认 10 条，和用户请求共用）最多 4 条；DB_DRIVER=pg 最多 PG_POOL_MAX 的一半（默认 5 → 2 条）。
//   🔒 第一条照常等；其余几条最多等 1.5 秒——连接池忙（用户请求多）就少拿几条、不和用户抢，晚到的直接还回去。
//   q.broadcast(text)：每条连接各跑一次（SET LOCAL statement_timeout 要每条都设）。q.stats()：拿了几条 / 跑了几句 / 最多同时几句。
//   注意：几条连接各自一个快照，前后差几十毫秒；统计数据可以接受（同一条连接内的几句仍是同一个事务）。
export const READ_LANES_MAX = DB_DRIVER === 'pg'
  ? Math.max(1, Math.min(4, Math.floor(Number(process.env.PG_POOL_MAX || 5) / 2)))
  : 4;
async function connectReadClient() {
  if (DB_DRIVER === 'pg') return (await pgPool()).connect();
  return (await import('@vercel/postgres')).db.connect();
}
export async function withReadOnlyLanes(n, fn, opts = {}) {
  return readOnlyLanes(connectReadClient, Math.min(Number(n) || 1, READ_LANES_MAX), fn, opts);
}
export { sql };
