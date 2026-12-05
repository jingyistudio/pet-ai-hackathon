import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

/**
 * 把 URL 路径映射到挂载目录里的文件；越界、点开头（.env 之类）一律当不存在。
 * @param {string} root 挂载目录（绝对路径）
 * @param {string} rest 去掉挂载前缀后的路径，仍是 URL 编码
 * @returns {string | null}
 */
function safeResolve(root, rest) {
  let decoded;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const segments = decoded.split(/[\\/]+/).filter(Boolean);
  if (segments.some((s) => s === '..' || s.startsWith('.'))) return null;
  const base = resolve(root);
  const file = resolve(base, ...segments);
  if (file !== base && !file.startsWith(base + sep)) return null;
  return decoded === '' || decoded.endsWith('/') ? join(file, 'index.html') : file;
}

/** 只有这几种错误当作「文件不存在」，其余错误照常抛出，不默默吞掉。 */
const NOT_FOUND_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

/**
 * @param {string} file
 * @returns {Promise<import('node:fs').Stats | null>}
 */
async function statOrNull(file) {
  try {
    return await stat(file);
  } catch (err) {
    if (NOT_FOUND_CODES.has(/** @type {NodeJS.ErrnoException} */ (err).code ?? '')) return null;
    throw err;
  }
}

/**
 * @param {Record<string, string>} mounts 前缀（以 / 结尾）→ 目录
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, pathname: string) => Promise<boolean>}
 */
export function createStaticHandler(mounts) {
  const entries = Object.entries(mounts).sort((a, b) => b[0].length - a[0].length);

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname 原始（未解码）路径
   * @returns {Promise<boolean>} 是否已经响应
   */
  return async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const hit = entries.find(([prefix]) => pathname.startsWith(prefix) || pathname === prefix.slice(0, -1));
    if (!hit) return false;
    const [prefix, root] = hit;
    let file = safeResolve(root, pathname.slice(prefix.length));
    if (!file) return false;
    let info = await statOrNull(file);
    if (info?.isDirectory()) {
      file = join(file, 'index.html');
      info = await statOrNull(file);
    }
    if (!info?.isFile()) return false;
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME[extname(file).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    await new Promise((done, fail) => {
      createReadStream(file).on('error', fail).on('end', done).pipe(res);
    });
    return true;
  };
}
