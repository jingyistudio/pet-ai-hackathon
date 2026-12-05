import { sql } from './db.js';

/** Find or create users row for a (provider, provider_uid) pair — shared by anonymous + WeChat login. */
export async function findOrCreateUserByIdentity(provider, providerUid, opts = {}) {
  const { rows: existing } = await sql`
    SELECT user_id FROM user_identities
    WHERE provider = ${provider} AND provider_uid = ${providerUid}
    LIMIT 1
  `;

  if (existing.length) {
    return existing[0].user_id;
  }

  const { rows: users } = await sql`
    INSERT INTO users (email) VALUES (${opts.email || null}) RETURNING id
  `;
  const userId = users[0].id;
  // 两个请求同时为同一个新人建号（排 bug 2-8 · 2026-10-13）：新人从邀请卡冷启动，首页和邀请那两个请求几乎同时到——
  //   都查不到、都建一个号，后到的那条 identity 撞唯一约束直接报错（那个请求 500，邀请记不上），还白留一个空号。
  //   现在：撞了就当「已经有了」——删掉刚建的空号，回头查先到的那个，两个请求拿到的是同一个人。
  const { rows: idRows } = await sql`
    INSERT INTO user_identities (user_id, provider, provider_uid, secret_hash, verified, metadata)
    VALUES (
      ${userId},
      ${provider},
      ${providerUid},
      ${opts.secretHash || null},
      ${opts.verified ?? (provider === 'anonymous')},
      ${JSON.stringify(opts.metadata || {})}
    )
    ON CONFLICT (provider, provider_uid) DO NOTHING
    RETURNING user_id
  `;
  if (!idRows.length) {
    try { await sql`DELETE FROM users WHERE id = ${userId}`; } catch (e) { /* 删不掉的空号不碍事 */ }
    const { rows: winner } = await sql`
      SELECT user_id FROM user_identities WHERE provider = ${provider} AND provider_uid = ${providerUid} LIMIT 1`;
    if (winner.length) return winner[0].user_id;
  }
  if (opts.email && provider === 'email') {
    await sql`UPDATE users SET email = ${opts.email} WHERE id = ${userId}`;
  }
  return userId;
}

export async function getIdentity(provider, providerUid) {
  const { rows } = await sql`
    SELECT ui.*, u.email AS user_email
    FROM user_identities ui
    JOIN users u ON u.id = ui.user_id
    WHERE ui.provider = ${provider} AND ui.provider_uid = ${providerUid}
    LIMIT 1
  `;
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    userId: r.user_id,
    provider: r.provider,
    providerUid: r.provider_uid,
    secretHash: r.secret_hash,
    verified: r.verified,
    metadata: r.metadata,
    userEmail: r.user_email,
  };
}

export async function getUserById(userId) {
  const { rows } = await sql`SELECT * FROM users WHERE id = ${userId}::uuid LIMIT 1`;
  return rows[0] || null;
}

// 按 userId 反查该用户的微信 openid（发货信息录入 payer.openid 需要；China 线身份主键=wx-openid）。
export async function getOpenidForUser(userId) {
  const { rows } = await sql`
    SELECT provider_uid FROM user_identities
    WHERE user_id = ${userId}::uuid AND provider = 'wx-openid'
    LIMIT 1
  `;
  return rows[0]?.provider_uid || null;
}

export async function attachIdentity(userId, provider, providerUid, opts = {}) {
  const existing = await getIdentity(provider, providerUid);
  if (existing) {
    if (existing.userId !== userId) {
      const err = new Error('Identity already linked to another account');
      err.status = 409;
      throw err;
    }
    if (opts.secretHash) {
      await sql`
        UPDATE user_identities SET secret_hash = ${opts.secretHash}, verified = ${opts.verified ?? true}
        WHERE provider = ${provider} AND provider_uid = ${providerUid}
      `;
    }
    return userId;
  }

  await sql`
    INSERT INTO user_identities (user_id, provider, provider_uid, secret_hash, verified, metadata)
    VALUES (
      ${userId}::uuid,
      ${provider},
      ${providerUid},
      ${opts.secretHash || null},
      ${opts.verified ?? false},
      ${JSON.stringify(opts.metadata || {})}
    )
  `;
  return userId;
}

export async function upsertEmailIdentity(email, secretHash, verified = false) {
  const existing = await getIdentity('email', email);
  if (existing) {
    await sql`
      UPDATE user_identities SET secret_hash = ${secretHash}, verified = ${verified}
      WHERE provider = 'email' AND provider_uid = ${email}
    `;
    await sql`UPDATE users SET email = ${email} WHERE id = ${existing.userId}`;
    return existing.userId;
  }
  return findOrCreateUserByIdentity('email', email, { secretHash, verified, email });
}

export async function setEmailVerified(email) {
  await sql`
    UPDATE user_identities SET verified = true
    WHERE provider = 'email' AND provider_uid = ${email}
  `;
}

export async function updateEmailPassword(email, secretHash) {
  await sql`
    UPDATE user_identities SET secret_hash = ${secretHash}
    WHERE provider = 'email' AND provider_uid = ${email}
  `;
}
