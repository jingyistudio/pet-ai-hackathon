// lib/pet-health-ops.js — 健康记录按条写（2026-09-30 · 家人一起养第二期 2a · CARE_SHARING_PLAN §10.2）
//
// 🔴 为什么：profile.health 以前只能整份 PATCH（顶层浅合并＝整块替换）。
//   同一个人两台手机先后记——后记的那台手上没有先记的那条，整份推上来就把它吞了，不报错；
//   lib/profile-guard.js 只能按「一次少两条就当是旧本机」去猜着补。家人一起记会把这个放大成灾难。
//   → 这里每一下只动一条：一条 UPDATE 语句里用 jsonb 原地改，Postgres 行锁下单语句原子——
//     两个人同时记，第二条会等第一条写完、在新的那份上再改，没有「先读后写」的窗口。
//
//   不用搬数据、不用双写期，读的地方一处不用改（大家还是读 profile.health）。以后真要拆表可以再拆。
//
// 「谁记的」：每条带 by = { uid }。新的一条记下是谁；改一条时保留原来的（记的人不变）。
//
//   理由：共同记录里「谁都能删任何一条」是已知的坑——家人误删一条疫苗记录，主人可能几个月都不知道。
//   → onlyOwn=true 时：新记随便记；改 / 删只认 by.uid＝自己的那条（2a 之前记的没有 by，算主人的）；
//     文字格（过敏、病史、医院…）是一整格不是一条，家人不能改。
//   两道闸：① 先整串读一遍，有一下不行整串都不做（不留「前两下做了、第三下被拒」的半截）；
//          ② 每条 UPDATE 的 WHERE 里再卡一次（读完到写之间别人改了 by 也挤不进来）。
//
// 本仓没有跨语句事务：一次请求里的几下是依次执行的几条独立语句，每一条各自原子。
import { sql } from './db.js';
import { HEALTH_LIST_KINDS, HEALTH_TEXT_FIELDS, HEALTH_MAX_ITEMS, cleanHealthEntry, cleanHealthText } from './pet-profile.js';

export const MAX_OPS = 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;   // 账号编号（users.id）；只认格式不认版本号

function err(message, status, code) { const e = new Error(message); e.status = status || 400; if (code) e.code = code; return e; }

// 前端送来的一串动作 → 洗干净的一串。认不得的动作 / 类别 / 字段直接报错（别静默丢——丢了前端会以为存上了）。
//   { op:'upsert', kind, entry } 新记或改一条 · { op:'remove', id } 删一条（不管在哪一类）· { op:'set', field, value } 改一个文字格
export function cleanOps(raw) {
  if (!Array.isArray(raw) || !raw.length) throw err('没有要改的', 400);
  if (raw.length > MAX_OPS) throw err('一次改得太多了', 400);
  return raw.map((o) => {
    const op = o && o.op;
    if (op === 'upsert') {
      if (HEALTH_LIST_KINDS.indexOf(o.kind) < 0) throw err('认不得这一类记录：' + o.kind, 400);
      const entry = cleanHealthEntry(o.kind, o.entry);
      if (!entry) throw err('这一条是空的或者没有编号', 400);
      return { op, kind: o.kind, entry };
    }
    if (op === 'remove') {
      const id = String((o && o.id) || '').trim();
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw err('要删的那条没有编号', 400);
      return { op, id };
    }
    if (op === 'set') {
      if (!Object.prototype.hasOwnProperty.call(HEALTH_TEXT_FIELDS, o.field)) throw err('认不得这一格：' + o.field, 400);
      return { op, field: o.field, value: cleanHealthText(o.field, o.value) };
    }
    throw err('认不得这个动作', 400);
  });
}

// 新记 / 改一条。改＝原位替换（保留原来的 by）；新＝放在最前面（和前端 unshift 的习惯一致），by＝这次写的人。
//   这一类已经满了（HEALTH_MAX_ITEMS）还要新加 → 不写，报 409（和整份写时 cleanList 截断的上限同一个数）。
async function upsert(petId, kind, entry, by, onlyOwn) {
  const e = JSON.stringify(entry); const b = JSON.stringify(by);
  const uid = by.uid || '';
  const { rows } = await sql`
    UPDATE pets SET profile = jsonb_set(
      COALESCE(profile, '{}'::jsonb), '{health}',
      COALESCE(profile->'health', '{}'::jsonb) || jsonb_build_object(${kind}::text,
        CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(profile->'health'->(${kind}::text), '[]'::jsonb)) x WHERE x->>'id' = ${entry.id})
          THEN (SELECT jsonb_agg(CASE WHEN x->>'id' = ${entry.id} THEN ${e}::jsonb || jsonb_build_object('by', COALESCE(x->'by', ${b}::jsonb)) ELSE x END ORDER BY o)
                  FROM jsonb_array_elements(COALESCE(profile->'health'->(${kind}::text), '[]'::jsonb)) WITH ORDINALITY t(x, o))
          ELSE jsonb_build_array(${e}::jsonb || jsonb_build_object('by', ${b}::jsonb)) || COALESCE(profile->'health'->(${kind}::text), '[]'::jsonb)
        END)),
      updated_at = now()
    WHERE id = ${petId}
      AND (
        EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(profile->'health'->(${kind}::text), '[]'::jsonb)) x WHERE x->>'id' = ${entry.id})
        OR jsonb_array_length(COALESCE(profile->'health'->(${kind}::text), '[]'::jsonb)) < ${HEALTH_MAX_ITEMS}
      )
      AND (${!!onlyOwn}::boolean = false OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(profile->'health'->(${kind}::text), '[]'::jsonb)) x
        WHERE x->>'id' = ${entry.id} AND x->'by'->>'uid' IS DISTINCT FROM ${uid}))
    RETURNING id`;
  if (!rows.length) {
    if (onlyOwn && !(await isMineOrAbsent(petId, entry.id, uid))) throw notYours();
    throw err('这一类记录已经记满了，先删掉几条旧的', 409, 'health_full');
  }
}

