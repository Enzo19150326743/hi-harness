import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import { hhMobileMetrics } from '@hi-harness/design-tokens';

export type MobileIconName =
  | 'menu'
  | 'chevron-down'
  | 'chevron-right'
  | 'chevron-left'
  | 'close'
  | 'history'
  | 'chat'
  | 'work'
  | 'bell'
  | 'folder'
  | 'plus'
  | 'more'
  | 'settings'
  | 'sidebar-close'
  | 'check-circle'
  | 'check'
  | 'copy'
  | 'arrow-up'
  | 'arrow-down'
  | 'shield'
  | 'shield-check'
  | 'shield-alert'
  | 'shield-question'
  | 'quote'
  | 'photo'
  | 'file'
  | 'reference-chat'
  | 'model'
  | 'harness'
  | 'stop'
  | 'pause-circle'
  | 'spinner'
  | 'workbench'
  | 'scan'
  | 'accessibility'
  | 'wifi'
  | 'wifi-off'
  | 'eye'
  | 'eye-off'
  | 'server'
  | 'clipboard'
  | 'edit'
  | 'archive'
  | 'calendar'
  | 'target'
  | 'circle'
  | 'activity'
  | 'sun'
  | 'globe'
  | 'info'
  | 'bell-off'
  | 'clock'
  | 'share'
  | 'download'
  | 'keyboard'
  | 'microphone'
  | 'rectangle'
  | 'undo'
  | 'trash';

