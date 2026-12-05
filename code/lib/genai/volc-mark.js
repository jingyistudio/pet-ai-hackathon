// lib/genai/volc-mark.js — 火山右下角「AI 生成」可见水印：只【数】成品里有几张可能看得见，绝不改一个像素（2026-11-16）
//
// 起因：出图请求带 watermark:true（provider.js requestSeedream），火山在原图右下角画一块浅色圆角框 +「AI生成」。
//   白底上的那部分抠图时跟着背景一起去掉；宠物尾巴 / 爪子伸进右下角时，压在毛上的那部分会留在成品里——
//   11-16 比图：线上 4.5 出的五仁尾巴上留着半个框，5.5 一道细线，flash 那几张没看到。
//
//   2026-11-16 盘点（小程序只读核对，行号按部署线 1d4a6bff）：
//   ① App 里展示：有标的——候选页 candidate.wxml:20、宠物主页舞台 pet.wxml:176（有形象才显示）、朋友主页 visitor.wxml:111
//      （官方伙伴不显示）、广场 / 动态详情 / 日常 / 朋友主页那条动态（feed-panel.wxml:40、post.wxml:35、pet-daily.wxml:16、
//      visitor.wxml:276，含 AI 形象的帖才显示）。没有标的——照护卡舞台 care.wxml:70、名片夹 social.wxml:124、
//      领取页 claim.wxml:48/75、分享页 share.wxml:17 等。
//   ② 分享卡：宠物主页 / 朋友主页 / 候选页 / 含 AI 图的动态封面留空＝微信截当前页，页面上的标跟着走（pet-page.js:711、
//      visitor.js:1225、post.js:504）。但照护卡 care.js:448、问候 inbox.js:425、名片夹 social.js:655/683、广场 feed.js:65
//      （动态第一张图）、发完动态 post-new.js:590、问问 TA assistant.js:398 都直接拿宠物形象原图当封面——那张图上没有我们的标。
//   ③ 能存到手机里的图：主页「存图」onSave（pet-page.js:4134）现在没挂入口；但动态图点开是 wx.previewImage
//      （post.js:211、visitor.js:525/534、pet-daily.js:109），长按就能保存，含 AI 形象的动态存下来的那张图上没有任何标。
//   隐式标识：火山原图里有 C2PA 元数据（2026-08-30 存的 4.x 原图 cat_erbing 里查到 c2pa / jumb 段），
//      但 persist.js 一路 sharp / PIL 重新编码（抠图服务收的是 sharp 转的 JPEG、回来的 PNG 再经 refineAlphaEdges /
//      tightSquareCharacter / 压到 1280），存进桶的 -a.png / -raw.png 里已经没有任何元数据（11-16 成品实测没有 c2pa / AIGC 段）。
//   → 我们自己的标在 ② ③ 和 ① 的一部分里都不保证在，所以火山那块【不能抹】；压在毛上的那一块是合规的代价，不是 bug。
//   真正的解法在出图那一头（让尾巴别伸进右下角）——要改口令，按「画风不动」的规矩只提方案不实现（见部署说明）。
//
// 这个文件只做一件事：抠完、裁边之前（宠物还在原图的位置上）看一眼右下角那块有没有宠物，数一下，挂到 /healthz 的 img.mark。
//   用途：上线后看新模型多久压一次角，决定值不值得改口令。读不出来就跳过，绝不影响出图。
//
// 水印位置（相对原图宽高，2026-11-16 在 5 张 4.x 原图上量的：1024² 两张、2048² 三张，位置按比例不变）：
//   框大约在 x 81%–96%、y 90.5%–96%。下面的框四周各放宽一点点。5.5 / flash 原图没拿到，上线后对一张原图再核一次。
export const VOLC_MARK_BOX = { x0: 0.80, y0: 0.895, x1: 0.97, y1: 0.97 };
// 框里不透明（alpha ≥ 128）的像素占到这么多，就算「宠物压到了水印」。浅色水印本身被抠图留下的半透明残影不算。
const OPAQUE = 128;
const OVERLAP_MIN = 0.01;

const stats = { checked: 0, overlap: 0, errors: 0, lastAt: '' };

/**
 * 看抠好的图（还没裁边、和原图同比例）右下角水印那块有多少宠物。
 * @returns {Promise<{ratio:number, overlap:boolean}|null>} 图没有透明通道（没抠成）→ null（判断不了）
 */
export async function volcMarkOverlap(buf) {
  const sharp = (await import('sharp')).default;
  const meta = await sharp(buf).metadata();
  const w = meta.width || 0;
  const h = meta.height || 0;
  if (!w || !h || !meta.hasAlpha) return null;
  const left = Math.floor(w * VOLC_MARK_BOX.x0);
  const top = Math.floor(h * VOLC_MARK_BOX.y0);
  const width = Math.max(1, Math.ceil(w * VOLC_MARK_BOX.x1) - left);
  const height = Math.max(1, Math.ceil(h * VOLC_MARK_BOX.y1) - top);
  const { data, info } = await sharp(buf)
    .extract({ left, top, width: Math.min(width, w - left), height: Math.min(height, h - top) })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  let n = 0;
  let total = 0;
  for (let i = ch - 1; i < data.length; i += ch) { total += 1; if (data[i] >= OPAQUE) n += 1; }
  const ratio = total ? n / total : 0;
  return { ratio: Math.round(ratio * 1000) / 1000, overlap: ratio >= OVERLAP_MIN };
}

/** 数一下（persist.js 抠完、裁边之前调）。永不抛错、永不改图；判断不了就不算。 */
export async function noteVolcMark(buf) {
  try {
    const r = await volcMarkOverlap(buf);
    if (!r) return null;
    stats.checked += 1;
    if (r.overlap) { stats.overlap += 1; stats.lastAt = new Date().toISOString().slice(0, 19); }
    return r;
  } catch (e) {
    stats.errors += 1;
    return null;
  }
}

// /healthz img.mark：只有个数和时间。
export function volcMarkStats() { return { ...stats }; }
export function _resetVolcMark() { stats.checked = 0; stats.overlap = 0; stats.errors = 0; stats.lastAt = ''; }
