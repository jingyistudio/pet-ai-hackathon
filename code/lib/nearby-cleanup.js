// lib/nearby-cleanup.js — 一次性清掉库里存的「附近」粗略位置（2026-10-11 · 社交减法）
//
// 🔴 不可逆。代码里任何地方都不会自动调它——只有 scripts/once-clear-nearby-locations.mjs 带 --yes 才会真清，
// 清什么：users 的 location_geohash / location_label / location_updated_at 三列置空（5 位 geohash ≈ 5km 网格，本来就不是精确位置）。
//   不删用户、不动 nearby_enabled（以后真要重开附近，没有位置的人本来就不会出现在别人那里，要他自己重新同意定位）。
import { sql } from './db.js';

export async function countNearbyLocations() {
  const { rows } = await sql`
    SELECT count(*)::int AS n,
           count(*) FILTER (WHERE nearby_enabled IS NOT FALSE)::int AS still_on
    FROM users WHERE location_geohash IS NOT NULL
  `;
  return { withLocation: (rows[0] && rows[0].n) || 0, stillOn: (rows[0] && rows[0].still_on) || 0 };
}

export async function clearNearbyLocations() {
  const { rows } = await sql`
    UPDATE users SET location_geohash = NULL, location_label = NULL, location_updated_at = NULL
    WHERE location_geohash IS NOT NULL
    RETURNING id
  `;
  return { cleared: rows.length };
}
