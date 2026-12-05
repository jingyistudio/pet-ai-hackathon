/**
 * 业务错误：status 决定 HTTP 状态码，code 和 message 会原样告诉前端（exposeCode）。
 * 单独成文件，让 http.js 只保留和 code/lib/http.js 同名的 json / error / readJson，
 * 比赛后并进 code/ 时把本文件一起带过去即可。
 */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.exposeCode = true;
  }
}

/**
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @returns {HttpError}
 */
export function httpError(status, code, message) {
  return new HttpError(status, code, message);
}
