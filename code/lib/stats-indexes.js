// lib/stats-indexes.js —— 统计用的四个索引（2026-11-17 · 只读统计接口第一期 · 设计稿 §5 / 缺口 B6）
//
// 为什么要：events 表以前只有 event_name 一个索引，按时间、按人查都是整表扫——
//   /api/admin/funnel 的「注册满 7 天后还回来过」对每个用户各扫一遍 events（11-17 实测这个接口要 6 秒）。
//   新的 /api/admin/insights 按「人 + 时间」「事件名 + 时间」查得更多。
//
// 怎么建（lib/db.js ensureSchema 末尾调 ensureStatsIndexes，后台跑、不挡请求）：
//   · 单独拿一条连接，先 SET lock_timeout = '3s'（3 秒拿不到锁就放弃，不排在别人后面、也不让后面写 events 的请求排在它后面）
//     和 statement_timeout = '30s'（最坏 30 秒掐断；普通建索引被掐断不留半成品），用完 RESET 再还回连接池。
//   · 建失败只打一句日志、不抛：索引只是让统计快一点，没有它查询结果一样对；下次冷启动会再试（IF NOT EXISTS，已有就跳过）。
// 本文件不 import 任何东西：测试直接读这张表，在 pglite 里把每一句真跑一遍。
export const STATS_INDEXES = [
  { name: 'idx_events_created', sql: 'CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at)' },
  { name: 'idx_events_user_created', sql: 'CREATE INDEX IF NOT EXISTS idx_events_user_created ON events(user_id, created_at) WHERE user_id IS NOT NULL' },
  // 老的 idx_events_name(event_name) 是它的前缀，先留着不删（删索引也要拿锁，下一批确认没人用再说）。
  { name: 'idx_events_name_created', sql: 'CREATE INDEX IF NOT EXISTS idx_events_name_created ON events(event_name, created_at)' },
  { name: 'idx_genai_image_log_user', sql: 'CREATE INDEX IF NOT EXISTS idx_genai_image_log_user ON genai_image_log(user_id, created_at)' },
];

export const STATS_INDEX_LOCK_TIMEOUT = '3s';
export const STATS_INDEX_STATEMENT_TIMEOUT = '30s';

export default { STATS_INDEXES, STATS_INDEX_LOCK_TIMEOUT, STATS_INDEX_STATEMENT_TIMEOUT };
