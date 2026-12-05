// lib/genai/rematte.js — 补抠：把「抠图没抠成的白底图」重新抠一次，覆盖回宠物形象。
//
//   抠图整条链路是 fail-open 的（persist.js）——matte 服务缩容到 0 撞冷启动、环境变量丢了、
//   或抠出来不是 AI 结果，都会【保留白底原图】照常存库返回，不报错、不重试、不记账。
//   这个取舍本身对（不然用户等了几十秒一张图都拿不到），错在【没有下半场】：
//   一旦掉下去，那只宠物就【永久】是白方块，除非用户自己再花一次额度重画。
//
// 通则（已写进 PROJECT_STATUS 经验避坑）：**fail-open 必须配一条「事后补救」的路。**
//   只降级不记账＝把问题永久地藏进数据里——用户看得见（白方块），我们看不见（日志会滚掉）。
//
// 一眼诊断靠存储键自带的标记：`genai/img/…-a.png`＝抠成了，`…-raw.png`＝没抠成。
//   （persist.js:40 当初留这个标记就是为了今天，别去掉。）
//
// 两条触发路径，都在本文件里：
//   ① 自愈（默认）：用户打开自己宠物时顺手发现 -raw → 后台补抠 → 下次刷新就是透明的。
//      不需要任何后台配置、不需要定时任务，活跃用户自动排在前面。
//   ② 全量扫（管理员）：GET /api/pets?rematte=sweep — 部署完立刻把存量用户一次修完，
//      不用等他们自己打开。
import { sql } from '../db.js';
import { warmupRembgService } from '../image-rembg.js';

// 白底图的记号（persist.js 存储键规则）。注意必须匹配 `-raw.` 而不是裸 `raw`：
//   用户自己上传的图走 media/upload，键里也可能出现别的词，只有这个后缀是抠图失败的凭据。
const RAW_RE = /-raw\.(png|jpe?g|webp)(\?|#|$)/i;

export function isRawImage(url) {
  return typeof url === 'string' && RAW_RE.test(url);
}

// 补抠节流：同一只宠物 10 分钟内只补一次。
//   为什么要节流：自愈挂在「打开宠物主页」上，用户狂刷新会连开好几发抠图。
//   为什么只用内存不落库：补成功后 URL 就变成 -a 了，天然不会再被选中——
//   真正需要拦的只有「一直补不成」那种，而容器重启后再试几次反而是好事
//   （每次补抠请求本身也在叫醒 matte 服务，越试越容易成）。
const _lastTry = new Map();
const RETRY_WINDOW_MS = 10 * 60 * 1000;

function throttled(petId) {
  const last = _lastTry.get(petId) || 0;
  if (Date.now() - last < RETRY_WINDOW_MS) return true;
  _lastTry.set(petId, Date.now());
  if (_lastTry.size > 500) _lastTry.clear(); // 防内存无限涨；清了最多多补几次，无害
  return false;
}

// 把一张白底图重新抠成透明 PNG 并存成新的 -a 键，返回新 URL；抠不成返回 null。
//
// ⚠️ 故意【不】复用 persistAndMatte：那个函数无论抠没抠成都会往 COS 存一份。
//   补抠是「已经有一份了，只想换成更好的」，抠不成就该【什么都不做】，
//   否则每补一次失败就在 COS 上多堆一张一模一样的白底图。
export async function rematteRawImage(url) {
  if (!process.env.IMAGE_REMBG_URL) return null;
  try {
    const { fetchWithTimeout } = await import('../fetch-timeout.js');
    const storage = (await import('../storage/provider.js')).default;
    const m = await import('../image-matte.js');

    const src = await fetchWithTimeout(url, {}, 20000);
    if (!src.ok) throw new Error(`取原图 HTTP ${src.status}`);
    const buf = Buffer.from(await src.arrayBuffer());

    const cut = await m.matteCharacterImage(buf);
    const tag = (cut && cut.matte) || '';
    // 只接受 AI 抠图结果。内置色键(chroma/flood/hsv)在白底会吃掉浅色/白毛宠物——
    //   那比留着白底更糟（宠物身上被抠出洞），宁可这次不补，等下次服务醒着再说。
    const clean = cut && cut.buffer && cut.buffer.length && !/chroma|flood|hsv/i.test(tag);
    // 与 persist.js 逐条同规则：主结果被拒时用 alt=纯 AI 抠图结果兜一手，别白跑一趟。
    const pick = clean ? cut.buffer : (cut && cut.alt && cut.alt.length ? cut.alt : null);
    if (!pick) {
      console.warn('[补抠] 抠图未成功(tag=', tag, ')，这次不动它:', url);
      return null;
    }
    let out = await m.tightSquareCharacter(pick);
    // 与 persist.js 同一套显示图压缩（≤1280 + PNG 压缩，不量化保全透明软边），保证两条路产物一致
    try {
      const sharp = (await import('sharp')).default;
      out = await sharp(out).resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9 }).toBuffer();
    } catch (e) { console.warn('[补抠] 显示图压缩失败，存未压缩版:', e && e.message); }

    const key = `genai/img/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-a.png`;
    const { url: newUrl } = await storage.put(key, out, { contentType: 'image/png' });
    console.log('[补抠] 成功', url, '→', newUrl);
    return newUrl;
  } catch (e) {
    console.warn('[补抠] 失败(保留原白底图，下次再试):', e && e.message);
    return null;
  }
}

