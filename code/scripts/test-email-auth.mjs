/**
 * Smoke test: anonymous → register → /api/me
 * Run: node scripts/test-email-auth.mjs [baseUrl]
 */
const base = process.argv[2] || 'http://localhost:5501';
const email = `test+${Date.now()}@example.com`;
const password = 'TestPass123!';

async function req(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(data.error || res.statusText);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

async function main() {
  console.log('Base URL:', base);
  const anon = await req('/api/auth/anonymous', {
    method: 'POST',
    body: { deviceId: `test_${Date.now()}` },
  });
  console.log('anonymous ok', anon.userId);

  const formTs = Date.now() - 3000;
  const reg = await req('/api/auth/email/register', {
    method: 'POST',
    body: { email, password, passwordConfirm: password, formTs, website: '' },
    token: anon.token,
  });
  console.log('register ok', reg.userId, reg.provider);

  const me = await req('/api/me', { token: reg.token });
  console.log('/api/me ok', me.userId, me.pet ? `pet=${me.pet.name}` : 'no pet');

  const login = await req('/api/auth/email/login', {
    method: 'POST',
    body: { email, password: 'wrong' },
  }).catch((e) => e);
  if (login.status !== 401) throw new Error('Expected 401 for bad password');
  console.log('bad password rejected ok');

  console.log('All email auth smoke tests passed.');
}

main().catch((e) => {
  console.error('FAIL:', e.message, e.body || '');
  process.exit(1);
});
