import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** @type {Record<string, string> | null} */
let cachedUrls = null;

export function loadBlobUrls() {
  if (cachedUrls) return cachedUrls;
  const path = join(__dirname, 'blob-urls.json');
  if (existsSync(path)) {
    try {
      cachedUrls = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      cachedUrls = {};
    }
  } else {
    cachedUrls = {};
  }
  return cachedUrls;
}

/** Resolve a manifest key (e.g. `mimi.avatar`) to a public Blob URL. */
export function blobUrl(key, fallback = null) {
  const urls = loadBlobUrls();
  if (urls[key]) return urls[key];
  const base = (process.env.MOODMOLD_BLOB_BASE || '').replace(/\/$/, '');
  const blobPath = MANIFEST_BY_KEY[key]?.blob;
  if (base && blobPath) return `${base}/${blobPath}`;
  return fallback;
}

export const UPLOAD_MANIFEST = [
  { key: 'mimi.avatar', local: 'assets/mimi.png', blob: 'pets/mimi/avatar.png', mime: 'image/png' },
  { key: 'mimi.videos.idle', local: 'assets/mimi-idle.webm', blob: 'pets/mimi/idle.webm', mime: 'video/webm' },
  { key: 'mimi.videos.nuzzle', local: 'assets/mimi-nuzzle.webm', blob: 'pets/mimi/nuzzle.webm', mime: 'video/webm' },
  { key: 'mimi.videos.bounce', local: 'assets/mimi-bounce.webm', blob: 'pets/mimi/bounce.webm', mime: 'video/webm' },
  { key: 'mimi.videos.tilt', local: 'assets/mimi-tilt.webm', blob: 'pets/mimi/tilt.webm', mime: 'video/webm' },
  { key: 'mimi.videoFallback.idle', local: 'assets/mimi-idle.mov', blob: 'pets/mimi/idle.mov', mime: 'video/quicktime' },
  { key: 'mimi.videoFallback.nuzzle', local: 'assets/mimi-nuzzle.mov', blob: 'pets/mimi/nuzzle.mov', mime: 'video/quicktime' },
  { key: 'mimi.videoFallback.bounce', local: 'assets/mimi-bounce.mov', blob: 'pets/mimi/bounce.mov', mime: 'video/quicktime' },
  { key: 'mimi.videoFallback.tilt', local: 'assets/mimi-tilt.mov', blob: 'pets/mimi/tilt.mov', mime: 'video/quicktime' },
  { key: 'demo-barnaby.avatar', local: 'assets/friend-yorkie.png', blob: 'pets/demo-barnaby/avatar.png', mime: 'image/png' },
  { key: 'demo-lulu.avatar', local: 'assets/social-demo-pet-v1.png', blob: 'pets/demo-lulu/avatar.png', mime: 'image/png' },
  { key: 'demo-nuonuo.avatar', local: 'assets/social-demo-pet-v1.png', blob: 'pets/demo-nuonuo/avatar.png', mime: 'image/png' },
  { key: 'demo-bobo.avatar', local: 'assets/friend-pom.png', blob: 'pets/demo-bobo/avatar.png', mime: 'image/png' },
  { key: 'social.pomeranian.avatar', local: 'assets/friend-pom.png', blob: 'social/pomeranian/avatar.png', mime: 'image/png' },
  { key: 'social.pomeranian.idleWebm', local: 'assets/pomeranian-idle.webm', blob: 'social/pomeranian/idle.webm', mime: 'video/webm' },
  { key: 'social.pomeranian.idleMov', local: 'assets/pomeranian-idle.mov', blob: 'social/pomeranian/idle.mov', mime: 'video/quicktime' },
  { key: 'social.yorkie.avatar', local: 'assets/friend-yorkie.png', blob: 'social/yorkie/avatar.png', mime: 'image/png' },
  { key: 'social.yorkie.idleWebm', local: 'assets/yorkie-idle.webm', blob: 'social/yorkie/idle.webm', mime: 'video/webm' },
  { key: 'social.yorkie.idleMov', local: 'assets/yorkie-idle.mov', blob: 'social/yorkie/idle.mov', mime: 'video/quicktime' },
];

export const MANIFEST_BY_KEY = Object.fromEntries(UPLOAD_MANIFEST.map((item) => [item.key, item]));

function clipMap(prefix) {
  return {
    idle: blobUrl(`${prefix}.idle`) || blobUrl(`${prefix}.videos.idle`),
    nuzzle: blobUrl(`${prefix}.nuzzle`) || blobUrl(`${prefix}.videos.nuzzle`),
    bounce: blobUrl(`${prefix}.bounce`) || blobUrl(`${prefix}.videos.bounce`),
    tilt: blobUrl(`${prefix}.tilt`) || blobUrl(`${prefix}.videos.tilt`),
  };
}

function buildClips(videoPrefix, fallbackPrefix) {
  const videos = {};
  const videoFallback = {};
  for (const action of ['idle', 'nuzzle', 'bounce', 'tilt']) {
    const webm = blobUrl(`${videoPrefix}.${action}`);
    const mov = blobUrl(`${fallbackPrefix}.${action}`);
    if (webm) videos[action] = webm;
    if (mov) videoFallback[action] = mov;
  }
  return { videos, videoFallback };
}

