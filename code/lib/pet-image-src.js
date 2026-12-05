//
// 为什么：加工厂（moodmold-petvideo）的接口在公网上、没有鉴权。/skill、/regif 早就只认我们桶里 pets/ 下的东西，
//
//   genai/img/…   出图 + 抠图后落的形象图（lib/genai/persist.js、rematte.js、uncover-labels）——绝大多数宠物（豆豆 / 722 / 毛肚）
//   pets/…        主人自己传的形象（图图 pets/<petId>/generated_image-….png）
//   provision/…   商家录入台给预置宠物传的图（api/admin/pet-provision.js）
//   后缀 png / jpg / jpeg / webp；路径里有 private（私密照片目录）、.. 、网址带的参数一律不认 / 去掉。
// ⚠️ 不认的：火山出图的 24 小时临时网址（落桶失败时 persist.js 会退回它，本来过一天也就失效了）、老的官方样品图（不在我们桶里）。
//   被拒的单后台当场退名额、回 source_not_supported（api/genai/video.js），前端照旧说「这次没能开始」，不会一直「在醒」。
// 只用标准库：加工厂镜像里也直接 import。

const PREFIX = /^(?:pets|genai\/img|provision)\/[A-Za-z0-9/_.-]+\.(?:png|jpe?g|webp)$/i;

export function ourPetImage(src, env = process.env) {
  let u;
  try { u = new URL(String(src || '')); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  const base = String(env.STORAGE_COS_PUBLIC_BASE || '').trim().replace(/\/$/, '');
  const bucket = String(env.STORAGE_COS_BUCKET || '').trim();
  let baseOrigin = '';
  try { baseOrigin = base ? new URL(base).origin : ''; } catch (e) { baseOrigin = ''; }
  const ours = (baseOrigin && u.origin === baseOrigin) || (bucket && u.hostname.startsWith(bucket + '.cos.'));
  if (!ours) return null;
  let key = '';
  try { key = decodeURIComponent(u.pathname.replace(/^\//, '')); } catch (e) { return null; }
  if (!PREFIX.test(key) || key.includes('..') || /(^|\/)private(\/|$)/i.test(key)) return null;
  return u.origin + u.pathname;
}

export default { ourPetImage };
