// lib/feedback.js —— 用户反馈的服务端存储（2026-08-08）。
//
// 为什么有这个文件：在此之前「设置 → 帮助与反馈」只弹一个框让用户自己去加微信号，
//
// 设计：独立小表 user_feedback，懒建（首次调用才建表，不动 lib/init.js / lib/db.js，
//   与其它执行端零冲突——同 lib/owner.js / lib/social.js 的懒建模式）。
// 🔒 私域：只有管理员（lib/admin-auth.js）读得到。用户看不到别人的反馈，也看不到自己的历史
//   （反馈不是社交内容，没有"我的反馈列表"这个需求；真要追问就走用户留下的联系方式）。
// ⚠️ 不送内容安全：这些字只有管理员一个人看得到，不对任何第三方展示 = 不构成公开内容传播。
//   哪天要把反馈做成"公开的许愿墙"，那一刻必须补 checkText，别忘了这条。
import { sql } from './db.js';

// 懒建表缓存的是「正在跑的那个 promise」而不是 ready 布尔 —— 与 lib/owner.js / lib/init.js 同一套写法：
//   布尔写法在 await 期间进来的并发请求会各跑一遍 DDL，且任何一次抛错就永久熔断。
let tableReady = null;
async function ensureFeedbackTable() {
  if (!tableReady) {
    tableReady = (async () => {
      await sql.query(`
        CREATE TABLE IF NOT EXISTS user_feedback (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id) ON DELETE SET NULL,
          kind TEXT DEFAULT 'other',
          text TEXT NOT NULL,
          contact TEXT DEFAULT '',
          phone_os TEXT DEFAULT '',
          from_page TEXT DEFAULT '',
          app_version TEXT DEFAULT '',
          status TEXT DEFAULT 'new',
          created_at TIMESTAMPTZ DEFAULT now()
        )
      `);
      // 收件箱默认只看「还没处理的」，按时间倒序 —— 这条索引就是那个查询。
      // 索引跟着「排序 + 游标」的那一对列走（见下面 parseCursor 那段：翻页按 (created_at, id) 比较）。
      await sql.query('CREATE INDEX IF NOT EXISTS idx_user_feedback_status ON user_feedback(status, created_at DESC, id DESC)');
      await sql.query('CREATE INDEX IF NOT EXISTS idx_user_feedback_time ON user_feedback(created_at DESC, id DESC)');
    })().catch((err) => {
      tableReady = null; // 只有失败才清；成功后这个 promise 一直被复用
      throw err;
    });
  }
  return tableReady;
}

// 反馈类型：前端 chips 送上来的 key。不认识的一律归 other，绝不因为多了个没见过的值就 400
// （用户已经把话打完了，为一个分类标签把整条反馈丢掉是最亏的）。
const KINDS = new Set(['bug', 'idea', 'rough', 'praise', 'other']);
const KIND_LABEL = { bug: '遇到问题', idea: '有个想法', rough: '哪里不顺手', praise: '想说好话', other: '想说的话' };

const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

export const MAX_TEXT = 500;
export const MAX_CONTACT = 40;

export async function createFeedback(data) {
  await ensureFeedbackTable();
  const d = data && typeof data === 'object' ? data : {};
  const text = s(d.text, MAX_TEXT);
  if (!text) {
    const err = new Error('还没写内容');
    err.status = 400;
    throw err;
  }
  const kind = KINDS.has(d.kind) ? d.kind : 'other';
  const phoneOs = d.phoneOs === 'ios' || d.phoneOs === 'android' ? d.phoneOs : '';
  const { rows } = await sql`
    INSERT INTO user_feedback (user_id, kind, text, contact, phone_os, from_page, app_version)
    VALUES (
      ${d.userId || null},
      ${kind},
      ${text},
      ${s(d.contact, MAX_CONTACT)},
      ${phoneOs},
      ${s(d.fromPage, 80)},
      ${s(d.appVersion, 40)}
    )
    RETURNING id
  `;
  return { id: rows[0].id };
}

// 还没处理的条数（管理后台入口上那个小红点用）。
export async function countNewFeedback() {
  await ensureFeedbackTable();
  const { rows } = await sql`SELECT count(*)::int AS n FROM user_feedback WHERE status <> 'done'`;
  return (rows[0] && rows[0].n) || 0;
}

