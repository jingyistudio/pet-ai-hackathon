// 本地存储实现（评估期）。写到 STORAGE_LOCAL_DIR(默认 .storage/，已 gitignore)。
// 公网 URL: STORAGE_PUBLIC_BASE + key（后端需把 STORAGE_LOCAL_DIR 映射到该路径对外提供，
// 例如 express.static；评估期仅内部预览，URL 形态占位即可）。
import fs from 'node:fs';
import path from 'node:path';

const DIR = process.env.STORAGE_LOCAL_DIR || '.storage';
const BASE = (process.env.STORAGE_PUBLIC_BASE || '/storage').replace(/\/$/, '');

function safeKey(key) {
  // 防目录穿越
  const k = String(key).replace(/^\/+/, '');
  if (k.includes('..')) throw new Error('非法 key: ' + key);
  return k;
}
function full(key) { return path.join(DIR, safeKey(key)); }

export async function put(key, data, _opts = {}) {
  const f = full(key);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
  return { key: safeKey(key), url: publicUrl(key) };
}
export async function get(key) {
  const f = full(key);
  return fs.existsSync(f) ? fs.readFileSync(f) : null;
}
export async function del(key) {
  const f = full(key);
  if (fs.existsSync(f)) { fs.unlinkSync(f); return true; }
  return false;
}
export function publicUrl(key) { return `${BASE}/${safeKey(key)}`; }
