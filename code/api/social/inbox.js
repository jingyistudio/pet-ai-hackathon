// api/social/inbox.js — 「最近的问候」（T-ECHO 第一刀）。
//   GET  /api/social/inbox[?before=<游标>]  → 一条合并流 { items, nextCursor }
//   GET  /api/social/inbox?view=unread      → { n, capped }（只回数字，给底栏小圆点用）
//   POST /api/social/inbox { action:'read', kind:'all|like|comment|follow' } → { ok:true }
//
// 🔴 页面叫「最近的问候」，不叫「消息」：社交类目 2026-08-04 才被删过一次，"消息"容易被审核
//   当成私信功能。本接口**只读不回**——没有任何回复能力，也不返回微信昵称/头像，只返回宠物名片。
//
// 🔴 文案在【后端】拼好整句（item.text），前端只渲染不再拼。理由：同一句话会出现在问候页、
//   好友页顶部问候条、以后的推送里，散在三处迟早说成三个样子。改文案只改本文件。
//
// 三条容易漏的地基（详见 lib/social-notify.js 文件头）：
//   ① 未读比较一律 COALESCE 到 NOTIFY_LAUNCH_AT（新列默认 NULL，`ts > NULL` 恒假 → 未读永远 0）。
//   ② 排序用 created_at（只增不改），不用 latest_at —— 列表要稳定，新鲜度交给小圆点。
//   ③ 官方问候条是**读取时合成的**，绝不落库、绝不计未读、绝不给官方宠物造 users 行或关注/点赞。
import { sightingsByIds } from '../../lib/pet-sighting.js';
import { ensureReady } from '../../lib/init.js';
import { optionalAuth, requireAuth } from '../../lib/auth.js';
import { sql } from '../../lib/db.js';
import { ensureSocial, getVisiblePostBriefs, socialSlimOn } from '../../lib/social.js';
import {
  ensureNotifySchema, resolveActorPetCards, cstDay, NOTIFY_LAUNCH_AT,
} from '../../lib/social-notify.js';
import { resolveStoredMediaUrl, getDefaultAvatarUrl } from '../../lib/pet-media.js';
import { isPublicImageApproved } from '../../lib/moderation.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';
import { CHECKIN_KINDS } from '../../lib/pet-checkins.js';

const PAGE = 20;          // 一页最多给前端 20 条（合并后）
const RAW_FETCH = 41;     // 一次从库里抓的原始行：合并 + 过滤会吃掉一些，多抓一点少一次往返
const EMPTY_RETRY = 2;    // 整页都被 gate 挡光时，最多再往前翻几轮，避免给前端一个空页
const UNREAD_CAP = 100;   // 未读只数到 100，前端显示「99+」——不为一个小圆点做全表 count

const PET_FALLBACK = '你的宝贝';
const ACTOR_FALLBACK = '一位朋友';

// ── 游标：(created_at, id) 复合，编码成一个不透明字符串给前端原样带回 ──────────────────
// 只用 created_at 会在同一毫秒的多条上翻不动（问候是批量写进来的，同秒多条很常见）。
// 🔴 时间部分用数据库格式化好的微秒串 cur_ts（2026-09-19 · social-14）：JS Date 只到毫秒，拿它拼游标，
//   和游标行同一毫秒、微秒更小（也就是更早）的那几条会被下一页的 `(created_at,id) < (游标)` 整段排掉。
//   decodeCursor 本来就把时间原样交给 ::timestamptz，不用改。
function encodeCursor(row) {
  if (!row) return null;
  if (row.cur_ts) return `${row.cur_ts}|${row.id}`;
  const at = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  return `${at.toISOString()}|${row.id}`;
}
function decodeCursor(raw) {
  const s = (raw == null ? '' : String(raw)).trim();
  if (!s) return null;
  const at = s.lastIndexOf('|');
  if (at <= 0) return null;
  const ts = s.slice(0, at);
  const id = s.slice(at + 1);
  // id 必须长得像 uuid：直接把用户串扔进 ::uuid 转型，一个脏字符就是 500。
  // 标准 uuid 形状（原来那条 [0-9a-fA-F-]{36} 太松：36 个连字符也能过，进 ::uuid 会把 Postgres 的原始报错甩到用户脸上）
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) || Number.isNaN(new Date(ts).getTime())) return null;
  return { ts, id };
}

