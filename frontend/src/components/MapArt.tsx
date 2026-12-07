import baseMap from '../assets/design/park-map.webp';
import bowl from '../assets/design/sticker-bowl.webp';
import chest from '../assets/design/sticker-chest.webp';
import cup from '../assets/design/sticker-cup.webp';
import flag from '../assets/design/sticker-flag.webp';

// Team illustration used for every view of the same demo neighbourhood.
// Its landmarks are decorative; route coordinates come from RouteDetail.
export function MapBase({ width, height }: { seed?: string; width: number; height: number }) {
  return (
    <g aria-hidden="true">
      <rect width={width} height={height} fill="#F0F4EC" />
      <image href={baseMap} width={width} height={height} preserveAspectRatio="xMidYMid slice" />
    </g>
  );
}

type Position = { x: number; y: number };
function Sticker({ x, y, src, size }: Position & { src: string; size: number }) {
  return <image className="map-sticker" href={src} x={x - size / 2} y={y - size / 2} width={size} height={size} />;
}

export function FlagSticker({ x, y }: Position) {
  return <Sticker src={flag} x={x + 7} y={y - 18} size={43} />;
}

export function BowlSticker({ x, y }: Position) {
  return <Sticker src={bowl} x={x} y={y} size={43} />;
}

export function CupSticker({ x, y }: Position) {
  return <Sticker src={cup} x={x} y={y} size={41} />;
}

export function ChestSticker({ x, y }: Position) {
  return <Sticker src={chest} x={x} y={y} size={43} />;
}

export function Pill({ x, y, text, tone = 'white', maxWidth }: Position & { text: string; tone?: 'white' | 'lilac'; maxWidth: number }) {
  const width = Math.min(maxWidth - 16, Array.from(text).reduce((n, c) => n + (/[^\x00-\x7F]/.test(c) ? 12 : 6.5), 18));
  const left = Math.max(8, Math.min(x - width / 2, maxWidth - width - 8));
  return (
    <g transform={`translate(${left} ${y})`} className="map-label">
      <rect width={width} height="23" rx="11.5" fill={tone === 'lilac' ? '#C8D5F2' : '#FBF9F4'} />
      <text x={width / 2} y="15.8" textAnchor="middle" fontSize="12" fontWeight="750" fill="#4B2E1F">{text}</text>
    </g>
  );
}
