//
//   2026-11-16 已换成 5.5 主力 / 5.0 flash 兜底，见 provider.js），
//   视频也一直在找更便宜的模型。以前想试一个新模型只能改代码默认值 / 改云托管环境变量＝全体用户一起换。
//   现在：管理员（ADMIN_OPENIDS）在请求里带 model（出图还能带 size），只换【这一单】；线上用户永远走默认，带了也不认。
//
// 两边口径不一样，是故意的：
//   出图在后台里跑、只有管理员能带 → 认 doubao-seedream-* 这一族（新版本号不用改代码就能试）。
//   视频要派给加工厂，加工厂的接口在公网上 → 只认下面这张白名单（加工厂自己也再查一遍），新模型要加一行、随下次部署。
//
// 只在这里定：默认视频模型、白名单、出图默认尺寸。idle-worker.mjs / gen-skill-set.mjs / provider.js 都从这里拿。

export const SEEDANCE_DEFAULT = 'doubao-seedance-2-0-mini-260615';

// 管理员能换的视频模型（加工厂公网接口也认这张表，不认任意字符串）。
//   2026-11-16 删掉 1.0-pro / 1.0-pro-fast：火山第十批 2026-11-24 14:00 关停（建任务会 400 端点已关），
//   试模型那条路又是故意不兜底的（idle-worker.mjs / skill-job.mjs 传 --fallback-model ''）→ 留着只会让人试出一单硬失败。
//   ⚠️ 这个文件加工厂也打包了：改了要两边一起重新构建（同一次推部署分支就会一起建）。
export const VIDEO_TRIAL_MODELS = [
  SEEDANCE_DEFAULT,
  'doubao-seedance-2-0-fast-260128',
];

export function pickVideoModel(m) {
  const s = String(m || '').trim();
  return VIDEO_TRIAL_MODELS.includes(s) ? s : '';
}

// 出图：doubao-seedream-<版本>（含 5.5 / 5.0 flash / 5.0 pro / 4.5 / 4.0 …）。
export function pickImageModel(m) {
  const s = String(m || '').trim();
  return /^doubao-seedream-[a-z0-9]+(?:-[a-z0-9]+){1,6}$/.test(s) && s.length <= 64 ? s : '';
}

// 尺寸：档位（1K / 1.5K / 2K / 3K / 4K）或「宽x高」。像素范围取各模型并集 [921600, 16777216]，
//   具体某个模型认不认由火山判（管理员试的时候报错就看得见）。5.0 pro：≤261 万像素 ¥0.30 / 张，以上 ¥0.60（2048×2048 在 ¥0.60 那档）。
export function pickImageSize(s) {
  const v = String(s || '').trim();
  if (/^(1K|1\.5K|2K|3K|4K)$/.test(v)) return v;
  const m = v.match(/^(\d{3,4})x(\d{3,4})$/);
  if (!m) return '';
  const px = Number(m[1]) * Number(m[2]);
  return px >= 921600 && px <= 16777216 ? v : '';
}

// 每个出图模型用多大尺寸——线上出图阶梯（provider.js）和管理员没带 size 时都按这里，尺寸跟着【模型】走、不跟着主力 / 兜底的位置走：
//   5.5 → 1536²：官方按像素分档，1.5K ¥0.13（+ 参考图 ¥0.05）vs 2K ¥0.23；11-16 实测 1536 18–24 秒、像不像够用。
//   4.0 → 1024²（下线前的老兜底尺寸，留着无害）。
//   其余（5.0 flash / 5.0 pro / 4.5 …）→ 2048²：flash 2K 和 1.5K 同价 ¥0.12，没必要缩。
export function defaultImageSize(model) {
  const m = String(model || '');
  if (/seedream-5-5(?:-|$)/.test(m)) return '1536x1536';
  if (/seedream-4-0/.test(m)) return '1024x1024';
  return '2048x2048';
}

/**
 * 从请求 body 里取管理员要换的模型。不是管理员 → 一律空（带了也不认，线上用户永远走默认）。
 * 返回 { model, size, bad }：bad＝管理员带了但不认识（调用方回 400 告诉他，别默默用默认模型出、让人以为试的是新模型）。
 */
export function adminImageChoice(body, isAdmin) {
  if (!isAdmin || !body || (body.model == null && body.size == null)) return { model: '', size: '', bad: '' };
  const model = body.model == null ? '' : pickImageModel(body.model);
  const size = body.size == null ? '' : pickImageSize(body.size);
  if (body.model != null && !model) return { model: '', size: '', bad: 'model' };
  if (body.size != null && !size) return { model: '', size: '', bad: 'size' };
  return { model, size: size || (model ? defaultImageSize(model) : ''), bad: '' };
}

export function adminVideoChoice(body, isAdmin) {
  if (!isAdmin || !body || body.model == null) return { model: '', bad: '' };
  const model = pickVideoModel(body.model);
  return model ? { model, bad: '' } : { model: '', bad: 'model' };
}