// ── 已读水位 ────────────────────────────────────────────────────────────────────────────
// like / comment / follow 各一条水位。
// 🔴 空值必须回落到上线常量：新加的列默认 NULL，而 `ts > NULL` 恒为假 → 未读永远 0，
//   功能上线当天就是哑的，而且不报任何错。这就是规格 §2-2 点名最容易漏的那条。
// ⚠️ 一律先归一成同格式 ISO 字符串再比大小：库里回来的是 Date 对象、常量是字符串，
//   直接 sort() 会按 "Fri Aug 08 2026…" 和 "2026-08-08T…" 做字典序，排出来是乱的。
const LAUNCH_ISO = new Date(NOTIFY_LAUNCH_AT).toISOString();
function iso(v) {
  if (!v) return LAUNCH_ISO;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : LAUNCH_ISO;
}
// 🔴 「有人来过」那一族（visit / tag_scan / boarding_open / gift_open）没有自己的水位列
//   （规格定死只加三列）→ 取三条水位里**最早**的那条当基准：只有三类都读过（也就是用户真的
//   进过一次问候页、前端调 read('all')）才算读过，绝不会因为只点开了某一栏就把它们悄悄清掉。
function marksOf(user) {
  const like = iso(user && user.inbox_read_like_at);
  const comment = iso(user && user.inbox_read_comment_at);
  const follow = iso(user && user.inbox_read_follow_at);
  const others = [like, comment, follow].sort()[0];
  return { like, comment, follow, others };
}
function isNewRow(row, marks) {
  const mark = marks[row.type] || marks.others;
  return new Date(row.created_at).getTime() > new Date(mark).getTime();
}

// ── 文案（对外品牌形象，动词开头 / 温柔口语 / 0 emoji / 不点名浏览者）────────────────────
function quoted(title) { return `「${title}」`; }

// skill_done 的 subject_id：「ok:握手,转圈|fail:击掌」（lib/skill-anim.js noteSkillDone 写的）。
function parseSkillDone(s) {
  const out = { ok: [], fail: [] };
  String(s || '').split('|').forEach((part) => {
    const m = /^(ok|fail):(.*)$/.exec(part);
    if (m) out[m[1]] = m[2].split(',').map((x) => x.trim()).filter(Boolean);
  });
  return out;
}

function composeText(item) {
  const pet = item.petName || PET_FALLBACK;
  const who = (item.actor && item.actor.name) || ACTOR_FALLBACK;
  const n = item.count || 1;
  const title = item.subject && item.subject.title;
  switch (item.type) {
    case 'visit':
      // 只说「有人来过」，绝不点名 —— 点名会让人不敢随便点开别人的名片（规格 §7）。
      if (n <= 1) return item.today ? `今天有人来看过 ${pet} 的名片` : `有人来看过 ${pet} 的名片`;
      return item.today ? `今天有 ${n} 个人来看过 ${pet} 的名片` : `有 ${n} 个人来看过 ${pet} 的名片`;
    case 'sighting':
      // 路人告诉主人在哪里看到 TA（2026-10-19）：不点名；位置 30 天后自动删，删了只剩这一句、点不开
      if (item.sighting) return `有人告诉你：在「${item.sighting.name || item.sighting.address || '地图上的一个位置'}」附近看到了 ${pet}，点开看位置`;
      return `有人告诉过你在哪里看到了 ${pet}（位置已到期清除）`;
    case 'tag_scan':
      return n > 1 ? `有 ${n} 个人扫了 ${pet} 的身份牌` : `有人扫了 ${pet} 的身份牌`;
    case 'boarding_open':
      return '朋友打开了你留的照护卡';
    case 'care_note':
      if (n <= 1) return item.today ? `朋友今天给 ${pet} 记了一笔` : `朋友给 ${pet} 记了一笔`;
      return item.today ? `朋友今天给 ${pet} 记了 ${n} 笔` : `朋友给 ${pet} 记了 ${n} 笔`;
    case 'gift_open':
      return '你送出的名片被打开了';
    case 'family_checkin': {
      // 家人分工打卡（2026-10-07 入场券批 F）：点名用主人给家人起的称呼（家里人之间本来就认识），主人＝「主人」。
      const k = CHECKIN_KINDS[item.checkinKind];
      const w = item.checkinWho || '家里人';
      return k ? k.line(w, pet) : `${w}照顾了 ${pet}`;
    }
    case 'family_post':
      // 家人在 TA 的页上发了一条「家人」档的日常（2026-10-07 入场券批 E）：同样点名用主人起的称呼。
      return `${item.checkinWho || '家里人'}发了一条 ${pet} 的日常`;
    case 'family_record':
      // 家人新记了一笔健康记录（排 bug 5-9 · 2026-10-13 · api/pet/health.js）：「妈妈给 豆丁丁 记了一笔：体重」
      return `${item.checkinWho || '家里人'}给 ${pet} 记了一笔${item.recordWord ? '：' + item.recordWord : ''}`;
    case 'skill_done': {
      // 「把本领做成动作」那一单做完了（2026-10-11 · E7 E③④）：学会了哪几样 + 哪样这次没做好（次数退回了，可以再试）。
      const { ok, fail } = parseSkillDone(item.skillDone);
      // 一行两行读完：学会了就只说学会了什么（点这条就回首页看 TA 做）；没学会的说清次数退回了。
      const learned = ok.length ? `${pet} 学会了${ok.join('、')}，点开看 TA 做` : '';
      const missed = fail.length ? `${fail.join('、')}这次没学会，次数退回了` : '';
      return [learned, missed].filter(Boolean).join('；') || `${pet} 的本领动作做好了`;
    }
    case 'follow':
      // 没做名片的关注者不单独成条，合并成一句（也防匿名号一人刷满一屏曝光位）。
      if (item.noCard) return `还有 ${n} 位朋友关注了 ${pet}，他们还没做名片`;
      return `${who} 关注了 ${pet}`;
    case 'like':
      if (n > 1) {
        return title ? `${who} 和另外 ${n - 1} 位给${quoted(title)}点了心心`
          : `${who} 和另外 ${n - 1} 位给 ${pet} 的动态点了心心`;
      }
      return title ? `${who} 给${quoted(title)}点了心心` : `${who} 给 ${pet} 的动态点了心心`;
    case 'comment':
      if (item.commentText) return `${who} 说：${item.commentText}`;
      return title ? `${who} 给${quoted(title)}留了言` : `${who} 给 ${pet} 的动态留了言`;
    case 'official_welcome':
      return `${who} 来看过你啦`;
    default:
      return `${pet} 收到了一份问候`;
  }
}

