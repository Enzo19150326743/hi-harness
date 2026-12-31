import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { ChatAttachmentView } from '@hi-harness/contracts';
import { chatAttachmentContentPath } from '@hi-harness/client-sdk';
import { useTheme } from '../../theme/theme';
import { useConnection } from '../../session/connection-manager';
import { MobileIcon } from '../../ui';
import { ChatImage } from './ChatImage';
import { cacheImage, cachedImage } from './image-preview-cache';

function ImageAttachmentTile({ attachment }: { attachment: ChatAttachmentView }) {
  const { theme } = useTheme();
  const { session } = useConnection();
  const transport = session?.transport;
  const [dataUri, setDataUri] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const cached =
      attempt === 0 && transport ? cachedImage(transport, attachment.attachmentId) : undefined;
    setDataUri(cached);
    if (cached || !transport) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void transport
      .fetchBinaryBase64(chatAttachmentContentPath(attachment.attachmentId), {
        signal: controller.signal,
      })
      .then((res) => {
        if (controller.signal.aborted || res.status < 200 || res.status >= 300 || !res.bodyBase64)
          return;
        const mime =
          res.headers['content-type']?.split(';')[0]?.trim() || attachment.mimeType || 'image/png';
        const uri = `data:${mime};base64,${res.bodyBase64}`;
        cacheImage(transport, attachment.attachmentId, uri);
        setDataUri(uri);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [attachment.attachmentId, attachment.mimeType, transport, attempt]);

  const style = [
    styles.imageBox,
    { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
  ];
  if (dataUri) {
    return (
      <ChatImage
        image={{
          uri: dataUri,
          label: attachment.name,
          sourceKey: attachment.attachmentId,
          attachmentId: attachment.attachmentId,
        }}
        style={style}
      >
        <Image
          source={{ uri: dataUri }}
          style={styles.imageThumb}
          resizeMode="cover"
          onError={() => setDataUri(undefined)}
        />
      </ChatImage>
    );
  }

  return (
    <Pressable
      disabled={loading || !transport}
      accessibilityRole="button"
      onPress={() => setAttempt((n) => n + 1)}
      style={style}
    >
      {loading ? (
        <ActivityIndicator size="small" color={theme.colors.calloutBar} />
      ) : (
        <View style={styles.imageFallback}>
          <MobileIcon name="photo" size={20} color={theme.colors.inkMuted} />
          <Text style={[styles.fileName, { color: theme.colors.inkSecondary }]} numberOfLines={1}>
            {attachment.name}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

function FileAttachmentChip({ attachment }: { attachment: ChatAttachmentView }) {
  const { theme } = useTheme();
  const { session } = useConnection();
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (!session || downloading) return;
    setDownloading(true);
    try {
      const safe = attachment.name.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'attachment.bin';
      const target = new File(Paths.cache, `${attachment.attachmentId.slice(0, 8)}-${safe}`);
      const res = await session.transport.downloadFile(
        chatAttachmentContentPath(attachment.attachmentId),
        target.uri,
      );
      if (res.status >= 200 && res.status < 300 && (await Sharing.isAvailableAsync())) {
        await Sharing.shareAsync(target.uri, { dialogTitle: attachment.name });
      }
    } catch {
      // Ignore transient share error
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Pressable
      onPress={() => void handleDownload()}
      style={({ pressed }) => [
        styles.fileChip,
        {
          backgroundColor: theme.colors.canvas,
          borderColor: theme.colors.border,
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      {downloading ? (
        <ActivityIndicator size="small" color={theme.colors.calloutBar} />
      ) : (
        <MobileIcon name="file" size={16} color={theme.colors.inkSecondary} />
      )}
      <Text style={[styles.fileName, { color: theme.colors.inkStrong }]} numberOfLines={1}>
        {attachment.name}
      </Text>
      <MobileIcon name="download" size={14} color={theme.colors.inkMuted} />
    </Pressable>
  );
}

export function MessageAttachmentsRow({
  attachments,
}: {
  attachments: readonly ChatAttachmentView[];
}) {
  if (!attachments.length) return null;
  return (
    <View style={styles.container}>
      {attachments.map((att) =>
        att.kind === 'image' ? (
          <ImageAttachmentTile key={att.attachmentId} attachment={att} />
        ) : (
          <FileAttachmentChip key={att.attachmentId} attachment={att} />
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 6,
  },
  imageBox: {
    width: 148,
    height: 112,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageThumb: { width: '100%', height: '100%' },
  imageFallback: { alignItems: 'center', gap: 4, paddingHorizontal: 8 },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 240,
  },
  fileName: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
});
