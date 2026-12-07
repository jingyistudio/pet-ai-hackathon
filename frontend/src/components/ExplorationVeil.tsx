import { useId } from 'react';

/** Presentation-only mask in the map's projected coordinate space. */
export function ExplorationVeil({ width, height, corridors }: {
  width: number; height: number; corridors: string[];
}) {
  const id = useId();
  return <g aria-hidden="true" pointerEvents="none">
    <defs>
      <mask id={id} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
        <rect width={width} height={height} fill="white" />
        {corridors.map((d, i) => <g key={i} fill="none" stroke="black" strokeLinecap="round" strokeLinejoin="round">
          <path d={d} strokeWidth="82" opacity=".35" /><path d={d} strokeWidth="64" />
        </g>)}
      </mask>
    </defs>
    <rect width={width} height={height} fill="#f1f4ea" opacity=".65" mask={`url(#${id})`} />
  </g>;
}
