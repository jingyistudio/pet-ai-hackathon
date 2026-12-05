/**
 * utils/track.js · 漏斗埋点真上报（U-5 / P1-8）
 * track(event, props) → 加 ts/page → 本地落盘攒队列 + 定时/触发/满批上报 + 失败保留重发。
 * 目的：内测期「一关开发者工具，行为数据全丢」→ 现在持久化 + 重发，打通「生成→分享→周边意向」真实漏斗。
 *
 * 上报后端 = 已部署的 `POST /api/events`（单条；events 表早已存在，零后端改动、零部署）。
 * best-effort：上报失败（离线/接口异常）一律【静默保留队列、下次触发补传】，绝不报错、绝不阻塞主链路。
 *
 * 🔒 红线：只记行为事件，**绝不采集宠物本体数值**（分数/等级/天数/亲密度）——props 由调用方控制，调用方别传数值；
 *   不采集手机号等敏感个人信息；anonymousId 仅为本机一次性随机串（不可逆、非设备指纹/非个人信息），用于未登录漏斗归因。
 * 统一事件口径见各调用点；本文件只负责「攒批 + 落盘 + 上报 + 重发」。
 */
const QUEUE_KEY = 'mm_track_queue';
const ANON_KEY = 'mm_anon_id';
const MAX_QUEUE = 200;   // 队列上限，防无界增长（超出丢最旧）
const BATCH = 10;        // 攒够 N 条就尝试上报
const FLUSH_MS = 45000;  // 兜底定时上报间隔

let _queue = null;       // 内存队列（首次从 storage 恢复，之后内存与 storage 同步）
let _sending = false;    // 上报进行中（避免并发）
let _timer = null;       // 定时器只装一次
let _reqRef = null;      // 延迟取 request（避免任何潜在循环依赖）

function currentPage() {
  try {
    const stack = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    const top = stack && stack[stack.length - 1];
    return (top && top.route) || '';
  } catch (e) {
    return '';
  }
}

function _load() {
  if (_queue) return _queue;
  try { _queue = wx.getStorageSync(QUEUE_KEY) || []; } catch (e) { _queue = []; }
  if (!Array.isArray(_queue)) _queue = [];
  return _queue;
}
function _persist() { try { wx.setStorageSync(QUEUE_KEY, _queue || []); } catch (e) {} }

// 本机匿名 id：一次性随机串（不可逆、非个人信息），未登录时也能把漏斗串起来。
function _anonId() {
  try {
    let id = wx.getStorageSync(ANON_KEY);
    if (!id) {
      id = 'a' + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36);
      wx.setStorageSync(ANON_KEY, id);
    }
    return id;
  } catch (e) { return ''; }
}

function _getRequest() {
  if (_reqRef !== null) return _reqRef;
  try { _reqRef = require('./request').request; } catch (e) { _reqRef = false; }
  return _reqRef;
}

// 内存 payload → /api/events 请求体（单条）。props 里若带 petId/source 拆到对应列，其余进 payload(JSONB)。
function _toEventBody(p) {
  const props = (p && p.props) || {};
  const body = { event: p.event, payload: Object.assign({}, props, { page: p.page, ts: p.ts }) };
  if (props.petId) body.petId = props.petId;
  if (props.source) body.source = props.source;
  const aid = _anonId();
  if (aid) body.anonymousId = aid;
  return body;
}

// 上报：取最旧一条发出，成功删一条接着发，失败保留队列（下次触发再发）。
function _flush() {
  const q = _load();
  if (_sending || !q.length) return;
  const req = _getRequest();
  if (!req) return;
  const item = q[0];
  _sending = true;
  req('/api/events', { method: 'POST', timeout: 8000, data: _toEventBody(item) })
    .then(() => {
      _load().shift(); // 成功 → 删最旧一条（内存与 storage 同一份）
      _persist();
      _sending = false;
      if (_load().length) _flush(); // 还有就接着发，把积压清空
    })
    .catch(() => { _sending = false; }); // 失败 → 保留队列，等下次触发补传
}

function _armTimer() {
  if (_timer) return;
  try {
    _timer = setInterval(_flush, FLUSH_MS);
    // 退后台 / 切前台都补传一次：关开发者工具 / 锁屏 / 切走 也尽量不丢数据。
    if (wx.onAppHide) wx.onAppHide(_flush);
    if (wx.onAppShow) wx.onAppShow(_flush);
  } catch (e) {}
}

function track(event, props) {
  try {
    const payload = { event: event, ts: Date.now(), page: currentPage(), props: props || {} };
    // 开发期可见事件流（满足 U-5 验收「本地可见事件流」）
    console.log('[track]', payload.event, payload);
    const q = _load();
    q.push(payload);
    if (q.length > MAX_QUEUE) q.splice(0, q.length - MAX_QUEUE); // 超界丢最旧，防无界
    _persist();
    _armTimer();
    if (q.length >= BATCH) _flush(); // 攒够一批就尝试上报
  } catch (e) {
    // 埋点永不影响主链路（生成/分享是核心信号链）
  }
}

module.exports = { track };
