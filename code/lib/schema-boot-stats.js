// lib/schema-boot-stats.js — 本容器启动时建表那一步走的哪条路、用了多久 → /healthz 的 schema 块（2026-11-17）
//   只数内存，不 import 任何东西、不碰 DB（/healthz 绝不碰库）。lib/db.js ensureSchema 写进来。
//   path：fast＝表结构指纹对上、只跑了存量补记；full＝老路子一句一句全跑；null＝本容器还没跑过。
//   reason：match / no_note（库里还没有指纹）/ mismatch（指纹对不上：代码改了或库的样子变了）/ probe_error（读指纹出错）/ backfill_error（快路子补记出错，退回老路子）。
//   marked：老路子全跑成功后，后台把新指纹写进库了没有（true / false / null＝还没轮到）。
const state = { path: null, ms: null, reason: null, marked: null, at: null, err: null };

export function noteSchemaBoot(patch) {
  Object.assign(state, patch || {});
  if (patch && patch.path) state.at = new Date().toISOString();
}

export function schemaBootStats() {
  return { path: state.path, ms: state.ms, reason: state.reason, marked: state.marked, at: state.at, ...(state.err ? { err: state.err } : {}) };
}

export function _resetSchemaBootStats() { Object.assign(state, { path: null, ms: null, reason: null, marked: null, at: null, err: null }); }

export default { noteSchemaBoot, schemaBootStats };
