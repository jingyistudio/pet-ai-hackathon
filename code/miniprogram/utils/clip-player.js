//   ① 以前从「点下去」就开始数 10 秒，片子还没下完就在数 → 起身还没做完就被切回呼吸；
//   ② iPhone 微信（WebKit）里同一个网址的动图共用一个播放进度：第一次点从头放（隐藏预加载是透明的、不走进度），
//      第二次点同一个动作，起点就没法预测了。
//   所以：计时从片子真露出来那一刻起、按这一段自己的长度；第二次起换一个「新文件」（本机拷一份、新名字）＝新资源＝从第 0 帧放。
//   本机这条路任何一步不行（下载 / 拷贝 / 显示失败）就退回网址——最坏就是以前的样子，不会空、不会卡。

const DEFAULT_MS = 10000; // 老片子没记长度：bm 片 120 帧 × 83ms ≈ 10 秒
const PREFIX = 'mm-clip-';

// 这一段有多长：后台记了 ms（1–30 秒之间才信）就用它，否则 10 秒
function clipMs(c) {
  const ms = Number(c && c.ms);
  return ms >= 1000 && ms <= 30000 ? Math.round(ms) : DEFAULT_MS;
}

const got = {};      // 网址 → 下到本机的临时文件
const asking = {};   // 网址 → 正在下
let off = false;     // 本机文件这条路在这台手机上不行过 → 这次打开小程序里不再试
let seq = 0;
let last = '';       // 上一次拷出来的文件（拷下一份之前删掉，本机只留一份）
let swept = false;

function fsm() { try { return wx.getFileSystemManager(); } catch (e) { return null; } }
function dir() { return (wx.env && wx.env.USER_DATA_PATH) || ''; }

// 上次打开小程序剩下的拷贝清掉（只认我们自己的前缀）
function sweepOld(fs) {
  if (swept) return;
  swept = true;
  try {
    (fs.readdirSync(dir()) || []).forEach((n) => { if (n.indexOf(PREFIX) === 0) { try { fs.unlinkSync(dir() + '/' + n); } catch (e) {} } });
  } catch (e) {}
}

// 悄悄把这一段下到本机（第一次点的时候顺手下；下好之前照常用网址）
function prefetch(url) {
  if (off || !url || got[url] || asking[url] || !/^https?:\/\//.test(url) || typeof wx.downloadFile !== 'function') return;
  asking[url] = 1;
  wx.downloadFile({
    url,
    success(res) { if (res && res.statusCode === 200 && res.tempFilePath) got[url] = res.tempFilePath; },
    complete() { delete asking[url]; },
  });
}

// 给这一段拷一个新文件，返回本机路径；还没下好 / 这台手机不行 / 拷不了 → 返回 ''（调用方用网址）
function freshCopy(url) {
  const src = got[url];
  if (off || !src) { prefetch(url); return ''; }
  const fs = fsm();
  if (!fs || !dir()) return '';
  sweepOld(fs);
  const ext = (/\.(webp|gif)(\?|#|$)/i.exec(url) || [])[1] || 'webp';
  const dest = dir() + '/' + PREFIX + Date.now().toString(36) + '-' + (++seq) + '.' + ext.toLowerCase();
  try {
    fs.copyFileSync(src, dest);
  } catch (e) {
    return '';
  }
  if (last) { try { fs.unlinkSync(last); } catch (e) {} }
  last = dest;
  return dest;
}

// 本机文件显示失败过：这次打开小程序里不再试（退回网址）
function markBad() { off = true; }

// 是不是我们拷出来的本机文件：按本机目录认（开发者工具里本机目录是 http://usr，不能只看开不开头是 http）
function isLocal(src) {
  if (!src) return false;
  const d = dir();
  return (!!d && src.indexOf(d + '/') === 0) || !/^https?:\/\//.test(src);
}

module.exports = { clipMs, prefetch, freshCopy, markBad, isLocal, DEFAULT_MS };
