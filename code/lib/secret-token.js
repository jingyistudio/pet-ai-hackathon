// Sensitive bearer tokens (boarding / future transfer) are never persisted in plaintext.
// The public value travels in a link, while the database keeps only its digest plus an
// encrypted copy that can be shown again to the owner for an already-issued QR code.
import crypto from 'node:crypto';

const PREFIX = 'h1_';

function keyMaterial() {
  const configured = process.env.TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET || process.env.VERCEL_OIDC_TOKEN;
  if (configured) return configured;
  // Local developer tools need to work without a secrets file. Cloud deployments must
  // set TOKEN_ENCRYPTION_KEY (or an existing JWT secret) before this feature is enabled.
  if (process.env.NODE_ENV !== 'production') return 'moodmold-local-token-key-not-for-production';
  const err = new Error('TOKEN_ENCRYPTION_KEY is required');
  err.status = 503;
  throw err;
}

function key() {
  return crypto.createHash('sha256').update(keyMaterial()).digest();
}

export function tokenDigest(token) {
  return PREFIX + crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function isTokenDigest(value) {
  return String(value || '').startsWith(PREFIX);
}

export function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(String(token || ''), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${body.toString('base64url')}`;
}

export function decryptToken(ciphertext) {
  const parts = String(ciphertext || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    const err = new Error('Invalid encrypted token');
    err.status = 500;
    throw err;
  }
  const [, ivText, tagText, bodyText] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(ivText, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(bodyText, 'base64url')), decipher.final()]).toString('utf8');
}