// ── 一条原始行 → 一个条目 ────────────────────────────────────────────────────────────────
function groupKey(row) {
  // 心心按【同一条动态】合并成一条（头像叠放 + 「和另外 N 位」）。
  //   ⚠️ 合并只发生在同一页内：跨页被切开时，两页各显示一条同题的心心 —— 真实心心量级下几乎不会
  //   发生，换来的是游标绝对准确（不会漏条、不会死循环），这个取舍是有意的。
  if (row.type === 'like') return 'like|' + (String(row.subject_id || '').toLowerCase() || row.id);
  // 没做名片的关注者：全部并成一条，不占一屏。
  if (row.type === 'follow' && !row.actorCard) return 'follow-nocard|' + (row.target_pet_id || '');
  return 'one|' + row.id;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureReady();
    await ensureSocial();      // pet_posts / post_likes 等懒建表 + 内部串一次 ensureNotifySchema
    await ensureNotifySchema();

    if (req.method === 'GET') {
      const view = ((req.query && req.query.view) || '').toString();
      // 未读数挂在底栏上、4 个页面每次 onShow 都可能问一次 —— 没登录时安安静静回 0，
      //   别抛 401 让底栏弹一个红字出来。列表本身是私人内容，仍然必须登录。
      if (view === 'unread') {
        const guest = await optionalAuth(req);
        if (!guest || !guest.userId) return json(res, 200, { n: 0, capped: false }, req);
        const user = await loadUserMarks(guest.userId);
        return json(res, 200, await unreadCount(guest.userId, user), req);
      }
      const auth = await requireAuth(req);
      const uid = auth.userId; // 🔴 只用 userId：Bearer JWT 那条路没有 openid（lib/auth.js:44-46）
      const user = await loadUserMarks(uid);
      const before = (req.query && req.query.before) || '';
      const data = await listInbox({ uid, user, before });
      return json(res, 200, data, req);
    }

    if (req.method === 'POST') {
      const auth = await requireAuth(req);
      const uid = auth.userId;
      const body = await readJson(req);
      const action = (body && body.action) || 'read';
      if (action !== 'read') return json(res, 400, { error: '这个操作暂时用不了' }, req);
      const kind = ['all', 'like', 'comment', 'follow'].includes(body && body.kind) ? body.kind : 'all';
      await markRead(uid, kind);
      return json(res, 200, { ok: true }, req);
    }

    return json(res, 405, { error: 'Method not allowed' }, req);
  } catch (e) {
    return error(res, e, req); // 🔴 要传 req：不传就回落 CORS 白名单首项
  }
}

