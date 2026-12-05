/**
 * HTTP 辅助函数。名字和用法对齐 code/lib/http.js（json / error / readJson），
 * 比赛后把 backend/api/* 并进 code/api 时，处理函数不用改调用方式。
 * 比赛版前后端同源，所以不做 CORS。
 *
 * 和 code/lib/http.js 有一处行为差异（合并时要定）：这里 5xx 不把内部报错文字给前端，
 * 并且总带 code；code/ 版只在 exposeCode 时带 code，5xx 会返回原文。
 */
import { httpError } from './errors.js';

/**
 * 给 res 加上 code/server.js 同款的 res.status(n).json(obj)。
 * @template {import('node:http').ServerResponse} R
 * @param {R} res
 * @returns {R & { status: (code: number) => any, json: (data: unknown) => any }}
 */
export function decorateRes(res) {
  const decorated = /** @type {any} */ (res);
  decorated.status = (/** @type {number} */ code) => {
    res.statusCode = code;
    return decorated;
  };
  decorated.json = (/** @type {unknown} */ data) => {
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(data));
    return decorated;
  };
  return decorated;
}

/**
 * @param {any} res 已经过 decorateRes
 * @param {number} status
 * @param {unknown} data
 * @param {unknown} [_req] 保留参数位，和 code/lib/http.js 的签名一致
 * @returns {void}
 */
export function json(res, status, data, _req) {
  res.status(status).json(data);
}

/**
 * 统一错误响应 `{ error, code }`。5xx 不把内部报错文字给前端。
 * @param {any} res 已经过 decorateRes
 * @param {unknown} err
 * @param {unknown} [_req]
 * @returns {void}
 */
export function error(res, err, _req) {
  const e = /** @type {{ status?: unknown, message?: string, code?: string, exposeCode?: boolean }} */ (err ?? {});
  const status = Number.isInteger(e.status) ? /** @type {number} */ (e.status) : 500;
  const body = status >= 500
    ? { error: 'Internal Server Error', code: 'internal_error' }
    : { error: e.message || '请求有误', code: e.exposeCode && e.code ? e.code : `http_${status}` };
  json(res, status, body);
}

/** 请求体上限 1MB：16kHz 单声道 WAV 约 32KB/秒，够录 30 秒的语音转文字（工单 14）。 */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * 读取并解析 JSON 请求体。返回值是不可信输入，调用方要自己校验。
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
export async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw httpError(413, 'body_too_large', '请求体太大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'invalid_json', '请求体不是合法的 JSON');
  }
}
