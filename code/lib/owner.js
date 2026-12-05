// lib/owner.js —— 主人（用户级）联系方式的服务端存储（执行端 B · 2026-07-04）。
//
// 为什么要上云端：此前主人信息只存本地 mm_owner —— 换手机/重装即丢；且寄养交接卡带的联系方式
//   是「生成快照那一刻」的旧值，主人改了号码旧卡不会跟新。上云后：① 换设备不丢；
//   ② api/pet/boarding 可用服务端最新联系方式覆盖快照（交接卡永远是最新号码）。
//
// 设计：独立小表 owner_contacts(user_id 主键)，懒建（首次调用建表，不动 lib/init.js / lib/db.js，
//   与其它执行端零冲突——同 lib/social.js 的懒建模式）。字段与前端 mm_owner 一一对应。
// 🔒 私域：只有本人（resolveUser 鉴权）可读写。对外间接暴露的路径有两条（2026-09-13 按现实补全）：
//   ① api/pet/boarding 的交接卡（主人主动分享给寄养人）；
//   ② api/pet/public 的 tagContact —— 2026-09-02 起，拿着已绑定实体牌扫码的人能一键拨打这里的 phone
//      （页面只显示脱敏号，但对方拨出时手机会显示完整号码；主人可在「TA 的牌子」里关掉）。门控在 lib/pet-contact.js。
//   原先只写了 ①，身份牌上线后这句就过时了——改这张表的用途或字段时，两条路径要一起看。
import { sql } from './db.js';

// 懒建表缓存的是「正在跑的那个 promise」，不是一个 ready 布尔 —— 与 lib/init.js 的 ensureReady 同一套写法，
// 两处保持一致，别再各写各的。为什么（2026-08-07 体检 P2-06 余项）：
//   · 老写法 let ready=false 要等 await 结束才置位 —— 这中间进来的并发请求会各跑一遍 DDL；
//     多实例/多并发下就是同一条 CREATE TABLE 被重复执行（IF NOT EXISTS 也仍要过一次数据库往返，
//     并且在 Postgres 上并发建同名表可能撞 duplicate_table 而不是静默跳过）。
//   · 而且任何一步抛错，ready 永远置不上位，之后每个请求都重跑一遍。
// 约束：失败要把缓存清掉让下次能重试，不能把一次数据库抖动变成永久熔断。
let tableReady = null;
async function ensureOwnerTable() {
  if (!tableReady) {
    tableReady = sql.query(`
      CREATE TABLE IF NOT EXISTS owner_contacts (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        phone TEXT DEFAULT '',
        wechat TEXT DEFAULT '',
        backup TEXT DEFAULT '',
        emergency_vet TEXT DEFAULT '',
        can_treat BOOLEAN DEFAULT false,
        updated_at TIMESTAMPTZ DEFAULT now()
      )
    `).catch((err) => {
      tableReady = null; // 只有失败才清；成功后这个 promise 一直被复用
      throw err;
    });
  }
  return tableReady;
}

const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

export async function getOwnerContact(userId) {
  if (!userId) return null;
  await ensureOwnerTable();
  const { rows } = await sql`SELECT phone, wechat, backup, emergency_vet, can_treat FROM owner_contacts WHERE user_id = ${userId}::uuid LIMIT 1`;
  if (!rows.length) return null;
  const r = rows[0];
  return { phone: r.phone || '', wechat: r.wechat || '', backup: r.backup || '', emergencyVet: r.emergency_vet || '', canTreat: !!r.can_treat };
}

// 保存（整份 upsert）：前端「改即存」防抖后送整份，空串=显式清空（联系方式必须能删干净）。
export async function saveOwnerContact(userId, data) {
  if (!userId) return null;
  await ensureOwnerTable();
  const d = data && typeof data === 'object' ? data : {};
  const row = { phone: s(d.phone, 40), wechat: s(d.wechat, 40), backup: s(d.backup, 60), emergencyVet: s(d.emergencyVet, 80), canTreat: !!d.canTreat };
  await sql`
    INSERT INTO owner_contacts (user_id, phone, wechat, backup, emergency_vet, can_treat, updated_at)
    VALUES (${userId}::uuid, ${row.phone}, ${row.wechat}, ${row.backup}, ${row.emergencyVet}, ${row.canTreat}, now())
    ON CONFLICT (user_id) DO UPDATE SET
      phone = EXCLUDED.phone, wechat = EXCLUDED.wechat, backup = EXCLUDED.backup,
      emergency_vet = EXCLUDED.emergency_vet, can_treat = EXCLUDED.can_treat, updated_at = now()
  `;
  return row;
}

export default { getOwnerContact, saveOwnerContact };
