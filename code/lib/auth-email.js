import { signToken } from './auth.js';
import { getUserById, getIdentity } from './users.js';
import { mergeAnonymousFromRequest } from './merge.js';

export async function authResponse(req, res, json, userId, email, extra = {}) {
  await mergeAnonymousFromRequest(req, userId);
  const user = await getUserById(userId);
  const token = await signToken({ userId, email, provider: 'email' });
  return json(res, 200, {
    userId,
    token,
    email,
    displayName: user?.display_name || null,
    provider: 'email',
    merged: true,
    ...extra,
  });
}

export async function getEmailIdentity(email) {
  return getIdentity('email', email);
}
