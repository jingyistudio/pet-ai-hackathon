import { put } from '@vercel/blob';

export function hasBlobConfig() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

export async function uploadBuffer(path, buffer, contentType) {
  if (!hasBlobConfig()) {
    const err = new Error('Blob storage not configured');
    err.status = 503;
    throw err;
  }
  return put(path, buffer, {
    access: 'public',
    contentType,
    addRandomSuffix: true,
  });
}
