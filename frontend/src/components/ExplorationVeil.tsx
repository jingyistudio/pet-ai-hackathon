import { useId } from 'react';

/**
 * Presentation-only exploration fog mask in the map's projected coordinate space.
 * Unexplored areas sit behind a soft desaturated sage-ivory veil;
 * active/lit corridors punch clean feathered windows through the veil.
 */
export function ExplorationVeil({ width, height, corridors, opacity = 0.62 }: {
  width: number;
  height: number;
  corridors: string[];
  opacity?: number;
}) {
  const uid = useId().replace(/:/g, '');
  const maskId = `veil-mask-${uid}`;
  const blurId = `veil-blur-${uid}`;
  return (
    <g aria-hidden="true" pointerEvents="none">
      <defs>
        <filter id={blurId}>
          <feGaussianBlur stdDeviation="10" />
        </filter>
        <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
          <rect width={width} height={height} fill="white" />
          <g filter={`url(#${blurId})`} fill="none" stroke="black" strokeLinecap="round" strokeLinejoin="round">
            {corridors.map((d, i) => (
              <g key={i}>
                <path d={d} strokeWidth="96" opacity="0.45" />
                <path d={d} strokeWidth="68" />
              </g>
            ))}
          </g>
        </mask>
      </defs>
      <rect width={width} height={height} fill="#EFF3E9" opacity={opacity} mask={`url(#${maskId})`} />
    </g>
  );
}
