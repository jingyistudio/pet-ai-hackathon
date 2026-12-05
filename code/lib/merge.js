import { sql } from './db.js';

/** Move all user-owned data from fromUserId to toUserId (anonymous → email login). */
export async function mergeUsers(fromUserId, toUserId) {
  if (!fromUserId || !toUserId || fromUserId === toUserId) {
    return { merged: false };
  }

  await sql`UPDATE pets SET owner_id = ${toUserId}::uuid, updated_at = now() WHERE owner_id = ${fromUserId}::uuid`;
  await sql`UPDATE media_assets SET owner_id = ${toUserId}::uuid WHERE owner_id = ${fromUserId}::uuid`;
  await sql`UPDATE nfc_tokens SET owner_id = ${toUserId}::uuid WHERE owner_id = ${fromUserId}::uuid`;
  await sql`UPDATE leads SET user_id = ${toUserId}::uuid WHERE user_id = ${fromUserId}::uuid`;
  await sql`UPDATE events SET user_id = ${toUserId}::uuid WHERE user_id = ${fromUserId}::uuid`;
  await sql`UPDATE orders SET user_id = ${toUserId}::uuid WHERE user_id = ${fromUserId}::uuid`;

  const { rows: collections } = await sql`
    SELECT pet_id, source FROM card_collections WHERE viewer_id = ${fromUserId}::uuid
  `;
  for (const row of collections) {
    await sql`
      INSERT INTO card_collections (viewer_id, pet_id, source)
      VALUES (${toUserId}::uuid, ${row.pet_id}, ${row.source})
      ON CONFLICT (viewer_id, pet_id) DO NOTHING
    `;
  }
  await sql`DELETE FROM card_collections WHERE viewer_id = ${fromUserId}::uuid`;

  await sql`DELETE FROM user_identities WHERE user_id = ${fromUserId}::uuid AND provider = 'anonymous'`;
  await sql`
    DELETE FROM users WHERE id = ${fromUserId}::uuid
    AND NOT EXISTS (SELECT 1 FROM user_identities ui WHERE ui.user_id = ${fromUserId}::uuid)
  `;

  return { merged: true, fromUserId, toUserId };
}

/** If req has anonymous Bearer token, merge that user into targetUserId. */
export async function mergeAnonymousFromRequest(req, targetUserId) {
  const { getBearerToken, verifyToken } = await import('./auth.js');
  const token = getBearerToken(req);
  if (!token) return null;

  try {
    const payload = await verifyToken(token);
    if (payload.provider !== 'anonymous' || !payload.userId) return null;
    if (payload.userId === targetUserId) return null;
    await mergeUsers(payload.userId, targetUserId);
    return payload.userId;
  } catch {
    return null;
  }
}
