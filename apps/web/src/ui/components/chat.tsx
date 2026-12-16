import { useState, type ReactNode } from 'react';
import { View, Pressable } from '../rn.js';
import { useTheme, useCopy } from '../theme/index.js';
import {
  HaiAvatar,
  Label,
  Icon,
  IconButton,
  MarkdownView,
  Row,
  StatusLabel,
  styles,
  type IconButtonProps,
  type InlineImageSource,
} from '../primitives/index.js';

export interface MessageBubbleProps {
  role: 'user' | 'assistant';
  text: string;
  inlineImages?: InlineImageSource | undefined;
  attachments?: ReactNode;
  quote?: string;
  timestamp?: string | undefined;
  actions?: readonly IconButtonProps[];
  author?: string;
}
export function MessageBubble({
  role,
  text,
  inlineImages,
  quote,
  attachments,
  timestamp,
  actions,
  author,
}: MessageBubbleProps) {
  const { colors: c } = useTheme(),
    t = useCopy(),
    user = role === 'user';
  return (
    <View
      style={{ alignSelf: user ? 'flex-end' : 'stretch', gap: 6, maxWidth: user ? '86%' : '100%' }}
    >
      {!user && (
        <Row style={{ gap: 6 }}>
          <HaiAvatar size={22} />
          <Label variant="subtext" style={{ fontWeight: '600', color: c.inkStrong, flexShrink: 1 }}>
            {author ?? t('小嗨', 'Hai')}
          </Label>
          <Label variant="meta" style={{ color: c.inkFaint }}>
            {timestamp}
          </Label>
        </Row>
      )}
      <View
        style={
          user
            ? {
                backgroundColor: c.userBubble,
                borderRadius: 16,
                paddingHorizontal: 12,
                paddingVertical: 8,
                gap: 6,
              }
            : undefined
        }
      >
        {quote && (
          <Label
            variant="subtext"
            style={{
              color: c.inkMuted,
              paddingLeft: 10,
              borderLeftColor: c.calloutBar,
              borderLeftWidth: 2,
              marginBottom: 6,
            }}
          >
            {quote}
          </Label>
        )}
        {text &&
          (user ? (
            <Label selectable>{text}</Label>
          ) : (
            <MarkdownView source={text} inlineImages={inlineImages} />
          ))}
        {attachments}
      </View>
      {(actions || (user && timestamp)) && (
        <Row style={{ alignSelf: user ? 'flex-end' : 'flex-start', gap: 4 }}>
          {user && timestamp && (
            <Label variant="meta" style={{ color: c.inkMuted }}>
              {timestamp}
            </Label>
          )}
          {actions?.map((action) => (
            <IconButton key={action.label} size={30} {...action} />
          ))}
        </Row>
      )}
    </View>
  );
}
export interface RunStep {
  status: 'running' | 'done' | 'failed';
  name: string;
  detail?: string;
  duration?: string;
}
export interface RunStepsTimelineProps {
  steps: readonly RunStep[];
  duration?: string;
  defaultExpanded?: boolean;
}
export function RunStepsTimeline({
  steps,
  duration,
  defaultExpanded = false,
}: RunStepsTimelineProps) {
  const { colors: c } = useTheme(),
    t = useCopy(),
    [expanded, setExpanded] = useState(defaultExpanded);
  const statuses = {
    running: t('正在执行…', 'Running…'),
    done: t('已完成', 'Done'),
    failed: t('执行失败', 'Failed'),
  };
  const tone = { running: 'warning', done: 'success', failed: 'danger' } as const;
  const state = steps.some((s) => s.status === 'running')
    ? 'running'
    : steps.some((s) => s.status === 'failed')
      ? 'failed'
      : 'done';
  const summary =
    state === 'done'
      ? t(`已完成 ${steps.length} 个步骤`, `${steps.length} steps completed`)
      : statuses[state];
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        style={[styles.row, { alignSelf: 'flex-start', minHeight: 34, gap: 6 }]}
      >
        <StatusLabel tone={tone[state]} label={summary + (duration ? ' · ' + duration : '')} />
        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} color={c.inkMuted} size={14} />
      </Pressable>
      {expanded &&
        steps.map((step, i) => (
          <View
            key={i}
            style={{ paddingLeft: 14, borderLeftWidth: 1, borderLeftColor: c.border, gap: 4 }}
          >
            <Row>
              <StatusLabel tone={tone[step.status]} label={statuses[step.status]} />
              <Label variant="subtext" style={styles.fill}>
                {step.name}
              </Label>
              <Label variant="meta">{step.duration}</Label>
            </Row>
            {step.detail && (
              <Label variant="mono" style={{ color: c.inkMuted }} numberOfLines={2}>
                {step.detail}
              </Label>
            )}
          </View>
        ))}
    </View>
  );
}