// ── 已读水位读写 ────────────────────────────────────────────────────────────────────────
async function loadUserMarks(uid) {
  const { rows } = await sql`
    SELECT created_at, inbox_read_like_at, inbox_read_comment_at, inbox_read_follow_at
    FROM users WHERE id = ${uid}::uuid LIMIT 1
  `;
  return rows[0] || {};
}

async function markRead(uid, kind) {
  const hitLike = kind === 'all' || kind === 'like';
  const hitComment = kind === 'all' || kind === 'comment';
  const hitFollow = kind === 'all' || kind === 'follow';
  await sql`
    UPDATE users SET
      inbox_read_like_at    = CASE WHEN ${hitLike}::boolean    THEN now() ELSE inbox_read_like_at    END,
      inbox_read_comment_at = CASE WHEN ${hitComment}::boolean THEN now() ELSE inbox_read_comment_at END,
      inbox_read_follow_at  = CASE WHEN ${hitFollow}::boolean  THEN now() ELSE inbox_read_follow_at  END
    WHERE id = ${uid}::uuid
  `;
}

// ── 未读数 ──────────────────────────────────────────────────────────────────────────────
// 只用来点亮底栏那颗淡紫小圆点，所以：EXISTS 语义 + LIMIT 100 截断，capped=true 时前端显示「99+」。
// 顺手排掉「指向一条已经不在了的动态」的心心/留言：帖被作者删了或被后台下架，那条通知点进去是空的，
//   圆点会一直亮着解不掉。这里只做便宜的一层（帖还在、没被删/下架），完整 gate 在列表里做。
// ⚠️ 用 `p.id::text = n.subject_id` 而不是 `n.subject_id::uuid`：subject_id 是 TEXT，
//   万一混进一个非 uuid 的脏值，反向转型会让整条查询报错 = 未读数直接 500。
async function unreadCount(uid, user) {
  const m = marksOf(user);
  const { rows } = await sql`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM social_notifications n
      WHERE n.target_owner_id = ${uid}::uuid
        AND (
          (n.type = 'like'    AND n.created_at > ${m.like}::timestamptz)
          OR (n.type = 'comment' AND n.created_at > ${m.comment}::timestamptz)
          OR (n.type = 'follow'  AND n.created_at > ${m.follow}::timestamptz)
          OR (n.type NOT IN ('like', 'comment', 'follow') AND n.created_at > ${m.others}::timestamptz)
        )
        AND (
          n.type NOT IN ('like', 'comment')
          OR EXISTS (
            SELECT 1 FROM pet_posts p
            WHERE p.id::text = lower(n.subject_id) AND p.removed_by IS NULL
          )
        )
        -- 带评论 id 的留言问候：那条评论已经被删了就不再点圆点（正常删评论时问候会一起撤，这里兜底）
        AND (
          n.comment_id IS NULL
          OR EXISTS (SELECT 1 FROM post_comments c WHERE c.id = n.comment_id AND c.removed_by IS NULL)
        )
      LIMIT ${UNREAD_CAP}
    ) t
  `;
  const n = (rows[0] && rows[0].n) || 0;
  return { n, capped: n >= UNREAD_CAP };
}

// ── 列表 ────────────────────────────────────────────────────────────────────────────────
async function fetchRaw(uid, cursor, limit) {
  const params = [uid, cursor ? cursor.ts : null, cursor ? cursor.id : null, limit];
  const text = `
    SELECT n.id, n.target_pet_id, n.type, n.actor_user_id, n.actor_pet_id, n.subject_id,
           n.agg_count, n.latest_at, n.created_at, n.comment_id,
           to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cur_ts,
           tp.name AS target_pet_name
    FROM social_notifications n
    LEFT JOIN pets tp ON tp.id = n.target_pet_id
    WHERE n.target_owner_id = $1::uuid
      AND ($2::timestamptz IS NULL OR (n.created_at, n.id) < ($2::timestamptz, $3::uuid))
    ORDER BY n.created_at DESC, n.id DESC
    LIMIT $4`;
  const { rows } = await sql.query(text, params);
  return rows;
}

