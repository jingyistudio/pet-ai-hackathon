CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_uid TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(provider, provider_uid)
);

CREATE TABLE IF NOT EXISTS pets (
  id TEXT PRIMARY KEY,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  species TEXT,
  age TEXT,
  breed TEXT,
  color TEXT,
  mood TEXT,
  mood_emoji TEXT,
  persona_type TEXT,
  persona_name TEXT,
  persona_emoji TEXT,
  persona_tagline TEXT,
  persona_match TEXT,
  persona_stars INT DEFAULT 5,
  tags JSONB DEFAULT '[]',
  declaration TEXT,
  image_url TEXT,
  videos JSONB DEFAULT '{}',
  video_fallback JSONB DEFAULT '{}',
  idle_webp TEXT,
  idle_gif TEXT,
  status TEXT DEFAULT 'ready',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS media_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  asset_type TEXT NOT NULL,
  blob_url TEXT NOT NULL,
  is_public BOOLEAN DEFAULT false,
  -- 内容安全审核态(§3 UGC fail-closed)：pending=待审(默认隐藏)/pass=通过(可公开)/fail|risky|review=隐藏；
  -- NULL=历史豁免。回调据 sec_trace_id 落库。
  moderation_status TEXT DEFAULT 'pending',
  sec_trace_id TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_media_trace ON media_assets(sec_trace_id);
CREATE INDEX IF NOT EXISTS idx_media_pet_blob ON media_assets(pet_id, blob_url);

-- 宠物日记/成长记录（日记一期 · 私域，仅主人可读写）。去数值化：纯记录，无任何分数/连续天数。
CREATE TABLE IF NOT EXISTS pet_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  log_date DATE NOT NULL,
  type TEXT NOT NULL,
  text TEXT,
  photos JSONB DEFAULT '[]',
  source TEXT DEFAULT 'manual',
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pet_logs_pet ON pet_logs(pet_id, log_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS nfc_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT UNIQUE NOT NULL,
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'active',
  token_type TEXT DEFAULT 'pet_tag',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS card_collections (
  viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  source TEXT DEFAULT 'share',
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (viewer_id, pet_id)
);

CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL,
  source TEXT,
  product TEXT,
  contact TEXT,
  name TEXT,
  address TEXT,
  note TEXT,
  payload JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pets_owner ON pets(owner_id);
CREATE INDEX IF NOT EXISTS idx_collections_viewer ON card_collections(viewer_id);
CREATE TABLE IF NOT EXISTS events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_name TEXT NOT NULL,
  pet_id TEXT,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  anonymous_id TEXT,
  source TEXT,
  payload JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_events_name ON events(event_name);
CREATE INDEX IF NOT EXISTS idx_nfc_token ON nfc_tokens(token);
ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS url_link TEXT;
ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS url_link_generated_at TIMESTAMPTZ;
ALTER TABLE nfc_tokens ADD COLUMN IF NOT EXISTS url_link_env_version TEXT;

-- 寄养交接 token（正式 schema 也要有，不能只依赖运行时懒迁移）。
CREATE TABLE IF NOT EXISTS boarding_tokens (
  token TEXT PRIMARY KEY,
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  token_hash TEXT,
  token_ciphertext TEXT
);
CREATE INDEX IF NOT EXISTS idx_boarding_tokens_pet ON boarding_tokens(pet_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_boarding_tokens_hash ON boarding_tokens(token_hash) WHERE token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS safety_rate_limits (
  scope TEXT NOT NULL,
  subject_hash TEXT NOT NULL,
  bucket BIGINT NOT NULL,
  count INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (scope, subject_hash, bucket)
);

CREATE TABLE IF NOT EXISTS pet_voice_profiles (
  pet_id TEXT PRIMARY KEY REFERENCES pets(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INT NOT NULL DEFAULT 1,
  self_reference TEXT DEFAULT '',
  owner_reference TEXT DEFAULT '',
  speaking_style TEXT DEFAULT 'gentle',
  likes TEXT DEFAULT '',
  fears TEXT DEFAULT '',
  comfort TEXT DEFAULT '',
  phrases JSONB DEFAULT '[]',
  boundaries JSONB DEFAULT '[]',
  ai_enabled BOOLEAN NOT NULL DEFAULT false,
  adult_confirmed BOOLEAN NOT NULL DEFAULT false,
  consent_version TEXT DEFAULT '',
  consented_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pet_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  created_by_owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INT NOT NULL DEFAULT 1,
  text TEXT NOT NULL,
  occurred_on DATE,
  tags JSONB DEFAULT '[]',
  ai_scope TEXT NOT NULL DEFAULT 'owner_only',
  transfer_scope TEXT NOT NULL DEFAULT 'never',
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pet_memories_owner ON pet_memories(pet_id, created_by_owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pet_voice_usage (
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  count INT NOT NULL DEFAULT 0,
  PRIMARY KEY (pet_id, day)
);

-- Permanent adoption / transfer: explicit state machine + minimal audit trail.
-- Do not replace this with a direct pets.owner_id update.
ALTER TABLE pets ADD COLUMN IF NOT EXISTS ownership_version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS pet_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pet_id TEXT NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  from_owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'invited',
  invitation_token_hash TEXT UNIQUE NOT NULL,
  invitation_token_ciphertext TEXT NOT NULL,
  recipient_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  selected_scope JSONB NOT NULL DEFAULT '{}',
  scope_snapshot JSONB NOT NULL DEFAULT '{}',
  source_ownership_version INTEGER NOT NULL DEFAULT 1,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  cooling_until TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pet_transfers_pet_status ON pet_transfers(pet_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pet_transfers_recipient ON pet_transfers(recipient_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS pet_transfer_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id UUID NOT NULL REFERENCES pet_transfers(id) ON DELETE CASCADE,
  asset_type TEXT NOT NULL,
  source_id TEXT,
  included_by_owner BOOLEAN NOT NULL DEFAULT true,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pet_transfer_assets_transfer ON pet_transfer_assets(transfer_id, asset_type);

CREATE TABLE IF NOT EXISTS pet_transfer_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id UUID NOT NULL REFERENCES pet_transfers(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pet_transfer_audit_transfer ON pet_transfer_audit(transfer_id, created_at ASC);
