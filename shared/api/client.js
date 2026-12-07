/**
 * 接口客户端：与平台无关，发请求的方式由调用方注入（网页用 fetch，小程序用 wx.cloud.callContainer）。
 *
 * @typedef {{ method: string, url: string, headers: Record<string, string>, body?: string }} RequestInput
 * @typedef {{ status: number, data: unknown }} RequestResult  data 是后端返回的不可信输入，调用方自己校验。
 * @typedef {(input: RequestInput) => Promise<RequestResult>} RequestFn
 */

/** 统一的接口错误：code 来自后端 `{ error, code }`，没有时为 `http_<状态码>`。 */
export class ApiError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

/** 小号说话单次上限 9 秒（需求报告「小号调用」），客户端默认多留 1 秒给网络。 */
export const DEFAULT_TIMEOUT_MS = 10000;

/**
 * 用 setTimeout 计时（浏览器、Node、小程序都有），不依赖 AbortController。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ApiError('timeout', `请求超过 ${ms} 毫秒没有返回`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {{ request: RequestFn, baseUrl?: string, timeoutMs?: number, headers?: Record<string, string> }} options
 *   headers：每个请求都带的请求头。比赛版放演示用户 `x-demo-user`；小程序版不需要，openid 由微信注入。
 * @returns {{ get: (path: string) => Promise<unknown>, post: (path: string, body: unknown, requestTimeoutMs?: number) => Promise<unknown> }}
 */
export function createApiClient({ request, baseUrl = '', timeoutMs = DEFAULT_TIMEOUT_MS, headers = {} }) {
  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {number} [requestTimeoutMs]
   */
  async function send(method, path, body, requestTimeoutMs = timeoutMs) {
    /** @type {RequestInput} */
    const input = { method, url: baseUrl + path, headers: { ...headers } };
    if (body !== undefined) {
      input.headers['content-type'] = 'application/json';
      input.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await withTimeout(Promise.resolve().then(() => request(input)), requestTimeoutMs);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError('network', err instanceof Error ? err.message : '网络请求失败');
    }
    if (res.status >= 200 && res.status < 300) return res.data;
    const errBody = /** @type {{ code?: string, error?: string }} */ (res.data && typeof res.data === 'object' ? res.data : {});
    throw new ApiError(errBody.code || `http_${res.status}`, errBody.error || '请求失败', res.status);
  }

  return {
    /** @param {string} path */
    get: (path) => send('GET', path),
    /**
     * @param {string} path
     * @param {unknown} body
     * @param {number} [requestTimeoutMs]
     */
    post: (path, body, requestTimeoutMs) => send('POST', path, body, requestTimeoutMs),
  };
}
