// Owner-only configuration for “和 TA 聊聊”. This route never exposes profile or
// memories to visitors, foster carers, or future transfer invite holders.
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { getPetById } from '../../lib/pets.js';
import { corsPreflight, error, json, noStore, readJson } from '../../lib/http.js';
import { getVoiceProfile, listMemories, saveVoiceProfile, voiceFeature } from '../../lib/pet-voice.js';

async function requireOwnedPet(petId, userId) {
  const pet = petId ? await getPetById(petId) : null;
  if (!pet || pet.ownerId !== userId) { const e = new Error('forbidden'); e.status = 403; throw e; }
  return pet;
}

export default async function handler(req, res) {
  corsPreflight(res, req);
  noStore(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'PUT') return json(res, 405, { error: 'Method not allowed' }, req);
  try {
    await ensureReady();
    const auth = await requireAuth(req);
    const feature = voiceFeature(auth);
    if (!feature.available) return json(res, 200, { available: false, reason: feature.reason }, req);

    const body = req.method === 'PUT' ? await readJson(req) : {};
    const petId = String((req.method === 'PUT' ? body.petId : req.query?.petId) || '').trim();
    if (!petId) return json(res, 400, { error: 'petId required' }, req);
    const pet = await requireOwnedPet(petId, auth.userId);

    if (req.method === 'PUT') {
      const profile = await saveVoiceProfile(pet.id, auth.userId, body.profile || {});
      return json(res, 200, { available: true, petId: pet.id, profile }, req);
    }

    const [profile, memories] = await Promise.all([
      getVoiceProfile(pet.id, auth.userId),
      listMemories(pet.id, auth.userId),
    ]);
    return json(res, 200, {
      available: true,
      pet: { id: pet.id, name: pet.name || 'TA', avatar: pet.imageUrl || '', persona: [pet.personaType, pet.personaName].filter(Boolean).join(' · ') },
      profile,
      memories,
    }, req);
  } catch (e) { return error(res, e, req); }
}
