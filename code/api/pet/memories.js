// Explicitly saved memory cards. Private logs are never promoted automatically.
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { corsPreflight, error, json, noStore, readJson } from '../../lib/http.js';
import { createMemory, deleteMemory, listMemories, voiceFeature } from '../../lib/pet-voice.js';

async function requireOwnedPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const feature = voiceFeature(auth);
    if (!feature.available) return json(res, 200, { available: false, reason: feature.reason }, req);
    const body = req.method === 'GET' ? {} : await readJson(req);
    const petId = String((req.method === 'GET' ? req.query?.petId : body.petId) || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    await requireOwnedPet(petId, auth.userId);

    if (req.method === 'GET') return json(res, 200, { available: true, memories: await listMemories(petId, auth.userId) }, req);
    if (req.method === 'POST') return json(res, 200, { ok: true, memory: await createMemory(petId, auth.userId, body.memory || {}) }, req);

    const id = String(body.id || req.query?.id || '').trim();
    if (!id) return json(res, 400, { error: 'id required' }, req);
    return json(res, 200, { ok: await deleteMemory(petId, auth.userId, id) }, req);
  } catch (e) { return error(res, e, req); }
}
