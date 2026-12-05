/**
 * Smoke test: anonymous pet → email verify merges owner
 */
const base = process.argv[2] || 'http://localhost:5502';
const email = `merge+${Date.now()}@example.com`;
const password = 'TestPass123!';
const deviceId = `merge_${Date.now()}`;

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
  const anon = await req('/api/auth/anonymous', {
    method: 'POST',
    body: { deviceId },
  });

  const pet = await req('/api/pets', {
    method: 'POST',
    token: anon.token,
    body: {
      name: 'MergeTest',
      species: 'cat',
      breed: 'Test',
      age: '1',
      sex: '公',
      weight: '3kg',
    },
  });
  console.log('anon pet created', pet.id || pet.pet?.id);

  const reg = await req('/api/auth/email/register', {
    method: 'POST',
    body: { email, password },
    token: anon.token,
  });

  const verified = await req('/api/auth/email/verify', {
    method: 'POST',
    body: { email, code: reg.devCode },
    token: anon.token,
  });
  console.log('verified', verified.userId, 'merged=', verified.merged);

  const me = await req('/api/me', { token: verified.token });
  if (!me.pet) throw new Error('Expected pet after merge');
  if (me.pet.name !== 'MergeTest') throw new Error('Pet name mismatch: ' + me.pet.name);
  console.log('merge ok pet=', me.pet.name);
}

main().catch((e) => {
  console.error('FAIL:', e.message, e.body || '');
  process.exit(1);
});
