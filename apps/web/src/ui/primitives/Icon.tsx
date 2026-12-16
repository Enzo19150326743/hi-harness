import { useTheme } from '../theme/index.js';

// Keep the 24-unit paths in sync with the mobile client's Icon.tsx.
const shield = <path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" />;
const shapes = {
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  plus: <path d="M12 5v14M5 12h14" />,
  send: <path d="M12 19V6m-5.5 5.5L12 6l5.5 5.5" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" />,
  check: <polyline points="5 12.5 10 17.5 19 7.5" />,
  'check-circle': (
    <>
      <circle cx="12" cy="12" r="9" />
      <polyline points="8.5 12.3 10.9 14.7 15.6 9.5" />
    </>
  ),
  circle: <circle cx="12" cy="12" r="8.5" />,
  spinner: <path d="M21 12a9 9 0 1 1-6.2-8.56" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  'chevron-right': <polyline points="9 6 15 12 9 18" />,
  'chevron-down': <polyline points="6 9 12 15 18 9" />,
  shield,
  'shield-check': (
    <>
      {shield}
      <polyline points="9 12 11 14 15.5 9.5" />
    </>
  ),
  'shield-alert': (
    <>
      {shield}
      <path d="M12 8.5v4" />
      <circle cx="12" cy="15.5" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  'shield-question': (
    <>
      {shield}
      <path d="M10.2 9.8a1.9 1.9 0 0 1 3.6.7c0 1.3-1.8 1.6-1.8 2.8" />
      <circle cx="12" cy="16" r="0.7" fill="currentColor" stroke="none" />
    </>
  ),
  chat: (
    <path d="M20 11.5a8 8 0 0 1-8 8 8.4 8.4 0 0 1-3.8-.9L4 20l1.4-3.9A7.9 7.9 0 0 1 4 11.5a8 8 0 1 1 16 0Z" />
  ),
  work: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />,
  bell: <path d="M18 8a6 6 0 0 0-12 0c0 7-3 8.5-3 8.5h18s-3-1.5-3-8.5M10.3 20a2 2 0 0 0 3.4 0" />,
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  settings: (
    <>
      <path d="M4 8h9M11 16h9" />
      <circle cx="16" cy="8" r="2.5" />
      <circle cx="8" cy="16" r="2.5" />
    </>
  ),
  server: (
    <>
      <rect x="3" y="4" width="18" height="7" rx="1.8" />
      <rect x="3" y="13" width="18" height="7" rx="1.8" />
      <circle cx="7" cy="7.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="7" cy="16.5" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  scan: (
    <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M5 12h14" />
  ),
  download: <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 11l5 5 5-5M12 3v13" />,
  moon: <path d="M21 13a9 9 0 0 1-10-10A9 9 0 1 0 21 13Z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5V5M12 19v2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2.5 12H5M19 12h2.5M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
    </>
  ),
  'wifi-off': (
    <>
      <path d="M3 3l18 18M16.72 11.06A10.94 10.94 0 0 1 19 12.55M5 12.55a10.94 10.94 0 0 1 5.17-2.39M10.71 5.05A16 16 0 0 1 22.58 9M1.42 9a15.91 15.91 0 0 1 4.7-2.88M8.53 16.11a6 6 0 0 1 6.95 0" />
      <circle cx="12" cy="19.5" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 16v.1" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10" width="14" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />
    </>
  ),
  refresh: <path d="M21 10a9 9 0 0 0-15.7-4L3 9m0-5v5h5m-5 5a9 9 0 0 0 15.7 4l2.3-3m0 5v-5h-5" />,
};
export type IconName = keyof typeof shapes;
export interface IconProps {
  name: IconName;
  size?: number;
  color?: string | undefined;
}
export function Icon({ name, size, color }: IconProps) {
  const { metrics } = useTheme();
  return (
    <svg
      aria-hidden="true"
      width={size ?? metrics.iconSize}
      height={size ?? metrics.iconSize}
      viewBox="0 0 24 24"
      fill="none"
      color={color}
      stroke="currentColor"
      strokeWidth={metrics.iconStroke}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {shapes[name]}
    </svg>
  );
}
