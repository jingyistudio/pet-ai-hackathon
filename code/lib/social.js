// lib/social.js — 执行端 A「真实照片公开社交」数据层（公开动态 / 广场 / 互动 / 举报 / 审核 / 冷启动种子）。
//
// 🔒 合规红线（全部在本文件强制，做不全不许开公开 feed）：
//   ① 真实照片公开【必须过审后才显示】——发布默认隐藏(pending)，微信图片异步检测回调判 pass 才进 feed（fail-closed）。
//      展示 gate 复用 lib/moderation.js 的审核态：某帖所有图都 pass/历史豁免才算「可展示」。
//   ② 文本发布前同步过审（checkText），不过直接拒收、不落库公开。
//   ③ 不给发帖任何奖励/次数/积分/解锁（本层只记内容，绝无任何计数返还/额度逻辑）。
//   ④ 含 AI 形象的帖标 aigc=true，前端烧「AI生成」角标。
//   ⑤ 作者可删自己的帖(removed_by='author')；被举报处理/未过审内容一律隐藏(removed_by='admin' 或 gate 挡)。
//
// 表：pet_posts(帖) / post_likes(赞) / post_favs(藏) / post_reports(举报)。
// schema/seed 都在本文件懒执行（ensureSocial），不改 lib/init.js / lib/db.js，与其它执行端零冲突。
import { sql } from './db.js';
import { checkText, checkTexts, lastSecCheck } from './wechat-sec.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from './pet-media.js';
import { fireImageModeration, isPublicImageApproved } from './moderation.js';
import { assertRateLimit } from './safety-rate-limit.js';
import { getCircleStatus } from './circle.js';
import { familyFeature } from './pet-members.js';
import { canonicalOfficialPetId } from './official-pets.js';
import { ensureNotifySchema, notify, forgetCommentNotification } from './social-notify.js';
import storage from './storage/provider.js';

// ── 公网媒体基址（/media/* 由云托管容器静态服务；seed 图放 media/seed/*.webp）──────────
// 与前端 utils/official-pets.js 的 MEDIA 常量同源；可用 PUBLIC_MEDIA_BASE 覆盖（换服务/域名时）。
export function publicMediaBase() {
  return (process.env.PUBLIC_MEDIA_BASE
    || 'https://your-service.example.com').replace(/\/$/, '');
}
function mediaUrl(p) { return publicMediaBase() + (p.startsWith('/') ? p : '/' + p); }

// ── schema + seed（懒执行，仅在 /api/posts* 首次被调时跑一次）────────────────────────
let socialReady = false;
let logLinkBackfillStarted = false; // 老数据回填每个进程只起一次（见 ensureSocial 末尾）
const RETRACT_BACKFILL_ON = true;

