/**
 * 高德地图上的贴纸标记（照 12-07 定稿地图屏）：白底描边小插画＋下方胶囊。
 * 都是 HTML 标记，不进底图画布，所以底图调色不影响它们。
 */
import flag from '../assets/design/sticker-flag.webp';
import bowl from '../assets/design/sticker-bowl.webp';
import cup from '../assets/design/sticker-cup.webp';
import chest from '../assets/design/sticker-chest.webp';

const ART = { flag, bowl, cup, chest } as const;

export type StickerKind = keyof typeof ART;

/** 贴纸＋胶囊。tone=lilac 用于「已解锁」 */
export function stickerElement(kind: StickerKind, label: string, tone: 'cream' | 'lilac' = 'cream'): HTMLElement {
  const root = document.createElement('div');
  root.className = `liuliu-sticker liuliu-sticker-${kind}`;
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', label);
  const art = document.createElement('img');
  art.className = 'liuliu-sticker-art';
  art.src = ART[kind];
  art.alt = '';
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
