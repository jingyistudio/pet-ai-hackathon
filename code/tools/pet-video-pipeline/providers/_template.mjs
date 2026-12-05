export async function generateVideo({ env, imagePath, action, outputPath }) {
  if (!env.VIDEO_API_KEY) {
    throw new Error("Missing VIDEO_API_KEY in tools/pet-video-pipeline/.env");
  }

  // Implement only the smallest possible call for one action.
  // Keep API keys in headers/env only. Never write them to output files.
  throw new Error(
    `Provider adapter not implemented yet for action "${action}" with image "${imagePath}" and output "${outputPath}".`
  );
}
