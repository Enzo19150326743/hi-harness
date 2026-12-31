import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { WebView } from 'react-native-webview';
import type { ArtifactPreview, ConversationArtifact } from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useChatCoordinator } from '../../session/chat-coordinator';
import { AppBar, Button, IconButton, MobileIcon } from '../../ui';
import { MarkdownView } from '../../ui/MarkdownView';
import { ChatImage } from '../chat/ChatImage';
import { safeExportFilename } from './export-filename';

export function ArtifactPreviewScreen({
  conversationId,
  artifact,
  onBack,
}: {
  conversationId: string;
  artifact: ConversationArtifact;
  onBack(): void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const { client } = useChatCoordinator();

  const [preview, setPreview] = useState<ArtifactPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    let active = true;
    if (!client) {
      setLoading(false);
      return;
    }
    setPreview(null);
    setLoading(true);
    setError(null);
    void client
      .previewArtifact(conversationId, artifact.id)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to preview artifact');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [artifact.id, client, conversationId]);

  const imageUri =
    preview?.kind === 'image' ? `data:${preview.mimeType};base64,${preview.base64}` : '';
  const canShareFile =
    preview != null &&
    (preview.kind === 'markdown' ||
      preview.kind === 'text' ||
      preview.kind === 'html' ||
      preview.kind === 'image' ||
      preview.kind === 'audio');

  const handleShare = async () => {
    if (!preview || !canShareFile || sharing) return;
    setSharing(true);
    try {
      const filename = safeExportFilename(artifact, preview);
      const outFile = new File(Paths.cache, filename);
      if (preview.kind === 'markdown' || preview.kind === 'text' || preview.kind === 'html') {
        outFile.write(preview.content);
      } else {
        outFile.write(preview.base64, { encoding: 'base64' });
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(outFile.uri, { dialogTitle: artifact.title });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export artifact');
    } finally {
      setSharing(false);
    }
  };

  return (
    <SafeAreaView
      style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
      edges={['top', 'bottom']}
    >
      <AppBar
        title={artifact.title || t('chat.artifactPreview')}
        left={
          <IconButton icon="chevron-left" onPress={onBack} accessibilityLabel={t('common.back')} />
        }
        right={
          canShareFile ? (
            <IconButton
              icon="share"
              onPress={() => void handleShare()}
              accessibilityLabel={t('chat.artifactShare')}
            />
          ) : undefined
        }
      />

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.calloutBar} />
        </View>
      ) : error ? (
        <View style={styles.centeredPad}>
          <Text style={[styles.errorText, { color: theme.colors.danger }]}>{error}</Text>
        </View>
      ) : !preview ? null : preview.kind === 'html' ? (
        <View style={styles.webviewWrap}>
          <WebView
            originWhitelist={['about:blank', 'data:*']}
            javaScriptEnabled={false}
            source={{ html: preview.content }}
            style={styles.webview}
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scroll}>
          {artifact.summary ? (
            <Text style={[styles.summary, { color: theme.colors.inkSecondary }]}>
              {artifact.summary}
            </Text>
          ) : null}

          {preview.kind === 'markdown' ? (
            <MarkdownView content={preview.content} />
          ) : preview.kind === 'text' ? (
            <View
              style={[
                styles.codeBox,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.codeText, { color: theme.colors.inkStrong }]} selectable>
                {preview.content}
              </Text>
            </View>
          ) : preview.kind === 'image' ? (
            <ChatImage
              image={{
                uri: imageUri,
                label: artifact.title || t('chat.image'),
                sourceKey: 'artifact:' + artifact.id,
              }}
            >
              <Image
                source={{ uri: imageUri }}
                style={[styles.previewImage, { backgroundColor: theme.colors.surfaceSubtle }]}
                resizeMode="contain"
              />
            </ChatImage>
          ) : preview.kind === 'audio' ? (
            <View
              style={[
                styles.cardBox,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <MobileIcon name="file" size={24} color={theme.colors.inkStrong} />
              <Text style={[styles.cardTitle, { color: theme.colors.inkStrong }]}>
                {artifact.title} (WAV)
              </Text>
              <Button
                label={t('chat.artifactShare')}
                variant="primary"
                disabled={sharing}
                onPress={() => void handleShare()}
              />
            </View>
          ) : preview.kind === 'link' ? (
            <View
              style={[
                styles.cardBox,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <Text style={[styles.cardTitle, { color: theme.colors.inkStrong }]}>
                {preview.url}
              </Text>
              <Button
                label="Open link"
                variant="primary"
                onPress={() => void Linking.openURL(preview.url)}
              />
            </View>
          ) : (
            <View
              style={[
                styles.cardBox,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <MobileIcon name="info" size={24} color={theme.colors.inkMuted} />
              <Text style={[styles.unavailableText, { color: theme.colors.inkSecondary }]}>
                {preview.reason}
              </Text>
            </View>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centeredPad: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  errorText: { fontSize: 14, textAlign: 'center' },
  scroll: { padding: 20, paddingBottom: 40, gap: 14 },
  summary: { fontSize: 14, lineHeight: 20 },
  codeBox: {
    padding: 14,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  codeText: {
    fontFamily: 'Courier',
    fontSize: 12.5,
    lineHeight: 19,
  },
  previewImage: {
    width: '100%',
    height: 360,
    borderRadius: 12,
  },
  cardBox: {
    padding: 20,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 12,
    alignItems: 'flex-start',
  },
  cardTitle: { fontSize: 15, fontWeight: '600' },
  unavailableText: { fontSize: 14, lineHeight: 20 },
  webviewWrap: { flex: 1 },
  webview: { flex: 1 },
});
