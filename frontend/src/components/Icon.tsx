/** 线性图标（不用 emoji）。stroke 跟随文字颜色。 */
const PATHS = {
  paw: 'M8.5 10.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm7 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm-10 4a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Zm13 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6ZM12 13c-2.8 0-5 2.6-5 4.6 0 1.4 1.2 2.1 2.6 1.8 1-.2 1.6-.6 2.4-.6s1.4.4 2.4.6c1.4.3 2.6-.4 2.6-1.8 0-2-2.2-4.6-5-4.6Z',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm12-10a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 15V9a3 3 0 0 1 3-3h1m8 9v0a3 3 0 0 1-3 3h-4M14 6h1',
  mic: 'M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm6-3a6 6 0 0 1-12 0m6 6v3',
  water: 'M3 15c1.5 0 1.5-1.5 3-1.5s1.5 1.5 3 1.5 1.5-1.5 3-1.5 1.5 1.5 3 1.5 1.5-1.5 3-1.5 1.5 1.5 3 1.5M3 19c1.5 0 1.5-1.5 3-1.5s1.5 1.5 3 1.5 1.5-1.5 3-1.5 1.5 1.5 3 1.5 1.5-1.5 3-1.5 1.5 1.5 3 1.5M12 3s-4 4.3-4 7a4 4 0 0 0 4 4 4 4 0 0 0 4-4c0-2.7-4-7-4-7Z',
  bench: 'M4 10h16M5 10V7h14v3M6 10v8m12-8v8M4 14h16',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v4l3 2',
  shield: 'M12 3 5 6v5c0 4.4 3 8.3 7 10 4-1.7 7-5.6 7-10V6l-7-3Zm0 6v4m0 3h.01',
  clinic: 'M4 21V7l8-4 8 4v14M9 21v-5h6v5M12 8v5m-2.5-2.5h5',
  nose: 'M12 4c-3 3-6 6-6 10a6 6 0 0 0 12 0c0-4-3-7-6-10Zm-2 11h.01M14 15h.01',
  friends: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3 20c0-3 2.2-5 5-5s5 2 5 5m-2-4.6A5 5 0 0 1 16 15c2.8 0 5 2 5 5',
  hotel: 'M3 20V8m0 6h18v6M7 11a2 2 0 1 0 0-.01M11 14V10h7a3 3 0 0 1 3 3v1',
  food: 'M7 3v8m-2-8v4a2 2 0 0 0 4 0V3M7 11v10m10-18c-2 0-3 2-3 5v5h3v8',
  hike: 'M3 20 9 9l4 6 3-4 5 9H3Zm6-11 2-5',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-11v6m0-9h.01',
  chevron: 'm9 6 6 6-6 6',
  back: 'm15 6-6 6 6 6',
  check: 'm5 12 5 5 9-10',
  close: 'M6 6l12 12M18 6 6 18',
  pause: 'M9 5v14m6-14v14',
  play: 'M8 5v14l11-7L8 5Z',
  thumbUp: 'M7 11v9H4v-9h3Zm0 0 4-7a2 2 0 0 1 2 2v4h5a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 16.8 20H7',
  thumbDown: 'M7 13V4H4v9h3Zm0 0 4 7a2 2 0 0 0 2-2v-4h5a2 2 0 0 0 2-2.3l-1.2-6A2 2 0 0 0 16.8 4H7',
  share: 'M12 3v12m0-12L8 7m4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
  home: 'M4 11 12 4l8 7v9h-5v-6H9v6H4v-9Z',
  locate: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm0-4a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 2v3m0 14v3M2 12h3m14 0h3',
  map: 'm3 6 6-2 6 2 6-2v14l-6 2-6-2-6 2V6Zm6-2v14m6-12v14',
  store: 'M4 9h16l-1-4H5L4 9Zm0 0v11h16V9M9 20v-6h6v6M4 9c0 1.7 1.3 3 3 3s2.7-1.3 2.7-3c0 1.7 1.2 3 2.3 3s2.3-1.3 2.3-3c0 1.7 1 3 2.7 3s3-1.3 3-3',
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm3.5-12.5-2 5-5 2 2-5 5-2Z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9c0-3.9 3.1-7 7-7s7 3.1 7 7',
  lock: 'M6 11h12v10H6V11Zm2 0V8a4 4 0 1 1 8 0v3',
  send: 'M4 12 20 4l-6 16-3-7-7-1Z',
  sparkle: 'M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18M6 18l2.5-2.5m7-7L18 6',
} as const;

export type IconName = keyof typeof PATHS;

interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}

export function Icon({ name, size = 22, className, strokeWidth = 2 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
