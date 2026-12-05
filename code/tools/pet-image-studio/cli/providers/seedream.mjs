// 火山方舟 Seedream 图生图 adapter —— 中国线【与生产同源】
// 流程：① 豆包 vision 找「记忆点」(开关，默认关＝与线上一致) → ② 注入三个占位符
//        → ③ Seedream 4.5 【单图】@2048 白底 → ④ BiRefNet(rembg_soft.py) 抠图 → 透明居中 PNG。
//
// 🔴 本文件是 `lib/genai/provider.js` 的 `generateImageCnV1` 的【本地镜像】，必须逐项一致。
//    一旦分叉，本地跑出来的东西就不能给线上背书 —— 而且没有任何报错会提示你分叉了。
//    2026-08-12 对账修回三处（分叉了整整两天，本地质量一直低于线上）：
//      ① 还在传第二张画风样板图(参考/style_ref.png) → 那是 08-10 认定的「不像我家宠物」头号真凶，生产早已删；
//      ② 只替换 {{IDENTITY}} 一个占位符 → {{SIGNATURE}}、{{FIX}} 被当【字面量字符串】原样发给画图模型；
//      ③ vision 还在用旧问法(问品种/毛色/胖瘦) → 那正是把模型推向「品种模板」的问法，生产 08-10 已改。
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(here, "../..");          // tools/pet-image-studio

// ⚠️ 以下四个常量是 `lib/genai/provider.js` 的第二份副本，改一处必须改另一处。
//    （不 import 生产文件是因为它一加载就读 process.env 并拉起 fetch 超时层，试验台不需要那套。）

// vision 关着 / 失败时的通用身份句。⚠️ 它对所有宠物【逐字相同】——也就是说
// vision 关着的时候，文字侧的个体信息为零，模型只剩一张照片 + 它自己的品种先验。
const GENERIC_IDENTITY = "保持照片中这只宠物真实的物种/品种/毛色花纹/体型胖瘦/毛长/眼鼻耳特征";

// vision 关着时的「记忆点」兜底：绝不留空（留空 = 等于把这条保真指令删掉）。
const SIGNATURE_FALLBACK =
  "【这一只的记忆点(必须画对)】：以毛色分界线的实际走向为准——白色与深色的交界经过面部、胸口与四肢的具体位置，" +
  "逐处对照参考图，保持它天然的不规则与左右不对称。";

// 豆包 vision 识别口令（= provider.js 的 DESCRIBE = image-cn-v1.md 的 ```vision 块，三份必须同时改）。
//   2026-08-10 改问法：旧版问「物种/品种/毛色/毛长/眼色/鼻色/耳形/胖瘦」，答出来的是【品种标准描述】——
//   52 条历史记录里 42 条含品种名、0 条含任何个体独有特征，那正是把模型推向品种模板的东西。
//   肖像的相似度不来自"每个部位都画到八成准"，来自"把偏离品种平均最大的那一两处画对"。
const DESCRIBE =
  "请仔细观察这张宠物照片，找出【最能让主人一眼认出是自己家这一只、而不是同品种其他个体】的 1-2 个特征，按显眼程度排序。" +
  "优先寻找：左右不对称的斑块与花纹分界线的走向；独有的色斑（鼻头、眼周、脚趾、尾尖、下巴）；耳朵的形状、缺口或折角；" +
  "异色瞳或虹膜里的杂色；毛发走向异常（一撮翘毛、旋、分缝）；轮廓上的特殊处（断尾、卷尾、短腿、垂耳、单侧疤痕）。" +
  "对每一个特征，用一句话写清三件事：它是什么、它长在身上的哪个位置（用左右和部位描述，例如「右眼上方」「左前腿外侧从肘到腕」「鼻梁偏左」）、" +
  "它有多大（相对该部位的比例）。只输出这 1-2 句，不要写品种名，不要写「可爱」「漂亮」这类评价，不要换行。";