// 删一条：在所有类别里找这个编号（前端只记得删了哪个编号，不一定记得在哪一类）。没有这条＝什么都不做。
async function remove(petId, id, onlyOwn, uid) {
  const { rows } = await sql`
    UPDATE pets SET profile = jsonb_set(
      COALESCE(profile, '{}'::jsonb), '{health}',
      COALESCE((SELECT jsonb_object_agg(k, CASE WHEN jsonb_typeof(v) = 'array'
          THEN (SELECT COALESCE(jsonb_agg(x ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(v) WITH ORDINALITY t(x, o) WHERE x->>'id' IS DISTINCT FROM ${id})
          ELSE v END)
        FROM jsonb_each(COALESCE(profile->'health', '{}'::jsonb)) AS h(k, v)), '{}'::jsonb)),
      updated_at = now()
    WHERE id = ${petId} AND profile->'health' IS NOT NULL
      AND (${!!onlyOwn}::boolean = false OR NOT EXISTS (
        SELECT 1 FROM jsonb_each(COALESCE(profile->'health', '{}'::jsonb)) AS h(k, v), jsonb_array_elements(CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE '[]'::jsonb END) x
        WHERE x->>'id' = ${id} AND x->'by'->>'uid' IS DISTINCT FROM ${uid || ''}))
    RETURNING id`;
  if (!rows.length && onlyOwn && !(await isMineOrAbsent(petId, id, uid))) throw notYours();
}

function notYours() { return err('别人记的只能看，改不了', 403, 'not_yours'); }

// 这个编号的那条：不存在，或者是 uid 记的 → true。
async function isMineOrAbsent(petId, id, uid) {
  const { rows } = await sql`
    SELECT x->'by'->>'uid' AS uid
    FROM pets p, jsonb_each(COALESCE(p.profile->'health', '{}'::jsonb)) AS h(k, v),
      jsonb_array_elements(CASE WHEN jsonb_typeof(v) = 'array' THEN v ELSE '[]'::jsonb END) x
    WHERE p.id = ${petId} AND x->>'id' = ${id}`;
  return rows.every((r) => r.uid && r.uid === uid);
}

// 改一个文字格（过敏 / 病史 / 常去的医院 / 电话 / 绝育）
async function setText(petId, field, value) {
  await sql`
    UPDATE pets SET profile = jsonb_set(
      COALESCE(profile, '{}'::jsonb), '{health}',
      COALESCE(profile->'health', '{}'::jsonb) || jsonb_build_object(${field}::text, to_jsonb(${value}::text))),
      updated_at = now()
    WHERE id = ${petId}`;
}

// 依次做完这一串，回最新的 profile.health。actorId＝这次写的人（记进新条目的 by.uid）。
//   ⚠️ 能不能碰这只不在这里判：调用方（api/pet/health.js）先按 lib/pet-access.js 确认；
//      onlyOwn＝家人（只能改删自己记的，见文件头）。
export async function applyHealthOps(petId, ops, actorId, { onlyOwn = false } = {}) {
  const by = UUID_RE.test(String(actorId || '')) ? { uid: String(actorId) } : {};
  if (onlyOwn) {
    if (!by.uid) throw notYours();
    //   「主人会看到」不写「TA 会看到」：TA 只留给宠物（COPY_VOICE_PLAYBOOK）。界面上（2d）同一句话。
    if (ops.some((o) => o.op === 'set')) throw err('这几项只有主人能改。想补充的话，在健康记录里记一条，主人会看到', 403, 'owner_only');
    // 第一道闸：整串先读一遍，有一下碰的是别人记的就整串不做
    for (const o of ops) {
      const id = o.op === 'upsert' ? o.entry.id : o.id;
      if (!(await isMineOrAbsent(petId, id, by.uid))) throw notYours();
    }
  }
  for (const o of ops) {
    if (o.op === 'upsert') await upsert(petId, o.kind, o.entry, by, onlyOwn);
    else if (o.op === 'remove') await remove(petId, o.id, onlyOwn, by.uid);
    else if (o.op === 'set') await setText(petId, o.field, o.value);
  }
  const { rows } = await sql`SELECT profile->'health' AS health FROM pets WHERE id = ${petId}`;
  return (rows[0] && rows[0].health) || {};
}
