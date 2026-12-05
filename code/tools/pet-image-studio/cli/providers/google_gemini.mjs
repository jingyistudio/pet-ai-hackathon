// Google Gemini (Nano Banana) 图生图 adapter —— 薄 spike,仅用于测试效果。
//
// 流程:参考照片 base64 内联 + prompt -> POST generateContent -> 取回生成图 base64 -> 落盘。
//
// 用 curl 发请求(不用 node fetch):curl 自动走系统/环境代理,在受限网络里也能通;
// API Key 写进临时 curl config 文件(mode 600,用完即删),不进命令行 argv、不进日志。
//
// 必需 .env:GEMINI_API_KEY。可选:IMAGE_MODEL(默认 gemini-2.5-flash-image)。

import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);
const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

export async function generateImage({ env, imagePaths, prompt, outputPath }) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("缺少 GEMINI_API_KEY(填进 tools/pet-image-studio/.env)");
  const model = env.IMAGE_MODEL || "gemini-2.5-flash-image";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const parts = [{ text: prompt }];
  for (const p of imagePaths) {
    const ext = path.extname(p).toLowerCase();
    const data = (await readFile(p)).toString("base64");
    parts.push({ inline_data: { mime_type: MIME[ext] || "image/jpeg", data } });
  }
  const body = JSON.stringify({
    contents: [{ parts }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  });

  const tmpdir = await mkdtemp(path.join(os.tmpdir(), "gemini-"));
  const bodyFile = path.join(tmpdir, "body.json");
  const cfgFile = path.join(tmpdir, "curl.cfg");
  await writeFile(bodyFile, body);
  // key 只在这个 600 权限的临时文件里,用完删除
  await writeFile(
    cfgFile,
    `url = "${url}"\nrequest = "POST"\nheader = "x-goog-api-key: ${apiKey}"\nheader = "Content-Type: application/json"\ndata = "@${bodyFile}"\n`,
    { mode: 0o600 }
  );

  console.log(`[gemini] 调用 ${model}(curl),输入 ${imagePaths.length} 张参考图…`);
  let stdout;
  try {
    ({ stdout } = await execFileP("curl", ["-sS", "--max-time", "180", "-K", cfgFile], {
      maxBuffer: 96 * 1024 * 1024,
    }));
  } finally {
    await rm(tmpdir, { recursive: true, force: true });
  }

  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new Error(`非 JSON 响应: ${String(stdout).slice(0, 400)}`);
  }
  if (json.error) throw new Error(`Gemini 报错: ${json.error.message || JSON.stringify(json.error)}`);

  const candParts = json.candidates?.[0]?.content?.parts || [];
  const imgPart = candParts.find((p) => p.inlineData?.data || p.inline_data?.data);
  if (!imgPart) {
    const textOut = candParts.map((p) => p.text).filter(Boolean).join(" ");
    throw new Error(`响应里没有图片。finishReason=${json.candidates?.[0]?.finishReason}; 模型文字: ${textOut.slice(0, 300) || "(无)"}`);
  }
  const b64 = imgPart.inlineData?.data || imgPart.inline_data?.data;
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, Buffer.from(b64, "base64"));

  return {
    outputPath,
    raw: {
      model,
      finishReason: json.candidates?.[0]?.finishReason,
      usage: json.usageMetadata || null,
      note: "Gemini 2.5 Flash Image 约 $0.039/张;确切扣费看 Google AI Studio 控制台。",
    },
  };
}
