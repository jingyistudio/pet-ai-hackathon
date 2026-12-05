// lib/rollback-family-posts.js — 万一入场券批（v117）要退回 v116 之前，先跑这个（2026-10-11 · 部署单「怎么退」）
//
// 🔴 为什么：v116 不认识「家人」这一档——它的判定只把 visibility='private' 当私密（老 isPostVisible），
//    广场列表是 `visibility IS DISTINCT FROM 'private'`。体验版里家人 / 主人发过的「家人」帖，退回去会变成公开帖，
//    摆到广场和路人看的名片上。所以退回之前，先把这些帖改成「只有发的人自己看得到」（private + private_reason='user'）。
// 代码里任何地方都不会自动调它——只有 scripts/once-hide-family-posts.mjs 带 --yes 才会改，而且只在真要退回时跑。
// 不删帖、不动别的档；重新上 v117 之后，这些帖会停在「仅自己」，要恢复得主人一条条改回「家人」（所以只在真退回时跑）。
import { sql } from './db.js';

export async function countFamilyPosts() {
  const { rows } = await sql`
    SELECT count(*)::int AS n FROM pet_posts WHERE visibility = 'family' AND removed_by IS NULL
  `;
  return { family: (rows[0] && rows[0].n) || 0 };
}

export async function hideFamilyPosts() {
  const { rows } = await sql`
    UPDATE pet_posts SET visibility = 'private', private_reason = 'user'
    WHERE visibility = 'family' AND removed_by IS NULL
    RETURNING id
  `;
  return { hidden: rows.length };
}
