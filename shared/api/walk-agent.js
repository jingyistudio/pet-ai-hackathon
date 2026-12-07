/**
 * 遛狗 Agent 的 4 个接口（docs/API.md），加上 mock 对照和数据源开关。
 *
 * - mode 'api'（本机版）：先请求 /api/...；接口还没做（404）、连不上、超时或上游失败时，
 *   退回对应的 mock 文件。mock 顶层带 sample: true，页面会自动显示「示例」。录音转文字不退回，
 *   因为拿示例文字冒充识别结果等于造假，失败就让页面切回文字输入。
 * - mode 'mock'（公开静态版）：只读 mock，不发 /api 请求。
 *
 * 每次调用通过 onCall 报告一次，给「幕后面板」显示数据来自哪里。
 *
 * @typedef {'api' | 'mock'} DataMode
 * @typedef {'say' | 'asr' | 'route' | 'trips'} Endpoint
 * @typedef {{ endpoint: Endpoint, origin: DataMode, fallback_reason: string | null, data: unknown, ms: number, request?: unknown }} CallRecord
 * @typedef {{ data: unknown, origin: DataMode, fallback_reason: string | null }} CallResult
 */
import { ApiError } from './client.js';

const ROUTE_ID = /^[a-z0-9_]{1,64}$/;

/** 这些错误是请求本身写错了，退回 mock 会把 bug 藏起来，照常抛出。 */
const NO_FALLBACK_CODES = new Set(['invalid_json', 'invalid_request', 'method_not_allowed', 'body_too_large']);

/**
 * @param {unknown} err
 * @returns {boolean}
 */
export function shouldFallBack(err) {
  return err instanceof ApiError && !NO_FALLBACK_CODES.has(err.code);
}

/**
 * @param {string} id
 */
function assertRouteId(id) {
  if (!ROUTE_ID.test(id)) throw new ApiError('invalid_request', `路线编号不合法：${id}`);
}

/**
 * 小号说话对应哪个 mock 文件。选了水边用 outbound-water.json（mock 里只有「水边＋省力」这一份）。
 * @param {{ moment?: unknown, prefer_water?: unknown }} body
 * @returns {string}
 */
export function mockFileForSay(body) {
  switch (body?.moment) {
    case 'outbound':
      return body.prefer_water === true ? 'agent-say/outbound-water.json' : 'agent-say/outbound.json';
    case 'departure':
      return 'agent-say/departure.json';
    case 'after':
      return 'agent-say/after.json';
    default:
      throw new ApiError('invalid_request', `moment 取值不对：${String(body?.moment)}`);
  }
}

/**
 * @param {{
 *   client: { get: (path: string) => Promise<unknown>, post: (path: string, body: unknown, requestTimeoutMs?: number) => Promise<unknown> },
 *   mode: DataMode,
 *   mockBase?: string,
 *   allowMockFallback?: boolean,
 *   onCall?: (record: CallRecord) => void,
 *   clock?: () => number,
 * }} options
 *   mockBase：本机版是 '/mock'，公开版是 './mock'（相对页面地址，放哪个静态托管都能用）。
 */
export function createWalkAgentApi({ client, mode, mockBase = '/mock', allowMockFallback = true, onCall = () => {}, clock = () => Date.now() }) {
  if (mode !== 'api' && mode !== 'mock') throw new TypeError(`数据源只能是 api 或 mock：${mode}`);

  /**
   * @param {Endpoint} endpoint
   * @param {() => Promise<unknown>} live
   * @param {(() => Promise<unknown>) | null} mock  null 表示这个接口不退回 mock
   * @param {unknown} [request]
   * @returns {Promise<CallResult>}
   */
  async function call(endpoint, live, mock, request) {
    const started = clock();
    /** @type {CallResult} */
    let result;
    if (mode === 'mock') {
      if (!mock) throw new ApiError('unsupported', '公开版没有这个功能');
      result = { data: await mock(), origin: 'mock', fallback_reason: null };
    } else {
      try {
        result = { data: await live(), origin: 'api', fallback_reason: null };
      } catch (err) {
        if (!allowMockFallback || !mock || !shouldFallBack(err)) throw err;
        result = { data: await mock(), origin: 'mock', fallback_reason: /** @type {ApiError} */ (err).code };
      }
    }
    onCall({ endpoint, ...result, ms: clock() - started, request });
    return result;
  }

  /** @param {string} file */
  const readMock = (file) => client.get(`${mockBase}/${file}`);

  return {
    /**
     * 小号说话：outbound / departure / after 三个时刻。
     * @param {Record<string, unknown> & { moment: 'outbound' | 'departure' | 'after' }} body
     */
    say(body) {
      const file = mockFileForSay(body);
      return call('say', () => client.post('/api/agent/say', body), () => readMock(file), body);
    },

    /**
     * 录音转文字：失败不退回 mock，由页面切回文字输入。
     * @param {{ format: 'wav', sample_rate: 16000, audio_base64: string }} body
     */
    asr(body) {
      return call('asr', () => client.post('/api/asr', body, 60000), null, { format: body.format, sample_rate: body.sample_rate });
    },

    /** @param {string} id */
    route(id) {
      assertRouteId(id);
      return call('route', () => client.get(`/api/routes/${id}`), () => readMock(`routes/${id}.json`), { id });
    },

    trips() {
      return call('trips', () => client.get('/api/trips'), () => readMock('trips.json'));
    },

    /** 演示数据（mock/demo-memory.json）：两种模式都从 mock 读，它本来就是写死的示例。 */
    demoMemory() {
      return readMock('demo-memory.json');
    },
  };
}

/** @typedef {ReturnType<typeof createWalkAgentApi>} WalkAgentApi */
