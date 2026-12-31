import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { Linking, Platform, Settings, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENT_MAX_PER_MESSAGE,
  type ChatAttachmentView,
  type ConversationArtifact,
  type SidechatSummary,
} from '@hi-harness/contracts';
import { chatAttachmentUploadPath } from '@hi-harness/client-sdk';
import { ActivityScreen } from './features/activity/ActivityScreen';
import { ArtifactPreviewScreen } from './features/artifacts/ArtifactPreviewScreen';
import { ImageReferenceContext } from './features/chat/ChatImage';
import { withImageFile, type ChatImageSource } from './features/chat/image-file';
import { cacheImage, cachedImage } from './features/chat/image-preview-cache';
import type { ChatDemoMode } from './features/chat/fixtures';
import { LiveChatScreen, type PendingAttachmentChip } from './features/chat/LiveChatScreen';
import { NewSidechatScreen } from './features/chat/NewSidechatScreen';
import { SidechatActionsSheet } from './features/chat/SidechatSheets';
import { ConnectionFlowScreen } from './features/connection/ConnectionFlowScreen';
import { NavigationDrawer, type DrawerDestination } from './features/drawer/NavigationDrawer';
import { NotificationsScreen } from './features/notifications/NotificationsScreen';
import { SchedulesScreen } from './features/schedules/SchedulesScreen';
import { SettingsScreen } from './features/settings/SettingsScreen';
import { useDrawerMotion } from './features/drawer/useDrawerMotion';
import { NavigationPage } from './ui/NavigationPage';
import { navigate, type WorkspaceRoute } from './state/navigation';
import { WorkScreen } from './features/work/WorkScreen';
import { LocaleProvider, useLocale, type MobileLanguage } from './i18n/locale';
import { ChatCoordinatorProvider, useChatCoordinator } from './session/chat-coordinator';
import { watchPushInbox } from './session/push-inbox';
import { ConnectionProvider, useConnection, isAuthError } from './session/connection-manager';
import { deletePreference, readPreference, writePreference } from './storage/profiles';
import { isPairingLink } from '@hi-harness/secure-transport/client';
import { ensureHubCryptoProvider } from './transport/hub-crypto';
import { hashPairUrl } from './state/app-state';
import { ThemeProvider, useTheme, type AppearancePreference } from './theme/theme';
import { UiWorkbenchScreen } from './workbench/UiWorkbenchScreen';

const LEGACY_PAIR_URL_PREF_KEY = 'last_initial_pair_url';
const HASHED_PAIR_URL_PREF_KEY = 'last_initial_pair_hash';

ensureHubCryptoProvider();

export interface MobileAppProps {
  readonly initialLanguage?: MobileLanguage;
  readonly initialAppearance?: AppearancePreference;
  readonly initialScreen?: 'main-chat' | 'workbench';
  readonly initialDrawerOpen?: boolean;
  readonly initialDemoMode?: ChatDemoMode;
}

