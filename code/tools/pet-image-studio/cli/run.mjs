#!/usr/bin/env node
// 图生图薄 spike:参考照片 + image prompt -> provider 生成形象图 -> 存到 generation-runs/ + 记录。
//
// 用法:
//   node tools/pet-image-studio/cli/run.mjs
//   node tools/pet-image-studio/cli/run.mjs --pet mimi --prompt image-v3.md --inputs "咪咪/正面.jpeg,咪咪/侧面.jpeg,咪咪/特写.jpeg"
//
// Provider 取自 .env 的 IMAGE_PROVIDER(默认 google_gemini);Key 从 .env 读,不写进产物。
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const here = path.dirname(fileURLToPath(import.meta.url));   // tools/pet-image-studio/cli
const toolRoot = path.resolve(here, "..");                   // tools/pet-image-studio
const repoRoot = path.resolve(here, "../../..");             // 仓库根(用于 generation-runs / 输入图)
const envPath = path.join(toolRoot, ".env");

const DEFAULT_INPUTS = ["咪咪/正面.jpeg", "咪咪/侧面.jpeg", "咪咪/特写.jpeg"];

main().catch((error) => {
  console.error(`Image spike failed: ${error.message}`);
  process.exitCode = 1;
});

async function main() {
  const env = await loadEnv(envPath);
  const args = parseArgs(process.argv.slice(2));
  const provider = args.provider || env.IMAGE_PROVIDER || "seedream";   // 中国线定稿 = Seedream
  const pet = args.pet || "mimi";
  const promptFile = args.prompt || "image-cn-v1.md";                   // 定稿口令(双图+身份注入+白底)

  const inputs = (args.inputs ? args.inputs.split(",") : DEFAULT_INPUTS).map((p) => path.resolve(repoRoot, p.trim()));
  for (const p of inputs) await assertReadable(p, `输入图不存在: ${p}`);

  // 🔴 口令一份正本、一个提取器：直接用生产的 lib/prompts.js。
  //   2026-08-09 踩过：试验台自带一份 tools/pet-image-studio/prompts/image-cn-v1.md，
  //   与 lib/prompts/ 那份 md5 完全一样、却用不同的提取器（match 只取第一块 vs matchAll 拼所有块），
  //   同一个文件跑出两条不同的口令（1911 字 vs 2063 字）——"试片通过≠线上一样"的第二次发作。
  //   那份重复的 .md 已删；这里永远读生产正本。
  const { loadPrompt } = await import(pathToFileURL(path.join(repoRoot, "lib/prompts.js")).href);
  const promptPath = path.join(repoRoot, "lib/prompts", promptFile);
  const prompt = await loadPrompt(promptFile);

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.resolve(
    repoRoot,
    args.runDir || path.join(env.SPIKE_OUTPUT_ROOT || "generation-runs", `${ts}-${pet}-${provider}-image`)
  );
  const outputDir = path.join(runDir, "output");
  const outputPath = path.join(outputDir, `${pet}-character_front.png`);
  await mkdir(outputDir, { recursive: true });

  const adapterPath = path.join(here, "providers", `${provider}.mjs`);
  await assertReadable(adapterPath, `Provider adapter 不存在: ${adapterPath}`);
  const adapter = await import(pathToFileURL(adapterPath).href);
  if (typeof adapter.generateImage !== "function") {
    throw new Error(`Provider "${provider}" 必须导出 generateImage()`);
  }

  const startedAt = performance.now();
  // vision/fix 透传给 provider：默认都不开 = 与线上现状逐项一致（见 providers/seedream.mjs 顶部说明）。
  //   --vision      开豆包身份识别（线上是 GEN_VISION_IDENTITY=1，默认没设＝关）
  //   --fix "<中文>" 模拟用户点了「哪里还不够像 TA」；线上那六句正本在 api/genai/image.js 的 FIX_CLAUSES
  const result = await adapter.generateImage({
    env, imagePaths: inputs, prompt, outputPath, runDir,
    model: args.model, vision: args.vision === true, fix: typeof args.fix === "string" ? args.fix : "",
  });
  const latencySeconds = ((performance.now() - startedAt) / 1000).toFixed(2);

  const record = renderRecord({
    provider,
    pet,
    inputs: inputs.map((p) => path.relative(repoRoot, p)),
    promptPath: path.relative(repoRoot, promptPath),
    outputPath: path.relative(repoRoot, result.outputPath || outputPath),
    latencySeconds,
    raw: result.raw,
  });
  await writeFile(path.join(runDir, "result-notes.md"), record, "utf8");

  console.log("图生图完成");
  console.log(`Provider: ${provider}`);
  console.log(`输出: ${path.relative(repoRoot, result.outputPath || outputPath)}`);
  console.log(`记录: ${path.relative(repoRoot, path.join(runDir, "result-notes.md"))}`);
  console.log(`耗时: ${latencySeconds}s`);
}

async function loadEnv(filePath) {
  try {
    const text = await readFile(filePath, "utf8");
    return Object.fromEntries(
      text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => {
          const i = l.indexOf("=");
          return i === -1 ? [l, ""] : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
        })
    );
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw e;
  }
}

function parseArgs(args) {
  const parsed = {};
  for (let i = 0; i < args.length; i += 1) {
    if (!args[i].startsWith("--")) continue;
    const key = args[i].slice(2);
    const next = args[i + 1];
    if (!next || next.startsWith("--")) parsed[key] = true;
    else {
      parsed[key] = next;
      i += 1;
    }
  }
  return parsed;
}

async function assertReadable(filePath, message) {
  try {
    await access(filePath);
  } catch {
    throw new Error(message);
  }
}

// 🔴 这里曾有一个本地 extractPrompt（`match` 只取第一块）——已删。
//   它和生产 lib/prompts.js 的 `matchAll`（拼所有 ```text 块）行为不同，
//   同一个 .md 在试验台和线上跑出两条不同的口令，而两份文件 md5 一模一样，谁都不会怀疑。
//   任何要读口令的地方，一律 `import { loadPrompt } from lib/prompts.js`，别再写第二个提取器。

function renderRecord({ provider, pet, inputs, promptPath, outputPath, latencySeconds, raw }) {
  return `# 图生图 Spike 结果

- 日期: ${new Date().toISOString()}
- Provider: ${provider}
- 宠物: ${pet}
- 输入参考图: ${inputs.map((p) => "`" + p + "`").join(" / ")}
- Prompt: \`${promptPath}\`
- 输出: \`${outputPath}\`
- 耗时: ${latencySeconds}s

## 质量评分(看完填)

| 指标 | 分数(1/3/5) |
|---|---:|
| 像本人 | |
| 风格(高端可爱) | |
| 背景/可抠透明 | |
| 产品可用 | |

## 结论

- 是否可用:
- 是否需要重抽:
- 下一步:

## Raw

\`\`\`json
${JSON.stringify(raw || {}, null, 2)}
\`\`\`
`;
}
