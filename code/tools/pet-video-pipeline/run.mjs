#!/usr/bin/env node
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const here = path.dirname(fileURLToPath(import.meta.url));   // tools/pet-video-pipeline
const repoRoot = path.resolve(here, "../..");                // 仓库根(用于 generation-runs / 输入图)
const envPath = path.join(here, ".env");

const promptFiles = {
  idle: "video-idle-v3.md",
  nuzzle: "video-nuzzle-v3.md",
  bounce: "video-bounce-v3.md",
  tilt: "video-tilt-v3.md",
};

main().catch((error) => {
  console.error(`Spike failed: ${error.message}`);
  process.exitCode = 1;
});

async function main() {
  const env = await loadEnv(envPath);
  const args = parseArgs(process.argv.slice(2));
  const provider = args.provider || env.VIDEO_PROVIDER || "mock";
  const action = args.action || env.SPIKE_ACTION || "idle";
  const imagePath = path.resolve(repoRoot, args.image || env.SPIKE_IMAGE_PATH || "assets/mimi.png");

  if (!promptFiles[action]) {
    throw new Error(`Unknown action "${action}". Use one of: ${Object.keys(promptFiles).join(", ")}`);
  }

  await assertReadable(imagePath, `Image not found: ${imagePath}`);

  const promptPath = path.join(here, "prompts", promptFiles[action]);
  const prompt = await readFile(promptPath, "utf8");
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const petName = args.pet || "mimi";
  const runDir = path.resolve(
    repoRoot,
    args.runDir || path.join(env.SPIKE_OUTPUT_ROOT || "generation-runs", `${timestamp}-${petName}-${provider}-${action}`)
  );
  const outputDir = path.join(runDir, "output");
  const recordPath = path.join(runDir, "result-notes.md");
  const outputPath = path.join(outputDir, `${petName}-${action}.webm`);

  await mkdir(outputDir, { recursive: true });

  const adapterPath = path.join(here, "providers", `${provider}.mjs`);
  await assertReadable(adapterPath, `Provider adapter not found: ${adapterPath}`);
  const adapter = await import(pathToFileURL(adapterPath).href);

  if (typeof adapter.generateVideo !== "function") {
    throw new Error(`Provider adapter "${provider}" must export generateVideo().`);
  }

  const startedAt = performance.now();
  const result = await adapter.generateVideo({
    env,
    imagePath,
    prompt,
    action,
    outputPath,
    runDir,
  });
  const latencySeconds = ((performance.now() - startedAt) / 1000).toFixed(2);

  const record = renderRecord({
    provider,
    action,
    imagePath: path.relative(repoRoot, imagePath),
    promptPath: path.relative(repoRoot, promptPath),
    outputPath: path.relative(repoRoot, result.outputPath || outputPath),
    latencySeconds,
    cost: result.cost,
    providerJobId: result.providerJobId,
    raw: result.raw,
  });

  await writeFile(recordPath, record, "utf8");

  console.log("Spike complete");
  console.log(`Provider: ${provider}`);
  console.log(`Action: ${action}`);
  console.log(`Output: ${path.relative(repoRoot, result.outputPath || outputPath)}`);
  console.log(`Record: ${path.relative(repoRoot, recordPath)}`);
}

async function loadEnv(filePath) {
  try {
    const text = await readFile(filePath, "utf8");
    return Object.fromEntries(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => {
          const index = line.indexOf("=");
          if (index === -1) return [line, ""];
          return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
        })
    );
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

function parseArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = args[index + 1];
    if (!next || next.startsWith("--")) {
      parsed[key] = true;
    } else {
      parsed[key] = next;
      index += 1;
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

function renderRecord({ provider, action, imagePath, promptPath, outputPath, latencySeconds, cost, providerJobId, raw }) {
  return `# Thin API Spike Result

- Date: ${new Date().toISOString()}
- Provider: ${provider}
- Action: ${action}
- Input image: \`${imagePath}\`
- Prompt: \`${promptPath}\`
- Output: \`${outputPath}\`
- Latency: ${latencySeconds}s
- Cost: ${cost ?? "待补"}
- Provider job id: ${providerJobId || "无"}

## Quality Scores

Fill these after watching the output.

| Metric | Score |
|---|---:|
| 像本人 | |
| 动作自然 | |
| 身份稳定 | |
| 循环/切换 | |
| 产品可用 | |

## Notes

- 是否可用:
- 是否需要重抽:
- 失败/漂移原因:
- 下一步:

## Raw Provider Response

\`\`\`json
${JSON.stringify(redact(raw || {}), null, 2)}
\`\`\`
`;
}

function redact(value) {
  const text = JSON.stringify(value);
  if (!text) return value;
  return JSON.parse(text.replace(/sk-[a-zA-Z0-9_-]+/g, "sk-REDACTED"));
}