export function getMimiMedia() {
  return {
    imageUrl: blobUrl('mimi.avatar'),
    ...buildClips('mimi.videos', 'mimi.videoFallback'),
  };
}

export function getDemoPetMedia(petId) {
  const avatarKey = `${petId}.avatar`;
  const imageUrl = blobUrl(avatarKey);
  if (petId === 'demo-mimi') return getMimiMedia();
  return { imageUrl, videos: {}, videoFallback: {} };
}

export function getDefaultAvatarUrl() {
  return blobUrl('mimi.avatar');
}

export function getDefaultVideos() {
  return buildClips('mimi.videos', 'mimi.videoFallback').videos;
}

export function getDefaultVideoFallback() {
  return buildClips('mimi.videos', 'mimi.videoFallback').videoFallback;
}

/** Public catalog for frontend (no auth). */
export function getMediaCatalog() {
  const mimi = getMimiMedia();
  return {
    configured: Boolean(blobUrl('mimi.avatar')),
    mimi: {
      imageUrl: mimi.imageUrl,
      avatar: mimi.imageUrl,
      videos: mimi.videos,
      videoFallback: mimi.videoFallback,
    },
    demoPets: {
      'demo-mimi': getDemoPetMedia('demo-mimi'),
      'demo-barnaby': getDemoPetMedia('demo-barnaby'),
      'demo-lulu': getDemoPetMedia('demo-lulu'),
      'demo-nuonuo': getDemoPetMedia('demo-nuonuo'),
      'demo-bobo': getDemoPetMedia('demo-bobo'),
    },
    social: {
      pomeranian: {
        imageUrl: blobUrl('social.pomeranian.avatar'),
        idleWebm: blobUrl('social.pomeranian.idleWebm'),
        idleMov: blobUrl('social.pomeranian.idleMov'),
      },
      yorkie: {
        imageUrl: blobUrl('social.yorkie.avatar'),
        idleWebm: blobUrl('social.yorkie.idleWebm'),
        idleMov: blobUrl('social.yorkie.idleMov'),
      },
    },
    defaults: {
      avatar: getDefaultAvatarUrl(),
      videos: getDefaultVideos(),
      videoFallback: getDefaultVideoFallback(),
    },
    legacyPaths: buildLegacyPathMap(),
  };
}

function buildLegacyPathMap() {
  const map = {
    'assets/mimi.png': blobUrl('mimi.avatar'),
    'assets/mimi-avatar.png': blobUrl('mimi.avatar'),
    'assets/mimi-idle.webm': blobUrl('mimi.videos.idle'),
    'assets/mimi-nuzzle.webm': blobUrl('mimi.videos.nuzzle'),
    'assets/mimi-bounce.webm': blobUrl('mimi.videos.bounce'),
    'assets/mimi-tilt.webm': blobUrl('mimi.videos.tilt'),
    'assets/mimi-idle.mov': blobUrl('mimi.videoFallback.idle'),
    'assets/mimi-nuzzle.mov': blobUrl('mimi.videoFallback.nuzzle'),
    'assets/mimi-bounce.mov': blobUrl('mimi.videoFallback.bounce'),
    'assets/mimi-tilt.mov': blobUrl('mimi.videoFallback.tilt'),
    'assets/homedog.png': blobUrl('demo-barnaby.avatar'),
    'assets/homecat.png': blobUrl('demo-lulu.avatar'),
    'assets/homecat2.png': blobUrl('demo-nuonuo.avatar'),
    'assets/homesusu.png': blobUrl('demo-bobo.avatar'),
    'assets/friend-pom.png': blobUrl('social.pomeranian.avatar'),
    'assets/friend-yorkie.png': blobUrl('social.yorkie.avatar'),
    'assets/pomeranian-idle.webm': blobUrl('social.pomeranian.idleWebm'),
    'assets/pomeranian-idle.mov': blobUrl('social.pomeranian.idleMov'),
    'assets/yorkie-idle.webm': blobUrl('social.yorkie.idleWebm'),
    'assets/yorkie-idle.mov': blobUrl('social.yorkie.idleMov'),
  };
  const out = {};
  for (const [path, url] of Object.entries(map)) {
    if (url) out[path] = url;
  }
  return out;
}

export function resolveStoredMediaUrl(url) {
  if (!url) return getDefaultAvatarUrl();
  if (/^https?:\/\//i.test(url)) return url;
  const normalized = url.replace(/^\//, '');
  const legacy = buildLegacyPathMap();
  if (legacy[normalized]) return legacy[normalized];
  if (legacy[`assets/${normalized.replace(/^assets\//, '')}`]) {
    return legacy[`assets/${normalized.replace(/^assets\//, '')}`];
  }
  if (url.startsWith('/assets/')) {
    const key = url.slice(1);
    return legacy[key] || url;
  }
  return url;
}
