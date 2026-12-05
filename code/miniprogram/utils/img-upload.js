// utils/img-upload.js — 上传前把照片压到「云调用扛得住」的大小【全 App 唯一入口】。
//
//    请求体 base64 超过约 100KB 就会报 cloud.callContainer:fail -606001（system error），
//    照片根本传不上去 —— 而且报错文案不提大小，极易被当成"网络问题/后端挂了"。
//    ⚠️ 只按尺寸缩（如缩到 1280px）【远远不够】：1280px 照片 base64 常有 300–600KB，照样必挂。
//    唯一可靠做法 = 压完【真的去量 base64 长度】，不达标就再降一档，直到低于阈值。
//    （pages/create 的建宠上传早就这么做才一直是好的：384px + >92KB 再降档。本文件把它通用化。）
//    更准的机理（另一窗口 2026-07-26 深挖 + genai/image.js 早有记载）：-606001 是「云通道扛不住又大又慢的请求」
//    —— 请求体大 + 服务端还要把图传去 COS（慢）→ 双重超时。所以【压得足够小】能同时解决两头：包小、传得快。
//    因此这里取保守阈值：宁可牺牲一点清晰度，也要保证「一定传得上去」（先能用，再谈更清晰）。
//
// 用法：compressForUpload(tempFilePath).then(({ dataUrl, ok, b64len }) => ...)
//   · dataUrl = 'data:image/jpeg;base64,...' 可直接交给 /api/media/upload；'' 表示彻底失败
//   · ok=false 表示压到最小档仍超阈值（极罕见），调用方可照常试传或提示用户换一张

const MAX_B64 = 90000; // ~90KB：留出余量（阈值约 100KB，含 JSON 包裹与其它字段）

// 「这是已经传上去的远端地址吗？」——是就不用再压。
// 🔴 坑（2026-07-26 模拟器实测）：**微信开发者工具里，本地文件的路径也长得像网址**——
//    刚选的照片是 `http://tmp/xxx.jpg`、沙箱文件是 `http://usr/xxx.jpg`。
//    只写 /^https?:\/\// 会把它们全判成"已上传"，于是【在开发者工具里压根不压、直接把本地路径当图片地址用】
//    → 换背景/主页照直传报「这张图没读出来」，发动态则存进一个谁也打不开的地址。
//    真机没这个现象(真机是 wxfile://)，所以只在工具里复现 = 极容易被当成"我这台电脑的问题"。
//    ⇒ 判远端时把工具的两个虚拟主机 tmp / usr 排除掉。
function isRemoteUrl(p) {
  return /^https?:\/\//i.test(p || '') && !/^https?:\/\/(tmp|usr)\//i.test(p || '');
}

// 从大到小的档位：先尽量保清晰，量一次不达标再降。宽度是上限，高度由微信按比例算（不变形）。
const STEPS = [
  { w: 1000, q: 62 },
  { w: 820, q: 55 },
  { w: 680, q: 48 },
  { w: 560, q: 42 },
  { w: 440, q: 38 },
  { w: 360, q: 32 },
];

// 压一档 → 返回临时路径（失败返回 ''）。老基础库不认 compressedWidth 时退回只压画质。
function compressOnce(src, width, quality) {
  return new Promise((resolve) => {
    const done = (r) => resolve((r && r.tempFilePath) || '');
    const qualityOnly = () => {
      try { wx.compressImage({ src: src, quality: quality, success: done, fail: () => resolve('') }); }
      catch (e) { resolve(''); }
    };
    try {
      wx.compressImage({ src: src, quality: quality, compressedWidth: width, success: done, fail: qualityOnly });
    } catch (e) { qualityOnly(); }
  });
}

// 读成 base64（失败返回 ''）
function readB64(path) {
  return new Promise((resolve) => {
    if (!path) return resolve('');
    try {
      wx.getFileSystemManager().readFile({
        filePath: path, encoding: 'base64',
        success: (r) => resolve((r && r.data) || ''),
        fail: () => resolve(''),
      });
    } catch (e) { resolve(''); }
  });
}

// 逐档压 + 每档实测 base64 长度，达标即停（尽量保清晰度）。
//   返回 { dataUrl, path, b64len, ok }；dataUrl='' = 彻底失败（调用方应如实报错，别静默丢图）。
function compressForUpload(src, opts) {
  const max = (opts && opts.max) || MAX_B64;
  if (!src) return Promise.resolve({ dataUrl: '', path: '', b64len: 0, ok: false });
  // 已经是远端地址：不是本地文件，交回调用方原样处理（工具里的 http://tmp、http://usr 不算，见 isRemoteUrl）
  if (isRemoteUrl(src)) return Promise.resolve({ dataUrl: '', path: src, b64len: 0, ok: true, remote: true });

  const tryStep = (i, best) => {
    if (i >= STEPS.length) {
      // 所有档位都试过仍超阈值：把最后（最小）那张交出去，标 ok=false 让调用方知道
      return Promise.resolve(best || { dataUrl: '', path: '', b64len: 0, ok: false });
    }
    const s = STEPS[i];
    return compressOnce(src, s.w, s.q).then((path) => {
      if (!path) return tryStep(i + 1, best); // 这一档压不出来 → 试下一档
      return readB64(path).then((b64) => {
        if (!b64) return tryStep(i + 1, best);
        const out = { dataUrl: 'data:image/jpeg;base64,' + b64, path: path, b64len: b64.length, ok: b64.length <= max };
        if (b64.length <= max) return out;   // 达标：就用这张（清晰度尽量高）
        return tryStep(i + 1, out);          // 还是太大 → 再降一档，保留当前作兜底
      });
    });
  };
  return tryStep(0, null);
}

module.exports = { compressForUpload, isRemoteUrl, MAX_B64 };