async function dataUrl(sharp, src) {
  const buf = await sharp(src).rotate().resize(1024, 1024, { fit: "inside" }).jpeg({ quality: 92 }).toBuffer();
  return "data:image/jpeg;base64," + buf.toString("base64");
}

// vision: true → 开身份识别（等价于线上 GEN_VISION_IDENTITY=1）。默认跟随 .env，两者都没有＝关＝与线上现状一致。
// fix:  「哪里还不够像 TA」那一句中文。线上由 api/genai/image.js 的 FIX_CLAUSES 按 id 白名单查表得到，
//        试验台只做原样透传，方便手工试某一句；不点 chip＝空串，也是线上的默认路径。
export async function generateImage({ env, imagePaths, prompt, outputPath, runDir, model, vision, fix }) {
  const KEY = env.ARK_API_KEY;
  const BASE = env.ARK_BASE_URL || "https://ark.cn-beijing.volces.com/api/v3";
  if (!KEY) throw new Error("缺少 ARK_API_KEY(填进 tools/pet-image-studio/.env)");
  const SEEDREAM = model || env.ARK_MODEL_SEEDREAM_45 || "doubao-seedream-4-5-251128";   // --model 可切 4.5/4.0/5.0-lite
  // 2026-09-13 修（并入 caa5f47）：'doubao-1.5-vision-pro' 这个 id 在方舟根本不存在（08-12 实测 404），旧默认值等于每次白花一次调用。
  //   与线上 lib/validate-photo.js / lib/genai/provider.js 同一个默认值。本文件只是本机出图工具，不部署。
  const VISION = env.ARK_MODEL_VISION || "doubao-seed-2-0-mini-260428";
  const GEN_VISION = vision === true || env.GEN_VISION_IDENTITY === "1";
  const H = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
  const sharp = (await import("sharp")).default;

  const frontUrl = await dataUrl(sharp, imagePaths[0]);

  // ① 豆包 vision 找「记忆点」。默认【关】——线上 GEN_VISION_IDENTITY 未设，实际就是关的；
  //    这里跟着关，本地跑出来的才等于用户真正拿到的。想试开的效果：--vision。
  let identity = GENERIC_IDENTITY;
  if (GEN_VISION) {
    console.log(`[seedream] ① 豆包 vision 找记忆点(${VISION})…`);
    try {
      const vr = await fetch(`${BASE}/chat/completions`, {
        method: "POST", headers: H,
        body: JSON.stringify({ model: VISION, temperature: 0.2, max_tokens: 200,
          messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: frontUrl } }, { type: "text", text: DESCRIBE }] }] }),
      });
      const vj = await vr.json().catch(() => ({}));
      const id = String(vj?.choices?.[0]?.message?.content || "").trim().replace(/\s+/g, "");
      if (vr.ok && id) identity = id;
      else console.warn("[seedream]   vision 失败，用通用身份:", vj?.error?.message || vr.status);
    } catch (e) { console.warn("[seedream]   vision 异常，用通用身份:", e && e.message); }
    console.log(`[seedream]   记忆点: ${identity}`);
  } else {
    console.log("[seedream] ① vision【关】(与线上现状一致；--vision 或 .env GEN_VISION_IDENTITY=1 可开)");
  }

  // ② 注入三个占位符。⚠️ 三个都必须替换 —— 漏掉的那个会以【字面量 {{XXX}}】原样发给画图模型。
  //    {{IDENTITY}}  = vision 识别（关着时＝通用兜底句）
  //    {{SIGNATURE}} = 这一只的「记忆点」，vision 关着时用兜底句，【绝不留空】
  //    {{FIX}}       = 用户点的「哪里还不够像 TA」（没点＝空串）
  const signature = GEN_VISION && identity !== GENERIC_IDENTITY
    ? `【这一只的记忆点(必须画对)】：${identity}。以上特征必须在成品里清晰可见，位置、形状与大小都和参考图一致，并保持它原本的不规则与左右不对称——不要把它挪到更好看的位置、不要改成对称、不要缩小或省略、不要"修干净"。`
    : SIGNATURE_FALLBACK;
  const finalPrompt = prompt
    .replace(/\{\{IDENTITY\}\}/g, identity)
    .replace(/\{\{SIGNATURE\}\}/g, signature)
    .replace(/\{\{FIX\}\}/g, fix || "");
  const leftover = finalPrompt.match(/\{\{[A-Z_]+\}\}/g);
  if (leftover) throw new Error(`口令里还有没替换的占位符 ${[...new Set(leftover)].join(" ")}——会被当字面量发给模型，先补上再跑`);

  // ③ Seedream 4.5 【单图】@2048 白底
  const size = /4-0|4\.0/.test(SEEDREAM) ? "1024x1024" : "2048x2048";
  console.log(`[seedream] ② ${SEEDREAM} 单图(只传宠物照)@${size} 白底 修正=${(fix || "无").slice(0, 16)}…`);
  const t0 = Date.now();
  const r = await fetch(`${BASE}/images/generations`, {
    method: "POST", headers: H,
    // 🔴 只传【一张】图 = 用户的宠物照（对齐生产 lib/genai/provider.js:150，2026-08-10 改）。
    //   原来还传第二张「画风样板图」(参考/style_ref.png)——那是**一只有具体身份的橘白猫**：
    //   白胸兜、四只白袜、橘虎斑，会顺着图像通道流到目标宠物身上。实测 terry（深棕胖虎斑）
    //   在双图下恒被画成浅橘瘦猫，去掉样板图后颜色与胖瘦当场都对了；画风没塌（仍是干净 3D 卡通）。
    //   ⚠️ 别再加回来。要统一画风只能靠口令的文字描述，不能靠喂一只别人家的动物当范本。
    body: JSON.stringify({ model: SEEDREAM, prompt: finalPrompt, image: [frontUrl], size, response_format: "url", watermark: true }),
  });
  const j = await r.json();
  const url = j?.data?.[0]?.url;
  if (!url) throw new Error("Seedream 失败: " + (j?.error?.message || r.status));
  const dir = runDir || path.dirname(outputPath);
  await mkdir(dir, { recursive: true });
  const raw = path.join(dir, "_白底原图.png");
  await writeFile(raw, Buffer.from(await (await fetch(url)).arrayBuffer()));
  // 🔴 实际发出去的口令【全文】必须落盘（手册 §11 坑 6）：result-notes.md 只记了口令文件路径，
  //   而那个文件一直在改 —— 两周后就对不上账，历史那批评分表就是这么全部作废的。
  await writeFile(path.join(dir, "_实际发出的口令.txt"), finalPrompt, "utf8");
  console.log(`[seedream]   ✓ 生成 ${((Date.now() - t0) / 1000).toFixed(1)}s, ${j?.usage?.total_tokens} tok`);

  // ④ BiRefNet 抠图 → 透明居中
  console.log(`[seedream] ③ BiRefNet 抠图(rembg_soft.py)…`);
  try {
    execSync(`python3 ${JSON.stringify(path.join(toolRoot, "keying/rembg_soft.py"))} ${JSON.stringify(raw)} ${JSON.stringify(outputPath)} 0.5`, { stdio: "inherit" });
  } catch (e) {
    console.warn(`[seedream] ⚠️ 抠图失败(需 BiRefNet 模型 ~1GB @ ~/.u2net/)，保留白底原图: ${e.message}`);
    await writeFile(outputPath, await readFile(raw));
  }
  return { outputPath, providerJobId: j?.id, raw: { model: SEEDREAM, vision: GEN_VISION ? VISION : "关", identity, signature, fix: fix || "", images: 1, size, tokens: j?.usage?.total_tokens } };
}
