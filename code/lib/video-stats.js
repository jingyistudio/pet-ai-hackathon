//
//   可从外面什么都看不见：派没派出去、名额退没退、加工厂报的是什么错，全靠猜。这块只回答这几件事——
//     asked       点了几次「生成」（含前端遇到「还在叫醒」后自己再敲的那两回；不含只叫醒、不含退还请求）
//     dispatched  真派到加工厂的单数（= 真扣了名额、真在花火山的钱）
//     resumed     重复点时接着等上一单的次数（这些都【没有】再扣）
//     warming     加工厂还在睡 / 上一单一时说不清，这次没开始的次数（名额没扣，或当场退回了）
//     limit       次数到顶被拦的次数
//     succeeded   做好的单数（同一单只数一次）
//     failed      失败的单数（同一单只数一次），failKinds 分类：
//                   model=模型下线 / 没开通（这时才是「要换模型了」）  billing=火山账户欠费
//                   sensitive=火山说图不合规  seedance=火山别的报错  download=加工厂下载不到形象图
//                   timeout=做太久被掐  lost=加工厂重启把单丢了  other=其它（多半是抠图 / 转码那一段）
//     refunded    真退回名额的次数（失败单退的 + 半路死掉的预扣退的）
//     selfHeal    困死自愈退回的次数（名额烧光却没有会动版的宠物，再点生成时退 1 次；每只封顶 1 次）
//     lastDispatchMs / maxDispatchMs  最近一次 / 最慢一次派活用了多久（毫秒）
// ⚠️ 只有计数和分类，没有任何人、任何宠物、任何图片地址、任何报错原文——/healthz 是公网能看的。
// ⚠️ 本文件不 import 任何东西（同 cron-stats.js / pay-stats.js）：/healthz 要同步返回、绝不碰 DB。
// ⚠️ 内存计数：容器重启清零、多个实例各数各的，只回答「这个容器起来以后」的事。

const KINDS = ['model', 'billing', 'sensitive', 'seedance', 'download', 'timeout', 'lost', 'other'];

function fresh() {
  return {
    asked: 0, dispatched: 0, resumed: 0, warming: 0, limit: 0,
    succeeded: 0, failed: 0, refunded: 0, selfHeal: 0,
    failKinds: Object.fromEntries(KINDS.map((k) => [k, 0])),
    lastFailAt: null, lastFailKind: '',
    lastDispatchMs: null, maxDispatchMs: 0,
  };
}
let s = fresh();

// 加工厂报的错 → 一个粗分类（只留分类，不留原文）。state='lost' = 加工厂那边查无此单。
//   'seedance failed: …' / 'seedance 轮询超时' / '下载形象图失败 HTTP …' / 'gen-fullchain 超时 …'。
//   ⚠️ 别拿裸的 /seedance/ 判：每一单的日志里都有一行「② Seedance <模型> 480p/5s」，抠图崩了也会被算成火山的错。
export function failKind(state, error) {
  if (state === 'lost') return 'lost';
  const e = String(error || '');
  if (/does not exist or you do not have access|InvalidEndpointOrModel|ModelNotOpen|not activated/i.test(e)) return 'model';
  if (/overdue|欠费/i.test(e)) return 'billing';
  if (/sensitive|违规/i.test(e)) return 'sensitive';
  if (/下载形象图失败/.test(e)) return 'download';
  if (/超时|timed? ?out/i.test(e)) return 'timeout';
  if (/seedance(:| failed)/i.test(e)) return 'seedance';
  return 'other';
}

// kind: asked | dispatched(extra=用时毫秒) | resumed | warming | limit | succeeded | failed(extra=分类) | refunded | selfheal
export function noteVideo(kind, extra) {
  switch (kind) {
    case 'asked': s.asked += 1; break;
    case 'dispatched':
      s.dispatched += 1;
      if (Number.isFinite(extra)) {
        s.lastDispatchMs = Math.round(extra);
        if (s.lastDispatchMs > s.maxDispatchMs) s.maxDispatchMs = s.lastDispatchMs;
      }
      break;
    case 'resumed': s.resumed += 1; break;
    case 'warming': s.warming += 1; break;
    case 'limit': s.limit += 1; break;
    case 'succeeded': s.succeeded += 1; break;
    case 'failed': {
      const k = KINDS.includes(extra) ? extra : 'other';
      s.failed += 1;
      s.failKinds[k] += 1;
      s.lastFailKind = k;
      s.lastFailAt = new Date().toISOString();
      break;
    }
    case 'refunded': s.refunded += 1; break;
    case 'selfheal': s.selfHeal += 1; break;
    default: break;
  }
}

export function videoGenStats() {
  return {
    worker: !!String(process.env.PETVIDEO_WORKER_URL || '').trim(),   // 配没配加工厂地址（没配 = 一单都派不出去）
    asked: s.asked, dispatched: s.dispatched, resumed: s.resumed, warming: s.warming, limit: s.limit,
    succeeded: s.succeeded, failed: s.failed, refunded: s.refunded, selfHeal: s.selfHeal,
    failKinds: { ...s.failKinds },
    lastFailAt: s.lastFailAt, lastFailKind: s.lastFailKind,
    lastDispatchMs: s.lastDispatchMs, maxDispatchMs: s.maxDispatchMs,
  };
}

// 只给测试用：计数清零。生产代码不调。
export function _resetVideoStats() { s = fresh(); }

export default { noteVideo, videoGenStats, failKind };
