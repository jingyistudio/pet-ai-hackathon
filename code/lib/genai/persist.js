// lib/genai/persist.js — 出图结果落稳定存储（原在 api/genai/image.js 内，2026-07-28 原样抽出）。
// 抽出原因：商家交宠录入(T-HANDOFF)要在服务端为预置宠物出图并落库，需要复用同一条持久化链路，
//   绝不另写一份（否则抠图/压缩/存储键规则会分叉）。行为与抽出前逐字一致。
import { fetchWithTimeout } from '../fetch-timeout.js';
import { noteVolcMark } from './volc-mark.js';
import { noteImgTiming } from './img-timing.js';

// 火山临时出图 URL → 落稳定存储(COS) + 可选抠透明背景(IMAGE_REMBG_URL)，返回稳定 URL。
// 受 STORAGE_PERSIST_GENAI=1 控制；任一步失败都回退到上一步可用 URL，绝不阻断出图。【同步/异步/录入三路共用】。
export async function persistAndMatte(rawUrl, mock) {
  if (mock || !rawUrl || process.env.STORAGE_PERSIST_GENAI !== '1') return rawUrl;
  try {
    const storage = (await import('../storage/provider.js')).default;
    const src = await fetchWithTimeout(rawUrl, {}, 15000);
    let buf = Buffer.from(await src.arrayBuffer());
    let contentType = src.headers.get('content-type') || 'image/png';
    // 去背景抠图 → 透明 PNG。【白底图必须用 AI 抠图(BiRefNet via IMAGE_REMBG_URL)】——内置色键漫填在白底会吃掉浅色/白毛宠物(实测)。
    //   未配 IMAGE_REMBG_URL → 跳过抠图(fail-open，保留白底图，待部署 BiRefNet 后自动生效)；只接受 AI(rembg)结果，不用内置 chroma。
    let matted = false; // 存储键带标记(-a=透明/-raw=白底)：以后从图 URL 一眼判别抠图走没走成，不用翻日志
    if (process.env.IMAGE_REMBG_URL) {
      try {
        const m = await import('../image-matte.js');
        const tMatte = Date.now();
        const cut = await m.matteCharacterImage(buf);
        noteImgTiming('matte', Date.now() - tMatte); // 含 matte 服务冷启动的等待 / 重试 → /healthz img.ms.matte（2026-11-16）
        const tag = (cut && cut.matte) || '';
        const clean = cut && cut.buffer && cut.buffer.length && !/chroma|flood|hsv/i.test(tag);
        // 主结果被拒(色键版会吃掉浅色/白毛宠物)时，退而求其次用 alt=纯 AI 抠图结果，
        //   而不是一路掉到白底方块。一张边缘不够干净的 AI 抠图，远好过一块白砖。见 image-matte.js 同处注释。
        const pick = clean ? cut.buffer : (cut && cut.alt && cut.alt.length ? cut.alt : null);
        if (pick) {
          // 裁边之前（宠物还在原图的位置上）数一下：宠物有没有压到火山右下角那块「AI 生成」（压到了，毛上那部分会留在成品里）。
          //   只计数挂 /healthz img.mark，不改图、不抛错（2026-11-16 · 为什么不抹掉见 volc-mark.js 抬头）。
          const vm = await noteVolcMark(pick);
          if (vm && vm.overlap) console.warn(`[genai] 宠物压到了火山右下角「AI 生成」（占那块 ${Math.round(vm.ratio * 100)}%），成品上可能看得见一部分`);
          buf = await m.tightSquareCharacter(pick); contentType = 'image/png'; matted = true;
          console.log('[genai] 抠图完成 tag=', clean ? tag : `${cut.altMatte || 'rembg'}(边缘不足,用纯AI版)`);
        } else if (tag) console.error('[genai] ⚠️ 抠图非 AI 结果(', tag, ')，降级白底原图'); // error 级：别让降级淹没在日志里
      } catch (e) { console.error('[genai] ⚠️ 抠图失败，降级白底原图(查 IMAGE_REMBG_URL/SECRET/matte服务):', e && e.message); }
    } else {
      console.error('[genai] ⚠️ IMAGE_REMBG_URL 未配置，跳过抠图=白底图(云托管环境变量丢了?)');
    }
    //   两个叠在右下角显脏。改为只留 App 界面显式标 + provider.js 照旧 watermark:true。
    //   ⚠️ 2026-11-16 更正：watermark:true 是火山画在右下角【看得见】的「AI 生成」（不是隐式水印）；火山原图里的 C2PA 元数据
    //   经过这里的重新编码已经没有了（sharp 默认不带元数据）。详见 lib/genai/volc-mark.js 抬头。
    // 显示用大图压小：抠图后是 ~2-3MB 透明 PNG，候选页/宠物房从 COS 加载要数秒(期间空白)。
    //   缩到 ≤1280 + PNG 压缩(不量化、保全透明软边) → 体积减半多，手机显示足够清晰、加载快。
    try {
      const sharp = (await import('sharp')).default;
      buf = await sharp(buf).resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9 }).toBuffer();
      contentType = 'image/png';
    } catch (e) { console.warn('[genai/image] 显示图压缩失败，存原图:', e && e.message); }
    const key = `genai/img/${Date.now()}-${Math.random().toString(36).slice(2, 8)}${matted ? '-a' : '-raw'}.png`;
    return (await storage.put(key, buf, { contentType })).url;
  } catch (e) { console.warn('[genai/image] 持久化失败，回退临时 URL：', e && e.message); return rawUrl; }
}