function parseQueryParams(url: string): Readonly<Record<string, string>> {
  const queryIndex = url.indexOf('?');
  if (queryIndex < 0) return {};
  const result: Record<string, string> = {};
  for (const entry of url.slice(queryIndex + 1).split('&')) {
    const [rawKey, rawValue = ''] = entry.split('=');
    if (!rawKey) continue;
    try {
      result[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
    } catch {
      // Ignore malformed query pairs.
    }
  }
  return result;
}

function AuthenticatedWorkspace({
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
  devRouteRequest,
  onClearDevRoute,
}: {
  initialScreen?: 'main-chat' | 'workbench';
  initialDrawerOpen?: boolean;
  initialDemoMode?: ChatDemoMode;
  devRouteRequest?: string | null;
  onClearDevRoute?: () => void;
}) {
  const { session, isOfflineBrowsing, isNetworkOnline, handleAuthInvalidated } = useConnection();
  const { t } = useLocale();
  const {
    target,
    snapshot,
    sidechats,
    goals,
    unreadNotifications,
    openMainChat,
    openGoalChat,
    openConversation,
    manageSidechats,
    refreshWorkspaceLists,
  } = useChatCoordinator();

  const [stack, dispatch] = useReducer(navigate, [
    __DEV__ && initialScreen === 'workbench' ? { kind: 'workbench' } : { kind: 'main-chat' },
  ]);
  const drawer = useDrawerMotion(initialDrawerOpen, refreshWorkspaceLists);
  const select = (route: WorkspaceRoute) => dispatch({ type: 'select', route });
  const push = useCallback((route: WorkspaceRoute) => dispatch({ type: 'push', route }), []);
  const showArtifact = useCallback(
    (conversationId: string, artifact: ConversationArtifact) =>
      push({ kind: 'artifact', conversationId, artifact }),
    [push],
  );
  const back = () => dispatch({ type: 'back' });
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [selectedSidechat, setSelectedSidechat] = useState<SidechatSummary | null>(null);

  useEffect(() => {
    if (!session || isOfflineBrowsing || !isNetworkOnline) return;
    return watchPushInbox(
      session,
      (notice) => {
        drawer.close();
        setSelectedSidechat(null);
        if (notice.kind === 'speak') {
          openConversation(notice.conversationId);
          select({ kind: 'main-chat' });
        } else if (notice.kind === 'todo')
          select({ kind: 'work', tab: 'tasks', taskId: notice.id });
        else select({ kind: 'work', tab: 'progress', progressId: notice.id });
      },
      (error) => {
        if (isAuthError(error)) void handleAuthInvalidated(session, error.message);
        else console.warn('Could not sync delivered reminders');
      },
    );
  }, [session, isOfflineBrowsing, isNetworkOnline, openConversation, handleAuthInvalidated]);

  // Pending chat attachments uploaded via Generic Runtime Attachment API
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentChip[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Clear pending attachments and upload errors when switching active scope or target conversation
  const targetKey =
    target.kind === 'main'
      ? 'main'
      : target.kind === 'goal'
        ? `goal:${target.goalId}`
        : target.conversationId;
  const composerKey = JSON.stringify([session?.epoch, session?.agentId, targetKey]);
  const pickerGeneration = useRef(0);
  const uploadInFlight = useRef(false);
  useLayoutEffect(() => {
    setPendingAttachments([]);
    setUploadError(null);
    setUploadingAttachment(false);
    uploadInFlight.current = false;
    return () => {
      // Also invalidate pickers still open when leaving and returning to the same chat.
      pickerGeneration.current++;
    };
  }, [composerKey]);

  useEffect(() => {
    if (!devRouteRequest || !__DEV__) return;
    if (devRouteRequest === 'main-chat') select({ kind: 'main-chat' });
    else if (devRouteRequest === 'work') select({ kind: 'work', tab: 'goals' });
    else if (devRouteRequest === 'work-tasks') select({ kind: 'work', tab: 'tasks' });
    else if (devRouteRequest === 'work-progress') select({ kind: 'work', tab: 'progress' });
    else if (devRouteRequest === 'notifications') select({ kind: 'notifications' });
    else if (devRouteRequest === 'workbench') select({ kind: 'workbench' });
    else if (devRouteRequest === 'schedules') push({ kind: 'schedules' });
    else if (
      ['settings', 'settings-general', 'settings-output', 'activity'].includes(devRouteRequest)
    ) {
      push({ kind: 'settings', subview: 'root' });
      if (devRouteRequest === 'settings-general') push({ kind: 'settings', subview: 'general' });
      if (devRouteRequest === 'settings-output')
        push({ kind: 'settings', subview: 'output-rules' });
      if (devRouteRequest === 'activity') push({ kind: 'activity' });
    }
    onClearDevRoute?.();
  }, [devRouteRequest, onClearDevRoute]);

  const addAttachment = useCallback(
    async (
      generation: number,
      source:
        | { fileUri: string; filename: string; fileSize?: number | null | undefined }
        | ChatImageSource,
    ): Promise<boolean> => {
      if (!session || generation !== pickerGeneration.current || uploadInFlight.current)
        return false;
      setUploadError(null);
      const image = 'sourceKey' in source ? source : undefined;
      if (
        image &&
        pendingAttachments.some(
          (item) => item.sourceKey === image.sourceKey || item.attachmentId === image.attachmentId,
        )
      )
        return true;
      if (pendingAttachments.length >= CHAT_ATTACHMENT_MAX_PER_MESSAGE) {
        setUploadError(
          t('chat.attachmentLimitReached', { count: String(CHAT_ATTACHMENT_MAX_PER_MESSAGE) }),
        );
        return false;
      }
      const upload = async (fileUri: string, filename: string, fileSize?: number | null) => {
        if (typeof fileSize === 'number' && fileSize > CHAT_ATTACHMENT_MAX_BYTES) {
          throw new Error(t('chat.attachmentTooLarge'));
        }
        const res = await session.transport.uploadFile(chatAttachmentUploadPath(filename), fileUri);
        if (res.status < 200 || res.status >= 300 || !res.bodyText) {
          throw new Error(t('chat.attachmentFailed'));
        }
        return JSON.parse(res.bodyText) as ChatAttachmentView;
      };

      uploadInFlight.current = true;
      setUploadingAttachment(true);
      try {
        const attachment: ChatAttachmentView =
          'fileUri' in source
            ? await upload(source.fileUri, source.filename, source.fileSize)
            : source.attachmentId
              ? { attachmentId: source.attachmentId, name: source.label, kind: 'image' }
              : await withImageFile(source, (file, name) => upload(file.uri, name, file.size));
        if (generation !== pickerGeneration.current) return false;
        const { attachmentId, name, kind } = attachment;
        if (image) {
          if (kind !== 'image') throw new Error(t('chat.attachmentFailed'));
          cacheImage(session.transport, attachmentId, image.uri);
        }
        const previewUri =
          kind === 'image' && 'fileUri' in source
            ? source.fileUri
            : (image?.thumbnailUri ?? cachedImage(session.transport, attachmentId));
        setPendingAttachments((prev) =>
          prev.some((item) => item.attachmentId === attachmentId)
            ? prev
            : [...prev, { attachmentId, name, kind, sourceKey: image?.sourceKey, previewUri }],
        );
        return true;
      } catch (error) {
        if (generation !== pickerGeneration.current) return false;
        setUploadError(
          error instanceof Error && error.message ? error.message : t('chat.attachmentFailed'),
        );
        return false;
      } finally {
        if (generation === pickerGeneration.current) {
          uploadInFlight.current = false;
          setUploadingAttachment(false);
        }
      }
    },
    [pendingAttachments, session, t],
  );

  const handlePickPhoto = useCallback(async () => {
    const generation = pickerGeneration.current;
    setUploadError(null);
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (generation !== pickerGeneration.current) return;
    if (!permission.granted) {
      setUploadError(t('chat.attachmentPermissionDenied'));
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.9,
    });
    if (picked.canceled || !picked.assets.length) return;
    const asset = picked.assets[0]!;
    const name = asset.fileName || `photo-${Date.now()}.jpg`;
    await addAttachment(generation, {
      fileUri: asset.uri,
      filename: name,
      fileSize: asset.fileSize,
    });
  }, [t, addAttachment]);

  const handlePickFile = useCallback(async () => {
    const generation = pickerGeneration.current;
    setUploadError(null);
    const picked = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (picked.canceled || !picked.assets.length) return;
    const asset = picked.assets[0]!;
    await addAttachment(generation, {
      fileUri: asset.uri,
      filename: asset.name || 'attachment',
      fileSize: asset.size,
    });
  }, [addAttachment]);

  const primary = stack[0]!.kind;
  const handleSelectDestination = (destination: DrawerDestination) => {
    drawer.close(() => {
      if (destination === 'settings' || destination === 'account') {
        push({ kind: 'settings', subview: destination === 'account' ? 'account' : 'root' });
        return;
      }
      if (destination === 'main-chat' && target.kind !== 'main') openMainChat();
      if (primary !== destination) select({ kind: destination });
    });
  };

  function goToGoalChat(goalId: string, title?: string) {
    if (target.kind !== 'goal' || target.goalId !== goalId) openGoalChat(goalId, title);
    select({ kind: 'main-chat' });
  }

  function goToConversation(conversationId: string, title?: string) {
    if (target.kind !== 'conversation' || target.conversationId !== conversationId)
      openConversation(conversationId, title);
    select({ kind: 'main-chat' });
  }

  const newSidechat = (folderId?: string, chooseHarness = false) =>
    push({ kind: 'new-sidechat', folderId, chooseHarness });
  const openGoalDetails = (goalId: string) => push({ kind: 'work', goalId });
  const overlay = drawer.visible || Boolean(selectedSidechat);

  const readOnly =
    !!snapshot?.extensions?.externalCodex ||
    (target.kind === 'conversation' &&
      !!sidechats?.sessions.find((item) => item.conversationId === target.conversationId)
        ?.external);
  const currentPage = useRef(stack.at(-1));
  useLayoutEffect(() => {
    currentPage.current = stack.at(-1);
  }, [stack]);
  const referenceImage = useCallback(
    async (image: ChatImageSource) => {
      const page = stack.at(-1);
      const added = await addAttachment(pickerGeneration.current, image);
      if (added && page?.kind === 'artifact' && currentPage.current === page)
        dispatch({ type: 'back' });
      return added;
    },
    [addAttachment, stack],
  );
  function renderPage(route: WorkspaceRoute) {
    return __DEV__ && route.kind === 'workbench' ? (
      <UiWorkbenchScreen
        demoMode={demoMode}
        onChangeDemoMode={setDemoMode}
        onBackToChat={() => select({ kind: 'main-chat' })}
      />
    ) : route.kind === 'work' ? (
      <WorkScreen
        key={JSON.stringify([session?.epoch, route.progressId, route.taskId])}
        initialProgressId={route.progressId}
        initialTaskId={route.taskId ?? null}
        initialTab={route.tab ?? 'goals'}
        initialGoalId={route.goalId ?? null}
        onOpenDrawer={drawer.open}
        onBack={back}
        onOpenGoalChat={goToGoalChat}
        onOpenSchedule={(schedule) => push({ kind: 'schedules', schedule })}
      />
    ) : route.kind === 'notifications' ? (
      <NotificationsScreen
        onOpenDrawer={drawer.open}
        onOpenGoalChat={goToGoalChat}
        onOpenConversation={goToConversation}
        onOpenGoalDetails={openGoalDetails}
      />
    ) : route.kind === 'schedules' ? (
      <SchedulesScreen
        initialSchedule={route.schedule ?? null}
        onBack={back}
        onOpenGoalDetails={openGoalDetails}
      />
    ) : route.kind === 'activity' ? (
      <ActivityScreen onBack={back} onOpenGoalDetails={openGoalDetails} />
    ) : route.kind === 'settings' ? (
      <SettingsScreen
        view={route.subview}
        onBack={back}
        onOpen={(subview) => push({ kind: 'settings', subview })}
        onOpenActivity={() => push({ kind: 'activity' })}
        onAddConnection={() => push({ kind: 'add-connection' })}
      />
    ) : route.kind === 'new-sidechat' ? (
      <NewSidechatScreen
        chooseHarness={route.chooseHarness}
        folderId={route.folderId}
        onBack={back}
        onCreated={goToConversation}
      />
    ) : route.kind === 'add-connection' ? (
      <ConnectionFlowScreen onCancelAdding={back} />
    ) : route.kind === 'artifact' ? (
      <ArtifactPreviewScreen
        conversationId={route.conversationId}
        artifact={route.artifact}
        onBack={back}
      />
    ) : (
      <LiveChatScreen
        readOnly={readOnly}
        key={composerKey}
        covered={overlay || stack.length > 1}
        onOpenDrawer={drawer.open}
        openGesture={drawer.openGesture}
        onNewSidechat={(folderId) => newSidechat(folderId, true)}
        onOpenSchedules={() => push({ kind: 'schedules' })}
        onOpenArtifact={showArtifact}
        onPickPhoto={() => void handlePickPhoto()}
        onPickFile={() => void handlePickFile()}
        pendingAttachments={pendingAttachments}
        onRemovePendingAttachment={(id) => {
          setPendingAttachments((prev) => prev.filter((item) => item.attachmentId !== id));
          setUploadError(null);
        }}
        uploadingAttachment={uploadingAttachment}
        uploadError={uploadError}
      />
    );
  }

  return (
    <View style={styles.root}>
      {stack.map((route, index) => (
        <NavigationPage
          key={index + route.kind + (route.kind === 'settings' ? route.subview : '')}
          covered={index < stack.length - 1 || Boolean(selectedSidechat)}
          onBack={index > 0 ? back : undefined}
          openGesture={
            index === 0 && (route.kind === 'work' || route.kind === 'notifications')
              ? drawer.openGesture
              : undefined
          }
        >
          <ImageReferenceContext.Provider
            value={
              !readOnly &&
              !uploadingAttachment &&
              snapshot &&
              index === stack.length - 1 &&
              (route.kind === 'main-chat' ||
                (route.kind === 'artifact' && route.conversationId === snapshot.conversationId))
                ? referenceImage
                : undefined
            }
          >
            {renderPage(route)}
          </ImageReferenceContext.Provider>
        </NavigationPage>
      ))}

      <NavigationDrawer
        motion={drawer}
        activeDestination={
          primary === 'work' || primary === 'notifications' || primary === 'workbench'
            ? primary
            : 'main-chat'
        }
        activeChatTarget={target}
        goals={goals}
        sidechats={sidechats}
        unreadNotifications={unreadNotifications}
        onClose={() => drawer.close()}
        onSelectDestination={handleSelectDestination}
        onSelectGoalChat={(goal) => drawer.close(() => goToGoalChat(goal.goalId, goal.title))}
        onSelectSidechat={(item) =>
          drawer.close(() => goToConversation(item.conversationId, item.title))
        }
        onNewSidechat={(id) => drawer.close(() => newSidechat(id))}
        onOpenSidechatActions={(item) => setSelectedSidechat(item)}
      />

      <SidechatActionsSheet
        session={selectedSidechat}
        folders={sidechats?.folders ?? []}
        onClose={() => setSelectedSidechat(null)}
        onRename={async (conversationId, name) => {
          await manageSidechats({ action: 'rename', conversationId, name });
        }}
        onMoveToFolder={async (conversationId, folderId) => {
          await manageSidechats({ action: 'move', conversationId, folderId });
        }}
        onToggleArchive={async (conversationId, archived) => {
          await manageSidechats({ action: 'archive', conversationId, archived });
        }}
      />
    </View>
  );
}

function MobileShell({
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
}: {
  initialScreen?: 'main-chat' | 'workbench';
  initialDrawerOpen?: boolean;
  initialDemoMode?: ChatDemoMode;
}) {
  const { mode, setPreference } = useTheme();
  const { setLanguage } = useLocale();
  const { phase, session, isOfflineBrowsing, pairWithUri } = useConnection();

  const [workbenchFromAuth, setWorkbenchFromAuth] = useState(
    __DEV__ && initialScreen === 'workbench',
  );
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [devRouteRequest, setDevRouteRequest] = useState<string | null>(null);

  useEffect(() => {
    // Clean up any legacy plaintext pairing deep-link preference from earlier builds (B11)
    deletePreference(LEGACY_PAIR_URL_PREF_KEY);

    const recordAndPairIfFresh = (pairUri: string, isInitialLaunch: boolean) => {
      const digest = hashPairUrl(pairUri);
      if (isInitialLaunch && readPreference(HASHED_PAIR_URL_PREF_KEY) === digest) {
        return;
      }
      writePreference(HASHED_PAIR_URL_PREF_KEY, digest);
      setWorkbenchFromAuth(false);
      void pairWithUri(pairUri);
    };

    const handleUrl = (url: string | null, isInitialLaunch: boolean) => {
      if (!url) return;
      if (isPairingLink(url)) {
        recordAndPairIfFresh(url, isInitialLaunch);
        return;
      }
      if (!__DEV__) return;
      const params = parseQueryParams(url);
      if (url.startsWith('hiharness:') && params.pair && isPairingLink(params.pair)) {
        recordAndPairIfFresh(params.pair, isInitialLaunch);
        return;
      }
      if (params.lang === 'en' || params.lang === 'zh-CN') setLanguage(params.lang);
      if (params.theme === 'light' || params.theme === 'dark' || params.theme === 'system') {
        setPreference(params.theme);
      }
      if (params.screen === 'workbench') {
        setWorkbenchFromAuth(true);
        setDevRouteRequest('workbench');
      } else if (params.screen) {
        setWorkbenchFromAuth(false);
        setDevRouteRequest(params.screen);
      }
      if (params.mode === 'default' || params.mode === 'running' || params.mode === 'approval') {
        setDemoMode(params.mode);
      }
    };
    void Linking.getInitialURL().then((url) => handleUrl(url, true));
    if (__DEV__ && Platform.OS === 'ios') {
      const devUrl = Settings.get('hhDevUrl');
      if (typeof devUrl === 'string' && devUrl.trim()) {
        Settings.set({ hhDevUrl: '' });
        handleUrl(devUrl.trim(), false);
      }
    }
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url, false));
    return () => sub.remove();
  }, [pairWithUri, setLanguage, setPreference]);

  const isAuthenticatedShell = (phase === 'connected' && session !== null) || isOfflineBrowsing;

  if (__DEV__ && workbenchFromAuth && !isAuthenticatedShell) {
    return (
      <View style={styles.root}>
        <StatusBar
          style={mode === 'dark' ? 'light' : 'dark'}
          translucent
          backgroundColor="transparent"
        />
        <UiWorkbenchScreen
          demoMode={demoMode}
          onChangeDemoMode={setDemoMode}
          onBackToChat={() => setWorkbenchFromAuth(false)}
        />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar
        style={mode === 'dark' ? 'light' : 'dark'}
        translucent
        backgroundColor="transparent"
      />
      {isAuthenticatedShell ? (
        <ChatCoordinatorProvider>
          <AuthenticatedWorkspace
            key={session?.epoch ?? 'offline'}
            initialScreen={initialScreen}
            initialDrawerOpen={initialDrawerOpen}
            initialDemoMode={demoMode}
            devRouteRequest={devRouteRequest}
            onClearDevRoute={() => setDevRouteRequest(null)}
          />
        </ChatCoordinatorProvider>
      ) : (
        <ConnectionFlowScreen
          onOpenWorkbench={__DEV__ ? () => setWorkbenchFromAuth(true) : undefined}
        />
      )}
    </View>
  );
}

export function App({
  initialLanguage,
  initialAppearance,
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
}: MobileAppProps) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ThemeProvider {...(initialAppearance ? { initialPreference: initialAppearance } : {})}>
          <LocaleProvider {...(initialLanguage ? { initialLanguage } : {})}>
            <ConnectionProvider>
              <BottomSheetModalProvider>
                <MobileShell
                  initialScreen={initialScreen}
                  initialDrawerOpen={initialDrawerOpen}
                  initialDemoMode={initialDemoMode}
                />
              </BottomSheetModalProvider>
            </ConnectionProvider>
          </LocaleProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export const MobileApp = App;

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});

export default App;
