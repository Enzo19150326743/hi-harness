import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { readChatInlineImage, splitChatInlineImages } from '@hi-harness/client-sdk';
import { useLocale } from '../../i18n/locale';
import { useConnection, type ActiveSessionContext } from '../../session/connection-manager';
import { useTheme } from '../../theme/theme';
import { ChatImage } from './ChatImage';
import { MobileIcon } from '../../ui';
import { MarkdownView } from '../../ui/MarkdownView';
import { cacheImage, cachedImage } from './image-preview-cache';
import type { ChatImageScope } from './image-viewport';

export function ChatMarkdown({
  content,
  source,
  onLongPress,
  onFile,
}: {
  content: string;
  onLongPress?: (() => void) | undefined;
  onFile?: ((path: string) => boolean) | undefined;
  source?: (ChatImageScope & { messageId: string }) | undefined;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const { conversationId, messageId, viewport } = source ?? {};
  const renderImages = useCallback(
    (text: string, renderText: (text: string) => ReactNode) => {
      const parts = splitChatInlineImages(
        text,
        conversationId && messageId ? { conversationId, messageId } : undefined,
      );
      return parts.map((part, index) => {
        // Adjacent native views already start on a new line.
        if (part.kind === 'text') {
          const value = part.text.replace(/^\n|\n$/g, '');
          return value ? <Fragment key={index}>{renderText(value)}</Fragment> : null;
        }
        const label = part.alt || t('chat.image');
        return viewport && part.path ? (
          <InlineImage
            key={`${index}:${part.path}`}
            path={part.path}
            label={label}
            viewport={viewport}
          />
        ) : (
          <View
            key={index}
            accessible
            accessibilityRole="image"
            accessibilityLabel={label}
            style={styles.imageLabel}
          >
            <MobileIcon name="photo" size={16} color={theme.colors.inkMuted} />
            <Text
              style={[theme.typography.subtext, { color: theme.colors.inkMuted, flexShrink: 1 }]}
            >
              {label}
            </Text>
          </View>
        );
      });
    },
    [conversationId, messageId, viewport, t, theme],
  );
  return (
    <MarkdownView
      content={content}
      renderImages={renderImages}
      onLongPress={onLongPress}
      onFile={onFile}
    />
  );
}

function InlineImage({
  path,
  label,
  viewport,
}: {
  path: string;
  label: string;
  viewport: ChatImageScope['viewport'];
}) {
  const { session } = useConnection();
  const { theme } = useTheme();
  const view = useRef<View>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (view.current) return viewport.observe(view.current, setVisible);
  }, [viewport]);

  return (
    <View
      ref={view}
      collapsable={false}
      style={[styles.frame, { backgroundColor: theme.colors.surfaceSubtle }]}
    >
      {visible ? (
        <ImagePreview
          key={session?.epoch}
          transport={session?.transport}
          path={path}
          label={label}
        />
      ) : null}
    </View>
  );
}

function ImagePreview({
  transport,
  path,
  label,
}: {
  transport: ActiveSessionContext['transport'] | undefined;
  path: string;
  label: string;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [uri, setUri] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!transport) return;
    const cached = attempt === 0 && cachedImage(transport, path);
    if (cached) {
      setUri(cached);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void readChatInlineImage(
      path,
      (url, options) => transport.fetchBinaryBase64(url, options),
      signal,
    )
      .then(({ mimeType, base64 }) => {
        if (!signal.aborted) setUri(`data:${mimeType};base64,${base64}`);
      })
      .catch(() => {
        if (!signal.aborted) setUri(null);
      });
    return () => controller.abort();
  }, [transport, path, attempt]);

  if (!transport || uri === null) {
    return (
      <Pressable
        disabled={!transport}
        accessibilityRole="button"
        style={styles.center}
        onPress={() => {
          setUri(undefined);
          setAttempt((count) => count + 1);
        }}
      >
        <Text numberOfLines={1} style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
          {label} · {t('chat.imageUnavailable')}
        </Text>
        {transport ? (
          <Text style={[theme.typography.meta, { color: theme.colors.calloutBar }]}>
            {t('common.retry')}
          </Text>
        ) : null}
      </Pressable>
    );
  }
  if (!uri) return <ActivityIndicator color={theme.colors.calloutBar} />;

  return (
    <ChatImage image={{ uri, label, sourceKey: path }} style={styles.fill}>
      <Image
        source={{ uri }}
        accessibilityLabel={label}
        style={styles.fill}
        resizeMode="contain"
        onLoad={() => cacheImage(transport, path, uri)}
        onError={() => setUri(null)}
      />
    </ChatImage>
  );
}

const styles = StyleSheet.create({
  imageLabel: { flexDirection: 'row', gap: 5, alignItems: 'center', marginVertical: 4 },
  frame: {
    width: '100%',
    height: 208,
    justifyContent: 'center',
    borderRadius: 12,
    overflow: 'hidden',
    marginVertical: 4,
  },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, padding: 8 },
});