async function ensureSocialSchema() {
  await sql.query(`
    CREATE TABLE IF NOT EXISTS pet_posts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
      title TEXT,
      images JSONB DEFAULT '[]',
      text TEXT,
      tags JSONB DEFAULT '[]',
      visibility TEXT DEFAULT 'public',
      private_reason TEXT,
      aigc BOOLEAN DEFAULT false,
      text_ok BOOLEAN DEFAULT false,
      moderation_status TEXT DEFAULT 'pending',
      source TEXT DEFAULT 'user',
      removed_by TEXT,
      like_seed INT DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS title TEXT'); // 幂等：已建表的库补 title 列（小红书式可选标题）
  await sql.query(`ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS visibility TEXT DEFAULT 'public'`); // 幂等：已建表的库补 visibility 列（未开放期公开帖降级成 private 用）
  // 幂等：私密的【原因】——'user'=用户自己按了「设为私密」，'downgrade'=广场没开时系统降级，NULL=公开帖或历史行。
  //   只看 visibility 分不出这两者，名片页对私密帖放行就会把用户亲手藏起来的内容继续给访客看（见 isPostVisible）。
  //   lib/db.js ensureSchema 里也有一条同样的 ALTER（存量库更早补上），两边都留着不冲突（ADD COLUMN IF NOT EXISTS 幂等）。
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS private_reason TEXT');
  // 置顶（2026-10-07 入场券批 E）：主人最多 3 条（读的时候也只取最新 3 条，并发多置了也不会多露）。
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ');
  // 「TA 回的一句」（2026-10-11 · lib/pet-reply.js）：回话本身 / 什么时候生成的 / 生成记录（模型、tokens、审核结论、没生成的原因；不含原文）。
  //   只给主人和家人看（finalizeList 按 role 带出去）。lib/db.js ensureSchema 里有同样三条（IF EXISTS），两边都留着不冲突。
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS pet_reply TEXT');
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS pet_reply_at TIMESTAMPTZ');
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS pet_reply_meta JSONB');
  // 「这条是谁的」可以多选（2026-10-12 · 首页 F）：pet_id 仍是排第一的那只（TA 回的一句、置顶、名片宫格的主人都按它），
  await sql.query("ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS also_pet_ids TEXT[] DEFAULT '{}'");
  // 作者改过文字（2026-10-22 · 1.4.2 ②）：详情页标「改过」。lib/db.js ensureSchema 里有同样一条（IF EXISTS），两边都留着不冲突。
  await sql.query('ALTER TABLE pet_posts ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ');
  await sql.query('CREATE INDEX IF NOT EXISTS idx_pet_posts_also ON pet_posts USING GIN (also_pet_ids)');
  // 领走时自动发的第一条（lib/provision-origin.js）一只最多一条：并发两次领取 / 补发撞在一起也只落一行。
  await sql.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_pet_posts_provision ON pet_posts (pet_id) WHERE source = 'provision'`);
  // 排序 + 翻页游标走的是 (created_at, id) 这一对列（理由见下面 parseCursor 那段），索引就得跟着这一对走。
  // ⚠️ 用了【新名字】而不是改旧的：CREATE INDEX IF NOT EXISTS 只认名字——同名索引哪怕列不一样也不会被重建，
  //   存量库沿用旧名就永远拿不到 id 那一列。旧索引是新索引的严格前缀 = 完全冗余，建完直接删掉。
  await sql.query('CREATE INDEX IF NOT EXISTS idx_pet_posts_pet_cursor ON pet_posts(pet_id, created_at DESC, id DESC)');
  await sql.query('CREATE INDEX IF NOT EXISTS idx_pet_posts_feed_cursor ON pet_posts(created_at DESC, id DESC)');
  await sql.query('DROP INDEX IF EXISTS idx_pet_posts_pet');
  await sql.query('DROP INDEX IF EXISTS idx_pet_posts_feed');
  // 评论（朋友圈式互动闭环）：文本内容安全同步过审(fail-closed)才落库；作者可删自己评论。
  await sql.query(`
    CREATE TABLE IF NOT EXISTS post_comments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      post_id UUID NOT NULL REFERENCES pet_posts(id) ON DELETE CASCADE,
      user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT,
      author_avatar TEXT,
      text TEXT NOT NULL,
      removed_by TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await sql.query('CREATE INDEX IF NOT EXISTS idx_post_comments_post ON post_comments(post_id, created_at DESC)');
  await sql.query(`
    CREATE TABLE IF NOT EXISTS post_likes (
      post_id UUID NOT NULL REFERENCES pet_posts(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (post_id, user_id)
    )
  `);
  await sql.query(`
    CREATE TABLE IF NOT EXISTS post_favs (
      post_id UUID NOT NULL REFERENCES pet_posts(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (post_id, user_id)
    )
  `);
  await sql.query(`
    CREATE TABLE IF NOT EXISTS post_reports (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      post_id UUID NOT NULL REFERENCES pet_posts(id) ON DELETE CASCADE,
      reporter_id UUID REFERENCES users(id) ON DELETE SET NULL,
      reason TEXT,
      detail TEXT,
      status TEXT DEFAULT 'open',
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `);
  await sql.query('CREATE INDEX IF NOT EXISTS idx_post_reports_status ON post_reports(status, created_at DESC)');
  // 评论也可被举报（2026-08-06 提审前体检）：懒加 comment_id 列（NULL=举报的是帖子本身）。
  await sql.query('ALTER TABLE post_reports ADD COLUMN IF NOT EXISTS comment_id UUID');
  // 「举报一个人」（T-ECHO 第一刀）：第一刀把骚扰单位从【内容】变成【人】——有人关注我、给我点心心，
  //   骚扰就可能不落在任何一条具体内容上。复用同一张表、同一个后台，**不新建表**（规格 §5）。
  //   target_type: NULL / 'post' = 举报内容（历史行与现有路径）；'pet' = 举报这只宠物背后的人。
  //   target_pet_id 存被举报的宠物 id；这时 post_id 为空，所以要把 NOT NULL 摘掉（幂等，重复跑无副作用）。
  await sql.query('ALTER TABLE post_reports ADD COLUMN IF NOT EXISTS target_type TEXT');
  await sql.query('ALTER TABLE post_reports ADD COLUMN IF NOT EXISTS target_pet_id TEXT');
  await sql.query('ALTER TABLE post_reports ALTER COLUMN post_id DROP NOT NULL');
  // §6.3 日记↔广场：私密日记「公开到广场」后，原 log 回链已建的公开 post，使「我的时间轴」同一条只显一次。
  //   pet_logs 建表在 lib/db.js（ensureReady 已先建好）；这里幂等加列。
  await sql.query('ALTER TABLE pet_logs ADD COLUMN IF NOT EXISTS published_post_id UUID');

  // 坑：seedSocial 的 count 幂等检查在【冷启动并发】下有竞态——多个请求同时看到 0 → 各种一遍，
  //   线上实测 off-mimi 12 条 / Momo 11 条 / 大橘 7 条全同文重复（created_at 全挤在同一秒）。
  // 决策：① 官方示例只留 3 只有 AI 会动形象的（咪咪/布丁/奶糖）；撤掉 4 只「仅真实照片」的
  //   种子宠物的名片反而不完善）；② 同文重复帖去重只留最早一条；③ 建部分唯一索引根治竞态。
  // 全部幂等，可重复执行；DELETE pets 级联删其帖子/赞/藏（FK ON DELETE CASCADE）。
  await sql.query(`DELETE FROM pets WHERE id IN ('off-doudou','off-cici','off-daju','off-momo') AND owner_id IS NULL`);
  await sql.query(`
    DELETE FROM pet_posts a USING pet_posts b
    WHERE a.source = 'official_seed' AND b.source = 'official_seed'
      AND a.pet_id = b.pet_id AND a.title IS NOT DISTINCT FROM b.title
      AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id > b.id))
  `);
  await sql.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pet_posts_seed_uniq
    ON pet_posts(pet_id, title) WHERE source = 'official_seed'`);

  // 删掉引用旧图库照(*-real-*)的种子帖 → seedSocial 见 count=0 自动按新 SEED_POSTS 重种；
  // 新帖引用 *-owner-*.webp、不再命中本删除 → 幂等，只会发生一次。
  await sql.query(`
    DELETE FROM pet_posts WHERE source = 'official_seed' AND (
      images::text LIKE '%mimi-real-%' OR images::text LIKE '%buding-real-%' OR images::text LIKE '%naitang-real-%'
    )
  `);
  // 三只官方种子宠人设对齐前端权威 utils/official-pets.js（存量行 ON CONFLICT 不更新，须显式 UPDATE；幂等）。
  await sql.query(`UPDATE pets SET breed='橘白短毛猫', persona_type='INFP', persona_name='敏感小诗人',
    persona_tagline='晒太阳和被摸摸，是我的两大事业', declaration='晒太阳和被摸摸，是我的两大事业'
    WHERE id='off-mimi' AND owner_id IS NULL`);
  await sql.query(`UPDATE pets SET breed='博美', persona_type='ENFJ', persona_name='团宠领袖',
    persona_tagline='走到哪都是我的主场，先来贴贴～', declaration='走到哪都是我的主场，先来贴贴～'
    WHERE id='off-buding' AND owner_id IS NULL`);
  await sql.query(`UPDATE pets SET breed='约克夏', persona_type='ENTP', persona_name='鬼点子大王',
    persona_tagline='别看我小，鬼点子可不少', declaration='别看我小，鬼点子可不少'
    WHERE id='off-naitang' AND owner_id IS NULL`);

  // 官方六条种子帖当初写死 like_seed = 34/42/26/47/31/28，toPostView 会把它加进 likes 返给前端 ——
  //   那是**印在最外层传播物上的假社会证明**，官方固定三只识破率又接近 100%。
  // 第一刀的整套新原则是「回音必须是真人真事」，旧代码里这几个数字跟它直接打架，所以一起清掉。
  // 上面 SEED_POSTS 已改成 0（管新库）；这一条 UPDATE 管【已经种过的线上库】（管老库），
  //   两边都要有，只改常量线上一个数都不会变。幂等：清完再跑命中零行。
  await sql.query(`UPDATE pet_posts SET like_seed = 0 WHERE source = 'official_seed' AND like_seed <> 0`);
}

export async function ensureSocial() {
  if (socialReady) return;
  await ensureSocialSchema();
  // 「最近的问候」的表 / 已读水位 / 索引（T-ECHO）。放这里而不是 lib/db.js：
  //   它要建的索引挂在 pet_posts / post_likes 上，而那两张表正是上一行才懒建出来的。
  await ensureNotifySchema();
  await seedSocial();
  socialReady = true;
  // 回填「作者删了帖、日记还挂着回链和公开副本」的老数据（2026-09-19 · social-2）。不等它：
  //   要删桶里的文件，慢，而且失败只记日志——绝不能拖住当前这个请求。每个进程只跑一轮。
  //   往后新删的帖照常当场清（retractLogsLinkedToPost），关的只是「清旧账」这一轮。
  if (RETRACT_BACKFILL_ON && !logLinkBackfillStarted) {
    logLinkBackfillStarted = true;
    backfillRetractDeletedLogLinks().catch((e) => console.warn('[social] 回填撤回没跑完（下次冷启动再试）:', e && e.message));
  }
}

// ── 冷启动种子（官方 3 只 + 每只 2 条示例动态；真实照片只当配图，头像用 AI 会动形象）──────
// 幂等：count 检查 + 部分唯一索引(pet_id,title)双保险（count 单独在冷启动并发下有竞态，踩过：重复种 6 遍）。
// 种子图 = media/seed/*.webp（部署入容器、/media/seed 静态服务），视作已审/官方豁免（无 media_assets 行 → gate 放行）。
// 人设对齐前端权威 utils/official-pets.js（此前后端另写了一套：咪咪成了奶牛猫 ISFP——照片/人设都对不上，
const SEED_PETS = [
  { id: 'off-mimi',   name: '咪咪', species: 'cat', breed: '橘白短毛猫', mbti: 'INFP', persona: '敏感小诗人', emoji: '🌸', tagline: '晒太阳和被摸摸，是我的两大事业', avatar: mediaUrl('/media/pet-cat.webp') },
  { id: 'off-buding', name: '布丁', species: 'dog', breed: '博美',       mbti: 'ENFJ', persona: '团宠领袖',   emoji: '👑', tagline: '走到哪都是我的主场，先来贴贴～', avatar: mediaUrl('/media/pet-pom.webp') },
  { id: 'off-naitang',name: '奶糖', species: 'dog', breed: '约克夏',     mbti: 'ENTP', persona: '鬼点子大王', emoji: '💡', tagline: '别看我小，鬼点子可不少',         avatar: mediaUrl('/media/pet-yorkie.webp') },
];

//   「回音」整套的前提是真人真事，官方帖顶着几十个假赞就是在最外层传播物上摆假社会证明，两者不能并存。
//   存量库靠 ensureSocialSchema 末尾那条 UPDATE 清；这里管新库。
const SEED_POSTS = [
  { pet: 'off-mimi',    img: 'mimi-owner-1.webp',   title: '被抓到正在偷偷看你',            text: '盯着你看了好一会儿，被发现了也不打算移开眼。', tags: ['猫', '日常'], likes: 0 },
  { pet: 'off-mimi',    img: 'mimi-owner-2.webp',   title: '找到一整块阳光，摊平了',        text: '晒太阳是正经事业，叫吃饭都不带睁眼的。', tags: ['晒太阳'], likes: 0 },
  { pet: 'off-mimi',    img: 'mimi-owner-3.webp',   title: '在床上坐得笔直，像在想心事',    text: '不知道在想什么，小心事都藏进打盹的呼噜里。', tags: ['日常'], likes: 0 },
  { pet: 'off-buding',  img: 'buding-owner-1.webp', title: '笑起来像一团棉花糖',            text: '走到哪儿都是团宠，谁来都先贴贴。', tags: ['博美', '日常'], likes: 0 },
  { pet: 'off-buding',  img: 'buding-owner-2.webp', title: '和天空合了张影',                text: '出门撒欢的好天气，尾巴摇成小风扇。', tags: ['遛狗'], likes: 0 },
  { pet: 'off-naitang', img: 'naitang-owner-1.webp',title: '扎了小揪揪，鬼点子加倍',        text: '乖乖坐好只维持了三秒，下一秒就去研究新玩具了。', tags: ['日常'], likes: 0 },
];

async function seedSocial() {
  try {
    const { rows: has } = await sql`SELECT count(*)::int AS n FROM pet_posts WHERE source = 'official_seed'`;
    if (has[0] && has[0].n > 0) return; // 已种过 → 幂等跳过

    for (const p of SEED_PETS) {
      // persona_emoji 存 null —— 全 App 去 emoji（UI_ICON_PLAYBOOK 2026-07-01 加强版），seed 卡片不带 emoji。
      await sql`
        INSERT INTO pets (id, owner_id, name, species, breed, persona_type, persona_name, persona_emoji, persona_tagline, declaration, image_url, status, mood)
        VALUES (${p.id}, NULL, ${p.name}, ${p.species}, ${p.breed}, ${p.mbti}, ${p.persona}, NULL, ${p.tagline}, ${p.tagline}, ${p.avatar}, 'ready', '开心')
        ON CONFLICT (id) DO NOTHING
      `;
    }
    for (const post of SEED_POSTS) {
      const url = mediaUrl('/media/seed/' + post.img);
      // ON CONFLICT 打在部分唯一索引 idx_pet_posts_seed_uniq 上：冷启动并发重入时静默跳过，根治重复种（此前 count 竞态重复种 6 遍）。
      await sql`
        INSERT INTO pet_posts (pet_id, owner_id, title, images, text, tags, aigc, text_ok, moderation_status, source, like_seed)
        VALUES (${post.pet}, NULL, ${post.title}, ${JSON.stringify([url])}::jsonb, ${post.text}, ${JSON.stringify(post.tags)}::jsonb,
                false, true, 'pass', 'official_seed', ${post.likes})
        ON CONFLICT (pet_id, title) WHERE source = 'official_seed' DO NOTHING
      `;
    }
    console.log(`[social] 冷启动种子完成：${SEED_PETS.length} 只官方宠物 + ${SEED_POSTS.length} 条示例动态`);
  } catch (e) {
    console.warn('[social] seedSocial 失败（不阻塞，feed 仍可跑）:', e && e.message);
  }
}

// ── 图片审核 gate（fail-closed，复用 media_assets 审核态）──────────────────────────────
// 批量取一组图 URL 的「可展示」判定。规则与 lib/moderation.isPublicImageApproved 一致：
//   · 无 media_assets 跟踪行（官方/种子/历史）→ 放行；
//   只有 moderation_status 明确命中 fail/risky 才不放行——不再区分 generated_image 特殊对待。
//   跟 lib/moderation.js 的 isPublicImageApproved 同一条规则，两处保持一致。
// 查询异常 → 一律不放行（宁可暂不展示，仅这一条仍是 fail-closed）。返回 Set<已放行 url>。
// 2026-11-06 导出：领取成功那屏的几张小图（lib/provision-origin.js）也走这同一道门，别另写一份。
export async function approvedImageSet(urls) {
  const uniq = Array.from(new Set((urls || []).filter(Boolean)));
  if (!uniq.length) return new Set();
  try {
    const { rows } = await sql`
      SELECT DISTINCT ON (blob_url) blob_url, moderation_status
      FROM media_assets
      WHERE blob_url = ANY(${uniq}::text[])
      ORDER BY blob_url, created_at DESC
    `;
    const statusByUrl = new Map();
    for (const r of rows) statusByUrl.set(r.blob_url, r.moderation_status);
    const out = new Set();
    for (const url of uniq) {
      if (!statusByUrl.has(url)) { out.add(url); continue; } // 未跟踪 → 放行
      const st = statusByUrl.get(url);
      // 'review'(微信建议人工复核)与 fail/risky 同等不放行（2026-08-06，与 lib/moderation.js 同一条规则）
      //   ——帖子会因此落 'reviewing' 态：公开面隐藏 + 进后台 pending 队列，正好是"待人工"该有的样子。
      if (st !== 'fail' && st !== 'risky' && st !== 'review') out.add(url);
    }
    return out;
  } catch (e) {
    console.warn('[social] approvedImageSet 异常 → fail-closed 全隐藏:', e && e.message);
    return new Set();
  }
}

function postImages(row) {
  const imgs = Array.isArray(row.images) ? row.images : [];
  return imgs.filter((x) => typeof x === 'string' && x);
}

// 某帖是否可【公开展示】：未被删/下架 + 文本过审 + 所有配图都已放行 + 过私密门。
//
// 🔴 私密门（2026-08-07 重写，别再改回去）：
//   旧写法是 `if (!forCard && visibility==='private') return false` —— 名片页(forCard)整条私密判定被跳过。
//   当时的安全论证是「private 只来自广场未开的系统降级，没有用户主动私密这回事」。这个前提在后来
//   加了 setPostVisibility（用户自己按「设为私密」）之后就失效了，但没人回头改 → 界面明明白白承诺
//   「只有你自己能看到」，帖子却仍旧挂在该宠物名片页/日常时间线上，匿名访客照样看得见。
//   现在按【私密的原因】分开处理：
//     · private_reason='downgrade'（系统在广场没开时压下来的）+ forCard → 放行。作者本来就点了「同意公开」，
//       只是广场还没开；从名片撤掉它会让一批老照片凭空消失，那是产品决定、不是安全问题。
//     · private_reason='user'（用户自己藏的）→ 任何情况都不对外放行。
//     · private_reason=NULL（**历史行**，这一列上线前的老帖）→ **一律当作用户主动私密处理，即隐藏**。
//       为什么选隐藏：库里没有任何字段能区分老帖属于哪一类，猜错的代价是继续泄露用户以为私密的内容。
//       代价是老的降级帖会从名片上消失——但内容一条不丢，作者在「我的记录」(listMyPosts) 里照样看得到，
//       也随时能自己按「公开」放回去。**别写数据迁移去猜历史帖属于哪一类**：没有依据，猜错就是继续泄露。
//   图审红线不动（下面 approved 仍逐图 gate）。广场/关注 feed 不传 forCard → 私密一律看不到。
//   isSelf=true（作者本人在看自己宠物的名片）→ 跳过私密门，让 TA 看得到自己藏起来的那条，不误以为内容丢了。
//   每条日常发的时候选谁能看：仅自己（＝现在的私密日记 pet_logs，不在这张表）/ 家人（visibility='family'）/ 所有人（'public'）。
//   家人＝主人 + 这只 active 的 pet_members；路人＝其余所有人（扫牌、点转发链接进来的）。
//   🔴 'family' 只给主人、家人、作者本人看——不传 role 的地方（广场 / 问候摘要 / 老调用）一律当路人，看不到。
//   陌生人能看多少（pets.stranger_view，每只一个）：card＝只看身份卡、一条日常都不给 / pinned＝只给置顶里「所有人」那几条 / all＝所有「所有人」的。
//   SOCIAL_SLIM=1 才收：没设过的宠物默认 pinned、路人不能心心不能留言；不设＝和以前一样（默认 all、谁都能互动）——
//   部署了也不生效，新版小程序发布后再开。藏广场 / 附近 / 关注是前端的事，数据一条不删。
export const POST_VISIBILITIES = ['private', 'family', 'public'];
export const STRANGER_VIEWS = ['card', 'pinned', 'all'];
export const MAX_PINNED = 3;
export function socialSlimOn() {
  return /^(1|true|on|yes)$/i.test(String(process.env.SOCIAL_SLIM || ''));
}
export function strangerViewOf(petRow) {
  const v = petRow && petRow.stranger_view;
  if (STRANGER_VIEWS.includes(v)) return v;
  return socialSlimOn() ? 'pinned' : 'all';
}
// 这个人对这只来说是谁：owner / member / stranger。查不到 / 没登录＝stranger。
export async function viewerRoleForPet(petId, viewerId) {
  if (!petId || !viewerId) return 'stranger';
  try {
    const { rows } = await sql`
      SELECT p.owner_id,
        EXISTS (SELECT 1 FROM pet_members m WHERE m.pet_id = p.id AND m.user_id = ${String(viewerId)}::uuid AND m.status = 'active') AS member
      FROM pets p WHERE p.id = ${String(petId)} LIMIT 1`;
    const r = rows[0];
    if (!r) return 'stranger';
    if (r.owner_id && String(r.owner_id) === String(viewerId)) return 'owner';
    if (r.member && familyFeature()) return 'member';
  } catch (e) { /* 查不到就当路人：少给不多给 */ }
  return 'stranger';
}
const isHousehold = (role) => role === 'owner' || role === 'member';
async function viewerRoleForPostRow(row, viewerId) {
  const ids = [row && row.pet_id].concat(Array.isArray(row && row.also_pet_ids) ? row.also_pet_ids : []).filter(Boolean);
  let best = 'stranger';
  for (const id of ids) {
    const r = await viewerRoleForPet(id, viewerId);
    if (r === 'owner') return 'owner';
    if (r === 'member') best = 'member';
  }
  return best;
}

function isPostVisible(row, approved, forCard = false, isSelf = false, role = null) {
  if (row.removed_by) return false;
  if (!row.text_ok) return false;
  if (row.visibility === 'family' && !isSelf && !isHousehold(role)) return false;
  if (row.visibility === 'private' && !isSelf) {
    if (!(forCard && row.private_reason === 'downgrade')) return false;
  }
  const imgs = postImages(row);
  return imgs.every((u) => approved.has(u));
}

// 帖子状态（给作者「我的」看：审核中 / 已公开 / 未通过 / 已下架）。
function postStatusForOwner(row, approved) {
  if (row.removed_by === 'author') return 'deleted';
  if (row.removed_by === 'admin') return 'removed';
  if (row.visibility === 'private') return 'private'; // 未开放期降级：仅自己可见
  if (!row.text_ok) return 'rejected';
  const imgs = postImages(row);
  // 家人可见的那条（排 bug 5-1 · 2026-10-13）：以前落到最后一行被报成 'public'，主人时间线标「已公开」、还给了「设为私密 / 公开」的开关。
  //   老前端不认识 'family' → 照样显示「已公开」字样，但不再给开关（my-timeline editable 只认 public / reviewing / private）。
  if (row.visibility === 'family') return imgs.every((u) => approved.has(u)) ? 'family' : 'reviewing';
  return imgs.every((u) => approved.has(u)) ? 'public' : 'reviewing';
}

function relTime(ts) {
  if (!ts) return '';
  const t = new Date(ts).getTime();
  if (!t) return '';
  const diff = Date.now() - t;
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const h = Math.floor(min / 60);
  if (h < 24) return h + ' 小时前';
  const d = Math.floor(h / 24);
  if (d < 30) return d + ' 天前';
  const mo = Math.floor(d / 30);
  if (mo < 12) return mo + ' 个月前';
  return Math.floor(mo / 12) + ' 年前';
}

// row(含 join 的宠物字段/计数) → 前端卡片形状。
// 说明：persona 只用「四字母 · 人格名」，不带 persona_emoji —— 全 App 去 emoji（UI_ICON_PLAYBOOK 2026-07-01 加强版）。
function toPostView(row, { viewerId } = {}) {
  const persona = [row.persona_type, row.persona_name].filter(Boolean).join(' · ');
  const likeSeed = row.like_seed || 0;
  return {
    id: row.id,
    petId: row.pet_id,
    petName: row.pet_name || '这位朋友',
    petAvatar: resolveStoredMediaUrl(row.pet_image),
    persona,
    title: row.title || '',
    images: postImages(row).map((u) => resolveStoredMediaUrl(u)),
    text: row.text || '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    aigc: !!row.aigc, // 含 AI 形象 → 前端烧「AI生成」角标（红线④）
    official: row.source === 'official_seed',
    // 领走时自动发的第一条（lib/provision-origin.js）：前端日常卡片据此换成「来自 …」的样子；老前端不读。
    origin: row.source === 'provision',
    createdAt: row.created_at,
    timeText: relTime(row.created_at),
    likes: (row.likes || 0) + likeSeed,
    favs: row.favs || 0,
    comments: row.comments || 0,
    liked: !!row.liked,
    faved: !!row.faved,
    mine: !!(viewerId && row.owner_id && String(row.owner_id) === String(viewerId)),
    // 2026-10-07 入场券批 E：前端在 TA 的页上标「家人 / 所有人 / 置顶」。老行 visibility 为空＝公开。
    visibility: row.visibility === 'family' ? 'family' : (row.visibility === 'private' ? 'private' : 'public'),
    pinned: !!row.pinned_at,
    // 这条还是谁的（除了 petId 那只；多选时才有）。前端「日常」页按它在右上角多标几只。
    alsoPetIds: Array.isArray(row.also_pet_ids) ? row.also_pet_ids.filter(Boolean) : [],
    edited: !!row.edited_at, // 作者改过文字（2026-10-22 · 1.4.2 ②）→ 详情页时间后面标「改过」
  };
}

// ⚠️ visibility / private_reason / text_ok / removed_by 这几列是 isPostVisible 的判定输入，
//   哪一列漏选，判定函数就读到 undefined 而且【不报错】——本项目踩过这类静默 bug，加查询时别删。
// cur_ts（2026-09-19 · social-14）：翻页游标用的时间，由数据库直接格式化到【微秒】。
//   驱动把 timestamptz 解析成 JS Date 只剩毫秒——拿它拼游标，同一毫秒里更早的几条会被下一页的
//   `(created_at,id) < (游标)` 整段排掉（静默少条）。游标只认这一列，别再用 created_at 拼。
const SELECT_POST_JOIN = `
  p.id, p.pet_id, p.owner_id, p.title, p.images, p.text, p.tags, p.aigc, p.text_ok,
  p.visibility, p.private_reason, p.moderation_status, p.source, p.removed_by, p.like_seed, p.created_at, p.pinned_at, p.pet_reply, p.also_pet_ids, p.edited_at,
  to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur_ts,
  pt.name AS pet_name, pt.image_url AS pet_image,
  pt.persona_type, pt.persona_name, pt.persona_emoji,
  (SELECT count(*)::int FROM post_likes l WHERE l.post_id = p.id) AS likes,
  (SELECT count(*)::int FROM post_favs f WHERE f.post_id = p.id) AS favs,
  (SELECT count(*)::int FROM post_comments c WHERE c.post_id = p.id AND c.removed_by IS NULL) AS comments
`;

// ── 翻页游标：`ISO时间|帖子id` 复合串 ──────────────────────────────────────────────────
//
// 🔴 游标必须带 id（2026-08-08，别改回只比时间）：
//   只用 `created_at < 上一页最后一条的时间` 当游标时，**和游标撞同一微秒落库的行会被整段跳过**。
//   同款写法在 lib/feedback.js 上被 pglite 单测实锤过：38 条数据翻第二页只回来 6 条（应该 8 条），
//   而且它不报错、不崩，只是静默少几条，肉眼几乎发现不了。
//   本文件这两条列表（广场 feed / 名片动态宫格）踩的是同一个坑，尤其官方种子帖是一个循环里连着插的，
//   created_at 天然挤在同一微秒——真赶上翻页边界就会有动态永远翻不到。
//   正解＝排序和比较都按 (created_at, id) 这一对：元组比较天然唯一，不漏不重。
//   游标由后端拼好原样发给前端，前端只负责原样送回来，别自己拿 createdAt 拼。
//   验收：scripts/test-social-cursor.mjs（pglite，零成本、不连线上库）。
//
// 🔴 时间部分要保留到微秒（2026-09-19 · social-14）：游标时间取 SELECT_POST_JOIN 里数据库格式化好的 cur_ts，
//   解析时【原样】把文本交给 ::timestamptz，不再过一遍 new Date().toISOString()（那一步会把微秒又截回毫秒）。
//   老客户端手里的毫秒游标照样认（格式是同一个 ISO 形状），只是切换那一刻最多漏一次，和以前一样。
const CURSOR_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;
function parseCursor(before) {
  if (!before) return null;
  const raw = String(before);
  const i = raw.lastIndexOf('|');
  const iso = i > 0 ? raw.slice(0, i) : raw;
  const id = i > 0 ? raw.slice(i + 1) : '';
  const t = new Date(iso);
  if (isNaN(t.getTime())) return null; // 垃圾串 → 当没给游标，退回第一页，别炸
  // 老游标（只有时间、没有 id）也得能用：退化成纯时间比较——上线那一刻正在翻页的客户端手里
  // 全是旧格式，认不出就等于把他们的列表翻死在半路。
  return { iso: CURSOR_ISO_RE.test(iso) ? iso : t.toISOString(), id: /^[0-9a-fA-F-]{36}$/.test(id) ? id : '' };
}
const makeCursor = (row) => (row.cur_ts || new Date(row.created_at).toISOString()) + '|' + row.id;

// 把游标翻译成 WHERE 片段并把参数 push 进 params（两条列表共用，别再各写一遍）。
function cursorWhere(before, params) {
  const cur = parseCursor(before);
  if (!cur) return '';
  if (cur.id) {
    params.push(cur.iso, cur.id);
    return ` AND (p.created_at, p.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
  }
  params.push(cur.iso);
  return ` AND p.created_at < $${params.length}::timestamptz`;
}

// ── Feed：推荐 / 关注 ─────────────────────────────────────────────────────────────────
// tab='follow' → 只看我认识/关注宠物(pet_follows)的帖；否则推荐(按时间倒序，含官方种子)。
// 只返回【可公开展示】的帖（gate：过审 + 未删）。分页游标 before = 后端发的 `ISO时间|id` 复合串。
// 说明：需要注入 SELECT_POST_JOIN 这段固定列清单 → 用 sql.query(文本,参数)（标签模板不能插原始片段）。
export async function listFeed({ viewerId, tab = 'recommend', before = null, limit = 20 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 30);
  const params = [];
  // pt.hidden_at：管理员藏起来的宠物，它的帖也不进广场 / 关注流（2026-09-14 · api/admin/pet-hide.js）
  // 🔴 2026-10-07：「家人」那档绝不进广场 / 关注流（以前只排 private；老行 visibility 为空＝公开，照旧进）。
  let where = `p.removed_by IS NULL AND p.text_ok = true AND COALESCE(p.visibility, 'public') = 'public' AND pt.hidden_at IS NULL`;
  if (tab === 'follow') {
    if (!viewerId) return { items: [], nextBefore: null };
    params.push(viewerId);
    where += ` AND p.pet_id IN (SELECT pet_id FROM pet_follows WHERE follower_id = $${params.length}::uuid)`;
  }
  where += cursorWhere(before, params);
  params.push(lim + 8);
  const text = `SELECT ${SELECT_POST_JOIN}
    FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id
    WHERE ${where} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`;
  const { rows } = await sql.query(text, params);
  return finalizeList(rows, { viewerId, limit: lim });
}

// 某只宠物的动态宫格（访客/主人打开该宠物名片页 A-4）。与「社交广场」解耦：
//   不在 SQL 里过滤 visibility='private'（否则被广场门降级的照片/动态会从名片消失），
//   改由 finalizeList(forCard:true) 逐条判：系统降级的放行、【用户自己设的私密一律隐藏】（见 isPostVisible 私密门），
//   图审红线照旧逐图 gate。真正的广场/关注推荐流(listFeed)在 SQL 里就把私密全排掉，不受影响。
export async function listPetPosts({ petId, viewerId, before = null, limit = 24 } = {}) {
  petId = canonicalOfficialPetId(petId);
  const lim = Math.min(Math.max(Number(limit) || 24, 1), 30);
  // 2026-10-07 入场券批 E：看的人是谁 → 家人那档给不给、路人能看多少、能不能互动。
  const role = await viewerRoleForPet(petId, viewerId);
  const canInteract = role !== 'stranger' || !socialSlimOn();
  let strangerView = null;
  if (role === 'stranger') {
    try {
      const { rows: pr } = await sql`SELECT stranger_view FROM pets WHERE id = ${petId} LIMIT 1`;
      strangerView = strangerViewOf(pr[0]);
    } catch (e) { strangerView = strangerViewOf(null); }
    if (strangerView === 'card') return { items: [], nextBefore: null, pinned: [], strangerView, canInteract };
  } else if (role === 'owner') {
    try {
      const { rows: pr } = await sql`SELECT stranger_view FROM pets WHERE id = ${petId} LIMIT 1`;
      strangerView = strangerViewOf(pr[0]); // 主人设置页显示「现在是哪一档」
    } catch (e) { /* noop */ }
  }
  // 2026-10-11 首页 E7 日常流：主人 / 家人看 TA 的页，每条要标「谁发的」——自己＝「你」、主人＝「主人」、
  //   家人＝主人给 TA 起的称呼（pet_members.label，没起＝「家里人」）。路人不给（名片页本来只是 TA 的帖，不点名）。
  const whoOf = (role === 'owner' || role === 'member') ? await authorLabeler(petId, viewerId) : null;
  const params = [petId];
  // also_pet_ids 用 @>（GIN 索引 idx_pet_posts_also 认这个写法；写成 $1 = ANY(...) 索引用不上、整表扫）
  let where = `(p.pet_id = $1 OR p.also_pet_ids @> ARRAY[$1]::text[]) AND p.removed_by IS NULL AND p.text_ok = true`;
  if (strangerView === 'pinned' && role === 'stranger') where += ` AND p.pinned_at IS NOT NULL`;
  // 被管理员藏起来的宠物：它名片上的动态宫格外人也拉不到，主人自己照常看得到（2026-09-14 · api/admin/pet-hide.js）
  if (viewerId) { params.push(viewerId); where += ` AND (pt.hidden_at IS NULL OR pt.owner_id = $${params.length}::uuid)`; }
  else where += ` AND pt.hidden_at IS NULL`;
  where += cursorWhere(before, params);
  params.push(lim + 8);
  const text = `SELECT ${SELECT_POST_JOIN}
    FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id
    WHERE ${where} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`;
  const { rows } = await sql.query(text, params);
  const out = await finalizeList(rows, { viewerId, limit: lim, forCard: true, role, canInteract, whoOf });
  // 置顶那几条只跟第一页一起给（前端放最上面，下面按时间的列表里自己跳过 pinned:true 的）。
  out.pinned = before ? [] : await listPinned(petId, viewerId, role, canInteract, whoOf);
  out.strangerView = strangerView;
  out.canInteract = canInteract;
  return out;
}

// 「谁发的」：一只宠物一次查两张小表（主人是谁 + 家人称呼），返回 row → 标签。查不动就不标（前端按 mine 兜底）。
async function authorLabeler(petId, viewerId) {
  try {
    const [{ rows: pr }, { rows: mr }] = await Promise.all([
      sql`SELECT owner_id FROM pets WHERE id = ${petId} LIMIT 1`,
      sql`SELECT user_id, label FROM pet_members WHERE pet_id = ${petId} AND status = 'active'`,
    ]);
    const petOwner = pr[0] ? String(pr[0].owner_id) : '';
    const labels = {};
    for (const r of mr) labels[String(r.user_id)] = String(r.label || '').trim();
    return (row) => {
      const a = String((row && row.owner_id) || '');
      if (viewerId && a === String(viewerId)) return '你';
      if (a && a === petOwner) return '主人';
      return labels[a] || '家里人';
    };
  } catch (e) { return null; }
}

async function listPinned(petId, viewerId, role, canInteract, whoOf = null) {
  try {
    const params = [petId];
    let where = `p.pet_id = $1 AND p.pinned_at IS NOT NULL AND p.removed_by IS NULL AND p.text_ok = true`;
    if (viewerId) { params.push(viewerId); where += ` AND (pt.hidden_at IS NULL OR pt.owner_id = $${params.length}::uuid)`; }
    else where += ` AND pt.hidden_at IS NULL`;
    const { rows } = await sql.query(`SELECT ${SELECT_POST_JOIN}
      FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id
      WHERE ${where} ORDER BY p.pinned_at DESC, p.id DESC LIMIT ${MAX_PINNED + 6}`, params);
    return (await finalizeList(rows, { viewerId, limit: MAX_PINNED, forCard: true, role, canInteract, whoOf })).items;
  } catch (e) { return []; }
}

// ── 名片照片解析（与「社交广场」解耦）────────────────────────────────────────────────────
// 名片(pet card)上主人明确摆的照片块 = 有意公开、随时可分享，【不受广场是否开放影响】——
//   但「用户自己按了设为私密」的那条例外，必须撤下来（见 isPostVisible 私密门里的完整理由）。
// 内容安全红线不动：给别人看的图【必须过内容安全图审(approvedImageSet)】才返回；未过审 → 不收(fail-closed)。
//   ① 只取【该宠物自己】的帖(pet_id=petId)，postId 不属于该宠物一律不返回（防越权引用别人的图）。
//   ② 仅当该帖第一张图 approved.has(rawImg) 时才收（图审 red line）。
//   ③ 已删(removed_by)的帖不返回。查询异常/取不到 → 该 postId 不在返回里（块对朋友悄悄消失，fail-closed）。
//   ④ 私密帖：只有 private_reason='downgrade'（系统在广场没开时压下来的）才放行；'user' 和历史 NULL 一律不收。
//      ⚠️ 本函数只有访客视角（api/pet/public.js 不传 viewerId），所以这里没有"作者本人"豁免——
//         作者自己在「我的记录」里看得到那条，不会以为内容丢了。
// 返回 { [postId]: { img: 解析后公网 URL, text } }。
export async function getCardPhotos(petId, postIds) {
  const ids = Array.from(new Set((postIds || []).filter(Boolean)));
  if (!petId || !ids.length) return {};
  try {
    const { rows } = await sql`
      SELECT id, images, text, visibility, private_reason FROM pet_posts
      WHERE pet_id = ${petId} AND id = ANY(${ids}::uuid[]) AND removed_by IS NULL
    `;
    const approved = await approvedImageSet(rows.flatMap(postImages));
    const out = {};
    for (const r of rows) {
      if (r.visibility === 'private' && r.private_reason !== 'downgrade') continue; // 用户自己藏的/历史存疑 → 撤下（私密门）
      // 家人可见的那条绝不上公开主页（排 bug 5-2 · 2026-10-13）：以前这里只挡私密，家人帖带图就被摆进 TA 公开主页的照片块。
      //   系统压成私密的（downgrade）照旧放行——那是广场没开时的老规矩，名片上本来就给看。
      if (r.visibility === 'family') continue;
      const raw = postImages(r)[0];
      if (!raw || !approved.has(raw)) continue; // 无图 / 首图未过审 → 不收（fail-closed，图审 red line）
      out[r.id] = { img: resolveStoredMediaUrl(raw), text: r.text || '' };
    }
    return out;
  } catch (e) {
    console.warn('[social] getCardPhotos 异常 → fail-closed 全隐藏:', e && e.message);
    return {};
  }
}

// 作者「我的动态」（含审核中/未过/已下架，附状态标签）。
// 翻页（2026-09-19 · social-1）：「TA 的日常」以前只拿得到【所有宠物合起来】最近 30 条，更早的、以及被另一只挤掉的
//   动态凭空消失。现在 paged=true 时可按 petId 只取这一只、按 before 游标往前翻，返回 nextBefore。
//   不带 paged（老版本前端 / 广场「我的」栏）行为一字不变：跨宠物最近 30 条、只回 { items }。
export async function listMyPosts({ viewerId, petId = null, before = null, paged = false, limit = 30 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 30, 1), 50);
  // 作者自己删掉的帖(removed_by='author')绝不再回流到「我的记录」——否则会复活成一张删不掉的「已下架」幽灵卡。
  //   admin 下架(removed_by='admin')仍返回,让作者知道被下架。
  const params = [viewerId];
  // 2026-10-07：主人撤掉的家人帖（removed_by='pet_owner'）也不回流，同理。
  let where = `p.owner_id = $1::uuid AND (p.removed_by IS NULL OR p.removed_by NOT IN ('author', 'pet_owner'))`;
  if (paged && petId) { params.push(petId); where += ` AND p.pet_id = $${params.length}`; }
  if (paged) where += cursorWhere(before, params);
  params.push(paged ? lim + 1 : lim); // 多取一条 = 判断还有没有下一页
  const text = `SELECT ${SELECT_POST_JOIN}
    FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id
    WHERE ${where}
    ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`;
  const got = await sql.query(text, params);
  let rows = got.rows;
  let nextBefore = null;
  if (paged && rows.length > lim) {
    rows = rows.slice(0, lim);
    nextBefore = makeCursor(rows[rows.length - 1]); // 这条列表不做展示 gate，最后一条就是真正给出去的最后一条
  }
  const approved = await approvedImageSet(rows.flatMap(postImages));
  const likedFav = await likedFavSets(viewerId, rows.map((r) => r.id));
  const items = rows.map((r) => {
    const v = toPostView(r, { viewerId });
    v.liked = likedFav.liked.has(r.id);
    v.faved = likedFav.faved.has(r.id);
    v.status = postStatusForOwner(r, approved);
    // 名片照解耦后：第一张图是否已过审(朋友已可见) —— 与 visibility 广场门无关。
    //   前端用它把「审核中·朋友暂时看不到」标在名片照上（降级成 private 但图已过审的照片，朋友也能在名片看到）。
    const imgs = postImages(r);
    v.imgApproved = imgs.length ? approved.has(imgs[0]) : false;
    return v;
  });
  return paged ? { items, nextBefore } : { items };
}

// 一批帖子在【作者本人】眼里的状态（给「我的记录」里由日记公开出去的那几条用 · 2026-09-19 · social-1/2）。
// 为什么要有：以前前端只能拿「最近 30 条我的动态」去对日记的回链，对不上就一律当「已公开」——
//   帖子被挤出 30 条、被作者在广场删掉、被设为私密，日记上都还挂着「已公开」。这里按 id 直接查真实状态。
// 判定复用 postStatusForOwner + approvedImageSet，绝不另写一份。返回 { [postId]: status }；查不到的 id 不在返回里。
// ⚠️ 'downgrade'：广场没开时系统压成私密的那种，名片页上访客【照样看得到】（见 isPostVisible 私密门）——
//   绝不能报成 'private' 让界面标「仅自己」，那等于告诉主人「别人看不到」而访客其实看得到。单独给一个值，
//   前端不认识它就按老样子标「已公开」。只有主人自己按的「设为私密」（和历史存疑的 NULL）才报 'private'。
export async function ownerPostStatuses({ ownerId, postIds }) {
  const ids = Array.from(new Set((postIds || []).map((x) => String(x || '').toLowerCase())
    .filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x))));
  if (!ownerId || !ids.length) return {};
  const { rows } = await sql`
    SELECT id, images, text_ok, visibility, private_reason, removed_by FROM pet_posts
    WHERE id = ANY(${ids}::uuid[]) AND owner_id = ${ownerId}::uuid
  `;
  const approved = await approvedImageSet(rows.flatMap(postImages));
  const out = {};
  for (const r of rows) {
    const st = postStatusForOwner(r, approved);
    out[String(r.id).toLowerCase()] = (st === 'private' && r.private_reason === 'downgrade') ? 'downgrade' : st;
  }
  return out;
}

// 收尾：图审 gate 过滤 + 补 liked/faved + 分页游标。
//
// 🔴 游标（2026-08-07 修，别改回去）：以前取的是【过滤前】整批的最后一条，而返回给用户的是过滤后的——
//   查询一次抓 limit+8 条，被 gate 挡掉的（私密/未过审/已删）也被游标一起跨过去了：
//   下一页从更靠后的位置开始，夹在中间的可见动态【永远翻不到】，每翻一页最多静默吞掉 8 条。
//   现在：有可见内容 → 用【可见列表最后一条】当游标，只跨过确实给用户看过的；
//         整批被过滤光 → 才退回整批最后一条，否则游标原地不动 = 翻不动/死循环。
//   代价：被过滤掉的行下一页会被重新扫一遍再挡掉（多一点查询，不多一条结果）——宁可多查，不能漏看。
// 🔴 游标本身是 `ISO时间|id` 复合串（2026-08-08，见上面 parseCursor）：只发时间会漏掉同一微秒的行。
async function finalizeList(rows, { viewerId, limit, forCard = false, role = null, canInteract = true, whoOf = null }) {
  const approved = await approvedImageSet(rows.flatMap(postImages));
  // isSelf 只在名片页(forCard)生效：作者打开自己宝贝的主页，能看到自己设为私密的那条（否则会以为内容没了）。
  //   广场/关注流不给这个豁免——那里的 SQL 本来就把私密全排掉了，也不该出现"只有我自己看得见的广场帖"。
  const isSelf = (r) => !!(forCard && viewerId && r.owner_id && String(r.owner_id) === String(viewerId));
  const passed = rows.filter((r) => isPostVisible(r, approved, forCard, isSelf(r), role));
  const visible = passed.slice(0, limit);
  const likedFav = await likedFavSets(viewerId, visible.map((r) => r.id));
  const items = visible.map((r) => {
    const v = toPostView(r, { viewerId });
    v.liked = likedFav.liked.has(r.id);
    v.faved = likedFav.faved.has(r.id);
    if (!canInteract) v.canInteract = false; // 路人（SOCIAL_SLIM 开着时）：前端不摆心心和留言
    if (whoOf) v.who = whoOf(r);             // 主人 / 家人看 TA 的页：每条标谁发的（见 listPetPosts）
    if (whoOf && r.source === 'provision' && r.title) v.who = String(r.title);
    // 「TA 回的一句」只给主人和家人（lib/pet-reply.js 条件④）：广场 / 关注流 role 是 null、路人是 stranger，都不带。
    if ((role === 'owner' || role === 'member') && r.pet_reply) v.petReply = String(r.pet_reply);
    return v;
  });
  // 还有更旧的可翻 = 原始批次比一页多（passed 比一页多必然也满足这条）。
  const hasMore = rows.length > limit || passed.length > limit;
  let nextBefore = null;
  if (hasMore) {
    nextBefore = visible.length
      ? makeCursor(visible[visible.length - 1])
      : makeCursor(rows[rows.length - 1]);
  }
  return { items, nextBefore };
}

async function likedFavSets(viewerId, postIds) {
  const liked = new Set();
  const faved = new Set();
  if (!viewerId || !postIds.length) return { liked, faved };
  try {
    const [lk, fv] = await Promise.all([
      sql`SELECT post_id FROM post_likes WHERE user_id = ${viewerId}::uuid AND post_id = ANY(${postIds}::uuid[])`,
      sql`SELECT post_id FROM post_favs  WHERE user_id = ${viewerId}::uuid AND post_id = ANY(${postIds}::uuid[])`,
    ]);
    for (const r of lk.rows) liked.add(r.post_id);
    for (const r of fv.rows) faved.add(r.post_id);
  } catch (e) { /* 计数非关键，失败按未赞未藏 */ }
  return { liked, faved };
}

// ── 互动守卫：这条帖轮得到你点赞/收藏/评论吗？──────────────────────────────────────────────
// 为什么要有：赞/藏/评论三个接口此前只认 postId，谁都能对【看不见的帖】下手——
//   拿到一个 postId 就能给别人设成私密的、没过审的、已被下架的帖点赞留言，作者还会在通知/计数里看到。
//   展示层 gate 做得再严，写入层没门也是白搭。三处共用这一个守卫，别再各写各的。
// 判定与展示层同一套 isPostVisible（forCard=true）：凡是能在名片页看到的，就允许互动；
//   看不到的一律 404（用「内容不存在或已下架」这句对外话，不解释是私密还是没过审，不泄露状态）。
// 作者本人对自己的帖照常可操作（含私密/审核中）——那是 TA 自己的内容。
async function assertPostInteractable({ postId, viewerId }) {
  // pet_id 也要选出来：调用方（评论/点赞）拿它写「最近的问候」，条目要能说清是【哪只】的动态。
  const { rows } = await sql`
    SELECT id, pet_id, owner_id, images, text_ok, visibility, private_reason, removed_by, also_pet_ids
    FROM pet_posts WHERE id = ${postId}::uuid LIMIT 1
  `;
  const row = rows[0];
  const gone = () => { const e = new Error('内容不存在或已下架'); e.status = 404; throw e; };
  if (!row) gone();
  const role = await viewerRoleForPostRow(row, viewerId);
  if (viewerId && row.owner_id && String(row.owner_id) === String(viewerId)) {
    // 排 bug 5-6（2026-10-13）：家人帖的作者已经不是这一家的人了（被移出 / 自己退出）→ 按路人算，
    //   不能再读、再回这条下面家里人后来说的话。其它档（公开 / 私密 / 审核中）作者照旧随时能看自己的。
    if (row.visibility !== 'family' || isHousehold(role)) return row;
    gone();
  }
  // 2026-10-07 入场券批 E：家人那档只有主人和家人碰得到；SOCIAL_SLIM 开着时路人只能看、不能心心不能留言。
  if (role === 'stranger' && socialSlimOn()) {
    const e = new Error('只有一起照顾 TA 的家人能点心心和留言'); e.status = 403; e.code = 'family_only'; throw e;
  }
  const approved = await approvedImageSet(postImages(row));
  if (!isPostVisible(row, approved, true, false, role)) gone();
  return row;
}

// ── 发帖 ──────────────────────────────────────────────────────────────────────────────
// 红线 + 合规（SOCIAL_LEGAL_RISK_MEMO §四）：
//   · 发布前【同意公开】必勾（agreePublic）；
//   · 含真实照片时【敏感信息单独同意】必勾（agreeSensitive）——照片不含未授权他人肖像/人脸/隐私、无未成年人隐私（PIPL 人脸=敏感个人信息单独同意）；
//   · 文本发布前同步过审(不过直接拒收)；图默认隐藏(pending)，回调 pass 才进 feed；不给任何奖励。
// 前端已双勾门槛，这里做服务端兜底（可审计、防绕过）。
// 活体交易识别：物种词 × 交易意图词，两边都命中才算。
//   ⚠️ 只拦【看起来在交易】的，不拦【养这个物种】——后者是正常用户，拦了就是误伤。
//   词表按国内异宠圈实际说法收：「出」「收」「滴滴」「私」都是圈内买卖暗语。
const TRADE_SPECIES_WORDS = [
  '陆龟', '苏卡达', '缅陆', '赫曼', '豹龟', '辐射龟', '星龟',
  '球蟒', '黄金蟒', '玉米蛇', '王蛇', '树蟒',
  '守宫', '睫角', '豹纹守宫', '鬃狮', '变色龙',
  '金太阳', '小太阳', '和尚鹦鹉', '灰鹦', '亚马逊鹦鹉', '折衷', '凯克',
  '蜜袋鼯', '土拨鼠', '狐狸', '浣熊', '水獭', '猴',
];
const TRADE_INTENT_WORDS = [
  '出售', '转让', '求购', '收一只', '有偿', '包邮', '议价', '私聊', '滴滴我', '加微信看',
  '出一只', '出窝', '出苗', '低价出', '接手', '带回家价', '多少钱收', '代购', '走私', '野采',
];
export function detectLiveTrade(raw) {
  const t = String(raw || '').replace(/\s+/g, '');
  if (!t) return null;
  const sp = TRADE_SPECIES_WORDS.find((w) => t.indexOf(w) >= 0);
  if (!sp) return null;
  const intent = TRADE_INTENT_WORDS.find((w) => t.indexOf(w) >= 0);
  return intent ? { species: sp, intent } : null;
}

// visibility（2026-10-07 入场券批 E）：新前端传 'family' / 'public' / 'private'；不传＝老前端，照旧当「公开」走（要勾同意公开）。
//   'family' / 'private' 不上广场、不给路人看，所以不用勾「同意公开」和「照片敏感信息」那两道（那是给公开展示的）；
//   文字照样同步过审、图照样走送审——家人也是别人。
export async function createPost({ ownerId, openid, petId, alsoPetIds = [], title, images, text, tags, agreePublic, agreeSensitive, visibility = null, req }) {
  const want = POST_VISIBILITIES.includes(visibility) ? visibility : null;
  const goesPublic = !want || want === 'public';
  const imgs = (images || []).filter((x) => typeof x === 'string' && /^https?:\/\//i.test(x)).slice(0, 9);
  const ttl = (title || '').toString().trim().slice(0, 40);
  const body = (text || '').toString().trim().slice(0, 1000);
  const tagList = (Array.isArray(tags) ? tags : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 6);
  if (!imgs.length && !body && !ttl) { const e = new Error('至少写一句话或放一张照片'); e.status = 400; throw e; }
  if (goesPublic && agreePublic !== true) { const e = new Error('请先勾选同意公开这条动态'); e.status = 422; throw e; }
  if (goesPublic && imgs.length && agreeSensitive !== true) {
    const e = new Error('发布真实照片前，请先确认照片不含未授权的他人肖像/人脸/隐私，也不含未成年人隐私'); e.status = 422; throw e;
  }

  // ② 文本内容安全（同步）：标题 + 文字 + 标签一起查，任一 risky/异常 → 拒收（fail-closed）。
  const textCheck = await checkTexts([ttl, body, ...tagList], { openid, scene: 3, req });
  if (!textCheck.pass) { const e = new Error('这段文字没有通过内容审核，改一改再发～'); e.status = 422; throw e; }

  // ③ 活体交易闸（2026-08-21 · 异宠支持刀 1.7）——本轮唯一真正的法律风险口。
  //   背景：2023 年中央一号文件点名「加强异宠交易与放生规范管理」；陆龟全科属 CITES，
  //   鹦鹉除虎皮/玄凤/牡丹三种外按国家重点保护管理。用户在我们这儿贴一条「苏卡达 出」，
  //   平台就成了交易场所。微信内容安全查不出这个——「出」「滴滴」是圈内暗语，不是敏感词。
  //   做法：**物种词 + 交易意图词同时出现**才拦。只发自家球蟒的日常照样能发（不能因为
  //   养的是保护物种就不让人晒），只有看起来在出售/求购时才拦，误伤最小。
  const tradeHit = detectLiveTrade([ttl, body, ...tagList].join(' '));
  if (tradeHit) {
    const e = new Error('这条像是在买卖活体动物，我们这儿不做交易，改一改再发～');
    e.status = 422; e.code = 'live_trade_blocked'; throw e;
  }

  // ④ AIGC：若配图里有自家 AI 生成图（media_assets.asset_type='generated_image'）→ 标 aigc，前端烧角标。
  let aigc = false;
  if (imgs.length) {
    const { rows } = await sql`
      SELECT 1 FROM media_assets
      WHERE blob_url = ANY(${imgs}::text[]) AND asset_type = 'generated_image' LIMIT 1
    `;
    aigc = rows.length > 0;
  }

  // ⑤ 未开放闸门（服务端真闸，防各入口/绕过）：社交未正式开放(SOCIAL_LAUNCHED!=true)时，
  //   圈外用户（正式版普通用户，非兑码/受邀内测者——lib/circle 单一判定）的公开帖自动降级
  //   visibility='private' 落库（内容不丢、只有作者自己可见），返回 downgraded:true 让前端温柔提示；
  //   圈内内测者不受影响，继续可发公开帖测试。判定异常 → 按圈外降级（合规兜底，宁可先仅自己可见）。
  const launched = String(process.env.SOCIAL_LAUNCHED || '').toLowerCase() === 'true';
  let downgraded = false;
  if (!launched && goesPublic) {
    let member = false;
    try { member = !!(await getCircleStatus(ownerId)).member; } catch (e) { /* 判定失败 → 按圈外降级 */ }
    downgraded = !member;
  }

  // private_reason='downgrade' = 这条私密是【系统压的】不是用户藏的 —— 名片页据此仍放行（见 isPostVisible 私密门）。
  //   写错/漏写的后果是这条帖从主人名片上消失，不会造成泄露，方向是安全的。
  const { rows } = await sql`
    INSERT INTO pet_posts (pet_id, also_pet_ids, owner_id, title, images, text, tags, visibility, private_reason, aigc, text_ok, moderation_status, source)
    VALUES (${petId}, ${(alsoPetIds || []).filter((x) => x && x !== petId).slice(0, 3)}::text[], ${ownerId}::uuid, ${ttl || null}, ${JSON.stringify(imgs)}::jsonb, ${body}, ${JSON.stringify(tagList)}::jsonb,
            ${want === 'family' ? 'family' : (want === 'private' ? 'private' : (downgraded ? 'private' : 'public'))},
            ${want === 'private' ? 'user' : (want === 'family' ? null : (downgraded ? 'downgrade' : null))}, ${aigc}, true, 'pending', 'user')
    RETURNING id, created_at
  `;
  // 返回给作者的状态：降级 → 'private'(仅自己可见)；其余一律 'public'——2026-07-29 起图片也先放后审，
  // 发出去就能被别人看到，不再有含图就显 'reviewing' 的中间态（那会让用户误以为"发了但还看不到"）。
  const status = want === 'family' ? 'family' : (want === 'private' || downgraded ? 'private' : 'public');
  return { id: rows[0].id, createdAt: rows[0].created_at, status, aigc, downgraded };
}

// 单条动态详情（含展示 gate；给帖子详情页/评论页用）。返回 null=不存在/不可展示。
export async function getPost({ postId, viewerId }) {
  const text = `SELECT ${SELECT_POST_JOIN}
    FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id WHERE p.id = $1::uuid LIMIT 1`;
  const { rows } = await sql.query(text, [postId]);
  if (!rows.length) return null;
  const row = rows[0];
  const approved = await approvedImageSet(postImages(row));
  // 作者本人可看自己的（含审核中）；其他人只看可展示的。
  const isOwner = viewerId && row.owner_id && String(row.owner_id) === String(viewerId);
  // 家人那档：主人和家人在帖子详情页也看得到（2026-10-07 入场券批 E）；其余照旧按广场口径判。
  const role = row.visibility === 'family' ? await viewerRoleForPostRow(row, viewerId) : null;
  if (!isOwner && !isPostVisible(row, approved, false, false, role)) return null;
  const likedFav = await likedFavSets(viewerId, [row.id]);
  const v = toPostView(row, { viewerId });
  v.liked = likedFav.liked.has(row.id);
  v.faved = likedFav.faved.has(row.id);
  if (isOwner) v.status = postStatusForOwner(row, approved);
  // 从私密日记公开出去的那条（2026-10-22 · 1.4.2）：日记那套只有「公开 / 仅自己」两档、文字以日记为准，
  //   所以详情页不给它「改文字 / 改谁能看」（时间线里它照旧走日记那两颗按钮）。只给作者查这一下。
  if (isOwner) {
    try {
      const { rows: lg } = await sql`SELECT 1 FROM pet_logs WHERE published_post_id = ${postId}::uuid LIMIT 1`;
      v.fromDiary = lg.length > 0;
    } catch (e) { v.fromDiary = false; } // 日记表还没建＝没有从日记公开出去的
  }
  // 社交减法开着时路人不能心心、留言（assertPostInteractable 后台本来就 403）——详情页也得知道，
  //   开关不开 → 不多查一次、和以前一样。
  if (!isOwner && socialSlimOn()) {
    const r2 = role || await viewerRoleForPostRow(row, viewerId);
    if (r2 === 'stranger') v.canInteract = false;
  }
  return v;
}

// ── 「最近的问候」要用的动态摘要（T-ECHO）──────────────────────────────────────────────
// 一批 postId 里，现在还【能对外展示】的那些。gate 复用同一套 isPostVisible + approvedImageSet，
//   绝不另写一份判定（另写就一定会有一天两边分岔，然后从通知这条路把不该露的内容露出去）。
// 🔒 已被作者删 / 被后台下架的帖：**整条通知不展示**，而且不提示「内容已被处理」——
//   那等于替举报者暴露处置结果（规格 §5）。所以这里只是「查不到就没有」，不返回任何状态。
// viewerId 传的是【收到问候的人】＝帖子作者：作者看自己的帖不受私密门限制（isSelf），
//   否则自己把动态设为私密后，之前收到的心心问候会莫名其妙全部消失。
// 返回 { [postId]: { postId, petId, ownerId, title, image } }。
export async function getVisiblePostBriefs(postIds, { viewerId } = {}) {
  const ids = Array.from(new Set((postIds || []).map((x) => (x == null ? '' : String(x))).filter(Boolean)));
  if (!ids.length) return {};
  try {
    const { rows } = await sql`
      SELECT id, pet_id, owner_id, title, images, text, text_ok, visibility, private_reason, removed_by
      FROM pet_posts WHERE id = ANY(${ids}::uuid[])
    `;
    const approved = await approvedImageSet(rows.flatMap(postImages));
    const out = {};
    for (const r of rows) {
      const isSelf = !!(viewerId && r.owner_id && String(r.owner_id) === String(viewerId));
      if (!isPostVisible(r, approved, true, isSelf)) continue;
      const raw = postImages(r)[0];
      out[String(r.id)] = {
        postId: r.id,
        petId: r.pet_id,
        ownerId: r.owner_id,
        title: (r.title || '').toString().trim(),
        image: raw ? resolveStoredMediaUrl(raw) : null,
      };
    }
    return out;
  } catch (e) {
    console.warn('[social] getVisiblePostBriefs 异常 → 这批问候条目暂不展示:', e && e.message);
    return {};
  }
}

// ── 评论（朋友圈式互动闭环）──────────────────────────────────────────────────────────────
export async function listComments({ postId, viewerId, limit = 100 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
  // 🔒 2026-10-07 入场券批 E 顺手收：以前评论 GET 不看帖子能不能看——拿 postId 就能读私密帖、家人帖的评论。
  //   现在和点心心 / 留言同一道门（assertPostInteractable）：看不到这条帖、或 SOCIAL_SLIM 开着时的路人 → 一条都不给。
  try { await assertPostInteractable({ postId, viewerId }); } catch (e) { return []; }
  const { rows } = await sql`
    SELECT c.id, c.user_id, c.author_name, c.author_avatar, c.text, c.created_at,
           (SELECT p.id FROM pets p WHERE p.owner_id = c.user_id ORDER BY p.created_at ASC LIMIT 1) AS author_pet_id
    FROM post_comments c
    WHERE c.post_id = ${postId}::uuid AND c.removed_by IS NULL
    ORDER BY c.created_at ASC LIMIT ${lim}
  `;
  // 头像过内容安全 gate（2026-08-08 补齐）：其它展示路径（关注列表 / 问候页 / 点赞名单）早就过了，
  //   只有评论区漏了这一道 —— 等于给未过审的图留了一个照样能公开露出的口子。未过审回落默认头像。
  return Promise.all(rows.map(async (r) => {
    let ok = true;
    try { ok = await isPublicImageApproved(r.author_pet_id, r.author_avatar); } catch (e) { ok = false; }
    return {
      id: r.id,
      name: r.author_name || '一位朋友',
      avatar: ok ? (resolveStoredMediaUrl(r.author_avatar) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
      text: r.text || '',
      createdAt: r.created_at,
      timeText: relTime(r.created_at),
      mine: !!(viewerId && r.user_id && String(r.user_id) === String(viewerId)),
    };
  }));
}

// 发评论：文本同步过审(fail-closed)才落库；作者名/头像取其宠物快照。不给任何奖励。
export async function addComment({ postId, userId, openid, text, req }) {
  const body = (text || '').toString().trim().slice(0, 300);
  if (!body) { const e = new Error('说点什么吧'); e.status = 400; throw e; }
  const post = await assertPostInteractable({ postId, viewerId: userId }); // 看不到的帖不许评论（私密/未过审/已下架）
  const chk = await checkText(body, { openid, scene: 2, req });
  if (!chk.pass) { const e = new Error('评论没有通过内容审核，换个说法试试～'); e.status = 422; throw e; }
  // 评论者身份 = TA 的宠物名片（宠物为中心）；无宠物则用兜底名。
  const { rows: petRows } = await sql`
    SELECT name, image_url FROM pets WHERE owner_id = ${userId}::uuid ORDER BY created_at ASC LIMIT 1
  `;
  const name = (petRows[0] && petRows[0].name) || '一位朋友';
  const avatar = (petRows[0] && petRows[0].image_url) || null;
  const { rows } = await sql`
    INSERT INTO post_comments (post_id, user_id, author_name, author_avatar, text)
    VALUES (${postId}::uuid, ${userId}::uuid, ${name}, ${avatar}, ${body})
    RETURNING id, created_at
  `;
  // 「最近的问候」：给作者留一条回音。写失败绝不能让评论本身失败 —— 评论已经落库了，
  //   这时抛错会让用户看到「发送失败」然后重发一条重复评论。守卫在 notify 内部：自己评自己不通知。
  //   条目文案在读取时按评论 id 反查正文（不存正文：评论删了，正文要跟着消失）。
  // 🔴 每条评论单独一行（2026-09-19 · social-12）：以前同一个人在同一条动态下只占一行，第二次留言只给旧行 +1、
  //   不动 created_at（那是给「反复点赞取消」防刷圆点的），结果朋友过几天再回一句，主人的小圆点不亮、条目也不往前排。
  //   评论每条都是新内容（还要过内容安全），不存在刷圆点的问题，所以去重键带上评论 id。老数据的行不受影响。
  try {
    await notify({
      targetOwnerId: post && post.owner_id,
      targetPetId: post && post.pet_id,
      type: 'comment',
      actorUserId: userId,
      subjectId: String((post && post.id) || postId), // 用库里回来的 id（恒小写），别用客户端传的原串
      commentId: rows[0].id,
    });
  } catch (e) { console.warn('[social] 评论问候写入失败（不影响评论本身）:', e && e.message); }
  return {
    id: rows[0].id, name, avatar: resolveStoredMediaUrl(avatar), text: body,
    createdAt: rows[0].created_at, timeText: relTime(rows[0].created_at), mine: true,
  };
}

export async function deleteOwnComment({ commentId, userId }) {
  const { rowCount } = await sql`
    UPDATE post_comments SET removed_by = 'author'
    WHERE id = ${commentId}::uuid AND user_id = ${userId}::uuid AND removed_by IS NULL
  `;
  // 评论删了，给帖子主人的那条「留了言」问候也一起撤掉（2026-09-19 · social-12）——
  //   不撤的话，那条会一直亮着圆点，点进去却找不到这句话。失败不影响删评论本身。
  if (rowCount > 0) await forgetCommentNotification(commentId).catch(() => {});
  return rowCount > 0;
}

// 作者删自己的帖（软删，宫格/feed 立即消失）。
//   只撤不是自己写的（自己写的走 deleteOwnPost）；removed_by='pet_owner'，所有展示门都按 removed_by 非空藏掉，
//   写的那位家人的「我的记录」里也不再出现（和自己删的一样，不留一张删不掉的卡）。
export async function removePostOnMyPet({ postId, userId }) {
  const { rows } = await sql`
    UPDATE pet_posts p SET removed_by = 'pet_owner'
    FROM pets pt
    WHERE p.id = ${postId}::uuid AND pt.id = p.pet_id AND pt.owner_id = ${userId}::uuid
      AND p.owner_id IS DISTINCT FROM ${userId}::uuid AND p.removed_by IS NULL
    RETURNING p.id
  `;
  return rows.length > 0;
}

export async function deleteOwnPost({ postId, ownerId }) {
  const { rowCount } = await sql`
    UPDATE pet_posts SET removed_by = 'author'
    WHERE id = ${postId}::uuid AND owner_id = ${ownerId}::uuid AND removed_by IS NULL
  `;
  return rowCount > 0;
}

// 独立公开动态(无私密日记副本)的公开⟷私密切换——直接翻 visibility 列(表已有此字段，
// 广场/名片查询本就按它做门，见 listFeed :321 / approvedForCard :242)，不重传图、不重新送审，
// 只是「这条现在谁能看」的开关。只允许 public/private 之间切；removed(admin下架)/rejected(没过审)
// 不能靠这个恢复(那属于另一条产品路径)。
// 🔒 合规闸门：与 createPost 的「未开放期降级」同一道闸(见上方⑤) —— 社交未正式开放(SOCIAL_LAUNCHED!=true)
//   时，圈外用户不许把帖子切回公开，否则这个切换会绕开那道闸，让本该被压着的用户提前把内容摆到广场。
export async function setPostVisibility({ postId, ownerId, visibility }) {
  // 2026-10-07 入场券批 E：多一档 'family'（不上广场、不给路人，private_reason 清空）。
  const v = visibility === 'private' ? 'private' : (visibility === 'family' ? 'family' : 'public');
  if (v === 'public') {
    // 🔒 排 bug 5-1（2026-10-13）：只有这条挂着的每一只都归作者自己（现任主人），才许公开。
    //   家人在别人家宝贝名下发的「家人可见」、交接出去以后原主人的旧日记——作者都不是现任主人，只能 family / private。
    //   以前只核 owner_id（＝作者），家人自己点两下就能把只给家人看的那条摆上广场、摆上 TA 的公开主页。
    const { rows: notMine } = await sql`
      SELECT 1 FROM pet_posts p JOIN pets pt ON (pt.id = p.pet_id OR p.also_pet_ids @> ARRAY[pt.id]::text[])
      WHERE p.id = ${postId}::uuid AND pt.owner_id IS DISTINCT FROM ${ownerId}::uuid
      LIMIT 1`;
    if (notMine.length) { const e = new Error('这条是给家人看的，只能留给家人或自己'); e.status = 403; e.code = 'not_pet_owner'; throw e; }
    const launched = String(process.env.SOCIAL_LAUNCHED || '').toLowerCase() === 'true';
    if (!launched) {
      let member = false;
      try { member = !!(await getCircleStatus(ownerId)).member; } catch (e) { /* 判定失败 → 按圈外拦 */ }
      if (!member) { const e = new Error('广场还没正式开放，这条先留在原来的范围'); e.status = 403; throw e; }
    }
  }
  // 🔒 private_reason 必须跟着一起翻：它是「这条私密是用户自己藏的，还是系统压的」的唯一依据，
  //   名片页/名片照片块靠它决定放不放行（见 isPostVisible 私密门）。只改 visibility 不改它 =
  //   用户按了「设为私密」，帖子却还挂在名片上给访客看——这正是 2026-08-07 修掉的那个洞。
  //   切回 public 时清成 NULL，别留着脏值。
  const { rows } = await sql`
    UPDATE pet_posts SET visibility = ${v}, private_reason = ${v === 'private' ? 'user' : null}
    WHERE id = ${postId}::uuid AND owner_id = ${ownerId}::uuid
      AND removed_by IS NULL AND text_ok = true
    RETURNING id
  `;
  if (!rows.length) { const e = new Error('这条动态改不了可见范围'); e.status = 404; throw e; }
  return { ok: true, visibility: v };
}

// 先只改文字（标题 + 正文）：照片不动——删要清公开副本、加要重新送审，都比改字重得多，等真有人要再做。
// 规矩：① 只有作者本人、没被删 / 下架的帖；别人发在我家宝贝名下的帖主人只能撤下，不能改（那是别人的话）。
//   ② 内容安全和发帖同一道闸：改后的标题 + 正文 + 原有标签一起过 checkTexts（scene 3），任一不过 → 422，一个字都不改；
//      活体交易闸同发帖。③ 改成功：text_ok 置 true（文字刚过了检测；以前没过审的帖改一改就能重新给人看，和时间线那句「改一改可以重新公开」对上），
//      edited_at 记一笔（详情页标「改过」）。可见范围、置顶、心心、评论都不动。
export async function editPostText({ postId, ownerId, openid, title, text, req }) {
  const { rows: cur } = await sql`
    SELECT id, images, tags FROM pet_posts
    WHERE id = ${postId}::uuid AND owner_id = ${ownerId}::uuid AND removed_by IS NULL LIMIT 1`;
  if (!cur.length) { const e = new Error('这条日常改不了'); e.status = 404; throw e; }
  try {
    const { rows: lg } = await sql`SELECT 1 FROM pet_logs WHERE published_post_id = ${postId}::uuid LIMIT 1`;
    if (lg.length) { const e = new Error('这条是从私密日记公开出去的，文字以日记为准'); e.status = 409; e.code = 'from_diary'; throw e; }
  } catch (e) { if (e && e.code === 'from_diary') throw e; /* 日记表还没建＝不是从日记来的 */ }
  const ttl = (title || '').toString().trim().slice(0, 40);
  const body = (text || '').toString().trim().slice(0, 1000);
  const hasImages = Array.isArray(cur[0].images) ? cur[0].images.length > 0 : false;
  if (!hasImages && !body && !ttl) { const e = new Error('至少留一句话'); e.status = 400; throw e; }
  const tagList = Array.isArray(cur[0].tags) ? cur[0].tags.map((t) => String(t)).filter(Boolean).slice(0, 6) : [];
  const textCheck = await checkTexts([ttl, body, ...tagList], { openid, scene: 3, req });
  if (!textCheck.pass) { const e = new Error('这段文字没有通过内容审核，改一改再保存～'); e.status = 422; throw e; }
  if (detectLiveTrade([ttl, body, ...tagList].join(' '))) {
    const e = new Error('这条像是在买卖活体动物，我们这儿不做交易，改一改再保存～'); e.status = 422; e.code = 'live_trade_blocked'; throw e;
  }
  const { rows } = await sql`
    UPDATE pet_posts SET title = ${ttl || null}, text = ${body}, text_ok = true, edited_at = now()
    WHERE id = ${postId}::uuid AND owner_id = ${ownerId}::uuid AND removed_by IS NULL
    RETURNING id, title, text, edited_at`;
  if (!rows.length) { const e = new Error('这条日常改不了'); e.status = 404; throw e; }
  return { ok: true, title: rows[0].title || '', text: rows[0].text || '', edited: true };
}

// ── 置顶 / 陌生人能看多少（2026-10-07 入场券批 E）────────────────────────────────────────
// 置顶：只有这只的主人能置顶（家人发的那条也能置顶）。最多 3 条——写的时候数一下，读的时候也只取最新 3 条
//   （两个请求同时置顶可能多写一条，但谁都看不到第 4 条；本仓没事务，不为这个上锁）。
export async function setPostPinned({ postId, userId, on }) {
  const pin = on === true;
  const { rows } = await sql`
    UPDATE pet_posts p SET pinned_at = CASE WHEN ${pin}::boolean THEN now() ELSE NULL END
    FROM pets pt
    WHERE p.id = ${postId}::uuid AND pt.id = p.pet_id AND pt.owner_id = ${userId}::uuid AND p.removed_by IS NULL
      AND (NOT ${pin}::boolean OR (
        SELECT count(*) FROM pet_posts q
        WHERE q.pet_id = p.pet_id AND q.pinned_at IS NOT NULL AND q.removed_by IS NULL AND q.id <> p.id
      ) < ${MAX_PINNED}::int)
    RETURNING p.id
  `;
  if (rows.length) return { ok: true, pinned: pin };
  const { rows: chk } = await sql`
    SELECT pt.owner_id = ${userId}::uuid AS mine,
      (SELECT count(*)::int FROM pet_posts q WHERE q.pet_id = p.pet_id AND q.pinned_at IS NOT NULL AND q.removed_by IS NULL AND q.id <> p.id) AS n
    FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id WHERE p.id = ${postId}::uuid AND p.removed_by IS NULL LIMIT 1`;
  if (!chk[0] || !chk[0].mine) { const e = new Error('这条日常改不了'); e.status = 404; throw e; }
  const e = new Error(`最多放 ${MAX_PINNED} 条在最上面，先取下一条吧`); e.status = 409; e.code = 'pin_full'; throw e;
}

export async function setStrangerView({ petId, ownerId, view }) {
  if (!STRANGER_VIEWS.includes(view)) { const e = new Error('没有这一档'); e.status = 400; throw e; }
  const { rows } = await sql`
    UPDATE pets SET stranger_view = ${view}, updated_at = now()
    WHERE id = ${petId} AND owner_id = ${ownerId}::uuid RETURNING id`;
  if (!rows.length) { const e = new Error('找不到这只'); e.status = 404; throw e; }
  return { ok: true, strangerView: view };
}

// ── §6.3 日记「公开到广场」：私密 log → 重新内容安全 + 图从私域重传为公开 post_image + 建 post + 回链 ──────
//   ⚠️ 不是翻标志位：私照(diary_photo/私有ACL)必须复制成公开 post_image 并送审；文本 createPost 内再过审一次。
//   回链 published_post_id 让「我的时间轴」同一条只显一次（标"已公开"），不产生两份/重复计数。
const EXT_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

// 从公网 URL 反推存储 key。为什么要有：存储层的删除接口是 del(**key**)，而库里/帖子里存的是 URL；
//   直接把 URL 当 key 传进去会「删了个不存在的对象」然后静默成功——照片其实还挂在公网上。
// 不写死域名：用 provider 自己的 publicUrl() 拼一个探针再把前缀剥掉，换存储供应商(cos/local/…)自动跟着变。
// 前缀对不上（图不是本存储出去的）→ 返回 null，调用方据此跳过，绝不猜。
function storageKeyFromUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  const probe = 'zz-key-probe-zz';
  let prefix;
  try { prefix = String(storage.publicUrl(probe) || ''); } catch (e) { return null; }
  const at = prefix.lastIndexOf(probe);
  if (at < 0) return null;
  prefix = prefix.slice(0, at);
  if (!prefix || !url.startsWith(prefix)) return null;
  let key = url.slice(prefix.length).split(/[?#]/)[0];
  try { key = decodeURIComponent(key); } catch (e) { /* 原样用 */ }
  return key || null;
}

// 补偿删除：把【本次刚复制出去的】公开副本从桶里删掉，并撤掉对应的 media_assets 登记。
// 为什么要有：「公开到广场」是 4 步无事务（复制私照→登记 media_assets→建帖→回链），本仓没有事务可回滚，
//   任何一步失败，那张【私密】照片已经躺在公开桶里、public-read、没人清——用户以为发布失败，图却在公网可取。
// ⚠️ 接口名是 storage.del(key)，不是 delete；参数是 key 不是 URL。
// 失败不吞：逐个记下 key + reason 回给调用方（同时打 error 日志），让上层知道有没有清干净。
async function cleanupPublicCopies(keys, urls, tag) {
  const failed = [];
  let removed = 0;
  for (const k of (keys || [])) {
    try { await storage.del(k); removed += 1; }
    catch (e) { failed.push({ key: k, reason: (e && e.message) || 'del_failed' }); }
  }
  if (urls && urls.length) {
    try { await sql`DELETE FROM media_assets WHERE blob_url = ANY(${urls}::text[])`; }
    catch (e) { failed.push({ key: 'media_assets', reason: (e && e.message) || 'db_failed' }); }
  }
  if (failed.length) {
    console.error('[social] 公开副本清理未完成 tag=' + tag + ' ' + JSON.stringify(failed).slice(0, 400));
  }
  return { removed, failed };
}

export async function publishLogToFeed({ logId, ownerId, openid, title, agreeSensitive, req }) {
  const { rows } = await sql`
    SELECT id, pet_id, owner_id, text, photos, published_post_id
    FROM pet_logs WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid LIMIT 1
  `;
  if (!rows.length) { const e = new Error('日记不存在'); e.status = 404; throw e; }
  const log = rows[0];
  // 排 bug 5-3 顺带（2026-10-13）：这只交接给新家人以后，原主人的旧日记不能再公开到 TA 身上（那是新主人的宝贝的公开主页了）。
  const { rows: own } = await sql`SELECT 1 FROM pets WHERE id = ${log.pet_id} AND owner_id = ${ownerId}::uuid LIMIT 1`;
  if (!own.length) { const e = new Error('TA 已经交给新家人了，这条日记留给自己看就好'); e.status = 403; e.code = 'not_pet_owner'; throw e; }
  if (log.published_post_id) {
    // 回链还在，但那条帖可能已经不是「公开着」了（2026-09-19 · social-2）：
    //   · 作者在广场/详情页删掉了（或帖子行已不存在）→ 回链是死的。以前这里直接回 already，这条日记就再也公开不了。
    //     先按「撤回」收干净（删公开副本 + 清回链），再往下走正常的重新公开。
    //   · 作者在广场按了「设为私密」→ 帖子还在、图也还在，直接把它翻回公开就行，不重传图、不重新送审。
    const { rows: lp } = await sql`
      SELECT removed_by, visibility FROM pet_posts
      WHERE id = ${log.published_post_id}::uuid AND owner_id = ${ownerId}::uuid LIMIT 1
    `;
    const linked = lp[0];
    if (linked && !linked.removed_by && linked.visibility === 'private') {
      await setPostVisibility({ postId: log.published_post_id, ownerId, visibility: 'public' });
      const st = await ownerPostStatuses({ ownerId, postIds: [log.published_post_id] }).catch(() => ({}));
      return { ok: true, postId: log.published_post_id, status: st[String(log.published_post_id).toLowerCase()] || 'public', reopened: true };
    }
    if (linked && linked.removed_by !== 'author') return { ok: true, postId: log.published_post_id, already: true };
    await retractLogPublication({ logId, ownerId, onlyIfPostId: log.published_post_id });
    log.published_post_id = null;
  }

  // 私照(COS key) → 复制为公开 post_image + 送内容安全（默认隐藏，回调 pass 才进广场）。
  const keys = (Array.isArray(log.photos) ? log.photos : []).filter((k) => typeof k === 'string' && k && !/^https?:/i.test(k));
  const publicUrls = [];
  const madeKeys = []; // 已经真的写进公开桶的 key —— 后面任何一步失败，就照这份清单把副本收回去
  for (const key of keys.slice(0, 9)) {
    let buf = null; try { buf = await storage.get(key); } catch (e) { buf = null; }
    if (!buf) continue;
    const ext = ((key.match(/\.(\w+)(?:\?|#|$)/) || [])[1] || 'jpg').toLowerCase();
    // key 必须带 logId：否则同一只宠物不同日记公开时都叫 post_image-0-from-log.jpg → 后发的覆盖先发的、两条广场帖显示同一张图。
    //   带 logId 后跨日记不再撞；同一条日记撤回后重发是同 key(幂等覆盖自己的旧副本),不留孤儿。
    const pubKey = `pets/${log.pet_id}/post_image-${logId}-${publicUrls.length}-from-log.${ext}`;
    let put = null; try { put = await storage.put(pubKey, buf, { contentType: EXT_MIME[ext] || 'image/jpeg' }); } catch (e) { put = null; }
    if (!put) continue;
    madeKeys.push(pubKey); // put 一旦成功返回，对象就已经在公开桶里了 —— 先记账，再看有没有 url
    if (!put.url) continue;
    try {
      const { rows: ar } = await sql`
        INSERT INTO media_assets (pet_id, owner_id, asset_type, blob_url, is_public, moderation_status)
        VALUES (${log.pet_id}, ${ownerId}::uuid, 'post_image', ${put.url}, true, 'pending') RETURNING id
      `;
      fireImageModeration(ar[0] && ar[0].id, put.url, openid, req);
    } catch (e) { /* 触发失败该图保持 pending=隐藏，fail-closed */ }
    publicUrls.push(put.url);
  }
  if (keys.length && !publicUrls.length) {
    await cleanupPublicCopies(madeKeys, [], 'log:' + logId); // 一张都没成 → 把半路写进去的私照副本收干净
    const e = new Error('照片处理失败，稍后再试'); e.status = 500; throw e;
  }

  // 建公开 post（createPost 内再跑文本内容安全；含图必须敏感信息单独同意）。
  // 🔒 从这里往下，任何失败都必须先把公开副本删掉再抛错：文本没过审/闸门拦下时，
  //   用户看到的是「没发出去」，那这张私密照片就绝不能留在公开桶里（这是隐私问题，不是脏数据问题）。
  let post = null;
  try {
    post = await createPost({
      ownerId, openid, petId: log.pet_id, title, images: publicUrls, text: log.text, tags: [], req,
      agreePublic: true, agreeSensitive: publicUrls.length ? (agreeSensitive === true) : true,
    });
  } catch (e) {
    // 残留取舍：key 是按 logId 定死的，若【同一条日记】被同时发两次、一次成功一次在这里失败，
    //   这次清理会把成功那条正在用的图删掉（帖子在，图 404）。选择这样：漏删=私照留在公网(隐私)，
    //   误删=图裂(可重发)——两害相权取轻。真要根治得先占坑再传图，那是更大的改动。
    const c = await cleanupPublicCopies(madeKeys, publicUrls, 'log:' + logId);
    if (c.failed.length) e.mediaCleanup = c.failed; // 清不干净要能顺着错误往上带，别只留在日志里
    throw e;
  }

  // 回链。WHERE published_post_id IS NULL = 并发双发时的原子锁（本仓无事务，只能靠单条 UPDATE 自身的原子性）。
  let linked = null;
  try {
    linked = await sql`
      UPDATE pet_logs SET published_post_id = ${post.id}::uuid
      WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid AND published_post_id IS NULL
    `;
  } catch (e) {
    await deleteOwnPost({ postId: post.id, ownerId }).catch(() => {});
    const c = await cleanupPublicCopies(madeKeys, publicUrls, 'log:' + logId);
    if (c.failed.length) e.mediaCleanup = c.failed;
    throw e;
  }
  if (!linked.rowCount) {
    // 没抢到 = 另一次并发发布已经落了链（或日记刚被删）。把我们多出来的这条帖收掉；
    // ⚠️【不删公开副本】：key 是按 logId 定死的，赢家的帖子指向的就是同一批对象，删了会把它的图删没。
    await deleteOwnPost({ postId: post.id, ownerId }).catch(() => {});
    const { rows: again } = await sql`SELECT published_post_id FROM pet_logs WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid LIMIT 1`;
    const winner = again[0] && again[0].published_post_id;
    if (winner) return { ok: true, postId: winner, already: true };
    await cleanupPublicCopies(madeKeys, publicUrls, 'log:' + logId); // 日记没了 → 副本也别留
    const e = new Error('日记不存在'); e.status = 404; throw e;
  }
  return { ok: true, postId: post.id, status: post.status };
}

// 撤回公开时，把当初复制到公开桶里的那份私照真的删掉。
// 为什么要有：只软删帖子＝「页面上看不见了，图还挂在公网上、拿着链接谁都能打开」，
//   而用户按的那个键写着「设为私密」。撤回不删副本 = 承诺没兑现。
// 只删【本条日记复制出来的】副本：key 形如 pets/<petId>/post_image-<logId>-<n>-from-log.<ext>，
//   逐个校验过才删，绝不按 URL 猜着删（帖子里可能混进别处来的图）。
async function removeLogPublicCopies({ postId, ownerId, logId }) {
  const failed = [];
  let removed = 0;
  const mine = [];
  try {
    const { rows } = await sql`SELECT images FROM pet_posts WHERE id = ${postId}::uuid AND owner_id = ${ownerId}::uuid LIMIT 1`;
    const urls = rows.length ? postImages(rows[0]) : [];
    const safeId = String(logId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pat = new RegExp('/post_image-' + safeId + '-\\d+-from-log\\.\\w+$', 'i');
    for (const u of urls) {
      const key = storageKeyFromUrl(u);
      if (!key || !pat.test('/' + key.replace(/^\/+/, ''))) continue; // 不是本条日记的副本 → 不碰
      mine.push({ key, url: u });
    }
  } catch (e) { failed.push({ key: 'query', reason: (e && e.message) || 'query_failed' }); }
  for (const m of mine) {
    try { await storage.del(m.key); removed += 1; }
    catch (e) { failed.push({ key: m.key, reason: (e && e.message) || 'del_failed' }); }
  }
  if (mine.length) {
    try { await sql`DELETE FROM media_assets WHERE blob_url = ANY(${mine.map((m) => m.url)}::text[])`; }
    catch (e) { failed.push({ key: 'media_assets', reason: (e && e.message) || 'db_failed' }); }
  }
  if (failed.length) {
    console.error('[social] 撤回公开时副本没清干净 log=' + logId + ' ' + JSON.stringify(failed).slice(0, 400));
  }
  return { removed, failed };
}

// 反向「设为私密」：删掉已建的公开 post + 删掉公开副本 + 清回链（日记本身留着，只是不再公开）。
// 返回带 photosCleaned：清理没成功要能让调用方知道（隐私相关，不能只写日志）。
export async function unpublishLog({ logId, ownerId }) {
  const { rows } = await sql`SELECT published_post_id FROM pet_logs WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid LIMIT 1`;
  if (!rows.length) { const e = new Error('日记不存在'); e.status = 404; throw e; }
  const pid = rows[0].published_post_id;
  let cleanup = { removed: 0, failed: [] };
  if (pid) {
    await deleteOwnPost({ postId: pid, ownerId });
    // 顺序：先软删帖（界面立刻不显示），再删桶里的副本（慢、可能失败，但不该拖着界面）。
    cleanup = await removeLogPublicCopies({ postId: pid, ownerId, logId });
  }
  await sql`UPDATE pet_logs SET published_post_id = NULL WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid`;
  return { ok: true, photosRemoved: cleanup.removed, photosCleaned: cleanup.failed.length === 0 };
}

// 撤回一条日记的公开（2026-09-19 · social-2）：帖子标成作者删除 + 删掉公开桶里的照片副本 + 清回链。
// 为什么要有：「设为私密」(unpublishLog) 早就会清副本，可另外两条路不清——
//   ① 在「我的记录」里【删除】一条公开过的日记：日记行删了，复制到公开桶的私密照片没人管，拿到过链接的人照样打得开；
//   ② 在广场/详情页【删掉】那条动态：帖子软删了，日记上的回链还指着它，界面一直标「已公开」，也没法重新公开。
//   两条路都改成调它；老版本前端不用改就一起修好（清理全在后端）。
// 和 unpublishLog 的区别：
//   · 日记不存在 / 没公开过 → 安静返回 retracted:false，不抛错（调用方是「删日记」「删帖」，不能因为这一步挡住主动作）；
//   · 帖子若是被管理员下架的，也一并标成作者删除：用户都把这条删了，管理员再点「恢复显示」就等于替用户把删掉的内容重新发出去；
//   · onlyIfPostId：只在回链【仍然指向这条帖】时才动手。重新公开会复用同一批副本 key（按 logId 定死），
//     回链已经换成新帖时再按旧帖去删，会把新帖正在用的图删没。
export async function retractLogPublication({ logId, ownerId, onlyIfPostId = null }) {
  const { rows } = await sql`SELECT published_post_id FROM pet_logs WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid LIMIT 1`;
  const pid = rows[0] && rows[0].published_post_id;
  if (!pid) return { ok: true, retracted: false, photosRemoved: 0, photosCleaned: true };
  if (onlyIfPostId && String(pid).toLowerCase() !== String(onlyIfPostId).toLowerCase()) {
    return { ok: true, retracted: false, photosRemoved: 0, photosCleaned: true };
  }
  await sql`
    UPDATE pet_posts SET removed_by = 'author'
    WHERE id = ${pid}::uuid AND owner_id = ${ownerId}::uuid AND (removed_by IS NULL OR removed_by = 'admin')
  `;
  const cleanup = await removeLogPublicCopies({ postId: pid, ownerId, logId });
  await sql`
    UPDATE pet_logs SET published_post_id = NULL
    WHERE id = ${logId}::uuid AND owner_id = ${ownerId}::uuid AND published_post_id = ${pid}::uuid
  `;
  return { ok: true, retracted: true, photosRemoved: cleanup.removed, photosCleaned: cleanup.failed.length === 0 };
}

// 作者删掉一条动态后，把回链指着它的日记一起撤回（2026-09-19 · social-2 ②）。只处理这个作者自己的日记。
export async function retractLogsLinkedToPost({ postId, ownerId }) {
  const { rows } = await sql`
    SELECT id FROM pet_logs WHERE published_post_id = ${postId}::uuid AND owner_id = ${ownerId}::uuid LIMIT 5
  `;
  let n = 0;
  for (const r of rows) {
    const x = await retractLogPublication({ logId: r.id, ownerId, onlyIfPostId: postId });
    if (x.retracted) n += 1;
  }
  return { retracted: n };
}

// 一次性回填（2026-09-19 · social-2 ④）：修之前，作者在广场删掉「日记公开出去的那条」时只软删了帖，
//   日记回链还指着它、公开桶里的照片副本也还在。这里把这批找出来逐条撤回。
// 幂等：撤回完回链就是 NULL，下次查不到；一次最多 limit 条，冷启动跑一轮，剩下的下次冷启动接着清。
// 安全：每条都走 retractLogPublication（onlyIfPostId 锁住旧帖；只删 key 形如 post_image-<这条日记id>-N-from-log 的副本）。
export async function backfillRetractDeletedLogLinks({ limit = 100 } = {}) {
  const { rows } = await sql`
    SELECT l.id, l.owner_id, l.published_post_id
    FROM pet_logs l JOIN pet_posts p ON p.id = l.published_post_id
    WHERE l.published_post_id IS NOT NULL AND p.removed_by = 'author' AND l.owner_id IS NOT NULL
    LIMIT ${Math.min(Math.max(Number(limit) || 100, 1), 500)}
  `;
  let done = 0;
  for (const r of rows) {
    try {
      const x = await retractLogPublication({ logId: r.id, ownerId: r.owner_id, onlyIfPostId: r.published_post_id });
      if (x.retracted) done += 1;
    } catch (e) {
      console.warn('[social] 回填撤回失败 log=' + r.id + ':', e && e.message);
    }
  }
  if (rows.length) console.log(`[social] 回填：撤回作者已删帖的日记公开 ${done}/${rows.length} 条`);
  return { scanned: rows.length, retracted: done };
}

// ── 赞 / 藏（可切换）。不发放任何奖励，仅记关系。────────────────────────────────────────
export async function toggleLike({ postId, userId, on }) {
  // 只在「加」的时候守：撤赞是收回自己做过的动作，哪怕帖子后来变得看不见了，也得让人撤得掉。
  if (on) await assertPostInteractable({ postId, viewerId: userId });
  if (on) {
    await sql`INSERT INTO post_likes (post_id, user_id) VALUES (${postId}::uuid, ${userId}::uuid) ON CONFLICT DO NOTHING`;
  } else {
    await sql`DELETE FROM post_likes WHERE post_id = ${postId}::uuid AND user_id = ${userId}::uuid`;
  }
  const { rows } = await sql`SELECT count(*)::int AS n, (SELECT like_seed FROM pet_posts WHERE id = ${postId}::uuid) AS seed FROM post_likes WHERE post_id = ${postId}::uuid`;
  return { liked: !!on, likes: (rows[0].n || 0) + (rows[0].seed || 0) };
}

export async function toggleFav({ postId, userId, on }) {
  if (on) await assertPostInteractable({ postId, viewerId: userId }); // 同上：只守「加收藏」
  if (on) {
    await sql`INSERT INTO post_favs (post_id, user_id) VALUES (${postId}::uuid, ${userId}::uuid) ON CONFLICT DO NOTHING`;
  } else {
    await sql`DELETE FROM post_favs WHERE post_id = ${postId}::uuid AND user_id = ${userId}::uuid`;
  }
  const { rows } = await sql`SELECT count(*)::int AS n FROM post_favs WHERE post_id = ${postId}::uuid`;
  return { faved: !!on, favs: rows[0].n || 0 };
}

// ── 举报 ───────────────────────────────────────────────────────────────────────────────
// 违规 11 类：与对外《处置说明》、公约第四条、后台三处一致（SOCIAL_OPS_COPY §A / 附录第四条）。改一处三处同步。
export const REPORT_REASONS = [
  '违法违规/危害国安',
  '色情低俗',
  '暴力血腥/虐待动物',
  '违禁品/非法交易',
  '诈骗/传销/虚假宣传',
  '侵权盗图',
  '广告导流',
  '骚扰辱骂/网暴',
  '涉未成年人不当',
  '危险喂养/错误用药',
  '其它违规',
];

// 举报「一个人」（targetType='pet'，T-ECHO 第一刀）。
// 为什么要有：第一刀开始把「谁关注了我 / 谁给我点了心心」露出来，骚扰的单位就从【内容】变成了【人】——
//   对方可能一条动态都没发，只是反复来关注/点心心。原来的举报只覆盖帖子与评论，这种情况无处可报。
// 复用 post_reports 同一张表、同一个后台队列，不新建表（规格 §5）；这时 post_id 为空、target_type='pet'。
export async function reportPetOwner({ petId, reporterId, reason, detail }) {
  const id = canonicalOfficialPetId(petId);
  if (!id) { const e = new Error('请选择要举报的对象'); e.status = 400; throw e; }
  await assertRateLimit({ scope: 'pet_report', subject: reporterId || ('pet:' + id), limit: 20, windowSeconds: 3600 });
  const { rows: exist } = await sql`SELECT id FROM pets WHERE id = ${id} LIMIT 1`;
  if (!exist.length) { const e = new Error('内容不存在'); e.status = 404; throw e; }
  await sql`
    INSERT INTO post_reports (post_id, target_type, target_pet_id, reporter_id, reason, detail)
    VALUES (NULL, 'pet', ${id}, ${reporterId || null}::uuid,
            ${(reason || '').toString().slice(0, 40)}, ${(detail || '').toString().slice(0, 300)})
  `;
  return { ok: true };
}

export async function reportPost({ postId, reporterId, reason, detail, commentId }) {
  // 限频（2026-08-06 提审前体检）：举报是零成本写入，不限就能被脚本刷爆后台。
  //   登录用户按人限；匿名按被举报的帖子限（举报本就允许匿名，别把真用户挡死）。
  await assertRateLimit({ scope: 'post_report', subject: reporterId || ('post:' + postId), limit: 20, windowSeconds: 3600 });
  const { rows: exist } = await sql`SELECT id FROM pet_posts WHERE id = ${postId}::uuid LIMIT 1`;
  if (!exist.length) { const e = new Error('内容不存在'); e.status = 404; throw e; }
  // 评论举报（2026-08-06）：带 commentId = 举报该帖下的某条评论；校验评论确属这个帖，防乱挂。
  let cid = null;
  if (commentId) {
    const { rows: c } = await sql`SELECT id FROM post_comments WHERE id = ${String(commentId)}::uuid AND post_id = ${postId}::uuid LIMIT 1`;
    if (!c.length) { const e = new Error('内容不存在'); e.status = 404; throw e; }
    cid = c[0].id;
  }
  await sql`
    INSERT INTO post_reports (post_id, comment_id, target_type, reporter_id, reason, detail)
    VALUES (${postId}::uuid, ${cid}::uuid, 'post', ${reporterId || null}::uuid, ${(reason || '').toString().slice(0, 40)}, ${(detail || '').toString().slice(0, 300)})
  `;
  return { ok: true };
}

// view='reports'：被举报待处理的帖（含图/文/举报原因/次数）；view='pending'：图审未过/待审的帖。
export async function adminList({ view = 'reports', limit = 50 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
  if (view === 'pending') {
    // 🔴 2026-08-07 修：以前是「先按时间取最新 50 条，再在内存里挑出待审的」——
    //   帖子一多，最新 50 条里全是正常内容，真正待审的那几条被 LIMIT 截在外面，
    //   后台永远看不到 = 待审队列静默失效。现在把筛选条件下推进 SQL，LIMIT 只截【已经是待审的】。
    // 待审 = ① 文本没过审(text_ok=false，对应 status 'rejected')
    //      ② 或任一配图被判不放行(fail/risky/review，对应 status 'reviewing')。
    //   ——判定口径与 approvedImageSet 一致：'pending' 不算（2026-07-29 起先放后审），别顺手加进来。
    // 第一步：反查被判不放行的图（从 media_assets 出发，集合小；比逐帖展开配图便宜得多）。
    let badUrls = [];
    try {
      const { rows: bad } = await sql`
        SELECT DISTINCT blob_url FROM media_assets
        WHERE blob_url IS NOT NULL AND moderation_status IN ('fail', 'risky', 'review')
        LIMIT 2000
      `;
      badUrls = bad.map((r) => r.blob_url).filter(Boolean);
    } catch (e) {
      // 查不到【绝不能】静默返回空列表——那会让后台显示"没有待审内容"，正好是最危险的假象。
      //   宁可让这一栏报错（前端已有「加载失败，稍后再试」的兜底），把真实原因带回去。
      console.error('[social] adminList pending 反查图审态失败:', e && e.message);
      const err = new Error('审核队列暂时取不到，稍后再试');
      err.status = 500; err.reason = (e && e.message) || 'db_error';
      throw err;
    }
    const params = [lim];
    let cond = 'p.text_ok = false';
    if (badUrls.length) {
      params.push(badUrls);
      // jsonb_typeof 守一下：images 理论上恒为数组，真遇到脏行别让整条队列查询报错。
      cond += ` OR (jsonb_typeof(p.images) = 'array' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(p.images) AS u(url) WHERE u.url = ANY($${params.length}::text[])
      ))`;
    }
    const text = `SELECT ${SELECT_POST_JOIN}
      FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id
      WHERE p.source IN ('user', 'provision') AND p.removed_by IS NULL AND (${cond})
      ORDER BY p.created_at DESC LIMIT $1`;
    const { rows } = await sql.query(text, params);
    // 再按同一套 approvedImageSet 复核一遍状态：badUrls 只看"存在一条不放行的记录"，
    //   同一 URL 后来又有更新的一条 pass（人工复核放行等）时会多带出来 —— 这里复核后剔掉，不会漏，只会更准。
    const approved = await approvedImageSet(rows.flatMap(postImages));
    // 队列状态自己算，不复用 postStatusForOwner：那个函数是给作者看的，会先返回 'private' 把私密帖挡在队列外。
    //   但降级私密帖(private_reason='downgrade')照样挂在主人名片页上给访客看 —— 它的图被判 review 时，
    //   若后台永远看不到这条，就没人能人工放行，那张图卡死在"不显示"上，谁也解不开。
    const queueStatus = (r) => {
      if (!r.text_ok) return 'rejected';
      return postImages(r).every((u) => approved.has(u)) ? null : 'reviewing';
    };
    const items = rows
      .map((r) => ({ view: toPostView(r), status: queueStatus(r) }))
      .filter((x) => x.status)
      .map((x) => Object.assign(x.view, { status: x.status }));
    return { items };
  }
  // reports：按帖聚合未处理举报
  // 🔴 举报分两种（2026-09-19 · social-6）：举报【帖子本身】(comment_id IS NULL) 和举报【帖子下的某条评论】。
  //   以前两种混在一起数，后台只看得到「骚扰辱骂 1 次」和被评论的那条帖——看不到是哪条评论、写了什么，
  //   能点的只有「下架」（下架的是受害人自己的帖）。现在：
  //   · reportCount / reportReasons 保持原义（全部未处理举报），老版本后台页照常显示；
  //   · postReportCount / postReportReasons = 只算举报帖子本身的；
  //   · commentReports = 被举报的评论逐条列出（原文 / 谁写的 / 几次 / 理由），配「删这条评论」。
  const text = `SELECT ${SELECT_POST_JOIN},
      (SELECT count(*)::int FROM post_reports r WHERE r.post_id = p.id AND r.status = 'open') AS report_count,
      (SELECT string_agg(DISTINCT r.reason, '、') FROM post_reports r WHERE r.post_id = p.id AND r.status = 'open') AS reasons,
      (SELECT count(*)::int FROM post_reports r WHERE r.post_id = p.id AND r.status = 'open' AND r.comment_id IS NULL) AS post_report_count,
      (SELECT string_agg(DISTINCT r.reason, '、') FROM post_reports r WHERE r.post_id = p.id AND r.status = 'open' AND r.comment_id IS NULL) AS post_reasons
    FROM pet_posts p JOIN pets pt ON pt.id = p.pet_id
    WHERE EXISTS (SELECT 1 FROM post_reports r WHERE r.post_id = p.id AND r.status = 'open')
    ORDER BY p.created_at DESC LIMIT $1`;
  const { rows } = await sql.query(text, [lim]);
  const commentReportsByPost = {};
  if (rows.length) {
    try {
      const { rows: cr } = await sql`
        SELECT r.post_id, r.comment_id, c.text, c.author_name, c.removed_by,
               count(*)::int AS report_count,
               string_agg(DISTINCT r.reason, '、') AS reasons,
               max(r.created_at) AS latest_at
        FROM post_reports r JOIN post_comments c ON c.id = r.comment_id
        WHERE r.post_id = ANY(${rows.map((r) => r.id)}::uuid[]) AND r.status = 'open' AND r.comment_id IS NOT NULL
        GROUP BY r.post_id, r.comment_id, c.text, c.author_name, c.removed_by
        ORDER BY max(r.created_at) DESC
      `;
      for (const c of cr) {
        const k = String(c.post_id);
        (commentReportsByPost[k] = commentReportsByPost[k] || []).push({
          commentId: c.comment_id,
          text: c.text || '',
          authorName: c.author_name || '一位朋友',
          removed: !!c.removed_by,
          reportCount: c.report_count || 0,
          reportReasons: c.reasons || '',
          timeText: relTime(c.latest_at),
        });
      }
    } catch (e) {
      console.warn('[social] adminList 取被举报评论失败（帖子本身照常列出）:', e && e.message);
    }
  }
  const items = rows.map((r) => {
    const v = toPostView(r);
    v.reportCount = r.report_count || 0;
    v.reportReasons = r.reasons || '';
    v.postReportCount = r.post_report_count || 0;
    v.postReportReasons = r.post_reasons || '';
    v.commentReports = commentReportsByPost[String(r.id)] || [];
    v.removed = !!r.removed_by;
    return v;
  });
  // 「举报一个人」的那批（target_type='pet'，post_id 为空）：上面那条 SQL 是从 pet_posts 出发的，
  //   post_id 为空的行一条都 join 不上 —— 不单独带出来，这类举报进了库也永远没人看得见。
  //   单独一个字段返回（附加字段，不动 items 的形状，后台老页面照常渲染 items）。
  let petReports = [];
  try {
    const { rows: pr } = await sql`
      SELECT r.target_pet_id, pt.name AS pet_name, pt.image_url AS pet_image,
             count(*)::int AS report_count,
             string_agg(DISTINCT r.reason, '、') AS reasons,
             max(r.created_at) AS latest_at
      FROM post_reports r
      LEFT JOIN pets pt ON pt.id = r.target_pet_id
      WHERE r.target_type = 'pet' AND r.status = 'open' AND r.target_pet_id IS NOT NULL
      GROUP BY r.target_pet_id, pt.name, pt.image_url
      ORDER BY max(r.created_at) DESC
      LIMIT ${lim}
    `;
    petReports = pr.map((r) => ({
      petId: r.target_pet_id,
      petName: r.pet_name || '这位朋友',
      petAvatar: resolveStoredMediaUrl(r.pet_image),
      reportCount: r.report_count || 0,
      reportReasons: r.reasons || '',
      latestAt: r.latest_at,
    }));
  } catch (e) {
    console.warn('[social] adminList 取「举报一个人」队列失败:', e && e.message);
  }
  return { items, petReports };
}

// 后台处理：隐藏(下架) / 恢复 / 标举报已处理 / 放行图片 / 删评论 / 「举报一个人」处理完。
// 这几个 op 需要的参数不一样：remove_comment 只要 commentId，resolve_pet 只要 petId，其余要 postId。
export const ADMIN_OPS = ['hide', 'restore', 'dismiss', 'approve_images', 'remove_comment', 'resolve_pet'];
export async function adminAct({ postId, op, commentId, petId, scope }) {
  if (op === 'remove_comment') {
    // 删一条被举报的评论（2026-09-19 · social-6）。只动这条评论，不动它所在的帖子（帖子主人往往就是受害人）。
    //   COALESCE：写评论的人自己已经删掉了的，保留 'author' 不改写，这一步只是把举报关掉。
    const { rows } = await sql`
      UPDATE post_comments SET removed_by = COALESCE(removed_by, 'admin')
      WHERE id = ${commentId}::uuid RETURNING id
    `;
    if (!rows.length) { const e = new Error('这条评论不存在'); e.status = 404; throw e; }
    await sql`UPDATE post_reports SET status = 'resolved' WHERE comment_id = ${commentId}::uuid AND status = 'open'`;
    await forgetCommentNotification(commentId).catch(() => {}); // 帖子主人问候页里那句也一起撤
    return { ok: true, commentRemoved: true };
  }
  if (op === 'resolve_pet') {
    // 「举报 TA」（举报一个人，target_type='pet'）处理完（2026-09-19 · social-8）。
    //   这类举报没有 post_id，原来按 postId 处理的几个 op 一条都碰不到它们，进了库就永远挂着。
    const { rowCount } = await sql`
      UPDATE post_reports SET status = 'resolved'
      WHERE target_type = 'pet' AND target_pet_id = ${petId} AND status = 'open'
    `;
    return { ok: true, resolved: rowCount };
  }
  if (op === 'hide' || op === 'remove') {
    await sql`UPDATE pet_posts SET removed_by = 'admin' WHERE id = ${postId}::uuid`;
    await sql`UPDATE post_reports SET status = 'resolved' WHERE post_id = ${postId}::uuid AND status = 'open'`;
    return { ok: true, removed: true };
  }
  if (op === 'restore') {
    await sql`UPDATE pet_posts SET removed_by = NULL WHERE id = ${postId}::uuid AND removed_by = 'admin'`;
    return { ok: true, removed: false };
  }
  if (op === 'dismiss') { // 举报不成立 → 关闭举报，不下架
    // scope='post'（2026-09-19 · social-6 新版后台会带）：只关【举报帖子本身】的，评论举报留着单独处理——
    //   以前一点「举报不成立」就把这条帖下所有评论举报也一起关了，骚扰评论就此没人再看。
    //   不带 scope = 老版本后台页，保持原来「全部关掉」的行为，别让它点了没反应。
    if (scope === 'post') {
      await sql`UPDATE post_reports SET status = 'resolved' WHERE post_id = ${postId}::uuid AND status = 'open' AND comment_id IS NULL`;
    } else {
      await sql`UPDATE post_reports SET status = 'resolved' WHERE post_id = ${postId}::uuid AND status = 'open'`;
    }
    return { ok: true, removed: false };
  }
  if (op === 'approve_images') {
    // 人工复核放行：把该帖【全部配图】的审核态改成 pass（管理员亲眼看过图后的决定 = 平台人工复核）。
    // 兜住三种否则无解的死局：① 微信判 suggest='review'(需人工复核，正常照片也会命中)；② 误杀 fail/risky；
    //   ③ 回调没配通/触发失败导致永久 pending（fireImageModeration 一次性无重试）。
    // 此前 adminAct 只有 hide/restore/dismiss，全不碰 media_assets → 误杀不可恢复，只能直连数据库手改。
    // 🔴 只放行 review / fail / pending（2026-09-19 · social-7）：'risky' 是微信明确判定违规的，
    //   后台这颗按钮一手滑就会把违规图放出去。risky 要放行得另走一条确认更强的路，这里只报一个数给后台看。
    const { rowCount } = await sql`
      UPDATE media_assets SET moderation_status = 'pass'
      WHERE blob_url IN (SELECT jsonb_array_elements_text(images) FROM pet_posts WHERE id = ${postId}::uuid)
        AND moderation_status IN ('review', 'fail', 'pending')
    `;
    // 还卡在 risky 的图有几张：按每张图【最新那条】审核记录算（与 approvedImageSet 同一口径），
    //   别把「以前判过 risky、后来已经复核通过」的也数进来，吓人又不准。
    const { rows: rk } = await sql`
      SELECT count(*)::int AS n FROM (
        SELECT DISTINCT ON (blob_url) blob_url, moderation_status FROM media_assets
        WHERE blob_url IN (SELECT jsonb_array_elements_text(images) FROM pet_posts WHERE id = ${postId}::uuid)
        ORDER BY blob_url, created_at DESC
      ) t WHERE t.moderation_status = 'risky'
    `;
    return { ok: true, approved: true, updated: rowCount, riskyLeft: (rk[0] && rk[0].n) || 0 };
  }
  const e = new Error('未知操作'); e.status = 400; throw e;
}

// 内容安全到底跑没跑通。未跑通 → 文本检测会静默 skipped 直接放行 = 提审直接挂
// 🔴 2026-08-07 修：此前读的是 wechat-sec.isConfigured()，而那个函数是**硬编码 return true** ——
//   后台的绿灯是焊死的，内容安全一次都没跑起来也照样报"已就绪"（2026-08-04 被驳就是这个形态）。
//   现在读 lastSecCheck() 探针：**只有真的调通过一次才算 ready**；从没跑过(unknown)按未就绪报，
//   宁可让后台亮告警，也不能再出现假绿灯。探针是进程内内存，多实例下各看各的（见 wechat-sec 注释）。
export function moderationReady() {
  try { return lastSecCheck().state === 'ok'; } catch (e) { return false; }
}

// 给后台看的详细版（state=unknown/ok/down + 最近一次时间 + 失败 errcode）。
//   moderationReady 只有 true/false，说不清"是没跑过还是调不通"——后台要显示原因就用这个。
export function moderationProbe() {
  try { return lastSecCheck(); } catch (e) { return { state: 'unknown', at: null, reason: 'probe_error' }; }
}

export default {
  ensureSocial, listFeed, listPetPosts, getCardPhotos, listMyPosts, getPost, createPost, deleteOwnPost, detectLiveTrade,
  publishLogToFeed, unpublishLog, setPostVisibility,
  ownerPostStatuses, retractLogPublication, retractLogsLinkedToPost, backfillRetractDeletedLogLinks, ADMIN_OPS,
  listComments, addComment, deleteOwnComment, getVisiblePostBriefs,
  toggleLike, toggleFav, reportPost, reportPetOwner, adminList, adminAct, REPORT_REASONS, publicMediaBase,
  moderationReady, moderationProbe,
};
