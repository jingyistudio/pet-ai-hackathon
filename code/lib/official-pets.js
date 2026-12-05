// 官方伙伴的持久化 id 只认 off-*。旧版小程序分享过 mimi/puding/naitang，
// 因此入口统一在这里兼容，避免名片、关注和动态各用一套 id。
const LEGACY_OFFICIAL_IDS = {
  mimi: 'off-mimi',
  puding: 'off-buding',
  naitang: 'off-naitang',
};

export function canonicalOfficialPetId(id) {
  const value = String(id || '').trim();
  return LEGACY_OFFICIAL_IDS[value] || value;
}

export function isOfficialPetId(id) {
  return ['off-mimi', 'off-buding', 'off-naitang'].includes(canonicalOfficialPetId(id));
}