// 补抠一只宠物并写回 image_url。返回是否真的改了。
//
// ⚠️ idle_webp / idle_gif（会动版）不动：那是 petvideo worker 另做的透明素材，
//   跟抠图这条链路无关，白底图问题不影响它。清掉反而会让用户白白丢一次会动版额度。
// ⚠️ 两种形状的 pet 都要吃：
//   · 走 lib/pets.js rowToPet 的（自愈路）→ 字段是 imageUrl / imageUrlRaw（驼峰，且 imageUrl 已 resolve）
//   · 走裸 SQL 的（全量扫路）→ 字段是 image_url（数据库原值，可能是存储键而非 https 地址）
//   踩过：一开始只读 p.image_url，自愈这条路永远拿到 undefined、静默不生效（这类"字段名对不上"
//   的 bug node --check 查不出来，只能靠核对真实返回结构）。
export async function rematteOnePet(pet) {
  if (!pet || !pet.id) return false;
  // 存库原值：WHERE 条件必须拿它比，不能拿 resolve 过的地址比（那样一行也匹配不到）
  const dbUrl = pet.imageUrlRaw || pet.image_url || '';
  if (!isRawImage(dbUrl)) return false;
  if (throttled(pet.id)) return false;
  // 下载用可访问地址：库里存的可能只是存储键，得先 resolve 成真 URL 才 fetch 得到
  let fetchUrl = pet.imageUrl || dbUrl;
  if (!/^https?:/i.test(fetchUrl)) {
    try { fetchUrl = (await import('../pet-media.js')).resolveStoredMediaUrl(dbUrl) || dbUrl; } catch (e) { /* 用原值兜底 */ }
  }
  warmupRembgService(); // 先叫醒（内部 90s 节流，醒着时是空操作）
  const newUrl = await rematteRawImage(fetchUrl);
  if (!newUrl) return false;
  // 条件更新：只在 image_url 还是那张白底图时才覆盖——
  //   补抠要跑几十秒，这期间用户完全可能自己重画/自己传了一张新的，别把人家的新形象顶掉。
  const { rowCount } = await sql`
    UPDATE pets SET image_url = ${newUrl}
    WHERE id = ${pet.id} AND image_url = ${dbUrl}
  `;
  if (rowCount) console.log('[补抠] 已更新宠物形象 pet=', pet.id);
  return !!rowCount;
}

// 自愈入口：给「用户打开自己宠物」那条路用。fire-and-forget，绝不拖慢响应。
//   用户这次看到的还是白底（图已经发出去了），下次刷新就是透明的。
export function selfHealPetsInBackground(pets) {
  try {
    const raws = (pets || []).filter((p) => p && isRawImage(p.imageUrlRaw || p.image_url));
    if (!raws.length) return;
    // 串行补，别把 matte 服务一次打爆（它是单实例缩容到 0 的小服务）
    (async () => {
      for (const p of raws) {
        try { await rematteOnePet(p); } catch (e) { console.warn('[补抠] 单只失败:', e && e.message); }
      }
    })();
  } catch (e) { console.warn('[补抠] 自愈调度失败:', e && e.message); }
}

// 全量扫：部署完立刻把存量用户一次修完，不用等他们自己打开小程序。
//   limit 保守取小值：matte 是单实例小服务，一次几十只已经够跑一阵；跑完再调一次即可。
export async function sweepRawPets(limit = 30) {
  const { rows } = await sql`
    SELECT id, image_url FROM pets
    WHERE image_url LIKE '%-raw.png%' AND status IS DISTINCT FROM 'deleted'
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  let fixed = 0;
  for (const r of rows) {
    try { if (await rematteOnePet(r)) fixed += 1; } catch (e) { console.warn('[补抠/扫] ', e && e.message); }
  }
  return { scanned: rows.length, fixed };
}
