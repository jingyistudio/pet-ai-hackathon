/**
 * 高德地图上的贴纸标记（照 12-07 定稿地图屏）：白底描边小插画＋下方胶囊。
 * 都是 HTML 标记，不进底图画布，所以底图调色不影响它们。
 */
const STROKE = 'fill="#fff" stroke="#4B2E1F" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"';

const ART = {
  flag: `<svg viewBox="0 0 44 48" width="40" height="44" aria-hidden="true"><path d="M8 46V4" stroke="#fff" stroke-width="6" stroke-linecap="round"/><path d="M8 46V4" stroke="#4B2E1F" stroke-width="2" stroke-linecap="round"/><path d="M9 6c9-4 13 4 23 0l-4 9 6 7c-10 4-14-4-25 0Z" ${STROKE} fill="#FAF6EF"/><path d="M14 8v13M20 7v13" stroke="#E7D9C8" stroke-width="2"/></svg>`,
  bowl: `<svg viewBox="0 0 44 44" width="46" height="46" aria-hidden="true"><ellipse cx="22" cy="24" rx="18" ry="7" ${STROKE}/><path d="M4 24c2 12 34 12 36 0" ${STROKE}/><ellipse cx="22" cy="24" rx="12" ry="4" fill="#DCEFF3" stroke="#4B2E1F" stroke-width="1.5"/><path d="m33 8 2 4 4 1-3 3 1 4-4-2-4 2 1-4-3-3 4-1z" ${STROKE}/></svg>`,
  cup: `<svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true"><path d="M9 16h22v18c0 5-22 5-22 0Z" ${STROKE}/><path d="M31 20c9 0 9 10 0 10" fill="none" stroke="#4B2E1F" stroke-width="2"/><path d="M9 24h22" stroke="#E7D9C8" stroke-width="3"/><path d="M20 31c-3-2-4-5-1-6 1 0 1 1 1 1s0-1 1-1c3 1 2 4-1 6z" fill="#F2C9B7" stroke="#4B2E1F" stroke-width="1"/><path d="M15 12c-2-3 2-4 0-7M21 12c-2-3 2-4 0-7M27 12c-2-3 2-4 0-7" fill="none" stroke="#B8AFA6" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  chest: `<svg viewBox="0 0 44 44" width="46" height="46" aria-hidden="true"><path d="M6 18c0-10 32-10 32 0Z" ${STROKE}/><rect x="6" y="18" width="32" height="18" rx="2" ${STROKE}/><path d="M6 24h32M14 18v18M30 18v18" stroke="#C9B8A5" stroke-width="1.5"/><rect x="18" y="21" width="8" height="9" rx="2" ${STROKE}/><path d="M20 21v-2a2 2 0 0 1 4 0v2" fill="none" stroke="#4B2E1F" stroke-width="1.5"/></svg>`,
} as const;

export type StickerKind = keyof typeof ART;

/** 贴纸＋胶囊。tone=lilac 用于「已解锁」 */
export function stickerElement(kind: StickerKind, label: string, tone: 'cream' | 'lilac' = 'cream'): HTMLElement {
  const root = document.createElement('div');
  root.className = `liuliu-sticker liuliu-sticker-${kind}`;
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', label);
  const art = document.createElement('span');
  art.className = 'liuliu-sticker-art';
  art.innerHTML = ART[kind];
  const pill = document.createElement('span');
  pill.className = 'liuliu-pill' + (tone === 'lilac' ? ' liuliu-pill-lilac' : '');
  pill.textContent = label;
  root.append(art, pill);
  return root;
}

/** 路线上的狗头像：白色圆框 */
export function avatarElement(src: string, label: string): HTMLElement {
  const root = document.createElement('span');
  root.className = 'liuliu-avatar';
  const img = document.createElement('img');
  img.src = src;
  img.alt = label;
  root.append(img);
  return root;
}
