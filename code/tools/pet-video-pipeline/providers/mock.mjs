import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";

const demoVideos = {
  idle: "assets/mimi-idle.webm",
  nuzzle: "assets/mimi-nuzzle.webm",
  bounce: "assets/mimi-bounce.webm",
  tilt: "assets/mimi-tilt.webm",
};

export async function generateVideo({ action, outputPath }) {
  const source = demoVideos[action];
  if (!source) {
    throw new Error(`Mock provider does not know action "${action}".`);
  }

  await mkdir(path.dirname(outputPath), { recursive: true });
  await copyFile(source, outputPath);

  return {
    outputPath,
    providerJobId: `mock-${action}`,
    cost: 0,
    raw: {
      source,
      note: "Mock provider copied an existing local demo video. No API call was made.",
    },
  };
}