export function MobileIcon({
  name,
  size = hhMobileMetrics.iconSize,
  color,
  strokeWidth = hhMobileMetrics.iconStroke,
}: {
  name: MobileIconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  const stroke = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };

  switch (name) {
    case 'menu':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="4" y1="7" x2="20" y2="7" {...stroke} />
          <Line x1="4" y1="12" x2="20" y2="12" {...stroke} />
          <Line x1="4" y1="17" x2="20" y2="17" {...stroke} />
        </Svg>
      );
    case 'chevron-down':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="6 9 12 15 18 9" {...stroke} />
        </Svg>
      );
    case 'chevron-right':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="9 6 15 12 9 18" {...stroke} />
        </Svg>
      );
    case 'chevron-left':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="15 6 9 12 15 18" {...stroke} />
        </Svg>
      );
    case 'close':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="6" y1="6" x2="18" y2="18" {...stroke} />
          <Line x1="18" y1="6" x2="6" y2="18" {...stroke} />
        </Svg>
      );
    case 'history':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M3 12a9 9 0 1 0 3-6.7L3 8" {...stroke} />
          <Path d="M3 3v5h5" {...stroke} />
          <Polyline points="12 7 12 12 15 14" {...stroke} />
        </Svg>
      );
    case 'chat':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M20 11.5a8 8 0 0 1-8 8 8.4 8.4 0 0 1-3.8-.9L4 20l1.4-3.9A7.9 7.9 0 0 1 4 11.5a8 8 0 1 1 16 0Z"
            {...stroke}
          />
        </Svg>
      );
    case 'work':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="7" width="18" height="13" rx="2" {...stroke} />
          <Path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" {...stroke} />
          <Line x1="3" y1="12" x2="21" y2="12" {...stroke} />
        </Svg>
      );
    case 'bell':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M18 8a6 6 0 0 0-12 0c0 7-3 8.5-3 8.5h18s-3-1.5-3-8.5" {...stroke} />
          <Path d="M10.3 20a2 2 0 0 0 3.4 0" {...stroke} />
        </Svg>
      );
    case 'folder':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
            {...stroke}
          />
        </Svg>
      );
    case 'plus':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="12" y1="5" x2="12" y2="19" {...stroke} />
          <Line x1="5" y1="12" x2="19" y2="12" {...stroke} />
        </Svg>
      );
    case 'more':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="6" cy="12" r="1.2" fill={color} />
          <Circle cx="12" cy="12" r="1.2" fill={color} />
          <Circle cx="18" cy="12" r="1.2" fill={color} />
        </Svg>
      );
    case 'settings':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="4" y1="8" x2="13" y2="8" {...stroke} />
          <Circle cx="16" cy="8" r="2.5" {...stroke} />
          <Line x1="11" y1="16" x2="20" y2="16" {...stroke} />
          <Circle cx="8" cy="16" r="2.5" {...stroke} />
        </Svg>
      );
    case 'sidebar-close':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="4" width="18" height="16" rx="2.5" {...stroke} />
          <Line x1="9" y1="4" x2="9" y2="20" {...stroke} />
          <Polyline points="15 9.5 12.5 12 15 14.5" {...stroke} />
        </Svg>
      );
    case 'check-circle':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Polyline points="8.5 12.3 10.9 14.7 15.6 9.5" {...stroke} />
        </Svg>
      );
    case 'check':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="5 12.5 10 17.5 19 7.5" {...stroke} />
        </Svg>
      );
    case 'copy':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="9" y="9" width="11" height="11" rx="2" {...stroke} />
          <Path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" {...stroke} />
        </Svg>
      );
    case 'arrow-up':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="12" y1="19" x2="12" y2="6" {...stroke} />
          <Polyline points="6.5 11.5 12 6 17.5 11.5" {...stroke} />
        </Svg>
      );
    case 'arrow-down':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="12" y1="5" x2="12" y2="18" {...stroke} />
          <Polyline points="6.5 12.5 12 18 17.5 12.5" {...stroke} />
        </Svg>
      );
    case 'shield':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
        </Svg>
      );
    case 'shield-check':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
          <Polyline points="9 12 11 14 15.5 9.5" {...stroke} />
        </Svg>
      );
    case 'shield-alert':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
          <Line x1="12" y1="8.5" x2="12" y2="12.5" {...stroke} />
          <Circle cx="12" cy="15.5" r="0.8" fill={color} />
        </Svg>
      );
    case 'shield-question':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
          <Path d="M10.2 9.8a1.9 1.9 0 0 1 3.6.7c0 1.3-1.8 1.6-1.8 2.8" {...stroke} />
          <Circle cx="12" cy="16" r="0.7" fill={color} />
        </Svg>
      );
    case 'quote':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="9 14 4 9 9 4" {...stroke} />
          <Path d="M20 20v-7a4 4 0 0 0-4-4H4" {...stroke} />
        </Svg>
      );
    case 'photo':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="4" width="18" height="16" rx="2.5" {...stroke} />
          <Circle cx="8.5" cy="9.5" r="1.5" {...stroke} />
          <Path d="m21 16-5-5-6 6-2-2-5 5" {...stroke} />
        </Svg>
      );
    case 'file':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" {...stroke} />
          <Polyline points="14 3 14 8 19 8" {...stroke} />
        </Svg>
      );
    case 'reference-chat':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M19 14a2 2 0 0 1-2 2H9l-4 3V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7Z" {...stroke} />
          <Line x1="9" y1="9.5" x2="15" y2="9.5" {...stroke} />
          <Line x1="9" y1="12.5" x2="13" y2="12.5" {...stroke} />
        </Svg>
      );
    case 'model':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z" {...stroke} />
          <Path d="m3 12 9 4.5 9-4.5" {...stroke} />
          <Path d="m3 16.5 9 4.5 9-4.5" {...stroke} />
        </Svg>
      );
    case 'harness':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="7" y="7" width="10" height="10" rx="2" {...stroke} />
          <Line x1="10" y1="3" x2="10" y2="7" {...stroke} />
          <Line x1="14" y1="3" x2="14" y2="7" {...stroke} />
          <Line x1="10" y1="17" x2="10" y2="21" {...stroke} />
          <Line x1="14" y1="17" x2="14" y2="21" {...stroke} />
          <Line x1="3" y1="10" x2="7" y2="10" {...stroke} />
          <Line x1="3" y1="14" x2="7" y2="14" {...stroke} />
          <Line x1="17" y1="10" x2="21" y2="10" {...stroke} />
          <Line x1="17" y1="14" x2="21" y2="14" {...stroke} />
        </Svg>
      );
    case 'stop':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="6.5" y="6.5" width="11" height="11" rx="2" {...stroke} />
        </Svg>
      );
    case 'pause-circle':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Line x1="10" y1="9" x2="10" y2="15" {...stroke} />
          <Line x1="14" y1="9" x2="14" y2="15" {...stroke} />
        </Svg>
      );
    case 'spinner':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M21 12a9 9 0 1 1-6.2-8.56" {...stroke} />
        </Svg>
      );
    case 'workbench':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="3" width="7" height="7" rx="1.5" {...stroke} />
          <Rect x="14" y="3" width="7" height="7" rx="1.5" {...stroke} />
          <Rect x="3" y="14" width="7" height="7" rx="1.5" {...stroke} />
          <Rect x="14" y="14" width="7" height="7" rx="1.5" {...stroke} />
        </Svg>
      );
    case 'scan':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M4 8V6a2 2 0 0 1 2-2h2" {...stroke} />
          <Path d="M16 4h2a2 2 0 0 1 2 2v2" {...stroke} />
          <Path d="M20 16v2a2 2 0 0 1-2 2h-2" {...stroke} />
          <Path d="M8 20H6a2 2 0 0 1-2-2v-2" {...stroke} />
          <Line x1="5" y1="12" x2="19" y2="12" {...stroke} />
        </Svg>
      );
    case 'accessibility':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="4" r="2" {...stroke} />
          <Path d="M3 8L12 9L21 8M12 9V14L7.5 22M12 14L16.5 22" {...stroke} />
        </Svg>
      );
    case 'wifi':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M2 8Q12 0 22 8M5.5 12Q12 6.5 18.5 12M9 15.5Q12 13 15 15.5" {...stroke} />
          <Circle cx="12" cy="19" r="1" fill={color} />
        </Svg>
      );
    case 'wifi-off':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="3" y1="3" x2="21" y2="21" {...stroke} />
          <Path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55" {...stroke} />
          <Path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39" {...stroke} />
          <Path d="M10.71 5.05A16 16 0 0 1 22.58 9" {...stroke} />
          <Path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88" {...stroke} />
          <Path d="M8.53 16.11a6 6 0 0 1 6.95 0" {...stroke} />
          <Circle cx="12" cy="19.5" r="0.9" fill={color} />
        </Svg>
      );
    case 'eye':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z" {...stroke} />
          <Circle cx="12" cy="12" r="2.8" {...stroke} />
        </Svg>
      );
    case 'eye-off':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M17.94 17.94A10.1 10.1 0 0 1 12 19.5C5.8 19.5 2 12 2 12a18.2 18.2 0 0 1 5.06-5.94"
            {...stroke}
          />
          <Path
            d="M9.9 5.24A10.2 10.2 0 0 1 12 4.5C18.2 4.5 22 12 22 12a18.3 18.3 0 0 1-2.16 3.19"
            {...stroke}
          />
          <Line x1="3" y1="3" x2="21" y2="21" {...stroke} />
        </Svg>
      );
    case 'server':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="4" width="18" height="7" rx="1.8" {...stroke} />
          <Rect x="3" y="13" width="18" height="7" rx="1.8" {...stroke} />
          <Circle cx="7" cy="7.5" r="0.8" fill={color} />
          <Circle cx="7" cy="16.5" r="0.8" fill={color} />
        </Svg>
      );
    case 'clipboard':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="8" y="3" width="8" height="4" rx="1" {...stroke} />
          <Path
            d="M16 5h2a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"
            {...stroke}
          />
        </Svg>
      );
    case 'edit':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 20h9" {...stroke} />
          <Path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z" {...stroke} />
        </Svg>
      );
    case 'archive':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="4" width="18" height="4.5" rx="1" {...stroke} />
          <Path d="M5 8.5v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-10" {...stroke} />
          <Line x1="10" y1="13" x2="14" y2="13" {...stroke} />
        </Svg>
      );
    case 'calendar':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="5" width="18" height="16" rx="2" {...stroke} />
          <Line x1="16" y1="3" x2="16" y2="7" {...stroke} />
          <Line x1="8" y1="3" x2="8" y2="7" {...stroke} />
          <Line x1="3" y1="10" x2="21" y2="10" {...stroke} />
        </Svg>
      );
    case 'target':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Circle cx="12" cy="12" r="5" {...stroke} />
          <Circle cx="12" cy="12" r="1.5" fill={color} />
        </Svg>
      );
    case 'circle':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="8.5" {...stroke} />
        </Svg>
      );
    case 'activity':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="3 12 7 12 10 5 14 19 17 12 21 12" {...stroke} />
        </Svg>
      );
    case 'sun':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="4" {...stroke} />
          <Line x1="12" y1="2.5" x2="12" y2="5" {...stroke} />
          <Line x1="12" y1="19" x2="12" y2="21.5" {...stroke} />
          <Line x1="4.9" y1="4.9" x2="6.7" y2="6.7" {...stroke} />
          <Line x1="17.3" y1="17.3" x2="19.1" y2="19.1" {...stroke} />
          <Line x1="2.5" y1="12" x2="5" y2="12" {...stroke} />
          <Line x1="19" y1="12" x2="21.5" y2="12" {...stroke} />
          <Line x1="4.9" y1="19.1" x2="6.7" y2="17.3" {...stroke} />
          <Line x1="17.3" y1="6.7" x2="19.1" y2="4.9" {...stroke} />
        </Svg>
      );
    case 'globe':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Line x1="3" y1="12" x2="21" y2="12" {...stroke} />
          <Path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" {...stroke} />
        </Svg>
      );
    case 'info':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Line x1="12" y1="11" x2="12" y2="16" {...stroke} />
          <Circle cx="12" cy="8" r="0.8" fill={color} />
        </Svg>
      );
    case 'bell-off':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M18 8a6 6 0 0 0-9.3-5" {...stroke} />
          <Path d="M6.3 6.3A6 6 0 0 0 6 8c0 7-3 8.5-3 8.5h13.5" {...stroke} />
          <Path d="M10.3 20a2 2 0 0 0 3.4 0" {...stroke} />
          <Line x1="3" y1="3" x2="21" y2="21" {...stroke} />
        </Svg>
      );
    case 'clock':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Polyline points="12 7 12 12 15.5 14" {...stroke} />
        </Svg>
      );
    case 'share':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" {...stroke} />
          <Polyline points="16 6 12 2 8 6" {...stroke} />
          <Line x1="12" y1="2" x2="12" y2="15" {...stroke} />
        </Svg>
      );
    case 'keyboard':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="2" y="5" width="20" height="14" rx="3" {...stroke} />
          <Path
            d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15.5h8"
            {...stroke}
          />
        </Svg>
      );
    case 'microphone':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="9" y="2" width="6" height="12" rx="3" {...stroke} />
          <Path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4" {...stroke} />
        </Svg>
      );
    case 'rectangle':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="5" width="18" height="14" rx="1.5" {...stroke} />
        </Svg>
      );
    case 'undo':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="m8 4-5 5 5 5M3 9h12a5 5 0 0 1 0 10H9" {...stroke} />
        </Svg>
      );
    case 'download':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" {...stroke} />
          <Polyline points="7 11 12 16 17 11" {...stroke} />
          <Line x1="12" y1="3" x2="12" y2="16" {...stroke} />
        </Svg>
      );
    case 'trash':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="3 6 5 6 21 6" {...stroke} />
          <Path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" {...stroke} />
          <Path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" {...stroke} />
        </Svg>
      );
  }
}
