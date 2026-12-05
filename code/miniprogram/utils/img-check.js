/**
 * 图片内容安全「上传即检」前端闸（2026-08-04 提审整改）。
 *
 * 微信审核 3.2 驳回：图片上传【未在任意发布场景生效】+【没提示用户内容含违规】。
 * 微信的图片检测是异步的（后端触发拿 trace_id → 几秒后回调落库），所以前端必须：
 *   ① 上传后拿着后端给的 checkId 轮询 /api/media/check；
 *   ② 判定违规 → **当场弹窗告诉用户**、并把这张图拿掉，绝不让它发出去。
 *
 * 用法（两种）：
 *   A. 已经走 /api/media/upload 传上去的图 —— 拿返回里的 checkId：
 *        gate(res.checkId).then((ok) => { if (!ok) return; ...继续发布... })
 *   B. 还没落库的图（建主页正面照）—— 先送检拿 checkId，等要用的时候再等结果：
 *        const p = precheck(dataUrl);        // 选完照片就在后台跑
 *        ... 用户填名字选性格 ...
 *        p.then(gate).then((ok) => { ... })  // 点生成前才等，正常照片这时早就检完了
 *
 * 取舍：**只有明确判定违规才拦**。检测没触发（'skip'）、或等超时都放行 ——
 *   微信回调实测 1~3 秒，超时基本只发生在检测服务自己抽风；那种时候拦住所有人传图，
 *   等于自己把产品搞挂，而图仍会在回调到达后被事后隐藏（后端 isPublicImageApproved 兜底）。
 */
const { request } = require('./request');

// 轮询节奏：先密后疏，总时长约 12 秒（微信回调实测 1~3 秒，绝大多数第 1~2 次就有结论）。
const STEPS = [600, 800, 1000, 1200, 1500, 1500, 2000, 2000, 2000];

function isBlocked(status) { return status === 'risky' || status === 'fail'; }
function isSettled(status) { return status === 'pass' || status === 'skip' || isBlocked(status); }

/** 违规提示：微信要求「仅需提示用户所发布内容含违规信息即可」，不透露命中了哪一类。 */
function showViolation(onDone) {
  wx.hideLoading();
  wx.showModal({
    title: '这张图不能用',
    content: '你上传的内容含违规信息，换一张再试试。',
    showCancel: false,
    confirmText: '知道了',
    complete: () => { if (typeof onDone === 'function') onDone(); },
  });
}

/**
 * 轮询一个（或一组）checkId 直到有结论。
 * @param {string|string[]} checkId 后端返回的 checkId；空值 → 直接 'skip'
 * @returns {Promise<string>} 'pass' | 'risky' | 'fail' | 'skip'（超时也按 'skip' 放行）
 */
function waitCheck(checkId) {
  const ids = (Array.isArray(checkId) ? checkId : [checkId]).filter(Boolean);
  if (!ids.length) return Promise.resolve('skip');
  const q = '/api/media/check?id=' + encodeURIComponent(ids.join(','));

  const step = (i) => request(q)
    .then((r) => {
      const status = (r && r.status) || 'pending';
      if (isSettled(status)) return status;
      if (i >= STEPS.length) return 'skip'; // 等超时 → 放行（见文件头取舍说明）
      return new Promise((resolve) => setTimeout(resolve, STEPS[i])).then(() => step(i + 1));
    })
    // 查不到（断网/接口异常）→ 放行，不因为查询本身失败把用户的图卡死
    .catch(() => 'skip');

  return new Promise((resolve) => setTimeout(resolve, STEPS[0])).then(() => step(1));
}

/**
 * 闸门：等判定 → 违规则弹窗提示并返回 false（调用方直接 return，别再往下发布）。
 * @returns {Promise<boolean>} true=可以继续
 */
function gate(checkId) {
  return waitCheck(checkId).then((status) => {
    if (!isBlocked(status)) return true;
    showViolation();
    return false;
  });
}

/**
 * 先送检（图还没落到任何业务表时用，主要是建主页的正面照/侧面照）。
 * 失败一律 resolve('')：送检本身出问题不该挡住用户建主页，后端还有事后隐藏兜底。
 * @returns {Promise<string>} checkId（'' = 没检上，gate() 会直接放行）
 */
function precheck(dataUrl, petId) {
  if (!dataUrl) return Promise.resolve('');
  return request('/api/media/check', { method: 'POST', data: { dataUrl: dataUrl, petId: petId || '' } })
    .then((r) => (r && r.checkId) || '')
    .catch(() => '');
}

module.exports = { waitCheck, gate, precheck, showViolation, isBlocked };