async function listInbox({ uid, user, before }) {
  let cursor = decodeCursor(before);
  let items = [];
  let nextCursor = null;

  // 整页都被 gate 挡光（帖子全被删/下架）时会返回空 items —— 那样前端要么以为到底了、要么显示空白页。
  //   往前多翻几轮兜住这种情况，翻不到就老实收尾。
  for (let round = 0; round <= EMPTY_RETRY; round += 1) {
    const rows = await fetchRaw(uid, cursor, RAW_FETCH);
    if (!rows.length) { nextCursor = null; break; }
    const page = await buildPage({ uid, user, rows });
    items = items.concat(page.items);
    nextCursor = page.nextCursor;
    if (items.length || !nextCursor) break;
    cursor = decodeCursor(nextCursor);
    if (!cursor) break;
  }

  // 官方问候条（读取时合成，不落库、不计未读）：注册 7 天内、且一条真实问候都还没收到过的新朋友，
  //   给一句明示身份的招呼，让空空的问候页不至于冷。🚫 绝不给官方宠物造 users 行、
  //   绝不写 pet_follows / post_likes（那会在别人的名片上凭空 +1，等于把假社会证明印在传播物上）。
  if (!before && !items.length) {
    const welcome = await officialWelcome(uid, user);
    if (welcome) items.push(welcome);
  }

  return { items, nextCursor };
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// subject_id 存的是 postId 的字符串形态，而 Postgres 回来的 uuid 恒为小写 ——
//   客户端传过大写 id 的话，两边拼 key 就永远对不上（条目会静默变成"这条动态没了"）。统一小写。
const sid = (r) => String((r && r.subject_id) || '').toLowerCase();

async function buildPage({ uid, user, rows }) {
  const marks = marksOf(user);
  // ① 先把三类外部资料一次性查回来（逐条查会把一次翻页变成几十次往返）。
  const actorIds = rows.map((r) => r.actor_user_id).filter(Boolean);
  const actorCards = await resolveActorPetCards(actorIds);
  const checkinWho = await loadCheckinWho(rows);
  const sightings = await sightingsByIds(rows.filter((r) => r.type === 'sighting').map((r) => sid(r)), uid).catch(() => ({}));
  for (const r of rows) {
    r.actorCard = r.actor_user_id ? actorCards[String(r.actor_user_id)] : null;
    r.__isNew = isNewRow(r, marks);
  }

  // subject_id 是 TEXT 列：先滤掉长得不像 uuid 的，别把脏值送进 ::uuid[] 把整批查询炸掉。
  const postIds = rows
    .filter((r) => (r.type === 'like' || r.type === 'comment') && UUID_RE.test(sid(r)))
    .map((r) => sid(r));
  // 可见性 / 审核 gate 全部复用 lib/social.js 那一套（isPostVisible + 图审），绝不另写判定。
  const briefs = await getVisiblePostBriefs(postIds, { viewerId: uid });
  const commentTexts = await loadCommentTexts(rows);
  const followBack = await loadFollowingSet(uid, rows);

  // ② 逐行合并成条目。只往前吃到 PAGE 条为止，游标停在【真正消费掉的最后一行】上，
  //    保证下一页从这里接着走，既不漏也不重（被 gate 挡掉的行也算消费过，否则会原地打转）。
  const items = [];
  const byKey = new Map();
  let lastConsumed = null;
  let overflow = false;

  for (const r of rows) {
    // 心心/留言指向的动态已经不在了（作者删了 / 被后台下架 / 图没过审）→ 整条不展示。
    //   🔒 也不提示「内容已被处理」：那等于替举报者暴露处置结果。
    if ((r.type === 'like' || r.type === 'comment') && !briefs[sid(r)]) {
      lastConsumed = r;
      continue;
    }
    // 带评论 id 的留言：那条评论已经被删了（写的人自己删 / 后台删）→ 这条也不展示（2026-09-19 · social-12）。
    //   只在正文确实查成功时才据此判断：查询失败时 commentTexts.ok=false，条目照常显示、回落成「留了言」。
    if (r.type === 'comment' && r.comment_id && commentTexts.ok && !Object.prototype.hasOwnProperty.call(commentTexts.byId, String(r.comment_id))) {
      lastConsumed = r;
      continue;
    }
    const key = groupKey(r);
    const existing = byKey.get(key);
    if (existing) {
      mergeRow(existing, r);
      lastConsumed = r;
      continue;
    }
    if (items.length >= PAGE) { overflow = true; break; }
    const item = newItem(r, { briefs, commentTexts, followBack, checkinWho });
    if (r.type === 'sighting') item.sighting = sightings[sid(r)] || null; // 只有收件人自己的；前端点开 wx.openLocation
    byKey.set(key, item);
    items.push(item);
    lastConsumed = r;
  }

  for (const it of items) it.text = composeText(it);
  for (const it of items) finalizeItem(it);

  const hasMore = overflow || rows.length >= RAW_FETCH;
  return { items, nextCursor: hasMore ? encodeCursor(lastConsumed) : null };
}

// 家里人之间的那几行：做的人是谁（对收件人来说）。主人＝「主人」，家人＝pet_members.label。
//   打卡 / 家人发日常：查不到也叫「家里人」；心心 / 留言：只有做的人真是这只的主人或家人才改称呼，路人照旧用 TA 宠物的名字。
const HOUSEHOLD_TYPES = ['family_checkin', 'family_post', 'family_record', 'like', 'comment'];
async function loadCheckinWho(rows) {
  const ck = rows.filter((r) => HOUSEHOLD_TYPES.includes(r.type) && r.actor_user_id && r.target_pet_id);
  if (!ck.length) return {};
  const petIds = [...new Set(ck.map((r) => String(r.target_pet_id)))];
  const out = {};
  try {
    const [{ rows: owners }, { rows: mems }] = await Promise.all([
      sql`SELECT id, owner_id FROM pets WHERE id = ANY(${petIds}::text[])`,
      // 只认现在还在这家的（排 bug 1-5 · 2026-10-13）：以前不看 status，被移出 / 自己退出的人在问候页还顶着旧称呼（「妈妈」），
      //   路人点的心心也会被叫成那个称呼。移出以后他做过的事照旧在，称呼退回默认（打卡 / 家人日常叫「家里人」，心心 / 留言用 TA 宠物名）。
      sql`SELECT pet_id, user_id, label FROM pet_members WHERE pet_id = ANY(${petIds}::text[]) AND status = 'active'`,
    ]);
    const ownerOf = {}; for (const p of owners) ownerOf[p.id] = String(p.owner_id);
    const labelOf = {}; for (const m of mems) labelOf[m.pet_id + '|' + String(m.user_id)] = m.label;
    for (const r of ck) {
      const a = String(r.actor_user_id);
      const who = ownerOf[r.target_pet_id] === a ? '主人' : (labelOf[r.target_pet_id + '|' + a] || '');
      if (who) out[r.id] = who;
      else if (r.type === 'family_checkin' || r.type === 'family_post' || r.type === 'family_record') out[r.id] = '家里人';
    }
  } catch (e) { /* 查不到就都叫「家里人」 */ }
  return out;
}

function newItem(r, { briefs, commentTexts, followBack, checkinWho = {} }) {
  const brief = briefs[sid(r)] || null;
  const card = r.actorCard || null;
  const noCard = (r.type === 'follow' || r.type === 'like' || r.type === 'comment') && !card;
  const item = {
    id: r.id,
    type: r.type,
    petId: r.target_pet_id || null,
    petName: r.target_pet_name || '',
    actor: card
      ? {
        petId: card.petId, name: card.name, avatar: card.avatar, persona: card.persona,
        // 🔴 userId 必须给：「不让 TA 再关注我」拉黑的是【人】不是宠物，
        //   POST /api/pet/follow {action:'block', targetUserId} 要的就是这个 id。
        //   不给 = 问候页长按菜单里那一项永远不出现 = 第一刀「先披露、后救济」的救济那半边是断的。
        //   不点名的那几类（visit/tag_scan/…）本来就没有 actor，不受影响。
        userId: r.actor_user_id ? String(r.actor_user_id) : null,
        isFollowing: followBack.has(card.petId), placeholder: false,
      }
      : (noCard ? { petId: null, name: ACTOR_FALLBACK, avatar: getDefaultAvatarUrl(), persona: '', isFollowing: false, placeholder: true } : null),
    actors: card ? [{ petId: card.petId, name: card.name, avatar: card.avatar }] : [],
    count: Math.max(1, Number(r.agg_count) || 1),
    subject: brief ? { postId: brief.postId, image: brief.image, title: brief.title } : null,
    isNew: !!r.__isNew,
    // 排序用 created_at（只增不改，列表稳定），显示用 latest_at（最近一次发生）——
    //   同一天的合并条上，「刚刚有人来看过」比「14 小时前」贴近事实。
    at: (r.latest_at || r.created_at),
    official: false,
    canFollowBack: !!(card && !followBack.has(card.petId)) && !socialSlimOn(), // 社交减法开着：不摆「也关注 TA」
    // 内部用，finalizeItem 前会清掉
    noCard: r.type === 'follow' && !card,
    today: cstDay(r.created_at) === cstDay(),
    checkinWho: (r.type === 'family_checkin' || r.type === 'family_post' || r.type === 'family_record') ? (checkinWho[r.id] || '') : '',
    recordWord: r.type === 'family_record' ? String(r.subject_id || '').slice(0, 8) : '',
    checkinKind: r.type === 'family_checkin' ? sid(r) : '',
    skillDone: r.type === 'skill_done' ? String(r.subject_id || '') : '',
    commentText: r.type === 'comment'
      ? ((r.comment_id ? commentTexts.byId[String(r.comment_id)] : commentTexts.byPair[sid(r) + '|' + String(r.actor_user_id)]) || '')
      : '',
  };
  // 家里人点的心心 / 留的言：用家里的称呼（「妈妈 说：今天好乖」），不用 TA 宠物的名字 / 「一位朋友」。
  if ((r.type === 'like' || r.type === 'comment') && checkinWho[r.id]) {
    item.actor = Object.assign({}, item.actor || {}, { name: checkinWho[r.id], placeholder: false });
    if (item.actors[0]) item.actors[0] = Object.assign({}, item.actors[0], { name: checkinWho[r.id] });
  }
  // 心心 / 关注这类「一行一个人」的合并条：count 从 1 开始按人累加，
  //   而不是沿用 agg_count（那是同一个人重复动作的次数，拿它当人数会把 1 个人吹成 5 个人）。
  if (r.type === 'like' || (r.type === 'follow' && !card)) item.count = 1;
  return item;
}

function mergeRow(item, r) {
  if (item.type === 'like' || item.noCard) {
    item.count += 1;                       // 按【人】加，不是按次数
  } else {
    item.count = Math.max(item.count, Number(r.agg_count) || 1);
  }
  const card = r.actorCard;
  if (card && item.actors.length < 3 && !item.actors.some((a) => a.petId === card.petId)) {
    item.actors.push({ petId: card.petId, name: card.name, avatar: card.avatar });
  }
  // 合并进来的任意一条是新的，整条就算新的（否则用户进来看到一片一样的灰列表，圆点白亮）。
  if (r.__isNew) item.isNew = true;
}

function finalizeItem(it) {
  delete it.noCard;
  delete it.today;
  delete it.commentText;
  delete it.checkinWho;
  delete it.checkinKind;
  delete it.skillDone;
  if (it.subject) delete it.subject.title; // title 只用于拼 text，不外发（前端不再自己拼文案）
  if (it.at instanceof Date) it.at = it.at.toISOString();
  else if (it.at) it.at = new Date(it.at).toISOString();
}

// 留言正文反查 —— 不在通知行里存正文：评论被删/被下架时，正文要跟着一起消失，存快照就做不到了。
//   · 新行（带 comment_id，2026-09-19 · social-12 起）：按评论 id 取那一句，同一个人留几句就是几条、各显示各的；
//   · 老行（没有 comment_id）：照旧按 (动态, 说话的人) 取最新一条。
// 返回 { ok, byId, byPair }：ok=false 表示查询失败，调用方不能据此判断「评论已删」。
async function loadCommentTexts(rows) {
  const out = { ok: true, byId: {}, byPair: {} };
  const withId = rows.filter((r) => r.type === 'comment' && r.comment_id);
  const pairs = rows.filter((r) => r.type === 'comment' && !r.comment_id && UUID_RE.test(sid(r)) && r.actor_user_id);
  if (!withId.length && !pairs.length) return out;
  try {
    if (withId.length) {
      const ids = Array.from(new Set(withId.map((r) => String(r.comment_id))));
      const { rows: cs } = await sql`
        SELECT id, text FROM post_comments
        WHERE removed_by IS NULL AND id = ANY(${ids}::uuid[])
      `;
      for (const c of cs) out.byId[String(c.id)] = (c.text || '').toString().slice(0, 40);
    }
    if (pairs.length) {
      const postIds = Array.from(new Set(pairs.map((r) => sid(r))));
      const userIds = Array.from(new Set(pairs.map((r) => String(r.actor_user_id))));
      // NOT EXISTS（2026-09-19 · social-12 复核补）：老行只认「没有自己那条新行」的评论。
      //   不排的话，修之前留过言的朋友修之后再回一句，新行显示这句、老行按「最新一条」也显示这句——
      //   问候页里同一句话出现两次，而且以后每回一句，老行都会跟着变成最新那句。
      const { rows: cs } = await sql`
        SELECT DISTINCT ON (c.post_id, c.user_id) c.post_id, c.user_id, c.text
        FROM post_comments c
        WHERE c.removed_by IS NULL
          AND c.post_id = ANY(${postIds}::uuid[])
          AND c.user_id = ANY(${userIds}::uuid[])
          AND NOT EXISTS (SELECT 1 FROM social_notifications sn WHERE sn.comment_id = c.id)
        ORDER BY c.post_id, c.user_id, c.created_at DESC
      `;
      for (const c of cs) {
        out.byPair[String(c.post_id) + '|' + String(c.user_id)] = (c.text || '').toString().slice(0, 40);
      }
    }
    return out;
  } catch (e) {
    console.warn('[inbox] 取留言正文失败，条目回落成「留了言」:', e && e.message);
    return { ok: false, byId: {}, byPair: {} };
  }
}

// 我已经关注了哪几只（决定条目上要不要显示「也关注 TA」）。
async function loadFollowingSet(uid, rows) {
  const petIds = rows.map((r) => r.actorCard && r.actorCard.petId).filter(Boolean);
  const uniq = Array.from(new Set(petIds));
  const set = new Set();
  if (!uniq.length) return set;
  try {
    const { rows: fs } = await sql`
      SELECT pet_id FROM pet_follows
      WHERE follower_id = ${uid}::uuid AND pet_id = ANY(${uniq}::text[])
    `;
    for (const f of fs) set.add(f.pet_id);
  } catch (e) { /* 查不到就当没关注：最多多显示一个按钮，点了也是幂等的 */ }
  return set;
}

// 官方问候条：读取时合成，从不落库。official=true 让前端在条目上打「官方伙伴」小标 ——
//   明示身份，不装成一个真的在关注你的人（规格 §2-3：官方可以「出现」，不可以伪装成人际关注）。
async function officialWelcome(uid, user) {
  try {
    const created = user && user.created_at ? new Date(user.created_at).getTime() : 0;
    if (!created) return null;
    if (Date.now() - created > 7 * 24 * 3600 * 1000) return null;
    // 真实条目一条都没有才补 —— 有真人问候时就该让真人排在那里，不跟官方抢位置。
    const { rows: any } = await sql`
      SELECT 1 FROM social_notifications WHERE target_owner_id = ${uid}::uuid LIMIT 1
    `;
    if (any.length) return null;

    const { rows: pets } = await sql`SELECT id, name, image_url, persona_type, persona_name FROM pets WHERE id = 'off-mimi' LIMIT 1`;
    const mimi = pets[0] || {};
    let ok = true;
    try { ok = await isPublicImageApproved(mimi.id, mimi.image_url); } catch (e) { ok = false; }
    const { rows: mine } = await sql`
      SELECT id, name FROM pets WHERE owner_id = ${uid}::uuid ORDER BY created_at ASC LIMIT 1
    `;
    const item = {
      id: 'official-welcome',
      type: 'official_welcome',
      petId: (mine[0] && mine[0].id) || null,
      petName: (mine[0] && mine[0].name) || '',
      actor: {
        petId: mimi.id || 'off-mimi',
        name: mimi.name || '咪咪',
        avatar: ok ? (resolveStoredMediaUrl(mimi.image_url) || getDefaultAvatarUrl()) : getDefaultAvatarUrl(),
        persona: [mimi.persona_type, mimi.persona_name].filter(Boolean).join(' · '),
        isFollowing: false,
        placeholder: false,
      },
      actors: [{ petId: mimi.id || 'off-mimi', name: mimi.name || '咪咪', avatar: ok ? (resolveStoredMediaUrl(mimi.image_url) || getDefaultAvatarUrl()) : getDefaultAvatarUrl() }],
      count: 1,
      subject: null,
      isNew: false,       // 🔴 官方条不点亮圆点：圆点只为真人真事亮，否则它会贬值成"系统自己给的"
      at: new Date(user.created_at).toISOString(),
      official: true,
      canFollowBack: false,
    };
    item.text = composeText(item);
    return item;
  } catch (e) {
    console.warn('[inbox] 官方问候条合成失败（不影响列表）:', e && e.message);
    return null;
  }
}