// 收件箱列表。view: 'open'(默认，未处理) | 'done'(已处理) | 'all'
//   before = 后端原样发回来的翻页游标（`时间|id` 复合串），前端别自己拼。
//
// 🔴 游标为什么必须带 id（2026-08-08 单测实锤，scripts/test-feedback.mjs）：
//   只用 `created_at < 上一页最后一条的时间` 时，**同一微秒里落库的几条会被整段跳过**——
//   38 条数据翻第二页只回来 6 条，少的那 2 条就是和游标撞同一个时间戳的。
//   而且它不报错、只是静默漏掉用户说的话，肉眼几乎发现不了。
//   正解＝按 (created_at, id) 这一对排序和比较，元组比较天然唯一，不漏不重。
function parseCursor(before) {
  if (!before) return null;
  const raw = String(before);
  const i = raw.lastIndexOf('|');
  const iso = i > 0 ? raw.slice(0, i) : raw;
  const id = i > 0 ? raw.slice(i + 1) : '';
  const t = new Date(iso);
  if (isNaN(t.getTime())) return null;
  // 老游标（只有时间、没有 id）也得能用：退化成时间比较，别把翻页翻死。
  return { iso: t.toISOString(), id: /^[0-9a-fA-F-]{36}$/.test(id) ? id : '' };
}
const makeCursor = (row) => new Date(row.created_at).toISOString() + '|' + row.id;

export async function listFeedback(opts) {
  await ensureFeedbackTable();
  const o = opts || {};
  const view = o.view === 'done' || o.view === 'all' ? o.view : 'open';
  const limit = 30;
  const cur = parseCursor(o.before);

  // 动态 WHERE 走 sql.query + 手写 $n（同 lib/social.js 的翻页写法）。
  // ⚠️ 别把 view 这种"只出现在比较式左右两边"的值塞进标签模板：Postgres 对裸参数推不出类型，
  //   `$1 = 'all'` 在 pg 驱动下会直接报 could not determine data type。
  const params = [];
  let where = '1=1';
  if (view === 'open') where += " AND f.status <> 'done'";
  else if (view === 'done') where += " AND f.status = 'done'";
  if (cur && cur.id) {
    params.push(cur.iso, cur.id);
    where += ` AND (f.created_at, f.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
  } else if (cur) {
    params.push(cur.iso);
    where += ` AND f.created_at < $${params.length}::timestamptz`;
  }
  params.push(limit + 1);

  const { rows } = await sql.query(`
    SELECT f.id, f.kind, f.text, f.contact, f.phone_os, f.from_page, f.app_version,
           f.status, f.created_at,
           u.display_name AS display_name
      FROM user_feedback f
      LEFT JOIN users u ON u.id = f.user_id
     WHERE ${where}
     ORDER BY f.created_at DESC, f.id DESC
     LIMIT $${params.length}
  `, params);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    items: page.map((r) => ({
      id: r.id,
      kind: r.kind || 'other',
      kindLabel: KIND_LABEL[r.kind] || KIND_LABEL.other,
      text: r.text || '',
      contact: r.contact || '',
      phoneOs: r.phone_os || '',
      fromPage: r.from_page || '',
      appVersion: r.app_version || '',
      status: r.status || 'new',
      createdAt: r.created_at,
      // 名字只给管理员看，用来认出"这是谁说的"；用户没设名字就留空，别编一个。
      nickname: r.display_name || '',
    })),
    nextBefore: hasMore && page.length ? makeCursor(page[page.length - 1]) : null,
    newCount: await countNewFeedback(),
  };
}

// 处理动作。op: 'read'(看过了) | 'done'(处理完了) | 'reopen'(退回未处理)
//   故意没有"删除"：反馈是用户花力气写的，收件箱清爽靠 done 归档就够了，不给一键抹掉的按钮。
const OPS = { read: 'read', done: 'done', reopen: 'new' };
export async function actFeedback(id, op) {
  await ensureFeedbackTable();
  const status = OPS[op];
  if (!status) {
    const err = new Error('不认识的操作');
    err.status = 400;
    throw err;
  }
  const { rows } = await sql`
    UPDATE user_feedback SET status = ${status} WHERE id = ${id}::uuid RETURNING id, status
  `;
  if (!rows.length) {
    const err = new Error('这条反馈不在了');
    err.status = 404;
    throw err;
  }
  return { id: rows[0].id, status: rows[0].status };
}
