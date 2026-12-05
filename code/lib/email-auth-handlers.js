import { ensureReady } from './init.js';
import { verifyPassword, hashPassword, validatePassword } from './password.js';
import { issueCode, consumeCode, validateEmail } from './codes.js';
import { sendVerificationEmail } from './mailer.js';
import { authResponse } from './auth-email.js';
import {
  getIdentity,
  upsertEmailIdentity,
  setEmailVerified,
  updateEmailPassword,
} from './users.js';
import { json, readJson } from './http.js';
import { assertRegistrationAllowed } from './register-guard.js';

export async function handleEmailLogin(req, res) {
  await ensureReady();
  const body = await readJson(req);
  const email = validateEmail(body.email);
  const password = body.password || '';

  const identity = await getIdentity('email', email);
  if (!identity || !identity.secretHash) {
    return json(res, 401, { error: 'Invalid email or password' });
  }

  const valid = await verifyPassword(password, identity.secretHash);
  if (!valid) {
    return json(res, 401, { error: 'Invalid email or password' });
  }

  if (!identity.verified) {
    await setEmailVerified(email);
  }

  return authResponse(req, res, json, identity.userId, email);
}

export async function handleEmailRegister(req, res) {
  await ensureReady();
  const body = await readJson(req);
  await assertRegistrationAllowed(req, body);

  const email = validateEmail(body.email);
  const password = body.password || '';
  const passwordConfirm = body.passwordConfirm || '';
  validatePassword(password);

  if (password !== passwordConfirm) {
    return json(res, 400, { error: '两次输入的密码不一致' });
  }

  const existing = await getIdentity('email', email);
  if (existing?.verified) {
    return json(res, 409, { error: 'Account already exists. Please log in.' });
  }

  const secretHash = await hashPassword(password);
  const userId = await upsertEmailIdentity(email, secretHash, true);

  return authResponse(req, res, json, userId, email);
}

export async function handleEmailVerify(req, res) {
  await ensureReady();
  const body = await readJson(req);
  const email = validateEmail(body.email);
  const code = (body.code || '').trim();
  if (!code) return json(res, 400, { error: 'code required' });

  await consumeCode(email, code, 'verify');

  const identity = await getIdentity('email', email);
  if (!identity) return json(res, 400, { error: 'Register first' });

  await setEmailVerified(email);
  return authResponse(req, res, json, identity.userId, email);
}

export async function handleEmailRequestCode(req, res) {
  await ensureReady();
  const body = await readJson(req);
  const email = validateEmail(body.email);
  const purpose = (body.purpose || 'verify').trim();
  if (!['verify', 'reset'].includes(purpose)) {
    return json(res, 400, { error: 'Invalid purpose' });
  }

  if (purpose === 'reset') {
    const identity = await getIdentity('email', email);
    if (!identity) {
      return json(res, 200, { ok: true, message: 'If the account exists, a code was sent' });
    }
  }

  const { code } = await issueCode(email, purpose);
  const mailResult = await sendVerificationEmail(email, code, purpose);

  const payload = { ok: true, message: 'Code sent' };
  if (mailResult.dev) payload.devCode = code;
  return json(res, 200, payload);
}

export async function handleEmailReset(req, res) {
  await ensureReady();
  const body = await readJson(req);
  const email = validateEmail(body.email);
  const code = (body.code || '').trim();
  validatePassword(body.password);

  const identity = await getIdentity('email', email);
  if (!identity) {
    return json(res, 400, { error: 'Invalid or expired code' });
  }

  await consumeCode(email, code, 'reset');
  const secretHash = await hashPassword(body.password);
  await updateEmailPassword(email, secretHash);

  return json(res, 200, { ok: true, message: 'Password updated' });
}

export const EMAIL_AUTH_ACTIONS = {
  login: handleEmailLogin,
  register: handleEmailRegister,
  verify: handleEmailVerify,
  'request-code': handleEmailRequestCode,
  reset: handleEmailReset,
};
