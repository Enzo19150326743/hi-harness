import { View } from '../rn.js';
import { useTheme, useCopy } from '../theme/index.js';
import {
  Badge,
  Banner,
  Button,
  HaiAvatar,
  Icon,
  Label,
  ListRow,
  Row,
  StatusLabel,
  styles,
  type IconName,
  type Tone,
} from '../primitives/index.js';
export type ConversationKind = 'main' | 'goal' | 'sidechat' | 'archived';
export interface ConversationRowProps {
  title: string;
  kind: ConversationKind;
  preview?: string;
  timestamp?: string;
  active?: boolean;
  unread?: number;
  onPress: () => void;
}
export function ConversationRow({
  title,
  kind,
  preview,
  timestamp,
  active,
  unread,
  onPress,
}: ConversationRowProps) {
  const { colors: c } = useTheme();
  const icons = { goal: 'target', sidechat: 'chat', archived: 'folder' } as const;
  return (
    <ListRow
      title={title}
      onPress={onPress}
      active={active}
      subtitle={preview === title ? undefined : preview}
      leading={
        kind === 'main' ? (
          <HaiAvatar size={30} />
        ) : (
          <Icon name={icons[kind]} size={18} color={c.inkSecondary} />
        )
      }
      trailing={
        (timestamp || !!unread) && (
          <View style={{ alignItems: 'flex-end', gap: 3 }}>
            <Label variant="meta" style={{ color: c.inkMuted }}>
              {timestamp}
            </Label>
            {!!unread && <Badge tone="accent" label={String(unread)} />}
          </View>
        )
      }
      style={{
        backgroundColor: active ? c.drawerActive : undefined,
        minHeight: 42,
        paddingHorizontal: kind === 'main' ? 6 : 12,
        gap: kind === 'main' ? 10 : 16,
        borderRadius: 12,
      }}
    />
  );
}
export interface GoalTaskRowProps {
  title: string;
  status: 'todo' | 'running' | 'done' | 'failed';
  pending?: boolean;
  owner?: string;
  due?: string;
  onPress?: (() => void) | undefined;
}
export function GoalTaskRow({ title, status, pending, owner, due, onPress }: GoalTaskRowProps) {
  const t = useCopy();
  const labels = {
    todo: t('待办', 'To do'),
    running: t('进行中', 'In progress'),
    done: t('已完成', 'Done'),
    failed: t('失败', 'Failed'),
  };
  const tone = { todo: 'neutral', running: 'accent', done: 'success', failed: 'danger' } as const;
  return (
    <ListRow
      onPress={onPress}
      title={title}
      subtitle={[owner, due].filter(Boolean).join(' · ')}
      trailing={
        <View style={{ alignItems: 'flex-end', gap: 6 }}>
          <StatusLabel tone={tone[status]} label={labels[status]} />
          {pending && <Badge tone="warning" label={t('待确认', 'Pending confirmation')} />}
        </View>
      }
    />
  );
}
export interface NotificationRowProps {
  title: string;
  body: string;
  time: string;
  icon: IconName;
  unread?: boolean;
  action?: string | undefined;
  onPress: () => void;
}
export function NotificationRow({
  title,
  body,
  time,
  icon,
  unread,
  action,
  onPress,
}: NotificationRowProps) {
  const { colors: c } = useTheme();
  return (
    <Row>
      <View style={{ gap: 6, alignItems: 'center' }}>
        <Icon name={icon} />
        {unread && (
          <View style={{ height: 7, width: 7, borderRadius: 4, backgroundColor: c.accent }} />
        )}
      </View>
      <View style={styles.fill}>
        <ListRow title={title} subtitle={body} onPress={onPress} />
      </View>
      <View style={{ gap: 5, alignItems: 'flex-end' }}>
        <Label variant="meta" style={{ color: c.inkMuted }}>
          {time}
        </Label>
        {action && <Button variant="secondary" size="sm" label={action} onPress={onPress} />}
      </View>
    </Row>
  );
}
export type ConnectionState =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'offline'
  | 'unauthorized';
export interface ConnectionStatusBannerProps {
  state: ConnectionState;
  transport: 'Hub E2EE' | 'Direct TLS' | 'Direct E2EE' | 'Hub E2EE / Direct E2EE' | 'Mock';
  onRetry?: () => void;
}
export function ConnectionStatusBanner({ state, transport, onRetry }: ConnectionStatusBannerProps) {
  const t = useCopy();
  const labels = {
    connected: t('已连接', 'Connected'),
    connecting: t('连接中…', 'Connecting…'),
    reconnecting: t('重新连接中…', 'Reconnecting…'),
    offline: t('离线', 'Offline'),
    unauthorized: t('未授权', 'Unauthorized'),
  };
  const tones: Record<ConnectionState, Tone> = {
    connected: 'success',
    connecting: 'neutral',
    reconnecting: 'warning',
    offline: 'warning',
    unauthorized: 'danger',
  };
  return (
    <Banner
      icon={
        state === 'connected'
          ? 'check'
          : state === 'unauthorized'
            ? 'lock'
            : state === 'offline'
              ? 'wifi-off'
              : 'refresh'
      }
      tone={tones[state]}
      label={labels[state]}
      trailing={<Label variant="meta">{transport}</Label>}
      action={
        onRetry && state !== 'connected'
          ? {
              label: state === 'offline' ? t('重新连接', 'Reconnect') : t('重试', 'Retry'),
              onPress: onRetry,
            }
          : undefined
      }
    />
  );
}
